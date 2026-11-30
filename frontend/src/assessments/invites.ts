const codePattern = /^MCQ(?:-[A-F0-9]{4}){5}$/i;
export function inviteCode(hash: string, state?: unknown): string {
  const fromState = state && typeof state === 'object' && 'assessmentInvite' in state ? (state as { assessmentInvite?: unknown }).assessmentInvite : null;
  const value = typeof fromState === 'string' ? fromState : new URLSearchParams(hash.replace(/^#/, '')).get('invite');
  return typeof value === 'string' && codePattern.test(value) ? value.toUpperCase() : '';
}
export function assessmentInviteLink(code: string): string {
  return `${window.location.origin}/join-assessment#invite=${encodeURIComponent(code)}`;
}
