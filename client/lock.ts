// Lightweight, local-only note locking — a working aid, not security.
//
//  - Which notes are locked lives in localStorage, so it never touches the
//    .md files and never gets pushed to GitHub.
//  - The one workspace password lives server-side in .env (DAFFODIL_PASSWORD);
//    the browser only ever asks the server "is this password right?".
//  - Note content stays plaintext on disk. This just gates opening in the UI.

const STORE_KEY = 'daffodil:locked';

function load(): Set<string> {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    return new Set(raw ? (JSON.parse(raw) as string[]) : []);
  } catch {
    return new Set();
  }
}

function persist(set: Set<string>): void {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify([...set]));
  } catch {
    /* storage full / unavailable — locking is best-effort */
  }
}

export function isLocked(path: string): boolean {
  return load().has(path);
}

export function setLocked(path: string, locked: boolean): void {
  const set = load();
  if (locked) set.add(path);
  else set.delete(path);
  persist(set);
}

/** Is a workspace password configured server-side? Controls whether locking is offered. */
export async function fetchLockEnabled(): Promise<boolean> {
  try {
    const res = await fetch('/api/lock-config');
    if (!res.ok) return false;
    return ((await res.json()) as { enabled?: boolean }).enabled === true;
  } catch {
    return false;
  }
}

/** Ask the server whether the given password matches DAFFODIL_PASSWORD. */
export async function verifyPassword(password: string): Promise<boolean> {
  try {
    const res = await fetch('/api/verify-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    });
    if (!res.ok) return false;
    return ((await res.json()) as { ok?: boolean }).ok === true;
  } catch {
    return false;
  }
}
