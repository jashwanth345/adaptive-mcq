ALTER TABLE mcq.documents DROP CONSTRAINT documents_storage_key_check;
ALTER TABLE mcq.documents ADD CONSTRAINT documents_storage_key_check
    CHECK(storage_key ~ '^[a-zA-Z0-9_-]+[.](pdf|docx|pptx|odt|txt|md)$');
ALTER TABLE mcq.documents ADD COLUMN source_format text NOT NULL DEFAULT 'pdf'
    CHECK(source_format IN ('pdf','docx','pptx','odt','txt','md'));
ALTER TABLE mcq.users ADD COLUMN teacher_profile_required boolean NOT NULL DEFAULT false;
UPDATE mcq.users u SET teacher_profile_required=true
WHERE EXISTS(SELECT 1 FROM mcq.user_roles r WHERE r.user_id=u.id AND r.role='teacher')
AND NOT EXISTS(SELECT 1 FROM mcq.teacher_identity_photos p WHERE p.user_id=u.id);

CREATE FUNCTION mcq.register_pending_teacher(p_email text,p_name text,p_hash text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,mcq,pg_temp AS $$
DECLARE uid uuid;
BEGIN
    IF p_hash IS NULL OR p_hash NOT LIKE '$argon2id$%' THEN
        RETURN jsonb_build_object('error','ACCOUNT_UNAVAILABLE');
    END IF;
    INSERT INTO mcq.users(email,display_name,password_hash,teacher_profile_required)
        VALUES(p_email,p_name,p_hash,true) ON CONFLICT(email) DO NOTHING RETURNING id INTO uid;
    IF uid IS NULL THEN RETURN jsonb_build_object('error','ACCOUNT_UNAVAILABLE'); END IF;
    INSERT INTO mcq.user_roles(user_id,role) VALUES(uid,'teacher');
    INSERT INTO mcq.audit_events(actor_id,event_type,entity_type,entity_id)
        VALUES(uid,'auth.register_pending_teacher','user',uid);
    RETURN jsonb_build_object('user_id',uid);
END $$;
REVOKE ALL ON FUNCTION mcq.register_pending_teacher(text,text,text) FROM PUBLIC;

CREATE FUNCTION mcq.complete_teacher_profile(p_user uuid,p_photo bytea)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,mcq,pg_temp AS $$
DECLARE pending boolean;
BEGIN
    SELECT teacher_profile_required INTO pending FROM mcq.users WHERE id=p_user AND active FOR UPDATE;
    IF pending IS NULL OR NOT EXISTS(SELECT 1 FROM mcq.user_roles WHERE user_id=p_user AND role='teacher') THEN RETURN false; END IF;
    IF NOT pending THEN RETURN true; END IF;
    IF p_photo IS NULL OR octet_length(p_photo) NOT BETWEEN 4 AND 2097152
       OR substring(p_photo from 1 for 3)<>decode('ffd8ff','hex') THEN RETURN false; END IF;
    INSERT INTO mcq.teacher_identity_photos(user_id,photo) VALUES(p_user,p_photo);
    UPDATE mcq.users SET teacher_profile_required=false WHERE id=p_user;
    INSERT INTO mcq.audit_events(actor_id,event_type,entity_type,entity_id)
        VALUES(p_user,'auth.teacher_profile_completed','user',p_user);
    RETURN true;
END $$;
REVOKE ALL ON FUNCTION mcq.complete_teacher_profile(uuid,bytea) FROM PUBLIC;
