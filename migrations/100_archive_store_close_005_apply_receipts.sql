BEGIN;

ALTER TABLE ingest.store_close_jobs_005
  ADD COLUMN IF NOT EXISTS prior_apply_receipts jsonb NOT NULL DEFAULT '[]'::jsonb;

COMMIT;
