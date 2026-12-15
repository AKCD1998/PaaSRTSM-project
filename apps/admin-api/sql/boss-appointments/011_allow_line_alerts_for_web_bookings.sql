BEGIN;
SET LOCAL lock_timeout = '2s';

DO $$
BEGIN
  IF current_database() <> 'boss_appointments' THEN
    RAISE EXCEPTION 'Boss appointments migration requires database boss_appointments';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'boss_appointments.line_outbox'::regclass
      AND conname = 'boss_line_outbox_booking_fkey'
  ) THEN
    ALTER TABLE boss_appointments.line_outbox
      ADD CONSTRAINT boss_line_outbox_booking_fkey
      FOREIGN KEY (booking_id) REFERENCES boss_appointments.bookings (id);
  END IF;
END
$$;

ALTER TABLE boss_appointments.line_outbox DROP CONSTRAINT IF EXISTS line_outbox_booking_id_fkey;

COMMIT;
