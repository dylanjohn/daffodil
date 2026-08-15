# Contributing to Daffodil

## Authorship

All commits to this repository are authored by the maintainer. From now on I
commit my own code, and commits carry no automated or AI co-author attribution.

A `prepare-commit-msg` hook in `.githooks/` strips any AI co-author trailer as a
safety net. Enable the repo's hooks locally once:

```sh
git config core.hooksPath .githooks
```

## Commit messages

Daffodil uses [Conventional Commits](https://www.conventionalcommits.org/). Every
commit subject starts with a type, so history reads as a changelog.

```
<type>(<optional scope>): <subject>
```

- **subject** is imperative ("add", not "added"/"adds"), lowercase, no trailing
  period, and aims for ≤ 50 characters.
- **scope** is optional and names the area touched, e.g. `server`, `client`,
  `preview`, `sidebar`, `git`.
- An optional **body** (wrapped at 72 cols) explains *what* and *why*; an optional
  **footer** carries `BREAKING CHANGE:` or issue refs like `Refs #12`.

### Types

| Type       | Use for                                                    |
| ---------- | ---------------------------------------------------------- |
| `feat`     | A new feature                                              |
| `fix`      | A bug fix                                                  |
| `docs`     | Documentation only                                         |
| `style`    | Formatting; no change to code behavior                     |
| `refactor` | Change that neither fixes a bug nor adds a feature         |
| `perf`     | A performance improvement                                  |
| `test`     | Adding or fixing tests                                     |
| `build`    | Build system, bundling, or dependency changes             |
| `chore`    | Tooling / housekeeping that doesn't touch `src`            |

### Examples

```
feat(sidebar): nest folders via drag and drop
fix(git): keep local commit when push fails
docs: document the commit convention
refactor(client): split live preview out of app.ts
```

### The commit template

This repo ships a `.gitmessage` template that fills your editor with the format
and a type cheat-sheet. Enable it locally once:

```sh
git config commit.template .gitmessage
```

Then `git commit` (with no `-m`) opens the template. Skip it for a quick one-liner
with `git commit -m "feat: …"`.
