BEGIN;

CREATE TABLE IF NOT EXISTS ingest.store_close_jobs_001 (
  LIKE ingest.store_close_jobs_005 INCLUDING ALL
);

COMMIT;
