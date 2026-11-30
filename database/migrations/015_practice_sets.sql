-- Assemble an explicitly selected private question set without weakening release gates.
CREATE OR REPLACE FUNCTION mcq.attempt_action(account uuid,target uuid,retry_key uuid,op text,body jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,mcq,pg_temp AS $$
DECLARE prior mcq.attempt_commands; a mcq.assessments; t mcq.attempts; s mcq.attempt_sessions; q mcq.question_versions;
  aid uuid; tid uuid; owner_id_value uuid; validation_id uuid; n integer; choice jsonb; item mcq.attempt_items; stamp timestamptz; selected_ids uuid[]; selected_id uuid;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(account::text,14));
 IF NOT EXISTS(SELECT 1 FROM mcq.users u JOIN mcq.user_roles r ON r.user_id=u.id WHERE u.id=account AND u.active AND r.role='student') THEN RAISE EXCEPTION 'ATTEMPT_FORBIDDEN'; END IF;
 SELECT * INTO prior FROM mcq.attempt_commands WHERE student_id=account AND idempotency_key=retry_key;
 IF prior.attempt_id IS NOT NULL THEN
   IF prior.target_id<>target OR prior.operation<>op OR prior.request<>body THEN RAISE EXCEPTION 'ATTEMPT_KEY_CONFLICT'; END IF;
   RETURN jsonb_build_object('attempt_id',prior.attempt_id);
 END IF;
 IF op IN ('practice','practice_set') THEN
   PERFORM pg_advisory_xact_lock(hashtextextended(account::text,10));
   IF op='practice' THEN selected_ids:=ARRAY[target];
   ELSE
     IF jsonb_typeof(body->'version_ids') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'ATTEMPT_INVALID'; END IF;
     IF jsonb_array_length(body->'version_ids') NOT BETWEEN 1 AND 30 THEN RAISE EXCEPTION 'ATTEMPT_INVALID'; END IF;
     SELECT array_agg(value::uuid ORDER BY ordinality) INTO selected_ids
       FROM jsonb_array_elements_text(body->'version_ids') WITH ORDINALITY;
     IF target IS DISTINCT FROM selected_ids[1] OR EXISTS(SELECT 1 FROM unnest(selected_ids) x WHERE x IS NULL)
       OR cardinality(selected_ids)<>(SELECT count(DISTINCT x) FROM unnest(selected_ids) x) THEN RAISE EXCEPTION 'ATTEMPT_INVALID'; END IF;
   END IF;
   -- Check the entire set before any release or attempt is created.
   FOREACH selected_id IN ARRAY selected_ids LOOP
     IF NOT mcq.practice_ready(account,selected_id) THEN RAISE EXCEPTION 'PRACTICE_BLOCKED'; END IF;
   END LOOP;
   -- Only an identical ordered set may resume. A single-item request must not pick a larger set.
   SELECT t0.id INTO tid FROM mcq.attempts t0 JOIN mcq.assessments a0 ON a0.id=t0.assessment_id
     WHERE t0.student_id=account AND t0.state='in_progress' AND a0.kind='practice'
       AND (SELECT array_agg(i.version_id ORDER BY i.position) FROM mcq.attempt_items i WHERE i.attempt_id=t0.id)=selected_ids
     ORDER BY t0.started_at DESC LIMIT 1;
   IF tid IS NULL THEN
     FOREACH selected_id IN ARRAY selected_ids LOOP
       SELECT id INTO validation_id FROM mcq.validation_reports WHERE version_id=selected_id ORDER BY created_at DESC,id DESC LIMIT 1;
       IF NOT EXISTS(SELECT 1 FROM mcq.question_releases WHERE version_id=selected_id) THEN
         INSERT INTO mcq.question_releases(version_id,automatic_validation_id,state,reason)
           VALUES(selected_id,validation_id,'approved','Automatically checked private practice');
       END IF;
     END LOOP;
     INSERT INTO mcq.assessments(owner_id,title,kind,mode,randomize_options)
       VALUES(account,CASE WHEN cardinality(selected_ids)=1 THEN 'Personal practice' ELSE 'Personal practice - '||cardinality(selected_ids)||' questions' END,'practice','fixed',true) RETURNING id INTO aid;
     INSERT INTO mcq.assessment_questions(assessment_id,owner_id,position,version_id,points)
       SELECT aid,account,ordinality,value,1 FROM unnest(selected_ids) WITH ORDINALITY selected(value,ordinality);
     UPDATE mcq.assessments SET state='published',published_at=clock_timestamp() WHERE id=aid;
     SELECT * INTO a FROM mcq.assessments WHERE id=aid;
   END IF;
 ELSIF op='start' THEN
   SELECT * INTO a FROM mcq.assessments WHERE id=target AND kind='classroom';
   IF a.id IS NULL THEN RAISE EXCEPTION 'ATTEMPT_UNAVAILABLE'; END IF;
   PERFORM pg_advisory_xact_lock(hashtextextended(a.owner_id::text,10));
   SELECT * INTO a FROM mcq.assessments WHERE id=target FOR UPDATE;
   SELECT id INTO tid FROM mcq.attempts WHERE assessment_id=target AND student_id=account AND state='in_progress' ORDER BY started_at DESC LIMIT 1;
   IF tid IS NULL THEN
     IF NOT EXISTS(SELECT 1 FROM mcq.assessment_admissions j WHERE j.assessment_id=target AND j.student_id=account AND mcq.assessment_access(account,target,j.code_id)) THEN RAISE EXCEPTION 'ATTEMPT_UNAVAILABLE'; END IF;
     aid:=target;
   END IF;
 ELSIF op IN ('save','submit') THEN
   SELECT owner_id INTO owner_id_value FROM mcq.attempts WHERE id=target AND student_id=account;
   IF owner_id_value IS NULL THEN RAISE EXCEPTION 'ATTEMPT_NOT_FOUND'; END IF;
   PERFORM pg_advisory_xact_lock(hashtextextended(owner_id_value::text,10));
   SELECT * INTO t FROM mcq.attempts WHERE id=target AND student_id=account FOR UPDATE;
   SELECT * INTO s FROM mcq.attempt_sessions WHERE attempt_id=target;
   IF s.attempt_id IS NULL THEN RAISE EXCEPTION 'ATTEMPT_NOT_FOUND'; END IF;
   tid:=target;
   IF t.state='in_progress' AND s.deadline IS NOT NULL AND clock_timestamp()>=s.deadline THEN
     PERFORM mcq.finish_attempt(tid,true);
   ELSIF t.state='in_progress' THEN
     IF s.revision IS DISTINCT FROM (body->>'revision')::integer THEN RAISE EXCEPTION 'ATTEMPT_STALE'; END IF;
     IF op='save' THEN
       IF jsonb_typeof(body->'answers') IS DISTINCT FROM 'array' OR jsonb_array_length(body->'answers') NOT BETWEEN 1 AND 50 THEN RAISE EXCEPTION 'ATTEMPT_INVALID'; END IF;
       FOR choice IN SELECT value FROM jsonb_array_elements(body->'answers') LOOP
         SELECT * INTO item FROM mcq.attempt_items WHERE attempt_id=tid AND position=(choice->>'position')::integer;
         IF item.attempt_id IS NULL OR (choice->>'selected_option')::integer NOT BETWEEN 0 AND 3 THEN RAISE EXCEPTION 'ATTEMPT_INVALID'; END IF;
         INSERT INTO mcq.answers(attempt_id,version_id,selected_option,flagged)
         VALUES(tid,item.version_id,CASE WHEN choice->>'selected_option' IS NULL THEN NULL ELSE item.option_order[(choice->>'selected_option')::integer+1] END,COALESCE((choice->>'flagged')::boolean,false))
         ON CONFLICT(attempt_id,version_id) DO UPDATE SET selected_option=EXCLUDED.selected_option,flagged=EXCLUDED.flagged,answered_at=clock_timestamp();
       END LOOP;
       UPDATE mcq.attempt_sessions SET revision=revision+1 WHERE attempt_id=tid;
     ELSE PERFORM mcq.finish_attempt(tid,false);
     END IF;
   ELSIF op='save' THEN RAISE EXCEPTION 'ATTEMPT_FINISHED';
   END IF;
 ELSE RAISE EXCEPTION 'ATTEMPT_INVALID';
 END IF;
 IF op IN ('start','practice','practice_set') AND tid IS NULL THEN
   SELECT COALESCE(max(attempt_number),0)+1 INTO n FROM mcq.attempts WHERE assessment_id=aid AND student_id=account;
   stamp:=clock_timestamp();
   INSERT INTO mcq.attempts(assessment_id,owner_id,student_id,attempt_number,idempotency_key,started_at)
     VALUES(aid,a.owner_id,account,n,retry_key,stamp) RETURNING id INTO tid;
   INSERT INTO mcq.attempt_sessions(attempt_id,deadline) VALUES(tid,CASE WHEN a.time_limit_seconds IS NOT NULL THEN stamp+make_interval(secs=>a.time_limit_seconds) END);
   INSERT INTO mcq.attempt_items(attempt_id,assessment_id,owner_id,position,version_id,points,option_order)
     SELECT tid,aid,a.owner_id,row_number() OVER(ORDER BY sort_value,position),version_id,points,
       CASE WHEN a.randomize_options THEN ARRAY(SELECT x::smallint FROM generate_series(0,3) x ORDER BY random()+aq.position*0) ELSE ARRAY[0,1,2,3]::smallint[] END
     FROM (SELECT aq.*,CASE WHEN a.randomize_questions THEN random() ELSE 0 END AS sort_value FROM mcq.assessment_questions aq WHERE assessment_id=aid) aq;
   INSERT INTO mcq.audit_events(actor_id,event_type,entity_type,entity_id) VALUES(account,'attempt.started','attempt',tid);
 END IF;
 INSERT INTO mcq.attempt_commands(student_id,idempotency_key,target_id,operation,request,attempt_id) VALUES(account,retry_key,target,op,body,tid);
 RETURN jsonb_build_object('attempt_id',tid);
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM IN ('ATTEMPT_FORBIDDEN','ATTEMPT_KEY_CONFLICT','ATTEMPT_UNAVAILABLE','ATTEMPT_NOT_FOUND','ATTEMPT_STALE','ATTEMPT_INVALID','ATTEMPT_FINISHED','PRACTICE_BLOCKED') THEN RETURN jsonb_build_object('error',SQLERRM); END IF;
 RAISE;
 WHEN invalid_text_representation THEN RETURN jsonb_build_object('error','ATTEMPT_INVALID');
 WHEN check_violation THEN RETURN jsonb_build_object('error','ATTEMPT_UNAVAILABLE');
END $$;
REVOKE ALL ON FUNCTION mcq.attempt_action(uuid,uuid,uuid,text,jsonb) FROM PUBLIC;

