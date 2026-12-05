BEGIN;

CREATE TABLE IF NOT EXISTS ingest.stock_count_jobs_001 (
  LIKE ingest.stock_count_jobs_005 INCLUDING ALL
);

COMMIT;
