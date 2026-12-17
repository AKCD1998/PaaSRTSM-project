BEGIN;

CREATE TABLE IF NOT EXISTS ingest.stock_count_issued_workbooks (
  branch_code text NOT NULL,
  warehouse_code text NOT NULL,
  workbook_sha256 text NOT NULL CHECK (workbook_sha256 ~ '^[0-9a-f]{64}$'),
  sync_run_id bigint NOT NULL,
  category text NOT NULL CHECK (category IN ('common', 'normal', 'pharmacy')),
  edition text NOT NULL CHECK (edition IN ('full', 'catchup')),
  captured_at timestamptz NOT NULL,
  row_count integer NOT NULL CHECK (row_count BETWEEN 1 AND 3000),
  page_rows integer[] NOT NULL CHECK (cardinality(page_rows) BETWEEN 1 AND 150),
  workbook bytea NOT NULL CHECK (octet_length(workbook) BETWEEN 1 AND 4194304),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (branch_code, warehouse_code, workbook_sha256),
  FOREIGN KEY (sync_run_id, branch_code, warehouse_code)
    REFERENCES ingest.stock_count_snapshots (sync_run_id, branch_code, warehouse_code)
);

CREATE INDEX IF NOT EXISTS stock_count_issued_resolve_idx
  ON ingest.stock_count_issued_workbooks (branch_code, warehouse_code, category, edition, captured_at);

COMMIT;
