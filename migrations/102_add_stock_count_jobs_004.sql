BEGIN;

CREATE TABLE IF NOT EXISTS ingest.stock_count_jobs_004 (
  LIKE ingest.stock_count_jobs_005 INCLUDING ALL
);

COMMIT;
