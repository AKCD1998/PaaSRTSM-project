"use strict";

const { appointmentMessage, ownerPage } = require("./bossAppointmentsLineMessage");

const LINE_USER = /^U[0-9a-f]{32}$/;
const outbox = "boss_appointments.line_outbox";
const rescheduleOutbox = "boss_appointments.line_reschedule_outbox";
const purposes = { invoice_submission: "วางบิล (บัญชี)", product_presentation: "เสนอสินค้า (จัดซื้อ)" };

function purposeText(keys) {
  return keys.map(key => purposes[key]).filter(Boolean).join(" และ ");
}

function parseBossAppointmentsLineConfig(env) {
  // Owner access is independent of who receives staff notifications.
  const owners = String(env.BOSS_APPOINTMENTS_LINE_OWNER_IDS || "").split(",").map(id => id.trim());
  return {
    archiveAdminId: String(env.BOSS_APPOINTMENTS_LINE_ARCHIVE_ADMIN_ID || "").trim(),
    ownerIds: owners.length === 2 && owners[0] !== owners[1] && owners.every(id => LINE_USER.test(id))
      ? owners : [],
    enabled: env.BOSS_APPOINTMENTS_LINE_ENABLED === "true",
    loginChannelId: String(env.BOSS_APPOINTMENTS_LINE_LOGIN_CHANNEL_ID || "").trim(),
    accessToken: String(env.BOSS_APPOINTMENTS_LINE_ACCESS_TOKEN || "").trim(),
    adminIds: [...new Set(String(env.BOSS_APPOINTMENTS_LINE_ADMIN_IDS || "")
      .split(",").map(value => value.trim()).filter(value => LINE_USER.test(value)))],
  };
}

function createBossAppointmentsLine({ db, config, fetchImpl = fetch }) {
  if (!db || !config?.enabled || !config.accessToken || !/^\d{5,24}$/.test(config.loginChannelId)) return null;

  async function readIdentity(url, options = {}) {
    const response = await fetchImpl(url, { ...options, redirect: "error" });
    if ([400, 401, 403].includes(response.status)) return null;
    if (!response.ok) throw new Error("LINE Login verification unavailable");
    return response.json();
  }

  async function verifyIdToken(token) {
    const user = await readIdentity("https://api.line.me/oauth2/v2.1/verify", {
      method: "POST",
      body: new URLSearchParams({ id_token: token, client_id: config.loginChannelId }),
      signal: AbortSignal.timeout(7000),
    });
    if (user?.iss !== "https://access.line.me" || user.aud !== config.loginChannelId ||
        typeof user.sub !== "string" || !LINE_USER.test(user.sub)) return null;
    return user.sub;
  }

  async function verifyAccessToken(token) {
    const signal = AbortSignal.timeout(7000);
    const query = new URLSearchParams({ access_token: token });
    const claims = await readIdentity(`https://api.line.me/oauth2/v2.1/verify?${query}`, { signal });
    if (claims?.client_id !== config.loginChannelId ||
        !Number.isFinite(claims.expires_in) || claims.expires_in <= 0 ||
        typeof claims.scope !== "string" || !claims.scope.split(/\s+/).includes("profile")) return null;

    const profile = await readIdentity("https://api.line.me/v2/profile", {
      headers: { Authorization: `Bearer ${token}` }, signal,
    });
    return typeof profile?.userId === "string" && LINE_USER.test(profile.userId) ? profile.userId : null;
  }

  async function enqueue(client, bookingId, userId, kind, details) {
    const admins = config.adminIds.filter(id => id !== userId);
    if (kind === "canceled") {
      await client.query(`
        UPDATE ${outbox} SET state = 'failed'
        WHERE booking_id = $1 AND kind = 'confirmed' AND state = 'pending'
      `, [bookingId]);
      await invalidateReschedules(client, bookingId);
    }
    if (!userId && !admins.length) return;
    const time = `${details.date} เวลา ${details.start}–${details.end} น. (เวลาไทย)`;
    const reason = purposeText(details.purposes);
    const status = kind === "confirmed" ? "มีนัดใหม่" : "ยกเลิกนัดแล้ว";
    // Keep the stored message readable for the previous worker during a rollout.
    const representative = kind === "confirmed"
      ? `คุณได้นัดหมายคุณทรงพล บริษัท เอสซี กรุ๊ป ที่สำนักงานแล้ว\n${time}\n${reason}\n\nหากมีการเปลี่ยนแปลงหรือยกเลิก เราจะแจ้งให้ทราบอีกครั้งทาง LINE`
      : `นัดหมายกับคุณทรงพลที่สำนักงานถูกยกเลิกแล้ว\n${time}\n${reason}`;
    const administrator = `${status}\n${details.name} จาก ${details.company}\n${time}\n${reason}\n\nหากต้องการเลื่อนหรือยกเลิก กรุณาติดต่อผู้แทนก่อนดำเนินการ\n${ownerPage}`;
    await client.query(`
      INSERT INTO ${outbox} (booking_id, kind, recipient, message)
      SELECT $1, $2, n.recipient, n.message
      FROM unnest($3::text[], $4::text[]) AS n(recipient, message)
      ON CONFLICT (booking_id, kind, recipient) DO NOTHING
    `, [bookingId, kind, [...(userId ? [userId] : []), ...admins],
      [...(userId ? [representative] : []), ...admins.map(() => administrator)]]);
  }

  async function invalidateReschedules(client, bookingId) {
    await client.query(`
      UPDATE ${rescheduleOutbox} SET state = 'failed' WHERE booking_id = $1 AND state = 'pending'
    `, [bookingId]);
  }

  async function enqueueReschedule(client, booking, previousStart, userId) {
    const recipients = [...new Set([userId, ...config.adminIds].filter(Boolean))];
    await invalidateReschedules(client, booking.id);
    if (!recipients.length) return;
    await client.query(`
      INSERT INTO ${rescheduleOutbox} (booking_id, recipient, previous_start, new_start)
      SELECT $1, recipient, $2::timestamp, $3::timestamp FROM unnest($4::text[]) AS n(recipient)
    `, [booking.id, previousStart, booking.start, recipients]);
  }

  async function claim(table) {
    const rescheduled = table === rescheduleOutbox;
    // Claim for two minutes before sending; the stable retry key covers a crash after LINE accepts.
    const { rows: [job] } = await db.query(`
      WITH due AS (
        SELECT id FROM ${table}
        WHERE state = 'pending' AND next_attempt_at <= statement_timestamp()
        ORDER BY next_attempt_at, created_at, id
        LIMIT 1 FOR UPDATE SKIP LOCKED
      ), claimed AS (
        UPDATE ${table} AS job
        SET attempts = attempts + 1, next_attempt_at = statement_timestamp() + interval '2 minutes'
        FROM due WHERE job.id = due.id
        RETURNING job.*
      )
      SELECT claimed.*, claimed.created_at < statement_timestamp() - interval '12 hours' AS expired,
             ${rescheduled ? `'rescheduled' AS kind,
               to_char(claimed.previous_start, 'YYYY-MM-DD') AS previous_date,
               to_char(claimed.previous_start, 'HH24:MI') AS previous_time,
               to_char(claimed.previous_start + interval '30 minutes', 'HH24:MI') AS previous_end,
               (b.canceled_at IS NULL AND b.starts_at = claimed.new_start) AS current` : "true AS current"},
             claimed.recipient = l.user_id AS representative,
             to_char(b.starts_at, 'YYYY-MM-DD') AS date,
             to_char(b.starts_at, 'HH24:MI') AS start,
             to_char(b.starts_at + interval '30 minutes', 'HH24:MI') AS end,
             b.visitor_name AS name, b.company, b.purposes
      FROM claimed
      LEFT JOIN boss_appointments.line_bookings l ON l.booking_id = claimed.booking_id
      JOIN boss_appointments.bookings b ON b.id = claimed.booking_id
    `);
    return job;
  }

  async function workOnce() {
    let table = outbox;
    let job = await claim(table);
    if (!job) {
      table = rescheduleOutbox;
      job = await claim(table);
    }
    if (!job) return;
    let state = "failed";
    if (!job.expired && job.current) {
      try {
        const purpose = purposeText(job.purposes);
        const messages = [appointmentMessage(job.kind, job, purpose, !job.representative)];
        if (job.kind !== "canceled" && job.representative && config.adminIds.includes(job.recipient)) {
          messages.push(appointmentMessage(job.kind, job, purpose, true));
        }
        const response = await fetchImpl("https://api.line.me/v2/bot/message/push", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${config.accessToken}`,
            "Content-Type": "application/json",
            "X-Line-Retry-Key": job.id,
          },
          body: JSON.stringify({ to: job.recipient, messages }),
          signal: AbortSignal.timeout(8000),
          redirect: "error",
        });
        if (response.ok || (response.status === 409 && response.headers.has("x-line-accepted-request-id"))) {
          state = "accepted";
        } else if (response.status === 429 || response.status >= 500) {
          state = "pending";
        }
      } catch {
        state = "pending";
      }
    }
    const retryAfter = Math.min(3600, 15 * 2 ** Math.min(job.attempts - 1, 8));
    await db.query(`
      UPDATE ${table}
      SET state = $2, next_attempt_at = statement_timestamp() + $3 * interval '1 second'
      WHERE id = $1 AND attempts = $4 AND state = 'pending'
    `, [job.id, state, retryAfter, job.attempts]);
  }

  return {
    verifyIdToken,
    verifyAccessToken,
    enqueue,
    enqueueReschedule,
    workOnce,
    startWorker({ intervalMs = 5000 } = {}) {
      let stopped = false;
      let timer;
      let pending;
      function tick() {
        pending = workOnce().catch(() => console.error("[boss-appointments-line] worker unavailable"))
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

module.exports = { createBossAppointmentsLine, parseBossAppointmentsLineConfig };
