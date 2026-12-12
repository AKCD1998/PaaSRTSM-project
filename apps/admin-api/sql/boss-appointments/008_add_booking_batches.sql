BEGIN;
SET LOCAL lock_timeout = '2s';

DO $$
BEGIN
  IF current_database() <> 'boss_appointments' THEN
    RAISE EXCEPTION 'Boss appointments migration requires database boss_appointments';
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS boss_appointments.booking_batches (
  id uuid PRIMARY KEY,
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$')
);

ALTER TABLE boss_appointments.bookings
  ADD COLUMN IF NOT EXISTS batch_id uuid REFERENCES boss_appointments.booking_batches (id);

CREATE INDEX IF NOT EXISTS boss_bookings_batch
  ON boss_appointments.bookings (batch_id) WHERE batch_id IS NOT NULL;

GRANT SELECT, INSERT ON boss_appointments.booking_batches TO boss_appointments_app;
GRANT INSERT (batch_id) ON boss_appointments.bookings TO boss_appointments_app;

COMMIT;
