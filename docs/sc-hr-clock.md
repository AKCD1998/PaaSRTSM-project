# SC HR Clock

The HR module lives in the existing admin-api process. It uses Express and pg already present in the lockfile. There are no new package installs, startup jobs, migrations in the inventory runner, environment groups or background services.

## Default deployment

Open `/hr/` to review one employee's BioTime Transactions export, a minimized ClockBox CSV or the built-in fictional example. An A4 print view is assembled in the browser. No login is needed to load the empty page. It contains no employee data. The file and print name stay in the tab. This page has a `connect-src 'none'` policy and uses no third-party code, web storage, analytics or upload endpoint.

Only use a pre-filtered file for one person and one terminal. A minimized backup has no employee identifier and cannot prove its owner. A raw export is checked for a consistent employee ID, first name and terminal before identity fields are discarded. CSV inputs are limited to UTF-8, one record per line, up to 2 MiB and 10,000 rows. Repeated timestamps, ambiguous multi-terminal files, invalid dates and unknown columns are refused.

- Use a half-month period, a month, or up to 31 inclusive days. Timestamps stay as recorded on the device.
- An explicit Check In and Check Out pair is shown as recorded. Two Check Ins at least four hours apart show a review candidate. The default printout leaves the unconfirmed exit blank. Opting in marks it with an asterisk and a note.
- Check the source details for missing or ambiguous punches. The report makes no payroll, lateness or absence decisions. Sundays are highlighted as calendar markers. No signature is generated.
- Close the file to clear the page. A new report requires selecting the file again. Handle the printed sheet or saved PDF as personal data.

The public liveness route `GET /api/hr-clock/v1/health` reports `access=local` when the database is absent or the connection setting is invalid. In that state all personal routes are closed and the account link is hidden. The route reports configuration mode only. It does not test database reachability.

## Optional personal service

Production provisioning is separate from deploying the code. It requires approval of the database, recipient, personal data scope and retention period. Never configure generic shared credentials for this module. Never commit exports, names, grants, host-specific access instructions, API responses or credential files.

1. A database owner creates a new database named `sc_hr_clock` and an independent login named `sc_hr_clock_app` with no inheritance, privileged roles, database creation, role creation, replication or RLS bypass. Scope access outside this database separately. Sharing a database instance still shares compute, administration and backups. Verify that the login cannot read other application data before enabling it.
2. Review `apps/admin-api/sql/sc-hr-clock/setup.sql` and run it only as the owner of this dedicated database. It has a database guard, sets grants on the new database only, and is outside the automatic migration runner. Test a repeat in a disposable cluster first. The app has select-only access to grants and select/insert access to time records and receipts.
3. Provision two independently random 32-byte keys on the approved device, encoded as unpadded base64url. Store only their SHA-256 digests as separate view and ingest grants. The owner assigns a random opaque subject, a fixed source, date bounds and an expiry. Device key material belongs in a per-user OS vault. Do not send a BioTime password or token to the web service. The browser never receives a device key.
4. Add only `SC_HR_DATABASE_URL` on the intended API service after confirming that it is unused and approved. Use the dedicated login, a randomly generated base64url password and the Render Virginia PostgreSQL TLS hostname, without query parameters. Verify TLS and reachability before activation. No fallback to shared database or JWT settings exists. The HR pool is lazy, capped at two connections, and independent of the inventory pool.
5. A registered device can request a one-use code via `POST /api/hr-clock/v1/device/ticket` with its view grant, JSON content type and an empty object. The employee enters this code on `/hr/account/`. Codes expire after two minutes. The session requires an HttpOnly, Secure, path-scoped cookie plus a per-tab proof, lasts at most 15 minutes and is bound to the view grant. The client reads `GET /api/hr-clock/v1/me` with only from and to dates. No employee selector is accepted. Logout invalidates the session. Revoking a grant stops future reads or imports. Sessions and tickets live in a bounded, single-instance memory store and expire on restart. Multi-instance operation requires a shared session design.
6. A scoped HQ connector can send JSON batches to `POST /api/hr-clock/v1/ingest` over HTTPS with its independent bearer grant. The payload contains version 1 and at most 250 events. The only allowed fields are id, punch_time, state and upload_time. Prefer the native transaction ID. The reserved csv. prefix plus a timestamp exists for explicitly approved, independently verified historical backfills only. The browser never performs this operation. Timestamp overlaps across transports succeed only if every field agrees. A changed receipt, a second same-source ID for the same second, or a changed event rolls back the entire batch. No edit or delete endpoint exists.

## Verification and recovery

Run `node --test --test-concurrency=1 tests/sc_hr_clock.test.js tests/admin_api_smoke.test.js tests/scpda_web_cors.test.js` with the locked dependencies and a clean environment. Verify public health, the HR namespace, a synthetic CSV, the review toggle and actual A4 pagination. Verify the existing environment key set, the deployed commit, and the inventory health route both before and after a release.

If the optional service needs to be stopped, the owner can disable its grants. Roll back a bad code release to the recorded previous live deployment after checking for newer unrelated changes. Never replace the environment collection, roll back shared data, or run the inventory migrator from a local Windows checkout as part of HR recovery.
