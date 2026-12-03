BEGIN;

CREATE TABLE IF NOT EXISTS ingest.stock_count_jobs_005 (
  job_id uuid PRIMARY KEY,
  source_sha256 text UNIQUE NOT NULL CHECK (source_sha256 ~ '^[a-f0-9]{64}$'),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  phase text NOT NULL DEFAULT 'preview' CHECK (phase IN ('preview', 'apply')),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'leased', 'previewed', 'saved', 'blocked')),
  lease_id uuid,
  lease_until timestamptz,
  preview_receipt jsonb,
  save_receipt jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMIT;
