"use strict";

const { createHash } = require("node:crypto");

const SLOT_MINUTES = 30;
const BOOKING_DAYS = 30;
const CLOSED_TODAY = "วันนี้ปิดรับนัด กรุณาเลือกวันอื่น";
const UNAVAILABLE = "เวลานี้ไม่ว่างแล้ว กรุณาเลือกเวลาใหม่";
const CANCELED = "นัดเดิมถูกยกเลิกแล้ว กรุณาเลือกเวลาจองใหม่";
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const DATE_PATTERN = /^[1-9]\d{3}-\d{2}-\d{2}$/;
const TIME_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const BOOKING_PURPOSES = new Set(["invoice_submission", "product_presentation"]);

class AppointmentError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function dateOnly(value) {
  if (typeof value === "string" && DATE_PATTERN.test(value)) {
    const date = new Date(`${value}T00:00:00Z`);
    if (Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value) return date;
  }
  throw new AppointmentError(400, "กรุณาระบุวันที่ให้ถูกต้อง");
}

function localDateTime(value) {
  if (typeof value !== "string" || value.length !== 16 || value[10] !== "T" ||
      !TIME_PATTERN.test(value.slice(11))) {
    throw new AppointmentError(400, "กรุณาระบุวันและเวลาให้ถูกต้อง");
  }
  dateOnly(value.slice(0, 10));
  return value;
}

function contactText(value) {
  const text = typeof value === "string" ? value.trim() : "";
  if (!/^[^<>\p{C}]{1,100}$/u.test(text) || !/[\p{L}\p{N}]/u.test(text)) {
    throw new AppointmentError(400, "กรุณาตรวจสอบชื่อและบริษัท");
  }
  return text;
}

function hoursRange(start, end, errorMessage) {
  if (typeof start !== "string" || !TIME_PATTERN.test(start) ||
      typeof end !== "string" || !(TIME_PATTERN.test(end) || end === "24:00")) {
    throw new AppointmentError(400, errorMessage);
  }
  const minutes = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
  if (minutes(end) - minutes(start) < SLOT_MINUTES) {
    throw new AppointmentError(400, "แต่ละช่วงรับนัดต้องยาวอย่างน้อย 30 นาที");
  }
}

function weeklyHours(value) {
  const errorMessage = "กรุณาระบุเวลารับนัดประจำสัปดาห์ให้ถูกต้อง";
  if (!Array.isArray(value) || value.length > 48 * 7) {
    throw new AppointmentError(400, errorMessage);
  }
  const hours = value.map((period) => {
    const { weekday, start, end } = period || {};
    if (!Number.isInteger(weekday) || weekday < 1 || weekday > 7) throw new AppointmentError(400, errorMessage);
    hoursRange(start, end, errorMessage);
    return { weekday, start, end };
  }).sort((a, b) => a.weekday - b.weekday || a.start.localeCompare(b.start));

  if (hours.some((period, index) => index > 0 &&
      period.weekday === hours[index - 1].weekday && period.start < hours[index - 1].end)) {
    throw new AppointmentError(400, "ช่วงเวลารับนัดซ้อนกัน");
  }
  return hours;
}

function blockRange(body) {
  const start = localDateTime(body?.start);
  const end = localDateTime(body?.end);
  if (end <= start) throw new AppointmentError(400, "เวลาสิ้นสุดต้องอยู่หลังเวลาเริ่มต้น");
  return [start, end];
}

const bangkokToday = "(statement_timestamp() AT TIME ZONE 'Asia/Bangkok')::date";
const acceptingToday = `(accepting OR accepting_set_on <> ${bangkokToday})`;
const settingsSql = `
  SELECT ${acceptingToday} AS accepting, weekly_hours,
         CASE WHEN today_override_on = ${bangkokToday} THEN
           jsonb_build_object('start', left(today_override_start::text, 5), 'end', left(today_override_end::text, 5))
         END AS today_override,
         to_char(${bangkokToday}, 'YYYY-MM-DD') AS first_date,
         to_char(${bangkokToday} + $1::integer, 'YYYY-MM-DD') AS last_date
  FROM boss_appointments.settings
  WHERE singleton
`;

async function readAvailability(db, date = null, ignoreBooking = null) {
  const { rows: [state] } = await db.query(`
    WITH settings AS (${settingsSql}),
         booking_day AS (SELECT coalesce($2::date, ${bangkokToday}) AS day)
    SELECT settings.*, extract(isodow FROM booking_day.day)::integer AS weekday,
           ARRAY(
             SELECT to_char(slot.start, 'HH24:MI')
             FROM jsonb_to_recordset(
               CASE WHEN booking_day.day = settings.first_date::date AND settings.today_override IS NOT NULL THEN
                 jsonb_build_array(settings.today_override || jsonb_build_object('weekday', extract(isodow FROM booking_day.day)::integer))
               ELSE settings.weekly_hours END
             ) AS period(weekday int, start time, "end" time)
             CROSS JOIN LATERAL generate_series(
               booking_day.day + period.start,
               booking_day.day + period."end" - interval '30 minutes',
               interval '30 minutes'
             ) AS slot(start)
             WHERE period.weekday = extract(isodow FROM booking_day.day)
               AND slot.start > statement_timestamp() AT TIME ZONE 'Asia/Bangkok'
               AND NOT EXISTS (
                 SELECT 1 FROM boss_appointments.blocks AS block
                 WHERE block.removed_at IS NULL
                   AND tsrange(block.starts_at, block.ends_at) &&
                       tsrange(slot.start, slot.start + interval '30 minutes')
               )
               AND NOT EXISTS (
                 SELECT 1 FROM boss_appointments.bookings AS booking
                 WHERE booking.canceled_at IS NULL
                   AND booking.id IS DISTINCT FROM $3::uuid
                   AND booking.starts_at <> slot.start
                   AND booking.starts_at > slot.start - interval '30 minutes'
                   AND booking.starts_at < slot.start + interval '30 minutes'
               )
             ORDER BY slot.start
           ) AS times
    FROM settings CROSS JOIN booking_day
  `, [BOOKING_DAYS, date, ignoreBooking]);
  return state;
}

async function availability(db, date, ignoreBooking) {
  const state = await readAvailability(db, date, ignoreBooking);
  if (date < state.first_date || date > state.last_date) {
    throw new AppointmentError(400, "กรุณาเลือกวันที่ภายใน 30 วันข้างหน้า");
  }
  if (date === state.first_date && !state.accepting) throw new AppointmentError(403, CLOSED_TODAY);
  return state.times;
}

async function ownerSettings(db) {
  const { weekday, times, ...settings } = await readAvailability(db);
  let todayAvailability = "open";
  if (!settings.today_override && !settings.weekly_hours.some(period => period.weekday === weekday)) todayAvailability = "no_schedule";
  else if (!settings.accepting) todayAvailability = "closed";
  else if (!times.length) todayAvailability = "no_slots";
  return { ...settings, timezone: "Asia/Bangkok", today_availability: todayAvailability };
}

async function withCalendarLock(db, update) {
  const client = await db.connect();
  let releaseError;
  try {
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    await client.query("SET LOCAL lock_timeout = '2s'");
    // Booking, cancellation and schedule changes use the same row lock.
    await client.query("SELECT singleton FROM boss_appointments.settings WHERE singleton FOR UPDATE");
    const result = await update(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      releaseError = rollbackError;
    }
    throw error;
  } finally {
    client.release(releaseError);
  }
}

const bookingColumns = `
  id, to_char(starts_at, 'YYYY-MM-DD"T"HH24:MI') AS start,
  to_char(starts_at + interval '30 minutes', 'YYYY-MM-DD"T"HH24:MI') AS end,
  visitor_name AS name, company, phone, purposes, contact_email AS email
`;

async function activeBooking(db, id) {
  const { rows: [booking] } = await db.query(`
    SELECT ${bookingColumns} FROM boss_appointments.bookings WHERE id = $1 AND canceled_at IS NULL
  `, [id]);
  if (!booking) throw new AppointmentError(404, "ไม่พบนัดหมายที่ยังใช้งานอยู่");
  return booking;
}
const receiptColumns = `
  id, to_char(starts_at, 'YYYY-MM-DD') AS date,
  to_char(starts_at, 'HH24:MI') AS start,
  to_char(starts_at + interval '30 minutes', 'HH24:MI') AS end
`;
const blockColumns = `
  id, to_char(starts_at, 'YYYY-MM-DD"T"HH24:MI') AS start,
  to_char(ends_at, 'YYYY-MM-DD"T"HH24:MI') AS end
`;

function batchReceipt(date, bookings, lineBooking) {
  const slots = bookings.map(({ start, end }) => ({ start, end }));
  return { date, slots, ...(lineBooking && { line_notification: "queued" }) };
}

async function findBatchReceipt(client, requestId, fingerprint, date, lineBooking) {
  const { rows: [batch] } = await client.query(
    "SELECT fingerprint FROM boss_appointments.booking_batches WHERE id = $1", [requestId],
  );
  if (!batch) return null;
  if (batch.fingerprint !== fingerprint) {
    throw new AppointmentError(409, "ข้อมูลการจองเปลี่ยนไป กรุณาเลือกเวลาและลองอีกครั้ง");
  }
  const { rows: bookings } = await client.query(`
    SELECT ${receiptColumns}, canceled_at FROM boss_appointments.bookings
    WHERE batch_id = $1 ORDER BY starts_at
  `, [requestId]);
  if (bookings.some(({ canceled_at }) => canceled_at)) throw new AppointmentError(409, CANCELED);
  return batchReceipt(date, bookings, lineBooking);
}

function createBossAppointmentsService(db, google = null, line = null) {
  return {
    async settings(includeHours = false) {
      if (includeHours) return ownerSettings(db);
      const { rows: [{ first_date, last_date }] } = await db.query(settingsSql, [BOOKING_DAYS]);
      // Existing public clients use accepting to show the date picker for all dates.
      return { first_date, last_date, accepting: true, timezone: "Asia/Bangkok" };
    },

    async slots(date) {
      dateOnly(date);
      return { times: await availability(db, date) };
    },

    async recordAttempt(clientHash) {
      const result = await db.query(`
        WITH current_window AS (SELECT date_trunc('minute', statement_timestamp()) AS starts_at),
        expired AS (
          SELECT ctid FROM boss_appointments.booking_attempts
          WHERE window_start < (SELECT starts_at FROM current_window)
          LIMIT 100 FOR UPDATE SKIP LOCKED
        ), pruned AS (
          DELETE FROM boss_appointments.booking_attempts WHERE ctid IN (SELECT ctid FROM expired)
        )
        INSERT INTO boss_appointments.booking_attempts AS counter (window_start, client_hash, attempts)
        SELECT starts_at, $1, 1 FROM current_window
        ON CONFLICT (window_start, client_hash)
        DO UPDATE SET attempts = counter.attempts + 1 WHERE counter.attempts < 12
        RETURNING attempts
      `, [clientHash]);
      return result.rowCount > 0;
    },

    async reserve(body, lineBooking = null) {
      const { date, time, times, requestId, name, company, phone, purposes = [] } = body || {};
      dateOnly(date);
      const isBatch = times !== undefined;
      const number = typeof phone === "string" && phone.length <= 30 ? phone.replace(/[ ().-]/g, "") : "";
      if (!/^\+?[0-9]{8,15}$/.test(number) ||
          (!isBatch && (typeof time !== "string" || !TIME_PATTERN.test(time)))) {
        throw new AppointmentError(400, "กรุณาตรวจสอบเวลาและเบอร์โทรศัพท์");
      }
      if (isBatch && (time !== undefined || typeof requestId !== "string" || !UUID.test(requestId) ||
          !Array.isArray(times) || times.length === 0 || times.length > 24 * 60 / SLOT_MINUTES ||
          times.some(value => typeof value !== "string" || !TIME_PATTERN.test(value)) ||
          new Set(times).size !== times.length)) {
        throw new AppointmentError(400, "กรุณาเลือกช่วงเวลาที่ต้องการจองให้ถูกต้อง");
      }
      const selected = isBatch ? [...times].sort() : [time];
      const visitor = contactText(name);
      const visitorCompany = contactText(company);
      if (!Array.isArray(purposes) || purposes.length > BOOKING_PURPOSES.size ||
          (lineBooking && purposes.length === 0) ||
          purposes.some(purpose => !BOOKING_PURPOSES.has(purpose)) || new Set(purposes).size !== purposes.length) {
        throw new AppointmentError(400, "กรุณาเลือกวัตถุประสงค์การนัดให้ถูกต้อง");
      }
      return withCalendarLock(db, async (client) => {
        const batchId = isBatch ? requestId : null;
        let fingerprint;
        if (isBatch) {
          fingerprint = createHash("sha256").update(JSON.stringify([
            lineBooking?.userId ?? null, date, selected, visitor, visitorCompany, number, [...purposes].sort(),
          ])).digest("hex");
          const prior = await findBatchReceipt(client, batchId, fingerprint, date, lineBooking);
          if (prior) return prior;
        } else if (lineBooking) {
          const { rows: [prior] } = await client.query(`
            SELECT ${receiptColumns}, canceled_at
            FROM boss_appointments.bookings b JOIN boss_appointments.line_bookings l ON b.id = l.booking_id
            WHERE l.user_id = $1 AND l.request_id = $2
          `, [lineBooking.userId, lineBooking.requestId]);
          if (prior?.canceled_at) throw new AppointmentError(409, CANCELED);
          if (prior) return { date: prior.date, start: prior.start, end: prior.end, line_notification: "queued" };
        }
        const available = await availability(client, date);
        if (selected.some(value => !available.includes(value))) throw new AppointmentError(409, UNAVAILABLE);
        if (isBatch) {
          await client.query(
            "INSERT INTO boss_appointments.booking_batches (id, fingerprint) VALUES ($1, $2)", [batchId, fingerprint],
          );
        }
        const { rows: bookings } = await client.query(`
          INSERT INTO boss_appointments.bookings (starts_at, visitor_name, company, phone, purposes, batch_id)
          SELECT slot, $2, $3, $4, $5, $6 FROM unnest($1::timestamp[]) AS selected(slot)
          RETURNING ${receiptColumns}
        `, [selected.map(value => `${date}T${value}`), visitor, visitorCompany, number, purposes, batchId]);
        for (const { id, ...receipt } of bookings) {
          if (google) await google.enqueue(client, id);
          if (lineBooking) {
            await client.query(`
              INSERT INTO boss_appointments.line_bookings (booking_id, user_id, request_id)
              VALUES ($1, $2, coalesce($3::uuid, gen_random_uuid()))
            `, [id, lineBooking.userId, isBatch ? null : lineBooking.requestId]);
          }
          if (line) await line.enqueue(client, id, lineBooking?.userId, "confirmed", {
            ...receipt, name: visitor, company: visitorCompany, purposes,
          });
        }
        if (isBatch) {
          bookings.sort((first, second) => first.start.localeCompare(second.start));
          return batchReceipt(date, bookings, lineBooking);
        }
        const { date: bookingDate, start, end } = bookings[0];
        return { date: bookingDate, start, end, ...(lineBooking && { line_notification: "queued" }) };
      });
    },

    async myLineBookings(userId) {
      const { rows } = await db.query(`
        WITH appointments AS (
          SELECT b.id, b.starts_at, b.purposes, b.contact_email IS NOT NULL AS email_requested,
                 b.canceled_at IS NOT NULL AS canceled,
                 b.starts_at + interval '30 minutes' <=
                   (statement_timestamp() AT TIME ZONE 'Asia/Bangkok') AS past
          FROM boss_appointments.line_bookings l
          JOIN boss_appointments.bookings b ON b.id = l.booking_id
          WHERE l.user_id = $1 AND b.test_archived_at IS NULL AND b.starts_at >= ${bangkokToday} - 30
        )
        SELECT id, to_char(starts_at, 'YYYY-MM-DD') AS date,
               to_char(starts_at, 'HH24:MI') AS start,
               to_char(starts_at + interval '30 minutes', 'HH24:MI') AS end,
               purposes, canceled, past, email_requested
        FROM appointments
        ORDER BY (canceled OR past),
                 CASE WHEN NOT (canceled OR past) THEN starts_at END ASC,
                 starts_at DESC, id
      `, [userId]);
      return rows;
    },

    async requestCalendarInvite(id, userId, value) {
      const email = typeof value === "string" ? value.trim() : "";
      const parts = email.split("@");
      const [mailbox, domain] = parts;
      const validMailbox = /^[a-z0-9.!#$%&'*+/=?^_\x60{|}~-]{1,64}$/i.test(mailbox) &&
        !mailbox.startsWith(".") && !mailbox.endsWith(".") && !mailbox.includes("..");
      const validDomain = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(domain);
      if (email.length > 254 || parts.length !== 2 || !validMailbox || !validDomain) {
        throw new AppointmentError(400, "กรุณากรอกอีเมลให้ถูกต้อง");
      }
      if (!google?.ready) throw new AppointmentError(503, "ระบบส่งคำเชิญยังไม่พร้อม กรุณาลองใหม่ภายหลัง");
      const normalized = `${mailbox}@${domain.toLowerCase()}`;
      return withCalendarLock(db, async (client) => {
        const { rows: [booking] } = await client.query(`
          SELECT b.contact_email, b.canceled_at, b.starts_at + interval '30 minutes'
              <= (statement_timestamp() AT TIME ZONE 'Asia/Bangkok') AS past
          FROM boss_appointments.bookings b JOIN boss_appointments.line_bookings l ON l.booking_id = b.id
          WHERE b.id = $1 AND l.user_id = $2 AND b.test_archived_at IS NULL
        `, [id, userId]);
        if (!booking) throw new AppointmentError(404, "ไม่พบนัดหมาย");
        if (booking.canceled_at || booking.past) {
          throw new AppointmentError(409, "นัดนี้สิ้นสุดหรือถูกยกเลิกแล้ว");
        }
        if (booking.contact_email) {
          if (booking.contact_email.toLowerCase() === normalized.toLowerCase()) return;
          throw new AppointmentError(409, "นัดนี้มีคำขอส่งคำเชิญแล้ว");
        }
        await client.query("UPDATE boss_appointments.bookings SET contact_email = $2 WHERE id = $1", [id, normalized]);
      await google.enqueueUpdate(client, id);
      });
    },

    async updateSettings(body) {
      const { accepting, weekly_hours: hours } = body || {};
      if ((accepting === undefined && hours === undefined) ||
          (accepting !== undefined && typeof accepting !== "boolean")) {
        throw new AppointmentError(400, "กรุณาระบุสถานะเปิดรับนัดหรือเวลารับนัด");
      }
      const validatedHours = hours === undefined ? null : JSON.stringify(weeklyHours(hours));
      return withCalendarLock(db, async (client) => {
        await client.query(`
          UPDATE boss_appointments.settings
          SET accepting = coalesce($1, accepting),
              accepting_set_on = CASE WHEN $1::boolean IS NULL THEN accepting_set_on ELSE ${bangkokToday} END,
              weekly_hours = coalesce($2, weekly_hours)
          WHERE singleton
        `, [accepting ?? null, validatedHours]);
        return ownerSettings(client);
      });
    },

    async openToday(body) {
      const { date, start, end } = body || {};
      dateOnly(date);
      hoursRange(start, end, "กรุณาระบุเวลาเริ่มและสิ้นสุดของวันนี้ให้ถูกต้อง");
      return withCalendarLock(db, async (client) => {
        const updated = await client.query(`
          UPDATE boss_appointments.settings
          SET today_override_on = $1::date, today_override_start = $2::time, today_override_end = $3::time,
              accepting = true, accepting_set_on = $1::date
          WHERE singleton AND $1::date = ${bangkokToday}
        `, [date, start, end]);
        if (!updated.rowCount) throw new AppointmentError(409, "วันที่เปลี่ยนแล้ว กรุณาเปิดหน้าตารางนัดอีกครั้ง");
        const settings = await ownerSettings(client);
        if (settings.first_date !== date) throw new AppointmentError(409, "วันที่เปลี่ยนแล้ว กรุณาเปิดหน้าตารางนัดอีกครั้ง");
        if (settings.today_availability !== "open") {
          throw new AppointmentError(409, "ช่วงนี้ไม่มีเวลาที่จองได้ กรุณาเลือกช่วงใหม่");
        }
        return settings;
      });
    },

    async calendar(from, until) {
      const days = (dateOnly(until) - dateOnly(from)) / 86_400_000;
      if (days < 1 || days > 93) throw new AppointmentError(400, "เลือกช่วงปฏิทินได้สูงสุด 93 วัน");
      const result = await db.query(`
        SELECT ARRAY(
          SELECT to_jsonb(booking) FROM (
            SELECT ${bookingColumns} FROM boss_appointments.bookings
            WHERE canceled_at IS NULL AND starts_at >= $1::date AND starts_at < $2::date
            ORDER BY starts_at, created_at, id
          ) booking
        ) AS bookings,
        ARRAY(
          SELECT to_jsonb(block) FROM (
            SELECT ${blockColumns} FROM boss_appointments.blocks
            WHERE removed_at IS NULL
              AND tsrange(starts_at, ends_at) && tsrange($1::date, $2::date)
            ORDER BY starts_at, id
          ) block
        ) AS blocks
      `, [from, until]);
      const local = result.rows[0];
      return google ? google.ownerCalendar(local, from, until) : local;
    },

    async testBookingArchive() {
      const { rows } = await db.query(`
        SELECT ${receiptColumns}, visitor_name AS name, company, purposes
        FROM boss_appointments.bookings
        WHERE test_archived_at IS NOT NULL
        ORDER BY starts_at DESC, id
      `);
      return rows;
    },

    async booking(id) {
      return activeBooking(db, id);
    },

    async rescheduleSlots(id, date) {
      dateOnly(date);
      await activeBooking(db, id);
      return { times: await availability(db, date, id) };
    },

    async reschedule(id, body) {
      const { date, time, expectedStart } = body || {};
      dateOnly(date);
      localDateTime(expectedStart);
      if (typeof time !== "string" || !TIME_PATTERN.test(time)) {
        throw new AppointmentError(400, "กรุณาเลือกเวลาใหม่");
      }
      const nextStart = `${date}T${time}`;
      return withCalendarLock(db, async (client) => {
        const booking = await activeBooking(client, id);
        if (booking.start === nextStart) return booking;
        if (booking.start !== expectedStart) {
          throw new AppointmentError(409, "วันเวลานัดเปลี่ยนแล้ว กรุณาโหลดรายการใหม่");
        }
        if (!(await availability(client, date, id)).includes(time)) throw new AppointmentError(409, UNAVAILABLE);
        const { rows: [updated] } = await client.query(`
          UPDATE boss_appointments.bookings SET starts_at = $2::timestamp
          WHERE id = $1 RETURNING ${bookingColumns}
        `, [id, nextStart]);
        if (google) await google.enqueueUpdate(client, id);
        if (line) {
          const { rows: [recipient] } = await client.query(
            "SELECT user_id FROM boss_appointments.line_bookings WHERE booking_id = $1", [id],
          );
          await line.enqueueReschedule(client, updated, booking.start, recipient?.user_id);
        }
        return updated;
      });
    },

    async cancel(id) {
      return withCalendarLock(db, async (client) => {
        const result = await client.query(`
          UPDATE boss_appointments.bookings SET canceled_at = coalesce(canceled_at, now())
          WHERE id = $1 AND test_archived_at IS NULL
        `, [id]);
        if (result.rowCount && google) await google.cancel(client, id);
        if (result.rowCount && line) {
          const { rows: [booking] } = await client.query(`
            SELECT ${receiptColumns}, l.user_id, b.visitor_name AS name, b.company, b.purposes
            FROM boss_appointments.bookings b LEFT JOIN boss_appointments.line_bookings l ON b.id = l.booking_id
            WHERE b.id = $1
          `, [id]);
          if (booking) await line.enqueue(client, id, booking.user_id, "canceled", booking);
        }
        return result.rowCount > 0;
      });
    },

    async addBlock(body) {
      const bounds = blockRange(body);
      return withCalendarLock(db, async (client) => {
        const { rows: [block] } = await client.query(`
          INSERT INTO boss_appointments.blocks (starts_at, ends_at) VALUES ($1, $2)
          RETURNING ${blockColumns}
        `, bounds);
        return block;
      });
    },

    async updateBlock(id, body) {
      const bounds = blockRange(body);
      return withCalendarLock(db, async (client) => {
        const { rows: [block] } = await client.query(`
          UPDATE boss_appointments.blocks SET starts_at = $1, ends_at = $2
          WHERE id = $3 AND removed_at IS NULL RETURNING ${blockColumns}
        `, [...bounds, id]);
        return block;
      });
    },

    async removeBlock(id) {
      return withCalendarLock(db, async (client) => {
        const result = await client.query(`
          UPDATE boss_appointments.blocks SET removed_at = coalesce(removed_at, now()) WHERE id = $1
        `, [id]);
        return result.rowCount > 0;
      });
    },
  };
}

module.exports = { AppointmentError, UNAVAILABLE, UUID, createBossAppointmentsService };
