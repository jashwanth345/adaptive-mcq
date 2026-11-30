import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { AuthProvider, useAuth } from '../src/auth';

const key = 'adaptive-mcq.tab-session.v1';
const user = { id: 'student', email: 'student@example.com', display_name: 'Learner', roles: ['student'], created_at: '2026-10-30T00:00:00Z' };
const json = (body: unknown, status = 200) => new Response(body === undefined ? null : JSON.stringify(body), { status });
const session = (token = 'first-token') => ({ access_token: token, expires_in: 900, user });
function Harness() {
  const auth = useAuth();
  return <><output>{auth.user?.email ?? 'Signed out'}</output><p>{auth.warning}</p>
    <button onClick={() => void auth.login(user.email, 'fixture-password')}>Login</button>
    <button onClick={() => void auth.logout()}>Logout</button>
    <button onClick={() => void auth.authenticated('/health/ready').then(() => { document.title = 'Request completed'; }).catch(() => { document.title = 'Request rejected'; })}>Load</button></>;
}
const mount = () => render(<AuthProvider><Harness /></AuthProvider>);
it('restores on reload using server identity and signs out when tab storage is absent', async () => {
  const fetcher = vi.fn(async (url: string) => json(url.endsWith('/me') ? user : session()));
  vi.stubGlobal('fetch', fetcher);
  const first = mount(); fireEvent.click(screen.getByText('Login')); await screen.findByText(user.email);
  expect(JSON.parse(sessionStorage.getItem(key)!)).toEqual({ token: 'first-token', expiresAt: expect.any(Number) });
  expect(localStorage.length).toBe(0);
  first.unmount();
  const reloaded = mount(); expect(screen.getByText('Restoring your session')).toBeVisible();
  await screen.findByText(user.email);
  expect(fetcher).toHaveBeenLastCalledWith('/api/v1/auth/me', expect.objectContaining({ headers: { Authorization: 'Bearer first-token' } }));
  reloaded.unmount(); sessionStorage.clear(); mount();
  expect(screen.getByText('Signed out')).toBeVisible();
});
it('rejects expired and revoked restored sessions', async () => {
  sessionStorage.setItem(key, JSON.stringify({ token: 'expired', expiresAt: Date.now() - 1 }));
  const fetcher = vi.fn(async () => json({}, 401)); vi.stubGlobal('fetch', fetcher);
  const first = mount(); expect(screen.getByText('Signed out')).toBeVisible(); expect(fetcher).not.toHaveBeenCalled();
  first.unmount(); sessionStorage.setItem(key, JSON.stringify({ token: 'revoked', expiresAt: Date.now() + 900_000 }));
  mount(); await screen.findByText('Signed out'); expect(sessionStorage.getItem(key)).toBeNull();
});
it('keeps restored credentials on temporary outage and retries instead of logging out', async () => {
  sessionStorage.setItem(key, JSON.stringify({ token: 'saved', expiresAt: Date.now() + 900_000 }));
  const fetcher = vi.fn().mockResolvedValueOnce(json({}, 503)).mockResolvedValueOnce(json(user));
  vi.stubGlobal('fetch', fetcher); mount();
  fireEvent.click(await screen.findByText('Retry connection'));
  await screen.findByText(user.email); expect(sessionStorage.getItem(key)).toContain('saved');
});
it('renews repeatedly past the original expiry without cancelling an in-flight request', async () => {
  vi.useFakeTimers(); document.title = '';
  let complete!: (response: Response) => void;
  let renewalCount = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('/renew')) return json(session(`renewed-${++renewalCount}`));
    if (url.endsWith('/ready')) return new Promise<Response>(resolve => { complete = resolve; });
    return json(session());
  }));
  mount(); fireEvent.click(screen.getByText('Login')); await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  fireEvent.click(screen.getByText('Load')); await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  for (let minute = 0; minute < 35; minute++) await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(renewalCount).toBeGreaterThanOrEqual(3); expect(screen.getByText(user.email)).toBeVisible();
  await act(async () => { complete(json({ status: 'ready' })); });
  expect(document.title).toBe('Request completed');
});
it('does not restore a session from a late renewal after logout', async () => {
  vi.useFakeTimers(); let complete!: (response: Response) => void;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('/renew')) return new Promise<Response>(resolve => { complete = resolve; });
    if (url.endsWith('/logout')) return json(undefined, 204);
    return json(session());
  }));
  mount(); fireEvent.click(screen.getByText('Login')); await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  await act(async () => { await vi.advanceTimersByTimeAsync(600_000); });
  fireEvent.click(screen.getByText('Logout')); await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(screen.getByText('Signed out')).toBeVisible();
  await act(async () => { complete(json(session('late'))); });
  expect(screen.getByText('Signed out')).toBeVisible(); expect(sessionStorage.getItem(key)).toBeNull();
});
it('can sign in when browser storage is blocked', async () => {
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('Blocked', 'SecurityError'); });
  vi.stubGlobal('fetch', vi.fn(async () => json(session()))); mount(); fireEvent.click(screen.getByText('Login'));
  await screen.findByText(user.email); await waitFor(() => expect(screen.getByText(/browser blocks tab storage/)).toBeVisible());
});

