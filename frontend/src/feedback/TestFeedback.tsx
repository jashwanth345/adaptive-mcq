import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../auth';
import { ErrorNotice } from '../ui';
import './feedback.css';

export const criteria = [
  ['question_quality', 'Question quality', 'Were the questions clear and well written?'],
  ['explanation_clarity', 'Explanation clarity', 'Did the explanations help you understand why each answer is correct?'],
  ['source_relevance', 'Relevance to your material', 'Did the questions match your PDF or study material?'],
  ['difficulty_fit', 'Difficulty fit', 'How well did the difficulty match the level you chose?'],
  ['ease_of_use', 'Ease of use', 'Was it easy to answer, navigate and submit the test?'],
  ['overall', 'Overall experience', 'How would you rate this test overall?'],
] as const;
type Criterion = typeof criteria[number][0];
interface Survey { required: boolean; submitted: boolean; ratings: Record<Criterion,number> | null; suggestions: Partial<Record<Criterion,string>> | null }
const levels = ['Very poor', 'Poor', 'Fair', 'Good', 'Excellent'];

export function TestFeedback({attemptId,onComplete}: {attemptId:string;onComplete:(done:boolean)=>void}) {
  const {authenticated}=useAuth();
  const [saved,setSaved]=useState<Survey|null>(null);const [ratings,setRatings]=useState<Partial<Record<Criterion,number>>>({});
  const [suggestions,setSuggestions]=useState<Partial<Record<Criterion,string>>>({});
  const [error,setError]=useState<unknown>(null);const [busy,setBusy]=useState(false);const [revision,setRevision]=useState(0);
  const retry=useRef<{body:string;key:string}|null>(null);const pending=useRef<AbortController|null>(null);
  const heading=useRef<HTMLHeadingElement|null>(null);
  useEffect(()=>{
    const c=new AbortController();setSaved(null);setError(null);onComplete(false);
    authenticated<Survey>(`/student/attempts/${attemptId}/test-feedback`,{signal:c.signal}).then(value=>{
      if(c.signal.aborted)return;setSaved(value);onComplete(value.submitted || !value.required);
      if(value.required&&!value.submitted)heading.current?.focus();
    }).catch(err=>{if(!c.signal.aborted)setError(err);});
    return()=>c.abort();
  },[authenticated,attemptId,revision,onComplete]);
  useEffect(()=>()=>pending.current?.abort(),[]);
  const complete=criteria.every(([key])=>Number.isInteger(ratings[key]) && ratings[key]!>=1 && ratings[key]!<=5);
  async function submit(event:FormEvent){
    event.preventDefault();if(busy||!complete)return;
    const body={ratings,suggestions};const fingerprint=JSON.stringify(body);
    if(retry.current?.body!==fingerprint)retry.current={body:fingerprint,key:crypto.randomUUID()};
    const c=new AbortController();pending.current=c;setBusy(true);setError(null);
    try{const value=await authenticated<Survey>(`/student/attempts/${attemptId}/test-feedback`,{body:{...body,idempotency_key:retry.current.key},signal:c.signal});
      if(!c.signal.aborted){setSaved(value);onComplete(value.submitted);}
    }catch(err){if(!c.signal.aborted)setError(err);}finally{if(!c.signal.aborted)setBusy(false);}
  }
  return <section className="test-survey" aria-label="Test feedback">
    <h2 ref={heading} tabIndex={-1}>{saved?.submitted?'Your test feedback':'Rate your test'}</h2>
    <ErrorNotice error={error}/>
    {!saved && !error && <p role="status">Loading feedback…</p>}
    {!saved && !!error && <button className="btn secondary" onClick={()=>setRevision(n=>n+1)}>Retry feedback loading</button>}
    {saved?.submitted?<><p className="notice success" role="status">Thank you! Your feedback is saved. You can start your next test.</p><dl className="survey-summary">{criteria.map(([key,label])=><div key={key}><dt>{label}</dt><dd>{saved.ratings?.[key]} / 5{saved.suggestions?.[key] && <p>{saved.suggestions[key]}</p>}</dd></div>)}</dl></>:saved&&<>
      <p>{saved.required?'Required before starting your next test.':'You can also leave feedback on this earlier test.'} Review your score and explanations below, then rate all six categories. Your ratings do not affect your score.</p>
      <a href="#exam-results">Review answers and explanations</a>
      <p className="survey-scale">1 Very poor · 2 Poor · 3 Fair · 4 Good · 5 Excellent</p>
      <form aria-label="Rate your completed test" onSubmit={submit}>
        <fieldset disabled={busy}><legend className="sr-only">Test ratings and suggestions</legend>
          <div className="survey-grid">{criteria.map(([key,label,hint])=><fieldset className="survey-criterion" key={key}><legend>{label} <span aria-hidden="true">*</span></legend><p>{hint}</p>
            <div className="survey-ratings">{levels.map((level,i)=><label key={level} className={ratings[key]===i+1?'selected':''}><input type="radio" name={`${attemptId}-${key}`} required value={i+1} checked={ratings[key]===i+1} onChange={()=>setRatings(old=>({...old,[key]:i+1}))} aria-label={`${label}: ${i+1} — ${level}`}/><span>{i+1}</span></label>)}</div>
            <label className="survey-suggestion">Suggestions (optional)<textarea aria-label={`${label} suggestions`} value={suggestions[key]??''} onChange={e=>setSuggestions(old=>({...old,[key]:e.target.value}))} maxLength={500} rows={2} placeholder="What could we improve?"/></label>
          </fieldset>)}</div>
          <p>{criteria.filter(([key])=>ratings[key]!=null).length} of 6 categories rated. Suggestions are optional; avoid personal information.</p>
          <button className="btn primary" disabled={!complete||busy}>{busy?'Saving feedback…':'Submit test feedback'}</button>
        </fieldset>
      </form>
    </>}
  </section>;
}

export function TestFeedbackHistory(){
 const {authenticated}=useAuth();const [data,setData]=useState<{pending:{attempt_id:string;title:string}[];items:({attempt_id:string;title:string;created_at:string}&Survey)[]}|null>(null);const [error,setError]=useState<unknown>(null);
 useEffect(()=>{const c=new AbortController();authenticated<NonNullable<typeof data>>('/student/test-feedback',{signal:c.signal}).then(x=>{if(!c.signal.aborted)setData(x);}).catch(e=>{if(!c.signal.aborted)setError(e);});return()=>c.abort();},[authenticated]);
 return <section className="panel"><h2>Test ratings and suggestions</h2><ErrorNotice error={error}/>{data?.pending?.map(x=><p key={x.attempt_id}><Link to={`/attempts/${x.attempt_id}`}>Complete required feedback: {x.title}</Link></p>)}{data?.items?.map(x=><article className="feedback-event" key={x.attempt_id}><h3>{x.title}</h3><p>Overall: {x.ratings?.overall} / 5 · {new Date(x.created_at).toLocaleString()}</p><Link to={`/attempts/${x.attempt_id}`}>View saved ratings and suggestions</Link></article>)}{data&&!data.items?.length&&<p>No test surveys submitted yet.</p>}{data && data.items.length >= 20 && <p>Showing the latest 20 submitted surveys. Earlier feedback stays with its completed attempt.</p>}</section>;
}
