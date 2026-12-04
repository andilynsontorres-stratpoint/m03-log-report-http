# M03 — log-report CLI + bare node:http server

M03 lab build: a streaming `log-report` CLI that aggregates newline-delimited access logs into a JSON report, and a bare `node:http` server with three JSON endpoints (hand-rolled routing and body parsing). Plain JavaScript (ESM), Node 24 LTS, zero runtime dependencies.

## Requirements

- Node.js 24.x (`nvm use` reads `.nvmrc`).
- No database, no framework, no external services.

## Layout

- `scripts/generate-log.mjs` — deterministic synthetic log generator (writes to `data/`, git-ignored).
- `src/cli.mjs` — `log-report` CLI (`--file`, `--out`, `--top`), exit codes 0/1/2.
- `src/lib/line-stream.mjs` — newline splitter that respects chunk boundaries and multi-byte UTF-8.
- `src/lib/report.mjs` — aggregation + final report shape (pure).
- `src/server.mjs` — bare HTTP server entrypoint.
- `src/handler.mjs` — routing, body parsing, error shape (no framework).
- `src/config.mjs` — validated config (`PORT`, `LOG_LEVEL`).
- `src/store.mjs` — in-memory task store.
- `scripts/naive-readfile.mjs` — deliberate non-streaming comparison.
- `scripts/verify.mjs` — `node:assert` checks (run locally).
- `fixtures/sample.log` — small fixture used by `verify.mjs`.

## Setup

```bash
nvm use
npm install
```

## Generate a test log

```bash
# ~1 MB for quick checks
node scripts/generate-log.mjs --mb 1 --out data/sample-1mb.log

# ~100 MB (used for memory evidence in the write-up)
node scripts/generate-log.mjs
```

Data files under `data/` are ignored by git.

## Run the CLI

```bash
node src/cli.mjs --file data/access.log --out report.json --top 10
```

`node --run log-report -- --file data/access.log` also works (after installing dependencies).

## Run the server

```bash
node src/server.mjs
```

Optional env file:

```bash
cp .env.example .env
node --env-file=.env src/server.mjs
```

Endpoints (exactly three routes):

- `GET /health` → `{ status, service, uptimeSeconds, timestamp }`
- `GET /tasks` → `{ data, count }`
- `POST /tasks` with JSON body `{ "title": "..." }` → `{ data }` (201)

Other paths/methods return a JSON error `{ "error": { "code", "message" } }` (404/405). Malformed JSON → 400, wrong content type → 415, body over 16 KiB → 413.

## Verify (local)

```bash
node scripts/verify.mjs
```

## Memory evidence (recorded during M03)

| Run | Heap cap | Outcome |
| --- | --- | --- |
| `node src/cli.mjs` on `data/access.log` (100 MB), `/usr/bin/time -l` (macOS) | default | ~0.84 s real, ~101 MB max RSS, report written |
| same CLI | `--max-old-space-size=64` | succeeded, ~87.6 MB peak RSS (in-report sample) |
| `node scripts/naive-readfile.mjs` on same file | default | ~407 MB RSS at exit (loads full file into a string) |
| same naive script | `--max-old-space-size=64` | **exited 134 (OOM / GC thrash)** |

The CLI streams: it parses line-by-line via a `Transform` with a bounded carry buffer; the naive control fails under the heap cap on the 100 MB input. (Exact numbers vary by machine; see `EVIDENCE.md`.)

## What Express would remove (written from this server)

Hand-rolling `node:http` exposed concrete friction that Express would absorb:

1. **Routing** — every request is `req.method` + parsed `pathname`, checked by hand (including normalization of trailing slashes and 404 vs 405 based on “path exists but method not allowed”). Express gives you method/path matching, route parameters, and middleware ordering instead of a growing `if` chain.
2. **Body parsing** — I had to stream chunks, enforce a byte cap without buffering past it, drain the socket, parse JSON, reject non-objects/arrays, and map errors to status codes. Express (plus a JSON body parser) moves that to a well-tested middleware with consistent limits and content-type handling.
3. **Error and response conventions** — I manually set headers, serialised JSON, ensured errors don’t leak stack traces, and guaranteed a single envelope. Express middleware (and common patterns like `res.json`) standardise this; a central error handler replaces the per-route `try/catch` shape.
4. **Lifecycle and signals** — `SIGINT`/`SIGTERM` shutdown, request/headers timeouts, and “don’t write after headers sent” branches are boilerplate you must get right once; frameworks and hosting layers build on these primitives but the baseline is still easy to get subtly wrong.
5. **Observability and composition** — request IDs, logging, CORS, security headers, rate limits, and validation are separate concerns. Hand-rolled code mixes them into routing logic; Express makes it easy to layer middleware in a predictable order.

The point of the lab is exactly that pain: it’s small until it isn’t.

## npm hygiene notes (evidence captured)

This build has **no runtime dependencies**; npm skills were demonstrated in a throwaway temp directory during Apply (see `EVIDENCE.md`). Key takeaways: prefer `npm ci` in clean checkouts/CI, review `package-lock.json` diffs, vet packages before installing (maintenance, scripts, install size), and understand lifecycle scripts (`pre*`/`post*`) can run arbitrary code on install. `npm audit` results depend on the registry snapshot and network access; in the recorded runs, `npm audit`/`npm outdated` were exercised with `--offline` after a cached install context where applicable.
