import express, { NextFunction, Request, Response } from 'express';
import path from 'path';
import fs from 'fs/promises';
import fssync from 'fs';
import crypto from 'crypto';
import os from 'os';
import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

// Load .env natively (Node 20.12+), no dependency. A missing file is fine.
try {
  (process as unknown as { loadEnvFile?: (p?: string) => void }).loadEnvFile?.();
} catch {
  /* no .env present — locking is simply disabled */
}

// One optional workspace password for the local "lock notes" feature. When
// unset, locking is disabled. It lives here (env), never in the note files.
const LOCK_PASSWORD: string = process.env.DAFFODIL_PASSWORD || '';

// --- Config ---------------------------------------------------------------
// Persistent settings live OUTSIDE the repo, in the user's home folder.
const CONFIG_DIR: string = path.join(os.homedir(), '.daffodil');
const CONFIG_FILE: string = path.join(CONFIG_DIR, 'config.json');

interface Config {
  notesDir?: string;
}

function readConfig(): Config {
  try {
    return JSON.parse(fssync.readFileSync(CONFIG_FILE, 'utf8')) as Config;
  } catch {
    return {};
  }
}

function writeConfig(cfg: Config): void {
  fssync.mkdirSync(CONFIG_DIR, { recursive: true });
  fssync.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
}

/** Expand a leading ~ and resolve to an absolute path. */
function resolveVault(input: string): string {
  const expanded = input.startsWith('~')
    ? path.join(os.homedir(), input.slice(1))
    : input;
  return path.resolve(expanded);
}

// Where your notes live. Precedence: CLI arg → NOTES_DIR env → saved setting.
// There is NO in-repo default: notes never live inside the app. Until a vault
// is chosen (in the app or via the above), NOTES_DIR is null and the file APIs
// report that setup is required. It's `let` so the setting can switch at runtime.
const initialVault: string =
  process.argv[2] || process.env.NOTES_DIR || readConfig().notesDir || '';
let NOTES_DIR: string | null = initialVault ? resolveVault(initialVault) : null;

// 4657 = "INKP" on a phone keypad. A quiet port that won't collide with the
// usual 3000/8000/8080 dev servers. Override with PORT=… if you need to.
const PORT: number = Number(process.env.PORT) || 4657;

// Make sure a pre-configured vault folder exists (it's the user's own folder).
if (NOTES_DIR && !fssync.existsSync(NOTES_DIR)) {
  fssync.mkdirSync(NOTES_DIR, { recursive: true });
}

const app = express();

// The API has no login, so only this machine's own pages may use it. Checking
// Host blocks DNS rebinding; checking Origin blocks requests from other sites.
const LOCAL_URLS = ['localhost', '127.0.0.1'].map((h) => new URL(`http://${h}:${PORT}`));
const ALLOWED_HOSTS = new Set(LOCAL_URLS.map((u) => u.host));
const ALLOWED_ORIGINS = new Set(LOCAL_URLS.map((u) => u.origin));

app.use((req: Request, res: Response, next: NextFunction) => {
  const { host, origin } = req.headers;
  if (!host || !ALLOWED_HOSTS.has(host) || (origin && !ALLOWED_ORIGINS.has(origin))) {
    return res.status(403).json({ error: 'Forbidden.' });
  }
  return next();
});

app.use(express.json({ limit: '5mb' }));
app.use(express.static(path.join(__dirname, '..', 'public')));

// Serve the markdown renderer straight from the installed package,
// so the app works offline with no CDN.
app.get('/vendor/marked.js', (_req: Request, res: Response) => {
  res.type('application/javascript');
  res.sendFile(require.resolve('marked/marked.min.js'));
});

// --- Types ----------------------------------------------------------------
type TreeNode =
  | { type: 'file'; name: string; path: string }
  | { type: 'folder'; name: string; path: string; children: TreeNode[] };

// --- Safety: keep every path inside NOTES_DIR -----------------------------
function safeResolve(relPath: string | undefined): string {
  if (!NOTES_DIR) throw new Error('No vault selected');
  const target = path.resolve(NOTES_DIR, '.' + path.sep + (relPath || ''));
  if (target !== NOTES_DIR && !target.startsWith(NOTES_DIR + path.sep)) {
    throw new Error('Path escapes notes directory');
  }
  return target;
}

// --- Folder tree ----------------------------------------------------------
async function buildTree(absDir: string, relDir = ''): Promise<TreeNode[]> {
  const entries = await fs.readdir(absDir, { withFileTypes: true });
  const folders: TreeNode[] = [];
  const files: TreeNode[] = [];

  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue; // skip hidden
    // Hide the vault's top-level README from the sidebar listing.
    if (!relDir && entry.name.toLowerCase() === 'readme.md') continue;
    const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      folders.push({
        type: 'folder',
        name: entry.name,
        path: rel,
        children: await buildTree(path.join(absDir, entry.name), rel),
      });
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
      files.push({ type: 'file', name: entry.name, path: rel });
    }
  }

  const byName = (a: TreeNode, b: TreeNode): number =>
    a.name.localeCompare(b.name, undefined, { numeric: true });
  folders.sort(byName);
  files.sort(byName);
  return [...folders, ...files];
}

app.get('/api/tree', async (_req: Request, res: Response) => {
  if (!NOTES_DIR) {
    return res.status(409).json({ needsSetup: true, error: 'No vault selected.' });
  }
  try {
    return res.json(await buildTree(NOTES_DIR));
  } catch (err) {
    return res.status(500).json({ error: (err as Error).message });
  }
});

// --- Read a note ----------------------------------------------------------
app.get('/api/file', async (req: Request, res: Response) => {
  try {
    const rel = req.query.path as string | undefined;
    const abs = safeResolve(rel);
    const content = await fs.readFile(abs, 'utf8');
    // Last-modified time from the filesystem, for the "last edited" corner note.
    const stat = await fs.stat(abs);
    const modified = stat.mtimeMs ?? null;
    res.json({ path: rel, content, modified });
  } catch {
    res.status(404).json({ error: 'Could not read that note.' });
  }
});

// --- Save a note ----------------------------------------------------------
app.put('/api/file', async (req: Request, res: Response) => {
  try {
    const { path: rel, content } = req.body as { path?: string; content?: string };
    const abs = safeResolve(rel);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, content ?? '', 'utf8');
    res.json({ ok: true });
  } catch {
    res.status(400).json({ error: 'Could not save that note.' });
  }
});

// Starter content for a new note: empty. The title lives in the UI's inline
// title field (which is the filename), Obsidian-style — not in the body — so a
// fresh note opens to a blank page ready for writing.
function newNoteContent(_title: string): string {
  return '';
}

// --- Create a new note ----------------------------------------------------
app.post('/api/note', async (req: Request, res: Response) => {
  try {
    let rel = ((req.body as { path?: string }).path || '').trim();
    if (!rel) return res.status(400).json({ error: 'A name is required.' });
    if (!rel.toLowerCase().endsWith('.md')) rel += '.md';
    const abs = safeResolve(rel);
    if (fssync.existsSync(abs)) {
      return res.status(409).json({ error: 'A note with that name already exists.' });
    }
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, newNoteContent(path.basename(rel, '.md')), 'utf8');
    return res.json({ ok: true, path: rel });
  } catch {
    return res.status(400).json({ error: 'Could not create that note.' });
  }
});

// --- Create a new folder --------------------------------------------------
app.post('/api/folder', async (req: Request, res: Response) => {
  try {
    const rel = ((req.body as { path?: string }).path || '').trim();
    if (!rel) return res.status(400).json({ error: 'A name is required.' });
    const abs = safeResolve(rel);
    await fs.mkdir(abs, { recursive: true });
    return res.json({ ok: true, path: rel });
  } catch {
    return res.status(400).json({ error: 'Could not create that folder.' });
  }
});

// --- Move / rename a note or folder ---------------------------------------
// Drag-and-drop in the sidebar posts { from, to } as vault-relative paths.
// `to` is the destination *path* (parent folder + name), not just a folder.
app.post('/api/move', async (req: Request, res: Response) => {
  try {
    const { from, to } = req.body as { from?: string; to?: string };
    if (!from || !to) return res.status(400).json({ error: 'from and to are required.' });
    const absFrom = safeResolve(from);
    const absTo = safeResolve(to);
    if (absFrom === absTo) return res.json({ ok: true, path: to }); // no-op

    // Refuse to move a folder into itself or one of its own descendants.
    if (absTo === absFrom || absTo.startsWith(absFrom + path.sep)) {
      return res.status(400).json({ error: "Can't move a folder into itself." });
    }
    if (fssync.existsSync(absTo)) {
      return res.status(409).json({ error: 'Something with that name is already there.' });
    }
    await fs.mkdir(path.dirname(absTo), { recursive: true });
    await fs.rename(absFrom, absTo);
    return res.json({ ok: true, path: to });
  } catch {
    return res.status(400).json({ error: 'Could not move that item.' });
  }
});

// --- Delete a note --------------------------------------------------------
app.delete('/api/file', async (req: Request, res: Response) => {
  try {
    const rel = req.query.path as string | undefined;
    if (!rel) return res.status(400).json({ error: 'A path is required.' });
    const abs = safeResolve(rel);
    const stat = await fs.stat(abs);
    // This endpoint deletes notes only; folder removal stays a Finder task.
    if (!stat.isFile()) {
      return res.status(400).json({ error: 'Only notes can be deleted here.' });
    }
    await fs.unlink(abs);
    return res.json({ ok: true });
  } catch {
    return res.status(400).json({ error: 'Could not delete that note.' });
  }
});

// --- Settings: which vault (notes folder) to use --------------------------
app.get('/api/settings', (_req: Request, res: Response) => {
  res.json({ notesDir: NOTES_DIR });
});

app.post('/api/settings', async (req: Request, res: Response) => {
  try {
    const raw = String((req.body as { notesDir?: string }).notesDir ?? '').trim();
    if (!raw) return res.status(400).json({ error: 'A vault path is required.' });
    const abs = resolveVault(raw);
    await fs.mkdir(abs, { recursive: true });
    if (!(await fs.stat(abs)).isDirectory()) {
      return res.status(400).json({ error: 'That path is not a folder.' });
    }
    NOTES_DIR = abs; // switch live; all file APIs read this
    writeConfig({ ...readConfig(), notesDir: abs });
    return res.json({ ok: true, notesDir: NOTES_DIR });
  } catch (err) {
    return res.status(400).json({ error: 'Could not set vault: ' + (err as Error).message });
  }
});

// --- Reveal the vault in the OS file manager ------------------------------
// A local convenience: pop open the notes folder in Finder/Explorer so you can
// rename, delete, or reorganise notes with the tools you already know. Runs the
// platform's "open this folder" command on the server (this is a local app).
app.post('/api/open-folder', (_req: Request, res: Response) => {
  if (!NOTES_DIR) {
    return res.status(409).json({ error: 'No vault selected.' });
  }
  const platform = process.platform;
  const [cmd, args]: [string, string[]] =
    platform === 'darwin'
      ? ['open', [NOTES_DIR]]
      : platform === 'win32'
        ? ['explorer', [NOTES_DIR]]
        : ['xdg-open', [NOTES_DIR]];
  execFile(cmd, args, (err) => {
    // Windows' explorer.exe exits non-zero even on success; ignore that quirk.
    if (err && platform !== 'win32') {
      return res.status(500).json({ error: 'Could not open the folder.' });
    }
    return res.json({ ok: true });
  });
});

// --- Commit notes to git --------------------------------------------------
// The vault is a git repo. This stages everything, commits, and pushes — the
// same `git add -A && git commit && git push` you'd type in a terminal, run
// on the server (this is a local app). Push is best-effort: a failed push
// still reports that the commit landed locally, so nothing is silently lost.
function gitErrText(err: unknown): string {
  const e = err as { stderr?: string; message?: string };
  return (e.stderr || e.message || String(err)).trim();
}

// Cheap "are there uncommitted changes?" check for the Commit button's badge.
// `git status --porcelain` prints one line per changed/untracked path; empty
// output means the working tree is clean.
app.get('/api/git-status', async (_req: Request, res: Response) => {
  if (!NOTES_DIR) return res.json({ repo: false, dirty: false, count: 0 });
  const dir = NOTES_DIR;
  try {
    await execFileAsync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: dir });
  } catch {
    return res.json({ repo: false, dirty: false, count: 0 });
  }
  try {
    const { stdout } = await execFileAsync('git', ['status', '--porcelain'], { cwd: dir });
    const count = stdout.split('\n').filter((line) => line.trim() !== '').length;
    return res.json({ repo: true, dirty: count > 0, count });
  } catch {
    return res.json({ repo: true, dirty: false, count: 0 });
  }
});

app.post('/api/commit', async (req: Request, res: Response) => {
  if (!NOTES_DIR) {
    return res.status(409).json({ error: 'No vault selected.' });
  }
  const dir = NOTES_DIR;
  const message =
    String((req.body as { message?: string }).message ?? '').trim() ||
    `Notes update ${new Date().toISOString()}`;
  const git = (args: string[]) => execFileAsync('git', args, { cwd: dir });

  // Confirm the vault is a git repo first, for a clear error rather than a raw one.
  try {
    await git(['rev-parse', '--is-inside-work-tree']);
  } catch {
    return res.status(400).json({ error: "This notes folder isn't a git repository." });
  }

  try {
    await git(['add', '-A']);
    // `diff --cached --quiet` exits 0 when nothing is staged — i.e. nothing to commit.
    let hasChanges = false;
    try {
      await git(['diff', '--cached', '--quiet']);
    } catch {
      hasChanges = true; // non-zero exit means there ARE staged changes
    }
    if (!hasChanges) {
      return res.json({ ok: true, committed: false, message: 'Nothing to commit.' });
    }
    await git(['commit', '-m', message]);
  } catch (err) {
    return res.status(500).json({ error: 'Commit failed: ' + gitErrText(err) });
  }

  try {
    await git(['push']);
  } catch (err) {
    return res.json({
      ok: true,
      committed: true,
      pushed: false,
      message: 'Committed locally — push failed: ' + gitErrText(err),
    });
  }
  return res.json({ ok: true, committed: true, pushed: true, message: 'Committed and pushed.' });
});

// --- Locking (local working aid) ------------------------------------------
// The browser only asks whether locking is on and whether a password matches;
// which notes are locked is tracked client-side, never on disk.
app.get('/api/lock-config', (_req: Request, res: Response) => {
  res.json({ enabled: LOCK_PASSWORD !== '' });
});

app.post('/api/verify-password', (req: Request, res: Response) => {
  if (!LOCK_PASSWORD) return res.json({ ok: false });
  const supplied = String((req.body as { password?: string }).password ?? '');
  // Hash both sides to fixed length, then compare in constant time.
  const a = crypto.createHash('sha256').update(supplied).digest();
  const b = crypto.createHash('sha256').update(LOCK_PASSWORD).digest();
  return res.json({ ok: crypto.timingSafeEqual(a, b) });
});

app.listen(PORT, '127.0.0.1', () => {
  console.log(`\n  Daffodil is running.`);
  console.log(`  Notes folder: ${NOTES_DIR ?? '(none yet — choose a vault in the app)'}`);
  console.log(`  Open: http://localhost:${PORT}\n`);
});
