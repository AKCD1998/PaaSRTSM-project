BEGIN;

CREATE TABLE IF NOT EXISTS ingest.stock_count_snapshots (
  sync_run_id bigint NOT NULL REFERENCES ingest.sync_runs(sync_run_id),
  branch_code text NOT NULL CHECK (branch_code ~ '^[0-9]{3}$'),
  warehouse_code text NOT NULL CHECK (warehouse_code ~ '^[0-9]{3}$'),
  count_month text NOT NULL CHECK (count_month ~ '^20[0-9]{2}-(0[1-9]|1[0-2])$'),
  captured_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  payload_sha256 text NOT NULL CHECK (payload_sha256 ~ '^[a-f0-9]{64}$'),
  summary jsonb NOT NULL CHECK (jsonb_typeof(summary) = 'object'),
  rows jsonb NOT NULL CHECK (jsonb_typeof(rows) = 'array'),
  PRIMARY KEY (sync_run_id, branch_code, warehouse_code)
);

CREATE INDEX IF NOT EXISTS stock_count_snapshots_received_at ON ingest.stock_count_snapshots (received_at DESC, sync_run_id DESC);

COMMIT;
