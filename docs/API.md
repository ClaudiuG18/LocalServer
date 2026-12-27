# REST API

Base URL for local development: `http://127.0.0.1:8787`.
When authentication is required, send `Authorization: Bearer <token>`
for protected routes. Device tokens can only submit their matching device ID.
Operator tokens are intended for the trusted website server. See [API_AUTH](API_AUTH.md).

## Endpoints

| Method | Path | Role |
| --- | --- | --- |
| GET | /api | Public |
| POST | /api/esp | Device |
| POST | /api/server | Operator |
| GET | /api/history | Operator |
| GET | /api/history/daily | Operator |
| GET | /api/commands | Operator |
| GET | /api/commands/:commandId | Operator |

## Telemetry: POST /api/esp

Example V2 request (illustrative data):

```json
{
  "id": "Test1",
  "temp": 21.5,
  "rawTemp": 26.5,
  "hum": 60,
  "setpoint": 22,
  "calibTemp": -5,
  "hyst": 0.5,
  "relay": 0,
  "sensorValid": true,
  "protocolVersion": 2,
  "bootId": "test-boot",
  "settingsRevision": 0
}
```

Setpoint must be 5–30 inclusive, calibration -20 to +20 inclusive.
V2 hysteresis is 0.5; V1 accepts 0.3 or 0.5 (small float tolerance).
Relay is 0 or 1. Numeric decimal strings are accepted where numbers are
normalized. Sensor-fault telemetry can report null measurements.
Diagnostics optionally include firmwareVersion, gitCommit, gitDirty,
sensorStatus, sensorValid, settingsPersisted, and storageStatus.

Without protocolVersion the server interprets telemetry as V1.
V2 requires a non-empty bootId and an unsigned 32-bit integer settingsRevision.

Response with no V2 command:

```json
{"ok":true,"protocolVersion":2,"command":null}
```

Example delivery:

```json
{
  "ok": true,
  "protocolVersion": 2,
  "command": {
    "commandId": "example-command-id",
    "expectedBootId": "test-boot",
    "expectedRevision": 0,
    "expiresInMs": 50000,
    "values": {"setpoint": 25}
  }
}
```

The device validates and applies the command, then sends an optional ack in its
next telemetry request:
```json
{
  "commandId": "example-command-id",
  "status": "applied",
  "settingsPersisted": true
}
```

A rejected ACK can include a reason. Applied requires a boolean
settingsPersisted; false means settings were applied but not confirmed saved.
Duplicate transmission must use the same command ID and is not a new command.

V1 response stays compatible: `{"ok":true,"cmd":{"setpoint":22,"calibTemp":-5}}`.
V1 delivery is one-shot and is not an acknowledgement.

## Operator polling and command: POST /api/server

Polling example: `{"id":"Test1"}` or `{}`.

Queue command: `{"id":"Test1","cmd":{"setpoint":24}}`.
Only setpoint and calibTemp are supported, and partial updates are allowed.
An invalid supported parameter rejects the whole command. An empty cmd object
is treated as polling.

The response contains rooms, cmd and commandStatus. Each room reports its
latest device state, lastUpdate (Unix milliseconds), online, ageMs and
commandStatus. V2 commandStatus is the current process's most recent command
for that device; durable historical commands are accessed by history endpoints.
V1 does not have a durable command status. Polling does not transmit a command.

Unknown devices cannot receive commands (404). Offline devices and conflicting
active V2 commands return 409. A device is considered offline at 30 seconds
without fresh telemetry, and after restart until it reports again.

### V2 status values

| Status | Meaning |
| --- | --- |
| pending | Queued, not attempted |
| sent | Delivery attempted; ACK pending |
| applied | Matching ACK received before deadline |
| rejected | ESP reported rejection |
| cancelled | Undelivered command invalidated |
| expired | Undelivered command reached deadline |
| unconfirmed | Delivery attempted, outcome not confirmed |

New ACK timeouts after delivery use unconfirmed with reason ack_timeout;
late ACK does not reopen a terminal command. Historical records created
before that correction retain their original status.

## Raw history: GET /api/history

Required query: deviceId, from, to (Unix milliseconds).
from is inclusive, to is exclusive. Maximum 31 days. Optional limit defaults
to 1440 and is capped at 5000.

Response: ok, deviceId, from, to, count, hasMore, nextFrom, samples.
Continue with nextFrom when hasMore is true and keep the original to.
Samples contain deviceId, sampledAt, temp, rawTemp, hum, setpoint,
calibTemp, hyst, relay and sensorValid.

## Daily history: GET /api/history/daily

Required query: deviceId, from, to. Both times must be UTC midnight in Unix
milliseconds. from inclusive, to exclusive. Maximum range: 3660 days.

Response: ok, deviceId, from, to, timezone ("UTC"), count, days.
Each day contains deviceId, dayStart, sampleCount, tempCount, tempMin,
tempMax, tempAvg, humidityCount, humidityMin, humidityMax, humidityAvg.
Recent raw and archived data are combined with weighted averages. A missing
day is absent; the current day may be partial. Null means no valid measurement.

## Command history

- GET /api/commands?deviceId=Test1&limit=100 — recent V2 commands, newest first,
  limit 1–1000 (default 100).
- GET /api/commands/:commandId — persisted command and ordered events.

Command history queries refresh the active command expiry state when applicable.
They do not retry delivery.

## Errors

| HTTP status | Meaning |
| --- | --- |
| 400 | Invalid telemetry, parameters, command or malformed JSON |
| 401 | Missing, invalid or wrong-role bearer credentials |
| 404 | Unknown device or command |
| 409 | Offline device or conflicting command |
| 503 | Storage unavailable in handled persistence/query paths |

Application validation errors are JSON with ok:false and error. Framework
parser errors may have a different format. API auth does not certify heating
safety, and production transport/security configuration is separate.
