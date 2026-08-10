# Daffodil (TypeScript)

A tiny local markdown notes app. Three things, nothing else:

1. A **folder sidebar** you can nest.
2. **Live rendering** as you type ("source" pane left, rendered "page" right).
3. Notes are plain **`.md` files** on your disk. No database, no lock-in.

Written in TypeScript, both the server and the browser code.

## Run it

You need Node.js (v18+). Then:

```bash
npm install
npm start
```

`npm start` compiles the TypeScript (server -> `dist/`, client -> `public/app.js`)
and then runs the server. Open http://localhost:3000

Your notes live in the `notes/` folder next to the app. To point it at a
different folder (e.g. an existing vault):

```bash
NOTES_DIR="/path/to/your/notes" npm start
# or, after a build:
node dist/server.js "/path/to/your/notes"
```

## Scripts

- `npm start` - build, then run.
- `npm run build` - type-check and compile both halves.
- `npm run dev` - run the server straight from `.ts` with tsx, restarting on
  changes (handy while editing the server; the client still needs a build).

## Project layout

```
src/server.ts          the Node/Express server (TypeScript)
client/app.ts          the browser code (TypeScript, compiled to public/app.js)
public/index.html      the page shell
public/style.css       styling
tsconfig.json          server build config (CommonJS -> dist/)
tsconfig.client.json   client build config (DOM -> public/app.js)
notes/                 your markdown files
```

## Using it

- **+ Note** / **+ Folder** in the sidebar. Nest by typing a path, e.g.
  `Work/Ideas` creates the folder and the note in one go.
- Typing autosaves after a short pause. `Ctrl/Cmd + S` saves immediately.
- The files are yours. Edit them in any other editor too; reopen a note to
  pick up outside changes.

## What it deliberately leaves out

No graph view, no plugins, no backlinks, no sync. If you later want
`[[wikilinks]]` with backlinks, that's the natural next thing to add.
