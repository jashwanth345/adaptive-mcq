-- Owner invitations are no longer required. Preserve existing photo/invite records.
ALTER TABLE mcq.teacher_identity_photos ALTER COLUMN invite_hash DROP NOT NULL;

CREATE FUNCTION mcq.register_teacher_with_photo(p_email text,p_name text,p_hash text,p_photo bytea)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,mcq,pg_temp AS $$
DECLARE uid uuid;
BEGIN
    IF p_hash IS NULL OR p_hash NOT LIKE '$argon2id$%' OR p_photo IS NULL
       OR octet_length(p_photo) NOT BETWEEN 4 AND 2097152
       OR substring(p_photo from 1 for 3)<>decode('ffd8ff','hex') THEN
        RETURN jsonb_build_object('error','TEACHER_ID_REQUIRED');
    END IF;
    INSERT INTO mcq.users(email,display_name,password_hash) VALUES(p_email,p_name,p_hash)
        ON CONFLICT(email) DO NOTHING RETURNING id INTO uid;
    IF uid IS NULL THEN RETURN jsonb_build_object('error','ACCOUNT_UNAVAILABLE'); END IF;
    INSERT INTO mcq.user_roles(user_id,role) VALUES(uid,'teacher');
    INSERT INTO mcq.teacher_identity_photos(user_id,photo) VALUES(uid,p_photo);
    INSERT INTO mcq.audit_events(actor_id,event_type,entity_type,entity_id)
        VALUES(uid,'auth.register_teacher_with_photo','user',uid);
    RETURN jsonb_build_object('user_id',uid);
END $$;
REVOKE ALL ON FUNCTION mcq.register_teacher_with_photo(text,text,text,bytea) FROM PUBLIC;
