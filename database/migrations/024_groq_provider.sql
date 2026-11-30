-- Accept real Gemini evidence while retaining mock exclusion and all review gates.
ALTER TABLE mcq.verifier_reports DROP CONSTRAINT verifier_reports_mode_check;
ALTER TABLE mcq.verifier_reports ADD CONSTRAINT verifier_reports_mode_check CHECK (mode IN ('mock','ollama','gemini','groq'));



CREATE OR REPLACE FUNCTION mcq.guard_verifier_report() RETURNS trigger LANGUAGE plpgsql SET search_path=mcq,public AS $$
BEGIN
    PERFORM 1 FROM question_versions WHERE id=NEW.version_id FOR UPDATE;
    IF NOT EXISTS(SELECT 1 FROM jobs WHERE id=NEW.job_id AND owner_id=NEW.owner_id AND kind='verify' AND state='completed') THEN
        RAISE EXCEPTION 'Review needs a completed verification job' USING ERRCODE='23514';
    END IF;
    IF NEW.mode IN ('ollama','gemini','groq') AND NOT EXISTS(
        SELECT 1 FROM question_versions v JOIN generation_runs g ON g.id=v.generation_run_id
        WHERE v.id=NEW.version_id AND g.settings->>'mode' IN ('ollama','gemini','groq')) THEN
        RAISE EXCEPTION 'Test drafts cannot receive real AI reports' USING ERRCODE='23514';
    END IF;
    IF EXISTS(SELECT 1 FROM question_releases WHERE version_id=NEW.version_id) THEN
        RAISE EXCEPTION 'Review requires an unreleased draft' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION mcq.guard_validation_report() RETURNS trigger LANGUAGE plpgsql SET search_path=mcq,public AS $$
DECLARE q question_versions; ai verifier_reports;
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended(NEW.owner_id::text,10));
    SELECT * INTO q FROM question_versions WHERE id=NEW.version_id FOR UPDATE;
    IF NEW.verifier_report_id IS NOT NULL AND NOT EXISTS(
        SELECT 1 FROM verifier_reports WHERE id=NEW.verifier_report_id AND version_id=NEW.version_id AND owner_id=NEW.owner_id) THEN
        RAISE EXCEPTION 'Verifier evidence belongs to another draft' USING ERRCODE='23514';
    END IF;
    IF NEW.technical_pass THEN
        SELECT * INTO ai FROM verifier_reports WHERE version_id=q.id ORDER BY created_at DESC,id DESC LIMIT 1;
        IF NOT EXISTS(SELECT 1 FROM generation_runs WHERE id=q.generation_run_id AND settings->>'mode' IN ('ollama','gemini','groq'))
           OR ai.id IS DISTINCT FROM NEW.verifier_report_id OR (ai.mode IS NULL OR ai.mode NOT IN ('ollama','gemini','groq'))
           OR ai.recommendation IS DISTINCT FROM 'PASS'
           OR (ai.result->'ai_executed') IS DISTINCT FROM 'true'::jsonb
           OR (ai.result->'blind_option') IS DISTINCT FROM to_jsonb(q.correct_option)
           OR (q.question_type='numerical' AND NEW.math_status<>'pass')
           OR NEW.corpus_hash<>validation_corpus(NEW.owner_id,q.question_id)
           OR EXISTS(SELECT 1 FROM question_versions WHERE question_id=q.question_id AND version>q.version)
           OR EXISTS(SELECT 1 FROM questions WHERE id=q.question_id AND archived) THEN
            RAISE EXCEPTION 'Technical readiness requires current real evidence and supported validation' USING ERRCODE='23514';
        END IF;
    END IF;
    RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION mcq.check_release() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,mcq,pg_temp AS $$
DECLARE v mcq.question_verifications; q mcq.question_versions; e mcq.teacher_review_events; d mcq.validation_reports; ai mcq.verifier_reports;
BEGIN
 SELECT * INTO q FROM mcq.question_versions WHERE id=NEW.version_id;
 IF NEW.automatic_validation_id IS NOT NULL OR NEW.teacher_review_id IS NOT NULL THEN
   IF NEW.automatic_validation_id IS NOT NULL THEN
     SELECT * INTO d FROM mcq.validation_reports WHERE id=NEW.automatic_validation_id AND version_id=q.id;
     IF NEW.reviewed_by IS NOT NULL OR NOT EXISTS(SELECT 1 FROM mcq.user_roles WHERE user_id=q.owner_id AND role='student') THEN
       RAISE EXCEPTION 'Automatic release is private student practice only' USING ERRCODE='23514'; END IF;
   ELSE
     SELECT * INTO e FROM mcq.teacher_review_events WHERE id=NEW.teacher_review_id AND version_id=q.id;
     SELECT * INTO d FROM mcq.validation_reports WHERE id=e.validation_report_id AND version_id=q.id;
     IF e.id IS NULL OR e.action<>'approve' OR e.owner_id IS DISTINCT FROM NEW.reviewed_by OR e.owner_id IS DISTINCT FROM q.owner_id THEN
       RAISE EXCEPTION 'Matching teacher approval required' USING ERRCODE='23514'; END IF;
   END IF;
   SELECT * INTO ai FROM mcq.verifier_reports WHERE id=d.verifier_report_id AND version_id=q.id;
   IF d.id IS NULL OR NOT d.technical_pass OR ai.recommendation IS DISTINCT FROM 'PASS' OR (ai.mode IS NULL OR ai.mode NOT IN ('ollama','gemini','groq'))
     OR (ai.result->'blind_option') IS DISTINCT FROM to_jsonb(q.correct_option)
     OR (q.question_type='numerical' AND d.math_status<>'pass') THEN
     RAISE EXCEPTION 'Matching real verification evidence required' USING ERRCODE='23514'; END IF;
 ELSE
   SELECT * INTO v FROM mcq.question_verifications WHERE id=NEW.verification_id AND version_id=q.id;
   IF v.id IS NULL OR v.status<>'PASS' OR v.blind_option<>q.correct_option OR (q.question_type='numerical' AND v.math_result<>'pass') THEN
     RAISE EXCEPTION 'Matching legacy verification required' USING ERRCODE='23514'; END IF;
 END IF;
 IF NOT EXISTS(SELECT 1 FROM mcq.question_sources WHERE version_id=q.id) OR (NEW.reviewed_by IS NOT NULL AND NEW.reviewed_by<>q.owner_id) THEN
   RAISE EXCEPTION 'Owned source evidence required' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION mcq.finish_attempt(target uuid,timed_out boolean) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,mcq,pg_temp AS $$
DECLARE a mcq.attempts;
BEGIN
 SELECT * INTO a FROM mcq.attempts WHERE id=target FOR UPDATE;
 IF a.state<>'in_progress' THEN RETURN; END IF;
 INSERT INTO mcq.answers(attempt_id,version_id) SELECT target,version_id FROM mcq.attempt_items WHERE attempt_id=target ON CONFLICT DO NOTHING;
 UPDATE mcq.answers ans SET is_correct=COALESCE(ans.selected_option=v.correct_option,false),
   awarded_points=CASE WHEN ans.selected_option=v.correct_option THEN i.points ELSE 0 END
 FROM mcq.attempt_items i JOIN mcq.question_versions v ON v.id=i.version_id
 WHERE ans.attempt_id=target AND i.attempt_id=target AND ans.version_id=i.version_id;
 UPDATE mcq.attempts SET state=CASE WHEN timed_out THEN 'expired' ELSE 'submitted' END,submitted_at=clock_timestamp() WHERE id=target;
 UPDATE mcq.attempt_sessions SET revision=revision+1 WHERE attempt_id=target;
 IF NOT timed_out THEN
   INSERT INTO mcq.mastery_evidence(student_id,topic_id,attempt_id,version_id,algorithm_version)
   SELECT a.student_id,v.topic_id,target,ans.version_id,'bounded-performance-v1'
   FROM mcq.answers ans JOIN mcq.question_versions v ON v.id=ans.version_id
   JOIN mcq.question_releases r ON r.version_id=v.id AND r.state='approved'
   JOIN mcq.generation_runs g ON g.id=v.generation_run_id AND g.settings->>'mode' IN ('ollama','gemini','groq')
   WHERE ans.attempt_id=target AND ans.selected_option IS NOT NULL
     AND NOT EXISTS(SELECT 1 FROM mcq.mastery_evidence e WHERE e.student_id=a.student_id AND e.version_id=v.id)
     AND NOT EXISTS(SELECT 1 FROM mcq.attempt_items old JOIN mcq.attempts prev ON prev.id=old.attempt_id
       WHERE old.version_id=v.id AND prev.student_id=a.student_id AND prev.id<>a.id AND (prev.started_at,prev.id)<(a.started_at,a.id));
 END IF;
 INSERT INTO mcq.audit_events(actor_id,event_type,entity_type,entity_id) VALUES(a.student_id,CASE WHEN timed_out THEN 'attempt.expired' ELSE 'attempt.submitted' END,'attempt',target);
END $$;
