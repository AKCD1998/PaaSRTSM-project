"use strict";

const { Pool } = require("pg");

function createBossAppointmentsDbPool(connectionUrl) {
  if (!connectionUrl) return null;

  let address;
  let password;
  try {
    address = new URL(connectionUrl);
    password = decodeURIComponent(address.password);
  } catch {
    return null;
  }

  const sslMode = address.searchParams.get("sslmode") || "require";
  if (!["postgres:", "postgresql:"].includes(address.protocol) || !address.hostname ||
      address.username !== "boss_appointments_app" || !password ||
      address.pathname !== "/boss_appointments" || address.hash ||
      [...address.searchParams].some(([key]) => key !== "sslmode") ||
      address.searchParams.getAll("sslmode").length > 1 ||
      !["require", "verify-full", "disable"].includes(sslMode) ||
      (sslMode === "disable" && address.hostname !== "127.0.0.1")) {
    return null;
  }

  const pool = new Pool({
    host: address.hostname,
    port: Number(address.port || 5432),
    user: address.username,
    password,
    database: "boss_appointments",
    // Render's private Postgres endpoint uses a self-signed certificate.
    ssl: sslMode === "require" ? { rejectUnauthorized: false } : sslMode === "verify-full",
    application_name: "boss-appointments",
    max: 3,
    connectionTimeoutMillis: 3000,
    statement_timeout: 5000,
    idle_in_transaction_session_timeout: 10000,
  });
  pool.on("error", () => console.error("[boss-appointments] Idle database connection failed"));
  return pool;
}

module.exports = { createBossAppointmentsDbPool };
