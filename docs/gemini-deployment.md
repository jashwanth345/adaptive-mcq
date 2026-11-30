# Gemini setup and deployment checks

## Current installation

Run this project from `C:\Users\Navin Kumar\adaptive-mcq`.
The Desktop folder is a separate source copy, without the installed Python environment.
This release adds Gemini API support to the existing Windows/local PostgreSQL app.
It is not a public hosting configuration.

## Enable real generation and verification

1. Create a key in [Google AI Studio](https://aistudio.google.com/api-keys). Review
   Google's terms and data-use notice. Use non-sensitive source material where the
   account's data handling terms require it. Do not put the API key in chat or source control.
2. Stop the application with Ctrl+C in its original startup window.
3. Open **Command Prompt** and run:

```bat
cd /d "%USERPROFILE%\adaptive-mcq"
Configure-Gemini.cmd
```

4. In the **Adaptive MCQ - Gemini API key** window, copy the key from AI Studio,
   click the masked text field, press Ctrl+V, then click **Save key**. The script preserves database
   settings and saves the key in this installation's private `.env`.
5. Start the website:

```bat
Start-Project.cmd
```

6. In a second Command Prompt, run:

```bat
cd /d "%USERPROFILE%\adaptive-mcq"
Check-Gemini.cmd
```

The check uses one synthetic question, a blind answer, and a critique. It consumes
API quota and does not send private PDFs or create application records. A passing
smoke test demonstrates connectivity and format compatibility, not educational quality.

## Models and data flow

- Generator requested ID: `gemini-3.5-flash-lite`.
- Verifier requested ID: `gemini-3.5-flash-lite`.
- Both roles currently use the same fast model, with separate blind-answer and
  critique calls. This is advisory self-review, not independent model verification.
  Shared mistakes are possible; agreement is not proof of correctness. Source,
  duplicate, answerability and release checks remain required. Returned model
  versions are recorded. The previous 3.6 verifier repeatedly returned overloads.
- Both roles use LOW thinking. Speed and availability depend on Google and the account's
  quota. A ten-question batch makes thirty sequential AI calls (one generation and two
  review calls per question); it is not an instant operation.
- PDFs are processed and searched locally using the existing MiniLM embedding model.
  Selected excerpts and question text go to Google over HTTPS when AI work is requested.
  User passwords, database credentials and the raw PDF are not included in those requests.
- The verifier first answers without the proposed answer/explanation, then critiques
  the proposed answer. Schema, quotation and source-hash checks remain in place.
- If Gemini's blind answer quotes text outside the source, one additional blind
  call selects an ID from exact source passages instead of rewriting the quote.
  The backend stores the original passage. The retry receives no proposed key or
  explanation; unknown IDs are rejected, and unsupported answers still fail review.
- Gemini errors never silently become mock drafts or switch providers. Rate limits,
  access failures, unavailable models, blocked output and timeouts have explicit errors.
- A verifier PASS is advisory. Validation and the existing approval rules still apply.

Configuration created by the setup command:

```dotenv
GENERATOR_MODE=gemini
VERIFIER_MODE=gemini
LOCAL_ONLY=false
GENERATOR_MODEL=gemini-3.5-flash-lite
VERIFIER_MODEL=gemini-3.5-flash-lite
GEMINI_API_KEY=<entered privately; never commit a real value>
```

Optional bounded settings are `GEMINI_CONTEXT_TOKENS=32768`,
`GEMINI_OUTPUT_TOKENS=4096`, `GEMINI_TIMEOUT_SECONDS=90`, and
`GEMINI_REQUESTS_PER_MINUTE=12`. Generation, blind review, critique, evidence
recovery and retries share this request pacing when using the same model and key.
At 12 RPM, call starts are at least five seconds apart; slow responses add no
extra delay once that interval has passed. This fits the observed 15-RPM limit
for this project’s 3.5 Flash-Lite model. Other apps and keys using the project
can still consume its quota. Daily/token limits remain enforced by Google.
If changing models or tiers, check AI Studio and adjust this setting accordingly.
API keys remain on the backend. The frontend never calls Google directly.

## Use the project

Open <http://localhost:5173>, sign in, upload a PDF with selectable text, then choose
its topic and a 10–30 question batch. The interface indexes the PDF and saves the
whole question set first, then verifies and validates each saved draft. Keep the
page open until completion. Pause stops after the current step. Retrying the same
batch in the current page keeps saved drafts; a refresh loses the in-memory batch
cursor, but saved drafts remain in history. Unusable generation responses get at
most two retries for invalid output or duplicates. A citation mismatch gets one targeted backend retry. Whitespace-only quote differences are mapped back to the exact original source substring; changed words or punctuation are rejected. Quota, overload and access errors stop immediately.

For students using real AI, **Generate N MCQs** prepares the full set and opens the
exam automatically. Selecting 15 requires all 15 questions to pass their checks;
the app never silently starts a smaller exam. The database rechecks the set atomically
before opening it. Preparation still takes time and requires available API quota. The backend retries one timed-out verifier call once per review. If the critique times out, the successful blind answer is retained during that retry. Quota and overload errors are not automatically retried. After a second timeout, retry the same settings in the open page. A fully generated set skips generator availability and PDF indexing on resume. Temporary Gemini availability errors keep the retry button usable; configuration errors still block generation.
Teachers retain the draft preview and review workspace.

During the exam, students see questions and answer options without the solutions.
Answer every question, then click **Submit exam**. This saves the current answers
before submission and displays the score, correct/incorrect totals, the chosen
answer, the correct answer and **Why this answer is correct** for each question.
Items under review may have their solutions withheld. **Save progress** is optional
when continuing immediately, but should be used before leaving an unfinished exam.

**Start suggested practice (1 question)** in My learning remains a single adaptive
recommendation. Existing attempts retain their original questions; a previously
opened one-question attempt does not become a 15-question exam.

The local embedding worker still requires its installed model and at least 1 GiB
available RAM. Gemini removes the need to run a local generator/verifier LLM;
it does not remove the local retrieval dependency.

## Database upgrade

Migration `015_practice_sets` adds multi-question private attempts while preserving
existing attempts and release checks. Migration `014_gemini_providers` follows the existing `013_teacher_signup`.
It extends real-provider evidence to Gemini while keeping mock exclusions, ownership,
source integrity, fresh validation and teacher/student release rules. Existing
migrations are unchanged. A verified database/upload backup was created before the
upgrade; inspect the installation's `backups` folder. A backup integrity check is
not a restore rehearsal.

## Troubleshooting

| Result | Next step |
|---|---|
| API key missing | Run Configure-Gemini.cmd, then restart the application. |
| Access denied / invalid key | Check the Google project, key restrictions and supported service; replace the key privately if needed. |
| Model missing | Check the exact model IDs and account availability in Google AI Studio. |
| Rate limited | Check the project's quota and wait before retrying. Billing changes require your own review. |
| Model overloaded / temporarily unavailable | Google returned HTTP 503. Wait before retrying. A saved question remains available with verification pending. Use Run Gemini review on that draft, or resume the same batch settings in the current page. Changing the API key does not fix service overload. |
| Verifier timeout | The question is saved but review is incomplete. Wait and retry its review. The application does not approve a question without the required checks. |
| Request rejected | Check the model's supported API/schema settings. The app does not save provider error text. |
| Insufficient evidence | Choose a topic that appears in the selected PDF. |
| Embedding failure / low memory | Check the local MiniLM snapshot and free RAM; use a smaller document. |
| Already running | Use the existing website, or stop the original launcher before restarting. |

## Hosting scope

The current launcher serves the website on this laptop only. Public deployment
needs a chosen host/domain, HTTPS/reverse proxy, production process supervision,
network/origin configuration, private secrets, persistent PostgreSQL and uploads,
backups, resource sizing and a live deployment test. Do not expose Vite preview or
PostgreSQL directly to the internet. No public deployment or billing purchase is
performed by the Gemini setup command.

## Verification commands

```bat
.venv\Scripts\python.exe -m deployment.local doctor
npm.cmd run build --prefix frontend
Check-Gemini.cmd
```

Run `doctor` while the website is stopped; occupied application ports are expected
while it is running. Development tests require pytest and the test dependencies
from `database/tests`. They use disposable databases and mocked model responses.

References: [Gemini model routing](https://ai.google.dev/gemini-api/docs/deprecations/),
[generateContent API](https://ai.google.dev/api/generate-content),
[structured output](https://ai.google.dev/gemini-api/docs/structured-output).
