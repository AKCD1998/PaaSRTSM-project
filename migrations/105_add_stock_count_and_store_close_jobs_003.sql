BEGIN;

CREATE TABLE IF NOT EXISTS ingest.store_close_jobs_003 (
  LIKE ingest.store_close_jobs_005 INCLUDING ALL
);

CREATE TABLE IF NOT EXISTS ingest.stock_count_jobs_003 (
  LIKE ingest.stock_count_jobs_005 INCLUDING ALL
);

CREATE TABLE IF NOT EXISTS ingest.stock_count_catalog_003 (
  sync_run_id bigint PRIMARY KEY,
  corrections jsonb NOT NULL CHECK (jsonb_typeof(corrections) = 'object'),
  confirmed_at timestamptz NOT NULL DEFAULT now()
);

COMMIT;
