# Share an assessment with your class

1. Sign in as a teacher and open **Assessments**. Create an assessment from your reviewed, approved questions.
2. Keep **Allow students with the invite link to join automatically** selected, choose the expiry and publish.
3. Use **Copy invite link** and share it with your class yourself. No emails are sent by this action.
4. Students open the link and sign in (or register as a student, then sign in). The app enrolls the signed-in account and adds its account email to the teacher's student list.
5. Students see the question count, time limit and other settings, then choose **Start or resume assessment**. Opening the link never starts the timer.

For an already published assessment, enable automatic enrollment and choose **Create replacement code**. This invalidates the old code/link; copy and share the new one. Existing assessments remain private until their teacher chooses this option. Uncheck automatic enrollment for an individually permitted student list.

Save the link when it is issued. It is hidden when you reopen the assessment; a replacement can be issued if necessary. A reference code remains available for manual entry and has exactly the same access mode as the corresponding link.

## Teacher controls

Any signed-in student who has an open invite can join, including someone to whom it is forwarded. The student's email comes from their authenticated account, not a link parameter or typed enrollment field. Local password registration does not independently verify mailbox ownership; Google sign-in uses its existing verified identity checks. Share open invitations with the intended class. Use individual permissions for a restricted roster.

Expiry, code replacement, revocation and assessment closure block new access. Removing a student prevents that account from rejoining through an invite, including a replacement invite, until the teacher restores access. Existing attempt-completion rules are unchanged. The existing maximum of 200 participant records per assessment remains enforced. Quality checks, attempt limits and teacher approval still apply.

## Local and deployed addresses

A link generated at `localhost:5173` works only on that computer. It does not make the app publicly accessible. When the app is deployed and opened at its real HTTPS address, copied links use that address. Hosting, HTTPS, Google origins and email configuration still need their own deployment setup.

## Implementation

Migration 020 adds an immutable opt-in record tied to each issued reference code; no plaintext codes are stored. Expiry and revocation use the existing reference-code lifecycle. Issuance remains idempotent. Enrollment and admission happen atomically inside the database function, under the existing student and owner locks; rejected joins retain rate-limit accounting without leaving a participant behind. The app role has read access to invite metadata and execute access to the issuing function, not direct write access to enrollment tables.

Invite credentials travel in the URL fragment and authenticated POST body, never URL query parameters or server GET paths. Authentication carries only a validated assessment invite through local route state; arbitrary external return URLs are not accepted. Login and registration preserve the invitation. Successful enrollment clears the invitation from the current route and does not create an attempt.

Apply migrations and runtime grants through the normal stopped-app operator workflow after a verified backup. Existing migration files must not be edited.
