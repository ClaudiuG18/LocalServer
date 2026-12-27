# Backend API authentication

## Modes and deployment

The backend defaults to loopback (127.0.0.1). Without credentials, non-production
development can use the existing unauthenticated API locally. A non-loopback
development binding without authentication requires an explicit
`API_AUTH_MODE=disabled`; use that only on an isolated bench network.
Production (`NODE_ENV=production`) requires complete valid authentication
configuration and rejects disabled mode. Authentication configuration is
checked before opening or migrating the database.

Required configuration:

- `API_AUTH_MODE=required`
- `API_OPERATOR_TOKEN`: a unique secret for the trusted website server
- `API_DEVICE_TOKENS`: JSON object mapping device IDs to unique secrets
- `HOST`: explicitly select the listening address if ESPs must connect via LAN
- `PORT`: optional, defaults to 8787

Generate a distinct random token for each client (for example
`openssl rand -hex 32`). Tokens must contain 32–256 characters drawn from
letters, digits, dot, underscore, tilde and hyphen. Never commit secrets, put
them in browser JavaScript, or transmit them in URLs. Supply them through a
protected process environment; npm start does not automatically load .env.

## Authorization

| Route | Authorization |
| --- | --- |
| GET /api | Public health response |
| POST /api/esp | Device token matching the JSON device ID |
| POST /api/server | Operator token |
| GET /api/history and /api/history/daily | Operator token |
| GET /api/commands and /api/commands/:commandId | Operator token |

Send the token in the `Authorization: Bearer <token>` HTTP header.
Invalid, missing or wrong-role credentials receive HTTP 401. The JSON
telemetry and command protocol formats are unchanged.

The browser must authenticate to the website, which must make the backend
request server-side using the operator token. The operator token is not an
end-user login. Direct MAUI-to-ESP LAN calls are outside this backend policy.

## Rollout and limitations

Do not enable required mode on the active server until all ESP clients and
the website proxy have been configured and tested. Use HTTPS with certificate
verification for credentials across untrusted networks. Until the ESP supports
TLS, keep any HTTP bench or legacy deployment on an isolated trusted network
and do not expose the device endpoint directly to the Internet. Bearer tokens
alone do not prevent replay, replace user authentication or protect against
network interception. Restrict ports with the firewall and configure the
reverse proxy, rate limits and web authentication before production deployment.

Rotate a compromised token in the protected environment and restart the
backend; recovery cancels or marks in-flight commands unconfirmed as usual.
