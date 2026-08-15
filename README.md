# Daffodil

A tiny local markdown notes app. Three things, nothing else:

1. A **folder sidebar** you can nest.
2. **Live rendering** as you type (markdown renders inline, and the raw syntax reveals itself only on the line your cursor is on).
3. Notes are plain **`.md` files** on your disk. No database, no lock-in.

Written in TypeScript, both the server and the browser code.

## Getting started

```sh
npm install
npm start        # builds the server + client bundle, then serves the app
```

`npm start` runs `npm run build` first, which compiles `src/server.ts` and bundles
`client/app.ts` into `public/app.js` (a generated file that is not checked in).
For live client rebuilds while developing, run `npm run watch:client` alongside
`npm run dev`.


