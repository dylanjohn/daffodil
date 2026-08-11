import { Range } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, ViewUpdate, WidgetType } from '@codemirror/view';
import type { DecorationSet } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';

// Obsidian-style Live Preview:
//  - Markdown renders inline (headings sized, bold/italic styled, code boxed…).
//  - The raw syntax markers stay hidden, EXCEPT on the line(s) the cursor /
//    selection touches, where the underlying markdown is revealed for editing.
//
// Reveal is line-based: touch a line and everything on it shows its source.
// Because a hidden marker never coexists with the cursor on the same line, the
// cursor can never land "inside" a hidden range, so no atomicRanges are needed.

const hide = Decoration.replace({});

class BulletWidget extends WidgetType {
  eq(): boolean {
    return true;
  }
  toDOM(): HTMLElement {
    const el = document.createElement('span');
    el.className = 'cm-bullet';
    el.textContent = '•';
    return el;
  }
}
const bullet = Decoration.replace({ widget: new BulletWidget() });

function headingLevel(name: string): number | null {
  const m = /^ATXHeading([1-6])$/.exec(name);
  return m ? Number(m[1]) : null;
}

function buildDecorations(view: EditorView): DecorationSet {
  const decos: Range<Decoration>[] = [];
  const { state } = view;
  const doc = state.doc;

  // Which document lines does the selection touch? Those reveal their source.
  const activeLines = new Set<number>();
  for (const r of state.selection.ranges) {
    const first = doc.lineAt(r.from).number;
    const last = doc.lineAt(r.to).number;
    for (let n = first; n <= last; n++) activeLines.add(n);
  }
  const lineActive = (pos: number): boolean => activeLines.has(doc.lineAt(pos).number);

  // --- YAML frontmatter: a "---" fenced metadata region at the very top of
  // the note. Markdown mis-parses it (the opening "---" as a horizontal rule,
  // the closing "---" as a setext heading over the line above), so we detect
  // it ourselves, style it as one neat boxed region, and skip the tree's
  // decorations for any node contained inside it.
  let frontmatterEnd = 0; // last line number of the block, or 0 if none
  if (doc.lines >= 2 && doc.line(1).text.trim() === '---') {
    for (let n = 2; n <= doc.lines && n <= 40; n++) {
      if (doc.line(n).text.trim() === '---') {
        frontmatterEnd = n;
        break;
      }
    }
  }
  if (frontmatterEnd) {
    for (let n = 1; n <= frontmatterEnd; n++) {
      let cls = 'cm-frontmatter';
      if (n === 1) cls += ' cm-frontmatter-first';
      if (n === frontmatterEnd) cls += ' cm-frontmatter-last';
      decos.push(Decoration.line({ class: cls }).range(doc.line(n).from));
    }
  }

  for (const { from, to } of view.visibleRanges) {
    syntaxTree(state).iterate({
      from,
      to,
      enter: (node) => {
        const name = node.name;

        // Skip anything fully inside the frontmatter region — we style it
        // ourselves above. (Guard by containment, not just the start line, so
        // the document root that spans the whole note is never skipped.)
        if (frontmatterEnd) {
          const endPos = node.to > node.from ? node.to - 1 : node.to;
          if (doc.lineAt(endPos).number <= frontmatterEnd) return false;
        }

        // --- Headings: size the whole line; hide the leading "# " off-cursor.
        const level = headingLevel(name);
        if (level !== null) {
          const line = doc.lineAt(node.from);
          decos.push(Decoration.line({ class: `cm-h cm-h${level}` }).range(line.from));
          return;
        }
        if (name === 'HeaderMark') {
          if (!lineActive(node.from)) {
            let end = node.to;
            if (doc.sliceString(end, end + 1) === ' ') end += 1; // eat the space too
            decos.push(hide.range(node.from, end));
          }
          return;
        }

        // --- Inline emphasis / code / strikethrough.
        if (name === 'StrongEmphasis') {
          decos.push(Decoration.mark({ class: 'cm-strong' }).range(node.from, node.to));
          return;
        }
        if (name === 'Emphasis') {
          decos.push(Decoration.mark({ class: 'cm-em' }).range(node.from, node.to));
          return;
        }
        if (name === 'Strikethrough') {
          decos.push(Decoration.mark({ class: 'cm-strike' }).range(node.from, node.to));
          return;
        }
        if (name === 'InlineCode') {
          decos.push(Decoration.mark({ class: 'cm-inline-code' }).range(node.from, node.to));
          return;
        }
        if (name === 'EmphasisMark' || name === 'StrikethroughMark' || name === 'CodeMark') {
          if (!lineActive(node.from)) decos.push(hide.range(node.from, node.to));
          return;
        }

        // --- Links: show just the text; hide "[", "](url)" off-cursor.
        if (name === 'Link') {
          decos.push(Decoration.mark({ class: 'cm-link' }).range(node.from, node.to));
          if (!lineActive(node.from)) {
            const marks = node.node.getChildren('LinkMark');
            if (marks.length >= 2) {
              decos.push(hide.range(node.from, marks[0].to)); // leading "["
              decos.push(hide.range(marks[1].from, node.to)); // "](url)" tail
            }
          }
          return;
        }

        // --- Blockquotes: draw a bar per line; hide the "> " off-cursor.
        if (name === 'QuoteMark') {
          const line = doc.lineAt(node.from);
          decos.push(Decoration.line({ class: 'cm-blockquote' }).range(line.from));
          if (!lineActive(node.from)) {
            let end = node.to;
            if (doc.sliceString(end, end + 1) === ' ') end += 1;
            decos.push(hide.range(node.from, end));
          }
          return;
        }

        // --- Lists: render "-", "*", "+" as a bullet off-cursor.
        if (name === 'ListMark') {
          const text = doc.sliceString(node.from, node.to);
          if (/^[-*+]$/.test(text) && !lineActive(node.from)) {
            decos.push(bullet.range(node.from, node.to));
          }
          return;
        }

        // --- Fenced code: give every line a mono, boxed background, and tag
        // the first/last lines so the CSS can round the block's corners.
        if (name === 'FencedCode') {
          const first = doc.lineAt(node.from).number;
          const last = doc.lineAt(node.to).number;
          for (let n = first; n <= last; n++) {
            let cls = 'cm-codeblock';
            if (n === first) cls += ' cm-codeblock-first';
            if (n === last) cls += ' cm-codeblock-last';
            decos.push(Decoration.line({ class: cls }).range(doc.line(n).from));
          }
          return;
        }

        // --- Horizontal rule: draw a rule; dim the dashes off-cursor.
        if (name === 'HorizontalRule') {
          const line = doc.lineAt(node.from);
          if (!lineActive(node.from)) {
            decos.push(Decoration.line({ class: 'cm-hr' }).range(line.from));
          }
          return;
        }
      },
    });
  }

  return Decoration.set(decos, true);
}

export const livePreview = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = buildDecorations(view);
    }
    update(update: ViewUpdate): void {
      if (update.docChanged || update.viewportChanged || update.selectionSet) {
        this.decorations = buildDecorations(update.view);
      }
    }
  },
  { decorations: (v) => v.decorations }
);
