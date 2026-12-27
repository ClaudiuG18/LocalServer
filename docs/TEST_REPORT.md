# Backend verification report

## Reference

| Field | Value |
| --- | --- |
| Project | AppTermostat / LocalServer |
| Reference code commit | b13f2bc3d72f8db8d0dbc864e736f6faa8241a6b |
| Branch | feature/sqlite-persistence |
| Verification date | 2026-12-27 |
| Automated test runner | Node.js native test runner |
| CI | [Backend CI run 14](https://github.com/ClaudiuG18/LocalServer/actions/runs/52078325979) |

## Results

| Verification group | Result |
| --- | --- |
| Automated regression tests (179/179, Node.js 24.24.0 workspace) | PASS |
| GitHub Actions, Node.js 22.x job | PASS |
| GitHub Actions, Node.js 24.x job | PASS |
| Dependency audit step (moderate threshold) in both CI jobs | PASS |
| Input validation, control limits and telemetry diagnostics | PASS |
| V1 compatibility, expiry, reconnect and local conflict protection | PASS |
| V2 retry, ACK, conflict, expiration and restart recovery | PASS |
| Device and command persistence, transaction rollback | PASS |
| SQLite migration and history queries | PASS |
| Backup/restore, archive CLI and failure handling | PASS |
| Daily statistics, weighted averages and query validation | PASS |
| Device/operator authorization and wrong-role rejection | PASS |

The 179-test result was observed in the isolated development workspace; the
owner reported passing local regression tests. Both CI jobs and their audit
steps were verified on GitHub. A passed audit threshold is not proof of the
absence of all possible vulnerabilities.

Manual archive test evidence supplied by the owner: a temporary DB with three
raw samples produced two archived samples, one daily group, one retained raw
sample and a verified pre-archive backup (schema 3). The repeat dry run
reported zero eligible samples.

## Remaining verification

| Verification group | Status |
| --- | --- |
| Actual firmware with per-device bearer token | PENDING |
| Website server-side operator token integration | PENDING |
| HTTPS/TLS, reverse proxy/firewall and rate limit configuration | PENDING |
| Dedicated full-system staging test | PENDING |
| Physical relay switching / electrical safety | PENDING |
| Production deployment, restore exercise and rollback | PENDING |

Earlier V2 spare ESP bench observations do not constitute a full regression
of the authenticated backend. The backend tests use isolated databases and
loopback HTTP endpoints; they do not prove physical heating operation.

## Conclusion

The backend candidate has passed automated verification. Deployment remains
blocked pending client integration, transport protection and controlled
end-to-end testing. Release acceptance has not yet been granted.
