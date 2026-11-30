import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, request, type Role } from './api';
import { useAuth } from './auth';
import { ErrorNotice, PasswordField } from './ui';

type Challenge = { client_id: string; challenge_id: string; nonce: string };
type GoogleIdentity = {
  initialize(options: { client_id: string; nonce: string; callback: (result: { credential: string }) => void; auto_select: boolean }): void;
  renderButton(element: HTMLElement, options: { type: string; theme: string; size: string; text: string; width: number }): void;
};
declare global { interface Window { google?: { accounts: { id: GoogleIdentity } } } }
let loading: Promise<void> | undefined;
function loadGoogle() {
  if (window.google?.accounts.id) return Promise.resolve();
  if (!loading) loading = new Promise<void>((resolve, reject) => {
    const script = document.createElement('script'); script.src = 'https://accounts.google.com/gsi/client'; script.async = true;
    const timer = setTimeout(() => fail(), 12000);
    const fail = () => { clearTimeout(timer); script.remove(); loading = undefined; reject(new ApiError(503, 'GOOGLE_UNAVAILABLE')); };
    script.onload = () => { clearTimeout(timer); if (window.google?.accounts.id) resolve(); else fail(); };
    script.onerror = fail; document.head.appendChild(script);
  });
  return loading;
}

export function GoogleSignIn({ role, register, disabled, onBusy }: { role: Role; register: boolean; disabled: boolean; onBusy: (busy: boolean) => void }) {
  const auth = useAuth(); const latest = useRef({ auth, onBusy, disabled }); latest.current = { auth, onBusy, disabled };
  const host = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<unknown>(null); const [enabled, setEnabled] = useState<boolean | null>(null);
  const [ready, setReady] = useState(false); const [retry, setRetry] = useState(0); const [busy, setBusy] = useState(false);
  const [link, setLink] = useState<{ credential: string; challenge_id: string } | null>(null);
  const controller = useRef<AbortController | null>(null); const submitting = useRef(false);
  const refreshAt = useRef(0);
  const recovery = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [reconnecting, setReconnecting] = useState(false);
  function reconnect(delay = 5000) {
    if (recovery.current) clearTimeout(recovery.current);
    setReconnecting(true);
    recovery.current = setTimeout(() => { recovery.current = null; if (!submitting.current) setRetry(v => v + 1); else reconnect(delay); }, delay);
  }

  async function signIn(credential: string, challenge_id: string, signal: AbortSignal, password?: string) {
    if (signal.aborted || submitting.current) return;
    submitting.current = true; setBusy(true); latest.current.onBusy(true); setError(null);
    try { await latest.current.auth.googleLogin(credential, challenge_id, password, signal); }
    catch (err) {
      if (!signal.aborted) {
        setError(err);
        if (err instanceof ApiError && ['GOOGLE_PASSWORD_REQUIRED', 'GOOGLE_PASSWORD_INVALID'].includes(err.code)) setLink({ credential, challenge_id });
        else {
          setLink(null); setReady(false);
          if (err instanceof ApiError && err.code === 'GOOGLE_INVALID') reconnect(250);
          else if (err instanceof ApiError && (err.status === 0 || err.status >= 500)) reconnect();
        }
      }
    } finally {
      submitting.current = false;
      if (!signal.aborted) { setBusy(false); latest.current.onBusy(false); }
    }
  }

  useEffect(() => {
    const pending = new AbortController(); controller.current = pending;
    setReady(false); setLink(null); setError(null); setBusy(false); setReconnecting(false);
    async function setup() {
      try {
        const config = await request<{ enabled: boolean }>('/auth/google/config', { signal: pending.signal });
        if (pending.signal.aborted) return;
        setEnabled(config.enabled); if (!config.enabled) return;
        await loadGoogle(); if (pending.signal.aborted) return;
        const challenge = await request<Challenge>('/auth/google/challenge', { body: { role }, signal: pending.signal });
        if (pending.signal.aborted || !host.current) return;
        window.google!.accounts.id.initialize({ client_id: challenge.client_id, nonce: challenge.nonce, auto_select: false,
          callback: result => { if (!latest.current.disabled) void signIn(result.credential, challenge.challenge_id, pending.signal); } });
        host.current.replaceChildren();
        window.google!.accounts.id.renderButton(host.current, { type: 'standard', theme: 'outline', size: 'medium', text: 'continue_with', width: Math.min(360, host.current.clientWidth || 300) });
        refreshAt.current = Date.now() + 240000;
        setReady(true); setReconnecting(false);
      } catch (err) { if (!pending.signal.aborted) { setError(err); if (!(err instanceof ApiError) || err.status !== 429) reconnect(10000); } }
    }
    void setup();
    return () => { pending.abort(); if (recovery.current) clearTimeout(recovery.current); host.current?.replaceChildren(); latest.current.onBusy(false); };
  }, [role, register, retry]);

  useEffect(() => {
    function check() {
      if (document.visibilityState === 'hidden' || submitting.current || link) return;
      if ((refreshAt.current && Date.now() >= refreshAt.current) || (!ready && Boolean(error))) setRetry(v => v + 1);
    }
    const timer = setInterval(() => { if (ready) check(); }, 15000);
    window.addEventListener('online', check); window.addEventListener('focus', check);
    return () => { clearInterval(timer); window.removeEventListener('online', check); window.removeEventListener('focus', check); };
  }, [ready, error, link]);

  function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!link || !controller.current) return;
    const password = String(new FormData(event.currentTarget).get('googlePassword'));
    void signIn(link.credential, link.challenge_id, controller.current.signal, password);
  }
  return <section className="google-signin" aria-label="Google sign-in">
    {enabled === false && <p className="muted">Google sign-in will be available after setup.</p>}
    {enabled === null && !error && <p role="status">Loading sign-in options…</p>}
    <div ref={host} style={{ display: link || !ready ? 'none' : undefined, pointerEvents: disabled ? 'none' : undefined, opacity: disabled ? 0.6 : 1 }} inert={disabled} />
    {busy && <p role="status">Signing in…</p>}
    <ErrorNotice error={error} />
    {link && <form onSubmit={confirm} aria-label="Connect existing account"><fieldset disabled={busy}>
      <PasswordField label="Existing Adaptive MCQ password" name="googlePassword" autoComplete="current-password" required maxLength={128} />
      <button type="submit" className="btn primary">Connect Google and sign in</button>
      <button type="button" className="btn" onClick={() => setRetry(v => v + 1)}>Cancel</button>
    </fieldset></form>}
    {reconnecting && <p role="status">Reconnecting Google sign-in on this page…</p>}
    {!ready && !link && enabled !== false && <button className="btn" disabled={disabled} onClick={() => setRetry(v => v + 1)}>Continue with Google</button>}

  </section>;
}
