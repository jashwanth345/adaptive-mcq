# Google sign-in setup

Email/password sign-in continues to work. Google sign-in is enabled only after a
real OAuth Web Client ID is configured; the Gemini API key does not enable it.

1. Open Google Cloud Console in the project used for Adaptive MCQ. Complete
   Google's account security requirements yourself if prompted.
2. Under Google Auth Platform, configure the app name **Adaptive MCQ**, your
   support/contact email, and the appropriate audience. Review Google's terms.
3. Create an OAuth client of type **Web application**, named **Adaptive MCQ Local**.
   Add authorized JavaScript origins `http://localhost` and
   `http://localhost:5173`. This implementation uses a popup callback, so leave
   authorized redirect URIs empty. It requests basic identity only, not Drive,
   Gmail, or other Google API access.
4. Copy the **Client ID** ending in `.apps.googleusercontent.com`. Do not use or
   share the client secret; this integration does not need it.
5. Stop the running app with Ctrl+C in its original startup window, then run:

   ```cmd
   cd /d "%USERPROFILE%\adaptive-mcq"
   Configure-Google.cmd
   Start-Project.cmd
   ```

6. Open `http://localhost:5173/login` or `/register`. Choose the account type on
   registration, then use Google's button. Existing account roles are preserved.
   If an existing email/password account uses that email, confirm its local
   password once to connect Google. New Google accounts use Google to sign in;
   no local password is assigned or displayed to the user.

Google verifies tokens on the server using its official library. Audience,
signature, issuer, expiry, verified email, browser binding and a one-use nonce
are checked. Google identities are identified by stable subject ID, not email.
Application access tokens remain short-lived and revocable. Tab-scoped sessionStorage restores sign-in on reload, and the application renews a valid session before expiry. See [browser sessions](browser-sessions.md).
Google token values are not saved to the database or browser storage.

For another installation, install backend requirements and apply migration
`017_google_signin` and the updated auth runtime grants through the existing
backup/migration procedure before starting the application.

Before public deployment, use the actual HTTPS domain in a production OAuth
client, configure the consent screen/privacy policy as Google requires, and
complete the application's deployment work. The current server retains its
local-only host restrictions; Google sign-in alone does not make it deployable.

Official setup: https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid
Token validation: https://developers.google.com/identity/gsi/web/guides/verify-google-id-token
