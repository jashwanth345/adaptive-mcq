# Gemini generator and verifier setup

For real Gemini generation, API-key setup and deployment checks, see [Gemini deployment](gemini-deployment.md).

# Start and troubleshoot Adaptive MCQ on Windows

## Use the configured project folder

On this computer, the installed project is `C:\Users\Navin Kumar\adaptive-mcq`.
It contains the Python environment, configuration, database and prepared frontend.
The extracted Desktop source is a separate copy at
`C:\Users\Navin Kumar\OneDrive\Desktop\PROJECT\adaptive-mcq-main\adaptive-mcq-main`.
Editing one copy does not automatically update the other. The Desktop copy currently
has no `.venv`; use the installed copy to run the application.

In **Command Prompt (cmd.exe)**, paste these commands one line at a time:

```bat
cd /d "%USERPROFILE%\adaptive-mcq"
Start-Project.cmd
```

Wait for **Ready**, then open <http://localhost:5173> (or the configured address
printed by the launcher). Keep the startup window open while using the website.
Press **Ctrl+C in that same window** to stop it; answer `Y` if Command Prompt asks
whether to terminate the batch job. The database and saved records remain.

In **PowerShell**, the equivalent is:

```powershell
Set-Location "$env:USERPROFILE\adaptive-mcq"
.\Start-Project.cmd
```

`cd /d` is Command Prompt syntax, not PowerShell syntax.

## What the screenshot error means

`The project database is already running.` is informational and is safe.

`Another local startup or recovery operation is active.` means another process
holds this project's operating-system lock. During diagnosis, an existing launcher
and its backend/frontend were found running from the installed project. Starting
a second launcher caused the refusal shown in the screenshot.

The updated launcher checks for a healthy existing application first. When that
project's lock is busy and both the API and website respond successfully, it prints
**Already running** and the website address, then exits successfully without
starting another copy. This reuses the current mode; it does not switch a running
mock session to AI mode. Stop the original session first to change modes.

If the lock is busy but the website is not ready:

1. Check the original startup/backup/recovery terminal. Let an active operation finish.
2. For an application restart, press Ctrl+C in its original startup window and wait
   for shutdown, then run `Start-Project.cmd` once.
3. If the original window cannot be found, save other work and restart Windows after
   confirming no backup or recovery is in progress. Then start the project once.

Do not delete `data\operator.lock`, database files or `.env` to clear this error.
A leftover lock file alone does not block startup; the lock is released when its
owning process exits. Do not terminate every Python or Node process on the computer.

## Edit the files you actually run

To edit the installed launcher and this guide in Notepad:

```bat
cd /d "%USERPROFILE%\adaptive-mcq"
notepad Start-Project.cmd
notepad docs\local-development.md
```

To edit the extracted Desktop source instead:

```bat
cd /d "C:\Users\Navin Kumar\OneDrive\Desktop\PROJECT\adaptive-mcq-main\adaptive-mcq-main"
notepad Start-Project.cmd
notepad docs\local-development.md
```

These Notepad commands only edit files; they do not start the application. The
startup fix is present in both copies. Future edits must target the intended copy.
Do not copy a virtual environment or database directory between the two folders.
For a separate new installation, follow [local deployment](local-deployment.md).

## Other startup problems

- **Missing Python environment:** this is an unprepared source copy. Use the installed
  folder above, or follow the setup guide to prepare a separate installation.
- **Missing .env:** configure that installation using the deployment guide.
- **Prerequisites not ready:** after stopping the website, run
  `.venv\Scripts\python.exe -m deployment.local doctor` from Command Prompt in the
  installed folder. Occupied application ports are expected while the website runs.
- **Backend/frontend failure:** inspect the newest `api-*.log` or `frontend-*.log`
  in `logs`. Database diagnostics are in `data\native-postgres\operator.log` and
  `data\native-postgres\postgres.log`.

`Start-Project.cmd --no-pause` suppresses the failure pause for automated checks.
The launcher follows the configured provider modes. It uses local Ollama when both modes are ollama and the expected
small model manifest exists; otherwise it starts the normal configured application.
Starting it does not install or download models.


## Resume an exam that stopped at quality checks

After installing application fixes, stop the old startup window with Ctrl+C,
run `Start-Project.cmd` again, and refresh the browser with Ctrl+F5.
Choose the same PDF, topic, question count, difficulty and question focus, then
click **Generate MCQs**. The app retrieves the latest unfinished matching set
from your account, including after a page refresh. Completed/released sets are
not reused as unfinished work.

Saved passing AI reviews are reused. Local validation runs again so an old failed
report or changed duplicate corpus cannot trap the retry. Numbered phase/section
labels alone are not treated as arithmetic. Genuine arithmetic still needs a
supported mathematical check.

The app replaces failed questions in up to five rounds per click, preserving the
passing questions. Replacements receive normal AI review and the full set is
validated again. Only the complete requested count can open as an exam. If checks
still fail, the page lists the affected question numbers and reasons without
revealing answers. A short source may not support enough distinct questions;
choose a broader topic or a richer document if replacements keep failing.

A quota, connectivity or provider failure stops preparation and retains saved
work. Retry the same settings after resolving it. Replacement generation consumes
API quota; local validation and reading saved batches do not.


## Gemini preparation speed

Gemini preparation runs in bounded waves of at most three questions. A shared
backend limit caps generation and verification work together at three jobs;
request starts still use the configured `GEMINI_REQUESTS_PER_MINUTE` pacing
(default 12). The blind answer and critique remain separate calls for each
question. Local Ollama and embedding work remain serialized to limit RAM use.

The current wave finishes saving successful results before an error is shown;
no later wave starts after an error. Retrying reuses the saved questions/reviews.
Validation runs after generation and verification, and the requested full count
must still pass before the exam opens. Multiple tabs share the backend limit.

This overlaps network waits; it does not increase Google quota or guarantee a
completion time. Provider latency, retries, source coverage and replacements can
still extend a run. Restart the backend and refresh the browser after this update.


## Required feedback after a test

New tests show **Rate your test** as soon as the results are released. The score,
correct answers and explanations remain visible below the form, so students can
review them before rating. All six ratings are required: question quality,
explanation clarity, relevance to the source, difficulty fit, ease of use and
overall experience. Choose 1 (Very poor) through 5 (Excellent); nothing is
preselected. Each category has an optional suggestion of up to 500 characters.

Feedback is saved against the student's attempt and survives a refresh. It does
not change the score and makes no AI calls. The server requires pending feedback
before starting the next classroom or private test; the generation page checks
this before spending API quota. My feedback links to pending and saved surveys.
Earlier attempts created before migration 016 remain optional. For classroom
tests that release results after closing, the survey appears after results are
released, so explanations can be rated fairly.

## Which project folder to start

The configured installation on this laptop is `%USERPROFILE%\adaptive-mcq`.
Run `Start-Project.cmd` there. The Desktop source copy forwards to that installed
copy when the Desktop copy has no Python environment or `.env` configuration.
It does not copy credentials or databases between folders. A fully configured
Desktop copy continues to start itself. Read the final **Project folder:** line
to identify the installation that is actually starting.


## Questions are verified, then preparation starts again

AI review is followed by local source, duplicate and answerability checks. A PASS
from the verifier alone does not mean an exam is ready. If local checks fail,
preparation replaces only the failed questions in at most five rounds per click.
The page lists the question numbers and reasons and labels replacement work.

Saved originals remain available until each replacement has been successfully
saved. An overloaded provider can pause this step, but the saved count no longer
drops to make it look like the entire exam disappeared. Retry the same settings
to continue pending replacements with the same request keys. Passing questions
and their reviews are reused. Replacements still need review, and the entire
set is checked again for duplicates before opening the full requested exam.
If all checks passed and only the exam-opening request failed, retrying does not
regenerate questions or repeat their AI reviews.


For replacement questions, generation prioritizes previous candidates for the
same question slot in its exclusion list and rotates the relevant source
passages. The replacement prompt requests a different supported fact, not a
rewording of a rejected question. Only failed slots are generated and reviewed
again; all selected questions receive fresh local validation before the exam
opens. The five-round limit bounds extra API usage. Quota, overload, insufficient
source evidence or repeated failures can still pause preparation. Failed drafts
remain saved for traceability but are excluded from the exam. No checks are
bypassed and the app never silently starts a smaller test.


## Temporary Gemini verifier overload

A Google 503/overload response means the provider could not complete that request;
it is not a judgement that the question is wrong. The app now retries temporary
cloud overload, connectivity and service errors within the failed review stage,
with up to two extra calls shared across the review and 10/20-second backoff.
A successful blind answer is retained when the critique needs retrying. Timeout
recovery remains limited to one extra call and shares the overall retry budget.
All calls still obey the configured shared requests-per-minute limit.

Provider Retry-After delays are respected. A delay over 60 seconds, exhausted
retry budget, or insufficient remaining request time returns a resumable error
instead of waiting indefinitely. The review has a 420-second scheduling budget
below the browser timeout; this is a ceiling, not an expected duration. Invalid
keys, quota exhaustion, malformed output and failed evidence checks are not
repeated as transient network failures.

Before review, temporary readiness failures are retried twice with 5/15-second
waits. Leaving the page cancels those waits. Successful review reports and all
saved questions remain available when another question fails. Retry the same
settings to continue only missing reviews. No checks are skipped and no mock
answers are substituted. Restart the backend and refresh the browser to load
this change. Persistent Google outages can still pause preparation.


## Google sign-in

See [Google sign-in setup](google-signin.md). Run `Configure-Google.cmd` with a
Google OAuth Web Client ID after stopping the project. A Gemini API key is not
an OAuth Client ID. Email/password login remains available.

## Forgot password email

Run `Configure-Email.cmd` while the app is stopped to configure a Gmail sender and its App Password in a masked local window. See [Password recovery setup](password-recovery.md).


## Sign-in while a tab is open

The 30 October update renews valid sessions before expiry and restores login on
refresh in the same tab. Migration 019 and auth grants are required. See
[browser sessions](browser-sessions.md) for behavior and tests.

## A child stops immediately after startup

Check the specific frontend/API log named by the launcher. `Port 5173 is already in use`
means another frontend is bound to that port, possibly on IPv6 localhost (`::1`).
Stop its original launcher with Ctrl+C, then run `Start-Project.cmd` once.
Do not delete `data/operator.lock`, restart the database, or kill unrelated Node processes.
The launcher now probes both IPv4 and IPv6 addresses and verifies a per-launch response
marker before declaring the frontend ready. It reports the failed child and its log path.

## Teacher signup and college ID photos

Open the normal signup page and choose Teacher. After signing in, add a college ID photo;
no owner invitation or approval is needed. Migration 023 enables post-login
teacher signup for email/password and Google. See [teacher signup and document formats](document-formats-and-onboarding.md).
Existing teacher logins and normal student signup continue to work.

