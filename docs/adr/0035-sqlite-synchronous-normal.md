# 0035 — The database does not wait for the disk at every commit

## Context

The database is opened in WAL mode (`src/core/db.js`) with SQLite's default `synchronous = FULL`: every commit waits until the disk has confirmed the write. The thread that waits is the Electron main process, which is also the window, the tray, the HTTP server and the job runner. Commits are frequent: every saved transcript segment, the lock heartbeat (every 30 s), every setting, every status change of a job.

Measured on this development machine (NVMe, ext4, 1,000 single-row commits, `node:sqlite`): FULL 0.30 ms per commit, NORMAL 0.009 ms (about 30 times less). On a fast disk that is small. On a spinning disk, an encrypted or network folder, or a disk under load, a forced write costs milliseconds to tens of milliseconds, each of them on the main thread.

In WAL mode SQLite documents `synchronous = NORMAL` as safe against corruption: the write-ahead log is synced at checkpoints instead of at every commit. What it gives up is durability of the most recent commits after a power cut or an operating-system crash: they can be lost, but the file stays consistent.

## Decision

`open()` sets `PRAGMA synchronous = NORMAL` next to `journal_mode = WAL`. Nothing else about how the database is opened changes (foreign keys on, 5 s busy timeout). `test/db-pragmas.test.js` pins it.

## Consequences

- A power cut or an OS crash while recording can lose the last commits (the last few transcript lines, or a setting changed seconds before). The app closing or crashing loses nothing: the data is in the operating system's hands once the commit returns. The recording's audio spool is separate.
- The file is never corrupted by this setting, and the integrity check after reopening is part of the test.
- The saved copy before a schema migration (`VACUUM INTO`, `docs/adr/0001-brain-data-model.md`) is unaffected: it runs before anything else writes.
- If a user ever loses more than the last commits, the setting is one line to take back (`synchronous = FULL`); there is no stored state to migrate.
- Not changed, because it was not measured: `cache_size`, `temp_store`, `mmap_size`.
