CREATE TABLE mcq.password_reset_tokens (
    token_hash text PRIMARY KEY CHECK (length(token_hash)=64),
    user_id uuid NOT NULL REFERENCES mcq.users(id) ON DELETE CASCADE,
    password_stamp text NOT NULL CHECK (length(password_stamp)=64),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    expires_at timestamptz NOT NULL
);
CREATE INDEX password_reset_user_idx ON mcq.password_reset_tokens(user_id);
CREATE INDEX password_reset_expiry_idx ON mcq.password_reset_tokens(expires_at);
REVOKE ALL ON mcq.password_reset_tokens FROM PUBLIC;
