SET LOCAL search_path = mcq, public;

-- Identity stays immutable; only a still-live session may have its expiry extended.
-- The runtime role still has no direct UPDATE privilege on expires_at.
CREATE OR REPLACE FUNCTION guard_auth_session() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF (to_jsonb(NEW) - 'revoked_at' - 'expires_at') IS DISTINCT FROM
       (to_jsonb(OLD) - 'revoked_at' - 'expires_at')
       OR (OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at)
       OR (NEW.expires_at IS DISTINCT FROM OLD.expires_at AND
           (OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NOT NULL
            OR OLD.expires_at <= clock_timestamp() OR NEW.expires_at < OLD.expires_at)) THEN
        RAISE EXCEPTION 'Session identity and revocation are immutable' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END $$;

CREATE FUNCTION renew_auth_session(p_user uuid, p_session uuid, p_expires timestamptz)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, mcq AS $$
DECLARE changed integer;
BEGIN
    -- Use the same user -> session lock order as logout and password reset.
    PERFORM id FROM mcq.users WHERE id=p_user AND active FOR UPDATE;
    IF NOT FOUND OR p_expires IS NULL OR p_expires <= clock_timestamp()
       OR p_expires > clock_timestamp() + interval '30 minutes'
       OR NOT EXISTS (SELECT 1 FROM mcq.user_roles WHERE user_id=p_user) THEN
        RETURN false;
    END IF;
    UPDATE mcq.auth_sessions SET expires_at=greatest(expires_at,p_expires)
      WHERE id=p_session AND user_id=p_user AND revoked_at IS NULL
        AND expires_at>clock_timestamp();
    GET DIAGNOSTICS changed = ROW_COUNT;
    RETURN changed=1;
END $$;
REVOKE ALL ON FUNCTION renew_auth_session(uuid,uuid,timestamptz) FROM PUBLIC;
