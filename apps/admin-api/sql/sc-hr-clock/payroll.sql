-- Operator-managed, additive setup for the single-profile extension only.
-- Run inside a transaction in sc_hr_clock. Never add to inventory migrations.
DO $guard$
BEGIN
  IF current_database() <> 'sc_hr_clock' OR current_user = 'sc_hr_clock_app'
     OR to_regclass('sc_hr.grants') IS NULL OR to_regclass('sc_hr.punches') IS NULL THEN
    RAISE EXCEPTION 'Wrong database or role for HR extension';
  END IF;
  IF (SELECT count(*) FROM sc_hr.grants WHERE enabled AND action='view' AND expires_at>now()) <> 1
     OR EXISTS (SELECT FROM sc_hr.grants WHERE enabled AND action='ingest' AND expires_at>now()) THEN
    RAISE EXCEPTION 'Require one existing reader and a sealed snapshot';
  END IF;
END
$guard$;

-- The owner binds the uploader to exactly one existing reader. The web role
-- cannot insert grants, change their scope, delete time events or update rows.
CREATE TABLE IF NOT EXISTS sc_hr.sync_links (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  view_digest text UNIQUE NOT NULL REFERENCES sc_hr.grants(digest),
  sync_digest text UNIQUE NOT NULL CHECK (sync_digest ~ '^[a-f0-9]{64}$' AND sync_digest <> view_digest),
  source_key text NOT NULL, subject_key text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  UNIQUE(source_key,subject_key)
);
CREATE TABLE IF NOT EXISTS sc_hr.additional_punches (
  source_key text NOT NULL, subject_key text NOT NULL,
  event_ref text NOT NULL CHECK (event_ref ~ '^[a-f0-9]{64}$'),
  punch_at timestamp(0) NOT NULL, uploaded_at timestamp(0),
  punch_state text NOT NULL CHECK (punch_state ~ '^[A-Za-z][A-Za-z0-9 ._-]{0,47}$'),
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source_key,subject_key,punch_at),
  UNIQUE(source_key,subject_key,event_ref),
  FOREIGN KEY(source_key,subject_key) REFERENCES sc_hr.sync_links(source_key,subject_key)
);
CREATE TABLE IF NOT EXISTS sc_hr.roster_revisions (
  source_key text NOT NULL, subject_key text NOT NULL,
  month_start date NOT NULL CHECK (extract(day FROM month_start)=1),
  revised boolean NOT NULL, off_days smallint[] NOT NULL, blank_days smallint[] NOT NULL,
  checked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (cardinality(off_days)<=31 AND cardinality(blank_days)<=31 AND NOT (off_days && blank_days)),
  PRIMARY KEY(source_key,subject_key,month_start,checked_at),
  FOREIGN KEY(source_key,subject_key) REFERENCES sc_hr.sync_links(source_key,subject_key)
);
CREATE TABLE IF NOT EXISTS sc_hr.clock_checks (
  source_key text NOT NULL, subject_key text NOT NULL,
  checked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  through_day date NOT NULL,
  PRIMARY KEY(source_key,subject_key,checked_at),
  FOREIGN KEY(source_key,subject_key) REFERENCES sc_hr.sync_links(source_key,subject_key)
);
REVOKE ALL ON sc_hr.sync_links,sc_hr.additional_punches,sc_hr.roster_revisions,sc_hr.clock_checks FROM PUBLIC;
GRANT SELECT ON sc_hr.sync_links TO sc_hr_clock_app;
GRANT SELECT,INSERT ON sc_hr.additional_punches,sc_hr.roster_revisions,sc_hr.clock_checks TO sc_hr_clock_app;
