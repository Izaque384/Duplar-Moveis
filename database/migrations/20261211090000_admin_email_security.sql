-- Email verification and password recovery. Apply before enabling the new application.
ALTER TABLE portal_sessions ADD COLUMN IF NOT EXISTS admin_mfa_verified_at timestamptz;
CREATE TABLE IF NOT EXISTS portal_admin_email_challenges (
 id text PRIMARY KEY CHECK (id ~ '^[0-9a-f]{64}$'),
 admin_id uuid NOT NULL REFERENCES portal_admin_users(id) ON DELETE CASCADE,
 purpose text NOT NULL CHECK (purpose IN ('login','reset')),
 code_hash text NOT NULL,
 attempts integer NOT NULL DEFAULT 0,
 password_changed_at timestamptz NOT NULL,
 expires_at timestamptz NOT NULL,
 used_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS portal_admin_email_challenge_admin_idx ON portal_admin_email_challenges(admin_id,purpose,created_at DESC);
CREATE TABLE IF NOT EXISTS portal_admin_email_requests (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 email_hash text NOT NULL,
 ip_hash text NOT NULL,
 purpose text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS portal_admin_email_requests_email_idx ON portal_admin_email_requests(email_hash,purpose,created_at DESC);
CREATE INDEX IF NOT EXISTS portal_admin_email_requests_ip_idx ON portal_admin_email_requests(ip_hash,created_at DESC);
