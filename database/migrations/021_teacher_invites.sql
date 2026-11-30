-- Teacher signup requires a locally issued single-use invite and private photo.
CREATE TABLE mcq.teacher_signup_invites (
    token_hash text PRIMARY KEY CHECK(token_hash ~ '^[0-9a-f]{64}$'),
    email text,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    expires_at timestamptz NOT NULL,
    revoked_at timestamptz,
    used_by uuid UNIQUE REFERENCES mcq.users(id),
    CHECK(expires_at > created_at)
);
CREATE TABLE mcq.teacher_identity_photos (
    user_id uuid PRIMARY KEY REFERENCES mcq.users(id),
    invite_hash text NOT NULL UNIQUE REFERENCES mcq.teacher_signup_invites(token_hash),
    photo bytea NOT NULL CHECK(octet_length(photo) BETWEEN 4 AND 2097152),
    media_type text NOT NULL DEFAULT 'image/jpeg' CHECK(media_type='image/jpeg'),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
REVOKE ALL ON mcq.teacher_signup_invites,mcq.teacher_identity_photos FROM PUBLIC;

CREATE FUNCTION mcq.register_invited_teacher(p_email text,p_name text,p_hash text,p_invite text,p_photo bytea)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,mcq,pg_temp AS $$
DECLARE invitation mcq.teacher_signup_invites; uid uuid;
BEGIN
    SELECT * INTO invitation FROM mcq.teacher_signup_invites WHERE token_hash=p_invite FOR UPDATE;
    IF invitation.token_hash IS NULL OR invitation.revoked_at IS NOT NULL OR invitation.used_by IS NOT NULL
       OR invitation.expires_at<=clock_timestamp()
       OR (invitation.email IS NOT NULL AND invitation.email<>p_email) THEN
        RETURN jsonb_build_object('error','TEACHER_INVITE_INVALID');
    END IF;
    IF p_hash NOT LIKE '$argon2id$%' OR p_photo IS NULL OR octet_length(p_photo) NOT BETWEEN 4 AND 2097152
       OR substring(p_photo from 1 for 3)<>decode('ffd8ff','hex') THEN
        RETURN jsonb_build_object('error','TEACHER_ID_REQUIRED');
    END IF;
    INSERT INTO mcq.users(email,display_name,password_hash) VALUES(p_email,p_name,p_hash)
        ON CONFLICT(email) DO NOTHING RETURNING id INTO uid;
    IF uid IS NULL THEN RETURN jsonb_build_object('error','ACCOUNT_UNAVAILABLE'); END IF;
    INSERT INTO mcq.user_roles(user_id,role) VALUES(uid,'teacher');
    INSERT INTO mcq.teacher_identity_photos(user_id,invite_hash,photo) VALUES(uid,p_invite,p_photo);
    UPDATE mcq.teacher_signup_invites SET used_by=uid WHERE token_hash=p_invite;
    INSERT INTO mcq.audit_events(actor_id,event_type,entity_type,entity_id)
        VALUES(uid,'auth.register_invited_teacher','user',uid);
    RETURN jsonb_build_object('user_id',uid);
END $$;
REVOKE ALL ON FUNCTION mcq.register_invited_teacher(text,text,text,text,bytea) FROM PUBLIC;
