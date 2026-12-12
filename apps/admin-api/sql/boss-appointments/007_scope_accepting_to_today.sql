BEGIN;
SET LOCAL lock_timeout = '2s';

DO $$
BEGIN
  IF current_database() <> 'boss_appointments' THEN
    RAISE EXCEPTION 'Boss appointments migration requires database boss_appointments';
  END IF;
END
$$;

ALTER TABLE boss_appointments.settings
  ADD COLUMN IF NOT EXISTS accepting_set_on date NOT NULL
  DEFAULT ((statement_timestamp() AT TIME ZONE 'Asia/Bangkok')::date);

GRANT UPDATE (accepting_set_on)
  ON boss_appointments.settings TO boss_appointments_app;

COMMIT;
