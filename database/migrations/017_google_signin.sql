-- Google identities are keyed by Google's stable subject, never by email alone.
CREATE TABLE mcq.google_identities (
 subject text PRIMARY KEY CHECK(length(subject) BETWEEN 1 AND 255),
 user_id uuid NOT NULL UNIQUE REFERENCES mcq.users(id),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE mcq.google_auth_challenges (
 id uuid PRIMARY KEY,
 nonce_hash text NOT NULL,
 browser_hash text NOT NULL,
 role text NOT NULL CHECK(role IN ('student','teacher')),
 expires_at timestamptz NOT NULL
);
REVOKE ALL ON mcq.google_identities,mcq.google_auth_challenges FROM PUBLIC;
