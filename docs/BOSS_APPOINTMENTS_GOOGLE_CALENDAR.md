# Google Calendar for boss appointments

## What this code does

- An enabled, configured integration records Google work in the same dedicated Postgres transaction as each new booking or cancellation. The worker in `startServer()` sends it after commit, independent of the owner page. It serializes workers with a lock in the appointment database, uses a stable Google event ID and the booking UUID as a private ownership marker, and retries temporary failures. A lost create response is reconciled against Google before any retry; cancellation of an unconfirmed insert rechecks absent events during a 15-minute settlement window.
- The authenticated calendar adds read-only events from the configured Google calendars, in Bangkok time. It expands recurring events, preserves all-day dates (end date exclusive), and deduplicates tracked web events. Provider read errors are displayed separately from an empty result. The app requests event titles and times only, plus identifiers needed for deduplication. It does not return Google IDs or authorization details to the browser.
- By default events use the neutral title `นัดพบหัวหน้า` with private visibility. The restricted calendar can opt in to displaying the company, representative, visit purposes and office. Its events inherit calendar permissions so a reader can see them. The title and description exclude the phone, email and LINE ID. A representative who explicitly requests an invitation receives their own event.
- Before enabling details, disable public and organization sharing and verify the owner and named reader on the dedicated calendar. Recheck sharing before granting access to anyone else. Clearing the opt-in protects new events but does not redact existing ones. A move preserves the same Google event and can upgrade a legacy private entry if there are no unexpected guests. Cancellation still requires the exact tracked ID and private booking marker. There is no automatic historical backfill.
- Booking availability and conflicts use the appointment database. Changes made in Google do not edit the appointment. The separate company email script checks the booking marker and creation or move time every minute. It copies only new bookings and moves to the approved reader. Keep any parallel Gmail forwarding rule for these messages disabled to prevent duplicates. LINE recipients are configured separately.

## Authorization choice: one-time operator bootstrap

Use a new **Web application OAuth client dedicated to appointments**. An operator obtains an offline grant once using the official [Google OAuth 2.0 Playground](https://developers.google.com/oauthplayground/) with **Use your own OAuth credentials** enabled, server-side flow and offline access. Use the exact authorized redirect URI **`https://developers.google.com/oauthplayground`** on that new client, if company policy allows this Google-hosted bootstrap. The backend only refreshes the grant and calls Calendar; it has **no OAuth callback route** and does not need a redirect URI environment variable. No changes to the existing owner cookie, CSRF rules, or Google sign-in for the public.

On the authorized operator's workstation, select only the needed scopes, sign in as the account with calendar access, exchange the authorization code inside the Google page, and transfer the refresh token directly to the approved staging secret store. Do not use a shared Playground client or generate/share its configuration link. For approved production use, put the secret directly in Render's service environment; never pass OAuth codes, client secrets or tokens in chat, Git, or logs. If an External consent screen is required, its Testing refresh grant can expire in seven days; do not use a Testing grant for production. Reauthorize through the chosen approved bootstrap if the grant is revoked. If this bootstrap is disallowed, use a separately reviewed authentication flow.

### Human checks before any real Google call

| Who | Confirm or do after separate approval |
| --- | --- |
| Company Google Cloud/IAM admin | Confirm organization ownership and IAM for candidate `my-scpdaproject-19955` and whether its consent audience is Internal. The prior Drive record cites a different project, `my-scpdaproject-79976`; it is not evidence of Calendar access or the active client's GCP project. Confirm the owner account is eligible for the intended audience. Enable Calendar API and create the new client **only** in the approved project. If this requires changing SCPDA consent or approvals, use a separate company project. |
| Calendar owner | Choose a staging write calendar owned by the company and the staging read calendar IDs. Confirm who can see each. If the authorizing account owns the write calendar, request `https://www.googleapis.com/auth/calendar.events.owned`; when reading calendars it does not own, request `https://www.googleapis.com/auth/calendar.events.readonly`. If the destination is shared with writer access rather than owned, confirm Calendar ACL and use `https://www.googleapis.com/auth/calendar.events` if needed. The scope itself is not restricted to a calendar ID. Do not grant ACL-management, full Calendar, Drive, or Gmail scopes. |
| Authorizing account holder | Sign in to Google as the account with those actual permissions and grant consent once. `admin@scgroup1989.com` was verified for the previous Drive folder only; it is not confirmed as Calendar owner or GCP IAM Owner. Verify read access to the chosen calendars and write access to the chosen destination using synthetic data only. |

If required by company policy, a newly approved service account with reader access on selected calendars and writer access on a company-owned booking calendar is an alternative design. This implementation uses OAuth, not service accounts. No public sharing, domain-wide delegation, or audience/policy workaround is needed for the proposed OAuth path.

## New configuration (appointment API process only)

| Variable | Value and location |
| --- | --- |
| `BOSS_APPOINTMENTS_GOOGLE_ENABLED` | `true` to enable, default off. Leave off until the dedicated migration and credentials are ready. |
| `BOSS_APPOINTMENTS_GOOGLE_CLIENT_ID` | The new appointment-only OAuth client ID, in the staging runtime configuration. |
| `BOSS_APPOINTMENTS_GOOGLE_CLIENT_SECRET` | The matching OAuth client secret, in the approved staging secret store. |
| `BOSS_APPOINTMENTS_GOOGLE_REFRESH_TOKEN` | The new offline grant, in the approved staging secret store. |
| `BOSS_APPOINTMENTS_GOOGLE_READ_CALENDAR_IDS` | Comma-separated list of 1–5 approved concrete Calendar IDs. No `primary` alias or calendar-list permission needed. |
| `BOSS_APPOINTMENTS_GOOGLE_WRITE_CALENDAR_ID` | One approved concrete ID for web-created events. Do not repoint it while there are outstanding jobs for the previous ID; the worker will refuse to act on those jobs via the new destination. |
| `BOSS_APPOINTMENTS_GOOGLE_DETAILS_CALENDAR_ID` | Optional. Must match the reviewed write calendar ID exactly. Leave empty for neutral private events. |

Use `BOSS_APPOINTMENTS_DATABASE_URL` for the already separate database connection. Do not reuse the SCPDA Drive grant, change any old env key, or set these values on the public Static Site. Tests use a synthetic provider injected into `createApp()` and require no Google secrets.

## Staging and rollout

1. Apply [`003_google_calendar_outbox.sql`](../apps/admin-api/sql/boss-appointments/003_google_calendar_outbox.sql) as the **staging appointment database owner**; it rejects other database names. It adds only the outbox, its index and its limited grants. The shared `npm run db:migrate` does not discover it.
2. Run the API on an approved staging instance capable of staying awake for the worker. A sleeping process cannot sync; no public page is required when the worker is running. If staging uses its own hostname, use the existing owner same-origin rules for that environment; the production owner origin has not been broadened for this integration.
3. After separate authorization for real Google testing, use staging-only credentials and calendars. Book one synthetic appointment, verify one neutral Google event after retry, cancel and verify it disappears, and verify a separate Google appointment is shown only on the owner page. Check staging reconnect/revocation and worker behavior with no page open.
4. Production migration, settings, deployment and activation each require explicit approval. Before merging to the shared backend, verify the production shared migration ledger against the base commit; an automatic Render deploy still runs the unchanged shared pre-deploy command.
5. Rollback by disabling `BOSS_APPOINTMENTS_GOOGLE_ENABLED` and deploying the authorized rollback configuration. This stops Calendar reads and the worker; it preserves local bookings, outbox rows, and Google events. Cancellations of tracked bookings while disabled are reconciled on re-enable. Bookings created while disabled are not backfilled.

### Local regression evidence

Run `node --test apps/admin-api/src/routes/boss-appointments.test.js tests/scpda_web_cors.test.js`
with `BOSS_APPOINTMENTS_TEST_DATABASE_URL` pointing to a **fresh disposable**
`boss_appointments` database on `127.0.0.1`. The test provisions its own role and
legacy metadata fixture on that disposable server. It injects fake Calendar
HTTP responses; no network access to Google or production resources is needed.

On 11 December 2026, the separately approved live smoke test passed using
the production candidate code, a disposable local Postgres database, and
the dedicated test calendar. One synthetic booking reached Google once without
an owner page open. The authenticated calendar showed the booking once, the
anonymous request returned 401, and cancellation was verified by Google
readback. This did not test any production calendar or deploy the integration.
