# Draft design for a core cache

> English translation of [the Korean original](../../ko/history/draft_core_cache.md). The Korean file is the source.

> Stages 0 and 1 were built (2026-11-18). What was decided and implemented is in 032 section 2.5 (the start batch in section 2.2), and this text remains as the record of the reasons and the prototype.

Status: draft (2026-11-18). Product code was not changed. The numbers come from running a measurement prototype on a new schema in remote PostgreSQL (Neon Singapore) (section 4). What rawdev has to decide is gathered in section 8.

In this text, "cache" means a copy of DB (database) content kept in the memory of the core process. A "statement" is one SQL sent to the DB, and on the remote DB one takes about 75ms (032 section 2.2). A "storage transaction" is one `transaction(documentId, work)` of 032 section 2.2.

## 0. Summary

- On the remote DB, the number of statements decides how long a request takes. Today most requests receive all common records (1.5MB for one large novel task), and the memo box reads close to 40 more statements of the reference index and change records on top of that.
- Proposal: for each task, keep the current state (common records, overlays, branches) and the append-only records (revisions, changes, reference index) in the memory of the core process. When a storage transaction starts, read the last revision of that task (in this text, the "version mark") to check that the cache matches the DB. This read is sent in the same round trip as BEGIN and the task lock, so it adds no statement and actually saves one compared with now.
- Writes are applied only to a copy inside the storage transaction, and go into the cache only after COMMIT succeeds. Writes from another computer are noticed because the version mark differs, and the cache catches up by reading only the new rows from the append-only tables (3 statements in that task).
- Results measured with the prototype (section 4): reading the memo box went from 48 statements, 2.0MB, 4.2 seconds to 6 statements, 1KB, 0.5 seconds. Re-reading the screen after a notice went from 86 statements, 3.6MB, 7.1 seconds to 24 statements, 5KB, 1.5 seconds, and a person's small edit from 40 statements, 1.5MB, 3.5 seconds to 21 statements, 3KB, 1.6 seconds. The responses of all 19 measured requests were the same as from a core without the cache, and comparing the cache with the DB at the end also matched.
- As the first stage, I recommend "memos and common records" (everything the memo box reads). This alone makes reading the memo box 8 statements, 0.65 seconds, and re-reading the screen 33 statements, 2.1 seconds (sections 1.4 and 7).

## 1. Memo box

### 1.1 What is read now and why

The memo box on the screen receives all memos with one `GET /api/documents/<id>/memos` (`Reads.readMemos`). The memo box is built from the same state as what the screen shows (common records with my overlay and other participants' not yet merged changes applied on top, 029 section 5.2), and each memo carries its text, targets, sticker count and the participant who wrote it last. So reading only memo records is not enough, and everything below is read. The numbers were measured without a cache on a large novel task (503 memos) (48 statements, about 2.0MB received from the DB, 4.2 seconds). On a real 4320 core it was also about 4.0 seconds.

| What is read | Why it is read | Statements | Amount received |
|---|---|---|---|
| Access key check | Know which participant made the request | 3 | small |
| Start, task lock and end of the storage transaction | Read the state at one point in time | 3 | small |
| Whether the task exists, branches | Whether a participant, and the start point of remaining revisions | 2 | small |
| All common records | Memos are records too. Of 1.46MB of records, the 503 memos are 0.99MB | 1 | 1,534KB |
| My overlay, other participants' remaining revisions and their changes, open conflicts | Build the same state as the screen | 4 | 7KB |
| Reference index (100 targets at a time) | Find the stickers that point to memos | 6 | 221KB |
| Reference index (50 (revision, record) pairs at a time) | Find the targets those stickers are attached to | 13 | 229KB |
| Revision summaries, original revisions of changes (50 pairs at a time) | The participant who wrote last. For a merge revision, follow back to the person who originally wrote it | 13 | 23KB |
| Participant names, last revision | Names and the base revision of the response | 3 | small |

The response sends about 2.0MB to the browser. This is a transfer within the same computer, so it is not the subject of this text (section 5).

### 1.2 With a cache

In the table above, everything except the key check, start and end, and open conflicts comes from records, overlays, branches, revisions, changes, ref_index and participants. These tables change only in storage transactions that insert a revision (section 3.2). So if the version mark is the same, it can all be built from the cache, and the statements left for reading the memo box are 6: key check 3, start (BEGIN, lock and version mark in one go) 1, open conflicts 1, COMMIT 1. The measured value is 0.5 seconds.

### 1.3 How the cache stays correct when memos are written

- Adding, editing and deleting memos (`core.memo.add`, `update`, `remove`) and the task intent (`core.intent.set`) are core operations. They become a revision of the requesting participant, and that participant's overlay is rebuilt. When a merge inserts a common revision, the common records change and every participant's overlay is rebuilt. Either way, it is a storage transaction that inserts a revision.
- That storage transaction applies its own writes to the copy of the cache it received at the start (the list of records rows, branches, overlays, append-only tables). Even now, the in-transaction memory (all records) is updated with the rows written (032 section 2.2, section 22 item 8). This extends it to overlays, branches, the reference index, the short form of changes (revision, record, idx, type, source_revision) and revision summaries.
- When COMMIT succeeds, that copy goes into the cache with the new version mark (the last revision this storage transaction inserted). If it is rejected or COMMIT fails, the copy is discarded. The cache stays at the earlier version, and the next storage transaction checks again by the version mark.
- A sticker is a reference from a plugin record to a memo. It is in the reference index, and the reference index is append-only along with revisions, so it stays correct the same way.
- When another computer adds a memo, the next storage transaction of this core sees that the version mark differs and reads only the new revisions, their changes and their references (3 statements). Changes of common revisions are applied to records in order. This is the same computation as `History.rebuild` rebuilding records. Overlays and branches are discarded and read again when needed. The measured value is 11 statements, 0.9 seconds (47 statements, 4.7 seconds without a cache).
- Serving memo images (`Reads.memoImage`) is not cached. It is rare and needs to read all changes.

### 1.4 If "memos and common records" is the first stage

The first stage caches everything the memo box reads: common records, overlays, branches, revision summaries, the whole reference index, the short form of changes, participants, whether the task exists, and the last revision. Full revision rows and full changes (with cause, before and after) are put off to stage 2. The prototype values with only stage 1 on are in the "Stage 1" column of the table in section 4.2.

- Reading the memo box: from 48 statements, 4.2 seconds to 8 statements, 0.65 seconds. With stage 2 on as well, 6 statements, 0.52 seconds. The two remaining statements are other participants' not yet merged revisions and their changes.
- Reading the memo box after another computer added a memo: from 47 statements, 4.7 seconds to 12 statements, 0.99 seconds.
- Re-reading the screen after a notice (concept, memo box, instances): from 86 statements, 7.1 seconds to 33 statements, 2.1 seconds. With stage 2 on as well, 24 statements, 1.5 seconds.
- With stage 1, write requests no longer receive all records (1.5MB), and statements drop by about a quarter (a person's small edit from 40 statements, 3.5 seconds to 31 statements, 2.3 seconds). Write requests read the last move revision and remaining revisions several times, so stage 2 cuts statements further (21 statements, 1.6 seconds).

So with "memos and common records" as the first stage, most of the gain for the memo box and screen reads is obtained. Stage 2 can be added in a small step on top of the tests of stage 1.

## 2. What goes where

### 2.1 Where: inside the storage layer

The cache goes inside the storage layer (`packages/core/src/store/`). `SqlDocTx` (sql.ts), which both DBs share, looks at the cache first in each method, and keeping, catching up and discarding the cache go in one new file (for example `store/cache.ts`). The engine, history, merge and reads do not change.

Reasons:

- Even now, `SqlDocTx` remembers all records, revision summaries, participants and branches for the duration of one storage transaction and updates them on writes (032 section 2.2). The cache extends this memory across storage transactions.
- The promise a cached method must keep is fixed as one: "return the same value that SQL would return at that version." It imitates SQL's order (ORDER BY) and meaning (things like `INSERT OR IGNORE`) right next to the SQL, so it is easy to compare, and a test comparing against a core with the cache turned off comes naturally (section 6).
- There is also the approach of remembering results (the memo box response, the screen state) above the storage layer (in the engine or reads). That would also save computation, but results differ by participant, scope and instance, and every write that changes a result would have to be known everywhere in the engine without missing any. Measurement showed that computation is short (the whole request that builds a 503-memo box from the cache took 0.53 seconds, of which 6 statements were 0.48 seconds) and almost all the time comes from statements, so this approach is not recommended.

There is one cache per open store (`Storage`). When a store is reopened or replaced (`RoutedStorage.replace`), the new store starts with an empty cache. Even if the same PostgreSQL is opened as two stores, each checks by its own version mark, so it stays correct.

### 2.2 What

| What | How it changes | Shape in the cache | Size for the novel task | Stage |
|---|---|---|---|---|
| Common records | Changes only through changes of common revisions | DB row text as is, in byte order of id | 2,381 rows, 1.46MB (503 memos, 0.99MB) | 1 |
| overlays | Rebuilt on participant revisions and common revisions | Row per participant | 9 rows, 1.3KB | 1 |
| branches | Change together with revisions | Per branch | 3 rows | 1 |
| Revision summaries (id, order, branch, kind, participant) | Append-only | Whole task | 171 rows, a few KB | 1 |
| Reference index (ref_index) | Append-only (in the same storage transaction as the revision) | Whole task, in insertion order | 11,760 rows, 0.9MB (1.4MB received) | 1 |
| Short form of changes | Append-only | Whole task, in insertion order | 6,040 rows, 0.13MB (0.26MB received) | 1 |
| Participants | Append-only, and names do not change | Only those looked up | 2 rows | 1 |
| Whether the task exists | Tasks are not deleted | Only an exists flag | | 1 |
| Full revision rows and full changes | Do not change after insert | Looked up by id, only those read | 3.0MB and 5.2MB if all | 2 |
| Access keys | Change when a key is revoked | | | Separate (section 8 item 5) |
| Progress records (requests, conflicts, notices, switch_proposals, counters, selections and others) | Change without a revision | Not kept | | Separate (section 8 item 6) |

"Append-only" means the code has no UPDATE or DELETE on that table (checked on 2026-11-18). There is `deleteRefsOfRevision`, which deletes from ref_index, but nothing calls it. If this method is called, the cache discards the reference index cache of that task.

### 2.3 Size and discarding

- The cache holds the DB row text as is. For one novel task it is about 3MB of text with stage 1, and about 5MB with stage 2 after all changes of common revisions have been read, as in a rollback (values measured in the prototype). Adding the extra size of JavaScript objects and strings, I estimate two to three times that (not measured).
- I recommend a limit of 64MB of text per core process (section 8 item 4). If it is exceeded, the cache of the task least recently used is discarded whole first. Within a task, the stage 2 revision rows and changes can be read again, so they are discarded first.
- The first fill is done by the first request that reads that task. The first memo box read after the core starts reads records, the reference index and the short form of changes, so it receives more than now but uses fewer statements (the "first after start" rows in section 4).

## 3. How the state is kept correct

### 3.1 Promises to keep

1. Only COMMITted state goes into the cache.
2. A storage transaction uses the cache only when the cache's version mark is the same as the version mark of the DB state it sees.
3. Therefore a core with the cache on gives the same responses as a core with it off. The tests compare this (section 6).

### 3.2 Version mark

The version mark is the id, order (seq) and creation time (created_at) of the task's last revision.

Why this is enough: every place that writes to the cached tables (records, overlays, branches, revisions, changes, ref_index) is inside a storage transaction that inserts a revision. The places checked in code are these.

- Writing records happens only in `History.appendCommonRevision` (after inserting the revision).
- Rebuilding an overlay (`replaceOverlay`) happens only in `refreshOverlay`, which is called only from the two `append...Revision` functions.
- The end of a branch and its applied records are written in the two `append...Revision` functions, and a branch is created only when the task is created (in the same storage transaction as the first revision).
- The reference index is inserted by the engine's `indexRefs` and merge's `refs.copy` with the revision that storage transaction inserted.
- The order of revisions is set by a counter inside the task lock, so it always increases within a task.

Why no new table: there is also the approach of keeping a version row per task and incrementing it on every write. That adds one migration, and if an old core that does not increment the version row writes to the same DB from another computer, this core would not notice. Old cores also always write the last revision, so that cannot happen with it.

Why the creation time is included: if the DB is swapped for a different copy while the core is running, the last revision with the same id may have different content. I assume the creation time will not also be the same. When the store is reopened, the cache also starts fresh, so this case only arises when the DB is swapped while the core is running.

### 3.3 When the version mark is read and what it costs

The current task-lock storage transaction for PostgreSQL has two round trips at the start: `BEGIN; SET LOCAL lock_timeout ...; SET LOCAL search_path ...` (several statements without value placeholders, so one round trip) and `SELECT pg_advisory_xact_lock($1)`. The proposal is to send these as one query without value placeholders.

```sql
BEGIN; SET LOCAL lock_timeout = 30000; SET LOCAL search_path TO <schema>;
SELECT pg_advisory_xact_lock((<잠금 번호>)::bigint);
SELECT id, seq, created_at FROM revisions WHERE document = '<작업 id>' ORDER BY seq DESC LIMIT 1
```

- Value placeholders ($1) cannot be used in a multi-statement query, so values are put in as text. The lock number is a number the core makes with sha256, and the task id is wrapped with the driver's `escapeLiteral`.
- Why it is correct: at the default isolation level (READ COMMITTED), even within a multi-statement query each statement sees the state at the time that statement starts. The version read starts after the lock is acquired, so it sees the commit of the side that held the lock. The commit becomes visible before the lock is released. This is the same reason the current code trusts reads inside the lock. It was checked separately on a new schema. When one side held the lock, inserted a revision, waited 1.5 seconds and then committed, the version read of the batch waiting for the lock saw that revision (`lockcheck.mjs`, section 6).
- Cost: this batch is one round trip. Compared with the current two round trips, each storage transaction saves one statement. `latestRevision()`, which almost every request calls, also answers from this value, which saves one more.
- A read-only storage transaction (aic watch, 032 section 2.2) sends the version read in the same query after `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY`. In repeatable read, the first read statement sets the point in time of that storage transaction, so the version mark points exactly to the state that storage transaction sees.
- SQLite reads separately after `BEGIN IMMEDIATE`. It is within the same computer, so it takes microseconds.

### 3.4 Writes and rolled-back storage transactions

- A storage transaction receives a copy of the cache when it starts. Records is a shallow copy of the row list (row objects are not modified but replaced), and branches are copied per row. The storage transaction's writes are applied only to this copy.
- Only after COMMIT succeeds does the copy go in as the new cache. The cache is not modified but replaced with a new object, so the cache another storage transaction was holding in the meantime stays as it was.
- If the storage transaction's work raises an error or COMMIT fails, it is not put in. If the network drops and it is unknown whether COMMIT happened, it is not put in either. If the DB actually committed, the next storage transaction sees that the version mark differs and catches up. So putting into the cache is only for speed, and correctness is kept by the version check in every storage transaction.
- Only what this storage transaction knows exactly from the start is put in. A storage transaction whose cache was correct applied its writes to the copy it received, so it puts everything in. A storage transaction whose cache was not correct puts in only what it read from the DB inside it. For example, a storage transaction that wrote records without reading records does not put records in.
- Within the same process, locked storage transactions on the same task already run in order (the in-process order in 032 section 2.2). So the order of putting into the cache is the same as the order of commits.

### 3.5 Catching up with writes from another computer

If the version mark differs and the cache's order is smaller, catch up.

1. `SELECT * FROM revisions WHERE document = ? AND seq > <cache order> ORDER BY seq` (1 statement). With stage 1 only, read only the summary columns (id, seq, branch, kind, participant).
2. The changes of those revisions (1 statement), and the reference index of those revisions (1 statement).
3. Apply the changes of common revisions to records in order. A change's after text is the same as the content text of records (both are `JSON.stringify` of the same object). Append to revision summaries, the short form of changes and the reference index.
4. Discard overlays and branches and read them again when used (1 statement each).

If the last revision read differs from the version mark, do not catch up, and discard the cache. If it has fallen too far behind (for example more than 200 revisions or more than 2MB received), do not catch up and read fresh. The catch-up statements run inside the lock or inside the repeatable-read point in time, so they reflect exactly the state of the version mark.

### 3.6 Locked storage transactions and read-only storage transactions

- Locked storage transaction: the version mark is read inside the lock, and until commit no other process can write to that task. So "the cache at version V plus the writes of this storage transaction" is the same as the committed state.
- Read-only storage transaction: reads the state at one point in time without a lock. If its version mark is the same as the cache, it uses it. If newer, it catches up and puts it in (it is already committed state). If older (a write in the same process changed the cache in the meantime), it does not use the cache, reads from the DB as now, and does not put it into the cache. When putting in, it compares orders and keeps the newer one.

### 3.7 SQLite

- One process: every write passes through this process, so the rules above hold as they are.
- When two processes write one file (not recommended but possible, 032 section 2.2): `BEGIN IMMEDIATE` takes the write lock and then the version mark is read, so it is the same as a locked storage transaction. For read-only too, SQLite reads inside the same write lock.
- Sync folder: replacing the DB file with a received copy happens only before the store is opened (start.ts). The cache starts fresh for each opened store, so no old cache remains for a changed file.
- The time gained on SQLite is small (reads within the same computer). I still recommend keeping it on, because the same code then goes through every test (818 in npm test) (section 8 item 3).

### 3.8 Why LISTEN/NOTIFY is not used

PostgreSQL's LISTEN/NOTIFY (a feature to receive notices sent by other connections) is not used to keep the state correct.

- The version check in every storage transaction is already exact and adds no statements.
- On Neon's pooled address (PgBouncer in transaction mode), LISTEN does not stay on the connection. A connection to the direct address would have to stay open, and that connection keeps the DB awake, which may increase cost (the provider's rules must be checked).
- If one notice is missed, the cache silently stays wrong. That cannot happen with the version check.

However, it can be used to tell this computer's screen about changes made by another computer (which is not done now). That is a feature to decide separately from the cache.

### 3.9 Objects modified by the caller

The cache holds DB row text and, on every read, makes new objects with `JSON.parse` as now. Even if the caller modifies the objects it received, the cache does not change. This is the same promise the in-transaction memory keeps now.

### 3.10 What is not cached

requests, conflicts, notices, switch_proposals, counters, selections, concept_selections, generations, the external link tables and blobs can change without a revision (for example, a request that only finds conflicts and does not merge, cancelling a move proposal, a selection). The version mark cannot tell, so they are not cached. Up to 13 statements per request remain (section 4.3). To cut these too, another version that changes on every write is needed (section 8 item 6).

## 4. Expected gain

### 4.1 How it was measured

- Prototype: `scratchpad/cache/proto.mts`. Without editing product code, it swaps in the `transaction` of PostgreSQL storage and the methods of `SqlDocTx` at run time. It follows the rules of section 3 as they are (start batch, version check, copy, put in after commit, catch up).
- Measurement: `scratchpad/cache/features.mts`. To the earlier measurement (nomerge/features.mts), it adds the first read after start, reading the memo box, editing a memo, the AI's reads, and reading and editing after writes by a second core (one more core started separately on the same DB to imitate a second computer). It moves an exported large novel task into a new schema and drops the schema at the end. With the same order and request ids, it was run twice with the cache off, twice with stages 1 and 2 both on, and once with only stage 1 on (`AIC_PROTO_STAGE=1`).
- Responses: for all 19 kinds, the response fingerprints (sha256 of the JSON with times removed) were the same across the five runs. At the end, the first core's cache (records, ref_index, changes, revision summaries, branches, overlays) matched a fresh read of the DB. The second core's cache had not yet seen the later writes and was behind, and the next storage transaction catches it up.
- What the prototype did not check: SQLite, memory limits and discarding, reading fresh when far behind, COMMIT failure, and the case where a read-only storage transaction sees a point in time ahead of the cache. These will be checked with the tests in section 6.

### 4.2 Results

A large novel task (starting with 2,381 records, 503 memos, 171 revisions), a new schema on Neon Singapore, a laptop. Each cell is the number of statements, the amount received from the DB, and the time taken. Times are the average of two runs (one run for stage 1), and the statement counts and amounts received were the same in both runs. The last column is whether the response was the same across the five runs.

| Request | Now | Stage 1 | Stages 1 and 2 | Response |
|---|---|---|---|---|
| Read the memo box (nothing changed in between) | 48 statements, 2,011KB, 4.21 s | 8 statements, 2.2KB, 0.65 s | 6 statements, 0.8KB, 0.52 s | Same |
| Read the memo box after editing a memo | 47 statements, 2,009KB, 4.08 s | 7 statements, 1.1KB, 0.57 s | 6 statements, 0.8KB, 0.48 s | Same |
| Read the memo box after another computer added a memo | 47 statements, 2,010KB, 4.68 s | 12 statements, 3.1KB, 0.99 s | 11 statements, 2.8KB, 0.91 s | Same |
| Add a memo (screen) | 42 statements, 1,545KB, 3.66 s | 32 statements, 9.1KB, 2.46 s | 22 statements, 3.3KB, 1.71 s | Same |
| Edit a memo (screen) | 62 statements, 1,610KB, 5.14 s | 47 statements, 73KB, 3.67 s | 32 statements, 3.8KB, 2.47 s | Same |
| Re-read the screen after a notice (concept, memo box, instances) | 86 statements, 3,556KB, 7.08 s | 33 statements, 11KB, 2.13 s | 24 statements, 5.2KB, 1.48 s | Same |
| AI's concept read (read_concept) | 24 statements, 1,602KB, 2.14 s | 16 statements, 66KB, 1.29 s | 11 statements, 3.6KB, 0.88 s | Same |
| AI's memo read (read_memos, 50 memos) | 13 statements, 1,570KB, 1.26 s | 5 statements, 0.6KB, 0.40 s | 5 statements, 0.6KB, 0.42 s | Same |
| A person's small edit (screen) | 40 statements, 1,544KB, 3.47 s | 31 statements, 8.7KB, 2.33 s | 21 statements, 3.2KB, 1.62 s | Same |
| A person's small edit after another computer wrote | 43 statements, 1,607KB, 3.95 s | 39 statements, 74KB, 3.26 s | 29 statements, 6.4KB, 2.20 s | Same |
| The AI's small edit (merging the person's changes) | 72 statements, 1,554KB, 6.27 s | 53 statements, 15KB, 4.00 s | 38 statements, 4.4KB, 3.11 s | Same |
| From a person sending a selection until aic watch finishes | 32 statements, 1,540KB, 3.04 s | 23 statements, 5.1KB, 1.75 s | 19 statements, 2.6KB, 1.44 s | Same |
| A person's move proposal (nothing to merge) | 31 statements, 8.6KB, 3.35 s | 24 statements, 6.9KB, 2.42 s | 18 statements, 3.7KB, 1.80 s | Same |
| A person's move proposal (merging the AI's changes) | 99 statements, 1,568KB, 8.95 s | 78 statements, 19KB, 6.52 s | 67 statements, 5.6KB, 5.56 s | Same |
| The AI's agreement to a move (answer_switch) | 47 statements, 12KB, 3.59 s | 40 statements, 10KB, 2.98 s | 28 statements, 5.1KB, 2.12 s | Same |
| The AI's rollback (one record) | 97 statements, 3,765KB, 8.08 s | 68 statements, 2,218KB, 5.61 s | 56 statements, 2,102KB, 4.97 s | Same |
| The AI's rollback (whole task) | 272 statements, 3,691KB, 21.84 s | 260 statements, 2,126KB, 20.85 s | 248 statements, 16KB, 19.65 s | Same |
| First memo box read after the core starts | 48 statements, 2,015KB, 4.52 s | 16 statements, 1,663KB, 1.47 s | 16 statements, 1,663KB, 1.65 s | Same |
| First concept read after the core starts (screen) | 25 statements, 1,547KB, 2.38 s | 17 statements, 11KB, 1.34 s | 13 statements, 3.8KB, 1.06 s | Same |

### 4.3 How to read it

- One statement is about 75ms, so time follows the number of statements almost exactly. The smaller amount received is a gain for Neon's transfer volume and the laptop's connection.
- With stage 2 on, four kinds of statements remain: the key check (3 per request), the start batch and COMMIT (2), progress record reads (request id check, merge base, open conflicts, counters, notices, move proposals, selections), and writes. For example, the 6 statements for reading the memo box are key check 3, start batch 1, open conflicts 1, COMMIT 1. The 21 statements of a person's small edit are key check 3, start and end 2, progress record reads 7, writes 9. The 24 statements of re-reading the screen after a notice are key checks 9 for the three requests, start and end 6, progress record reads 9.
- The difference between stage 1 and stages 1 and 2 is other participants' not yet merged revisions (2 statements per participant), the last move revision (which decides the editing instance, 1 to 3 statements per request), and the later changes that merge reads. Requests with tens of KB received under stage 1 are those that receive the revision's cause again (which contains the AI's whole operation).
- First read after the core starts: when the core starts, `Engine.unopenableInstances` already reads all records of every task (even now, 1.5MB per task at every start). With the cache on, records are filled at that time, so the first memo box read adds only 3 statements to fill the whole reference index (1,392KB), the short form of changes (256KB) and revision summaries (8KB). Without that read at start, 1 statement of records (1.5MB, about 0.3 seconds) would be added. The read at start can be reduced separately to read only instance records.
- The 2,102KB of the AI's rollback (one record) is all changes of common revisions read for the first time and put into the cache. The next rollback and past views of the same task do not receive it again. With stage 1 only, it is received every time as now.
- After another computer writes, 3 statements of catch-up (new revisions, their changes, their references) and 2 statements to re-read branches and overlays are added. In the prototype, catch-up happened twice per run, each time with 3 statements.
- One aic watch read (a read-only storage transaction) goes from 12 statements to 8. The check that `aic watch-codex` makes every 2.5 seconds is the same read.
- At the end, the cache of that task was 3.0MB of text with only stage 1 on, and 5.1MB with stage 2 on as well (including all changes read by rollback).

## 5. What the cache cannot fix

- Row-by-row writes. A merging request inserts changes, records and ref_index one row at a time for each changed record. Even with the cache on, 51 of the 67 statements of a merging proposal and 235 of the 248 statements of a whole-task rollback are writes. They only drop if several rows are inserted in one statement (032 section 22 item 8 (b)).
- Access key check. When `schema` is given in the DSN (as in the measurement), reads outside the task are done in one read transaction, so it is 3 statements per request (BEGIN, key read, COMMIT). That is 3 of the 6 statements of a cached memo box read. Without `schema`, it is already 1 statement (section 8 item 5).
- Progress record reads. Reads of requests, conflicts, notices, switch_proposals and counters leave up to 13 statements per request (section 8 item 6).
- The time the AI spends thinking, the time for the app to wake the AI, and the model's speed (032 section 22).
- The plugin's computation (project, validate) and the time the screen takes to draw.
- The memo box response of about 2.0MB to the browser. It is a transfer within the same computer. A way not to resend when the version mark is the same (something like HTTP ETag) can be done separately after the cache.
- The first request for a task after the core starts, the time for Neon to wake from idle, and the time to open a new DB connection (about 0.46 seconds in 032 section 22 item 7).

## 6. Risks and tests

### 6.1 Risks

| Risk | What happens | What prevents it |
|---|---|---|
| New code that changes a cached table without a revision | The cache stays wrong | Caught if any of the tests in 6.2 go through that write. Write the promise as comments and tests on the write methods of cached tables |
| The imitation that applies writes to the copy differs from SQL (order, `INSERT OR IGNORE`, JSON text) | The order or content of responses changes | Shadow check and comparison tests |
| Writes of a rolled-back storage transaction remain in the cache | A nonexistent revision is seen | Put in only after commit. Rejection tests |
| A read-only storage transaction puts an old point in time into the cache | New writes look as if they disappeared | Compare orders and keep only the newer. Concurrent tests |
| An old core on another computer | Not noticed | The version mark is defined by revisions, so writes by old cores are also seen |
| Swapping the DB for a different copy while the core is running | A different state with the same id | Include the creation time in the version mark. Still, document it as an unsupported operation |
| Memory | Several large tasks | Limit and discarding (section 2.3) |

### 6.2 Tests

1. **Shadow check (tests only).** When one environment variable (for example `AIC_CACHE_CHECK=1`) is on, for every method the cache answered, also read from the DB, check they are the same, and throw if they differ. If it is on when tests run, all of the current 818 tests and the screen tests compare every answer of the cache. It is the widest net for catching a wrong cache without writing many new tests.
2. **Comparison tests.** Send the same sequence of requests to a core with the cache on and one with it off, and check that the responses and all tables at the end are the same. Always run on SQLite, using scenarios with conflicts, resolution, rollback, memos and stickers, and moves (the same method as the before-and-after comparison of section 22 item 8).
3. **Two-core tests (PostgreSQL, when `AIC_TEST_DSN` is set).** Start two cores on a new schema and send writes and reads alternately. At each step, compare the caches of both cores with the DB (the same as `verify` in the prototype), and check that responses are the same as a core with the cache off. Include catch-up, reading fresh when far behind, and a read-only transaction seeing an old point in time.
4. **Rollback tests.** A request rejected after writing (such as a plugin check failure), and a storage transaction changed so that COMMIT fails. Check that the cache is unchanged and the next read matches the DB.
5. **Modified object tests.** Check that after modifying the records and overlay received, reading again shows no change.
6. **Statement count tests.** Like `tests/storage/batched-reads.test.ts`, check that when the cache is correct, reading the memo box and reading the concept stay within a set number of statements.
7. **Mutation check.** Check once each that the tests above fail when one line that applies writes to the copy is removed, or when the version check is changed to be skipped.
8. **Turning it off.** Make it possible to turn off with an environment variable or a DSN setting (for example `cache=off`), and check that all tests pass with it off. If something is wrong in operation, rawdev turns it off right away.

Check of the start batch (`scratchpad/cache/lockcheck.mjs`, done on a new schema and then dropped): one connection held the task lock, inserted a revision, waited 1.5 seconds and then committed. Meanwhile, the batch of another connection waiting for the lock (BEGIN, settings, lock and version read in one query) saw that revision (seq 2). One batch took 74ms, and the current two round trips (the BEGIN batch and the lock) took 148ms (median of five). When it goes into the product, this check moves into the server DB tests in `tests/storage/`.

## 7. Stage plan

| Stage | Content | Rough size | What it gains |
|---|---|---|---|
| 0 | Start batch: BEGIN, settings, lock and version read in one round trip. `latestRevision()` from that value | 30 lines in postgres.ts, 1 test | 1 to 2 statements per storage transaction |
| 1 | Memos and common records: all stage 1 rows of section 2.2, put in after commit, catch-up, limit, turning off, shadow check | A new file store/cache.ts and about 400 lines in sql.ts, about 300 lines of tests | Memo box read from 48 statements, 4.2 s to 8 statements, 0.65 s; screen re-read from 86 statements, 7.1 s to 33 statements, 2.1 s; write requests no longer receive 1.5MB of records |
| 2 | Full revision rows and full changes (looked up by id): remaining revisions, the last move revision, merge's later changes, rollback | About 150 lines, about 100 lines of tests | The difference between the "Stage 1" and "Stages 1 and 2" columns of the table in section 4.2 (a person's small edit from 31 to 21 statements, screen re-read from 33 to 24 statements) |
| 3 | Reduce the access key check (the option chosen in section 8 item 5) | About 50 lines | 2 to 3 statements per request |
| 4 | Cache of progress records (if section 8 item 6 decides to do it) | 1 migration and about 200 lines | Up to 13 statements per request |
| Separate | Insert several rows in one statement | Per write method | Writes of merging requests and rollbacks |

Stage 0 is correct even without the cache and is small, so it can be done first. Stage 1 uses the version read of stage 0.

## 8. What rawdev has to decide

1. **Where should the cache go?** (a) Inside the storage layer, in `SqlDocTx` shared by both DBs (b) Above the storage layer, with the engine and reads remembering results (c) Only in the PostgreSQL implementation. Recommended: (a). The engine and reads do not change, and imitating SQL results right next to the SQL makes them easy to compare (section 2.1).
2. **How to know about writes from another computer?** (a) Read the task's last revision in every storage transaction (carried in the start batch, so no extra statement) (b) Add a new version row per task and increment it on every write (c) LISTEN/NOTIFY. Recommended: (a). No migration, and writes by old cores on other computers are also noticed. (c) cannot be used on Neon's pooled address and stays wrong if a notice is missed (section 3.8).
3. **Turn it on for SQLite too?** (a) Turn it on for both DBs (b) PostgreSQL only. Recommended: (a). The time gain on SQLite is small, but the same code goes through every test.
4. **Memory limit?** (a) 64MB of text per core, and when exceeded discard starting from the task least recently used (b) A limit by number of tasks (for example 8) (c) No limit. Recommended: (a). One novel task is 3MB to 5MB of text.
5. **What to do about the access key check (3 statements per request when schema is given in the DSN)?** (a) Do not cache, and bundle BEGIN, settings, key read and COMMIT into one round trip (3 statements become 1, and a revoked key is blocked immediately) (b) Keep it in memory for 60 seconds (0 statements, a key revoked on another computer works for up to 60 seconds) (c) As now. Recommended: (a). There is no window in which a revoked key still works.
6. **Cache progress records too (requests, conflicts, notices, move proposals, counters)?** (a) Not now (b) Add a per-task write number that the DB itself increments on every write (a migration and a DB `CREATE TRIGGER`, which also increments on writes by old cores). Recommended: (a). Decide again after looking at the statements left after stages 1 and 2.
7. **Scope of the first stage?** (a) Stages 0 and 1 (memos and common records) (b) Stage 0 only first (c) The whole prototype (stages 1 and 2). Recommended: (a). It gets most of the gain for the memo box and screen reads, and stage 2 is added in a small step on top of the tests of stage 1.
