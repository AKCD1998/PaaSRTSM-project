BEGIN;

-- Historical staff-approved classifications imported from issued sheets predating the archive.
CREATE TABLE IF NOT EXISTS ingest.stock_count_subtype_reference (
  branch_code text NOT NULL CHECK (branch_code IN ('001','003','004','005')),
  source_sha256 text NOT NULL CHECK (source_sha256 ~ '^[0-9a-f]{64}$'),
  source_label text NOT NULL,
  product_code text NOT NULL,
  barcode text NOT NULL,
  unit text NOT NULL,
  category text NOT NULL CHECK (category IN ('สามัญ','ปกติ','เภสัช')),
  subtype text NOT NULL CHECK (length(btrim(subtype)) BETWEEN 1 AND 160),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (branch_code, source_sha256, product_code, barcode, unit, category)
);
CREATE INDEX IF NOT EXISTS stock_count_subtype_reference_identity_idx
  ON ingest.stock_count_subtype_reference (product_code, barcode, unit, category);

-- Preserve the existing 003 catalogue and its frozen historical runs.
ALTER TABLE ingest.stock_count_catalog_003
  ADD COLUMN IF NOT EXISTS preflight_job_id uuid;

CREATE TABLE IF NOT EXISTS ingest.stock_count_catalog_confirmed (
  sync_run_id bigint PRIMARY KEY,
  corrections jsonb NOT NULL CHECK (jsonb_typeof(corrections) = 'object'),
  preflight_job_id uuid,
  confirmed_at timestamptz NOT NULL DEFAULT now()
);

COMMIT;
