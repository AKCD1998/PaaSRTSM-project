BEGIN;

DO $$
BEGIN
  IF current_database() <> 'boss_appointments' THEN
    RAISE EXCEPTION 'Boss appointments migration requires database boss_appointments';
  END IF;
END
$$;

CREATE SCHEMA IF NOT EXISTS boss_appointments;

CREATE TABLE IF NOT EXISTS boss_appointments.settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  accepting boolean NOT NULL DEFAULT false,
  weekly_hours jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(weekly_hours) = 'array')
);

INSERT INTO boss_appointments.settings (singleton) VALUES (true)
ON CONFLICT (singleton) DO NOTHING;

-- The calendar is exclusively in Bangkok local time. Audit timestamps use UTC instants.
CREATE TABLE IF NOT EXISTS boss_appointments.bookings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  starts_at timestamp NOT NULL,
  visitor_name text NOT NULL CHECK (char_length(visitor_name) BETWEEN 1 AND 100),
  company text NOT NULL CHECK (char_length(company) BETWEEN 1 AND 100),
  phone text NOT NULL CHECK (phone ~ '^[+]?[0-9]{8,15}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  canceled_at timestamptz
);

CREATE UNIQUE INDEX IF NOT EXISTS boss_active_booking_start
  ON boss_appointments.bookings (starts_at) WHERE canceled_at IS NULL;

CREATE TABLE IF NOT EXISTS boss_appointments.blocks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  starts_at timestamp NOT NULL,
  ends_at timestamp NOT NULL CHECK (ends_at > starts_at),
  removed_at timestamptz
);

CREATE INDEX IF NOT EXISTS boss_active_block_range
  ON boss_appointments.blocks USING gist (tsrange(starts_at, ends_at))
  WHERE removed_at IS NULL;

CREATE TABLE IF NOT EXISTS boss_appointments.booking_attempts (
  window_start timestamptz NOT NULL,
  client_hash text NOT NULL,
  attempts integer NOT NULL CHECK (attempts BETWEEN 1 AND 12),
  PRIMARY KEY (window_start, client_hash)
);

REVOKE CONNECT, TEMPORARY ON DATABASE boss_appointments FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON SCHEMA boss_appointments FROM PUBLIC;
GRANT CONNECT ON DATABASE boss_appointments TO boss_appointments_app;
GRANT USAGE ON SCHEMA boss_appointments TO boss_appointments_app;

GRANT SELECT ON boss_appointments.settings, boss_appointments.bookings,
  boss_appointments.blocks, boss_appointments.booking_attempts TO boss_appointments_app;
GRANT UPDATE (accepting, weekly_hours)
  ON boss_appointments.settings TO boss_appointments_app;
GRANT INSERT (starts_at, visitor_name, company, phone), UPDATE (canceled_at)
  ON boss_appointments.bookings TO boss_appointments_app;
GRANT INSERT (starts_at, ends_at), UPDATE (starts_at, ends_at, removed_at)
  ON boss_appointments.blocks TO boss_appointments_app;
GRANT INSERT, UPDATE (attempts), DELETE
  ON boss_appointments.booking_attempts TO boss_appointments_app;

COMMIT;
