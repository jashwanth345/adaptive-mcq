import { StrictMode } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { AuthProvider } from '../src/auth';
import { inviteCode } from '../src/assessments/invites';

vi.mock('../src/GoogleSignIn', () => ({ GoogleSignIn: () => null }));
const code = 'MCQ-1234-5678-ABCD-EF01-2345';
const student = { id: 'student-fixture', email: 'student@example.com', display_name: 'Student Fixture', roles: ['student'], created_at: '2026-10-01' };
const admission = { id: '11111111-1111-4111-8111-111111111111', title: 'Class test', question_count: 15, available: true, time_limit_seconds: 1800, max_attempts: 1, randomize_questions: false, randomize_options: false, release_policy: 'after_submit' };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
let joined = false;
let reject = false;
const fetcher = vi.fn(async (url: string, _options?: RequestInit) => {
  if (url.endsWith('/auth/login')) return json({ access_token: 'fixture-token', token_type: 'bearer', expires_in: 900, user: student });
  if (url.endsWith('/auth/register')) return json(student, 201);
  if (url.endsWith('/auth/me')) return json(student);
  if (url.endsWith('/assessments/join')) { if (reject) return json({ error: { code: 'ASSESSMENT_UNAVAILABLE' } }, 404); joined = true; return json(admission); }
  if (url.includes('/student/assessments?')) return json({ items: joined ? [admission] : [], total: joined ? 1 : 0 });
  return json({});
});
function Location() { const location = useLocation(); return <output data-testid="location">{location.pathname + location.hash}</output>; }
function mount(path = `/join-assessment#invite=${code}`) {
  return render(<StrictMode><MemoryRouter initialEntries={[path]}><AuthProvider><App /><Location /></AuthProvider></MemoryRouter></StrictMode>);
}
async function login() {
  fireEvent.change(await screen.findByLabelText('Email address'), { target: { value: student.email } });
  fireEvent.change(screen.getByLabelText('Password', { exact: true }), { target: { value: 'Fixture password 42!' } });
  await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
}
beforeEach(() => { joined = false; reject = false; fetcher.mockClear(); vi.stubGlobal('fetch', fetcher); });

describe('shared assessment invitation', () => {
  it('returns through login, enrolls once and waits for the student to start the timer', async () => {
    mount();
    expect(await screen.findByRole('heading', { name: 'Student sign in' })).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent('/login');
    expect(fetcher.mock.calls.some(([url]) => url.endsWith('/assessments/join'))).toBe(false);
    await login();
    expect(await screen.findByText('You joined Class test. Open it below when you are ready.')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Start or resume assessment' })).toBeInTheDocument();
    expect(fetcher.mock.calls.filter(([url]) => url.endsWith('/assessments/join'))).toHaveLength(1);
    expect(fetcher).toHaveBeenCalledWith('/api/v1/student/assessments/join', expect.objectContaining({ body: JSON.stringify({ code }), method: 'POST' }));
    expect(fetcher.mock.calls.every(([url]) => !url.includes(code) && !url.endsWith('/attempts'))).toBe(true);
    expect(screen.getByTestId('location')).toHaveTextContent(/^\/join-assessment$/);
  });

  it('keeps the invitation across student registration and subsequent sign-in', async () => {
    mount();
    await userEvent.click(await screen.findByRole('link', { name: 'Create student account' }));
    fireEvent.change(screen.getByLabelText('Full name'), { target: { value: student.display_name } });
    fireEvent.change(screen.getByLabelText('Email address'), { target: { value: student.email } });
    fireEvent.change(screen.getByLabelText('Password', { exact: true }), { target: { value: 'Fixture password 42!' } });
    fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: 'Fixture password 42!' } });
    await userEvent.click(screen.getByRole('button', { name: 'Create student account' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Continue to sign in' }));
    await login();
    expect(await screen.findByText('You joined Class test. Open it below when you are ready.')).toBeInTheDocument();
  });

  it('auto-joins an already signed-in student and allows explicit retry of an expired or unavailable link', async () => {
    sessionStorage.setItem('adaptive-mcq.tab-session.v1', JSON.stringify({ token: 'fixture-token', expiresAt: Date.now() + 900000 }));
    reject = true; mount();
    expect(await screen.findByRole('alert')).toHaveTextContent('Check the code');
    expect(screen.getByLabelText('Reference code')).toHaveValue(code);
    expect(fetcher.mock.calls.filter(([url]) => url.endsWith('/assessments/join'))).toHaveLength(1);
    reject = false;
    await userEvent.click(screen.getByRole('button', { name: 'Join assessment' }));
    expect(await screen.findByText('You joined Class test. Open it below when you are ready.')).toBeInTheDocument();
  });

  it('ignores external redirects and malformed invitation data', () => {
    expect(inviteCode('#invite=https://example.com')).toBe('');
    expect(inviteCode('', { assessmentInvite: 123, from: 'https://example.com' })).toBe('');
    expect(inviteCode('#invite=' + code.toLowerCase())).toBe(code);
  });
});
