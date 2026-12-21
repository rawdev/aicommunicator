# Draft design for a bundle to continue on another computer

> English translation of [the Korean original](../../ko/history/draft_work_handoff.md). The Korean file is the source.

Status: draft (2026-12-21). rawdev asked for the four things in section 1, and decided A, B and C of section 8 as proposed ("go as proposed", 2026-12-21). The code places were read from main on 2026-12-21 (commit 227a731). It was built on 2026-12-21 in main commit 58816a4 (before the version was raised), and what was decided differently from the draft is in section 10. The current behavior is written in [storage.md](../design/storage.md) section 9 items 7 to 9, [work-folder.md](../design/work-folder.md) section 10 item 4, [install-and-cli.md](../design/install-and-cli.md) section 4 and [host-screen.md](../design/host-screen.md) section 2.2 item 12.

## 1. What rawdev asked for

"With the same DB our AIC can work from another PC too. But synced files such as mp4 files cannot be synced through our DB. On top of that, some files do not suit git either."

1. Compress the whole work folder without secret files. Include the files linked to plugins.
2. Include the DB connection information without the password (the full connection address).
3. When importing on the other computer, ask for the password then, if it is needed.
4. Let the person choose where to unpack, and use that place as the work folder.

## 2. Why the current export does not do this

- The work bundle (zip, [storage.md](../design/storage.md) section 9 item 3) holds only `work.sqlite` and the folder files the work recorded. Other files in the folder and the storage connection information are not in it.
- Import always makes a copy with a new id (section 9 item 5). Importing on a computer that uses the same server DB makes one more of the same work.
- zip64 is not used, so a bundle over 4GB is not made. With videos it easily goes over.

The work bundle hands a copy to someone else, and this bundle lets the same person continue the same work on another computer. So the two are kept apart.

## 3. Shape of the bundle

The name is `aic-<work name>-handoff-<YYYYMMDD>.zip`. On the screen it is made with the choice "Continue on another computer" in the work export window, and with the command `aic export <work id> --handoff --out <file>`. Only the person's connection ID can be used (the AI's key gets 403). There is no MCP tool.

1. `handoff.json`: the format version, the work id in the storage, the work name, the storage information of section 4, and the path, size and sha256 of each file in `folder/`.
2. `folder/`: the whole work folder. What is left out:
   - Files caught by the secret file rules ([work-folder.md](../design/work-folder.md) section 7), and files inside folders whose names start with `.` (such as `.git`).
   - Links and junctions pointing outside the folder.
   - `aic-replaced/` (section 6 item 3), so the bundle does not grow each time it goes back and forth.
   - The marker file `.aic-work.json` is included.
   - Files linked to a screen (`sync_file`) can only be inside the work folder (`sync_outside_folder`), so they are included by themselves.
3. `work.sqlite`: included only when the work is in a SQLite storage, because another computer cannot open the same DB. Its shape is the same as the current one-work export.
4. `README.txt`: written in English and Korean like the guide file of the current work bundle, without computer name, paths, keys or account name. It does say that the storage information of section 4 (host, user name) is in `handoff.json`.

## 4. Storage information

- PostgreSQL: only the host, port, DB name, user, schema, and the connection settings decided not to be secret (such as `sslmode`). Other values of the connection address are not included. Unknown values are left out because a password can be in a value such as `password=`.
- MySQL and SQL Server: host, port, database, user, "encrypted connection" and "do not verify the server certificate".
- No password, no full connection address and no value from `secrets.json`.
- The storage name and prefix (such as `p1`) are included only for reference. The receiving computer judges whether it is the same place not by name but by the hash below.
- Whether it is the same place is judged by the hash `storages.ts` uses now (kind, host, port, DB name, user, and for PostgreSQL the schema).

## 5. What export tells

- That the bundle holds the DB host and user name, which are visible if it is given to someone else (section 8 C).
- The number and size of the files included, and the number of files left out because of the secret file rules or because they are links.

## 6. Import

`aic import <file> [--folder <path>]` and import on the screen recognize this bundle by its first bytes and `handoff.json`. A check step (`check=1`) first shows what will be done, and the person must press [Import].

1. **Storage.**
   - If a storage with the same hash is registered on this computer (the default storage included), it is used.
   - If not, the check step shows a password field. The command asks with hidden input. The core registers the storage only after it opens with that password, and keeps the connection address in `storage:<name>` of `secrets.json` as now. If the name is taken, the current registration rules apply.
   - The password is never taken through the conversation with the AI or the AI's tools.
2. **Work.**
   - For a server DB nothing new is made: the same work id in that DB is opened. If that work does not exist, is in the trash or was deleted permanently, the import is refused.
   - For a work in a SQLite storage, `work.sqlite` is imported as a new copy, as now (the copy goes into the default storage and gets a new id).
3. **Where to unpack.**
   - The person chooses. If this computer already has a work folder for that work, that folder is shown as the default.
   - The receiving folder is an empty or missing folder, or a folder whose marker file belongs to the same work. Another work's folder and folders caught by the current folder refusal rules (work-folder.md section 6 item 4) are refused.
   - The check step shows the numbers of new files, same files and files with different content (section 8 A).
   - Files with different content are replaced with the bundle's, and the original files move to `aic-replaced/<YYYYMMDD-HHmmss>/<same path>`. Files only on this computer are not deleted.
   - When everything is unpacked, that folder becomes the work folder of that work on this computer (`work_folders`).
4. **Plugins.** As now, plugins the work uses that are missing are downloaded and installed.
5. **What is left in the DB.** No revision is made in a server DB's work. The only changes are this computer's `work_folders` row and the storage registration.

## 7. The bundle is untrusted input

It follows the `folder/` rules of the current work bundle (storage.md section 9 item 6) as they are. The differences:

- Instead of unpacking only recorded paths, only entries in the list of `handoff.json` are unpacked, and their size and sha256 must match the list. If there is an entry not in the list, or a listed entry is missing, the whole bundle is refused.
- A name in the list that the receiving computer's secret file rules catch is refused.
- Files are first unpacked into an empty temporary folder inside the data folder, all checked, and then moved to the receiving folder. On failure the temporary folder is deleted. Free space at the destination is checked before unpacking.
- A large bundle is not loaded into memory. Export and import (including uploads from the screen) both stream to files.

## 8. What rawdev decided (2026-12-21, "go as proposed")

- **A. Importing again into the same folder.** The check step shows the numbers of new files, same files and different files. Different files are replaced with the bundle's, and the original files move to `aic-replaced/<date>/`. Files only on this computer are not deleted (section 6 item 3).
- **B. Bundles over 4GB.** Because of videos, zip64 is written and read. Not only this bundle but also the current work bundle uses the same code. The limits are 100,000 entries and 256GB in total, and the other refusal rules of the current bundle (encryption, multiple parts, unknown compression) stay.
- **C. Exposed information.** The DB host and user name in the bundle are accepted, and the screen and the command say so at export (section 5).

## 9. What is not done

- Sync that moves or watches automatically. The person exports, hands over and imports (the same as the decisions of storage.md section 10 items 3 and 4).
- Deleting files that are only on this computer.
- An option to include the password in the bundle.
- An MCP tool for the AI.

## 10. What the implementation decided (2026-12-21)

What the implementation (opus-implementer-high) did differently from the draft or decided further.

1. The name of a storage newly registered at import is the name written in the bundle, with " 2" added if it is taken. There is no field to type a name.
2. Links and junctions are all left out, wherever they point, because it is hard to tell safely whether they point inside.
3. Folders starting with a dot are reported as a number of folders left out.
4. `.aic-work.json` is in the bundle but is not unpacked. The receiving core writes its own marker file.
5. Import from the command line does not upload the bundle; it gives the core the path on this computer, because the core accepts only connections from this computer.
6. The bundle of a SQLite work also holds the originals of large files.
7. An archive work uses its original work's folder, so it is not exported, and the person is told to export the original work (`handoff_archive`).
8. Putting the bundle of a SQLite work into the folder of a copy imported earlier is refused (`folder_nested`, `folder_other_work`), because each copy is a different work.
9. Temporary places: unpacking uses `data/works/.aic-import-*`, bundles uploaded by the screen go to `data/handoff-uploads` (deleted after 6 hours), and temporary files of screen export go to `data/handoff-tmp`.
10. The host name keeps the letter case it was written with in the bundle, and is changed to lower case only when comparing whether it is the same place.
11. A browser with no window for choosing where to save does not save, so that a large bundle is not collected in memory, and shows `aic export <id> --handoff --out <file>` instead.
12. The fields of a PostgreSQL connection address included in the bundle are `sslmode`, `ssl`, `uselibpqcompat`, `connect_timeout`, `target_session_attrs` and `schema`.

Not verified: registration and password refusal on real PostgreSQL, MySQL and SQL Server (only tests that imitate them with SQLite ran), the password field on the screen, the hidden input on the command line, real files over 4GB, and the time limit when a browser uploads a very large bundle (the Node default of 300 seconds).
