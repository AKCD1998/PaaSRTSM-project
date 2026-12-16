BEGIN;
SET LOCAL lock_timeout = '2s';

DO $$
BEGIN
  IF current_database() <> 'boss_appointments' THEN
    RAISE EXCEPTION 'Boss appointments migration requires database boss_appointments';
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS boss_appointments.line_reschedule_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id uuid NOT NULL REFERENCES boss_appointments.bookings(id),
  recipient text NOT NULL CHECK (recipient ~ '^U[0-9a-f]{32}$'),
  previous_start timestamp NOT NULL,
  new_start timestamp NOT NULL,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  next_attempt_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  attempts integer NOT NULL DEFAULT 0,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'accepted', 'failed'))
);

CREATE INDEX IF NOT EXISTS boss_line_reschedule_due
  ON boss_appointments.line_reschedule_outbox (next_attempt_at) WHERE state = 'pending';
CREATE INDEX IF NOT EXISTS boss_line_reschedule_pending_booking
  ON boss_appointments.line_reschedule_outbox (booking_id) WHERE state = 'pending';

GRANT UPDATE (starts_at) ON boss_appointments.bookings TO boss_appointments_app;
GRANT SELECT, INSERT, UPDATE (next_attempt_at, attempts, state)
  ON boss_appointments.line_reschedule_outbox TO boss_appointments_app;

COMMIT;
