import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ApiError } from '../api';
import { useAuth } from '../auth';
import { Badge, ErrorNotice, Icon } from '../ui';
import './generator.css';
import { runWaves } from './waves';
import { recoverVerifierReadiness, waitForRecovery } from './verifierRecovery';
import { ReviewPanel } from './ReviewPanel';
import { ValidationPanel } from './ValidationPanel';

interface Status { mode: 'mock' | 'disabled' | 'ollama' | 'gemini' | 'groq'; ready: boolean; model: string; selection_status: string; error_code: string | null; web_search?: {ready:boolean;provider:string;error_code:string|null}; hardware: { available_ram_gib?: number; ram_gib?: number } }
interface Material { id: string; title: string }
interface WikiCandidate { title: string; description: string; excerpt: string; url: string }
interface WikiSearch { query: string; candidates: WikiCandidate[] }
interface WikiArticle { id: string; title: string; topic: string; url: string; revision_id: number; license: string; attribution_url: string; reused: boolean }
interface Summary { id: string; topic: string; stem: string; mode: string; created_at: string }
interface Draft extends Summary { options: string[]; correct_option: number; explanation: string; difficulty: string; cognitive_level: string; status: 'unverified'; model: string; retrieval: string; evidence_quote: string; source: { material_id: string; citation: string; title: string; page_start: number; page_end: number } }
interface Page<T> { items: T[]; total: number }
interface BatchItem { needsReplacement?: boolean; draft?: Draft; generatedKey: string; reviewKey: string; validationKey: string; batchAttempt?: number; reviewed?: string; validated?: boolean; blockers?: string[] }
interface Batch { recovered?: boolean; examKey: string; fingerprint: string; id: string; items: BatchItem[]; next: number }

const MAX_REPLACEMENT_ROUNDS = 5;

export function Drafts() {
  const { authenticated, user } = useAuth(); const [params] = useSearchParams();
  const [status, setStatus] = useState<Status | null>(null); const [materials, setMaterials] = useState<Material[]>([]);
  const [material, setMaterial] = useState(params.get('material') ?? ''); const [history, setHistory] = useState<Page<Summary> | null>(null);
  const [sourceMode, setSourceMode] = useState<'document'|'wiki'>('document');
  const [wikiResults, setWikiResults] = useState<WikiSearch | null>(null);
  const [wikiSelectedTitle, setWikiSelectedTitle] = useState('');
  const [wikiQuery, setWikiQuery] = useState('');
  const [wikiArticle, setWikiArticle] = useState<WikiArticle | null>(null);
  const [topicValue, setTopicValue] = useState('');
  const [offset, setOffset] = useState(0); const [revision, setRevision] = useState(0); const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<unknown>(null); const [busy, setBusy] = useState(false);
  const [workspaceError, setWorkspaceError] = useState<unknown>(null);
  const navigate = useNavigate();
  const examFlow = !!user?.roles.includes('student') && status?.mode !== 'mock';
  const retryableReadiness = ['gemini','groq'].includes(status?.mode ?? '') && ['GENERATOR_TIMEOUT', 'GENERATOR_OFFLINE', 'GENERATOR_SERVICE_ERROR', 'GENERATOR_OVERLOADED'].includes(status?.error_code ?? '');
  const canPrepare = !!status?.ready || retryableReadiness;
  const [practiceIds, setPracticeIds] = useState<string[]>([]);
  const practiceRetry = useRef<{ fingerprint: string; key: string } | null>(null);
  const [count, setCount] = useState(10); const [progress, setProgress] = useState('');
  const [pendingFeedback, setPendingFeedback] = useState<{attempt_id:string;title:string}[]>([]);
  const [qualityIssues, setQualityIssues] = useState<string[]>([]);
  const [batchItems, setBatchItems] = useState<BatchItem[]>([]);
  const batch = useRef<Batch | null>(null); const stop = useRef(false);
  const pending = useRef<AbortController | null>(null); const retry = useRef<{ fingerprint: string; key: string } | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  useEffect(() => {
    const controller = new AbortController(); setWorkspaceError(null);
    async function load() {
      // Local library is capped at 50 documents; fetch its bounded pages.
      const [readiness, first, second, third, recent] = await Promise.all([
        authenticated<Status>('/generator/status', { signal: controller.signal }),
        authenticated<Page<Material>>('/materials?offset=0&limit=24', { signal: controller.signal }),
        authenticated<Page<Material>>('/materials?offset=24&limit=24', { signal: controller.signal }),
        authenticated<Page<Material>>('/materials?offset=48&limit=24', { signal: controller.signal }),
        authenticated<Page<Summary>>(`/generator/drafts?offset=${offset}&limit=6`, { signal: controller.signal }),
      ]);
      if (controller.signal.aborted) return;
      setStatus(readiness); setMaterials([...first.items, ...second.items, ...third.items]); setHistory(recent);
    }
    void load().catch(err => { if (!controller.signal.aborted) setWorkspaceError(err); });
    return () => controller.abort();
  }, [authenticated, offset, revision]);
  useEffect(() => {
    if (busy || !status || !['ollama', 'gemini', 'groq'].includes(status.mode) || status.ready) return;
    const controller = new AbortController();
    const timer = window.setInterval(() => {
      void authenticated<Status>('/generator/status', { signal: controller.signal })
        .then(next => { if (!controller.signal.aborted) setStatus(next); })
        .catch(() => { /* Keep the last actionable readiness message. */ });
    }, 15000);
    return () => { window.clearInterval(timer); controller.abort(); };
  }, [authenticated, busy, status?.mode, status?.ready]);
  async function generate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (busy || !status || !canPrepare || (sourceMode==='document' && !material)) return;
    const form = new FormData(event.currentTarget);
    let selectedMaterial=material;
    let generationTopic=String(form.get('topic')).trim();
    if(sourceMode==='wiki') {
      if (!wikiArticle || wikiQuery !== generationTopic) { setError(new ApiError(409, 'WIKI_ARTICLE_REQUIRED')); setProgress('Search Wikipedia and prepare one article before generating.'); return; }
      selectedMaterial=wikiArticle.id; generationTopic=wikiArticle.title;
    }
    const body = { material_ids: [selectedMaterial], topic: generationTopic, difficulty: String(form.get('difficulty')), cognitive_level: String(form.get('cognitive')) };
    if (['ollama', 'gemini', 'groq'].includes(status.mode)) {
      await generateBatch(body); return;
    }
    const fingerprint = JSON.stringify(body);
    if (retry.current?.fingerprint !== fingerprint) retry.current = { fingerprint, key: crypto.randomUUID() };
    const controller = new AbortController(); pending.current = controller; setBusy(true); setError(null); setDraft(null);
    try {
      const saved = await authenticated<Draft>('/generator/drafts', { body: { ...body, idempotency_key: retry.current.key }, signal: controller.signal });
      if (!controller.signal.aborted) { setDraft(saved); retry.current = null; setOffset(0); setRevision(n => n + 1); }
    } catch (err) { if (!controller.signal.aborted) setError(err); }
    finally { if (!controller.signal.aborted) setBusy(false); }
  }
  async function generateBatch(body: { material_ids: string[]; topic: string; difficulty: string; cognitive_level: string }) {
    if (!Number.isInteger(count) || count < 10 || count > 30) return;
    const fingerprint = JSON.stringify({ ...body, count });
    const newBatch = batch.current?.fingerprint !== fingerprint || (batch.current.next === count && !examFlow);
    if (newBatch) {
      batch.current = { examKey: crypto.randomUUID(), fingerprint, id: crypto.randomUUID(), next: 0, items: Array.from({ length: count }, () => ({ generatedKey: crypto.randomUUID(), reviewKey: crypto.randomUUID(), validationKey: crypto.randomUUID(), batchAttempt: 0 })) };
    }
    const active = batch.current!;
    const controller = new AbortController(); pending.current = controller; stop.current = false;
    setBusy(true); setError(null); setQualityIssues([]); setBatchItems([...active.items]);
    let phase = 'preparation';
    let openedExam = false;
    try {
      if (examFlow) {
        const feedback = await authenticated<{pending:{attempt_id:string;title:string}[]}>('/student/test-feedback', {signal:controller.signal});
        setPendingFeedback(feedback.pending);
        if (feedback.pending.length) throw new ApiError(409, 'TEST_FEEDBACK_REQUIRED');
      }
      if (!active.recovered && examFlow) {
        setProgress('Looking for your saved question set…');
        const saved = await authenticated<{id: string; items: {index: number; draft: Draft; reviewed: string | null}[]} | null>('/generator/batches/resume', {
          body: {...body, batch_id: active.id, batch_count: count, batch_index: 0, idempotency_key: active.examKey}, signal: controller.signal,
        });
        active.recovered = true;
        if (saved) {
          active.id = saved.id;
          for (const entry of saved.items) {
            if (entry.index >= 0 && entry.index < count) Object.assign(active.items[entry.index], {draft: entry.draft, reviewed: entry.reviewed ?? undefined});
          }
        }
      }
      // Refresh local validation snapshots on each explicit retry, including
      // previously failed reports and corpus changes made in another tab.
      for (const item of active.items) {
        item.validated = undefined; item.validationKey = crypto.randomUUID(); item.blockers = undefined;
      }
      for (let repairRound = 0; repairRound <= MAX_REPLACEMENT_ROUNDS; repairRound++) {
        const needsGeneration = active.items.some(item => !item.draft || item.needsReplacement);
        setProgress(needsGeneration ? 'Checking the generator and verifier…' : 'All questions are saved. Checking exam readiness…');
        if (needsGeneration) {
          const generator = await authenticated<Status>('/generator/status', { signal: controller.signal });
          setStatus(generator);
          if (!['ollama', 'gemini', 'groq'].includes(generator.mode)) throw new ApiError(409, 'GENERATOR_REAL_REQUIRED');
          if (!generator.ready) throw new ApiError(503, generator.error_code ?? 'GENERATOR_OFFLINE');
        }
        // Finished reviews need no provider call when only local checks or exam opening remain.
        let verifier: Status | null = null;
        if (needsGeneration || active.items.some(item => !item.reviewed)) {
          verifier = await recoverVerifierReadiness(async () => {
            const value = await authenticated<Status>('/verifier/status', { signal: controller.signal });
            if (!['ollama', 'gemini', 'groq'].includes(value.mode)) throw new ApiError(409, 'GENERATOR_REAL_REQUIRED');
            if (!value.ready) throw new ApiError(503, value.error_code ?? 'VERIFIER_OFFLINE');
            return value;
          }, controller.signal, (seconds, attempt) => {
            setProgress(`The verifier is temporarily unavailable. Retrying automatically in ${seconds} seconds (${attempt}/2). Your saved questions are retained.`);
          });
        }
        if (needsGeneration) {
          setProgress('Preparing this document for local semantic search…');
          await authenticated(`/rag/materials/${body.material_ids[0]}/index`, { method: 'POST', signal: controller.signal });
        }
        // Save all drafts before review; validate only after each cloud wave drains.
        const concurrency = ['gemini','groq'].includes(status?.mode ?? '') ? 3 : 1;
        const stopped = () => stop.current || controller.signal.aborted;
        async function withQuotaRecovery<T>(work: () => Promise<T>, index: number): Promise<T> {
          for (let attempt = 0; ; attempt++) {
            try {
              return await work();
            } catch (err) {
              if (!(err instanceof ApiError) || err.status !== 429 ||
                  !['GENERATOR_RATE_LIMITED', 'VERIFIER_RATE_LIMITED'].includes(err.code)) throw err;
              const seconds = Math.max(1, err.retryAfter ?? Math.min(300, 60 * (attempt + 1)));
              const resumeAt = Date.now() + seconds * 1000;
              setProgress(`Question ${index + 1} of ${count}: provider quota wait. Retrying automatically at ${new Date(resumeAt).toLocaleTimeString()}. Your saved work is retained.`);
              while (Date.now() < resumeAt && !stopped()) {
                await waitForRecovery(Math.min(1000, resumeAt - Date.now()), controller.signal);
              }
              if (stopped()) throw err;
            }
          }
        }
        const waveFailed = (index: number) => { active.next = index; };
        await runWaves(active.items.flatMap((item, i) => item.draft && !item.needsReplacement ? [] : [i]), concurrency, async i => {
          const item = active.items[i];

          const replacing = !!item.needsReplacement;
          phase = replacing ? 'replacement' : 'generation';
          setProgress(replacing
            ? `Replacing question ${i + 1} of ${count} after quality checks. Your saved set is retained; passing questions are reused.`
            : `Generating question ${i + 1} of ${count}… Verification follows after generation.`);
          active.next = i;
          for (let attempt = 0; !item.draft || item.needsReplacement; attempt++) {
            try {
              const saved = await withQuotaRecovery(() => authenticated<Draft>('/generator/drafts', { body: { ...body, batch_id: active.id, batch_count: count, batch_index: i, batch_attempt: item.batchAttempt ?? 0, idempotency_key: item.generatedKey }, signal: controller.signal }), i);
              // Keep the previous saved question until its replacement is successfully saved.
              item.draft = saved;
              if (replacing) {
                item.needsReplacement = false; item.reviewed = undefined;
                item.validated = undefined; item.blockers = undefined;
              }
            } catch (err) {
              if (attempt >= 2 || !(err instanceof ApiError) || !['GENERATOR_DUPLICATE', 'GENERATOR_INVALID_OUTPUT'].includes(err.code)) throw err;
              item.batchAttempt = (item.batchAttempt ?? 0) + 1;
              item.generatedKey = crypto.randomUUID();
              setProgress(`Question ${i + 1} of ${count}: retrying an unusable model response (${attempt + 1}/2)…`);
            }
          }
          if (controller.signal.aborted) return;
          setDraft(item.draft); setBatchItems([...active.items]);
        }, stopped, waveFailed);
        if (['gemini','groq'].includes(verifier?.mode ?? '')) {
          phase = 'verification';
          await runWaves(active.items.flatMap((item, i) => item.draft && !item.reviewed ? [i] : []), verifier?.mode === 'groq' ? 1 : 3, async i => {
            const item = active.items[i];
            setProgress(`${active.items.filter(entry => entry.reviewed).length} of ${count} reviews saved. Verifying question ${i + 1}…`);
            const review = await withQuotaRecovery(() => authenticated<{ recommendation: string; ai_executed: boolean }>(`/verifier/drafts/${item.draft!.id}/reports`, { body: { idempotency_key: item.reviewKey }, signal: controller.signal }), i);
            if (!review.ai_executed) throw new ApiError(409, 'GENERATOR_REAL_REQUIRED');
            item.reviewed = review.recommendation;
            if (!controller.signal.aborted) setBatchItems([...active.items]);
          }, stopped, waveFailed);
        }
        for (let i = 0; i < count; i++) {
          if (stop.current || controller.signal.aborted) break;
          const item = active.items[i];
          if (!item.draft) break;
          active.next = i;
          if (!item.reviewed) {
            phase = 'verification';
            setProgress(`Question ${i + 1} of ${count}: verifying the answer and options…`);
            const review = await withQuotaRecovery(() => authenticated<{ recommendation: string; ai_executed: boolean }>(`/verifier/drafts/${item.draft!.id}/reports`, { body: { idempotency_key: item.reviewKey }, signal: controller.signal }), i);
            if (!review.ai_executed) throw new ApiError(409, 'GENERATOR_REAL_REQUIRED');
            item.reviewed = review.recommendation;
          }
          setProgress(`Question ${i + 1} of ${count}: checking duplicates and answerability locally…`);
          phase = 'validation';
          if (item.validated === undefined) {
            const validation = await authenticated<{ technical_pass: boolean; blockers?: string[] }>(`/validation/drafts/${item.draft.id}/reports`, { body: { idempotency_key: item.validationKey }, signal: controller.signal });
            item.validated = validation.technical_pass; item.blockers = validation.blockers;
          }
          active.next = i + 1; setBatchItems([...active.items]);
        }
        if (!examFlow || controller.signal.aborted || stop.current || active.next !== count) break;
        const failed = active.items.flatMap((item, index) => item.reviewed !== 'PASS' || !item.validated ? [index] : []);
        if (!failed.length) { setQualityIssues([]); break; }
        setQualityIssues(failed.map(index => `Question ${index + 1}: ${active.items[index].blockers?.join(' ') || 'The answer or quality review did not pass.'}`));
        if (repairRound === MAX_REPLACEMENT_ROUNDS) {
          setQualityIssues(failed.map(index => `Question ${index + 1}: ${active.items[index].blockers?.join(' ') || 'The answer or quality review did not pass.'}`));
          throw new ApiError(409, 'EXAM_NOT_READY');
        }
        setProgress(`Replacing ${failed.length} question${failed.length === 1 ? '' : 's'} that did not pass (${repairRound + 1}/${MAX_REPLACEMENT_ROUNDS})…`);
        // Replacements change the duplicate corpus. Revalidate the full set
        // after saving them, retaining passing drafts and their AI reviews.
        for (const index of failed) Object.assign(active.items[index], {
          needsReplacement: true, generatedKey: crypto.randomUUID(),
          reviewKey: crypto.randomUUID(), validationKey: crypto.randomUUID(), batchAttempt: 0,
        });
        for (const item of active.items) { item.validated = undefined; item.validationKey = crypto.randomUUID(); item.blockers = undefined; }
        active.next = 0;
      }
      if (examFlow && !controller.signal.aborted && !stop.current && active.next === count) {
        if (active.items.length !== count || active.items.some(item => !item.draft || item.needsReplacement || item.reviewed !== 'PASS' || !item.validated)) throw new ApiError(409, 'EXAM_NOT_READY');
        phase = 'opening exam';
        setProgress(`Opening your ${count}-question exam…`);
        const attempt = await authenticated<{ id: string }>('/student/practice/sets/start', { body: { version_ids: active.items.map(item => item.draft!.id), idempotency_key: active.examKey }, signal: controller.signal });
        if (!controller.signal.aborted) { openedExam = true; navigate(`/attempts/${attempt.id}`); }
        return;
      }
      if (!controller.signal.aborted) setProgress(active.next === count ? `${count} drafts processed. Review the checks below; failed questions are not approved MCQs.` : `Paused: ${active.items.filter(item => item.draft).length} of ${count} questions saved. Submit the same settings to resume.`);
    } catch (err) {
      if (stop.current && !controller.signal.aborted) {
        setProgress("Paused. Your saved questions and reviews are retained.");
      } else if (!controller.signal.aborted) {
        const replacements = active.items.filter(item => item.needsReplacement).length;
        setError(err);
        setProgress(`${active.items.filter(item => item.draft).length} of ${count} questions saved. Stopped at question ${Math.min(active.next + 1, count)} of ${count} during ${phase}. ${replacements ? `${replacements} question${replacements === 1 ? '' : 's'} awaiting replacement; saved originals and passing questions are retained. ` : ''}Retry the same settings to resume without duplicating saves.`);
      }
    } finally {
      if (!controller.signal.aborted && !openedExam) { setBusy(false); setBatchItems([...active.items]); setOffset(0); setRevision(n => n + 1); }
    }
  }
  function selectPractice(id: string, selected: boolean) {
    setPracticeIds(ids => selected ? [...new Set([...ids, id])].slice(0, 30) : ids.filter(value => value !== id));
  }
  async function startPractice() {
    if (busy || !practiceIds.length) return;
    const ids = [...practiceIds];
    const fingerprint = JSON.stringify(ids);
    if (practiceRetry.current?.fingerprint !== fingerprint) practiceRetry.current = { fingerprint, key: crypto.randomUUID() };
    const controller = new AbortController(); pending.current = controller; setBusy(true); setError(null);
    try {
      // Generation changes the duplicate-check corpus. Refresh all selected validations
      // after the set is generated, rather than reusing stale per-question snapshots.
      for (let i = 0; i < ids.length; i++) {
        setProgress(`Preparing practice: checking question ${i + 1} of ${ids.length}…`);
        const result = await authenticated<{ technical_pass: boolean }>(`/validation/drafts/${ids[i]}/reports`, { body: { idempotency_key: crypto.randomUUID() }, signal: controller.signal });
        if (!result.technical_pass) throw new ApiError(409, 'PRACTICE_BLOCKED');
      }
      const attempt = await authenticated<{ id: string }>('/student/practice/sets/start', { body: { version_ids: ids, idempotency_key: practiceRetry.current.key }, signal: controller.signal });
      if (!controller.signal.aborted) navigate(`/attempts/${attempt.id}`);
    } catch (err) {
      if (!controller.signal.aborted) { setError(err); setProgress('Practice set did not open. Your selected questions are retained.'); }
    } finally { if (!controller.signal.aborted) setBusy(false); }
  }
  async function searchTopic(form: HTMLFormElement | null) {
    if (busy || !form || !form.reportValidity()) return;
    const topic=String(new FormData(form).get('topic')).trim();
    setBusy(true); setError(null); setWikiResults(null); setWikiArticle(null); setWikiSelectedTitle(''); setWikiQuery(''); setMaterial(''); setProgress('Searching Wikipedia articles…');
    try {
      const results=await authenticated<WikiSearch>('/generator/wiki-search',{body:{topic}});
      setWikiResults(results); setWikiQuery(topic);
      setProgress(results.candidates.length ? `Choose the Wikipedia article that matches “${topic}”.` : 'No matching Wikipedia articles found. Try a different topic.');
    } catch(err) { setError(err); setProgress('Wikipedia search did not finish. Your documents are unchanged.'); }
    finally { setBusy(false); }
  }
  async function prepareWikiArticle() {
    if (busy || !wikiSelectedTitle) return;
    setBusy(true); setError(null); setProgress('Loading the selected Wikipedia article…');
    try {
      const article=await authenticated<WikiArticle>('/generator/wiki-topic',{body:{title:wikiSelectedTitle}});
      setWikiArticle(article); setMaterial(article.id);
      setMaterials(items=>items.some(item=>item.id===article.id)?items:[{id:article.id,title:`Wikipedia: ${article.title}`},...items]);
      setProgress(`Ready to generate from “${article.title}” only.`);
    } catch(err) { setError(err); setProgress('This article could not be prepared. Choose another article or try again.'); }
    finally { setBusy(false); }
  }
  async function open(id: string) {
    if (busy) return; setBusy(true); setError(null); setDraft(null);
    const controller = new AbortController(); pending.current = controller;
    try { const saved = await authenticated<Draft>(`/generator/drafts/${id}`, { signal: controller.signal }); if (!controller.signal.aborted) setDraft(saved); }
    catch (err) { if (!controller.signal.aborted) setError(err); }
    finally { if (!controller.signal.aborted) setBusy(false); }
  }
  const displayedError = sourceMode==='wiki' && error instanceof ApiError && error.code==='GENERATOR_INSUFFICIENT_EVIDENCE'
    ? new ApiError(error.status, 'WIKI_INSUFFICIENT_CONTENT', error.requestId)
    : error;
  if (examFlow) return <>
    <div className="page-heading"><div><span className="eyebrow">Your document → Your exam → Your results</span><h1 tabIndex={-1}>Generate MCQs</h1><p>Choose the number of questions. Your exam opens automatically when it is ready.</p></div></div>
    <div className="exam-creation-layout"><section className="panel exam-builder" aria-label="Prepare your exam">
      <div className="section-heading"><div><span className="eyebrow">Exam settings</span><h2>Create your exam</h2></div><Icon name="book" size={24} /></div>
      <p>Answer the questions, then submit to see your score, correct answers and explanations.</p>
      {status?.mode === 'ollama' && <p>Local AI mode. Questions are prepared on this computer.</p>}
      <ErrorNotice error={workspaceError} />
      {status?.error_code && <ErrorNotice error={new ApiError(503, status.error_code)} />}
      <form aria-label="Create private draft" onSubmit={generate}><fieldset disabled={busy || !status}>
        <fieldset className="source-mode"><legend>Question source</legend><label><input type="radio" name="source-mode" checked={sourceMode==='document'} onChange={()=>setSourceMode('document')}/> Use my PDF or document</label><label><input type="radio" name="source-mode" checked={sourceMode==='wiki'} onChange={()=>{setSourceMode('wiki');setWikiResults(null);setWikiArticle(null);setWikiSelectedTitle('');setWikiQuery('');setMaterial('');}}/> Search Wikipedia for this topic</label></fieldset>
        {sourceMode==='document' && <label className="field">Source document<select value={material} onChange={event => setMaterial(event.target.value)} required><option value="">Choose a processed document</option>{materials.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label>}
        <label className="field">Topic<input name="topic" required minLength={2} maxLength={100} placeholder="e.g. AI portfolio builder" aria-describedby="exam-topic-hint" value={topicValue} onChange={event=>{setTopicValue(event.target.value);if(sourceMode==='wiki'){setWikiResults(null);setWikiArticle(null);setWikiSelectedTitle('');setWikiQuery('');setMaterial('');}}} /></label>
        <p id="exam-topic-hint">{sourceMode==='document'?'Enter a subject discussed in your document, such as “AI portfolio builder”.':'Search a topic, then choose the exact Wikipedia article to use.'}</p>
        {sourceMode==='wiki'&&<button className="btn secondary" type="button" disabled={busy} onClick={event=>void searchTopic(event.currentTarget.form)}>Search Wikipedia</button>}
        {sourceMode==='wiki'&&wikiResults&&<div className="wiki-picker"><label className="field">Choose the matching article<select value={wikiSelectedTitle} onChange={event=>{setWikiSelectedTitle(event.target.value);setWikiArticle(null);setMaterial('');}}><option value="">Select an article</option>{wikiResults.candidates.map(candidate=><option key={candidate.title} value={candidate.title}>{candidate.title}{candidate.description?` — ${candidate.description}`:''}</option>)}</select></label>{wikiSelectedTitle&&<div className="wiki-choice">{wikiResults.candidates.filter(candidate=>candidate.title===wikiSelectedTitle).map(candidate=><div key={candidate.title}><p>{candidate.description}</p><p>{candidate.excerpt}</p><a href={candidate.url} target="_blank" rel="noopener noreferrer">Open article on Wikipedia</a></div>)}</div>}<button className="btn secondary" type="button" disabled={busy||!wikiSelectedTitle} onClick={()=>void prepareWikiArticle()}>{busy?'Loading article…':'Use this article'}</button></div>}
        <div className="exam-count-row"><label className="field">Number of questions<select value={count} onChange={event => setCount(Number(event.target.value))}>{Array.from({length:21},(_,i)=>i+10).map(n=><option key={n} value={n}>{n} questions</option>)}</select></label>
        <div className="draft-settings"><label className="field">Difficulty<select name="difficulty" defaultValue="easy"><option value="easy">Easy</option><option value="medium">Medium</option><option value="hard">Hard</option></select></label><label className="field">Question focus<select name="cognitive" defaultValue="understand"><option value="remember">Remember</option><option value="understand">Understand</option></select></label></div></div>
        <button className="btn primary" disabled={(sourceMode==='document'&&!material) || (sourceMode==='wiki'&&(!wikiArticle||wikiQuery!==topicValue.trim())) || !canPrepare || !['ollama','gemini','groq'].includes(status?.mode ?? '')} aria-busy={busy}>{busy ? `Preparing ${count} questions…` : sourceMode==='wiki' ? `Generate ${count} MCQs from Wikipedia` : `Generate ${count} MCQs`}</button>
      </fieldset></form>
      {progress && <p role="status">{progress}</p>}
      {busy && <><p>Keep this page open to resume automatically when the provider allows more requests.</p><button type="button" className="btn secondary" onClick={() => { stop.current = true; setProgress('Pausing preparation…'); }}>Pause preparation</button></>}
      <ErrorNotice error={displayedError} />
      {sourceMode==='wiki'&&wikiArticle&&<section className="wiki-attribution" aria-label="Wikipedia source"><h3>Question source</h3><p>Questions will use this article only: <a href={wikiArticle.url} target="_blank" rel="noopener noreferrer">{wikiArticle.title}</a></p><small>Wikipedia revision {wikiArticle.revision_id}. Content license: {wikiArticle.license}. <a href={wikiArticle.attribution_url} target="_blank" rel="noopener noreferrer">Attribution and reuse terms</a>.</small></section>}
      {pendingFeedback.map(item => <p key={item.attempt_id}><Link to={`/attempts/${item.attempt_id}`}>Complete required feedback: {item.title}</Link></p>)}
      {qualityIssues.length > 0 && <ul aria-label="Questions needing repair">{qualityIssues.map(issue => <li key={issue}>{issue}</li>)}</ul>}
      <Link className="text-button" to="/materials">Upload or choose another document</Link>
    </section><aside className="exam-guide" aria-label="Your exam at a glance">
      <span className="eyebrow">At a glance</span><h2>Your next practice session</h2>
      <div className="exam-count-display"><strong>{count}</strong><span>questions<br />in your exam</span></div>
      <ol><li><span>01</span><div><strong>Prepare</strong><p>Choose a document, topic and difficulty.</p></div></li><li><span>02</span><div><strong>Take your exam</strong><p>Your exam opens when all questions are ready.</p></div></li><li><span>03</span><div><strong>Review & reflect</strong><p>Submit to see your score and explanations, then leave your feedback.</p></div></li></ol>
      <Link to="/materials">Manage study materials <Icon name="arrow" size={16}/></Link>
    </aside></div>
  </>;
  return <>
    <div className="page-heading"><div><span className="eyebrow">From source to question</span><h1 tabIndex={-1}>Generate MCQs</h1><p>Create a private draft, inspect its evidence and keep your work in one place.</p></div><Badge tone="purple">Unverified drafts</Badge></div>
    <div className="draft-pipeline" aria-label="Draft workflow"><span><Icon name="book" /> Your document</span><span>→</span><span><Icon name="spark" /> {status?.mode === 'mock' ? 'Test generator' : ['gemini','groq'].includes(status?.mode ?? '') ? 'Cloud generator' : 'Local generator'}</span><span>→</span><span><Icon name="layers" /> Private draft</span><span className="draft-future">Advisory review</span></div>
    <ErrorNotice error={workspaceError} />
    {!status && !workspaceError && <p role="status">Loading your draft workspace…</p>}
    <div className="draft-grid"><div><section className="panel">
      <div className="section-heading"><div><h2>Create your question set</h2><p>Select 10–30 questions. Questions are generated first, then verified and validated. Keep this page open until the batch finishes.</p></div><Icon name="spark" size={26} /></div>
      {status?.mode === 'mock' && <div className="notice warning"><strong>Test mode — no AI inference</strong><p>Real MCQ generation is not enabled on this computer. The test button below creates one placeholder draft only. It does not produce educational questions or run semantic RAG. Uploading a document alone does not enable the LLM.</p><p>To generate 10–30 real questions, configure Gemini with an API key, or prepare a supported local Ollama model. No AI service is called in test mode.</p></div>}
      {status?.mode === 'ollama' && <p className="notice warning">Local AI mode. The selected document is prepared for semantic search automatically. The question set is generated first, then each saved question is verified and validated. Review all results before using them; model agreement does not guarantee correctness.</p>}
      {status?.mode === 'disabled' && <p className="notice warning">Draft generation is disabled in the local configuration.</p>}
      {status?.error_code && <ErrorNotice error={new ApiError(503, status.error_code)} />}
      {status?.mode === 'ollama' && !status.ready && <p className="notice warning" role="status">Generation is waiting for the local model to be ready. {status.error_code === 'GENERATOR_LOW_MEMORY' && <>Free RAM: {status.hardware.available_ram_gib ?? 'unknown'} GiB; at least 1.5 GiB is required. Close unused applications. </>}Readiness is checked again every 15 seconds. You can choose your document and settings now.</p>}
      <form aria-label="Create private draft" onSubmit={generate}><fieldset disabled={busy || !status}>
        <fieldset className="source-mode"><legend>Question source</legend><label><input type="radio" name="source-mode" checked={sourceMode==='document'} onChange={()=>setSourceMode('document')}/> Use my PDF or document</label><label><input type="radio" name="source-mode" checked={sourceMode==='wiki'} onChange={()=>{setSourceMode('wiki');setWikiResults(null);setWikiArticle(null);setWikiSelectedTitle('');setWikiQuery('');setMaterial('');}}/> Search Wikipedia for this topic</label></fieldset>
        {sourceMode==='document' && <label className="field">Source document<select value={material} onChange={event => setMaterial(event.target.value)} required><option value="">Choose a processed document</option>{materials.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label>}
        <label className="field">Draft topic<input name="topic" required minLength={2} maxLength={100} placeholder="e.g. AI portfolio builder" aria-describedby="draft-topic-hint" value={topicValue} onChange={event=>{setTopicValue(event.target.value);if(sourceMode==='wiki'){setWikiResults(null);setWikiArticle(null);setWikiSelectedTitle('');setWikiQuery('');setMaterial('');}}} /></label>
        <p id="draft-topic-hint" className="material-hint">{sourceMode==='document'?'Enter a subject discussed in the document, such as “AI portfolio builder” or “database normalization”.':'Search your topic, select the exact Wikipedia article, then use that article as the question source.'}</p>
        {sourceMode==='wiki'&&<button className="btn secondary" type="button" disabled={busy} onClick={event=>void searchTopic(event.currentTarget.form)}>Search Wikipedia</button>}
        {sourceMode==='wiki'&&wikiResults&&<div className="wiki-picker"><label className="field">Choose the matching article<select value={wikiSelectedTitle} onChange={event=>{setWikiSelectedTitle(event.target.value);setWikiArticle(null);setMaterial('');}}><option value="">Select an article</option>{wikiResults.candidates.map(candidate=><option key={candidate.title} value={candidate.title}>{candidate.title}{candidate.description?` — ${candidate.description}`:''}</option>)}</select></label>{wikiSelectedTitle&&<div className="wiki-choice">{wikiResults.candidates.filter(candidate=>candidate.title===wikiSelectedTitle).map(candidate=><div key={candidate.title}><p>{candidate.description}</p><p>{candidate.excerpt}</p><a href={candidate.url} target="_blank" rel="noopener noreferrer">Open article on Wikipedia</a></div>)}</div>}<button className="btn secondary" type="button" disabled={busy||!wikiSelectedTitle} onClick={()=>void prepareWikiArticle()}>{busy?'Loading article…':'Use this article'}</button></div>}
        <label className="field">Number of questions<select value={count} onChange={event => setCount(Number(event.target.value))}>{Array.from({ length: 21 }, (_, i) => i + 10).map(n => <option key={n} value={n}>{n} questions</option>)}</select></label>
        <div className="draft-settings"><label className="field">Target difficulty<select name="difficulty" defaultValue="easy"><option value="easy">Easy</option><option value="medium">Medium</option><option value="hard">Hard</option></select></label><label className="field">Target cognitive level<select name="cognitive" defaultValue="understand"><option value="remember">Remember</option><option value="understand">Understand</option></select></label></div>
        <p className="material-hint">Targets are saved as preferences. Test mode does not adapt question difficulty or cognitive level.</p>
        <button className="btn primary" type="submit" disabled={(sourceMode==='document'&&!material) || (sourceMode==='wiki'&&(!wikiArticle||wikiQuery!==topicValue.trim())) || !canPrepare || !['ollama', 'gemini', 'groq'].includes(status?.mode ?? '')} aria-busy={busy}>{busy ? 'Please wait…' : sourceMode==='wiki' ? `Generate ${count} MCQs from Wikipedia` : `Generate ${count} MCQs`}</button>
        {status?.mode === 'mock' && <button className="btn secondary" type="submit" disabled={!material}>Create test draft</button>}
      </fieldset></form>
      {busy && ['ollama', 'gemini', 'groq'].includes(status?.mode ?? '') && <button className="btn secondary" onClick={() => { stop.current = true; setProgress('Pausing after the current step finishes…'); }}>Pause after current step</button>}
      {progress && <p role="status">{progress}</p>}
      <ErrorNotice error={displayedError} />
      {sourceMode==='wiki'&&wikiArticle&&<section className="wiki-attribution" aria-label="Wikipedia source"><h3>Question source</h3><p>Questions will use this article only: <a href={wikiArticle.url} target="_blank" rel="noopener noreferrer">{wikiArticle.title}</a></p><small>Wikipedia revision {wikiArticle.revision_id}. Content license: {wikiArticle.license}. <a href={wikiArticle.attribution_url} target="_blank" rel="noopener noreferrer">Attribution and reuse terms</a>.</small></section>}
      <Link className="text-button" to="/materials">Upload or prepare a document</Link>
      <button className="text-button" disabled={busy} onClick={() => setRevision(n => n + 1)}>Refresh draft workspace</button>
      {busy && <p role="status">Working. Keep this page open; your draft will be saved privately.</p>}
      {status && <details className="draft-hardware"><summary>Model readiness</summary><p>{status.selection_status}</p>{status.mode !== 'gemini' && <p>{status.hardware.available_ram_gib ?? 'Unknown'} GiB available / {status.hardware.ram_gib ?? 'Unknown'} GiB total RAM at last refresh.</p>}<p>Configured model: {status.model}. No automatic fallback to another provider.</p></details>}
    </section>
    {batchItems.some(item => item.draft) && <section className="panel draft-history" aria-label="Generated question set"><h2>Your question set</h2><p>{batchItems.filter(item => item.draft).length} saved · {batchItems.filter(item => item.reviewed === 'PASS' && item.validated).length} passed these checks. Teacher approval is separate.</p>{batchItems.map((item, i) => item.draft && <button key={item.generatedKey} className="draft-item" disabled={busy} onClick={() => void open(item.draft!.id)}><strong>Question {i + 1}: {item.draft.stem}</strong><span>{!item.reviewed ? 'Verification pending' : item.reviewed !== 'PASS' ? `Verifier: ${item.reviewed}` : item.validated === undefined ? 'Validation pending' : item.validated ? 'Checks passed · not approved' : 'Validation blocked'}</span></button>)}</section>}
    {user?.roles.includes('student') && <section className="panel draft-history" aria-label="Practice selected questions"><h2>Practise a question set</h2><p>Select saved questions below, including across history pages. All selected questions must pass verification and fresh validation.</p>
      <p>{practiceIds.length} questions selected (maximum 30).</p>
      {batchItems.some(item => item.draft) && <button className="btn secondary" disabled={busy} onClick={() => setPracticeIds(batchItems.flatMap(item => item.draft ? [item.draft.id] : []))}>Select this generated set ({batchItems.filter(item => item.draft).length})</button>}
      <button className="btn primary" disabled={busy || !practiceIds.length} onClick={() => void startPractice()}>Start practice with {practiceIds.length} questions</button>
      <button className="text-button" disabled={busy || !practiceIds.length} onClick={() => setPracticeIds([])}>Clear practice selection</button>
    </section>}
    <section className="panel draft-history"><div className="section-heading"><div><h2>Saved drafts</h2><p>{history?.total ?? 0} private draft{history?.total === 1 ? '' : 's'}</p></div><Icon name="layers" /></div>
      {history?.total === 0 && <p>Your saved drafts will appear here.</p>}
      {history?.items.map(item => <div key={item.id}>{user?.roles.includes('student') && item.mode !== 'mock' && <label><input type="checkbox" aria-label={`Select for practice: ${item.stem}`} checked={practiceIds.includes(item.id)} disabled={busy || (!practiceIds.includes(item.id) && practiceIds.length >= 30)} onChange={event => selectPractice(item.id, event.target.checked)} /> Include in practice set</label>}<button className="draft-item" aria-label={`Open ${item.mode === 'mock' ? 'test' : 'AI'} draft: ${item.topic}`} key={item.id} disabled={busy} onClick={() => void open(item.id)} aria-pressed={draft?.id === item.id}><strong>{item.topic}</strong><span>{item.mode === 'mock' ? 'Test draft' : 'AI draft'} · Unverified</span><small>{new Date(item.created_at).toLocaleDateString()}</small></button></div>)}
      {history && history.total > 6 && <div className="material-pagination"><button className="btn secondary" disabled={!offset || busy} onClick={() => setOffset(n => n - 6)}>Previous drafts</button><span>{Math.floor(offset / 6) + 1} / {Math.ceil(history.total / 6)}</span><button className="btn secondary" disabled={offset + 6 >= history.total || busy} onClick={() => setOffset(n => n + 6)}>Next drafts</button></div>}
    </section></div>
    <section className="panel draft-preview" aria-label="Private draft preview">
      <span className="eyebrow">Inspect the proposed question</span><h2>Draft preview</h2>
      {!draft && <div className="material-empty"><Icon name="layers" size={40} /><h3>A question begins with evidence</h3><p>Create a draft or open a saved one to run a private review. These drafts cannot be published or used for scoring.</p></div>}
      {draft && <><Badge tone="purple">{draft.mode === 'mock' ? 'Test draft — not AI-generated' : 'AI draft — unverified'}</Badge><h3 className="draft-stem">{draft.stem}</h3><ol className="draft-options" type="A">{draft.options.map((option, n) => <li key={n} className={n === draft.correct_option ? 'proposed' : ''}>{option}{n === draft.correct_option && <small>Proposed answer · unverified</small>}</li>)}</ol>
        <h3>Proposed explanation</h3><p>{draft.explanation}</p><div className="draft-evidence"><span className="eyebrow">{draft.source.citation} · Page {draft.source.page_start}{draft.source.page_end !== draft.source.page_start ? `–${draft.source.page_end}` : ''}</span><h3>{draft.source.title}</h3><blockquote>{draft.evidence_quote}</blockquote><p>Exact source text is recorded. This does not prove answer correctness.</p><Link className="text-button" to="/materials">Open study materials</Link></div>
        <p className="material-hint">Requested: {draft.difficulty} · {draft.cognitive_level}. {draft.retrieval === 'keyword_test' ? 'Test keyword selection' : 'Semantic source retrieval'}. Saved privately; no assessment created.</p>
        <fieldset disabled={busy}>
          <ReviewPanel key={`${draft.id}-${batchItems.filter(item => item.validated !== undefined).length}`} versionId={draft.id} draftMode={draft.mode} />
          <ValidationPanel key={`validation-${draft.id}-${batchItems.filter(item => item.validated !== undefined).length}`} versionId={draft.id} />
        </fieldset>
        {user?.roles.includes('teacher') && <Link className="btn secondary" to={`/teacher-review?version=${draft.id}`}>Open teacher review</Link>}
      </>}
    </section></div>
  </>;
}



