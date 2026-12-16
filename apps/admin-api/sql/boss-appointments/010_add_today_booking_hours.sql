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
  ADD COLUMN IF NOT EXISTS today_override_on date,
  ADD COLUMN IF NOT EXISTS today_override_start time,
  ADD COLUMN IF NOT EXISTS today_override_end time;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'boss_appointments.settings'::regclass
      AND conname = 'boss_today_override_has_complete_hours'
  ) THEN
    ALTER TABLE boss_appointments.settings
      ADD CONSTRAINT boss_today_override_has_complete_hours CHECK (
        (today_override_on IS NULL AND today_override_start IS NULL AND today_override_end IS NULL)
        OR (
          today_override_on IS NOT NULL AND today_override_start IS NOT NULL AND today_override_end IS NOT NULL
          AND today_override_end - today_override_start >= interval '30 minutes'
        )
      );
  END IF;
END
$$;

GRANT UPDATE (today_override_on, today_override_start, today_override_end)
  ON boss_appointments.settings TO boss_appointments_app;

COMMIT;
