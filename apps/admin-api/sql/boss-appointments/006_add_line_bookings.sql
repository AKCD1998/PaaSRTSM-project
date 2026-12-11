BEGIN;
SET LOCAL lock_timeout = '2s';

DO $$
BEGIN
  IF current_database() <> 'boss_appointments' THEN
    RAISE EXCEPTION 'Boss appointments migration requires database boss_appointments';
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS boss_appointments.line_bookings (
  booking_id uuid PRIMARY KEY REFERENCES boss_appointments.bookings (id),
  user_id text NOT NULL CHECK (user_id ~ '^U[0-9a-f]{32}$'),
  request_id uuid NOT NULL,
  UNIQUE (user_id, request_id)
);

CREATE TABLE IF NOT EXISTS boss_appointments.line_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id uuid NOT NULL REFERENCES boss_appointments.line_bookings (booking_id),
  kind text NOT NULL CHECK (kind IN ('confirmed', 'canceled')),
  recipient text NOT NULL CHECK (recipient ~ '^U[0-9a-f]{32}$'),
  message text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  next_attempt_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  attempts integer NOT NULL DEFAULT 0,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'accepted', 'failed')),
  UNIQUE (booking_id, kind, recipient)
);

CREATE INDEX IF NOT EXISTS boss_line_outbox_due
  ON boss_appointments.line_outbox (next_attempt_at) WHERE state = 'pending';

GRANT SELECT, INSERT ON boss_appointments.line_bookings TO boss_appointments_app;
GRANT SELECT, INSERT, UPDATE (next_attempt_at, attempts, state)
  ON boss_appointments.line_outbox TO boss_appointments_app;

COMMIT;
