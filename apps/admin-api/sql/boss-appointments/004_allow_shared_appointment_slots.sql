BEGIN;
SET LOCAL lock_timeout = '2s';

DO $$
BEGIN
  IF current_database() <> 'boss_appointments' THEN
    RAISE EXCEPTION 'Boss appointments migration requires database boss_appointments';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_index
    WHERE indexrelid = to_regclass('boss_appointments.boss_active_booking_start')
      AND indisunique
  ) THEN
    DROP INDEX boss_appointments.boss_active_booking_start;
  END IF;
END
$$;

-- Keep the name so rerunning 001_init.sql leaves this index in place.
CREATE INDEX IF NOT EXISTS boss_active_booking_start
  ON boss_appointments.bookings (starts_at) WHERE canceled_at IS NULL;

COMMIT;
