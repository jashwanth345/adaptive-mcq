import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Drafts } from '../src/generator/Drafts';
import { ApiError, request } from '../src/api';

const call = vi.fn(); let roles: string[] = ['teacher'];
beforeEach(() => { roles = ['teacher']; call.mockClear(); });
// Review behavior is tested separately against its own API contracts.
vi.mock('../src/generator/ReviewPanel', () => ({ ReviewPanel: () => null }));
vi.mock('../src/generator/ValidationPanel', () => ({ ValidationPanel: () => null }));
vi.mock('../src/auth', () => ({ useAuth: () => ({ authenticated: call, user: { roles } }) }));
const mid = '11111111-1111-4111-8111-111111111111';
const id = '22222222-2222-4222-8222-222222222222';
const status = { mode: 'mock', ready: true, model: 'candidate', selection_status: 'Hardware-validated model selection: pending', error_code: null, hardware: { ram_gib: 7.77, available_ram_gib: 0.6 } };
const draft = { id, topic: 'normalization', stem: 'Test draft: which statement comes from the source?', options: ['<script>source text</script>', 'Placeholder B', 'Placeholder C', 'Placeholder D'], correct_option: 0, explanation: 'Deterministic fixture explanation, not verified.', difficulty: 'easy', cognitive_level: 'understand', mode: 'mock', status: 'unverified', retrieval: 'keyword_test', evidence_quote: 'Quoted source evidence.', source: { material_id: mid, title: 'Notes', citation: 'S1', page_start: 1, page_end: 1 }, created_at: '2026-10-07T12:00:00Z' };
function base(path: string) {
  if (path === '/generator/status') return status;
  if (path === '/generator/batches/resume') return null;
  if (path === '/student/test-feedback') return {pending:[],items:[]};
  if (path === '/materials?offset=0&limit=24') return { items: [{ id: mid, title: 'Notes' }], total: 1 };
  if (path.startsWith('/materials?')) return { items: [], total: 1 };
  if (path.includes('/drafts?')) return { items: [], total: 0 };
  return draft;
}
function mount() { return render(<MemoryRouter initialEntries={[`/drafts?material=${mid}`]}><Drafts /></MemoryRouter>); }
async function submit() { await screen.findByText('Test mode — no AI inference'); fireEvent.change(screen.getByLabelText('Draft topic'), { target: { value: 'normalization' } }); fireEvent.submit(screen.getByRole('form', { name: 'Create private draft' })); }

describe('private draft studio', () => {
  it('automatically replaces only question five beyond two failed alternatives and opens all fifteen', async()=>{
    roles=['student'];const generated:number[]=[];let reviews=0;
    const saved=Array.from({length:15},(_,i)=>({index:i,draft:{...draft,id:`kept-${i}`,mode:'gemini'},reviewed:'PASS'}));
    call.mockImplementation(async(path:string,options?:{body?:{batch_index:number}})=>{
      if(path==='/generator/status'||path==='/verifier/status')return {...status,mode:'gemini'};
      if(path==='/generator/batches/resume')return {id:mid,items:saved};
      if(path.endsWith('/index'))return {state:'ready'};
      if(path==='/generator/drafts'&&options?.body){generated.push(options.body.batch_index);return {...draft,id:`alternative-${generated.length}`,mode:'gemini'};}
      if(path.startsWith('/verifier/drafts/')){reviews++;return {recommendation:'PASS',ai_executed:true};}
      if(path.startsWith('/validation/drafts/'))return {technical_pass:!['kept-4','alternative-1','alternative-2'].some(id=>path.includes(`/${id}/`)),blockers:['Duplicate candidates found.']};
      if(path==='/student/practice/sets/start')return {id};
      return base(path);
    });
    render(<MemoryRouter initialEntries={[`/drafts?material=${mid}`]}><Routes><Route path="/drafts" element={<Drafts/>}/><Route path="/attempts/:attemptId" element={<h1>Exam opened</h1>}/></Routes></MemoryRouter>);
    await screen.findByRole('heading',{name:'Create your exam'});
    fireEvent.change(screen.getByLabelText('Number of questions'),{target:{value:'15'}});
    fireEvent.change(screen.getByLabelText('Topic'),{target:{value:'Normalization'}});
    await userEvent.click(screen.getByRole('button',{name:'Generate 15 MCQs'}));
    await screen.findByRole('heading',{name:'Exam opened'});
    expect(generated).toEqual([4,4,4]);expect(reviews).toBe(3);
    expect(call).toHaveBeenCalledWith('/student/practice/sets/start',expect.objectContaining({body:expect.objectContaining({version_ids:saved.map((x,i)=>i===4?'alternative-3':x.draft.id)})}));
  });

  it('retains all fifteen saved originals during an overloaded repair and retries only failed replacements', async () => {
    roles=['student']; let overloaded=true;
    const generated:number[]=[]; const keys:string[]=[]; const reviewed:string[]=[];
    const originals=Array.from({length:15},(_,i)=>({index:i,draft:{...draft,id:`old-${i}`,mode:'gemini'},reviewed:'PASS'}));
    call.mockImplementation(async(path:string,options?:{body?:{batch_index:number;idempotency_key:string}})=>{
      if(path==='/generator/status'||path==='/verifier/status')return {...status,mode:'gemini'};
      if(path==='/generator/batches/resume')return {id:mid,items:originals};
      if(path.endsWith('/index'))return {state:'ready'};
      if(path==='/generator/drafts'&&options?.body){
        const i=options.body.batch_index;generated.push(i);
        if(i===1){keys.push(options.body.idempotency_key);if(overloaded)throw new ApiError(503,'GENERATOR_OVERLOADED');}
        return {...draft,id:`replacement-${i}`,mode:'gemini'};
      }
      if(path.startsWith('/verifier/drafts/')){reviewed.push(path);return {recommendation:'PASS',ai_executed:true};}
      if(path.startsWith('/validation/drafts/'))return {technical_pass:!['old-1','old-3'].some(id=>path.includes(`/${id}/`)),blockers:['Duplicate candidates found.']};
      if(path==='/student/practice/sets/start')return {id};
      return base(path);
    });
    render(<MemoryRouter initialEntries={[`/drafts?material=${mid}`]}><Routes><Route path="/drafts" element={<Drafts/>}/><Route path="/attempts/:attemptId" element={<h1>Exam opened</h1>}/></Routes></MemoryRouter>);
    await screen.findByRole('heading',{name:'Create your exam'});
    fireEvent.change(screen.getByLabelText('Number of questions'),{target:{value:'15'}});
    fireEvent.change(screen.getByLabelText('Topic'),{target:{value:'Normalization'}});
    await userEvent.click(screen.getByRole('button',{name:'Generate 15 MCQs'}));
    expect(await screen.findByText(/15 of 15 questions saved.*during replacement/)).toHaveTextContent('1 question awaiting replacement');
    expect(screen.getByRole('list',{name:'Questions needing repair'})).toHaveTextContent('Question 2: Duplicate candidates found.');
    expect(call.mock.calls.some(([path])=>path==='/student/practice/sets/start')).toBe(false);
    overloaded=false;await userEvent.click(screen.getByRole('button',{name:'Generate 15 MCQs'}));
    await screen.findByRole('heading',{name:'Exam opened'});
    expect(generated).toEqual([1,3,1]);expect(keys[0]).toBe(keys[1]);
    expect(reviewed).toHaveLength(2);expect(reviewed.every(path=>path.includes('/replacement-'))).toBe(true);
    expect(call).toHaveBeenCalledWith('/student/practice/sets/start',expect.objectContaining({body:expect.objectContaining({version_ids:originals.map((x,i)=>[1,3].includes(i)?`replacement-${i}`:x.draft.id)})}));
  });

  it('retries exam opening without generation, review, or verifier readiness calls after all checks pass', async()=>{
    roles=['student'];let openingFails=true;const keys:string[]=[];
    const saved=Array.from({length:15},(_,i)=>({index:i,draft:{...draft,id:`saved-${i}`,mode:'gemini'},reviewed:'PASS'}));
    call.mockImplementation(async(path:string,options?:{body?:{idempotency_key:string}})=>{
      if(path==='/generator/status')return {...status,mode:'gemini'};
      if(path==='/generator/batches/resume')return {id:mid,items:saved};
      if(path.startsWith('/validation/drafts/'))return {technical_pass:true};
      if(path==='/student/practice/sets/start'){
        keys.push(options!.body!.idempotency_key);
        if(openingFails)throw new ApiError(0,'TIMEOUT');return {id};
      }
      return base(path);
    });
    render(<MemoryRouter initialEntries={[`/drafts?material=${mid}`]}><Routes><Route path="/drafts" element={<Drafts/>}/><Route path="/attempts/:attemptId" element={<h1>Exam opened</h1>}/></Routes></MemoryRouter>);
    await screen.findByRole('heading',{name:'Create your exam'});
    fireEvent.change(screen.getByLabelText('Number of questions'),{target:{value:'15'}});
    fireEvent.change(screen.getByLabelText('Topic'),{target:{value:'Normalization'}});
    await userEvent.click(screen.getByRole('button',{name:'Generate 15 MCQs'}));
    await screen.findByText(/during opening exam/);
    openingFails=false;await userEvent.click(screen.getByRole('button',{name:'Generate 15 MCQs'}));
    await screen.findByRole('heading',{name:'Exam opened'});
    expect(keys[0]).toBe(keys[1]);
    expect(call.mock.calls.some(([path])=>path==='/generator/drafts'||path.startsWith('/verifier/')||path.endsWith('/index'))).toBe(false);
  });

  it('requires completed-test feedback before indexing or spending generation quota', async () => {
    roles = ['student'];
    call.mockImplementation(async (path: string) => {
      if (path === '/generator/status' || path === '/verifier/status') return {...status, mode:'gemini'};
      if (path === '/student/test-feedback') return {pending:[{attempt_id:id,title:'Previous test'}],items:[]};
      return base(path);
    });
    mount();
    await screen.findByRole('heading', {name:'Create your exam'});
    fireEvent.change(screen.getByLabelText('Topic'), {target:{value:'Normalization'}});
    await userEvent.click(screen.getByRole('button', {name:'Generate 10 MCQs'}));
    expect(await screen.findByRole('link', {name:'Complete required feedback: Previous test'})).toHaveAttribute('href', `/attempts/${id}`);
    expect(call.mock.calls.some(([path]) => path.endsWith('/index') || path === '/generator/drafts' || path === '/generator/batches/resume' || path === '/student/practice/sets/start')).toBe(false);
  });

  it('recovers saved questions after refresh, replaces only failures and revalidates the whole set', async () => {
    roles = ['student']; let generated = 0; let validations = 0; let reviews = 0;
    const saved = Array.from({length:10}, (_, i) => ({index:i, draft:{...draft,id:`old-${i}`,mode:'gemini'},reviewed:'PASS'}));
    call.mockImplementation(async (path: string, options?: {body?: {batch_index?:number}}) => {
      if(path==='/generator/status'||path==='/verifier/status') return {...status,mode:'gemini'};
      if(path==='/generator/batches/resume') return {id:mid,items:saved};
      if(path.endsWith('/index')) return {state:'ready'};
      if(path==='/generator/drafts' && options?.body) {
        generated++; expect(options.body.batch_index).toBe(1);
        return {...draft,id:'replacement',mode:'gemini'};
      }
      if(path.startsWith('/verifier/drafts/')) { reviews++; return {recommendation:'PASS',ai_executed:true}; }
      if(path.startsWith('/validation/drafts/')) {validations++; return {technical_pass:!path.includes('/old-1/'), blockers:['Duplicate candidates found.']};}
      if(path==='/student/practice/sets/start') return {id};
      return base(path);
    });
    render(<MemoryRouter initialEntries={[`/drafts?material=${mid}`]}><Routes><Route path="/drafts" element={<Drafts/>}/><Route path="/attempts/:attemptId" element={<h1>Exam opened</h1>}/></Routes></MemoryRouter>);
    await screen.findByRole('heading',{name:'Create your exam'});
    fireEvent.change(screen.getByLabelText('Topic'),{target:{value:'Normalization'}});
    await userEvent.click(screen.getByRole('button',{name:'Generate 10 MCQs'}));
    await screen.findByRole('heading',{name:'Exam opened'});
    expect(generated).toBe(1); expect(reviews).toBe(1); expect(validations).toBe(20);
    expect(call).toHaveBeenCalledWith('/student/practice/sets/start',expect.objectContaining({body:expect.objectContaining({version_ids:saved.map((entry,i)=>i===1?'replacement':entry.draft.id)})}));
    expect(screen.queryByText(draft.explanation)).not.toBeInTheDocument();
  });

  it('keeps retry enabled after a temporary readiness timeout and resumes saved questions without generator or indexing work', async () => {
    roles = ['student']; let failed = false; let reviewFails = true; let generated = 0; let indexed = 0; let generatorChecks = 0;
    call.mockImplementation(async (path: string, options?: {body?: unknown}) => {
      if (path === '/generator/status') { generatorChecks++; return { ...status, mode: 'gemini', ready: !failed, error_code: failed ? 'GENERATOR_TIMEOUT' : null }; }
      if (path === '/verifier/status') return { ...status, mode: 'gemini' };
      if (path.endsWith('/index')) { indexed++; return { state: 'ready' }; }
      if (path === '/generator/drafts' && options?.body) return { ...draft, id: `saved-${++generated}`, mode: 'gemini' };
      if (path.startsWith('/verifier/drafts/')) { if (reviewFails) { failed = true; throw new ApiError(503, 'VERIFIER_TIMEOUT'); } return {recommendation:'PASS', ai_executed:true}; }
      if (path.startsWith('/validation/drafts/')) return {technical_pass:true};
      if (path === '/student/practice/sets/start') return { id };
      return base(path);
    });
    render(<MemoryRouter initialEntries={[`/drafts?material=${mid}`]}><Routes><Route path="/drafts" element={<Drafts/>}/><Route path="/attempts/:attemptId" element={<h1>Exam opened</h1>}/></Routes></MemoryRouter>);
    await screen.findByRole('heading',{name:'Create your exam'});
    fireEvent.change(screen.getByLabelText('Topic'), {target:{value:'normalization'}});
    fireEvent.change(screen.getByLabelText('Number of questions'), {target:{value:'15'}});
    await userEvent.click(screen.getByRole('button', {name:'Generate 15 MCQs'}));
    await screen.findByText(/15 of 15 questions saved/);
    await screen.findByText(/Previously saved questions are retained/);
    expect(screen.getByRole('button', {name:'Generate 15 MCQs'})).toBeEnabled();
    const before = generatorChecks;
    reviewFails = false;
    await userEvent.click(screen.getByRole('button', {name:'Generate 15 MCQs'}));
    await screen.findByRole('heading', {name:'Exam opened'});
    expect(generated).toBe(15); expect(indexed).toBe(1); expect(generatorChecks).toBe(before);
  });

  it('resumes question six after a citation failure and opens all fifteen without duplicating the first five', async () => {
    roles = ['student']; let blocked = true; const indices: number[] = []; const keys: string[] = [];
    call.mockImplementation(async (path: string, options?: { body?: { batch_index?: number; idempotency_key: string } }) => {
      if (path === '/generator/status' || path === '/verifier/status') return { ...status, mode: 'gemini' };
      if (path.endsWith('/index')) return { state: 'ready' };
      if (path === '/generator/drafts' && options?.body) {
        const index = options.body.batch_index!; indices.push(index);
        if (index === 5) { keys.push(options.body.idempotency_key); if (blocked) throw new ApiError(422, 'GENERATOR_EVIDENCE_MISMATCH'); }
        return { ...draft, id: `question-${index}`, mode: 'gemini' };
      }
      if (path.startsWith('/verifier/drafts/')) return { recommendation: 'PASS', ai_executed: true };
      if (path.startsWith('/validation/drafts/')) return { technical_pass: true };
      if (path === '/student/practice/sets/start') return { id };
      return base(path);
    });
    render(<MemoryRouter initialEntries={[`/drafts?material=${mid}`]}><Routes><Route path="/drafts" element={<Drafts />} /><Route path="/attempts/:attemptId" element={<h1>Exam opened</h1>} /></Routes></MemoryRouter>);
    await screen.findByRole('heading',{name:'Create your exam'});
    fireEvent.change(screen.getByLabelText('Number of questions'), { target: { value: '15' } });
    fireEvent.change(screen.getByLabelText('Topic'), { target: { value: 'Normalization' } });
    await userEvent.click(screen.getByRole('button', { name: 'Generate 15 MCQs' }));
    await screen.findByText(/5 of 15 questions saved/);
    expect(screen.getByRole('alert')).toHaveTextContent('earlier questions are retained');
    expect(indices).toEqual([0, 1, 2, 3, 4, 5]);
    blocked = false;
    await userEvent.click(screen.getByRole('button', { name: 'Generate 15 MCQs' }));
    await screen.findByRole('heading', { name: 'Exam opened' });
    expect(indices).toEqual([0, 1, 2, 3, 4, 5, ...Array.from({ length: 10 }, (_, n) => n + 5)]);
    expect(keys[0]).toBe(keys[1]);
    expect(call).toHaveBeenCalledWith('/student/practice/sets/start', expect.objectContaining({ body: expect.objectContaining({ version_ids: Array.from({ length: 15 }, (_, n) => `question-${n}`) }) }));
  });
  it.each([10,15])('opens a student exam with exactly %s questions without exposing draft solutions', async (count) => {
    roles=['student']; let generated=0; const ids: string[]=[];
    call.mockImplementation(async (path: string, options?: {body?: {batch_index?:number}}) => {
      if(path==='/generator/status'||path==='/verifier/status') return {...status,mode:'gemini'};
      if(path.endsWith('/index')) return {state:'ready'};
      if(path==='/generator/drafts' && options?.body) {
        const version=`question-${++generated}`;ids.push(version);
        expect(screen.queryByText('Deterministic fixture explanation, not verified.')).not.toBeInTheDocument();
        return {...draft,id:version,mode:'gemini'};
      }
      if(path.startsWith('/verifier/drafts/')) return {recommendation:'PASS',ai_executed:true};
      if(path.startsWith('/validation/drafts/')) return {technical_pass:true};
      if(path==='/student/practice/sets/start') return {id};
      return base(path);
    });
    render(<MemoryRouter initialEntries={[`/drafts?material=${mid}`]}><Routes><Route path="/drafts" element={<Drafts/>}/><Route path="/attempts/:attemptId" element={<h1>Exam opened</h1>}/></Routes></MemoryRouter>);
    await screen.findByRole('heading',{name:'Create your exam'});
    fireEvent.change(screen.getByLabelText('Number of questions'),{target:{value:String(count)}});
    fireEvent.change(screen.getByLabelText('Topic'),{target:{value:'Normalization'}});
    await userEvent.click(screen.getByRole('button',{name:`Generate ${count} MCQs`}));
    await screen.findByRole('heading',{name:'Exam opened'});
    expect(generated).toBe(count);
    expect(call).toHaveBeenCalledWith('/student/practice/sets/start',expect.objectContaining({body:expect.objectContaining({version_ids:ids})}));
    expect(screen.queryByText('Proposed answer · unverified')).not.toBeInTheDocument();
  });
  it('does not open a partial exam when any of the fifteen checks fails', async () => {
    roles=['student'];let generated=0;
    call.mockImplementation(async (path: string, options?: {body?:unknown}) => {
      if(path==='/generator/status'||path==='/verifier/status') return {...status,mode:'gemini'};
      if(path.endsWith('/index')) return {state:'ready'};
      if(path==='/generator/drafts'&&options?.body) return {...draft,id:`q-${++generated}`,mode:'gemini'};
      if(path.startsWith('/verifier/drafts/')) return {recommendation:'PASS',ai_executed:true};
      if(path.startsWith('/validation/drafts/')) return {technical_pass:!['q-15','q-16','q-17','q-18','q-19','q-20'].some(id => path.includes(`/${id}/`)), blockers:['Duplicate candidates found.']};
      return base(path);
    });mount();await screen.findByRole('heading',{name:'Create your exam'});
    fireEvent.change(screen.getByLabelText('Number of questions'),{target:{value:'15'}});
    fireEvent.change(screen.getByLabelText('Topic'),{target:{value:'Normalization'}});
    await userEvent.click(screen.getByRole('button',{name:'Generate 15 MCQs'}));
    expect(await screen.findByRole('alert')).toHaveTextContent('No smaller exam was started');
    expect(generated).toBe(20);
    expect(screen.getByRole('list', {name:'Questions needing repair'})).toHaveTextContent('Question 15: Duplicate candidates found.');
    expect(call.mock.calls.filter(([path])=>path==='/student/practice/sets/start')).toHaveLength(0);
    expect(screen.queryByText('Deterministic fixture explanation, not verified.')).not.toBeInTheDocument();
  });
  it.each(['GENERATOR_INSUFFICIENT_EVIDENCE', 'VERIFIER_TIMEOUT', 'VERIFIER_OVERLOADED'])('keeps %s visible after the automatic and manual workspace refresh', async (code) => {
    let refreshes = 0;
    call.mockImplementation(async (path: string, options?: { body?: unknown }) => {
      if (path === '/generator/status' || path === '/verifier/status') return { ...status, mode: 'gemini' };
      if (path.endsWith('/index')) return { state: 'ready' };
      if (path === '/generator/drafts' && options?.body) {
        if (code.startsWith('GENERATOR_')) throw new ApiError(422, code);
        return { ...draft, mode: 'gemini' };
      }
      if (path.startsWith('/verifier/drafts/')) throw new ApiError(503, code);
      if (path.includes('/drafts?')) refreshes++;
      return base(path);
    });
    mount(); await waitFor(()=>expect(screen.getByRole('button',{name:'Generate 10 MCQs'})).toBeEnabled());
    fireEvent.change(screen.getByLabelText('Draft topic'), { target: { value: 'Abstract' } });
    fireEvent.submit(screen.getByRole('form', { name: 'Create private draft' }));
    await screen.findByText(/Stopped at question 1 of 10/);
    await waitFor(() => expect(refreshes).toBeGreaterThanOrEqual(2));
    const message = code.startsWith('GENERATOR_') ? /specific subject/ : code === 'VERIFIER_OVERLOADED' ? /overloaded/ : /time limit/;
    expect(screen.getByRole('alert')).toHaveTextContent(message);
    await userEvent.click(screen.getByRole('button', { name: 'Refresh draft workspace' }));
    await waitFor(() => expect(refreshes).toBeGreaterThanOrEqual(3));
    expect(screen.getByRole('alert')).toHaveTextContent(message);
    if (code.startsWith('VERIFIER_')) expect(screen.getByRole('region', { name: 'Generated question set' })).toHaveTextContent('10 saved');
  });
  it.each([['ollama', 10], ['ollama', 30], ['gemini', 10]] as const)('runs %s with %s questions through bounded generation, verification and validation', async (mode, count) => {
    const steps: string[] = []; let generated = 0;
    call.mockImplementation(async (path: string, options?: { body?: { batch_index?: number }; method?: string }) => {
      if (path === '/generator/status' || path === '/verifier/status') return { ...status, mode };
      if (path.endsWith('/index')) { steps.push('index'); return { state: 'ready' }; }
      if (path === '/generator/drafts' && options?.body) { steps.push('generate'); expect(options.body.batch_index).toBe(generated++); return { ...draft, id: `question-${generated}`, mode }; }
      if (path.startsWith('/verifier/drafts/')) { steps.push('verify'); return { recommendation: 'PASS', ai_executed: true }; }
      if (path.startsWith('/validation/drafts/')) { steps.push('validate'); return { technical_pass: true }; }
      return base(path);
    }); mount();
    await waitFor(()=>expect(screen.getByRole('button',{name:'Generate 10 MCQs'})).toBeEnabled());
    fireEvent.change(screen.getByLabelText('Number of questions'), { target: { value: String(count) } });
    fireEvent.change(screen.getByLabelText('Draft topic'), { target: { value: 'normalization' } });
    fireEvent.submit(screen.getByRole('form', { name: 'Create private draft' }));
    await screen.findByText(`${count} drafts processed. Review the checks below; failed questions are not approved MCQs.`);
    expect(steps).toEqual(['index', ...Array(count).fill('generate'), ...(mode === 'gemini' ? [...Array(count).fill('verify'), ...Array(count).fill('validate')] : Array.from({ length: count }, () => ['verify', 'validate']).flat())]);
    expect(screen.getByRole('region', { name: 'Generated question set' })).toHaveTextContent(`${count} saved`);

  });
  it('resumes a failed verifier with the same key without regenerating the saved question', async () => {
    let generationCalls = 0; const reviewKeys: string[] = []; let failReview = true;
    call.mockImplementation(async (path: string, options?: { body?: { idempotency_key: string } }) => {
      if (path === '/generator/status' || path === '/verifier/status') return { ...status, mode: 'ollama' };
      if (path.endsWith('/index')) return { state: 'ready' };
      if (path === '/generator/drafts' && options?.body) return { ...draft, id: `q-${++generationCalls}`, mode: 'ollama' };
      if (path.startsWith('/verifier/drafts/')) { reviewKeys.push(options!.body!.idempotency_key); if (failReview) throw new ApiError(0, 'TIMEOUT'); return { recommendation: 'REJECT', ai_executed: true }; }
      if (path.startsWith('/validation/drafts/')) return { technical_pass: false };
      return base(path);
    }); mount(); await screen.findByText(/Local AI mode/);
    fireEvent.change(screen.getByLabelText('Draft topic'), { target: { value: 'normalization' } });
    fireEvent.submit(screen.getByRole('form', { name: 'Create private draft' }));
    await screen.findByText(/Stopped at question 1 of 10/); expect(generationCalls).toBe(10);
    failReview = false; await userEvent.click(screen.getByRole('button', { name: 'Generate 10 MCQs' }));
    await screen.findByText(/10 drafts processed/);
    expect(generationCalls).toBe(10); expect(reviewKeys[0]).toBe(reviewKeys[1]);
    expect(screen.getByRole('region', { name: 'Generated question set' })).toHaveTextContent('0 passed these checks');
  });
  it('does not offer placeholder batches as real MCQs', async () => {
    call.mockImplementation(async (path: string) => base(path)); mount();
    await screen.findByText('Test mode — no AI inference');
    expect(screen.getByRole('button', { name: 'Generate 10 MCQs' })).toBeDisabled();
    expect(screen.getByLabelText('Number of questions').querySelectorAll('option')).toHaveLength(21);
  });
  it('explains low memory while allowing PDF and count selection', async () => {
    call.mockImplementation(async (path: string) => path === '/generator/status'
      ? { ...status, mode: 'ollama', ready: false, error_code: 'GENERATOR_LOW_MEMORY', hardware: { available_ram_gib: 1.2 } } : base(path));
    mount();
    expect(await screen.findByText(/Free RAM: 1.2 GiB/)).toHaveTextContent('Readiness is checked again every 15 seconds');
    expect(screen.getByLabelText('Source document')).toBeEnabled();
    expect(screen.getByLabelText('Number of questions')).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Generate 10 MCQs' })).toBeDisabled();
  });
  it('labels test data, renders source content inertly and exposes no publication controls', async () => {
    call.mockImplementation(async (path: string) => base(path)); mount(); await submit();
    expect(await screen.findByText('Test draft — not AI-generated')).toBeInTheDocument();
    expect(screen.getByText('<script>source text</script>')).toBeInTheDocument();
    expect(document.querySelector('.draft-preview script')).toBeNull();
    expect(screen.getByText(/Proposed answer · unverified/)).toBeInTheDocument();
    expect(screen.getByText(/Test keyword selection/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /publish|approve|score/i })).not.toBeInTheDocument();
    expect(call).toHaveBeenCalledWith('/generator/drafts', expect.objectContaining({ body: expect.objectContaining({ material_ids: [mid], topic: 'normalization', idempotency_key: expect.any(String) }) }));
  });
  it('preserves idempotency on network retry and changes key after successful save', async () => {
    const keys: string[] = [];
    call.mockImplementation(async (path: string, options?: { body?: { idempotency_key: string } }) => {
      if (path === '/generator/drafts' && options?.body) { keys.push(options.body.idempotency_key); if (keys.length === 1) throw new ApiError(0, 'TIMEOUT'); }
      return base(path);
    }); mount(); await submit();
    expect(await screen.findByRole('alert')).toHaveTextContent('too long');
    await userEvent.click(screen.getByRole('button', { name: 'Create test draft' }));
    await screen.findByText('Test draft — not AI-generated'); expect(keys[0]).toBe(keys[1]);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Create test draft' })).toBeEnabled());
    await userEvent.click(screen.getByRole('button', { name: 'Create test draft' }));
    await waitFor(() => expect(keys).toHaveLength(3)); expect(keys[2]).not.toBe(keys[1]);
  });
  it('keeps hardware-blocked AI mode disabled without changing to mock automatically', async () => {
    call.mockImplementation(async (path: string) => path === '/generator/status' ? { ...status, mode: 'ollama', ready: false, error_code: 'GENERATOR_LOW_MEMORY' } : base(path)); mount();
    expect(await screen.findByRole('alert')).toHaveTextContent('Not enough free RAM');
    expect(screen.getByRole('button', { name: 'Generate 10 MCQs' })).toBeDisabled();
    expect(screen.queryByText('Test mode — no AI inference')).not.toBeInTheDocument();
    expect(call.mock.calls.filter(([path]) => path === '/generator/drafts')).toHaveLength(0);
  });
  it('opens private history and explains rejected source evidence', async () => {
    call.mockImplementation(async (path: string) => path.includes('/drafts?') ? { items: [draft], total: 1 } : base(path)); mount();
    await userEvent.click(await screen.findByRole('button', { name: 'Open test draft: normalization' }));
    expect(await screen.findByText('Quoted source evidence.')).toBeInTheDocument();
    expect(call).toHaveBeenCalledWith(`/generator/drafts/${id}`, expect.anything());
    call.mockImplementation(async (path: string, options?: { body?: unknown }) => { if (options?.body) throw new ApiError(422, 'GENERATOR_EVIDENCE_MISMATCH'); return base(path); });
    await submit(); expect(await screen.findByRole('alert')).toHaveTextContent('No draft was saved');
    expect(screen.queryByText('Quoted source evidence.')).not.toBeInTheDocument();
  });
  it('keeps new API routes same-origin and rejects malformed paths', async () => {
    const fetcher = vi.fn().mockImplementation(async () => new Response('{}', { status: 200 })); vi.stubGlobal('fetch', fetcher);
    await request('/generator/status', { token: 'fixture' });
    await request('/generator/batches/resume', {token:'fixture',body:{}});
    await request('/student/practice/sets/start', { token: 'fixture', body: { version_ids: [id], idempotency_key: mid } });
    expect(fetcher).toHaveBeenCalledWith('/api/v1/generator/status', expect.objectContaining({ credentials: 'omit', redirect: 'error' }));
    await expect(request('/generator/drafts?owner=other')).rejects.toThrow('Unsupported API path');
  });
});

