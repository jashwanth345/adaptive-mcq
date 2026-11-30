-- Explicit opt-in per issued code. Existing assessments remain allowlist-only.
CREATE TABLE mcq.assessment_invite_codes (
    code_id uuid PRIMARY KEY REFERENCES mcq.reference_codes(id)
);
CREATE TRIGGER immutable_assessment_invite BEFORE UPDATE OR DELETE ON mcq.assessment_invite_codes
    FOR EACH ROW EXECUTE FUNCTION mcq.deny_mutation();
REVOKE ALL ON mcq.assessment_invite_codes FROM PUBLIC;

CREATE FUNCTION mcq.assessment_share_action(account uuid,target uuid,retry_key uuid,op text,body jsonb,code_hash text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,mcq,pg_temp AS $$
DECLARE result jsonb;
BEGIN
    IF op NOT IN ('publish','rotate') OR
       (body ? 'self_enroll' AND jsonb_typeof(body->'self_enroll') IS DISTINCT FROM 'boolean') THEN
        RETURN jsonb_build_object('error','ASSESSMENT_INVALID');
    END IF;
    -- Existing action checks ownership, approval, revision and idempotency,
    -- and holds the owner lock for issuance and enrollment mode together.
    result := mcq.assessment_action(account,target,retry_key,op,body,code_hash);
    IF result ? 'error' THEN RETURN result; END IF;
    IF COALESCE((body->>'self_enroll')::boolean,false) THEN
        INSERT INTO mcq.assessment_invite_codes(code_id) VALUES((result->>'code_id')::uuid)
            ON CONFLICT(code_id) DO NOTHING;
    END IF;
    RETURN result;
END $$;
REVOKE ALL ON FUNCTION mcq.assessment_share_action(uuid,uuid,uuid,text,jsonb,text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION mcq.join_assessment(account uuid,code_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,mcq,pg_temp AS $$
DECLARE c mcq.reference_codes; a mcq.assessments; n integer; existing boolean;
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended(account::text,14));
    INSERT INTO mcq.code_join_limits(student_id,window_started,requests) VALUES(account,clock_timestamp(),1)
    ON CONFLICT(student_id) DO UPDATE SET
        requests=CASE WHEN mcq.code_join_limits.window_started<clock_timestamp()-interval '60 seconds' THEN 1 ELSE mcq.code_join_limits.requests+1 END,
        window_started=CASE WHEN mcq.code_join_limits.window_started<clock_timestamp()-interval '60 seconds' THEN clock_timestamp() ELSE mcq.code_join_limits.window_started END
        RETURNING requests INTO n;
    IF n>10 THEN RETURN jsonb_build_object('error','CODE_RATE_LIMIT'); END IF;
    SELECT * INTO c FROM mcq.reference_codes WHERE code_digest=code_hash;
    IF c.id IS NULL THEN RETURN jsonb_build_object('error','ASSESSMENT_UNAVAILABLE'); END IF;
    SELECT * INTO a FROM mcq.assessments WHERE id=c.assessment_id;
    PERFORM pg_advisory_xact_lock(hashtextextended(a.owner_id::text,10));
    PERFORM 1 FROM mcq.assessments WHERE id=a.id FOR SHARE;
    -- Enrollment and admission are atomic. A failed access check must not leave
    -- a participant behind. The rate-limit increment stays outside this block.
    BEGIN
        IF EXISTS(SELECT 1 FROM mcq.assessment_invite_codes WHERE code_id=c.id) THEN
            -- A removed participant stays removed even with a fresh invite.
            IF EXISTS(SELECT 1 FROM mcq.assessment_participants
                WHERE assessment_id=a.id AND student_id=account AND NOT active) THEN
                RAISE EXCEPTION 'ASSESSMENT_UNAVAILABLE';
            END IF;
            IF NOT EXISTS(SELECT 1 FROM mcq.assessment_participants
                WHERE assessment_id=a.id AND student_id=account) THEN
                IF (SELECT count(*) FROM mcq.assessment_participants WHERE assessment_id=a.id)>=200 THEN
                    RAISE EXCEPTION 'ASSESSMENT_UNAVAILABLE';
                END IF;
                INSERT INTO mcq.assessment_participants(assessment_id,owner_id,student_id)
                    VALUES(a.id,a.owner_id,account);
            END IF;
        END IF;
        IF NOT mcq.assessment_access(account,a.id,c.id) THEN
            RAISE EXCEPTION 'ASSESSMENT_UNAVAILABLE';
        END IF;
    SELECT EXISTS(SELECT 1 FROM mcq.assessment_admissions WHERE assessment_id=a.id AND student_id=account AND code_id=c.id) INTO existing;
    INSERT INTO mcq.assessment_admissions(assessment_id,student_id,code_id) VALUES(a.id,account,c.id)
        ON CONFLICT(assessment_id,student_id) DO UPDATE SET code_id=EXCLUDED.code_id;
    INSERT INTO mcq.course_memberships(course_id,student_id) VALUES(a.course_id,account)
        ON CONFLICT(course_id,student_id) DO UPDATE SET active=true;
    IF NOT existing THEN INSERT INTO mcq.audit_events(actor_id,event_type,entity_type,entity_id) VALUES(account,'assessment.joined','assessment',a.id); END IF;
    RETURN jsonb_build_object('assessment_id',a.id);
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM='ASSESSMENT_UNAVAILABLE' THEN
            RETURN jsonb_build_object('error','ASSESSMENT_UNAVAILABLE');
        END IF;
        RAISE;
    END;
END $$;
REVOKE ALL ON FUNCTION mcq.join_assessment(uuid,text) FROM PUBLIC;

