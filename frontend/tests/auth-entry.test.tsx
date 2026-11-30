import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { AuthProvider } from '../src/auth';

vi.mock('../src/GoogleSignIn', () => ({ GoogleSignIn: ({ role, register }: {role: string; register: boolean}) => <div data-testid="google-role">{role}:{register ? 'signup' : 'login'}</div> }));
function mount(path: string) { return render(<MemoryRouter initialEntries={[path]}><AuthProvider><App /></AuthProvider></MemoryRouter>); }

it.each(['student', 'teacher'])('keeps %s login, signup, Google and recovery on the selected role', async role => {
  mount(`/${role}/login`);
  expect(screen.getByRole('heading', {name: `${role === 'student' ? 'Student' : 'Teacher'} sign in`})).toBeVisible();
  expect(screen.getByTestId('google-role')).toHaveTextContent(`${role}:login`);
  await userEvent.click(screen.getByRole('link', {name: 'Forgot password?'}));
  expect(screen.getByRole('link', {name: 'Back to sign in'})).toHaveAttribute('href', `/${role}/login`);
  await userEvent.click(screen.getByRole('link', {name: 'Back to sign in'}));
  await userEvent.click(screen.getByRole('link', {name: `Create ${role} account`}));
  expect(screen.getByRole('heading', {name: `Create ${role} account`})).toBeVisible();
  expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  expect(screen.queryByLabelText('College ID card photo')).not.toBeInTheDocument();
  expect(screen.getByTestId('google-role')).toHaveTextContent(`${role}:signup`);
});

it('offers two distinct signup links on the existing register address', () => {
  mount('/register');
  expect(screen.getByRole('link', {name: /Create student account/})).toHaveAttribute('href', '/student/signup');
  expect(screen.getByRole('link', {name: /Create teacher account/})).toHaveAttribute('href', '/teacher/signup');
});

it('clears typed credentials when switching between roles', async () => {
  mount('/student/signup');
  fireEvent.change(screen.getByLabelText('Email address'), {target:{value:'student@example.com'}});
  fireEvent.change(screen.getByLabelText('Password', {exact:true}), {target:{value:'Private fixture password'}});
  await userEvent.click(screen.getByRole('link', {name: /Teacher signup/}));
  expect(screen.getByLabelText('Email address')).toHaveValue('');
  expect(screen.getByLabelText('Password', {exact:true})).toHaveValue('');
});

it('preserves server student identity when signing in from the teacher page', async () => {
  const user = {id:'fixture', email:'student@example.com', display_name:'Student', roles:['student'], created_at:'2026-10-01'};
  vi.stubGlobal('fetch', vi.fn(async (url:string) => new Response(JSON.stringify(url.endsWith('/login') ? {user, access_token:'fixture', expires_in:900} : url.endsWith('/me') ? user : {}))));
  mount('/teacher/login');
  fireEvent.change(screen.getByLabelText('Email address'), {target:{value:user.email}});
  fireEvent.change(screen.getByLabelText('Password', {exact:true}), {target:{value:'Fixture password'}});
  fireEvent.submit(screen.getByRole('form'));
  expect(await screen.findByRole('link', {name:'Student dashboard'})).toBeVisible();
  expect(screen.queryByRole('link', {name:'Teacher dashboard'})).not.toBeInTheDocument();
});

it('takes a protected teacher workspace to the teacher sign-in page', async () => {
  mount('/workspace/teacher');
  expect(await screen.findByRole('heading', {name:'Teacher sign in'})).toBeVisible();
});
