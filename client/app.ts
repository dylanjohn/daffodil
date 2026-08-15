import { EditorState, Compartment } from '@codemirror/state';
import {
  EditorView,
  keymap,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import {
  LanguageDescription,
  LanguageSupport,
  StreamLanguage,
  HighlightStyle,
  syntaxHighlighting,
} from '@codemirror/language';
import { tags as t } from '@lezer/highlight';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { python } from '@codemirror/lang-python';
import { html } from '@codemirror/lang-html';
import { css } from '@codemirror/lang-css';
import { shell } from '@codemirror/legacy-modes/mode/shell';
import { livePreview } from './livePreview';
import { isLocked, setLocked, fetchLockEnabled, verifyPassword } from './lock';
import { promptPassword } from './modal';

interface FileNode {
  type: 'file';
  name: string;
  path: string;
}
interface FolderNode {
  type: 'folder';
  name: string;
  path: string;
  children: TreeNode[];
}
type TreeNode = FileNode | FolderNode;

const treeEl = document.getElementById('tree') as HTMLElement;
const editorHost = document.getElementById('editor') as HTMLElement;
const emptyStateEl = document.getElementById('empty-state') as HTMLElement;
const currentPathEl = document.getElementById('current-path') as HTMLElement;
const editedBadgeEl = document.getElementById('edited-badge') as HTMLElement;
const titleEl = document.getElementById('note-title') as HTMLInputElement;
const statusEl = document.getElementById('status') as HTMLElement;
const lockBtn = document.getElementById('lock-btn') as HTMLButtonElement;
const appEl = document.getElementById('app') as HTMLElement;
const toggleSidebarBtn = document.getElementById('toggle-sidebar') as HTMLButtonElement;
const settingsBtn = document.getElementById('settings-btn') as HTMLButtonElement;

let currentPath: string | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
// Debounces renames driven by edits to the inline title field.
let titleRenameTimer: ReturnType<typeof setTimeout> | null = null;
// Folder paths the user has collapsed. Persisted to localStorage so the tree
// keeps its open/closed shape across page reloads (like the sidebar state does).
const COLLAPSED_KEY = 'daffodil:collapsed-folders';
function loadCollapsed(): Set<string> {
  try {
    const raw = localStorage.getItem(COLLAPSED_KEY);
    if (raw) return new Set(JSON.parse(raw) as string[]);
  } catch {
    /* corrupt or unavailable storage — start fresh */
  }
  return new Set<string>();
}
const collapsed = loadCollapsed();
function saveCollapsed(): void {
  try {
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...collapsed]));
  } catch {
    /* private mode / quota — persistence is a nicety, ignore */
  }
}

// Locking is a local working aid: `lockEnabled` mirrors whether a workspace
// password is set in .env, and `sessionUnlocked` remembers that we've entered
// it once this session (so locked notes open freely until reload).
let lockEnabled = false;
let sessionUnlocked = false;

// --- Zen mode (sidebar toggle) --------------------------------------------
const ZEN_KEY = 'daffodil:sidebar-hidden';

function applySidebarState(hidden: boolean): void {
  appEl.classList.toggle('sidebar-hidden', hidden);
  toggleSidebarBtn.setAttribute('aria-pressed', String(hidden));
}

function toggleSidebar(): void {
  const hidden = !appEl.classList.contains('sidebar-hidden');
  applySidebarState(hidden);
  try {
    localStorage.setItem(ZEN_KEY, hidden ? '1' : '0');
  } catch {
    /* best-effort */
  }
  view.focus(); // keep writing without a click
}

toggleSidebarBtn.addEventListener('click', toggleSidebar);

// --- Status line ----------------------------------------------------------
function setStatus(msg: string, saved = false): void {
  statusEl.textContent = msg;
  statusEl.classList.toggle('saved', saved);
}

// --- Editor (CodeMirror 6) -------------------------------------------------
// `editable` is compartmentalised so we can flip it without rebuilding state.
const editableConf = new Compartment();

// Obsidian-style light "notebook" theme: Inter prose (code stays monospace) on
// warm paper, generous line-height, a centered column, and a restrained blue
// accent. Colors come from CSS vars in style.css. Live Preview classes live here too.
const inkTheme = EditorView.theme(
  {
    '&': { height: '100%', color: 'var(--ink)', backgroundColor: 'var(--bg)' },
    '.cm-scroller': {
      // Prose is Inter (via --ui); code/frontmatter below stay monospace.
      fontFamily: 'var(--ui)',
      fontSize: '16px',
      lineHeight: '1.7',
      overflowY: 'auto',
      '-webkit-font-smoothing': 'subpixel-antialiased',
    },
    '.cm-content': {
      padding: '6px 0 64px', // title field sits above and supplies the top space

      caretColor: 'var(--accent)',
      maxWidth: '48rem',
      margin: '0 auto',
    },
    '.cm-line': { padding: '0 48px' },
    '&.cm-focused': { outline: 'none' },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--accent)', borderLeftWidth: '2px' },
    // iA Writer keeps a calm surface — no active-line highlight.
    '.cm-activeLine': { backgroundColor: 'transparent' },
    '&.cm-focused .cm-activeLine': { backgroundColor: 'transparent' },
    '.cm-selectionBackground, ::selection': { backgroundColor: 'rgba(63, 111, 159, 0.16)' },
    '&.cm-focused .cm-selectionBackground': { backgroundColor: 'rgba(63, 111, 159, 0.22)' },

    // --- Live Preview: headings (modest, iA-like sizing) ---
    '.cm-h': { fontWeight: '700', color: 'var(--ink-bright)', lineHeight: '1.35' },
    '.cm-h1': { fontSize: '1.6em' },
    '.cm-h2': { fontSize: '1.38em' },
    '.cm-h3': { fontSize: '1.2em' },
    '.cm-h4': { fontSize: '1.08em' },
    '.cm-h5': { fontSize: '1em' },
    '.cm-h6': { fontSize: '0.92em', color: 'var(--ink-dim)' },

    // --- Live Preview: inline marks ---
    '.cm-strong': { fontWeight: '700', color: 'var(--ink-bright)' },
    '.cm-em': { fontStyle: 'italic' },
    '.cm-strike': { textDecoration: 'line-through', color: 'var(--ink-dim)' },
    '.cm-inline-code': {
      fontFamily: 'var(--mono)',
      fontSize: '0.88em',
      background: 'var(--panel)',
      padding: '0.1em 0.35em',
      borderRadius: '4px',
      color: 'var(--accent)',
    },
    '.cm-link': {
      color: 'var(--accent)',
      textDecoration: 'underline',
      textDecorationColor: 'var(--accent-dim)',
      cursor: 'pointer',
    },
    '.cm-bullet': { color: 'var(--accent)' },

    // --- Live Preview: blocks ---
    '.cm-blockquote': {
      borderLeft: '2px solid var(--accent-dim)',
      color: 'var(--ink-dim)',
      fontStyle: 'italic',
      paddingLeft: '1em !important',
      marginLeft: '20px',
    },
    // A fenced block is a stack of line decorations: side borders on every
    // line form the container walls, and the first/last lines cap it with a
    // rounded top and bottom plus a little vertical breathing room.
    '.cm-codeblock': {
      fontFamily: 'var(--mono)',
      fontSize: '0.88em',
      lineHeight: '1.55',
      background: 'var(--panel)',
      color: 'var(--ink)',
      borderLeft: '1px solid var(--border)',
      borderRight: '1px solid var(--border)',
    },
    '.cm-codeblock-first': {
      borderTop: '1px solid var(--border)',
      borderTopLeftRadius: '7px',
      borderTopRightRadius: '7px',
      paddingTop: '0.6em',
      marginTop: '0.4em',
    },
    '.cm-codeblock-last': {
      borderBottom: '1px solid var(--border)',
      borderBottomLeftRadius: '7px',
      borderBottomRightRadius: '7px',
      paddingBottom: '0.6em',
      marginBottom: '0.4em',
    },

    // --- Live Preview: YAML frontmatter (the note's metadata region) ---
    // A quiet, dimmed box that sits above the title without competing with it.
    '.cm-frontmatter': {
      fontFamily: 'var(--mono)',
      fontSize: '0.82em',
      lineHeight: '1.5',
      color: 'var(--ink-dim)',
      background: 'var(--panel)',
      borderLeft: '1px solid var(--border)',
      borderRight: '1px solid var(--border)',
    },
    '.cm-frontmatter-first': {
      borderTop: '1px solid var(--border)',
      borderTopLeftRadius: '7px',
      borderTopRightRadius: '7px',
      paddingTop: '0.45em',
      marginTop: '0.2em',
    },
    '.cm-frontmatter-last': {
      borderBottom: '1px solid var(--border)',
      borderBottomLeftRadius: '7px',
      borderBottomRightRadius: '7px',
      paddingBottom: '0.45em',
      marginBottom: '0.9em',
    },
    '.cm-hr': {
      color: 'transparent',
      position: 'relative',
    },
    '.cm-hr::after': {
      content: '""',
      position: 'absolute',
      left: '48px',
      right: '48px',
      top: '50%',
      borderTop: '1px solid var(--border)',
    },
  },
  { dark: false }
);

// Real Lezer parsers for fenced code blocks, keyed by the info string after
// the ``` fence (```ts, ```bash, …). Each loads lazily the first time a block
// of that language is seen.
const codeLanguages = [
  LanguageDescription.of({
    name: 'javascript',
    alias: ['js', 'jsx', 'ts', 'tsx', 'typescript', 'node'],
    load: async () => javascript({ jsx: true, typescript: true }),
  }),
  LanguageDescription.of({ name: 'json', load: async () => json() }),
  LanguageDescription.of({ name: 'python', alias: ['py'], load: async () => python() }),
  LanguageDescription.of({ name: 'html', alias: ['xml'], load: async () => html() }),
  LanguageDescription.of({ name: 'css', load: async () => css() }),
  LanguageDescription.of({
    name: 'shell',
    alias: ['bash', 'sh', 'zsh', 'console', 'shell-session'],
    load: async () => new LanguageSupport(StreamLanguage.define(shell)),
  }),
];

// Syntax colours tuned for the warm-paper code panel: low-saturation, so code
// reads as calm as the prose around it. Only code-token tags are styled, so
// the markdown live-preview (headings, emphasis…) is left untouched.
const paperHighlight = HighlightStyle.define([
  { tag: [t.comment, t.lineComment, t.blockComment], color: 'var(--ink-dim)', fontStyle: 'italic' },
  { tag: [t.keyword, t.modifier, t.controlKeyword, t.operatorKeyword, t.moduleKeyword], color: '#9c5c8f' },
  { tag: [t.string, t.special(t.string), t.regexp], color: '#5f7f43' },
  { tag: [t.number, t.bool, t.null, t.atom], color: '#b5763f' },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.labelName], color: 'var(--accent)' },
  { tag: [t.typeName, t.className, t.namespace], color: '#a06a3a' },
  { tag: [t.propertyName, t.attributeName], color: '#4f7a8a' },
  { tag: [t.tagName, t.angleBracket], color: 'var(--accent)' },
  { tag: [t.operator, t.punctuation, t.separator, t.bracket, t.derefOperator], color: '#8a8474' },
  { tag: [t.meta, t.processingInstruction, t.docComment], color: 'var(--ink-dim)' },
  { tag: t.invalid, color: '#c0392b' },
]);

function baseExtensions() {
  return [
    history(),
    keymap.of([
      {
        key: 'Mod-s',
        run: () => {
          if (saveTimer) clearTimeout(saveTimer);
          void save();
          return true;
        },
      },
      {
        key: 'Mod-b',
        run: () => {
          toggleSidebar();
          return true;
        },
      },
      indentWithTab,
      ...defaultKeymap,
      ...historyKeymap,
    ]),
    markdown({ base: markdownLanguage, codeLanguages }),
    syntaxHighlighting(paperHighlight),
    livePreview,
    inkTheme,
    EditorView.lineWrapping,
    drawSelection(),
    highlightActiveLine(),
    highlightActiveLineGutter(),
    editableConf.of(EditorView.editable.of(false)),
    EditorView.updateListener.of((update) => {
      if (update.docChanged) scheduleSave();
    }),
  ];
}

const view = new EditorView({
  parent: editorHost,
  state: EditorState.create({ doc: '', extensions: baseExtensions() }),
});

/** Replace the whole document and reset undo history for the new file. */
function setDoc(content: string, editable: boolean): void {
  view.setState(EditorState.create({ doc: content, extensions: baseExtensions() }));
  view.dispatch({ effects: editableConf.reconfigure(EditorView.editable.of(editable)) });
  editorHost.classList.toggle('has-file', editable);
  emptyStateEl.style.display = editable ? 'none' : '';
}

// --- Tree -----------------------------------------------------------------
async function loadTree(): Promise<void> {
  const res = await fetch('/api/tree');
  if (!res.ok) {
    // e.g. 409 needsSetup when no vault is selected yet.
    treeEl.innerHTML = '';
    if (!currentPath) showSetupNeeded();
    return;
  }
  const nodes = (await res.json()) as TreeNode[];
  pruneCollapsed(nodes); // drop remembered folders that no longer exist
  treeEl.innerHTML = '';
  treeEl.appendChild(renderNodes(nodes));
}

// Keep the persisted `collapsed` set honest: after a folder is renamed, moved,
// or deleted its old path lingers and does nothing useful, so remove any entry
// that isn't a real folder in the current tree.
function pruneCollapsed(nodes: TreeNode[]): void {
  const existing = new Set<string>();
  const walk = (list: TreeNode[]): void => {
    for (const n of list) {
      if (n.type === 'folder') {
        existing.add(n.path);
        walk(n.children);
      }
    }
  };
  walk(nodes);
  let changed = false;
  for (const p of collapsed) {
    if (!existing.has(p)) {
      collapsed.delete(p);
      changed = true;
    }
  }
  if (changed) saveCollapsed();
}

// lucide: chevron-down — the folder toggle. It rotates to point right when the
// folder is collapsed (see CSS). Stroke styling lives in CSS via currentColor.
const CHEVRON_SVG =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';

// lucide: trash-2 — the per-note delete button, revealed on row hover.
const TRASH_SVG =
  '<svg viewBox="0 0 24 24" aria-hidden="true">' +
  '<path d="M3 6h18"/>' +
  '<path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/>' +
  '<path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>' +
  '<line x1="10" x2="10" y1="11" y2="17"/>' +
  '<line x1="14" x2="14" y1="11" y2="17"/></svg>';

// Indentation and the vertical guide lines are handled entirely by CSS on the
// nested `.tree-children` containers (Obsidian-style), so rows no longer carry a
// depth-based inline padding.
function renderNodes(nodes: TreeNode[]): DocumentFragment {
  const frag = document.createDocumentFragment();
  for (const node of nodes) {
    if (node.type === 'folder') {
      const isCollapsed = collapsed.has(node.path);

      const row = document.createElement('div');
      row.className = 'tree-item tree-folder' + (isCollapsed ? ' collapsed' : '');
      row.innerHTML =
        '<span class="twist" aria-hidden="true">' + CHEVRON_SVG + '</span>' +
        '<span class="label"></span>';
      (row.querySelector('.label') as HTMLElement).textContent = node.name;

      const children = document.createElement('div');
      children.className = 'tree-children' + (isCollapsed ? ' collapsed' : '');
      children.appendChild(renderNodes(node.children));

      row.addEventListener('click', () => {
        if (collapsed.has(node.path)) collapsed.delete(node.path);
        else collapsed.add(node.path);
        saveCollapsed();
        row.classList.toggle('collapsed');
        children.classList.toggle('collapsed');
      });

      makeDraggable(row, node.path);
      makeDropTarget(row, node.path); // drop *into* this folder
      frag.appendChild(row);
      frag.appendChild(children);
    } else {
      const locked = lockEnabled && isLocked(node.path);
      const row = document.createElement('div');
      row.className =
        'tree-item tree-file' +
        (node.path === currentPath ? ' active' : '') +
        (locked ? ' locked' : '');
      row.innerHTML =
        '<span class="label"></span>' +
        (locked ? '<span class="lock-glyph">🔒</span>' : '') +
        '<button class="tree-del" type="button" title="Delete note" ' +
        'aria-label="Delete note">' + TRASH_SVG + '</button>';
      (row.querySelector('.label') as HTMLElement).textContent = node.name.replace(/\.md$/i, '');
      row.addEventListener('click', () => void openFile(node.path));
      (row.querySelector('.tree-del') as HTMLButtonElement).addEventListener('click', (e) => {
        e.stopPropagation(); // don't open the note we're deleting
        void deleteFile(node.path, node.name);
      });
      makeDraggable(row, node.path);
      frag.appendChild(row);
    }
  }
  return frag;
}

// --- Drag-and-drop (move notes & folders between folders) -----------------
// The item being dragged, as a vault-relative path. Set on dragstart, read on
// drop. A single module-level value is enough — only one drag runs at a time.
let dragPath: string | null = null;

function makeDraggable(row: HTMLElement, path: string): void {
  row.draggable = true;
  row.addEventListener('dragstart', (e) => {
    dragPath = path;
    e.dataTransfer?.setData('text/plain', path); // some browsers need a payload
    row.classList.add('dragging');
  });
  row.addEventListener('dragend', () => {
    dragPath = null;
    row.classList.remove('dragging');
    treeEl.querySelectorAll('.drop-target').forEach((el) => el.classList.remove('drop-target'));
  });
}

/** Drop `dest` (a folder path, or '' for the vault root) onto `el`. */
function makeDropTarget(el: HTMLElement, destFolder: string): void {
  el.addEventListener('dragover', (e) => {
    if (dragPath === null || !canDrop(dragPath, destFolder)) return;
    e.preventDefault(); // allow the drop
    e.stopPropagation(); // a folder row wins over the #tree root behind it
    el.classList.add('drop-target');
  });
  el.addEventListener('dragleave', () => el.classList.remove('drop-target'));
  el.addEventListener('drop', (e) => {
    el.classList.remove('drop-target');
    if (dragPath === null || !canDrop(dragPath, destFolder)) return;
    e.preventDefault();
    e.stopPropagation();
    void moveItem(dragPath, destFolder);
  });
}

/** Can `src` land in `destFolder`? Blocks no-op moves and folder→own-child. */
function canDrop(src: string, destFolder: string): boolean {
  const parent = src.includes('/') ? src.slice(0, src.lastIndexOf('/')) : '';
  if (parent === destFolder) return false; // already lives there
  // Prevent dropping a folder into itself or one of its descendants.
  if (destFolder === src || destFolder.startsWith(src + '/')) return false;
  return true;
}

async function moveItem(src: string, destFolder: string): Promise<void> {
  const name = src.slice(src.lastIndexOf('/') + 1);
  const to = destFolder ? `${destFolder}/${name}` : name;
  const res = await fetch('/api/move', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: src, to }),
  });
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
  if (!res.ok || !data.ok) {
    alert(data.error || 'Could not move that item.');
    return;
  }
  // Follow the open note (or a moved ancestor folder) to its new home.
  if (currentPath === src) {
    currentPath = to;
    currentPathEl.textContent = to;
  } else if (currentPath && currentPath.startsWith(src + '/')) {
    currentPath = to + currentPath.slice(src.length);
    currentPathEl.textContent = currentPath;
  }
  await loadTree();
}

// --- Locking --------------------------------------------------------------
function updateLockButton(): void {
  if (!currentPath || !lockEnabled) {
    lockBtn.hidden = true;
    return;
  }
  lockBtn.hidden = false;
  const locked = isLocked(currentPath);
  lockBtn.classList.toggle('is-locked', locked);
  lockBtn.textContent = locked ? '🔒 Locked' : '🔓 Lock';
  lockBtn.title = locked
    ? 'Locked (this browser only). Click to unlock.'
    : 'Lock this note (this browser only)';
}

/** Enter the workspace password once per session; returns true if unlocked. */
async function ensureSessionUnlocked(): Promise<boolean> {
  if (sessionUnlocked) return true;
  let error: string | undefined;
  for (let attempt = 0; attempt < 5; attempt++) {
    const pw = await promptPassword({
      title: 'Locked note',
      message: 'Enter the workspace password to open locked notes.',
      submitLabel: 'Unlock',
      error,
    });
    if (pw === null) return false; // cancelled
    if (await verifyPassword(pw)) {
      sessionUnlocked = true;
      return true;
    }
    error = 'Incorrect password. Try again.';
  }
  return false;
}

lockBtn.addEventListener('click', () => void toggleLock());

async function toggleLock(): Promise<void> {
  if (!currentPath || !lockEnabled) return;
  // You can only be viewing a note after passing the session gate, so toggling
  // is a simple flip of this note's local lock flag.
  setLocked(currentPath, !isLocked(currentPath));
  updateLockButton();
  void loadTree(); // reflect the lock glyph in the sidebar
}

// --- Open / save ----------------------------------------------------------
async function openFile(relPath: string): Promise<void> {
  if (currentPath && saveTimer) {
    clearTimeout(saveTimer);
    await save(); // flush pending edits before switching
  }

  if (lockEnabled && isLocked(relPath) && !(await ensureSessionUnlocked())) {
    return; // still locked — keep the current note open
  }

  const res = await fetch('/api/file?path=' + encodeURIComponent(relPath));
  if (!res.ok) {
    setStatus('Could not open note');
    return;
  }
  const data = (await res.json()) as {
    path: string;
    content: string;
    modified: number | null;
  };
  currentPath = relPath;
  setDoc(data.content, true);
  currentPathEl.textContent = relPath;
  showTitle(baseName(relPath));
  setEditedBadge(data.modified);
  setStatus('');
  updateLockButton();
  view.focus();
  loadTree(); // refresh so the active file is highlighted
}

/** Confirm and delete a note, closing it first if it's the one open. */
async function deleteFile(relPath: string, name: string): Promise<void> {
  const pretty = name.replace(/\.md$/i, '');
  if (!confirm(`Delete “${pretty}”? This can’t be undone.`)) return;

  const res = await fetch('/api/file?path=' + encodeURIComponent(relPath), {
    method: 'DELETE',
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    setStatus(data.error || 'Could not delete note');
    return;
  }

  // If we just deleted the open note, clear the editor back to the empty state.
  if (currentPath === relPath) {
    if (saveTimer) clearTimeout(saveTimer); // drop any pending save for it
    currentPath = null;
    currentPathEl.textContent = 'No note open';
    setDoc('', false);
    editedBadgeEl.hidden = true;
    titleEl.hidden = true;
    updateLockButton();
  }
  await loadTree();
  setStatus('Deleted');
}

/** Show when the note was last edited in the corner badge (hidden if unknown). */
function setEditedBadge(modified: number | null): void {
  if (!modified) {
    editedBadgeEl.hidden = true;
    return;
  }
  const label = new Date(modified).toLocaleDateString([], {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
  editedBadgeEl.textContent = 'Last edited ' + label;
  editedBadgeEl.hidden = false;
}

async function save(): Promise<void> {
  if (!currentPath) return;
  setStatus('Saving…');
  const res = await fetch('/api/file', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: currentPath, content: view.state.doc.toString() }),
  });
  if (res.ok) {
    const t = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    setStatus('Saved ' + t, true);
    setEditedBadge(Date.now()); // the save just became the latest edit
    void refreshGitStatus(); // a save dirties the tree — show the commit dot
  } else {
    setStatus('Save failed');
  }
}

// --- Inline title field (rename by editing the title, Obsidian-style) --------

/** A note's filename without its folder or `.md` extension. */
function baseName(relPath: string): string {
  return relPath.slice(relPath.lastIndexOf('/') + 1).replace(/\.md$/i, '');
}

/** Turn a title into a safe filename base (no path/OS-illegal characters). */
function titleToBasename(title: string): string {
  return title
    .replace(/[/\\:*?"<>|]/g, ' ') // drop path separators & OS-illegal chars
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120); // keep filenames to a sane length
}

/** Show the inline title field with the given name. */
function showTitle(base: string): void {
  titleEl.value = base;
  titleEl.hidden = false;
}

/** Rename the open note's file to match the title field (same folder). */
async function renameFromTitle(): Promise<void> {
  if (!currentPath) return;
  const curBase = baseName(currentPath);
  const base = titleToBasename(titleEl.value);
  if (!base) {
    titleEl.value = curBase; // empty/invalid title — revert, never delete a name
    return;
  }
  if (base === curBase) {
    titleEl.value = base; // normalise (e.g. trimmed whitespace), no rename needed
    return;
  }

  const slash = currentPath.lastIndexOf('/');
  const dir = slash === -1 ? '' : currentPath.slice(0, slash + 1);
  const target = dir + base + '.md';

  const res = await fetch('/api/move', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: currentPath, to: target }),
  });
  if (res.ok) {
    const data = (await res.json()) as { path?: string };
    currentPath = data.path || target;
    currentPathEl.textContent = currentPath;
    titleEl.value = base;
    await loadTree(); // reflect the new name and keep the active row highlighted
  } else {
    // 409 (name taken) or another error: keep the old name, revert the field.
    titleEl.value = curBase;
    if (res.status === 409) setStatus('A note with that name already exists');
  }
}

// Rename shortly after the user stops typing, and commit immediately on Enter or
// when the field loses focus.
titleEl.addEventListener('input', () => {
  if (titleRenameTimer) clearTimeout(titleRenameTimer);
  titleRenameTimer = setTimeout(() => void renameFromTitle(), 700);
});
titleEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    if (titleRenameTimer) clearTimeout(titleRenameTimer);
    void renameFromTitle();
    view.focus(); // drop into the body to start writing
  }
});
titleEl.addEventListener('blur', () => {
  if (titleRenameTimer) clearTimeout(titleRenameTimer);
  void renameFromTitle();
});

function scheduleSave(): void {
  if (saveTimer) clearTimeout(saveTimer);
  setStatus('Editing…');
  saveTimer = setTimeout(() => void save(), 700);
}

// --- New note / folder ----------------------------------------------------
(document.getElementById('new-note') as HTMLButtonElement).addEventListener('click', async () => {
  const path = await createUntitledNote();
  if (!path) return;
  await loadTree();
  await openFile(path);
  // Focus the title with "Untitled" selected, so the user just types the name.
  titleEl.focus();
  titleEl.select();
});

/** Create a new note named "Untitled" (or "Untitled 2", …), returning its path. */
async function createUntitledNote(): Promise<string | null> {
  for (let i = 0; i < 100; i++) {
    const name = i === 0 ? 'Untitled' : `Untitled ${i + 1}`;
    const res = await fetch('/api/note', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: name }),
    });
    if (res.ok) return ((await res.json()) as { path?: string }).path ?? null;
    if (res.status === 409) continue; // that name is taken — try the next one
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    alert(data.error || 'Could not create note.');
    return null;
  }
  return null;
}

// Reveal the vault in Finder/Explorer so notes can be renamed or deleted there.
(document.getElementById('open-folder') as HTMLButtonElement).addEventListener('click', async () => {
  const res = await fetch('/api/open-folder', { method: 'POST' });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    alert(data.error || 'Could not open the notes folder.');
  }
});

// Reflect uncommitted changes on the Commit button: a dot when the working tree
// is dirty, plus a tooltip with the count. Cheap enough to call after any save
// and on a slow poll (to catch edits made outside the app, e.g. in Finder).
const commitBtn = document.getElementById('commit') as HTMLButtonElement;
async function refreshGitStatus(): Promise<void> {
  try {
    const data = (await (await fetch('/api/git-status')).json()) as {
      repo?: boolean;
      dirty?: boolean;
      count?: number;
    };
    const dirty = data.repo === true && data.dirty === true;
    commitBtn.classList.toggle('dirty', dirty);
    const n = data.count ?? 0;
    commitBtn.title = !data.repo
      ? 'Commit and push notes to git'
      : dirty
        ? `Commit and push — ${n} uncommitted change${n === 1 ? '' : 's'}`
        : 'Commit and push — nothing to commit';
  } catch {
    /* status is a nicety; ignore failures */
  }
}

// Commit (and push) the whole vault to git — the terminal `git add/commit/push`
// without leaving the app. The server does the work; here we just ask for a
// message and report back through the status line.
(document.getElementById('commit') as HTMLButtonElement).addEventListener('click', async () => {
  const stamp = new Date().toLocaleString();
  const message = prompt('Commit message:', `Notes update — ${stamp}`);
  if (message === null) return; // cancelled
  setStatus('Committing…');
  try {
    const res = await fetch('/api/commit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      pushed?: boolean;
      message?: string;
      error?: string;
    };
    if (!res.ok) {
      setStatus('Commit failed');
      alert(data.error || 'Could not commit.');
      return;
    }
    setStatus(data.message || 'Committed', data.pushed === true);
    void refreshGitStatus(); // clears the dot once the tree is clean
  } catch {
    setStatus('Commit failed');
    alert('Could not reach the server to commit.');
  }
});

(document.getElementById('new-folder') as HTMLButtonElement).addEventListener('click', async () => {
  const name = prompt('New folder name (nesting allowed, e.g. Work/Projects):');
  if (!name) return;
  const res = await fetch('/api/folder', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: name }),
  });
  const data = (await res.json()) as { ok?: boolean; error?: string };
  if (!res.ok) {
    alert(data.error || 'Could not create folder.');
    return;
  }
  loadTree();
});

// --- Settings: choose vault folder ----------------------------------------
async function getVault(): Promise<string> {
  try {
    return ((await (await fetch('/api/settings')).json()) as { notesDir?: string }).notesDir ?? '';
  } catch {
    return '';
  }
}

/** Prompt for a vault folder and switch to it. Returns true if a vault is set. */
async function chooseVault(): Promise<boolean> {
  const current = await getVault();
  const next = prompt('Vault folder — absolute path (~ for home is allowed):', current);
  if (next === null) return current !== ''; // cancelled: keep whatever we had
  const trimmed = next.trim();
  if (!trimmed || trimmed === current) return current !== '';

  const res = await fetch('/api/settings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ notesDir: trimmed }),
  });
  const data = (await res.json()) as { ok?: boolean; notesDir?: string; error?: string };
  if (!res.ok) {
    alert(data.error || 'Could not change vault.');
    return current !== '';
  }
  // Switched vaults: close the open note and reload the tree from the new one.
  currentPath = null;
  currentPathEl.textContent = 'No note open';
  setDoc('', false);
  titleEl.hidden = true;
  editedBadgeEl.hidden = true;
  updateLockButton();
  setStatus('Vault: ' + (data.notesDir ?? ''));
  await loadTree();
  return true;
}

settingsBtn.addEventListener('click', () => void chooseVault());

function showSetupNeeded(): void {
  currentPathEl.textContent = 'No vault selected';
  titleEl.hidden = true;
  editedBadgeEl.hidden = true;
  emptyStateEl.textContent = 'Choose a vault folder (⚙, top right) to store your notes.';
  emptyStateEl.style.display = '';
}

// --- Boot -----------------------------------------------------------------
applySidebarState(localStorage.getItem(ZEN_KEY) === '1');
makeDropTarget(treeEl, ''); // drop onto the empty sidebar area → vault root
void (async () => {
  lockEnabled = await fetchLockEnabled();
  if (!(await getVault())) {
    // First run: a vault is required before anything works.
    showSetupNeeded();
    const ok = await chooseVault();
    if (!ok) return; // they cancelled — the ⚙ button lets them try again
  }
  await loadTree(); // now aware of lockEnabled, so lock glyphs render
  void refreshGitStatus();
  // Slow poll catches changes made outside the app (e.g. edits in Finder).
  setInterval(() => void refreshGitStatus(), 20000);
})();
