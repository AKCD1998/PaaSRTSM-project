BEGIN;
SET LOCAL lock_timeout = '2s';

DO $$
BEGIN
  IF current_database() <> 'boss_appointments' THEN
    RAISE EXCEPTION 'Boss appointments migration requires database boss_appointments';
  END IF;
END
$$;

ALTER TABLE boss_appointments.bookings
  ADD COLUMN IF NOT EXISTS test_archived_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'boss_appointments.bookings'::regclass
      AND conname = 'boss_archived_test_booking_is_canceled'
  ) THEN
    ALTER TABLE boss_appointments.bookings
      ADD CONSTRAINT boss_archived_test_booking_is_canceled
      CHECK (test_archived_at IS NULL OR canceled_at IS NOT NULL);
  END IF;
END
$$;

COMMIT;
