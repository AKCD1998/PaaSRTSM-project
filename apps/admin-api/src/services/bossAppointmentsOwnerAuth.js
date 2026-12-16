"use strict";

const bcrypt = require("bcryptjs");
const { createHash, randomBytes } = require("node:crypto");
const { AppointmentError } = require("./bossAppointments");

const SESSION_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const SESSION_TOKEN = /^[A-Za-z0-9_-]{43}$/;
const USERNAME = /^[a-z0-9_.-]{3,40}$/;
const DUMMY_HASH = "$2a$12$v.oz0fn9IsyGo4CbrNqzIuUcv77HNxxBtqWV/8ucSC3QlM/NDN4/q";

function digest(token, scope = "") {
  return createHash("sha256").update(scope).update(token).digest();
}

function createBossAppointmentsOwnerAuth(db) {
  async function createSession(scope = "", ageMs = SESSION_AGE_MS) {
    const token = randomBytes(32).toString("base64url");
    await db.query(`
      WITH expired AS (
        SELECT token_hash FROM boss_appointments.owner_sessions
        WHERE expires_at <= statement_timestamp() ORDER BY expires_at LIMIT 50
      ), pruned AS (
        DELETE FROM boss_appointments.owner_sessions
        WHERE token_hash IN (SELECT token_hash FROM expired)
      )
      INSERT INTO boss_appointments.owner_sessions (token_hash, expires_at)
      VALUES ($1, statement_timestamp() + $2::bigint * interval '1 millisecond')
    `, [digest(token, scope), ageMs]);
    return token;
  }

  return {
    createSession,
    async hasOwner() {
      const { rows: [row] } = await db.query(`
        SELECT EXISTS (SELECT 1 FROM boss_appointments.owner_account WHERE singleton) AS configured
      `);
      return row.configured;
    },

    async createOwner(body) {
      const username = typeof body?.username === "string" ? body.username.trim().toLowerCase() : "";
      const password = body?.password;
      if (!USERNAME.test(username) || typeof password !== "string" ||
          [...password].length < 12 || Buffer.byteLength(password) > 72 || password.includes("\0")) {
        throw new AppointmentError(400, "ชื่อผู้ใช้ต้องมี 3–40 ตัว ใช้ a–z, 0–9, จุด, ขีดกลางหรือขีดล่าง และรหัสผ่านต้องมีอย่างน้อย 12 ตัวอักษร");
      }
      const result = await db.query(`
        INSERT INTO boss_appointments.owner_account (username, password_hash)
        VALUES ($1, $2) ON CONFLICT (singleton) DO NOTHING
      `, [username, await bcrypt.hash(password, 12)]);
      if (!result.rowCount) throw new AppointmentError(409, "ตั้งบัญชีหัวหน้าแล้ว");
    },

    async login(body) {
      const username = typeof body?.username === "string" ? body.username.trim().toLowerCase() : "";
      const password = body?.password;
      if (!USERNAME.test(username) || typeof password !== "string" ||
          !password || Buffer.byteLength(password) > 72 || password.includes("\0")) {
        return null;
      }
      const { rows: [row] } = await db.query(`
        SELECT password_hash FROM boss_appointments.owner_account WHERE singleton AND username = $1
      `, [username]);
      const matches = await bcrypt.compare(password, row?.password_hash || DUMMY_HASH);
      if (!row || !matches) return null;

      return createSession();
    },

    async hasSession(token, scope) {
      if (typeof token !== "string" || !SESSION_TOKEN.test(token)) return false;
      const result = await db.query(`
        SELECT 1 FROM boss_appointments.owner_sessions
        WHERE token_hash = $1 AND expires_at > statement_timestamp()
      `, [digest(token, scope)]);
      return result.rowCount > 0;
    },

    async logout(token, scope) {
      if (typeof token === "string" && SESSION_TOKEN.test(token)) {
        await db.query("DELETE FROM boss_appointments.owner_sessions WHERE token_hash = $1", [digest(token, scope)]);
      }
    },
  };
}

module.exports = { createBossAppointmentsOwnerAuth, SESSION_AGE_MS };
