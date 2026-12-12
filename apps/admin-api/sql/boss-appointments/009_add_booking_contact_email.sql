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
  ADD COLUMN IF NOT EXISTS contact_email text CHECK (length(contact_email) BETWEEN 5 AND 254);

GRANT UPDATE (contact_email) ON boss_appointments.bookings TO boss_appointments_app;

COMMIT;
