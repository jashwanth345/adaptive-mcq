export type Role = 'teacher' | 'student';
export interface User { id: string; email: string; display_name: string; roles: Role[]; created_at: string; teacher_profile_required?: boolean }
export interface Login { access_token: string; token_type: 'bearer'; expires_in: number; user: User }
export class ApiError extends Error {
  constructor(public status: number, public code: string, public requestId?: string, public retryAfter?: number) {
    super(code); this.name = 'ApiError';
  }
}

export function errorMessage(error: unknown): string {
  if (!(error instanceof ApiError)) return 'Something went wrong. Please try again.';
  const googleErrors: Record<string, string> = {
    DOCUMENT_FORMAT_UNSUPPORTED: 'Choose PDF, Word (.docx), PowerPoint (.pptx), ODT, TXT or Markdown. Save old .doc files as .docx first.',
    INVALID_DOCUMENT: 'This document is unreadable or its content does not match the file type. Try saving a fresh copy.',
    DOCUMENT_NO_TEXT: 'No readable text was found. For image-only documents, export to PDF for scanned-page recognition.',
    DOCUMENT_TEXT_LIMIT: 'This document contains too much text or expanded data. Split it into smaller files.',
    DOCUMENT_PAGE_LIMIT: 'Use a document with at most 100 pages, slides or extracted sections.',

    RECOVERY_UNAVAILABLE: 'Email recovery is not available yet. Ask the app administrator to set it up.',
    RECOVERY_ORIGIN: 'Open password recovery from the application address.',
    RESET_INVALID: 'This reset link is invalid, expired or already used. Request a new link.',
    GOOGLE_DISABLED: 'Google sign-in is not configured yet. You can use email and password.',
    GOOGLE_UNAVAILABLE: 'Google sign-in could not connect. Retry or use email and password.',
    GOOGLE_INVALID: 'Google sign-in expired or could not be verified. Please start again.',
    GOOGLE_ORIGIN: 'Please open sign-in from the application address.',
    GOOGLE_PASSWORD_REQUIRED: 'Enter your existing Adaptive MCQ password to connect Google to your account.',
    GOOGLE_PASSWORD_INVALID: 'That account password is incorrect. Please try again.',
    GOOGLE_CONFLICT: 'This account is already connected. Use the original Google account or your password.',
  };
  if (googleErrors[error.code]) return googleErrors[error.code];
  if (error.code === 'ANALYTICS_NOT_FOUND') return 'This assessment is unavailable to your account.';
  if (error.code === 'EVALUATION_LIMIT') return 'You have reached the limit of 20 saved smoke checks. Use the separate local research harness for further experiments.';
  if (error.code === 'EVALUATION_NOT_FOUND') return 'This evaluation or assessment is unavailable to your account.';
  if (error.code === 'EVALUATION_EXPORT_LIMIT') return 'This export exceeds 10,000 eligible events. Select fewer assessments.';
  const feedbackErrors: Record<string, string> = { FEEDBACK_NOT_FOUND: 'This completed attempt or owned report is unavailable.', FEEDBACK_STALE: 'New feedback or another decision changed this review. Reload before continuing.', FEEDBACK_KEY_CONFLICT: 'This retry belongs to different feedback. Refresh and try again.', FEEDBACK_CONFIRMED: 'This defect is confirmed. Correct a new version; the old version stays quarantined.', FEEDBACK_INVALID: 'Check the category, rating and review note.', FEEDBACK_FORBIDDEN: 'An active authorized account is required.' };
  if (feedbackErrors[error.code]) return feedbackErrors[error.code];
  const teacherErrors: Record<string, string> = {
    TEACHER_REVIEW_NOT_FOUND: 'This question is not available to your account.',
    TEACHER_REVIEW_FORBIDDEN: 'An active owning teacher account is required.',
    TEACHER_REVIEW_STALE: 'A newer version exists or the question was archived. Refresh and open the latest version.',
    TEACHER_REVIEW_KEY_CONFLICT: 'This retry belongs to another action. Reopen the question before trying again.',
    TEACHER_REVIEW_REJECTED: 'This version was rejected. Save a corrected version before approving.',
    TEACHER_APPROVAL_BLOCKED: 'Approval is blocked. Test content cannot be approved; AI drafts need fresh passing review and validation.',
    TEACHER_REVIEW_INVALID: 'Check the edit fields and include a review note.',
  };
  if (teacherErrors[error.code]) return teacherErrors[error.code];
  const generatorErrors: Record<string, string> = {
    WEB_SEARCH_NOT_CONFIGURED: 'Topic search is not configured on this installation. Run Configure-Search.cmd and restart the app.',
    WEB_KEY_INVALID: 'Google Search rejected the saved search key. Update it with Configure-Search.cmd.',
    WEB_RATE_LIMITED: 'Google Search quota was reached. Wait before trying topic search again.',
    WEB_BUSY: 'Another search task is already running. Wait for it to finish, then retry.',
    WEB_TIMEOUT: 'Topic search took too long. Please retry; your existing documents are unchanged.',
    WEB_UNAVAILABLE: 'Google Search or one of its public sources is temporarily unavailable. Retry in a moment.',
    WEB_INVALID_RESPONSE: 'The search service returned an unusable response. Try a more specific topic.',
    WEB_INSUFFICIENT_SOURCES: 'Search results did not contain enough readable text. Some sites block access to their pages. Try a broader or more specific topic.',
    WEB_GENERATOR_INSUFFICIENT_EVIDENCE: 'The public sources do not support another distinct question for this topic. Search again with a focused topic such as “Cricket rules and scoring”. Saved questions are kept.',
    WEB_SOURCE_NOT_FOUND: 'These saved web sources are no longer available. Search for the topic again.',
    WEB_STORAGE_UNAVAILABLE: 'The research could not be saved locally. Check disk space and folder permissions.',
    WIKI_UNAVAILABLE: 'Wikipedia could not be reached. Check your internet connection and try again.',
    WIKI_ACCESS_DENIED: 'Wikipedia temporarily rejected the app request. Retry later or contact the app administrator.',
    WIKI_RATE_LIMITED: 'Wikipedia search is temporarily rate-limited. Wait a little and retry.',
    WIKI_ARTICLE_REQUIRED: 'Search Wikipedia, choose the right article, and load it before generating questions.',
    WIKI_TIMEOUT: 'Wikipedia search took too long. Try again in a moment.',
    WIKI_BUSY: 'A source search is already running. Wait for it to finish, then retry.',
    WIKI_ARTICLE_NOT_FOUND: 'That Wikipedia page is no longer available. Search again and choose another article.',
    WIKI_INSUFFICIENT_CONTENT: 'This Wikipedia article does not have enough readable content for question generation. Choose a fuller article or ask for fewer questions.',
    WIKI_SOURCE_NOT_FOUND: 'The selected Wikipedia article is no longer available in your saved materials. Search and prepare it again.',
    WIKI_STORAGE_UNAVAILABLE: 'The Wikipedia article could not be saved locally. Check disk space and folder permissions.',
    EXAM_NOT_READY: 'Some questions did not pass the quality checks, so the full exam could not open. No smaller exam was started. Your prepared questions are saved. Automatic replacements also failed checks; see the reasons below. Retry preparation or choose a broader topic or document.',
    GENERATOR_DISABLED: 'Draft generation is disabled in local settings.',
    GENERATOR_BUSY: 'Another local search or generation task is running. Wait and retry.',
    GENERATOR_LOW_MEMORY: 'Not enough free RAM for the local model. Test mode is available without LLM inference.',
    GENERATOR_MODEL_MISSING: 'The configured model is unavailable. Check the model identifier and provider access.',
    GENERATOR_MODEL_UNSUPPORTED: 'This model is outside the current lightweight adapter’s supported configuration.',
    GENERATOR_TOKENIZER_MISSING: 'The local tokenizer needs setup before AI drafts can run.',
    GENERATOR_OFFLINE: 'The configured AI service cannot be reached. Check the internet connection for Gemini or the local Ollama service.',
    GENERATOR_SERVICE_ERROR: 'The configured AI service could not complete this request.',
    GENERATOR_OVERLOADED: 'The configured model is temporarily unavailable or overloaded. Wait before retrying. Changing your API key is not required for this error.',
    GENERATOR_TIMEOUT: 'The AI service exceeded its time limit. Previously saved questions are retained. Retry when the connection recovers.',
    GENERATOR_TRUNCATED: 'The model stopped before completing a draft. No incomplete draft was saved.',
    GENERATOR_API_KEY_MISSING: 'The AI provider needs an API key. Run its configuration script on the server, then restart the application.',
    GENERATOR_API_KEY_INVALID: 'The configured AI provider rejected its API key. Update it on the server.',
    GENERATOR_API_ACCESS_DENIED: 'Google denied API access. Check the API key restrictions, project permissions and service availability.',
    GENERATOR_RATE_LIMITED: 'AI provider quota or rate limit reached. Wait and check the provider quota before retrying.',
    GENERATOR_CLOUD_DISABLED: 'Cloud AI is disabled in server settings. Configure Gemini explicitly before using it.',
    GENERATOR_REQUEST_REJECTED: 'The AI provider rejected the generation request.',
    GENERATOR_BLOCKED: 'Gemini did not return a complete usable answer. No generated content was saved.',
    GENERATOR_CONTEXT_MISMATCH: 'The model’s context count did not match the source budget. No draft was saved.',
    GENERATOR_CONTEXT_LIMIT: 'The selected text exceeds the supported model context budget.',
    GENERATOR_INVALID_OUTPUT: 'The model response did not meet the question format. No draft was saved.',
    GENERATOR_RESPONSE_TOO_LARGE: 'The model response exceeded the safe size limit.',
    GENERATOR_INSUFFICIENT_EVIDENCE: 'No question was saved because the selected passages did not provide enough evidence for this topic. Enter a specific subject discussed in the PDF, such as “AI portfolio builder”; a heading such as “Abstract” may be too general.',
    GENERATOR_EVIDENCE_MISMATCH: 'The AI could not provide an exact supporting quote for this question. No draft was saved for this question; earlier questions are retained. Click Generate again with the same settings to resume.',
    GENERATOR_KEY_CONFLICT: 'This retry belongs to different draft settings. Refresh the page before starting a new draft.',
    GENERATOR_DRAFT_NOT_FOUND: 'This private draft is not available to your account.',
  };
  if (generatorErrors[error.code]) return generatorErrors[error.code];
  if (error.code === 'VALIDATION_BUSY') return 'Another local operation is running. Wait and retry validation.';
  if (error.code === 'VALIDATION_KEY_CONFLICT') return 'This retry belongs to another draft. Reopen the draft and run validation again.';
  const verifierErrors: Record<string, string> = {
    VERIFIER_REQUEST_REJECTED: 'Your questions are saved. The AI provider rejected a verification request. Open Support details for the request ID. Retry with the same settings to resume.',
    VERIFIER_INVALID_OUTPUT: 'Your questions are saved. The verifier could not return a valid review. Retry with the same settings to resume.',
    VERIFIER_OVERLOADED: 'Your generated question is saved. The verifier is temporarily unavailable or overloaded. Verification is pending. Retry the same settings after the service recovers; saved questions and completed reviews will be reused.',
    VERIFIER_TIMEOUT: 'Your generated question is saved, but the verifier exceeded its time limit. No review report was saved for this question. Retry the same settings; other completed reviews are retained.',
    VERIFIER_SERVICE_ERROR: 'Your generated question is saved, but the AI service could not finish its review. Verification is pending; retry later.',
    VERIFIER_DISABLED: 'New review reports are disabled in local settings.',
    VERIFIER_TEST_DRAFT: 'Test-generated drafts can receive test reviews only. No AI review was run.',
    VERIFIER_BUSY: 'Another local indexing, generation or review task is running. Wait and retry.',
    VERIFIER_KEY_CONFLICT: 'This retry belongs to different review settings. Reopen the draft to start a new review.',
    VERIFIER_EVIDENCE_MISMATCH: 'The verifier quoted text outside the saved source excerpt. No report was saved.',
    VERIFIER_MODEL_CHANGED: 'The reported model version changed between review stages. No report was saved.',
    VERIFIER_UNSUPPORTED_TYPE: 'This review adapter supports conceptual questions only. Numerical and code checks are planned.',
    VERIFIER_CONTEXT_LIMIT: 'The complete question and source do not fit the configured review context.',
  };
  if (verifierErrors[error.code]) return verifierErrors[error.code];
  if (error.code.startsWith('VERIFIER_')) {
    const message = generatorErrors[error.code.replace('VERIFIER_', 'GENERATOR_')];
    if (message) return message.replaceAll('draft', 'review report').replaceAll('question format', 'review format');
  }
  const ragErrors: Record<string, string> = {
    GENERATOR_REAL_REQUIRED: 'Real AI generation and verification are not both enabled. Test drafts cannot be used as educational MCQs.',
    GENERATOR_DUPLICATE: 'The model repeated an earlier question. Your saved questions are retained; change the topic or try a new batch.',
    EMBEDDING_LOW_MEMORY: 'Not enough free RAM for local semantic search. Close other applications and retry.',
    EMBEDDING_NOT_INSTALLED: 'The local search model is not installed. Follow the RAG setup guide to prepare it once.',
    EMBEDDING_FAILED: 'The local search model could not run. Check the model files and local setup, then retry.',
    EMBEDDING_TIMEOUT: 'Local indexing or search took too long. Try a smaller document and close other heavy applications.',
    RAG_BUSY: 'Another local search or indexing task is running. Wait for it to finish, then retry.',
    RAG_NOT_INDEXED: 'Prepare each selected document for search first.',
    RAG_CHUNK_LIMIT: 'This document has no passages or exceeds the indexing limit. Try a smaller PDF.',
  };
  if (ragErrors[error.code]) return ragErrors[error.code];
  const pdfErrors: Record<string, string> = {
    PDF_REQUIRED: 'Choose a PDF document.', INVALID_PDF: 'This file could not be read as a valid PDF. Export it again and retry.',
    ENCRYPTED_PDF: 'Password-protected PDFs are not supported. Upload an unencrypted copy you are allowed to use.',
    PDF_NO_TEXT: 'No extractable text was found. Use a clearer scan or export a PDF with selectable text. Scans require installed Windows OCR.',
    PDF_OCR_UNAVAILABLE: 'This scan needs offline text recognition. Windows OCR could not run. Use a PDF with selectable text, or check that a Windows OCR language is installed.',
    PDF_OCR_PAGE_LIMIT: 'Use at most 10 scanned pages per upload. Split this scan into smaller PDFs.',
    PDF_PAGE_LIMIT: 'Use a PDF with 1–100 pages.', PDF_TEXT_LIMIT: 'This document contains too much text. Split it into smaller PDFs.',
    PDF_TOO_LARGE: 'Choose a document no larger than 5 MiB.', PDF_BUSY: 'Another document is being processed. Wait for it to finish, then retry.',
    PDF_TIMEOUT: 'PDF processing reached its time limit. Close heavy applications and retry, or split the PDF into fewer pages.', PDF_UPLOAD_TIMEOUT: 'The upload took too long. Try again with a smaller PDF.',
    MATERIAL_QUOTA: 'Your local library has reached its limit of 50 documents or 100 MiB. Contact the project administrator.',
    MATERIAL_NOT_FOUND: 'This material or page is not available to your account.', UPLOAD_STORAGE_UNAVAILABLE: 'Local file storage is unavailable. Check disk space and folder permissions.',
  };
  if (pdfErrors[error.code]) return pdfErrors[error.code];
  const attemptErrors: Record<string, string> = { TEST_FEEDBACK_REQUIRED: 'Please complete the required feedback for your previous test before starting another. Open My feedback or your completed attempt.', TEST_FEEDBACK_NOT_READY: 'Test feedback is available after submission and release of explanations.', TEST_FEEDBACK_ALREADY_SAVED: 'Feedback was already submitted for this test. Reload to view your saved ratings.', ATTEMPT_NOT_FOUND: 'This attempt is unavailable to your account.', ATTEMPT_UNAVAILABLE: 'This assessment cannot start now. Check admission, remaining attempts and question eligibility with your teacher.', ATTEMPT_STALE: 'Newer progress was saved in another tab. Reload the saved attempt before continuing.', ATTEMPT_KEY_CONFLICT: 'This action conflicts with a previous request. Reload your saved attempt.', ATTEMPT_FINISHED: 'This attempt has already ended. Reload to view its status.', PRACTICE_BLOCKED: 'Every selected question needs passing AI verification and fresh validation. Review failed questions before starting this practice set.' };
  if (attemptErrors[error.code]) return attemptErrors[error.code];
  const assessmentErrors: Record<string, string> = { ASSESSMENT_BLOCKED: 'Publication is blocked. All questions need current teacher approval and fresh passing checks. Test content cannot be published.', ASSESSMENT_STALE: 'This assessment changed or is no longer editable. Refresh it before continuing.', ASSESSMENT_KEY_CONFLICT: 'This action conflicts with an earlier request. Refresh and try again.', ASSESSMENT_QUESTION_UNAVAILABLE: 'A selected question is unavailable or has a newer version. Refresh the question list.', ASSESSMENT_NOT_FOUND: 'This assessment is unavailable to your account.', PARTICIPANT_UNAVAILABLE: 'No active student account matches that email. Ask the student to register first.', PARTICIPANT_LIMIT: 'This assessment has reached its limit of 200 participants.', ASSESSMENT_UNAVAILABLE: 'This code cannot grant access. Check the code and ask your teacher to confirm your email is allowed and the assessment is open.', CODE_RATE_LIMIT: 'Too many code checks. Wait one minute before trying again.' };
  if (assessmentErrors[error.code]) return assessmentErrors[error.code];
  if (error.code === 'STUDENT_PROFILE_UNAVAILABLE') return 'Your student profile is unavailable. Ask your project administrator to check your account.';
  if (error.code === 'DUPLICATE_COURSE') return 'You already have a course with this title. Open the existing course or choose a different title.';
  if (error.code === 'DUPLICATE_TOPIC') return 'This topic already exists in the course.';
  if (error.code === 'TOPIC_LIMIT') return 'This course has reached the limit of 100 topics.';
  if (error.code === 'COURSE_NOT_FOUND') return 'This course is no longer available to your account.';
  if (error.status === 401) return 'Your sign-in details could not be verified. Please try again.';
  if (error.status === 403) return 'This account does not have access to that workspace.';
  if (error.status === 409) return 'This email cannot be registered. Try signing in or use another email.';
  if (error.status === 429) return `Too many attempts. Please wait${error.retryAfter ? ` about ${Math.ceil(error.retryAfter / 60)} minute(s)` : ' a few minutes'} before trying again.`;
  if (error.code === 'REQUEST_TIMEOUT') return 'The request took too long to send. Please try again.';
  if (error.code === 'REQUEST_TOO_LARGE') return 'This request is too large. Reduce the amount of text and try again.';
  if (error.status === 422) return 'Check the form fields and their requirements, then try again.';
  if (error.status === 503) return 'The local service is not ready. Check that the backend and database are running, then try again.';
  if (error.code === 'TIMEOUT') return 'The local service took too long to respond. Please try again.';
  if (error.status === 0) return 'Cannot reach the local service. Start the backend and try again.';
  return 'The request could not be completed. Please try again.';
}

// Fixed same-origin paths avoid sending bearer tokens to a configured cloud URL.
export interface RequestOptions { token?: string; body?: unknown; method?: 'GET' | 'POST'; signal?: AbortSignal }
export async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const identityPath = /^\/(auth\/(register|register-teacher|teacher-profile|google\/(config|challenge|login)|forgot-password|reset-password|login|me|renew|logout|logout-all|change-password)|roles\/(student|teacher)|health\/ready)$/.test(path);
  const teacherPath = /^\/teacher\/(dashboard|courses(?:\?offset=\d+&limit=\d+|\/[a-fA-F0-9-]{36}(?:\/topics)?)?)$/.test(path);
  const studentPath = /^\/student\/(dashboard|preferences|attempts(?:\?offset=\d+&limit=\d+)?)$/.test(path);
  const materialPath = /^\/materials(?:\?(?:title=[^#\r\n]*|offset=\d+&limit=\d+)|\/[a-fA-F0-9-]{36}(?:\?page=\d+)?)?$/.test(path);
  const ragPath = /^\/rag\/(search|materials\/[a-fA-F0-9-]{36}(?:\/index)?)$/.test(path);
  const generatorPath = /^\/generator\/(batches\/resume|status|web-topic(?:\/[a-fA-F0-9-]{36})?|wiki-search|wiki-topic(?:\/[a-fA-F0-9-]{36})?|drafts(?:\?offset=\d+&limit=\d+|\/[a-fA-F0-9-]{36})?)$/.test(path);
  const verifierPath = /^\/verifier\/(status|drafts\/[a-fA-F0-9-]{36}\/reports(?:\?offset=\d+&limit=\d+)?)$/.test(path);
  const validationPath = /^\/validation\/(math-check|drafts\/[a-fA-F0-9-]{36}\/reports(?:\?offset=\d+&limit=\d+)?)$/.test(path);
  const teacherReviewPath = /^\/teacher\/reviews(?:\?offset=\d+&limit=\d+|\/[a-fA-F0-9-]{36}(?:\/(?:edits|decisions|versions(?:\?offset=\d+&limit=\d+)?))?)?$/.test(path);
  const assessmentPath = /^\/teacher\/assessments(?:\?offset=\d+&limit=\d+|\/[a-fA-F0-9-]{36}(?:\/(?:save|publish|rotate|revoke|close|participants))?)?$/.test(path) || /^\/student\/assessments(?:\?offset=\d+&limit=\d+|\/join)?$/.test(path);
  const attemptPath = /^\/student\/(?:attempts\/[a-fA-F0-9-]{36}(?:\/(?:save|submit))?|assessments\/[a-fA-F0-9-]{36}\/attempts|practice\/(?:sets\/)?start|learning)$/.test(path);
  const testFeedbackPath = /^\/student\/(?:test-feedback|attempts\/[a-fA-F0-9-]{36}\/test-feedback)$/.test(path);
  const feedbackPath = /^\/(?:student\/feedback(?:\?offset=\d+&limit=\d+)?|student\/attempts\/[a-fA-F0-9-]{36}\/feedback|feedback\/reviews(?:\/[a-fA-F0-9-]{36}(?:\/decisions)?)?(?:\?offset=\d+&limit=\d+)?)$/.test(path);
  const analyticsPath = /^\/(?:student\/analytics|teacher\/analytics|teacher\/assessments\/[a-fA-F0-9-]{36}\/analytics)(?:\?offset=\d+&limit=\d+(?:&ranking=(?:true|false))?)?$/.test(path);
  const evaluationPath = /^\/teacher\/evaluation\/(?:runs(?:\/[a-fA-F0-9-]{36}(?:\/review-pack)?)?|adaptive-export)$/.test(path);
  if (!testFeedbackPath && !evaluationPath && !analyticsPath && !feedbackPath && !attemptPath && !assessmentPath && !identityPath && !teacherPath && !studentPath && !materialPath && !ragPath && !generatorPath && !verifierPath && !validationPath && !teacherReviewPath) throw new Error('Unsupported API path');
  const pdf = options.body instanceof Blob;
  if (pdf && !path.startsWith('/materials?title=')) throw new Error('Unsupported upload path');
  const controller = new AbortController();
  let timedOut = false;
  const abort = () => controller.abort();
  if (options.signal?.aborted) abort();
  options.signal?.addEventListener('abort', abort, { once: true });
  const timeoutMs = path === '/generator/web-topic' ? 90_000 : path === '/generator/wiki-search' ? 20_000 : path === '/generator/wiki-topic' ? 60_000 : (generatorPath || verifierPath) && options.body !== undefined ? 510_000 : ragPath && options.method === 'POST' || path === '/rag/search' ? 210_000 : pdf ? 120_000 : 15_000;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
  try {
    const response = await fetch(`/api/v1${path}`, {
      method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
      headers: { ...(options.body === undefined ? {} : { 'Content-Type': pdf ? (options.body as Blob).type || 'application/octet-stream' : 'application/json' }), ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}) },
      body: options.body === undefined ? undefined : pdf ? options.body as Blob : JSON.stringify(options.body),
      credentials: path.startsWith('/auth/google/') ? 'same-origin' : 'omit', cache: 'no-store', redirect: 'error', signal: controller.signal,
    });
    if (!response.ok) {
      const payload = await response.json().catch(() => null);
      const wait = Number(response.headers.get('Retry-After'));
      throw new ApiError(response.status, typeof payload?.error?.code === 'string' ? payload.error.code : 'REQUEST_FAILED', response.headers.get('X-Request-ID') ?? undefined, wait > 0 && Number.isFinite(wait) ? wait : undefined);
    }
    if (response.status === 204) return undefined as T;
    return await response.json() as T;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (options.signal?.aborted) throw new DOMException('Request cancelled', 'AbortError');
    throw new ApiError(0, timedOut ? 'TIMEOUT' : 'UNREACHABLE');
  } finally {
    clearTimeout(timer); options.signal?.removeEventListener('abort', abort);
  }
}


