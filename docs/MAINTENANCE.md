# SQLite backup, restore and retention

## Runtime files

The default database is data/thermostat.db; DB_PATH overrides it. SQLite may
also create WAL and SHM sidecar files. Do not copy just the main file while
the backend is writing. Keep the database and credentials outside Git.

## Backup

```bash
npm run backup -- /path/to/thermostat.db /path/to/new-backup.db
```

The source must exist and the destination must not exist. With no arguments,
backup uses DB_PATH or the default database and an adjacent backups directory.
The native SQLite backup operation creates a consistent snapshot; the script
checks integrity, foreign keys and exact current schema version before publishing
the file without overwriting an existing backup. Review the reported path and
schemaVersion. Keep the backup private.

The current backup/restore utility verifies schema v3 exactly. When upgrading a
database from an earlier schema, obtain an independently verified SQLite backup
compatible with the old version before opening it with a newer backend.
Do not assume the current tool supports arbitrary old schemas.

## Restore

Restore to a new file, never directly over a running database:

```bash
npm run restore -- /path/to/new-backup.db /path/to/restored-test.db
```

Run tests against the restored copy on a separate port, verify integrity,
device history and command history. Starting a backend on the restored copy
will recover interrupted commands, not reactivate them. Stop the production
backend before changing its configured DB_PATH. Do not overwrite or delete
the prior production database before successful verification.

## Retention and manual archiving

Raw telemetry retention is 730 complete UTC days before the current UTC day.
Dry run (read-only, no backup or deletion):

```bash
npm run archive -- /path/to/thermostat.db
```

Review totalSamples, eligibleSamples, retainedSamples and affected devices.
Only after a separate backup and verification, and in a controlled maintenance
window with the backend stopped, use the explicit apply option:

```bash
npm run archive -- /path/to/thermostat.db --apply
```

Apply checks schema, obtains a write lock, creates and verifies a pre-archive
backup, merges aggregates and deletes old raw samples in one transaction.
If backup or archival fails, raw data is not intentionally deleted. The
automatic pre-archive backup is kept even if later work fails. Repeat dry run
to verify retained counts. Archived raw samples are no longer available from
the raw history API, but daily statistics and pre-archive backup remain.
SQLite file size need not shrink when rows are deleted.

## Maintenance policy — proposal, not automated

- Verify backup and restore on an isolated copy before production deployment.
- Keep a daily verified backup and copies on a separate physical device or
  trusted encrypted backup storage, not only on the same laptop.
- Review available disk space and backup size regularly.
- Keep the pre-deployment/pre-archive backups until rollback is no longer needed.
- Start with a proposed 14 daily and 8 weekly backup copies, subject to owner
  approval and available storage; do not delete backups automatically.
- Detailed command history and daily statistics currently have no deletion
  policy. Monitor growth before deciding whether retention is needed.
- Archiving is manual; no timer, cron or PM2 schedule is installed by this project.

A backup on the same disk is not disaster recovery. An integrity check is not
a substitute for a successful restore and application-level validation.
