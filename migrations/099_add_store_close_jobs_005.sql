BEGIN;

CREATE TABLE IF NOT EXISTS ingest.store_close_jobs_005 (
  job_id uuid PRIMARY KEY,
  business_date date UNIQUE NOT NULL,
  phase text NOT NULL DEFAULT 'preview' CHECK (phase IN ('preview', 'apply')),
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'leased', 'previewed', 'blocked', 'completed', 'needs_review')),
  lease_id uuid,
  lease_until timestamptz,
  preview_receipt jsonb,
  apply_receipt jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMIT;
