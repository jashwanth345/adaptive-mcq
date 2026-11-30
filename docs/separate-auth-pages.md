# Student and teacher authentication pages

The public `/login` and `/register` addresses now show two clear role cards. Direct links:

| Account | Sign in | Sign up |
| --- | --- | --- |
| Student | `/student/login` | `/student/signup` |
| Teacher | `/teacher/login` | `/teacher/signup` |

Each page has a fixed role, its own heading and a matching signup/sign-in link. There is no account-type dropdown. Google remains below the password form. Password recovery returns to the originating role page and retains an assessment invitation in route state. Assessment invitations take unsigned-in students directly to student sign-in, survive signup, and still wait for explicit exam start.

Teacher signup still requires the college ID photo after authentication and before workspace access. No owner invitation or new approval requirement has been added. The legacy teacher invitation URL is accepted as an entry to the teacher page, without requiring its token.

The selected page does not grant permissions to an existing account: the server's stored roles still control access. A student signing in from the teacher page returns to the student workspace. Public teacher signup plus an ID photo does not independently establish faculty status. Institution-managed teacher email allowlists with ownership verification, or verified faculty-only institutional identity, are possible future controls and are not enabled by this UI update.

Validation: 51 focused frontend tests passed across authentication, role entry, assessment invitations, recovery, Google and session tests. Production TypeScript/Vite build passed. Isolated browser checks covered the chooser and four forms at 1440px and 390px widths, Google placement and horizontal overflow. Browser API responses and Google UI were synthetic; no real account was created during checks.

This update changes frontend routes and presentation only; no database migration or credential change is required. Refresh the running app with Ctrl+F5.
