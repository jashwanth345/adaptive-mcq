import { Component, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, Navigate, NavLink, Outlet, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom';
import { request, type Role } from './api';
import { useAuth } from './auth';
import { PasswordRecovery } from './PasswordRecovery';
import { GoogleSignIn } from './GoogleSignIn';
import './AuthEntry.css';
import { teacherInvite } from './TeacherSignup';
import { Badge, Brand, ErrorNotice, Field, Icon, PasswordField } from './ui';
import { TeacherDashboard } from './teacher/TeacherDashboard';
import { StudentDashboard } from './student/StudentDashboard';
import { Materials } from './materials/Materials';
import { Drafts } from './generator/Drafts';
import { Attempt } from './attempts/Attempt';
import { FeedbackHistory, FeedbackQueue, FeedbackDetail } from './feedback/Feedback';
import { Learning } from './attempts/Learning';
import { inviteCode } from './assessments/invites';
import { TeacherAssessments, JoinAssessment } from './assessments/Assessments';
import { TeacherReview } from './teacher/TeacherReview';
import { Analytics } from './analytics/Analytics';
import { Evaluation } from './evaluation/Evaluation';
import { Landing } from './Landing';

function RouteFocus() {
  const { pathname } = useLocation();
  useEffect(() => {
    const heading = document.querySelector<HTMLHeadingElement>('h1');
    heading?.focus();
    document.title = `${heading?.textContent ?? 'Workspace'} · Adaptive MCQ`;
  }, [pathname]);
  return null;
}
class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    return this.state.failed ? <main className="standalone"><Brand /><h1>Let’s try that again</h1><p>The page could not be displayed. Reload to start a fresh session.</p><button className="btn primary" onClick={() => window.location.reload()}>Reload page</button></main> : this.props.children;
  }
}
export function App() {
  return <ErrorBoundary><a className="skip-link" href="#main">Skip to content</a><Routes>
    <Route path="/" element={<Landing />} />
    <Route path="/forgot-password" element={<PasswordRecovery key="forgot" />} /><Route path="/reset-password" element={<PasswordRecovery key="reset" reset />} />
    <Route path="/login" element={<AuthEntry />} /><Route path="/register" element={<AuthEntry register />} />
    <Route path="/student/login" element={<AuthPage key="student-login" role="student" />} />
    <Route path="/student/signup" element={<AuthPage key="student-signup" role="student" register />} />
    <Route path="/teacher/login" element={<AuthPage key="teacher-login" role="teacher" />} />
    <Route path="/teacher/signup" element={<AuthPage key="teacher-signup" role="teacher" register />} />
    <Route element={<RequireAuth />}><Route element={<Shell />}>
      <Route path="/workspace" element={<WorkspaceRedirect />} />
      <Route path="/workspace/:role" element={<Workspace />} />
      <Route path="/account" element={<Account />} />
      <Route path="/materials" element={<Materials />} />
      <Route path="/drafts" element={<Drafts />} />
      <Route path="/teacher-review" element={<TeacherReview />} />
      <Route path="/assessments" element={<TeacherAssessments />} />
      <Route path="/join-assessment" element={<JoinAssessment />} />
      <Route path="/attempts/:attemptId" element={<Attempt />} />
      <Route path="/learning" element={<Learning />} />
      <Route path="/analytics/student" element={<Analytics />} />
      <Route path="/analytics/teacher" element={<Analytics teacher />} />
      <Route path="/analytics/teacher/:assessmentId" element={<Analytics teacher />} />
      <Route path="/evaluation" element={<Evaluation />} />
      <Route path="/feedback" element={<FeedbackHistory />} />
      <Route path="/feedback-review" element={<FeedbackQueue />} />
      <Route path="/feedback-review/:versionId" element={<FeedbackDetail />} />
    </Route></Route>
    <Route path="*" element={<NotFound />} />
  </Routes><RouteFocus /></ErrorBoundary>;
}

function AuthEntry({ register = false }: { register?: boolean }) {
  const auth = useAuth(); const location = useLocation();
  const invitation = inviteCode('', location.state);
  const teacherToken = teacherInvite(location.hash, location.state);
  if (auth.user) return <Navigate to={invitation ? '/join-assessment' : '/workspace'} state={location.state} replace />;
  if (invitation) return <Navigate to={`/student/${register ? 'signup' : 'login'}`} state={{ assessmentInvite: invitation }} replace />;
  if (teacherToken) return <Navigate to={`/teacher/${register ? 'signup' : 'login'}`} replace />;
  return <main id="main" className="auth-entry">
    <div className="auth-entry-top"><Brand /><Link to="/">← Back to home</Link></div>
    <section className="auth-entry-content">
      <span className="eyebrow">Adaptive MCQ workspace</span>
      <h1 tabIndex={-1}>{register ? 'How will you use Adaptive MCQ?' : 'Choose your workspace'}</h1>
      <p>{register ? 'Create an account for learning or teaching.' : 'Sign in to your student or teacher account.'}</p>
      {auth.notice && <div className="notice success" role="status">{auth.notice}</div>}
      <div className="auth-role-grid">{(['student', 'teacher'] as const).map(role => <Link className="auth-role-card" key={role} to={`/${role}/${register ? 'signup' : 'login'}`}>
        <span className="auth-role-icon"><Icon name={role === 'student' ? 'book' : 'grid'} size={26} /></span>
        <h2>{role === 'student' ? 'Student' : 'Teacher'}</h2>
        <p>{role === 'student' ? 'Practice from your notes, join assessments and track your progress.' : 'Prepare questions, manage assessments and understand your class.'}</p>
        <span className="auth-role-action">{register ? `Create ${role} account` : `${role === 'student' ? 'Student' : 'Teacher'} sign in`} <Icon name="arrow" size={18} /></span>
      </Link>)}</div>
      <p className="switch-auth">{register ? 'Already have an account?' : 'New to Adaptive MCQ?'} <Link to={register ? '/login' : '/register'}>{register ? 'Sign in' : 'Create an account'}</Link></p>
    </section>
  </main>;
}

function AuthPage({ role, register = false }: { role: Role; register?: boolean }) {
  const auth = useAuth(); const navigate = useNavigate(); const location = useLocation();
  const invitation = inviteCode('', location.state);
  const inviteState = { authRole: role, ...(invitation ? { assessmentInvite: invitation } : {}) };
  const roleName = role === 'teacher' ? 'Teacher' : 'Student';
  const otherRole = role === 'teacher' ? 'student' : 'teacher';
  const [error, setError] = useState<unknown>(null); const [busy, setBusy] = useState(false);
  const [registered, setRegistered] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => { setError(null); setRegistered(false); setBusy(false); return () => pending.current?.abort(); }, [register]);
  if (auth.user) return <Navigate to={invitation ? "/join-assessment" : "/workspace"} state={inviteState} replace />;
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (busy) return;
    const data = new FormData(event.currentTarget);
    if (register && String(data.get('password')) !== String(data.get('confirm'))) { setError(new Error('mismatch')); return; }
    setBusy(true); setError(null); auth.clearNotice();
    const controller = new AbortController(); pending.current = controller;
    try {
      if (register) {
        await request(role === 'teacher' ? '/auth/register-teacher' : '/auth/register', { body: { display_name: String(data.get('name')).trim(), email: String(data.get('email')).trim(), password: String(data.get('password')) }, signal: controller.signal });
        if (!controller.signal.aborted) setRegistered(true);
      } else { await auth.login(String(data.get('email')), String(data.get('password')), controller.signal); }
    } catch (err) { if (!controller.signal.aborted) setError(err); }
    finally { if (!controller.signal.aborted) setBusy(false); }
  }
  return <div className="auth-layout">
    <aside className="auth-story" aria-label="About Adaptive MCQ"><Brand light />
      <div className="story-main"><div className="eyebrow light">A more thoughtful way to assess</div>
        <h2>Every question.<br />A step <em>forward.</em></h2>
        <p>A shared space for teachers and students, designed around reliable questions and individual learning.</p>
        <ol className="auth-steps"><li><span>01</span><div><strong>Bring your study material</strong><p>Keep your PDFs and course notes together.</p></div></li><li><span>02</span><div><strong>Put your knowledge into practice</strong><p>Create a question set or join a classroom assessment.</p></div></li><li><span>03</span><div><strong>Understand every answer</strong><p>Review your results, explanations and next steps.</p></div></li></ol>
      </div><div className="story-footer"><span className="status-dot" />Runs on your computer<span>Built for learning.</span></div>
    </aside>
    <main className="auth-main" id="main"><div className="auth-top"><Link to="/">← Back to home</Link><Badge tone="green">Local workspace</Badge></div>
      <div className="auth-card role-auth-card">
        <Brand />
        <span className="eyebrow">{roleName} workspace</span>
        <h1 tabIndex={-1}>{registered ? 'You’re ready to sign in' : register ? `Create ${role} account` : `${roleName} sign in`}</h1>
        <p className="lead">{registered ? `Your ${role} account has been created. Sign in to open your workspace.` : register ? (role === 'teacher' ? 'Create your teaching account.' : 'Create your account to practice, join assessments and track your learning.') : 'Sign in with Google or your email and password. Your dashboard opens automatically.'}</p>
        {invitation && <p className="notice success">Sign in or create a student account to join your assessment. Your account email will be shared with its teacher.</p>}
        {auth.notice && <div className="notice success" role="status">{auth.notice}</div>}
        {registered ? <button className="btn primary full" onClick={() => navigate(`/${role}/login`, { state: inviteState })}>Continue to sign in <Icon name="arrow" /></button> : <>
          {error instanceof Error && error.message === 'mismatch' ? <div className="notice error" role="alert">The passwords do not match.</div> : <ErrorNotice error={error} />}
          <form onSubmit={submit} aria-label={register ? `${role === 'teacher' ? 'Teacher' : 'Student'} registration` : 'Sign in'}>
            <fieldset disabled={busy}>

              {register && <Field label="Full name" name="name" autoComplete="name" required maxLength={160} pattern=".*\S.*" placeholder="Your full name" />}
              <Field label="Email address" name="email" type="email" autoComplete="username" required maxLength={254} placeholder="you@example.com" />
              <PasswordField name="password" autoComplete={register ? 'new-password' : 'current-password'} required minLength={register ? 12 : 1} maxLength={128} hint={register ? 'Use 12–128 characters. Spaces are allowed.' : undefined} />
              {register && <PasswordField label="Confirm password" name="confirm" autoComplete="new-password" required minLength={12} maxLength={128} />}
              {!register && <div className="forgot-password"><Link to="/forgot-password" state={inviteState}>Forgot password?</Link></div>}
              <button className="btn primary full" type="submit" disabled={busy} aria-busy={busy}>{busy ? (register ? 'Creating account…' : 'Signing in…') : (register ? `Create ${role} account` : 'Sign in')}<Icon name="arrow" /></button>
            </fieldset>
          </form>
          <div className="auth-separator"><span>or</span></div>
          <GoogleSignIn role={role} register={register} disabled={busy} onBusy={setBusy} />
          <p className="switch-auth">{register ? 'Already have an account?' : 'New to Adaptive MCQ?'} {busy ? <span>Please wait…</span> : <Link to={`/${role}/${register ? 'login' : 'signup'}`} state={inviteState}>{register ? 'Sign in' : `Create ${role} account`}</Link>}</p>
          {!busy && <p className="auth-role-switch">{role === 'teacher' ? 'Here to learn?' : 'Here to teach?'} <Link to={`/${otherRole}/${register ? 'signup' : 'login'}`} state={invitation ? { assessmentInvite: invitation } : undefined}>{otherRole === 'teacher' ? 'Teacher' : 'Student'} {register ? 'signup' : 'sign in'} <span aria-hidden="true">→</span></Link></p>}
          <div className="quiet-note"><Icon name="shield" size={18} /><span>{register ? (role === 'teacher' ? 'Use your teacher account to create and manage assessments.' : 'Keep your practice, results and feedback together in your student workspace.') : 'Your sign-in stays active in this tab, including when you refresh. Use Sign out when you finish.'}</span></div>
        </>}
      </div>
      <footer className="auth-footer">Sri Venkateswara College of Engineering (Autonomous)<br /><span>Department of CSE (Artificial Intelligence and Machine Learning)</span></footer>
    </main>
  </div>;
}
function RequireAuth() {
  const { user } = useAuth(); const location = useLocation();
  const code = location.pathname === '/join-assessment' ? inviteCode(location.hash, location.state) : '';
  return user ? <Outlet /> : <Navigate to={code || location.pathname === '/join-assessment' ? '/student/login' : location.pathname.startsWith('/workspace/teacher') || location.pathname.startsWith('/analytics/teacher') || ['/teacher-review', '/assessments', '/evaluation'].includes(location.pathname) ? '/teacher/login' : '/login'} state={code ? { assessmentInvite: code } : undefined} replace />;
}
function WorkspaceRedirect() {
  const { user } = useAuth(); const role = user?.roles.includes('teacher') ? 'teacher' : 'student';
  return <Navigate to={`/workspace/${role}`} replace />;
}
function Shell() {
  const { user, logout, warning, refresh } = useAuth(); const { pathname } = useLocation();
  const [mobile, setMobile] = useState(false); const [busy, setBusy] = useState(false); const [error, setError] = useState<unknown>(null);
  useEffect(() => { setMobile(false); setError(null); }, [pathname]);
  async function signOut() { setBusy(true); setError(null); try { await logout(); } catch (err) { setError(err); } finally { setBusy(false); } }
  const sectionNames: Record<string, string> = {
    '/workspace/student': 'Student dashboard', '/workspace/teacher': 'Teacher dashboard',
    '/materials': 'Study materials', '/drafts': 'Generate MCQs', '/join-assessment': 'Join assessment',
    '/learning': 'My learning', '/analytics/student': 'My analytics', '/feedback': 'My feedback',
    '/feedback-review': 'Question issue review', '/account': 'My account',
    '/teacher-review': 'Teacher review', '/assessments': 'Assessments', '/analytics/teacher': 'Classroom analytics', '/evaluation': 'Evaluation lab',
  };
  const sectionName = sectionNames[pathname] ?? (pathname.startsWith('/attempts/') ? 'Your exam' : 'Workspace');
  return <div className="app-layout">
    <header className="mobile-header"><Brand /><button className="icon-button" onClick={() => setMobile(!mobile)} aria-label="Toggle navigation" aria-expanded={mobile} aria-controls="navigation"><Icon name="menu" /></button></header>
    <aside id="navigation" className={`sidebar ${mobile ? 'open' : ''}`}><Brand /><div className="sidebar-label">WORKSPACE</div>
      <nav aria-label="Main navigation">{user?.roles.map(role => <NavLink key={role} to={`/workspace/${role}`}><Icon name="grid" /><span>{role === 'teacher' ? 'Teacher' : 'Student'} dashboard</span></NavLink>)}
        <NavLink to="/materials"><Icon name="book" /><span>Study materials</span></NavLink>
        <NavLink to="/drafts"><Icon name="spark" /><span>Generate MCQs</span></NavLink>
        {user?.roles.includes('teacher') && <NavLink to="/teacher-review"><Icon name="shield" /><span>Teacher review</span></NavLink>}
        {user?.roles.includes('teacher') && <NavLink to="/assessments"><Icon name="book" /><span>Assessments</span></NavLink>}
        {user?.roles.includes('student') && <NavLink to="/join-assessment"><Icon name="book" /><span>Join assessment</span></NavLink>}
        {user?.roles.includes('student') && <NavLink to="/learning"><Icon name="chart" /><span>My learning</span></NavLink>}
        {user?.roles.includes('student') && <NavLink to="/analytics/student"><Icon name="chart" /><span>My analytics</span></NavLink>}
        {user?.roles.includes('teacher') && <NavLink to="/analytics/teacher"><Icon name="chart" /><span>Classroom analytics</span></NavLink>}
        {user?.roles.includes('teacher') && <NavLink to="/evaluation"><Icon name="layers" /><span>Evaluation lab</span></NavLink>}
        {user?.roles.includes('student') && <NavLink to="/feedback"><Icon name="book" /><span>My feedback</span></NavLink>}
        <NavLink to="/feedback-review"><Icon name="shield" /><span>Question issue review</span></NavLink>
        <NavLink to="/account"><Icon name="user" /><span>My account</span></NavLink>
      </nav>
      <div className="sidebar-bottom"><div className="local-label"><span className="status-dot" />Local workspace</div><p>Your learning, on your computer.</p><div className="sidebar-user"><span className="avatar">{user?.display_name.slice(0, 1).toUpperCase()}</span><div><strong>{user?.display_name}</strong><small>{user?.roles.join(' & ') || 'Account'}</small></div></div><button className="signout" onClick={() => void signOut()} disabled={busy}><Icon name="logout" />{busy ? 'Signing out…' : 'Sign out'}</button><ErrorNotice error={error} /></div>
    </aside>
    <div className="app-content"><header className="topbar"><div className="workspace-breadcrumb"><span>Workspace</span><span aria-hidden="true">/</span><strong>{sectionName}</strong></div><div className="topbar-identity"><Badge tone="green">Local workspace</Badge><span className="avatar">{user?.display_name.slice(0, 1).toUpperCase()}</span><span><strong>{user?.display_name}</strong><small>{user?.roles.join(' & ')}</small></span></div></header>
      <main id="main" className="workspace-main">{warning && <div className="notice warning" role="status">{warning}<button className="text-button" onClick={() => void refresh()}>Retry connection</button></div>}<Outlet /></main>
      <footer className="workspace-footer"><span>Adaptive MCQ · Academic year 2026–2027</span><span>Designed for teachers. Centered on students.</span></footer>
    </div>
  </div>;
}
function Workspace() {
  const { role } = useParams(); const { user } = useAuth();
  if (!['teacher', 'student'].includes(role ?? '')) return <NotFound embedded />;
  if (!user?.roles.includes(role as Role)) return <section className="empty-state"><Icon name="shield" size={40} /><h1 tabIndex={-1}>This workspace is restricted</h1><p>Your account does not have the required role.</p><Link className="btn primary" to="/workspace">Go to my workspace</Link></section>;
  if (role === 'teacher') return <TeacherDashboard />;
  return <StudentDashboard />;
}
function Account() {
  const { user, changePassword, logout } = useAuth(); const [error, setError] = useState<unknown>(null); const [busy, setBusy] = useState(false);
  const [confirmAll, setConfirmAll] = useState(false);
  const [mismatch, setMismatch] = useState(false);
  async function change(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (busy) return;
    const data = new FormData(event.currentTarget); setMismatch(data.get('new') !== data.get('confirm')); setError(null);
    if (data.get('new') !== data.get('confirm')) return;
    setBusy(true); try { await changePassword(String(data.get('current')), String(data.get('new'))); } catch (err) { setError(err); } finally { setBusy(false); }
  }
  async function endAll() { setBusy(true); setError(null); try { await logout(true); } catch (err) { setError(err); } finally { setBusy(false); } }
  return <><div className="page-heading"><div><span className="eyebrow">Personal settings</span><h1 tabIndex={-1}>My account</h1><p>Your identity, access and security in one place.</p></div></div>
    <div className="account-grid"><section className="panel profile-panel"><span className="avatar large">{user?.display_name.slice(0, 1).toUpperCase()}</span><h2>{user?.display_name}</h2><p className="break-text">{user?.email}</p><div className="role-badges">{user?.roles.map(role => <Badge tone="purple" key={role}>{role === 'teacher' ? 'Teacher' : 'Student'}</Badge>)}</div><div className="divider" /><h3>Account access</h3><p>Roles are managed by your project administrator. Changing your password signs you out on every device.</p><div className="quiet-note"><Icon name="shield" /><span>Your sign-in is kept in this tab and renewed while it stays connected. Sign out to end it immediately.</span></div></section>
    <div><section className="panel"><div className="section-heading"><div><h2>Change password</h2><p>Choose a password with at least 12 characters.</p></div><Icon name="shield" size={25} /></div><ErrorNotice error={error} />{mismatch && <div className="notice error" role="alert">The new passwords do not match.</div>}
      <form onSubmit={change} aria-label="Change password"><fieldset disabled={busy}><PasswordField label="Current password" name="current" autoComplete="current-password" required maxLength={128} /><PasswordField label="New password" name="new" autoComplete="new-password" required minLength={12} maxLength={128} hint="12–128 characters. Your password is never trimmed." /><PasswordField label="Confirm new password" name="confirm" autoComplete="new-password" required minLength={12} maxLength={128} /><button className="btn primary" type="submit" aria-busy={busy}>{busy ? 'Please wait…' : 'Update password'}</button></fieldset></form>
    </section><section className="panel session-panel"><div><h2>Active sessions</h2><p>Sign out everywhere, including this page.</p></div>{confirmAll ? <div className="confirm-actions"><p>End all of your active sessions?</p><button className="btn secondary" onClick={() => setConfirmAll(false)} disabled={busy}>Cancel</button><button className="btn danger" onClick={() => void endAll()} disabled={busy}>Confirm sign out</button></div> : <button className="btn secondary" onClick={() => setConfirmAll(true)} disabled={busy}>Sign out everywhere</button>}</section></div></div>
  </>;
}
function NotFound({ embedded = false }: { embedded?: boolean }) {
  return <main id={embedded ? undefined : 'main'} className={embedded ? 'empty-state' : 'standalone'}>{!embedded && <Brand />}<span className="eyebrow">Page not found</span><h1 tabIndex={-1}>Let’s get you back on track.</h1><p>This page does not exist. Return to your workspace to continue.</p><Link className="btn primary" to="/workspace">Go to workspace <Icon name="arrow" /></Link></main>;
}

