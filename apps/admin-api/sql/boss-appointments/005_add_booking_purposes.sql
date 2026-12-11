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
  ADD COLUMN IF NOT EXISTS purposes text[] NOT NULL DEFAULT '{}'
  CHECK (
    purposes <@ ARRAY['invoice_submission', 'product_presentation']::text[]
    AND cardinality(purposes) <= 2
    AND (cardinality(purposes) < 2 OR purposes @> ARRAY['invoice_submission', 'product_presentation']::text[])
  );

GRANT INSERT (purposes) ON boss_appointments.bookings TO boss_appointments_app;

COMMIT;
