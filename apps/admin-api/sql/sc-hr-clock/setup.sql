-- Apply manually only to an empty, dedicated sc_hr_clock database.
-- Never put this file in the inventory migration runner.
BEGIN;
DO $guard$
BEGIN
  IF current_database() <> 'sc_hr_clock' OR current_user = 'sc_hr_clock_app' THEN
    RAISE EXCEPTION 'Wrong database or role for HR setup';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname='sc_hr_clock_app' AND rolcanlogin AND NOT rolsuper
      AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolbypassrls
      AND NOT rolreplication AND NOT rolinherit
  ) THEN
    RAISE EXCEPTION 'Dedicated limited login required';
  END IF;
END
$guard$;

REVOKE ALL PRIVILEGES ON DATABASE sc_hr_clock FROM PUBLIC;
GRANT CONNECT ON DATABASE sc_hr_clock TO sc_hr_clock_app;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
CREATE SCHEMA IF NOT EXISTS sc_hr;
REVOKE ALL ON SCHEMA sc_hr FROM PUBLIC;
GRANT USAGE ON SCHEMA sc_hr TO sc_hr_clock_app;

-- Only the provisioning owner can issue or revoke a grant. Each opaque
-- subject is associated with one source and one allowed time window.
CREATE TABLE IF NOT EXISTS sc_hr.grants (
  digest text PRIMARY KEY CHECK (digest ~ '^[a-f0-9]{64}$'),
  action text NOT NULL CHECK (action IN ('view','ingest')),
  source_key text NOT NULL CHECK (source_key ~ '^[a-zA-Z0-9_-]{3,80}$'),
  subject_key text NOT NULL CHECK (subject_key ~ '^[a-zA-Z0-9_-]{3,80}$'),
  date_from date NOT NULL,
  date_to date NOT NULL CHECK (date_to >= date_from),
  expires_at timestamptz NOT NULL,
  enabled boolean NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS sc_hr.punches (
  source_key text NOT NULL,
  subject_key text NOT NULL,
  punch_at timestamp(0) without time zone NOT NULL,
  punch_state text NOT NULL CHECK (punch_state ~ '^[A-Za-z][A-Za-z0-9 ._-]{0,47}$'),
  uploaded_at timestamp(0) without time zone,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source_key,subject_key,punch_at)
);
-- At most one CSV label and one real transaction ID per second. Replays
-- through both transports converge. Conflicting evidence aborts the batch.
CREATE TABLE IF NOT EXISTS sc_hr.receipts (
  source_key text NOT NULL,
  subject_key text NOT NULL,
  event_id text NOT NULL CHECK (event_id ~ '^([1-9][0-9]{0,18}|csv\.[0-9]{14})$'),
  punch_at timestamp(0) without time zone NOT NULL,
  imported boolean NOT NULL CHECK (imported = (left(event_id,4) = 'csv.')),
  PRIMARY KEY (source_key,subject_key,event_id),
  UNIQUE (source_key,subject_key,punch_at,imported),
  FOREIGN KEY (source_key,subject_key,punch_at) REFERENCES sc_hr.punches
);
GRANT SELECT ON sc_hr.grants TO sc_hr_clock_app;
GRANT SELECT, INSERT ON sc_hr.punches, sc_hr.receipts TO sc_hr_clock_app;
COMMIT;
