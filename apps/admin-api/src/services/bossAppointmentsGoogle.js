"use strict";

const { CalendarProviderError, createBossAppointmentsGoogleClient } = require("./bossAppointmentsGoogleClient");

const outbox = "boss_appointments.google_outbox";
const workerLock = "hashtextextended('boss-appointments-google-outbox-v1', 0)";
const settleMs = 15 * 60_000;
const calendarIdPattern = /^[A-Za-z0-9_.+@#-]{3,255}$/;

function parseBossAppointmentsGoogleConfig(env) {
  const readCalendarIds = [...new Set(String(env.BOSS_APPOINTMENTS_GOOGLE_READ_CALENDAR_IDS || "")
    .split(",").map(id => id.trim()).filter(Boolean))];
  return {
    enabled: env.BOSS_APPOINTMENTS_GOOGLE_ENABLED === "true",
    clientId: env.BOSS_APPOINTMENTS_GOOGLE_CLIENT_ID || "",
    clientSecret: env.BOSS_APPOINTMENTS_GOOGLE_CLIENT_SECRET || "",
    refreshToken: env.BOSS_APPOINTMENTS_GOOGLE_REFRESH_TOKEN || "",
    readCalendarIds,
    writeCalendarId: String(env.BOSS_APPOINTMENTS_GOOGLE_WRITE_CALENDAR_ID || "").trim(),
    detailsCalendarId: String(env.BOSS_APPOINTMENTS_GOOGLE_DETAILS_CALENDAR_ID || "").trim(),
  };
}

function isReady(config) {
  const validId = (id) => calendarIdPattern.test(id) && id !== "primary";
  return Boolean(config.clientId && config.clientSecret && config.refreshToken &&
    validId(config.writeCalendarId) && config.readCalendarIds.length > 0 &&
    config.readCalendarIds.length <= 5 && config.readCalendarIds.every(validId));
}

function matchesBooking(event, job) {
  return event?.id === job.event_id && event.extendedProperties?.private?.scBossBookingId === job.booking_id;
}

function hasContact(event, email) {
  return Boolean(email && event.attendees?.some(guest => guest.email?.toLowerCase() === email.toLowerCase()));
}

function matchesTimes(event, job) {
  return ["start", "end"].every(key => Date.parse(event[key]?.dateTime) === Date.parse(`${job[key]}:00+07:00`));
}

const cancelUpdate = `
  desired_present = false, revision = revision + 1, attempts = 0,
  state = 'pending', next_attempt_at = statement_timestamp(), last_error = NULL
`;

function errorCode(error) {
  return error instanceof CalendarProviderError ? error.code : "unavailable";
}

function createBossAppointmentsGoogle({ db, config, fetchImpl }) {
  if (!db || !config?.enabled) return null;
  const ready = isReady(config);
  const provider = ready ? createBossAppointmentsGoogleClient(config, fetchImpl) : null;

  async function markDone(client, job) {
    await client.query(`
      UPDATE ${outbox} SET state = 'synced', last_error = NULL
      WHERE booking_id = $1 AND revision = $2
    `, [job.booking_id, job.revision]);
  }

  async function retry(client, job, code) {
    const delay = Math.min(3600, 15 * 2 ** Math.min(job.attempts - 1, 8));
    await client.query(`
      UPDATE ${outbox}
      SET state = $3, last_error = $4, next_attempt_at = statement_timestamp() + $5 * interval '1 second'
      WHERE booking_id = $1 AND revision = $2
    `, [job.booking_id, job.revision, code === "ownership_conflict" ? "blocked" : "retrying", code, delay]);
  }

  async function reconcile(client, job) {
    if (!job.desired_present && !job.insert_started_at) return true;
    if (job.calendar_id !== config.writeCalendarId) throw new CalendarProviderError("calendar_changed");
    let event = await provider.find(job);
    if (!job.desired_present) {
      if (!event || event.status === "cancelled") {
        if (!event) await provider.assertWritable();
        // After a lost insert response, an absent event is not yet proof of deletion.
        if (!job.insert_confirmed && Date.now() - Date.parse(job.insert_started_at) < settleMs) {
          throw new CalendarProviderError("awaiting_insert_settlement");
        }
        return true;
      }
      if (!matchesBooking(event, job) || typeof event.etag !== "string" || !event.etag) {
        throw new CalendarProviderError("ownership_conflict");
      }
      await provider.remove(job, event.etag, hasContact(event, job.contact_email));
      return true;
    }

    let inserted = false;
    if (!event) {
      // Persist intent before the request. A concurrent cancellation invalidates this revision.
      const begun = await client.query(`
        UPDATE ${outbox} SET insert_started_at = statement_timestamp()
        WHERE booking_id = $1 AND revision = $2
      `, [job.booking_id, job.revision]);
      if (!begun.rowCount) return false;
      try {
        event = await provider.insert(job);
        inserted = true;
      } catch (error) {
        if (error.status !== 409) throw error;
        event = await provider.find(job);
        if (!event) throw new CalendarProviderError("unavailable");
      }
    }
    if (!matchesBooking(event, job) || event.status === "cancelled") {
      throw new CalendarProviderError("ownership_conflict");
    }
    await client.query(`UPDATE ${outbox} SET insert_confirmed = true WHERE booking_id = $1`, [job.booking_id]);
    if (!inserted && !matchesTimes(event, job)) {
      if (typeof event.etag !== "string" || !event.etag) throw new CalendarProviderError("invalid_response");
      event = await provider.reschedule(job, event, hasContact(event, job.contact_email));
      if (!matchesBooking(event, job) || event.status === "cancelled" || !matchesTimes(event, job)) {
        throw new CalendarProviderError("invalid_response");
      }
    }
    if (job.contact_email && !hasContact(event, job.contact_email)) {
      if (typeof event.etag !== "string" || !event.etag) throw new CalendarProviderError("invalid_response");
      await provider.invite(job, event);
    }
    return true;
  }

  async function workOnce() {
    if (!ready) return false;
    const client = await db.connect();
    let locked = false;
    let releaseError;
    try {
      const { rows: [lock] } = await client.query(`SELECT pg_try_advisory_lock(${workerLock}) AS acquired`);
      locked = lock.acquired;
      if (!locked) return false;
      // Recover cancellations made while this integration was disabled. Never backfill untracked bookings.
      await client.query(`
        UPDATE ${outbox} SET ${cancelUpdate}
        FROM boss_appointments.bookings AS b
        WHERE google_outbox.booking_id = b.id AND google_outbox.desired_present AND b.canceled_at IS NOT NULL
      `);
      const { rows: [job] } = await client.query(`
        WITH next_job AS (
          SELECT o.booking_id, b.contact_email, b.company, b.visitor_name, b.purposes,
                 to_char(b.starts_at, 'YYYY-MM-DD"T"HH24:MI') AS start,
                 to_char(b.starts_at + interval '30 minutes', 'YYYY-MM-DD"T"HH24:MI') AS end
          FROM ${outbox} o JOIN boss_appointments.bookings b ON b.id = o.booking_id
          WHERE o.state IN ('pending', 'retrying') AND o.next_attempt_at <= statement_timestamp()
          ORDER BY o.next_attempt_at, o.booking_id LIMIT 1
          FOR UPDATE OF o SKIP LOCKED
        )
        UPDATE ${outbox} o SET attempts = o.attempts + 1
        FROM next_job j WHERE o.booking_id = j.booking_id
        RETURNING o.*, j.start, j.end, j.contact_email, j.company, j.visitor_name, j.purposes
      `);
      if (!job) return false;
      try {
        if (await reconcile(client, job)) await markDone(client, job);
      } catch (error) {
        await retry(client, job, errorCode(error));
      }
      return true;
    } finally {
      if (locked) {
        try {
          await client.query(`SELECT pg_advisory_unlock(${workerLock})`);
        } catch (error) {
          releaseError = error;
        }
      }
      client.release(releaseError);
    }
  }

  return {
    ready,
    async enqueue(client, bookingId) {
      if (!ready) return;
      const eventId = `scboss${bookingId.replace(/-/g, "")}`;
      await client.query(`
        INSERT INTO ${outbox} (booking_id, calendar_id, event_id)
        VALUES ($1, $2, $3)
      `, [bookingId, config.writeCalendarId, eventId]);
    },

    async enqueueUpdate(client, bookingId) {
      const eventId = `scboss${bookingId.replace(/-/g, "")}`;
      await client.query(`
        INSERT INTO ${outbox} (booking_id, calendar_id, event_id)
        VALUES ($1, $2, $3)
        ON CONFLICT (booking_id) DO UPDATE
        SET revision = google_outbox.revision + 1, attempts = 0, state = 'pending',
            next_attempt_at = statement_timestamp(), last_error = NULL
        WHERE google_outbox.desired_present
      `, [bookingId, config.writeCalendarId, eventId]);
    },

    async cancel(client, bookingId) {
      if (!ready) return;
      await client.query(`
        UPDATE ${outbox} SET ${cancelUpdate}
        WHERE booking_id = $1 AND desired_present
      `, [bookingId]);
    },

    async ownerCalendar(local, from, until) {
      const base = { ...local, bookings: local.bookings.map(booking => ({ ...booking, source: "web" })) };
      if (!ready) return { ...base, google_events: [], google_sync: { read_status: "misconfigured" } };
      const report = { read_status: "ok" };
      try {
        const { rows: [counts] } = await db.query(`
          SELECT count(*) FILTER (WHERE state = 'pending')::int AS pending,
                 count(*) FILTER (WHERE state = 'retrying')::int AS retrying,
                 count(*) FILTER (WHERE state = 'blocked')::int AS blocked
          FROM ${outbox}
        `);
        Object.assign(report, counts);
      } catch {
        report.write_status = "unavailable";
      }
      const signal = AbortSignal.timeout(8000);
      const outcomes = await Promise.allSettled(config.readCalendarIds.map(id => provider.list(id, from, until, signal)));
      const events = outcomes.flatMap(item => item.status === "fulfilled" ? item.value : []);
      const failures = outcomes.filter(item => item.status === "rejected");
      if (failures.length) {
        report.read_status = failures.length < outcomes.length ? "partial" :
          failures.some(failure => errorCode(failure.reason) === "authorization") ? "authorization" : "unavailable";
      }
      let visibleEvents;
      try {
        const owned = new Set();
        const tracked = events.filter(event => typeof event.bookingId === "string");
        if (tracked.length) {
          const { rows } = await db.query(`
            SELECT booking_id::text, calendar_id, event_id FROM ${outbox}
            WHERE event_id = ANY($1::text[])
          `, [[...new Set(tracked.map(event => event.id))]]);
          for (const row of rows) owned.add(JSON.stringify([row.calendar_id, row.event_id, row.booking_id]));
        }
        const seen = new Set();
        visibleEvents = [];
        for (const event of events) {
          if (owned.has(JSON.stringify([event.calendarId, event.id, event.bookingId]))) continue;
          const key = event.uid ? JSON.stringify([event.uid, event.start]) : JSON.stringify([event.calendarId, event.id]);
          if (seen.has(key)) continue;
          seen.add(key);
          visibleEvents.push({ source: "google", title: event.title, start: event.start, end: event.end, all_day: event.all_day });
        }
      } catch {
        report.read_status = "unavailable";
        visibleEvents = [];
      }
      return { ...base, google_events: visibleEvents, google_sync: report, google_calendar_id: config.writeCalendarId };
    },

    workOnce,
    startWorker({ intervalMs = 5000 } = {}) {
      if (!ready) return async () => {};
      let stopped = false;
      let timer;
      let pending;
      function tick() {
        pending = workOnce().catch(() => console.error("[boss-appointments-google] worker unavailable"))
          .finally(() => { if (!stopped) timer = setTimeout(tick, intervalMs); });
      }
      tick();
      return async () => {
        stopped = true;
        clearTimeout(timer);
        await pending;
      };
    },
  };
}

module.exports = { createBossAppointmentsGoogle, parseBossAppointmentsGoogleConfig };
