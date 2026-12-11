BEGIN;

DO $$
BEGIN
  IF current_database() <> 'boss_appointments' THEN
    RAISE EXCEPTION 'Boss appointments migration requires database boss_appointments';
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS boss_appointments.google_outbox (
  booking_id uuid PRIMARY KEY REFERENCES boss_appointments.bookings (id),
  calendar_id text NOT NULL CHECK (length(calendar_id) BETWEEN 1 AND 255),
  event_id text NOT NULL CHECK (length(event_id) BETWEEN 5 AND 1024 AND event_id ~ '^[0-9a-v]+$'),
  desired_present boolean NOT NULL DEFAULT true,
  revision integer NOT NULL DEFAULT 1,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'retrying', 'synced', 'blocked')),
  next_attempt_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  insert_started_at timestamptz,
  insert_confirmed boolean NOT NULL DEFAULT false,
  last_error text,
  UNIQUE (calendar_id, event_id)
);

CREATE INDEX IF NOT EXISTS boss_google_outbox_due
  ON boss_appointments.google_outbox (next_attempt_at)
  WHERE state IN ('pending', 'retrying');

GRANT SELECT, INSERT (booking_id, calendar_id, event_id),
  UPDATE (desired_present, revision, attempts, state, next_attempt_at, insert_started_at, insert_confirmed, last_error)
  ON boss_appointments.google_outbox TO boss_appointments_app;

COMMIT;
