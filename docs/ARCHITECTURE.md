# Backend architecture

## System boundaries

```mermaid
flowchart LR
  ESP["ESP8266: local regulation"] -->|"POST /api/esp"| API["Express API"]
  Mobile["MAUI LAN client"] -->|"Local ESP API"| ESP
  Browser["Web browser"] --> Web["Trusted website server (planned auth integration)"]
  Web -->|"Operator API"| API
  API --> Validation["Validation / authorization"]
  Validation --> Services["Command and statistics services"]
  Services --> Repos["Repositories"]
  Repos --> DB[("SQLite v3")]
  Maintenance["Manual backup / archive CLI"] --> DB
```

Local firmware owns temperature regulation, sensor fault handling and physical
relay output. Losing the backend must not stop autonomous control. Backend
state reflects reported data, not independent proof of relay position or a
certified physical safety condition.

## Components

| Component | Purpose |
| --- | --- |
| server.js | Express application factory, API and runtime lifecycle |
| src/security/api-auth.js | Separate operator and per-device credentials |
| src/validation | Telemetry, command and query validation |
| src/services/command.service.js | V2 lifecycle with persistence callback |
| src/services/legacy-command.service.js | V1 one-shot delivery and expiry |
| src/repositories | Prepared SQL statements and serialization |
| src/services/daily-statistics.service.js | Combined raw and archived daily statistics |
| src/database | Schema migrations, backup and verification |
| scripts | Backup, restore and manual archive commands |

## Persistence

Schema v3 contains:

| Table | Purpose |
| --- | --- |
| devices | Current reported state and first/last seen timestamps |
| telemetry_history | First accepted sample per minute per device |
| commands | V2 command lifecycle and expected boot/revision |
| command_events | V2 transition history, ordered by event ID |
| telemetry_daily | Archived UTC day aggregates with counts and sums |

Device and history write happen in one transaction. V2 command and event
transitions have their own transaction; the memory state is changed only after
the persistence callback succeeds. Telemetry and command handling are separate
transactions, so accepted telemetry may remain stored when later command
persistence fails.

Foreign keys, WAL and a busy timeout are enabled on the runtime database.
Migrations run transactionally. Operate a single backend instance per database:
the active command map and startup presence tracking are process-local.

## Command delivery

V2 permits one active command per device, with a 60-second lifetime. Retry uses
the same command ID; boot/revision conflict cancels an undelivered command or
marks an attempted delivery unconfirmed. Only a matching ACK from the expected
boot/session completes it before the deadline. The backend persists the
command outcome, not proof of actual electrical operation.

When a backend restarts, persisted pending commands are cancelled; sent commands
become unconfirmed, with reason backend_restarted. No old command is reactivated.
Saved devices are offline until they report fresh telemetry.

V1 has no boot, revision or ACK. Commands are accepted only for registered
online devices, are deleted when delivered or cancelled, expire after 60 seconds,
and are not delivered after an offline gap or a reported settings change.
A matching snapshot cannot prove that settings never changed between reports.
V1 commands are deliberately not persisted.

## Historical telemetry

Raw samples use server receive time. At most one sample is stored per device per
minute. Current reported values are updated on every accepted request. UTC day
aggregates are computed from sample sums and counts. Faulty measurements
(sensorValid=false) are excluded from min/max/averages; sampleCount still
includes them. Legacy unknown validity is accepted. Missing values are excluded
from field counts; no valid values means null statistics. Missing days have no
row and the current day may be incomplete.

Archiving commits daily aggregates and deletes corresponding raw data atomically
after a verified backup. The combined daily query is a single SQL statement and
uses weighted averages. It assumes the same sample does not exist in both
tables; reinserting an old already archived minute is not automatically
deduplicated across tables.

See [maintenance](MAINTENANCE.md) and [authentication](API_AUTH.md).
