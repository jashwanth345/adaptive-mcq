import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { GoogleSignIn } from '../src/GoogleSignIn';
import { AuthProvider, useAuth } from '../src/auth';

let callback: (result: {credential: string}) => void;
const user = { id:'google-test', email:'student@example.com', display_name:'Google Student', roles:['student'], created_at:'2026-10-28T00:00:00Z' };
const response=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status});
beforeEach(()=>{
  vi.stubGlobal('google',{accounts:{id:{
    initialize:vi.fn((options)=>{ callback=options.callback; }),
    renderButton:vi.fn((host:HTMLElement)=>{ const button=document.createElement('button'); button.textContent='Sign in with Google'; button.onclick=()=>callback({credential:'google-test-token'}); host.appendChild(button); }),
  }}});
});
function Harness(){ const auth=useAuth(); return <><GoogleSignIn role="student" register={false} disabled={false} onBusy={()=>{}}/><output>{auth.user?.display_name ?? 'Signed out'}</output></>; }
function mockApi(link=false){
  const fetcher=vi.fn(async (url:string,init?:RequestInit)=>{
    if(url.endsWith('/config'))return response({enabled:true});
    if(url.endsWith('/challenge'))return response({client_id:'test-client',challenge_id:'test-challenge',nonce:'test-nonce'});
    const payload=JSON.parse(String(init?.body));
    if(link && !payload.password)return response({error:{code:'GOOGLE_PASSWORD_REQUIRED'}},409);
    return response({user,access_token:'local-session-token',expires_in:900,token_type:'bearer'});
  }); vi.stubGlobal('fetch',fetcher); return fetcher;
}
it('uses the nonce, posts the credential with browser cookies and opens a tab session',async()=>{
  const fetcher=mockApi(); const persist=vi.spyOn(Storage.prototype,'setItem');
  render(<AuthProvider><Harness/></AuthProvider>);
  fireEvent.click(await screen.findByText('Sign in with Google'));
  await screen.findByText('Google Student');
  expect(window.google!.accounts.id.initialize).toHaveBeenCalledWith(expect.objectContaining({nonce:'test-nonce',auto_select:false}));
  expect(window.google!.accounts.id.renderButton).toHaveBeenCalledWith(expect.any(HTMLElement),expect.objectContaining({size:'medium',text:'continue_with'}));
  expect(fetcher).toHaveBeenCalledWith('/api/v1/auth/google/login',expect.objectContaining({credentials:'same-origin',body:JSON.stringify({credential:'google-test-token',challenge_id:'test-challenge'})}));
  expect(persist).toHaveBeenCalledWith('adaptive-mcq.tab-session.v1', expect.any(String));
  expect(localStorage.length).toBe(0);
  expect(sessionStorage.getItem('adaptive-mcq.tab-session.v1')).not.toContain('google-test-token');
});
it('asks for the existing local password before linking an account',async()=>{
  const fetcher=mockApi(true); render(<AuthProvider><Harness/></AuthProvider>);
  fireEvent.click(await screen.findByText('Sign in with Google'));
  const password=await screen.findByLabelText('Existing Adaptive MCQ password');
  expect(screen.getByText('Signed out')).toBeVisible();
  fireEvent.change(password,{target:{value:'existing-password'}});
  fireEvent.submit(screen.getByRole('form',{name:'Connect existing account'}));
  await screen.findByText('Google Student');
  expect(fetcher).toHaveBeenLastCalledWith('/api/v1/auth/google/login',expect.objectContaining({body:JSON.stringify({credential:'google-test-token',challenge_id:'test-challenge',password:'existing-password'})}));
});
it('ignores a Google callback after leaving the page',async()=>{
  const fetcher=mockApi(); const view=render(<AuthProvider><Harness/></AuthProvider>);
  await screen.findByText('Sign in with Google'); view.unmount();
  await act(async()=>callback({credential:'late-token'}));
  expect(fetcher.mock.calls.filter(([url])=>url.endsWith('/login'))).toHaveLength(0);
});
it('does not load Google or create a challenge before configuration',async()=>{
  const fetcher=vi.fn(async()=>response({enabled:false})); vi.stubGlobal('fetch',fetcher);
  render(<AuthProvider><Harness/></AuthProvider>);
  await screen.findByText(/available after setup/);
  expect(window.google!.accounts.id.initialize).not.toHaveBeenCalled();
  expect(fetcher).toHaveBeenCalledTimes(1);
});
it('starts Google teacher signup without a photo or invitation', async () => {
  const fetcher=mockApi();
  render(<AuthProvider><GoogleSignIn role="teacher" register disabled={false} onBusy={()=>{}} /></AuthProvider>);
  fireEvent.click(await screen.findByText('Sign in with Google'));
  await act(async()=>{});
  expect(fetcher).toHaveBeenCalledWith('/api/v1/auth/google/login', expect.objectContaining({body:JSON.stringify({credential:'google-test-token',challenge_id:'test-challenge'})}));
});
it('recovers from an expired challenge on this page', async () => {
  const fetcher=vi.fn(async(url:string)=>url.endsWith('/config')?response({enabled:true}):url.endsWith('/challenge')?response({client_id:'client',challenge_id:'challenge',nonce:'nonce'}):response({error:{code:'GOOGLE_INVALID'}},401));
  vi.stubGlobal('fetch',fetcher); render(<AuthProvider><Harness/></AuthProvider>);
  fireEvent.click(await screen.findByText('Sign in with Google'));
  await screen.findByText('Reconnecting Google sign-in on this page…');
  await waitFor(()=>expect(fetcher.mock.calls.filter(([url])=>url.endsWith('/challenge')).length).toBe(2));
  expect(screen.getByText('Sign in with Google')).toBeVisible();
});
it('keeps a Google option visible and reconnects when the service comes back', async () => {
  let offline=true;
  const fetcher=vi.fn(async(url:string)=>{
    if(offline) throw new TypeError('offline');
    return url.endsWith('/config')?response({enabled:true}):response({client_id:'client',challenge_id:'challenge',nonce:'nonce'});
  });
  vi.stubGlobal('fetch',fetcher); render(<AuthProvider><Harness/></AuthProvider>);
  await screen.findByRole('alert');
  expect(screen.getByRole('button',{name:'Continue with Google'})).toBeVisible();
  offline=false; fireEvent(window,new Event('online'));
  expect(await screen.findByText('Sign in with Google')).toBeVisible();
});
it('refreshes an idle challenge before its five-minute expiry', async () => {
  const fetcher=mockApi(); render(<AuthProvider><Harness/></AuthProvider>);
  await screen.findByText('Sign in with Google');
  const later=Date.now()+241000;
  vi.spyOn(Date,'now').mockReturnValue(later);
  fireEvent(window,new Event('focus'));
  await waitFor(()=>expect(fetcher.mock.calls.filter(([url])=>url.endsWith('/challenge'))).toHaveLength(2));
  expect(screen.getByText('Sign in with Google')).toBeVisible();
});
