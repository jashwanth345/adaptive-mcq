# Browser tab sessions

Sign in once in a tab. Refreshing that tab restores the session after the backend
checks the token and returns the current user and roles. Both Google and password
sign-in use the same application session behavior.

The application renews a valid session before its short-lived access token expires,
including while preparing questions or taking an exam. Renewal keeps the same
database session identity, so logout, account disabling, password reset and
"Sign out everywhere" still revoke access. Long-running requests are not discarded
just because the token was renewed. Temporary renewal failures retry every 30 seconds
while the existing token remains valid; an expired or revoked token cannot renew.

Only the application token and expiry are kept in sessionStorage for the current
tab. Passwords, Google credentials and user roles are not stored there. localStorage
is not used for login. With blocked browser storage, login works in memory but
refreshing requires signing in again.

Closing a tab normally clears its tab storage; a new tab requires sign-in.
Browsers may restore sessionStorage when restoring closed tabs or browser sessions,
and duplicating a tab may copy its storage. Therefore tab closure is not a guaranteed
server-side logout. Use Sign out on shared computers. No unreliable unload handler
is used (it also fires on reload and can interrupt exams). Unrenewed server sessions
expire normally. Long laptop sleep, offline periods or browser tab suspension beyond
token expiry require signing in again.

Install migration 019 and the updated auth grants before restarting the backend.
It adds a bounded renewal function without granting direct expiry updates to the
application role or changing existing accounts, questions or attempts.
