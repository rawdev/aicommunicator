# Storage

> English translation of [the Korean original](../../ko/design/storage.md). The Korean file is the source.

This document covers where and how work (a work's history, memos, results and files) is stored. The person adds and chooses stores on the screen, and exports and imports works. Over MCP, the AI sees only the work list and store names. It does not see connection addresses or folder paths. The other modules in the core (engine, history, merging, reading) know only one storage interface. They do not know whether the store is SQLite or a server database.

## 1. The storage interface

1. Storage sits behind the `Storage` interface. `openStorage(dsn)` opens a store from one connection address (DSN). A DSN has the form `sqlite:<file>`, `postgres://` or `postgresql://`, `mysql://`, or `sqlserver://`. Any other form is refused.
2. Reading and writing for one work is handled by one `transaction(documentId, work)`. This is called a "storage transaction". Inside a storage transaction, only the methods of `DocTx` (such as `insertRevision`, `changesOf`, `openConflicts`, `putBlob`) are called, and `Storage` is not called again. Calling it again is an immediate error. Using the `tx` of a finished storage transaction is also an error. This is because SQLite runs storage calls one at a time, so a nested call would wait on itself and hang.
3. Nothing outside is called inside a storage transaction. Calls to outside tools, file reads, network and PNG drawing happen outside the storage transaction. Breaking this does not corrupt data, but other requests stall in the meantime.
4. Methods are named for what they do, and SQL lives only inside the storage implementation. There is one set of SQL, in SQLite syntax, in `store/sql.ts`, and for server databases a small dialect layer translates that SQL. No ORM is used. JSON columns are stored as text (TEXT) in every database, and the text received is stored and returned as is.
5. All stored JSON and all JSON that produces a digest is made by `canonicalJson` (packages/protocol). Serialization happens only in this one place, so the same bytes come back from any database.
6. A read-only storage transaction (`{ readOnly: true }`) refuses write methods before any statement is sent. On a server database it reads the state at one point in time without waiting for the work's lock. Today the reads of `aic watch` use it.
7. The schema version is kept in the `schema_migrations` table. Migration numbers are the same in every database, and the last number today is 11.
8. A blob is named by the sha256 of its content. Putting the same content in twice gives one blob, and it is saved with the storage transaction. If the storage transaction is thrown away, the blob does not remain either.

## 2. Kinds of stores

### 2.1 SQLite folder

- One `aic.sqlite` file in the chosen folder is the store. If the file does not exist it is created. If it exists it is opened and the works in it are added to the list. One folder is one store.
- The default store is `aic.sqlite` in the data folder (or the one given with `--db`). The data folder is `%USERPROFILE%\.aic` on Windows (the old default folder `%LOCALAPPDATA%\aic` if that one does not exist and the old one does, [install-and-cli.md](install-and-cli.md) section 3.1), `~/.aic` on macOS, and `$XDG_DATA_HOME/aic` on Linux (`~/.aic` if that is not set), and it can be changed with `AIC_HOME` or `--data`.
- Nothing needs to be installed or signed up for. In exchange, it opens only on that computer and has no automatic backup (section 10).
- One SQLite file is used by one process. All storage calls inside the process run one at a time, in order. This is because transactions cannot overlap on one better-sqlite3 connection. If another process is using the same file, the request waits 5 seconds and is then refused with `STORE_BUSY`. Data is not corrupted, but this is not a recommended way to run.
- The originals of files over 10MB are kept in a `large-files` folder next to the SQLite file (`<file name>.large-files` if the file name is not `aic.sqlite`). Details are in section 7 of [Memos and files](memos-and-files.md).

### 2.2 PostgreSQL

- The person registers it with a name and a connection address on the store screen of the global settings. The connection address is kept only in the secret file (section 11).
- If it is placed on an internet database service, several computers can open the same work, and it survives if a computer breaks. In exchange, it needs a sign-up, may cost money depending on use, and does not open when the internet is down.
- Each storage transaction borrows one connection from the connection pool. A work's storage transaction takes that work's lock (`pg_advisory_xact_lock`) as its first statement. So even when several cores use the same database, one work is handled one request at a time, and different works run together. The lock number is the first 8 bytes of the sha256 of the text made by joining the schema name and the work id.
- If the connection address carries `schema=<name>`, which only AIC reads, every statement runs in that schema. The schema must be created in advance. PgBouncer's transaction mode (Neon's pooled address) does not accept settings made when a connection is opened, so all settings are applied with `SET LOCAL` inside the transaction.
- A NUL character cannot be put in a text column. If a NUL character arrives in a text column such as a title or a name, that storage transaction is thrown away and an error is returned.
- The originals of large files are kept in the `large_files` table as rows split into 4MB pieces.
- On a remote database each statement is one round trip (about 75ms), so there are several devices that reduce the number of statements. The start of a storage transaction (`BEGIN`, the lock, reading the work's last revision) and five small reads (open conflicts, open switch proposals, participants, and the two tables for current selections) are sent in one round trip. Several revisions and records are read with one statement, and several rows are inserted with one statement. A storage transaction that only read does not wait for COMMIT (AiAkiv evt_d076434fbaab473babacfe4e26141881, 2026-11-30). The core cache in section 7 comes on top of this.

### 2.3 MySQL and SQL Server

- You do not paste a connection address. The person enters the host, port (default 3306, 1433), user, password, "Encrypted connection" (on by default) and "Do not verify the server certificate" (off by default), and clicks [Log in]. A list of the databases that login can see appears. The person picks one, enters a store name, and clicks [Add]. If the login has no permission to read the list, or the list is empty, a field appears for typing the database name directly.
- The core registers the store only after it has connected to the chosen database and tried to create or migrate the tables.
- Supported versions are MySQL 8.0.19 or later, SQL Server 2019 or later, and Azure SQL Database. MariaDB is not accepted. A lower version is refused with `server_too_old` when opened.
- SQL Server supports only SQL logins (user and password). Azure AD (Entra ID) logins and Always Encrypted cannot be used. Shipping the drivers as they are would add 66MB to the install size, so each of the two drivers was bundled into one file and the Azure modules were left out, which added only about 2MB.
- The drivers are `mysql2` and `mssql`, and each is loaded only when a store of that kind is opened. In the install package they are `dist/drivers/mysql2.cjs` and `dist/drivers/mssql.cjs`.
- The work lock is a row lock on the lock table `aic_locks` in MySQL and `sp_getapplock` in SQL Server. The wait is 30 seconds. So that text order and comparison match the byte order of SQLite, key columns use `VARBINARY(512)` in MySQL and the UTF-8 collation `Latin1_General_100_BIN2_UTF8` in SQL Server.
- After the store is added, the password is kept in the secret file as part of one connection address that the core builds (`mysql://user:password@host:port/DB?...`, `sqlserver://...`). This way commands such as `--db` and `aic copy-db` work in the same form for every kind.
- Changing the login (`POST /api/storages/<name>/login`) happens only after the store has been opened with the new login. If the password field is left empty, the saved password is used, but only when the host, port and user are the same. This is so a saved password is never sent to a different server.

## 3. Opening several stores together

1. **Each work has a store.** One core opens all registered stores, and the work list shows the works of all stores combined. Once created, a work stays in that store.
2. **The store list.** The SQLite folders the person chose and the names of registered server databases are kept in `storages.json` in the data folder. This file has no secrets.
3. **The name of the default store.** In the current core, the default store's name is `Default`. Looking it up by the old core's name `기본` also finds the default store. If an old list has a store the person named `Default`, the default store uses `기본`. Stores the person registers cannot use either name. The screen shows the default SQLite store as "로컬" on the Korean screen ("Local" on the English screen), and if the default store is a server database, as "기본" ("Default").
4. **Prefixes.** Several computers can share one PostgreSQL, so each store may have a `doc-1`. So outside the core (screen API, MCP, addresses), works in stores other than the default store appear with a prefixed id (`s1~doc-1`), and inside the store the original id is kept. Prefixes go in order: `s1`, `s2` for SQLite, `p1` for PostgreSQL, `my1` for MySQL, `ms1` for SQL Server. The prefix is decided at registration and kept in `storages.json`, and if a store is removed from the list and the same place is added again, it gets the same prefix. Whether it is the same place is judged by the folder path for SQLite, and for server databases by the sha256 of the kind, host, port, database name and user (and also the schema for PostgreSQL). The password is not included.
5. **Participants, connection IDs.** The hashes of connection IDs are kept only in the default store. Participants must be readable inside a work, so they are put into every store when a store is opened and when a participant is created.
6. **Stores that could not be opened.** A store whose server is down or whose folder was deleted is skipped, and the work list and global settings show that it could not be opened. The other stores are used as usual. The reopen button (`reopen`) on the store screen opens it again.
7. **What the AI sees.** `list_documents` and `describe_document` include the store name. Connection addresses and folder paths are not shown. For a folder, only the last folder name is shown.

## 4. Choosing and changing stores

1. **New work.** On the first screen, clicking a kind icon and pressing Enter on the name (a default name is filled in) creates the work in the default store. Only when there are two or more stores does a field for choosing the save location appear. The AI's `create_document` does not create the work directly. It opens a "work to start" and shows the same selection window on the person's screen. When the person chooses, `aic watch` tells the AI.
2. **The same name continues the work.** A work's name is its title and does not repeat within one store. If the chosen store has a work with that name, no new work is made and that work opens. In a store that got two or more works with the same title before this rule, the person picks one (`duplicate_title`).
3. **The store screen.** On the store screen of the global settings, each store is one row. A row has a kind icon, the name, the number of works, and icon buttons (export all, import all; for a server database, a connection test and changing the connection address or login; reopen if it could not be opened; remove from the list if it is not the default). The add buttons are "+ Folder" and "+ Database", and inside Database you choose PostgreSQL, MySQL or SQL Server. Adding a folder and adding a database are only on this screen.
4. **Choosing a folder.** The browser does not give the full path of a folder, so the screen browses folders through an API in which the core returns the folder list of this computer (`GET /api/folders?path=`, person's connection ID only). The path can also be typed directly.
5. **Removing from the list.** Works in files and databases are not deleted. Removing a store that still has works needs confirmation (`has_documents`). If the same place is registered again, its works appear in the list again.
6. **Changing the connection address and login.** PostgreSQL has change connection address (`dsn`), and MySQL and SQL Server have change login (`login`). If the key of the same place changes, all external link logins tied to that store are deleted. If only the password changes, it is the same database, so the logins are kept (section 11).
7. **Plain explanations.** The ? button ("Learn about save locations") in the selection window and on the store screen explains the differences between save locations in plain words. It introduces the home pages of Neon and Supabase as cloud database providers, says that sign-up is needed and that it may cost money, and shows a prompt to ask an AI, with a copy button. This is because AIC must be usable by people who do not know IT. The AI is told to guide people to put the connection address into the store field on the screen, not to paste it into the conversation.
8. **Screen API.** Reads are `GET /api/storages` (the full path of SQLite folders and the login details of server databases only for the person's connection ID), `GET /api/storages/<name>/documents` and `GET /api/home`. Those that accept only the person's connection ID are `POST /api/storages` (`folder` if the kind is sqlite, `name` and `dsn` if postgres, the login fields if mysql or mssql), `POST /api/storages/databases` (the database list), `POST /api/storages/test`, `POST /api/storages/<name>/dsn`, `login`, `reopen`, `remove` and `open-folder`.
9. **Refusal reasons.** `sync_folder` (inside a sync folder, section 5), `appdata_folder` (under AppData on Windows, section 5.1), `has_documents`, `duplicate_title`, `connect_failed`, `login_failed`, `login_rejected` (reading the list on SQL Server), `server_too_old`, `kind_unknown`, `host_required`, `host_bad`, `port_bad`, `user_required`, `database_required`, `database_bad`, `database_taken`, `login_not_saved`, `login_change_failed`. Error text shows only the form, host, port and database name of the connection address, never the user or password (`describeDsn`, `hideDsn`).

## 5. Sync folder warning

- If the SQLite folder the person chose is inside a folder that uploads and downloads files automatically, such as Google Drive, OneDrive or Dropbox, AIC does not block it but warns. The sync program may move the store file in use and the working files next to it separately, which can corrupt the file or overwrite changes from two computers. The warning says in plain words to use it on one computer only and not open it on another computer meanwhile, and to use a cloud database to work from several computers.
- The folder is chosen only when the person clicks [Use this folder anyway] (the API refuses with `sync_folder` if sent without `confirmSync`).
- Detection checks whether the path is inside a known sync folder (Google Drive's "내 드라이브" and "My Drive", the folders in the environment variables `OneDrive`, `OneDriveConsumer` and `OneDriveCommercial`, and the folder that Dropbox's `info.json` points to) (`syncServiceOf` in `store/folders.ts`). It is not a promise to catch cases it cannot detect.
- This warning has nothing to do with AIC's backup feature. The feature in which AIC backed up to a sync folder has been removed (section 10).

### 5.1 Folders under AppData are refused (Windows, rawdev 2026-12-08)

- If the SQLite folder the person chose is under `%USERPROFILE%\AppData`, it is refused with `appdata_folder`. This covers `%LOCALAPPDATA%`, `%APPDATA%` and anything else under AppData such as LocalLow, and also `%LOCALAPPDATA%` and `%APPDATA%` moved somewhere else. Case, separators and `..` are normalized before checking (`underAppData` in `store/folders.ts`).
- Apps installed from the Microsoft Store (such as Claude Desktop) and the processes they start write files under it to a copy of the app's own, so the store would be split in two ([install-and-cli.md](install-and-cli.md) section 3.1). Unlike a sync folder, this is not a risk the person can choose to accept but data being split, so there is no [Use anyway], and it is refused even with `confirmSync`. It is checked before the sync folder check, so a folder that hits both gets `appdata_folder`.
- The only place a new SQLite store is created is "+ Folder" on the storage screen (`POST /api/storages`, `addSqlite`). The folder list API (`GET /api/folders`) only shows folders, and work folders get no SQLite file, so they are not blocked.
- Stores already registered under AppData are still opened, so the person does not think their works are lost, and the core start log and `aic status` get a note recommending a move. If there is a copy with the same relative path, the note gives its path and the steps to fix it. The default store in the data folder is covered by section 3.1 of the install document, and `--db sqlite:<path under AppData>` is only reported in the start log.

## 6. Locks and waiting

- Requests for the same work are handled one at a time. Requests in the same process wait their turn inside the process before borrowing a connection, and this wait has no time limit. So the requests of one work never take up the whole connection pool.
- While a core in another process or on another computer holds the lock for the same work, the wait is 5 seconds for SQLite and 30 seconds for a server database (`busyTimeoutMs`). After that it is `STORE_BUSY`. The text means: "A core in another computer or process is using the same work, and the wait timed out. Nothing was changed. Try again in a moment." Deadlocks and serialization failures are also `STORE_BUSY`.
- The wait on a server database is 30 seconds because even a normal storage transaction can take several seconds on a remote database.
- Changing participants and keys, migrations, and moving stores use one global lock that is not tied to any work.

## 7. The core cache

On remote PostgreSQL, the number of statements decides how long a request takes. Even after reads were bundled, reading the memo box took 4 seconds, and rereading the screen after a notice took 7 seconds. This was because every request fetched all shared records again (1.5MB in a large work) along with the reference index. So the current state of a work, and parts of the records that are only ever added to, are kept in the memory of the core process. The cache lives inside the storage layer and is on for both SQLite and server databases. The engine, history, merging and reading do not know about the cache.

1. **What it keeps.** For each work: the shared records, each participant's overlay, branches, a summary of every revision, the whole reference index, the short form of changes, and whether the work exists. For each store: participants that were looked up. Also the results of statements that read only the revisions, changes and merges tables (up to 512KB per result and 4MB per work).
2. **The version marker.** The id, order (seq) and creation time of that work's last revision. The cached tables change only in a storage transaction that inserts a revision, so writes by a core on another computer are also noticed through the last revision.
3. **When it is used.** A storage transaction takes the cache only when the version marker it read at the start matches the cache. What it takes becomes that storage transaction's copy, and writes are applied only to the copy. Only after COMMIT succeeds is it put back as the cache for the new version marker. If it fails, or the result is unknown, it is not put back. Correctness is guarded by the version check in each storage transaction. The cache is only for speed.
4. **Catching up.** If the version marker has moved ahead, only the new rows of the add-only tables are read and added on top (3 statements). If there are more than 200 new revisions, or the cache's last revision is not in the database, the cache is thrown away and read fresh.
5. **Limit.** 64MB per store. Beyond that, the cache of the work that has gone unused the longest is thrown away. When a store is reopened or changed, it starts with an empty cache, and it is cleared after an import of everything and after a move.
6. **What is not cached.** Connection IDs (revoking one must block at once, so they are read from the database on every request, but bundled into one round trip), progress records that change without a revision (requests, conflicts, notices, switch proposals, selections, generations, results, outputs, external link tables, blobs), and the work's name.
7. **Turning it off and checking.** `AIC_CACHE=off` turns it off. This is for switching it off at once if something looks wrong in operation. With `AIC_CACHE_CHECK=1`, every method answered from memory is also read from the database and compared, and it throws if they differ (used only in tests).
8. **The rule.** If you write code that changes a cached table without a revision, caches in other processes will not know about it. When you add or change a write method for those tables, run `tests/storage/cache.test.ts` and `AIC_CACHE_CHECK=1 npm test`. This rule is why the markers withdrawn by the person's undo are also kept as a revision (section 8 of [History and merging](history-and-merge.md)).

## 8. Moving stores

- `aic copy-db --to <DSN> [--from <DSN>]` moves every table of a storage database into an empty database. Without `--from`, the source is `aic.sqlite` in the data folder. Every direction (among SQLite, PostgreSQL, MySQL and SQL Server) works through the same methods.
- It is used without starting the core. If a core is running on the data folder of the SQLite file being moved, it does not run. If the destination tables have even one row, it is refused.
- The order is: first check what must be refused (schema version, tables and columns, whether the destination is empty), then move the originals of large files, then move the tables in one transaction. The originals are moved before the tables because if the tables were moved first and moving the originals failed, the destination would no longer be empty and the same command could not be run again.
- The source is read at one point in time with one read transaction. The destination is filled in one transaction that holds the global lock, then read back, and the row count and the sha256 of the bytes are compared for each table. If they differ, everything inserted is thrown away. Originals are checked by sha256 and byte count.
- Connection ID hashes are moved too, so `keys.json` in the same data folder still works with the moved database.

## 9. Export and import

1. **A whole store.** [Export all] on the store screen and `aic export --out <file> [--storage <name>]` turn a whole store into one ordinary AIC SQLite file (`GET /api/storages/<name>/export`, person's connection ID only). It first asks where to save (in browsers without that window, the downloads folder). Connection ID hashes are not included. The originals of large files are not moved. Their number and size are reported instead. Files of work folders are not included either, and their number is reported (`x-aic-folder-left`, [Work folder](work-folder.md) section 10 item 3).
2. **One work.** The export button on a work list row, `aic export <work id> --out <file> [--originals] [--folder-files]`, and `GET /api/documents/<id>/export`. One work is put in the same kind of SQLite file. It holds that work's rows, the participants who appear in that work, the list of plugins that work uses, and the blobs that work's rows point to. Connection IDs, connection definitions and auth values, and other works are not included. The file holds not just the current state but the whole history (deleted things, memos, external link records), and the export says so. This is so the receiver can use undo and history reading as they are. One SQLite file never holds files of the work folder, and the export reports how many there are (`x-aic-folder-left`).
3. **A work bundle (zip).** Work export on the screen makes one `aic-<work name>-<YYYYMMDD>.zip` (`?bundle=1`; for the command, when the name ends in `.zip`). Inside are the guide file `README.txt` (English and Korean) for people who do not know AIC, the work file `work.sqlite`, and `outputs/`, which holds results taken out as ordinary files. The large originals `originals/` and the files of the work folder `folder/` are included only when the person chooses (`?originals=1`, `?folder=1`; for the command, `--originals`, `--folder-files`). `folder/` holds only the files the work (and an archive work exported with it) recorded and the result files written to the folder, with their paths in the folder; other files in the folder and files that may hold secrets are never included ([Work folder](work-folder.md) section 10 item 1). The guide file does not include the exporter's computer name, paths, keys or account name. zip64 is not used, so bundles over 4GB are not made. The SQLite file is kept as it is rather than converted to JSON so that import does not have to read two formats. The contents of `outputs/` are in section 9 of [Memos and files](memos-and-files.md).
4. **Import.** The import button on the screen (file picker and drag and drop), the selection window of starting work, `aic import <file> [--storage <name>] [--yes]`, and `POST /api/storages/<name>/import[?check=1]` all accept both SQLite files and zip bundles. The kind is told from the first bytes of the file. For a zip, only the one `work.sqlite` at the top, the `originals/` entries that work points to, and the `folder/` entries at paths the work recorded are read. When the import goes to a SQLite store, `folder/` is unpacked into the default folder of the new work (`<data folder>/works/<new work id>/`), and that folder is set ([Work folder](work-folder.md) section 10 item 2). First, `check=1` shows what will be done, and nothing is inserted until the person clicks [Import].
5. **Import rules.**
   - If a work id collides, a new id of the form `doc-<number>` is given, and if the same name exists, " (imported)" or " (imported 2)" is added. Importing the same work twice does not merge it. It makes a copy.
   - A participant with the same id and the same kind is used as is, and a missing one is added. The same id with a different kind is refused. The default participant ids are the same for everyone, so on the receiver's screen the giver's changes also appear under the receiver's name.
   - Connection IDs are not imported. A blob that already exists is not inserted again.
   - For the plugin list, the higher version is kept. Plugins not on this computer are downloaded and installed, and the core restarts. If they cannot be downloaded, the work still comes in and only that screen does not open.
   - If the file's schema version is lower, a temporary copy is upgraded to the current version and imported (the received file is not changed). If it is higher, it is refused with a message to update aic to a new version.
   - Everything is inserted in one transaction that holds the store's global lock, then read back, and row counts and sha256 are compared. If they differ, everything is thrown away. Work ids written inside JSON columns or blobs are not changed.
6. **A zip from someone else is untrusted input.** Encryption, zip64, multiple parts, compression other than stored and deflate, files with a broken structure, and files that turn out not to be SQLite when unpacked are refused (`INVALID_INPUT`). The limits are 10,000 entries, 1GB for `work.sqlite`, 1GB per original, and 4GB in total (`RESOURCE_LIMIT`). No file is created from a name inside the zip. Only `folder/` must be unpacked at paths inside the folder, so it is checked more strictly. If any one of its entries has `..`, an absolute path, a drive letter, `\`, a character or name Windows forbids, the name of a file that may hold secrets, a path inside a folder whose name starts with a dot, the marker file, a name not in UTF-8, or the same name twice apart from letter case, the whole bundle is refused. Only entries exactly at a path the imported work recorded are unpacked (the rest are only counted), and their size and sha256 must match the record. The limits are the same as for originals: 1GB each and 4GB in total. The core first unpacks them into an empty temporary folder it makes inside the data folder, and moves it to the work's folder after the work is inserted. If the work cannot be inserted, the temporary folder is deleted.

## 10. Backup and several computers

1. **There is no automatic backup.** The work in a SQLite store lives only in that file. "Save location" at the bottom of the first screen and the open work window shows the full path of `aic.sqlite` for each open store (only for the person's connection ID), and says "Work is saved only in this file, and there is no automatic backup."
2. **Save a copy.** [Save a copy] on that row saves the whole store as one file (the same address as export all). [Open folder] opens that folder in the file manager (`POST /api/storages/<name>/open-folder`).
3. **The sync folder was removed (2026-11-25).** Before, the default store was backed up to a folder such as Google Drive every 5 minutes and at shutdown, and at startup a newer copy from another computer was brought in. It was removed because when the computer shut down while the core was running in the background, the last backup could not be uploaded, and the other computer had to wait 15 minutes. The `--sync` option, `AIC_SYNC_DIR` and `sync.json` in the data folder are no longer read. Leftover files and `data/backups` are not touched.
4. **Moving to another computer.** The person hands over a file made with one-work export or whole-store export directly. To use the same work from several computers together, use a cloud database (server database). Using several computers is the user's choice, not a feature AIC supports through sync.
5. **How to stop the core.** `aic stop` makes the core close its stores and exit on its own through `POST /api/stop`. On closing, the WAL is merged into the main file, so `aic.sqlite` becomes a file that opens on its own. This is because on Windows, stopping by signal ends the process without cleanup.

6. **When several people use one server DB, each person uses their own (rawdev 2026-12-02: "Each on their own. Put it in the design. Edit syncing is a feature of the core, not of the DB").** One store (a SQLite folder, or a schema or database on a server DB) belongs to one person.
   - **The unit of separation.** When several people use one DB server, each person gets one PostgreSQL schema (`schema=<name>` in the connection address, section 2.2), one MySQL database, or, on SQL Server, one schema inside a shared database or one database.
   - **SQL Server schemas (rawdev 2026-12-02 "Can MSSQL use SCHEMA too?", "Build it now").** Which schema is used is set by the login's default schema (`DEFAULT_SCHEMA`), not by the connection address. When the core opens the store, it reads `SCHEMA_NAME()` and mixes it into the name of the work lock (`sp_getapplock`; `dbo` keeps the old name), and it checks whether tables and columns exist only in its own schema with `QUOTENAME(SCHEMA_NAME()) + N'.table'`. This is because a name without a schema falls through to the `dbo` table when it is not in your own schema. If the user's default schema is not `dbo` but the server uses `dbo` (the schema has not been created yet), the core does not open the store and says what to do. sysadmin logins and the database owner always use `dbo`, so they are for one person only. What to prepare for each person is below. Do not give db_owner, db_datareader, db_datawriter, or rights on `dbo` or on someone else's schema.
     ```sql
     -- In master, by the server admin
     CREATE LOGIN alice WITH PASSWORD = N'<password>';
     -- In the shared database
     CREATE USER alice FOR LOGIN alice WITH DEFAULT_SCHEMA = alice;
     GO
     CREATE SCHEMA alice AUTHORIZATION alice;
     GO
     GRANT CREATE TABLE TO alice;
     ```
     Cores that use the same schema are updated together. If a 0.3.18 core and a new core run together on the same schema that is not `dbo`, their lock names differ and they do not wait for each other.
   - **The DB login is what protects it.** The core connects to the DB directly from the person's computer, so even if AIC's code hides other tables, anyone with the same connection details can read them. So each person gets their own DB login, and that login is given rights only to their own schema or database. If people split schemas but share a login, changing the schema name is enough to get into someone else's.
   - **Number of people.** PostgreSQL handles a few hundred schemas without trouble (about 25 tables per person). Each core runs the migrations when it opens its own schema, so they do not all run at once. The limits are that every core has a connection pool, so more people reach the DB's connection limit (use a pooled address), and the admin work of making a login, a schema and rights for each person.
   - **A single table with an owner column (row filtering, RLS) is not used.** That fits when a central server sits in front of the DB. In AIC the core connects to the DB directly, so every statement would have to change, and MySQL has no RLS.
   - **Editing together is done by the core.** Several people editing the same work (cursor, merging, notices) is a feature of the core, not of the DB. To edit together, people do not share one DB; they connect to one core ([cursor](cursor.md), `--lan` in section 12 of [install and the aic command](install-and-cli.md)). Another reason is that participant names are the same in every core (`human-1`, `ai-1`), so if another person's core used the same schema, nobody could tell who changed what.
   - **One person on several computers.** The same person opening their own schema from two computers in turn works as in item 4. The per-work lock (section 6) handles one work at a time.

## 11. secrets.json and secrets

1. **Secrets are not kept in the database.** This is because the database is something that gets exported and moved. Secrets are kept only in `secrets.json` in the data folder. There is one such file per computer, and it is not moved. A person who uses several computers logs in on each computer directly.
2. **Store connection addresses.** The PostgreSQL connection address and the MySQL and SQL Server connection addresses (including the password) are kept in the `storage:<name>` field. Once saved, they are never shown on the screen again and can only be changed. Responses, logs, error text and what the AI sees contain no passwords or connection addresses.
3. **External link credentials.** Fixed values under a connection, such as API keys, are one per computer. What is received through OAuth (client registration details, tokens, pending approvals) is kept per store, in the store name field of `oauthByStorage` under the connection. This is because when the store changes, the person working may change too. An old-form `oauth` field is moved to the default store's entry the first time it is read.
4. **When a store is removed or its database changes**, the logins under that store name are deleted from every connection. This is so a store added again under the same name does not inherit the old account. Details of logging out and per-store logins are covered in the external link documents.

## 12. A store's plugin list

- Each store keeps, in the `storage_plugins` table, the ids and versions of the plugins its works use. They are inserted in the same storage transaction when an instance is created or when a work is written after a plugin version goes up, and a version is changed only when it goes up.
- When the core opens a store, it automatically downloads and installs any plugin in this list that the core does not have or has only in a lower version. This is because of the rule that work is never written with code of a lower version. The download source is the plugin registry site. A work whose plugin could not be downloaded still opens, but the screen and the AI are told that the instance cannot be used.

## 13. Environment variables and commands

| Name | What it does |
| --- | --- |
| `--db <DSN>` | The connection address of the default store. Without it, `sqlite:<data folder>/aic.sqlite` |
| `--data`, `AIC_HOME` | The data folder |
| `AIC_CACHE=off` | Turns off the core cache |
| `AIC_CACHE_CHECK=1` | Compares values answered by the cache with the database (for tests) |
| `AIC_TEST_DSN`, `AIC_TEST_MYSQL_DSN`, `AIC_TEST_MSSQL_DSN` | Runs the server database storage tests on that server. Each run creates a new schema or database and deletes it at the end |

## 14. Where the code is

- `packages/core/src/store/store.ts`: the `Storage` and `DocTx` interfaces and `openStorage`.
- `packages/core/src/store/sql.ts`: the one set of SQL, table definitions, migrations (`MIGRATIONS`), `SqlDocTx`.
- `packages/core/src/store/sqlite.ts`, `postgres.ts`, `mysql.ts`, `mssql.ts`, `server-db.ts`: storage implementations and dialect layers. What the three server databases share is in `server-db.ts`.
- `packages/core/src/store/routing.ts`: `RoutedStorage`, which opens several stores together, the default store name, and prefixes.
- `packages/core/src/store/storages.ts`: the store list (`StorageCatalog`), registration, login, refusal reasons.
- `packages/core/src/store/folders.ts`: folder lists and sync folder detection.
- `packages/core/src/store/cache.ts`: the core cache.
- `packages/core/src/store/copy.ts`: moving stores. `transfer.ts`: export and import. `bundle.ts`: zip bundles and the guide file. `large-files.ts`: the folder for large originals in SQLite.
- Tests: `tests/storage/` (storage implementations, cache, moving, export, bundles), `tests/e2e/storage-login.test.ts`.

## 15. Decision records

- [999 section 4.1](../history/999_decisions.md): when several people use a server DB, each uses their own, and editing together is a feature of the core (section 10, item 6)
- [999 section 3.3, save locations](../history/999_decisions.md)
- [999 section 4, screens and input](../history/999_decisions.md) (one-work export, zip bundles, removing the sync folder, several computers, per-store logins)
- [032 section 2, the storage interface](../history/032_common_protocol_detail_design.md) (section 2.2 the interface and server databases, section 2.3 moving and whole export, section 2.4 a save location per work, section 2.5 the core cache)
- [032 section 35, starting work](../history/032_common_protocol_detail_design.md) (section 35.3 one-work export, section 35.5 removing the sync folder, section 35.6 zip bundles)
- [032 section 45, MySQL and SQL Server stores](../history/032_common_protocol_detail_design.md)
- [032 section 46, external link logins per store](../history/032_common_protocol_detail_design.md)
- [Core cache draft](../history/draft_core_cache.md)
- [035 install design](../history/035_install_design.md) (section 5 data folder, section 13 the old sync folder)
- AiAkiv evt_d076434fbaab473babacfe4e26141881 (2026-11-30, reducing round trips on PostgreSQL)
