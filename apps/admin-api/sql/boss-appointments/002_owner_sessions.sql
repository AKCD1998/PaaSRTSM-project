BEGIN;

DO $$
BEGIN
  IF current_database() <> 'boss_appointments' THEN
    RAISE EXCEPTION 'Boss appointments migration requires database boss_appointments';
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS boss_appointments.owner_account (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  username text NOT NULL CHECK (username ~ '^[a-z0-9_.-]{3,40}$'),
  password_hash text NOT NULL
);

CREATE TABLE IF NOT EXISTS boss_appointments.owner_sessions (
  token_hash bytea PRIMARY KEY CHECK (octet_length(token_hash) = 32),
  expires_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS boss_owner_session_expiry
  ON boss_appointments.owner_sessions (expires_at);

GRANT SELECT, INSERT (username, password_hash)
  ON boss_appointments.owner_account TO boss_appointments_app;
GRANT SELECT, INSERT (token_hash, expires_at), DELETE
  ON boss_appointments.owner_sessions TO boss_appointments_app;

COMMIT;
