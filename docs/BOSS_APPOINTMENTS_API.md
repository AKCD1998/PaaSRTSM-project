# Boss appointments API

Base: `/api/boss-appointments` on `admin-api`. This is the backend for นัดพบหัวหน้า. All dates and times are Bangkok local time. Slots are 30 minutes long and can be booked today through 30 calendar days ahead. The calendar starts without weekly hours.

## Public routes

| Request | Response |
| --- | --- |
| `GET /` | `accepting` is `true` so the form can show the date picker, plus `first_date`, `last_date`, and `timezone`. Availability is checked for each date. |
| `GET /slots?date=YYYY-MM-DD` | `{ "times": ["09:00", "09:30"] }` |
| `POST /bookings` | Send JSON `{ date, times, requestId, name, company, phone, purposes? }`; returns `201` with `{ date, slots: [{ start, end }] }`. Existing clients can send `time` instead of `times` and receive `{ date, start, end }`. |

Send distinct start times for one Bangkok date and a client-generated UUID as
`requestId`. All slots in a request are booked together, or none are saved. A
retry with the same UUID and booking details returns the original result.
`POST /line/bookings` accepts the same selection with a required purpose and
either `accessToken` or `idToken` from the LIFF SDK. The server verifies the
token, checks that it belongs to the configured LINE Login channel, and obtains
the user ID directly from LINE. Confirmation and cancellation are queued for
each slot.

`POST /line/my-appointments` accepts either LINE credential and lists the
authenticated account's upcoming appointments and appointments from the last
30 days, including cancellations. The response contains only dates, times,
purposes, cancellation status, and whether the appointment time has passed.
LINE confirmation and cancellation cards
link to this page.

For the LINE cards release, deploy the booking website before deploying the
API so newly sent buttons open the appointments view. The LINE worker builds
the card when it sends the message. Outbox rows retain a plain-text message
that an older worker can still deliver during deployment. This release uses
the existing database schema.

Multiple representatives can book the same 30-minute start time. A booking keeps its own calendar entry and can be canceled individually. Blocks and overlapping bookings at a different start time still prevent booking. Closing today returns `403` for requests to list slots or book an appointment on the current Bangkok date. Later dates follow the weekly schedule and blocks. The booking endpoints return `409` when the selected start is outside the current availability and `429` when the booking attempt limit is reached. The API does not send email or SMS.

The optional `purposes` array accepts `invoice_submission` (วางบิล) and
`product_presentation` (เสนอสินค้า). Representatives can select either or both.
The selections are included with each booking in the authenticated owner calendar.

## Owner routes

The owner signs in with an appointment-specific username and password on
`https://paasrtsm-project.onrender.com/boss-appointments/owner/`. The owner UI is
served from the API origin so its HttpOnly cookie works on phones without
cross-site cookies. Sessions expire seven days after login and logout revokes
the current session. Passwords and session tokens are stored as hashes.

The two staff Rich Menus open a separate LIFF app on the same LINE Login
channel. The endpoint is `https://paasrtsm-project.onrender.com/boss-appointments/owner/line/`
with the `profile` scope. The default view opens today's schedule and
`?view=agenda` opens the management list. Both have the same owner actions.

Configure `BOSS_APPOINTMENTS_LINE_OWNER_IDS` on the API service with exactly
two distinct provider user IDs separated by a comma. An absent or malformed
list disables owner access through LINE. Keep this separate from
`BOSS_APPOINTMENTS_LINE_ADMIN_IDS`, which selects alert recipients.
Set BOSS_APPOINTMENTS_LINE_ARCHIVE_ADMIN_ID to one of the approved owner IDs
to give that LINE account a read-only test-booking archive under Settings.
The web password and the other LINE owner cannot use GET /owner/test-archive.
Apply migration 013 on the dedicated appointment database before upgrading.
Confirmed test rows are archived by an operator by setting test_archived_at and
canceled_at in one transaction. This releases their slots, preserves history and
lets the existing Google worker remove the tracked shared events.

Changing the pair or Login channel invalidates existing LINE sessions.
The password sign-in page retains its own cookie and does not load the SDK.

The LIFF page exchanges its access token with `POST /owner/auth/line` over
HTTPS. The API verifies the channel, lifetime and profile scope with LINE
and checks the returned profile ID against the configured pair. The page
keeps the resulting one-hour session in memory and sends it as
`Authorization: LineSession <session>` without web cookies. Logout revokes
the session. Reopening the LIFF app verifies LINE again. No schema change
is needed.

Only the authenticated owner can access settings and the calendar. Mutations
using a cookie require the owner site's origin. The one-time setup endpoint
uses the existing owner token. Until setup is complete, the old owner page can
still use its existing bearer token; after setup, that token cannot read or
change the calendar.

| Request | Body or response |
| --- | --- |
| `POST /owner/auth/setup` | One-time setup takes `{ username, password }` and the existing owner bearer token. |
| `POST /owner/auth/line` | Accepts only `{ accessToken }` from the owner origin and returns `{ session }` for authorized accounts. |
| `POST /owner/auth/login` | `{ username, password }`; issues a seven-day session cookie. |
| `POST /owner/auth/logout` | Revokes the current session and clears the cookie. |
| `GET /owner/settings` | `accepting` for today in Bangkok, `first_date`, `last_date`, `timezone`, and `weekly_hours`. |
| `PATCH /owner/settings` | `accepting` for today in Bangkok and/or `weekly_hours`. Each period is `{ weekday, start, end }`; Monday is `1`, Sunday is `7`. Times are `HH:mm`, with `24:00` allowed as an end. Separate periods represent breaks. |
| `GET /owner/calendar?from=YYYY-MM-DD&until=YYYY-MM-DD` | Active `bookings` with contact details and active `blocks`. `until` is exclusive; at most 93 days. |
| `POST /owner/bookings/:id/cancel` | Cancels the booking and releases the slot. |
| `POST /owner/blocks`, `PUT /owner/blocks/:id` | `{ start, end }` as `YYYY-MM-DDTHH:mm`; blocks can span multiple days. Existing bookings are kept. |
| `DELETE /owner/blocks/:id` | Marks a block removed. |

The optional [Google Calendar integration](BOSS_APPOINTMENTS_GOOGLE_CALENDAR.md) adds
`google_events`, `google_sync`, and the `source` label on web bookings only to
the authenticated calendar response. Google never participates in public
availability or in committing an appointment.

## Deployment

Use a logical database named `boss_appointments` on the existing Render Postgres instance, with a dedicated login named `boss_appointments_app`. It shares instance capacity and maintenance with the primary database. Do not use or edit the shared `DATABASE_URL`.

1. Check that the database and role names are unused. Using the instance administrator, create the database with `CREATE DATABASE boss_appointments TEMPLATE template0` and create `boss_appointments_app` as a login with no role memberships or administration privileges. Set its password securely (for example with `\password boss_appointments_app` in `psql`).
2. As the database owner, connect to the **new database** and apply [`001_init.sql`](../apps/admin-api/sql/boss-appointments/001_init.sql) via `psql -X -v ON_ERROR_STOP=1 -f apps/admin-api/sql/boss-appointments/001_init.sql`. The SQL refuses other databases. It grants the app login only the permissions needed by these routes. The shared `npm run db:migrate` does not discover this file.
3. Before enabling the login in the service, verify it cannot read or change existing business data even through permissions granted to `PUBLIC` in the old database, including elevated functions. PostgreSQL roles are instance-wide; a separate database alone does not remove privileges granted to `PUBLIC`. If there are conflicting grants, stop for review rather than editing the old database.
4. Verify both keys are absent from the service and any linked environment groups. Add only `BOSS_APPOINTMENTS_DATABASE_URL` (the new login and database, using Render's internal URL with `sslmode=require`) and `BOSS_APPOINTMENTS_OWNER_TOKEN` (a new 32-byte random token encoded as base64url). Verify the client address used for rate limiting behind Render's proxy before opening booking.

The API stays unmounted unless both keys are valid. It never falls back to the shared database. It does not import or change the local Easy!Appointments prototype. The normal Render deployment still runs the shared migration command; verify it has no pending migrations or ledger repairs before merging or deploying this feature.

### Switch an existing site to owner login

1. Apply [`002_owner_sessions.sql`](../apps/admin-api/sql/boss-appointments/002_owner_sessions.sql)
   to the **dedicated** `boss_appointments` database as its owner. Leave `001_init.sql`
   and the shared migration directory as-is.
2. Deploy the API update. The representative page stays on
   `https://sc-boss-appointments.onrender.com` and still uses the public API.
3. As the operator, open
   `https://paasrtsm-project.onrender.com/boss-appointments/owner/setup.html`,
   enter the existing owner token and choose the login credentials. Share only
   the username and password with the owner through a private channel.
4. Test the new login, refresh and logout, then deploy the static site's
   `/owner/` redirect. Existing owner bookmarks will lead to the new login.

This transition does not require environment-variable changes.

### Enable shared time slots

Before deploying the API that exposes shared slots, apply
[`004_allow_shared_appointment_slots.sql`](../apps/admin-api/sql/boss-appointments/004_allow_shared_appointment_slots.sql)
as the owner of the dedicated `boss_appointments` database. It replaces the
unique index with a non-unique partial index and keeps every booking and setting.
The shared `npm run db:migrate` only scans the root migrations directory.

### Store booking purposes

Apply [`005_add_booking_purposes.sql`](../apps/admin-api/sql/boss-appointments/005_add_booking_purposes.sql)
to the dedicated `boss_appointments` database before deploying the API. Deploy
the public page with the checkboxes after that API is live so the selections
are saved. Earlier bookings and callers that omit purposes use an empty list.

### Scope the booking switch to today

Apply [`007_scope_accepting_to_today.sql`](../apps/admin-api/sql/boss-appointments/007_scope_accepting_to_today.sql)
to the dedicated `boss_appointments` database before deploying the API. An existing
closed switch applies to the Bangkok date when the migration runs. The closure
expires at midnight in Bangkok. The public website and LINE page use the
existing date-specific slots endpoint.

### Book multiple times

Apply [`008_add_booking_batches.sql`](../apps/admin-api/sql/boss-appointments/008_add_booking_batches.sql)
to the dedicated `boss_appointments` database. Deploy the API first, then deploy
the booking website, which also serves the LINE form.
