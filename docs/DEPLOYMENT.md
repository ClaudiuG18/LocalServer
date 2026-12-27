# Deployment and rollback guide

## Prerequisites and release gate

Use a clean, reviewed commit with successful CI. Keep production and staging
configurations distinct. Node.js 24 is recommended; the project uses node:sqlite
and its backup API. The CI matrix includes current releases of Node.js 22 and 24.

Before activating production:
- Verify remote firmware using individual device tokens, local control and
  independent sensor/thermal/electrical protections.
- Configure website server-side operator token and web user authentication.
  Never embed the operator token in browser code.
- Confirm TLS or appropriate verified network isolation, restrict the backend
  listening address and port, and configure reverse-proxy rate limits.
- Verify there is only one backend process per database.
- Confirm backup path, free space and rollback plan.
- Run end-to-end verification on the spare hardware; do not assume software
  unit tests certify installation safety.

## Development / staging

```bash
git status
git log -1 --oneline
npm ci
npm test
npm audit --audit-level=moderate
```

The following is an isolated local example. It creates a new temporary DB and
does not touch existing data:

```bash
TEST_DIR=$(mktemp -d)
HOST=127.0.0.1 PORT=8788 DB_PATH="$TEST_DIR/thermostat.db" npm start
```

Use a dedicated staging configuration with API_AUTH_MODE=required and test
credentials to verify authenticated clients. See [API_AUTH](API_AUTH.md).
Old bench clients without tokens may use explicitly disabled mode on an
isolated local network only. Never use disabled mode in production.

## Production procedure (not executed yet)

1. Record currently deployed Git commit, Node version, PM2/service configuration,
   database path, ports and proxy/firewall rules.
2. Prepare a separate checkout of the candidate revision; install locked
   dependencies and run tests.
3. Verify staging with the same production authentication/transport settings
   but test-only secrets and database.
4. Schedule a maintenance window, ensure the physical system is safe, and
   stop the existing backend service before database replacement/migration.
5. Create a verified backup (if a database exists), retain old code and
   configuration, and verify restore against a separate copy.
6. Start the new backend once with a protected production configuration
   (NODE_ENV=production, API_AUTH_MODE=required, unique per-device tokens
   and operator token, explicit HOST/PORT/DB_PATH). No secrets in command logs.
7. Verify API health, device telemetry, local operation, remote command/ACK,
   persistence across restart, diagnostics and historical data on the intended
   devices. Confirm invalid credentials and offline commands are rejected.
8. Verify website access, TLS, firewall isolation, and monitoring. Keep the
   rollback backup until the owner approves release acceptance.

Existing backend versions that kept data only in memory have no historical
SQLite data to migrate. Do not assume the currently deployed process uses the
candidate version or the same configuration.

## Rollback

Stop the new backend, restore the previous code/configuration and point to
the verified pre-upgrade database copy if applicable. Retain the candidate
database separately for investigation. Do not blindly start an older backend
against an incompatible schema, and do not overwrite or delete backups.
Verify startup, autonomous local control and client connectivity again.
Restored pending V2 commands must not be reactivated.

This guide is a proposed procedure, not authorization to deploy.
