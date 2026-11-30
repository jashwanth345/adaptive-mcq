import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { request } from './api';
import { Brand, ErrorNotice, Field, PasswordField } from './ui';

export function PasswordRecovery({ reset = false }: { reset?: boolean }) {
  const location = useLocation();
  const role = location.state?.authRole;
  const signInPath = role === 'teacher' || role === 'student' ? `/${role}/login` : '/login';
  // The token stays out of query strings, server access logs and persisted browser storage.
  const [token] = useState(() => reset ? new URLSearchParams(window.location.hash.slice(1)).get('token') ?? '' : '');
  const [busy, setBusy] = useState(false); const [done, setDone] = useState(false);
  const [error, setError] = useState<unknown>(null); const [mismatch, setMismatch] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => {
    if (reset && window.location.hash) window.history.replaceState(null, '', window.location.pathname);
    return () => pending.current?.abort();
  }, [reset]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (busy) return;
    const data = new FormData(event.currentTarget); setError(null); setMismatch(false);
    if (reset && data.get('password') !== data.get('confirm')) { setMismatch(true); return; }
    const controller = new AbortController(); pending.current = controller; setBusy(true);
    try {
      await request(reset ? '/auth/reset-password' : '/auth/forgot-password', {
        body: reset ? { token, new_password: String(data.get('password')) } : { email: String(data.get('email')).trim() },
        signal: controller.signal,
      });
      if (!controller.signal.aborted) setDone(true);
    } catch (err) { if (!controller.signal.aborted) setError(err); }
    finally { if (!controller.signal.aborted) setBusy(false); }
  }
  return <main id="main" className="recovery-layout"><div className="auth-card"><Brand />
    <h1 tabIndex={-1}>{done ? reset ? 'Password updated' : 'Check your email' : reset ? 'Set a new password' : 'Forgot password?'}</h1>
    {done ? <div role="status" className="notice success">{reset
      ? 'Your password has been changed and previous sessions have been signed out. Sign in with your new password.'
      : 'If an active account matches that email, a reset link will arrive shortly. Check your spam folder too. The link expires in 15 minutes.'}</div>
      : reset && !token ? <p className="notice error" role="alert">Open the complete reset link from your email, or request a new link.</p>
      : <><p className="lead">{reset ? 'Choose a password with 12–128 characters.' : 'Enter your account email. We’ll send you a link to reset your password.'}</p>
        <ErrorNotice error={error} />{mismatch && <p role="alert" className="notice error">The passwords do not match.</p>}
        <form aria-label={reset ? 'Reset password' : 'Request password reset'} onSubmit={submit}><fieldset disabled={busy}>
          {reset ? <><PasswordField label="New password" name="password" autoComplete="new-password" required minLength={12} maxLength={128} />
            <PasswordField label="Confirm new password" name="confirm" autoComplete="new-password" required minLength={12} maxLength={128} /></>
            : <Field label="Email address" name="email" type="email" autoComplete="email" required maxLength={254} placeholder="you@example.com" />}
          <button className="btn primary full" type="submit" aria-busy={busy}>{busy ? 'Please wait…' : reset ? 'Save new password' : 'Send reset link'}</button>
        </fieldset></form></>}
    {reset && !done && <p className="switch-auth"><Link to="/forgot-password" state={location.state}>Request a new reset link</Link></p>}
    <p className="switch-auth"><Link to={signInPath} state={location.state}>Back to sign in</Link></p>
  </div></main>;
}
