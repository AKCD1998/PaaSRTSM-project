BEGIN;

CREATE TABLE IF NOT EXISTS public.admin_read_keys (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  digest char(64) NOT NULL UNIQUE,
  areas text[] NOT NULL CHECK (cardinality(areas) > 0),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  revoked_by text,
  last_used_at timestamptz,
  rate_minute timestamptz,
  rate_count integer NOT NULL DEFAULT 0
);

COMMIT;
