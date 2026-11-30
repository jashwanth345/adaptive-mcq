export function teacherInvite(hash: string, state?: unknown): string {
  const stored = state && typeof state === 'object' && 'teacherInvite' in state ? (state as { teacherInvite?: unknown }).teacherInvite : undefined;
  const value = new URLSearchParams(hash.replace(/^#/, '')).get('teacher_invite') ?? stored;
  return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value) ? value : '';
}
