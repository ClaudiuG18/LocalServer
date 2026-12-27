# LocalServer — Smart Thermostat Backend

Node.js / Express backend for the AppTermostat multi-room ESP8266 project.
Each thermostat regulates heating locally; the backend receives telemetry and
coordinates remote settings commands. The backend is not a safety controller.

## Status

Development branch: SQLite persistence and protected API implemented.
Production deployment and client authentication integration are pending.

## Requirements

- Node.js 24 LTS (recommended) or Node.js 22.16+ (node:sqlite backup API).
- npm and Git.
- A local filesystem with sufficient free storage for SQLite and backups.

```bash
npm ci
npm test
npm start
```

By default development listens at `127.0.0.1:8787`, uses
`data/thermostat.db` and allows local testing without API credentials.
For network access, production authentication and configuration, see
[API authentication](docs/API_AUTH.md). Do not expose unauthenticated development
mode to an untrusted network.

## Features

- Protocol V1 compatibility and acknowledged protocol V2 commands.
- Command validation, expiry, retry and conflict protection.
- SQLite schema v3: device snapshots, minute telemetry, command history,
  command events and daily telemetry aggregates.
- Historical telemetry, daily statistics and command history API.
- Verified backup/restore and manual retention archiving.
- Separate device/operator bearer tokens.
- Native Node.js automated tests and GitHub Actions (Node.js 22 and 24).

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [REST API](docs/API.md)
- [API authentication](docs/API_AUTH.md)
- [Database maintenance](docs/MAINTENANCE.md)
- [Deployment and rollback](docs/DEPLOYMENT.md)
- [Verification report](docs/TEST_REPORT.md)

Production hardware, website proxy and end-to-end TLS integration still require
verification. Keep private configuration and runtime databases out of Git.
