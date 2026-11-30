import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import { PasswordRecovery } from '../src/PasswordRecovery';
import { App } from '../src/App';
import { AuthProvider } from '../src/auth';

vi.mock('../src/GoogleSignIn',()=>({GoogleSignIn:()=> <button>Continue with Google</button>}));
beforeEach(()=>{window.history.replaceState(null,'','/');});
it.each(['/student/login','/student/signup','/teacher/login','/teacher/signup'])('places Google after the password form at %s',path=>{
  render(<MemoryRouter initialEntries={[path]}><AuthProvider><App/></AuthProvider></MemoryRouter>);
  const form=screen.getByRole('form'); const google=screen.getByRole('button',{name:'Continue with Google'});
  expect(form.compareDocumentPosition(google)&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  if(path.endsWith('/login')) expect(screen.getByRole('link',{name:'Forgot password?'})).toHaveAttribute('href','/forgot-password');
});
it('requests recovery without claiming the account exists',async()=>{
  const fetcher=vi.fn(async()=>new Response(JSON.stringify({status:'accepted'}),{status:202})); vi.stubGlobal('fetch',fetcher);
  render(<MemoryRouter><PasswordRecovery/></MemoryRouter>);
  fireEvent.change(screen.getByLabelText('Email address'),{target:{value:'learner@example.com'}});
  fireEvent.submit(screen.getByRole('form'));
  expect(await screen.findByRole('status')).toHaveTextContent('If an active account matches');
  expect(fetcher).toHaveBeenCalledWith('/api/v1/auth/forgot-password',expect.objectContaining({body:JSON.stringify({email:'learner@example.com'})}));
});
it('keeps the token out of address/storage and submits matching passwords',async()=>{
  const token='a'.repeat(43); window.history.replaceState(null,'','/reset-password#token='+token);
  const fetcher=vi.fn(async()=>new Response(null,{status:204})); vi.stubGlobal('fetch',fetcher);
  const storage=vi.spyOn(Storage.prototype,'setItem');
  render(<MemoryRouter><PasswordRecovery reset/></MemoryRouter>);
  expect(window.location.hash).toBe('');
  fireEvent.change(screen.getByLabelText('New password'),{target:{value:'new-secure-password'}});
  fireEvent.change(screen.getByLabelText('Confirm new password'),{target:{value:'different-password'}});
  fireEvent.submit(screen.getByRole('form'));
  expect(screen.getByRole('alert')).toHaveTextContent('do not match'); expect(fetcher).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('Confirm new password'),{target:{value:'new-secure-password'}});
  fireEvent.submit(screen.getByRole('form'));
  expect(await screen.findByRole('status')).toHaveTextContent('previous sessions');
  expect(fetcher).toHaveBeenCalledWith('/api/v1/auth/reset-password',expect.objectContaining({body:JSON.stringify({token,new_password:'new-secure-password'})}));
  expect(storage).not.toHaveBeenCalled();
});
it('requires a reset link before showing password fields',()=>{
  render(<MemoryRouter><PasswordRecovery reset/></MemoryRouter>);
  expect(screen.getByRole('alert')).toHaveTextContent('complete reset link');
  expect(screen.queryByRole('form')).not.toBeInTheDocument();
});
it('explains unavailable email configuration',async()=>{
  vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify({error:{code:'RECOVERY_UNAVAILABLE'}}),{status:503})));
  render(<MemoryRouter><PasswordRecovery/></MemoryRouter>);
  fireEvent.change(screen.getByLabelText('Email address'),{target:{value:'learner@example.com'}});fireEvent.submit(screen.getByRole('form'));
  expect(await screen.findByRole('alert')).toHaveTextContent('Email recovery is not available yet');
});

