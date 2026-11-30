# Email password recovery

The login page has **Forgot password?**. Users enter their account email and receive
a one-use link lasting 15 minutes. After reset, all their existing app sessions are
revoked. Existing questions, attempts and feedback stay with the account.

## Set up email on this computer

1. Enable Google 2-Step Verification, then open https://myaccount.google.com/apppasswords.
2. Create an App Password named **Adaptive MCQ Email**. Do this yourself in Google.
3. Stop the application with Ctrl+C in its original startup window.
4. Run `Configure-Email.cmd` from the installed project directory.
5. In the local masked window, enter the Gmail sender address and the App Password.
   Click **Verify and save**. This checks TLS and SMTP authentication without sending mail.
6. Restart `Start-Project.cmd`. Use **Forgot password?** with an existing account email.
   Check its inbox and spam folder, then open the link on this computer.

The App Password belongs only in the private local window. Never put it in chat,
source code, screenshots, frontend variables or Git. The sender address is visible
to recipients. A dedicated sender account is preferable when moving beyond local use.
Google App Password availability depends on the account's security/organization policy.
If unavailable, use an approved SMTP provider; do not weaken account protections.

## Server configuration

`SMTP_HOST`, `SMTP_PORT`, `SMTP_USERNAME`, `SMTP_PASSWORD`, `SMTP_FROM`, and
`SMTP_SECURITY` (`starttls` or `ssl`) are backend settings. TLS certificate
verification is always enabled. There is no plaintext SMTP mode.

Apply migration `018_password_recovery.sql` and `database/auth_runtime_grants.sql`
with the migration owner, after stopping the app and taking a verified backup.
The runtime database role must remain non-administrative.

Reset tokens are cryptographically random; only SHA-256 hashes are stored in the
database. Password changes invalidate outstanding links. Tokens travel in URL
fragments, are removed from the address bar on page load and never enter API
responses, application logs or browser storage. Known and unknown addresses
receive the same accepted response. Email sending occurs after that response.
Requests are limited per IP, per email and globally; SMTP delivery has a timeout.
Delivery failures are logged without addresses, tokens or SMTP response details.
The user may request another link after checking spam; the app never claims that
an unknown account exists or that an email was successfully delivered.

For deployment, configure the actual HTTPS application origin and an approved
transactional email service with suitable delivery limits. Current local links
point to localhost and only work on the computer running this installation.
Do not expose this local-only installation publicly without a separate deployment review.
