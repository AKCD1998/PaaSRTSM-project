# Personal payroll periods

The optional extension runs inside the existing HR service. It keeps the first authorized snapshot intact. Other services, the inventory migrator and environment settings need no changes.

## Boundaries

- Setup requires exactly one active viewer, a sealed import grant and an existing HR database. The original HR tables must already be read-only to the app. Verify the target database, ownership, TLS certificate, expected row count and grant bindings before installation.
- The database owner applies `apps/admin-api/sql/sc-hr-clock/payroll.sql` once in a transaction in that database. In the same transaction bind the existing reader, its opaque source and subject to the digest of an independent 32-byte device secret. Generate and protect the secret locally. Keep it out of browser code, repositories, query strings and logs. Dry-run with rollback and check privileges before committing.
- The app reads the binding. It can add records only to `additional_punches`, `roster_revisions` and `clock_checks`. It has no update, delete, truncate or grant-management privileges. No inventory migration is involved. A fresh installation without this extension can still read its existing snapshot.
- The device reads one employee and one terminal through its separately authorized reader. It checks the employee code, both name fields, terminal and time interval for every record. No biometric templates, verification method, employee names, sheet IDs, source passwords, private addresses or native event identifiers go to this service.
- The workstation sends `POST /api/hr-clock/v1/device/sync` with only its own bearer and JSON. The server determines the subject. It rechecks the binding and viewer expiry inside a serialized transaction. Version 2 accepts one kind per request. A punches request contains at most 200 events, each with a keyed reference, local punch time, original state and upload time. An optional true `partial` flag marks intermediate chunks. The final chunk records the read-through date. Validate all pages before sending the first packet. Each packet is atomic and replayable. Conflicting timestamps or references roll back the affected packet. Retry the entire read after interruption.
- A schedule request contains monthly OFF and blank day numbers and a corrected flag. Read the month and Buddhist year in the title and confirm the ordered day headings. Select an unambiguous corrected worksheet first. Accept only the authorized row, ignoring cell color. Preserve the last verified revision on failure. An ordinary tab cannot replace a previously corrected month. No shift codes are retained. Identical observations within six hours are coalesced.
- Session rules from [HR Clock](sc-hr-clock.md) apply to `GET /api/hr-clock/v1/payroll`. A session needs its browser cookie and per-tab proof. The only query inputs are from and to, up to 31 days inclusive. The original endpoint continues to return just events. The payroll response adds the coverage dates, last successful read and selected roster revisions. The printed name stays in the viewer.

## Reporting

Group events by local calendar date in Bangkok. Use the earliest and latest distinct times even when the source labels both as entries. A single explicit exit has a blank entry. Other single scans have a blank exit. A scan on OFF retains both the holiday marker and the evidence for review. Missing scans do not prove absence. The offline CSV review retains its existing source-state rules.

The first sheet is the 11th through 25th for the 30th pay run. The second is the 26th through the following 10th for the 15th pay run. Choose either the same pay month or consecutive periods. February requires confirmation of its end-of-month pay date. Output contains no automatic approval or deduction.

## Verification and recovery

Run `node --test --test-concurrency=1 tests/sc_hr_clock.test.js tests/sc_hr_payroll.test.js tests/admin_api_smoke.test.js tests/scpda_web_cors.test.js`. Additionally exercise isolated PostgreSQL rollback, cross-grant denial, retries, timestamp conflicts, roster precedence, multi-page printing and revocation before release. Check service health, the exact deployed commit, protected response fields, original counts, and the unchanged environment key set after release.

Closing the workstation app stops refreshes. An owner can disable the synchronization binding separately from viewing. Disabling the viewer also denies future reads and sync. A code rollback can leave the isolated extension tables intact. Keep original records, device credentials and environment settings unchanged during recovery.
