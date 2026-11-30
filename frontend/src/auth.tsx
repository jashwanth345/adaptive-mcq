import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { ApiError, request, type Login, type User, type RequestOptions } from './api';

interface SavedSession { token: string; expiresAt: number }
interface Session extends SavedSession { user: User }
const STORAGE_KEY = 'adaptive-mcq.tab-session.v1';
function readSession(): SavedSession | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? 'null');
    if (saved && typeof saved.token === 'string' && saved.token.length > 0 && saved.token.length <= 4096
        && typeof saved.expiresAt === 'number' && Number.isFinite(saved.expiresAt) && saved.expiresAt > Date.now()) {
      return { token: saved.token, expiresAt: saved.expiresAt };
    }
    sessionStorage.removeItem(STORAGE_KEY);
  } catch { /* Storage can be unavailable in restricted browsers. */ }
  return null;
}
function remember(session: SavedSession | null): boolean {
  try {
    if (session) sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ token: session.token, expiresAt: session.expiresAt }));
    else sessionStorage.removeItem(STORAGE_KEY);
    return true;
  } catch { return false; }
}
interface AuthValue {
  user: User | null; notice: string; warning: string;
  login(email: string, password: string, signal?: AbortSignal): Promise<void>;
  googleLogin(credential: string, challenge_id: string, password?: string, signal?: AbortSignal): Promise<void>;
  logout(all?: boolean): Promise<void>;
  changePassword(current: string, next: string): Promise<void>;
  refresh(): Promise<void>;
  clearNotice(): void;
  authenticated<T>(path: string, options?: Omit<RequestOptions, 'token'>): Promise<T>;
}
const AuthContext = createContext<AuthValue | null>(null);
export function AuthProvider({ children }: { children: ReactNode }) {
  const [saved] = useState(readSession);
  const [restoring, setRestoring] = useState(Boolean(saved));
  const [restoreAttempt, setRestoreAttempt] = useState(0);
  const [session, setSession] = useState<Session | null>(null);
  const current = useRef<Session | null>(null);
  // A login/logout changes generation. Token renewal must NOT cancel exam requests.
  const generation = useRef(0);
  const mounted = useRef(true);
  const renewal = useRef<Promise<Session> | null>(null);
  const [notice, setNotice] = useState('');
  const [warning, setWarning] = useState('');
  const save = useCallback((next: Session) => {
    current.current = next; setSession(next);
    setWarning(remember(next) ? '' : 'Your browser blocks tab storage. Refreshing this page will require signing in again.');
  }, []);
  const clear = useCallback((message: string) => {
    generation.current++; current.current = null; renewal.current = null;
    remember(null); setSession(null); setRestoring(false); setWarning(''); setNotice(message);
  }, []);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; generation.current++; };
  }, []);

  // Trust the server's identity and roles, never identity copied from browser storage.
  useEffect(() => {
    if (!saved || !restoring) return;
    const controller = new AbortController();
    const version = generation.current;
    setWarning('');
    void (async () => {
      try {
        if (saved.expiresAt <= Date.now()) throw new ApiError(401, 'SESSION_ENDED');
        const user = await request<User>('/auth/me', { token: saved.token, signal: controller.signal });
        if (controller.signal.aborted || generation.current !== version) return;
        save({ ...saved, user }); setRestoring(false);
      } catch (error) {
        if (controller.signal.aborted || generation.current !== version) return;
        if (error instanceof ApiError && error.status === 401) clear('Your session has ended. Please sign in again.');
        else setWarning('Cannot reconnect yet. Start the project or check your connection, then retry.');
      }
    })();
    return () => controller.abort();
  }, [saved, restoring, restoreAttempt, save, clear]);

  useEffect(() => {
    if (!restoring || !warning) return;
    const timer = setTimeout(() => setRestoreAttempt(n => n + 1), 5000);
    return () => clearTimeout(timer);
  }, [restoring, warning, restoreAttempt]);

  const renew = useCallback(async (): Promise<Session> => {
    if (renewal.current) return renewal.current;
    const active = current.current;
    const version = generation.current;
    if (!active || Date.now() >= active.expiresAt) {
      clear('Your session has expired. Please sign in again.');
      throw new ApiError(401, 'SESSION_ENDED');
    }
    const flight = (async () => {
      try {
        const data = await request<Login>('/auth/renew', { token: active.token, method: 'POST' });
        if (!mounted.current || version !== generation.current) throw new DOMException('Session changed', 'AbortError');
        const next = { token: data.access_token, user: data.user, expiresAt: Date.now() + data.expires_in * 1000 };
        save(next); return next;
      } catch (error) {
        if (mounted.current && version === generation.current) {
          if (error instanceof ApiError && error.status === 401) clear('Your session has ended. Please sign in again.');
          else setWarning('Connection interrupted. Your session will reconnect automatically while it is still valid.');
        }
        throw error;
      }
    })();
    renewal.current = flight;
    try { return await flight; }
    finally { if (renewal.current === flight) renewal.current = null; }
  }, [clear, save]);

  const activeSession = useCallback(async () => {
    const active = current.current;
    if (!active || Date.now() >= active.expiresAt) {
      clear('Your session has expired. Please sign in again.');
      throw new ApiError(401, 'SESSION_ENDED');
    }
    if (active.expiresAt - Date.now() > 90_000) return active;
    try { return await renew(); }
    catch (error) {
      // A temporary renewal failure must not discard a still-valid session.
      if (current.current && current.current.expiresAt > Date.now() && error instanceof ApiError && error.status !== 401) return current.current;
      throw error;
    }
  }, [clear, renew]);

  const refresh = useCallback(async () => {
    if (!current.current) return;
    const version = generation.current;
    try {
      const active = await activeSession();
      const user = await request<User>('/auth/me', { token: active.token });
      if (!mounted.current || version !== generation.current || !current.current) return;
      save({ ...current.current, user });
    } catch (error) {
      if (!mounted.current || version !== generation.current) return;
      if (error instanceof ApiError && error.status === 401) clear('Your session has ended. Please sign in again.');
      else setWarning('We could not reconnect to your account. Check the local service and retry.');
    }
  }, [activeSession, clear, save]);

  const authenticated = useCallback(async <T,>(path: string, options: Omit<RequestOptions, 'token'> = {}): Promise<T> => {
    const version = generation.current;
    const active = await activeSession();
    if (version !== generation.current) throw new DOMException('Session changed', 'AbortError');
    try {
      const data = await request<T>(path, { ...options, token: active.token });
      if (!mounted.current || generation.current !== version) throw new DOMException('Session changed', 'AbortError');
      return data;
    } catch (error) {
      if (mounted.current && generation.current === version && error instanceof ApiError) {
        if (error.status === 401) {
          if (current.current?.token === active.token) clear('Your session has ended. Please sign in again.');
          else await refresh();
        }
        if (error.status === 403) await refresh();
      }
      throw error;
    }
  }, [activeSession, clear, refresh]);

  useEffect(() => {
    if (!session) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      if (stopped) return;
      try { await renew(); }
      catch { if (!stopped) timer = setTimeout(() => void tick(), 30_000); }
    };
    // Renew well before the 15-minute expiry, including during long AI operations.
    timer = setTimeout(() => void tick(), Math.max(0, (session.expiresAt - Date.now()) * 0.65));
    const expiry = setTimeout(() => {
      if (current.current && Date.now() >= current.current.expiresAt) clear('Your session has expired. Please sign in again.');
    }, Math.max(0, session.expiresAt - Date.now()));
    return () => { stopped = true; clearTimeout(timer); clearTimeout(expiry); };
  }, [session?.token, session?.expiresAt, renew, clear]);

  useEffect(() => {
    const focus = () => { if (document.visibilityState === 'visible') void refresh(); };
    window.addEventListener('focus', focus); window.addEventListener('online', focus);
    document.addEventListener('visibilitychange', focus);
    return () => {
      window.removeEventListener('focus', focus); window.removeEventListener('online', focus);
      document.removeEventListener('visibilitychange', focus);
    };
  }, [refresh]);

  const acceptLogin = (data: Login) => {
    save({ token: data.access_token, user: data.user, expiresAt: Date.now() + data.expires_in * 1000 });
    setNotice('');
  };
  const login = async (email: string, password: string, signal?: AbortSignal) => {
    const version = ++generation.current;
    const data = await request<Login>('/auth/login', { body: { email: email.trim(), password }, signal });
    if (!mounted.current || version !== generation.current || signal?.aborted) return;
    acceptLogin(data);
  };
  const googleLogin = async (credential: string, challenge_id: string, password?: string, signal?: AbortSignal) => {
    const version = ++generation.current;
    const data = await request<Login>('/auth/google/login', { body: { credential, challenge_id, ...(password ? { password } : {}) }, signal });
    if (!mounted.current || version !== generation.current || signal?.aborted) return;
    acceptLogin(data);
  };
  const logout = async (all = false) => {
    if (!current.current) return;
    const version = generation.current;
    try {
      const active = await activeSession();
      await request<void>(all ? '/auth/logout-all' : '/auth/logout', { token: active.token, method: 'POST' });
      if (mounted.current && generation.current === version) clear(all ? 'All sessions have been signed out.' : 'You have been signed out.');
    } catch (error) {
      if (generation.current !== version) return;
      if (error instanceof ApiError && error.status === 401) clear('Your session has ended. Please sign in again.');
      else throw error;
    }
  };
  const changePassword = async (oldPassword: string, newPassword: string) => {
    if (!current.current) return;
    const version = generation.current;
    try {
      const active = await activeSession();
      await request<void>('/auth/change-password', { token: active.token, body: { current_password: oldPassword, new_password: newPassword } });
      if (mounted.current && generation.current === version) clear('Password updated. All sessions have ended. Sign in with your new password.');
    } catch (error) {
      if (generation.current !== version) return;
      if (error instanceof ApiError && error.status === 401) await refresh();
      throw error;
    }
  };
  if (restoring) return <main className="standalone" aria-busy={!warning}><h1>Restoring your session</h1>{warning ? <><p role="alert">{warning}</p><button className="btn primary" onClick={() => setRestoreAttempt(value => value + 1)}>Retry connection</button><button className="btn secondary" onClick={() => clear('Sign in to continue.')}>Return to sign in</button></> : <p>Reconnecting to your account…</p>}</main>;
  return <AuthContext.Provider value={{ user: session?.user ?? null, notice, warning, login, googleLogin, logout, changePassword, refresh, authenticated, clearNotice: () => setNotice('') }}>{children}</AuthContext.Provider>;
}
export function useAuth() {
  const value = useContext(AuthContext);
  if (!value) throw new Error('AuthProvider is required');
  return value;
}
