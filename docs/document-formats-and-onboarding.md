# Document upload, Google sign-in recovery and teacher setup

Study materials accepts PDF, Word DOCX, PowerPoint PPTX, OpenDocument ODT, UTF-8/UTF-16 text TXT and Markdown MD. Each upload is limited to 5 MiB and 200,000 extracted characters. PDFs retain the existing 100-page and scanned-page OCR limits. Other document formats are text extraction only: embedded photos, equations as images, charts and full visual layout are not interpreted. Save old DOC files as DOCX or PDF first; RTF, XLSX and arbitrary binary formats are not accepted.

DOCX extraction includes main-body paragraphs and table text. ODT extracts body paragraphs/headings. Word/ODT/text use stable extracted sections (up to 8,000 characters), not original printed page numbers. PPTX preserves presentation slide order and extracts slide text, not speaker notes or image text. References in older generic question views may call the numeric source index a page; for these formats it refers to the extracted section or slide shown in Study materials.

Files are privately stored under generated names. Office archives are never unpacked to disk, macros are not run, external resources are not fetched, XML entities/DTDs are rejected, and expanded sizes are bounded. Existing PDF extraction, source search, generation and saved materials remain supported. Backup integrity checks now accept the supported file extensions.

## Teacher setup

Choose Teacher during signup and use Google or email/password. Google signup opens a signed-in session immediately. Password signup creates the account, then asks you to sign in. After login, teachers without a saved college ID photo see **Complete your teacher profile**. Upload a JPG/PNG (up to 2 MB), then select **Save and open workspace**. The photo is requested until successfully saved; it is not requested again on every login.

No owner invitation or approval is needed. Workspace access is blocked on both client and server until the photo is saved; signing out and session renewal remain available. Existing teachers with a saved photo keep access. Existing teachers without one are prompted once after migration 023. Student accounts are not promoted by attempting teacher signup again. Photos stay private and are not sent to Gemini. Uploading a photo is not proof that someone is genuinely a teacher.

## Google sign-in recovery

The page refreshes the five-minute Google challenge before expiry while it is idle and visible. Expired challenges prepare a fresh Google button on the same page. Network/service failures retain a visible Google action and automatically retry setup; online/focus events also reconnect. Form fields remain on the page.

Stopping Start-Project stops the login API too. Signing in cannot finish while that local server is stopped. Once the server is restarted, the same page can recover. A genuinely expired/revoked application session still requires authentication; this change does not extend expired credentials or bypass Google verification. A fresh Google confirmation may be needed after challenge expiry, without visiting a separate setup page.

Apply migration 023 and grants after a verified backup, with the application stopped, then rebuild/restart the app.
