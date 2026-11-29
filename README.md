# Agentic Claims to Human-Readable

A **Retrieval-Augmented Generation (RAG) server + local vector database** written in
**TypeScript** that ingests EDI 837 health-care claims, parses them into
segment/element structures, retrieves 837 field definitions from a local vector
store, and exports **self-contained static HTML files** (a complete React bundle
baked in — no CDN, no network) that render the claim in a human-readable format.

Zero runtime npm dependencies: only Node.js (>= 18) and the TypeScript
compiler (dev dependency) are required.

> **Note on PHI:** this is a local development tool — it performs no
> authentication, authorization, or encryption. Read
> [HIPAA considerations](#hipaa-considerations) before processing real claims.

## Contents

**Use it** — [Quick start](#quick-start) · [Try it](#try-it) · [Configuration](#configuration) · [Troubleshooting](#troubleshooting)

**Understand it** — [How it works](#how-it-works) · [Scope and limitations](#scope-and-limitations) · [HTTP API](#http-api) · [Routes and handlers](#routes-and-handlers) · [AI knowledge-base fill](#ai-knowledge-base-fill-optional) · [The exported page](#the-exported-page) · [EDI 837 format notes](#edi-837-format-notes)

**Run it for real** — [HIPAA considerations](#hipaa-considerations) · [Production readiness](#production-readiness)

**Code map** — [Project layout](#project-layout) · [References](#references) · [License](#license)

## How it works

```
 raw 837 claim                RAG retrieval                      static HTML
 ┌──────────────┐   ┌─────────────────────────────┐   ┌──────────────────────┐
 │  ~-terminated │──▶│  1. parse837: split into     │──▶│  window.__CLAIM__    │
 │  837 segments │   │     segments + elements     │   │  + React 18 UMD      │
 └──────────────┘   │  2. embed each segment into  │   │  + a small React app │
                    │     a local vector DB       │   │  (1200px, 2 columns) │
                    │  3. retrieve the 837 KB     │   │  hover a field ⇄     │
                    │     definition for every    │   │  highlight in the    │
                    │     segment (top-k cosine)  │   │  raw electronic claim│
                    │  4. label every element     │   └──────────────────────┘
                    └─────────────────────────────┘
```

1. **Ingest** — the claim is parsed (`src/parse837.ts`) and each segment is
   embedded (deterministic hashing-trick sparse vectors, `src/embedding.ts`)
   and stored in a file-backed vector database (`src/vectorstore.ts`,
   `data/vectorstore.json`).
2. **Knowledge base** — at startup a built-in 837 (X12, professional)
   knowledge base (`src/knowledge837.ts`, 39 segment specs / 185 element
   definitions) is embedded and seeded into the same vector DB as `kb`
   records. Both counts are asserted against the KB itself by smoke step 13.
3. **RAG export** — on export the claim's segments are retrieved from the
   vector DB by claim id, and for every distinct segment id the matching
   definition spec is retrieved via a similarity search
   (`src/rag.ts`). Each element is then labeled with its field name +
   description.
4. **Static HTML** — `src/generate.ts` bakes the React 18 + ReactDOM UMD
   bundles (downloaded to `vendor/` on first run, `src/vendor.ts`), the claim
   view's stylesheet and application script (real files in `src/web/assets/`,
   read through `src/web/assets.ts`), and the labeled claim payload into a
   single HTML file under `output/`.
5. **Optional AI fill** — at ingest, segments the built-in KB does not define
   can be filled in from a configurable AI endpoint (off by default, never
   blocks ingestion): [AI knowledge-base fill](#ai-knowledge-base-fill-optional).

## Scope and limitations

Worth knowing before you point a real interchange at it:

| | |
| --- | --- |
| **Claim types** | 837P (professional), against the built-in `005010X222` knowledge base. 837I / 837D are [planned as data, not code](#separating-knowledge-database-and-storage-from-code) — not implemented. |
| **Validation** | none. The parser is structural — it splits segments and pads them to known element counts ([EDI 837 format notes](#edi-837-format-notes)). It does not assemble HL loops, enforce required elements, or check code lists, and it generates no 999 / 277 acknowledgements. |
| **Deduplication** | none — every ingest mints a fresh claim id, so posting the same file twice gives you two claims. Idempotency by `ISA05`/`ST02` is a [production item](#other-production-readiness-work). |
| **Retrieval** | deterministic hashing-trick sparse vectors + cosine similarity, one full scan of the record list per query. Enough to demonstrate RAG; not production recall, and O(n) in stored records. |
| **Topology** | one process, one JSON file (`data/vectorstore.json`), no coordination between concurrent processes. |
| **Security** | no authentication, authorization, or encryption — see [HIPAA considerations](#hipaa-considerations). |

## Quick start

| Script | What it does |
| --- | --- |
| `npm run build` | `tsc` → `dist/`, then copies `openapi.json` next to it |
| `npm start` | build, then boot the server on `:8370` (it prints the route table) |
| `npm run serve` | boot **without** rebuilding |
| `npm test` | build, then run the smoke test |
| `npm run cli -- <cmd>` | the CLI — identical to `node dist/cli.js <cmd>` |

```bash
npm install
npm start            # terminal 1: build + serve on http://localhost:8370
```

The CLI is an HTTP client: the server must be running, and `dist/` must exist.
Point it at another instance with `BASE_URL`.

```bash
npm run cli -- ingest samples/sample-837.txt
# Ingested 837-mx1510j1-66d8 (33 segments)
# Export:  node dist/cli.js export 837-mx1510j1-66d8

npm run cli -- list
# 837-mx1510j1-66d8 - 33 segments, 142 fields, 2026-11-29T01:05:38.798Z
#    view: http://127.0.0.1:8370/files/claim-837-mx1510j1-66d8.html

npm run cli -- export 837-mx1510j1-66d8
# Exported claim-837-mx1510j1-66d8.html -> <repo>/output/claim-837-mx1510j1-66d8.html
# View:    http://127.0.0.1:8370/files/claim-837-mx1510j1-66d8.html

npm run cli -- summary 837-mx1510j1-66d8 deidentified
```

`ingest -` reads the interchange from stdin, `raw <claimId>` prints it back as
reconstructed from the vector DB, and `summary <claimId>` without
`deidentified` includes PHI (the bundled sample is synthetic). Failures print
`Error: <reason>` and exit 1.

Then open `output/claim-<id>.html` — self-contained, works offline.

The end-to-end smoke test covers the parser, KB round-trip, retrieval
accuracy, persistence, HTML generation, AI fill, the route table against
`openapi.json`, every HTTP route incl. its 400/404/405 replies, and the claims
this README makes about itself — every `file:line` citation, the KB size, and
the zero-runtime-dependency statement (steps 12-13). `test/smoke.ts` is the
table of contents; each step is one file under `test/steps/`, and the fixtures
they share live in `test/helpers/`:

```bash
npm test
```

It is side-effect free: every step runs against a temp store under
`os.tmpdir()` and never touches `data/` or `output/`.

## Try it

Same operations over HTTP — `npm start` in one terminal, then:

```bash
curl -sX POST localhost:8370/api/claims \
     --data-binary @samples/sample-837.txt
```

```json
{
  "claimId": "837-mx1510j1-66d8",
  "meta": { "segmentCount": 33, "elementCount": 142, "bytes": 893,
            "fileName": "claim-837-mx1510j1-66d8.html", "createdAt": "…" },
  "kb":   { "disabled": true, "filled": [], "failed": [] },
  "url":  "/api/claims/837-mx1510j1-66d8"
}
```

`kb.disabled: true` only means no AI endpoint is configured — the claim was
ingested regardless ([AI knowledge-base fill](#ai-knowledge-base-fill-optional)).

**How the body is read:** only `Content-Type: application/json` is parsed as
JSON, and then the claim text is taken from `claim`, `raw`, or `text`.
Anything else — including no content-type at all — is taken as the raw
interchange, so `--data-binary @claim.txt` needs no headers. Bodies above
20 MB are refused with `413`.

```bash
curl -sX POST localhost:8370/api/claims -H 'content-type: application/json' \
     -d '{"claim": "ISA*00*          *00*          … ~GS*HC…~"}'
```

The rest are GETs; the id comes from the ingest reply:

```bash
curl -s localhost:8370/api/claims                    # { "claims": [ { claimId, segmentCount, elementCount, createdAt, fileName } ] }
curl -s localhost:8370/api/claims/837-mx1510j1-66d8  # { claimId, createdAt, segmentCount, elementCount, bytes, fileName }
curl -s localhost:8370/api/claims/837-mx1510j1-66d8/raw   # { claimId, raw, segmentCount }
```

The summary is where the retrieval pays off, and the de-identified variant is
the one you can paste into a ticket:

```bash
curl -s localhost:8370/api/claims/837-mx1510j1-66d8/summary
# "…prepared 2025-11-19, submitted by SMITH, JANE MD (NPI 1234567893) to ACME
#  HEALTH PLAN… Claim 1234567890: JOHN DOE (male, 56 years old) was billed
#  $450.00 for 1 unit of CPT 99213 (office visit, established patient)…"

curl -s 'localhost:8370/api/claims/837-mx1510j1-66d8/summary?deidentify=1'
# "…with the preparation date redacted… Claim [claim number redacted]: a patient
#  was billed $450.00 for 1 unit of CPT 99213…"
#   + "redactions":  ["claim numbers","dates","names","party IDs",
#                     "age/sex detail","remarks"]
#   + "usedElements": ["CLM01","CLM04","SV102","SBR03", …]   # what it read
```

`usedElements` is the minimum-necessary record: **every element the summary
read**, which is not always what it printed — the age may come from `SBR06`
while `CLM07` was read as well, and a line priced from `L02` (a loop with no
`ALX`) lists `L02`. Those elements are declared once, in the field table at the
top of `src/summary.ts`, and the reader records each code as it reads it, so the
list cannot drift from the reads it describes; smoke step 7 pins it element by
element.

Export — or skip this and just fetch the file, it is generated lazily:

```bash
curl -sX POST localhost:8370/api/claims/837-mx1510j1-66d8/export
# { "claimId": "…", "fileName": "claim-….html", "filePath": "<repo>/output/claim-….html",
#   "url": "/files/claim-….html",
#   "rag": { "labeledElements": 142, "totalElements": 142, "kbHits": 18 } }
```

`labeledElements / totalElements` is the RAG coverage for that claim — 142/142
here means every element got a name and description from the KB, from 18
retrieved segment specs.

And the retrieval itself:

```bash
curl -s 'localhost:8370/api/search?q=patient%20name&scope=kb&k=2'
# { "query": "patient name", "scope": "kb",
#   "hits": [ { "score": 0.3087, "claimId": "kb", "segId": "RDM", "text": "SEG RDM …" }, … ] }
```

`scope` is `kb` (definitions only, the default), `seg` (raw text of ingested
segments — **PHI**) or `all`; `k` defaults to 5 and is capped at 25.

## Configuration

| Variable | Default | Effect |
| --- | --- | --- |
| `PORT` | `8370` | listen port |
| `HOST` | `0.0.0.0` | bind address — set `HOST=127.0.0.1` unless something fronts the app ([HIPAA considerations](#hipaa-considerations), item 9) |
| `BASE_URL` | `http://127.0.0.1:8370` | where the CLI sends its requests |
| `AI_ENDPOINT` | *(unset)* | enables the AI knowledge-base fill |
| `AI_API_KEY` / `AI_MODEL` / `AI_TIMEOUT_MS` / `AI_ENABLE_THINKING` | see that section | AI fill tuning — [AI knowledge-base fill](#ai-knowledge-base-fill-optional) |

Those are the only knobs. `data/`, `output/`, `vendor/` and the `openapi.json`
path are fixed by `src/paths.ts` (the browser assets resolve the same way from
`src/web/assets.ts`); making them env-overridable is "Step 0" in
[Production readiness](#production-readiness).

## Troubleshooting

| Symptom | Cause / fix |
| --- | --- |
| CLI prints `Error: fetch failed` | the server isn't running — `npm start` first, or point `BASE_URL` at the right host |
| `Cannot find module '…/dist/cli.js'` | nothing has been built — `npm run build`, or use `npm run cli -- …` |
| First run is slow, then the export works | the React UMD bundles are fetched **once** from unpkg (jsDelivr fallback) into `vendor/`. Air-gapped: pre-place both files, URLs in [References](#references) |
| `400 {"error":"Parse failed: …"}` | the body held no `~`-separated segments — check you posted the interchange itself, not a wrapper |
| `[kb-fill] failed for X: AI endpoint timed out …` | the model is thinking instead of answering — `AI_ENABLE_THINKING=0`, or raise `AI_TIMEOUT_MS` if you want its chain-of-thought |
| `[kb-fill] failed for X: definition stored but not retrievable` | the chunk was written but reads back as nothing — counted as a gap, so the next ingest retries it |
| export still shows `Element N` after a fill | that segment landed in `kb.failed`, not `kb.filled` — check the ingest response body or the `[kb-fill]` server log |
| `400 {"error":"Invalid JSON body"}` | `content-type: application/json` was sent with a body that is not JSON (drop the header to post raw text) |
| `400 {"error":"JSON body must include a \"claim\" string"}` | JSON body without a non-empty `claim` / `raw` / `text` field |
| `413 {"error":"Body too large"}` | ingest body above 20 MB — split the interchange |
| `404 {"error":"Claim not found: …"}` | that id is not in `data/vectorstore.json`: the store was cleared, or you are talking to a different checkout |
| Server refuses to start: `corrupt vector DB: … has no records array` | `data/vectorstore.json` was hand-edited or truncated by a hard kill — restore a backup, or use `rm -rf data output` below. It refuses rather than starting empty, because an empty-looking store is how a lost data file gets mistaken for a wiped one |
| Export looks stale or was deleted | nothing to do — `GET /files/<name>` regenerates it; delete `output/claim-<id>.html` to force a rebuild |
| `GET /api/search` returns no hits | `scope=kb` only matches KB text — try another `q=`, or `scope=all` (**PHI**) |
| Want a clean slate | `rm -rf data output` — both are git-ignored; claim ids and exports are the only things lost |

`npm test` touches neither directory: every step runs against a temp store in
`os.tmpdir()`.

## HTTP API

| Method | Path                              | Description                                    |
| ------ | --------------------------------- | ---------------------------------------------- |
| GET    | `/`                               | Index page: claim list + paste-to-ingest form  |
| POST   | `/api/claims`                     | Ingest a claim (raw text or JSON `{claim}`)    |
| GET    | `/api/claims`                     | List ingested claims                           |
| GET    | `/api/claims/:id`                 | Claim metadata                                 |
| GET    | `/api/claims/:id/raw`             | Reconstructed raw 837 text (from the vector DB)|
| GET    | `/api/claims/:id/summary`         | Plain-English claim summary (`?deidentify=1` redacts PHI)|
| POST   | `/api/claims/:id/export`          | Generate the static HTML (JSON reply)          |
| GET    | `/files/:name`                    | Serve an exported HTML (lazy-generated)        |
| GET    | `/api/search?q=&scope=&k=`        | Similarity search over the vector DB (RAG demo)|
| GET    | `/openapi.json`                   | OpenAPI 3.0 document (spec of this API)        |

That is the same list the server prints at startup. How it is built, dispatched,
and kept in sync with the spec is in [Routes and handlers](#routes-and-handlers).

## Routes and handlers

The HTTP surface is a **declarative route table**, not an if-chain: every
endpoint is one `r.get()` / `r.post()` line with a summary beside it, grouped
by resource under `src/routes/`. `npm start` prints that same table, and
`npm test` asserts it against `openapi.json`, so this README's table, the
startup banner, the spec and the code cannot drift apart unnoticed.

```
 request
   │   http.createServer(router.asHandler())      src/server.ts
   ▼
 Router.handle  match → 404/405/500 → access log  src/http/router.ts
   ▼
 route table    one line per endpoint              src/routes/index.ts
   ▼             (app.ts · claims.ts · files.ts · search.ts)
 handlers        ~5 lines: read → call → reply      src/routes/claims.ts
   ▼
 services       claim + search operations           src/services/claims.ts
   ▼             (no `http` import anywhere)        src/services/search.ts
 VectorStore    the only stateful component         src/vectorstore.ts
```

| Layer | File | What lives there |
| --- | --- | --- |
| boot | `src/server.ts` | `boot()`: vendor bundles, load DB, seed KB, `listen`; `logStartup()` prints the banner |
| router | `src/http/router.ts` | `Router`: `get` / `post` / `add`, `list()`, `handle()`, `asHandler()` |
| pattern compiler | `src/http/router.ts` | `compile()` — `:name` → `[^/]+`, `:name{regex}` → a pinned shape |
| replies | `src/http/respond.ts` | `sendJson` / `sendHtml` / `readBody`, `HttpError`, `notFoundClaim` |
| route table | `src/routes/index.ts` | `registerRoutes()` — one `register*Routes()` call per resource |
| claim routes | `src/routes/claims.ts` | the six `/api/claims*` endpoints (`ID` path const, `readClaimText()`, `exportResponse()`) |
| export route | `src/routes/files.ts` | `/files/:name` — `path.basename()` + `.html` guards, lazy generation |
| search route | `src/routes/search.ts` | `?q=` / `?scope=` / `?k=` parsing |
| app routes | `src/routes/app.ts` | `/`, `/healthz`, `/openapi.json` |
| services | `src/services/claims.ts` | `ingestClaim`, `listClaims`, `getMeta`, `getRawClaim`, `loadLabeledClaim`, `exportClaim` |
| search service | `src/services/search.ts` | `searchClaims`, `normalizeScope`, `parseLimit` |
| state | `src/store.ts` | `store` singleton, `newClaimId()`, `seedKnowledgeBase()` |
| markup | `src/web/indexPage.ts`, `src/web/assets/` | `indexHtml()` fills the `<!--ROWS-->` marker in `index.html` (kept out of the route files) |

A whole handler, start to finish (`src/routes/claims.ts`, `registerClaimRoutes()`):

```ts
r.get(ID, 'Claim metadata', (c) => {
  const claimId = param(c, 'claimId');            // router.ts · param()
  const meta = getMeta(d.db, claimId);            // services/claims.ts · getMeta()
  if (!meta) throw notFoundClaim(claimId);        // respond.ts · notFoundClaim()
  sendJson(c.res, 200, meta);                     // respond.ts · sendJson()
});
```

**Handlers never write a 4xx by hand.** Throwing `HttpError`
(`src/http/respond.ts`) — or the `notFoundClaim()` helper — makes the
router emit `{"error": …}` with the right status (`handle()` in
`src/http/router.ts`, line-numbered in the table below), so the old
`writeHead` + `JSON.stringify` + `return` blocks exist in exactly one place.

### Route patterns

`:claimId` matches one path segment (`[^/]+`); append a constraint to pin a
shape — the claim id is `:claimId{[A-Za-z0-9-]+}` (`src/routes/claims.ts`, the
`ID` const) and an export name is `:name{[\w.-]+}` (`src/routes/files.ts`),
both carried over from the pre-refactor regexes. Because a param can never cross a
`/`, registration order is irrelevant: `/api/claims/:claimId` cannot shadow
`/api/claims/837-abc/export`. Path params are URI-decoded for you
(`decodeSegment()` in `src/http/router.ts`).

### Response codes the router owns

This is the one table that quotes line numbers on purpose: every row is a claim
about behavior, and the number says exactly where to check it. The last column
is the `assert(...)` message in `test/steps/` — grep that string rather than
trusting a position, and read `—` as *nothing asserts this*.

| Situation | Reply | Implemented at | Asserted by |
| --- | --- | --- | --- |
| path not registered | `404 {"error":"Not found: GET /nope"}` | `src/http/router.ts:165` | `'unknown path -> 404'` |
| path registered, wrong method | `405` + `Allow: GET, POST` | `src/http/router.ts:154` | `'known path, wrong method -> 405'`, `'405 carries an Allow header'` |
| `HEAD` on a GET route | headers only, no body | `src/http/router.ts:142` | `'HEAD is served by the GET route'` |
| ingest body over 20 MB | `413 {"error":"Body too large"}` | `src/http/respond.ts:65` | — |
| handler throws `HttpError` | that status, `{"error": msg}` | `src/http/router.ts:167` | `'unparseable claim -> 400'` |
| unexpected throw | `500 {"error": msg}` | `src/http/router.ts:167` | — |
| `?q=` missing | `400 {"error":"Missing ?q="}` | `src/routes/search.ts:13` | `'search needs ?q='` |
| `?scope=bogus` | treated as — and echoed as — `kb` | `src/services/search.ts:31` | `'unknown scope falls back to kb'` |
| `?k=abc` | falls back to `5` (cap: 25) | `src/services/search.ts:36` | `'?k= is capped at 25'` |
| `/files/x.txt` | `400 {"error":"Only .html files can be served"}` | `src/routes/files.ts:18` | `'only .html is served'` |

`405` and `413` are documented in `openapi.json` as
`components.responses.Error405` / `Error413` and referenced by every operation,
so generated clients see them too.

### Startup banner

`npm start` prints exactly what `Router.list()` returns (`src/http/router.ts`),
via `logStartup()` in `src/server.ts`: a `method` / `path` / `summary` table of
the same 12 endpoints as the [HTTP API](#http-api) table — with the compiled
patterns (`/api/claims/:claimId{[A-Za-z0-9-]+}`) in place of the shorthand —
then the vector-DB path, the export directory, and the AI-fill status. The
running server always shows what it serves, which is what makes
[Keeping the docs in sync](#keeping-the-docs-in-sync) worth checking.

Every request also logs one line (`METHOD url -> status ms`, emitted by
`handle()` in `src/http/router.ts`) — the same single line as before the
refactor, and the only audit trail today (see
[HIPAA considerations](#hipaa-considerations), item 6).

### Keeping the docs in sync

The route list exists in three human-facing places: this README's
[HTTP API](#http-api) table, the startup banner above, and `openapi.json`.
Smoke step 10 (`test/steps/10-route-table.ts`) takes `router.list()`, normalizes it with
`toOpenApiPath()` (`src/http/router.ts`; `:claimId{…}` → `{claimId}`), and
compares it to the spec **in both directions** — a route implemented but
undocumented, or documented but not implemented, fails `npm test`.

### Adding a route

1. Write the operation as a plain function in a service (`ingestClaim()` in
   `src/services/claims.ts`, `searchClaims()` in `src/services/search.ts`).
   Services take the `VectorStore` as a parameter and must not import `http` —
   that is what keeps them unit-testable and what `createRouter({ db, outputDir })`
   in `src/routes/index.ts` relies on.
2. Register **one line** in the matching resource file, e.g.
   `r.get(ID + '/audit', 'Audit trail for the claim', handler)`
   (`src/routes/claims.ts`). Add the summary — it feeds the banner and the
   drift check.
3. Reply with `sendJson` / `sendHtml` (`src/http/respond.ts`), or
   `throw new HttpError(409, '…')` and let `handle()` in `src/http/router.ts`
   format the failure.
4. Document the path and its responses in `openapi.json`. Forget this step and
   `npm test` fails with the exact route name.
5. Exercise it in smoke step 11 (`test/steps/11a-http-replies.ts` for the
   replies the router owns, `test/steps/11b-claim-routes.ts` for a resource's
   lifecycle), which runs the real router against a temp vector DB and a temp
   output dir via `startApi()` (`test/helpers/api.ts`) — no repo state is
   touched.

## AI knowledge-base fill (optional)

The built-in KB covers 39 common 837 segments. When a claim uses a segment
(or an element position) the KB does not define, ingestion can ask a
configurable AI endpoint to look up the official X12 definitions and add
them to the knowledge base — future-proofing against rare or unknown
fields (`src/aidefinitions.ts`).

- **Off by default.** Set `AI_ENDPOINT` to enable. Any OpenAI-compatible
  `chat/completions` endpoint works (OpenAI, Ollama, vLLM, a LiteLLM
  proxy, …).

| Variable           | Default       | Purpose                                      |
|--------------------|---------------|----------------------------------------------|
| `AI_ENDPOINT`      | _(unset)_     | Full URL of the chat-completions endpoint    |
| `AI_API_KEY`       | _(empty)_     | Bearer token, when the endpoint needs one    |
| `AI_MODEL`         | `gpt-4o-mini` | Model to use                                 |
| `AI_TIMEOUT_MS`    | `30000`       | Per-segment request timeout                  |
| `AI_ENABLE_THINKING` | `1`          | `0` asks vLLM/Qwen3-style deployments to answer without a chain-of-thought trace (sends `chat_template_kwargs`); ignored by endpoints that do not support it |

**How it works:** at ingest, every segment id and element position in the
claim is checked against the vector-DB KB (`findKbGaps`). For each gap, a
prompt asks the AI for the X12 definitions of the missing positions in the
exact KB chunk format (`SEG … / EL NN …`); the response is validated with
the same `parseKbChunk()` as the built-in KB (segment id must match and
every missing position must be defined) and upserted into the KB as a `kb`
record with `meta.source = 'ai'`. Exports/summaries then label those
fields via the normal RAG path, and re-ingesting the same claim never
re-fetches (gaps are re-checked first).

**Reasoning-model friendly:** the request is *streamed* (SSE), so models
that spend minutes "thinking" before answering keep the connection alive
instead of being cut by a proxy idle/read timeout; endpoints that ignore
`stream` and answer with plain JSON are handled too. Responses that
inline the chain-of-thought in `content` are handled by taking the last
SEG/EL block after the closing answer-separator tag. A 30 KB content cap
stops degenerate looping generations from growing unbounded — such
responses fail fast and cleanly instead of hanging.

**Choosing a model / thinking mode.** Measured against the whole sample
claim with an **empty** KB, so every one of its 18 distinct segments was a
gap:

| Deployment | `AI_ENABLE_THINKING` | Result |
| --- | --- | --- |
| vLLM, `qwen3.8-flash-next-fp4-local` | `0` (off) | 18/18 segments filled in 80 s (~3 s each), every chunk validated, 142/142 fields labeled |
| same endpoint | default (on) | no answer at all in 120 s — that stack streams the trace in `delta.reasoning`, never in `delta.content`, so the call has to be timed out |

Chain-of-thought is worth enabling only where it actually completes: on one
27B-class reasoning model it produced accurate definitions in
seconds-to-minutes per segment and occasionally degenerated into loops.
Start with `AI_ENABLE_THINKING=0` and raise `AI_TIMEOUT_MS` if you turn it
back on. A failed fill is simply retried on the next ingest, and the failure
now names the knob to turn — e.g. `AI endpoint timed out after 45000ms
without an answer (it streamed 10527 reasoning characters and no content -
set AI_ENABLE_THINKING=0 or raise AI_TIMEOUT_MS)`.

**Check what it wrote.** A fill is a *claim* about the X12 standard, not a
lookup in it: the response is validated for format (segment id matches, every
requested position defined, description present) but nothing compares it to a
canonical spec. Model and built-in definitions disagree in both directions —
for `ISA01` the built-in KB says "Functional Identifier Code" where the model
said "Authorization Information Qualifier", which is the canonical name.
Spot-check the exported HTML after a fill; AI records carry
`meta.source = 'ai'` in `data/vectorstore.json` and can be deleted by hand.

**Stored is not the same as usable.** After the upsert, the fill re-retrieves
the chunk it just wrote and counts the segment in `kb.failed` — not
`kb.filled` — when it cannot be read back, so `kb.filled` really does mean
"this will label the export". Retrieval tries the similarity search first and
then falls back to the KB record keyed to that segment id: an AI chunk is
usually far longer than a hand-written one (all the standard positions plus a
sentence each) and cosine over L2-normalized hashing vectors favours short
chunks, so without that fallback a segment could sit in the store and still
export as `Element N`.

**Never blocks ingestion:** an unset endpoint, a failed call, or an
unvalidated response is logged and the claim is ingested as usual (unknown
fields keep the `Element N` fallback label). The fill result is returned
in the ingest response (`kb.filled` / `kb.failed`) and printed by the CLI.

**HIPAA:** the prompt contains only the segment id, 1-based element
positions, the interchange standard version (ST03) and existing KB
definitions — never claim data values. No PHI is sent to the AI endpoint.

## The exported page

1200px max content width, two side-by-side cards (stacked on narrow screens):
the **electronic claim** (raw EDI, every element individually addressable) and
the **parsed fields** (read-only form fields — field name = data type from the
RAG-retrieved 837 definition, value = the data). Hovering either side
highlights the exact span of that element in the other.

```
┌──────────────────────────  EDI 837 Claim  ──────────────────────────────┐
│  Claim ID: 837-…  ·  33 segments  ·  142 fields  ·  generated …       │
│                                                                       │
│ ┌─────────────────────────────────┐ ┌─────────────────────────────────┐│
│ │ Electronic Claim                │ │ Parsed Fields                   ││
│ │                                 │ │                                 ││
│ │  8. CLM*1234567890*1234567893*  │ │  CLM — Claim                   ││
│ │  45*70*450.00*25*56*22*A        │ │  ┌───────────────────────────┐  ││
│ │        ▲ hovered element is     │ │  │ CLM01 Claim Number        │  ││
│ │        highlighted in yellow    │ │  │ [1234567890             ] │  ││
│ │                                 │ │  ├───────────────────────────┤  ││
│ │  9. SV1*46*99213                │ │  │ CLM04 Claim Type Code     │  ││
│ │                                 │ │  │ [70                     ] │  ││
│ └─────────────────────────────────┘ └─────────────────────────────────┘│
└─────────────────────────────────────────────────────────────────────────┘
```

## EDI 837 format notes

The parser (`src/parse837.ts`) targets the standard X12 4010/5010 interchange
layout used by 837 claims:

- segments are terminated by `~` (the ISA additionally carries the
  end-of-interchange `:~` / `>~` control marker),
- elements — **including inside the ISA segment** — are separated by `*`,
- a legacy fallback handles `|`-separated, one-segment-per-line files,
- known element counts (e.g. `CLM` = 9 in this knowledge base) are used to
  pad short segments so every labeled field keeps a stable
  `<segmentIndex>-<elementIndex>` key for the hover mapping.

## HIPAA considerations

> **Short answer:** this project is a **local development tool, not a
> production PHI system**. It authenticates no one, authorizes nothing, and
> does not encrypt PHI in transit or at rest. It is fine to run as long as it
> only ever sees the bundled **synthetic** sample (which is not PHI) on a
> machine you control. The moment **real claims** flow through it, it fails
> several HIPAA Security Rule (45 CFR §164) technical safeguards. The fix is
> not to re-architect this app but to run it **behind a wrapping API / reverse
> proxy** that performs TLS termination, authentication, per-claim
> authorization, and audit logging. Details below.

### What this design already does right

- **PHI never leaves the machine.** No external APIs, no LLM calls, no CDNs at
  runtime, no telemetry: parsing, RAG, and HTML generation are 100% local, and
  exported HTML is self-contained (works offline). Because no external
  service ever touches the data, **no BAA is required** — *keep it that way*
  (do not swap the local vector DB for a hosted service or add an LLM API
  without a BAA + data-flow review).
- **The bundled sample is synthetic** (`samples/sample-837.txt` uses fake
  payer/provider/claim numbers), so normal dev/test use does not involve PHI.
- `/files/` path handling is traversal-safe (`path.basename` + `.html` only,
  `src/routes/files.ts:17`), and ingest bodies are capped at 20 MB
  (`src/http/respond.ts:58`).

### Why it is NOT HIPAA-safe as-is

1. **No authentication** (`src/routes/*.ts`, dispatched by `handle()` in
   `src/http/router.ts`): no handler ever checks who is asking. Anyone who can
   reach the port can ingest, list, read,
   export, and search. → §164.312(a)(1) access control, §164.312(a)(2)(i)
   unique user identification.
2. **No authorization / no claim-view permissions**: there is no notion of
   users, roles, or per-claim access. `GET /api/claims` (and the index page)
   enumerates *all* claims, and `GET /files/<name>` serves *any* exported
   HTML — with lazy generation on first request. → §164.308(a)(4) access
   management, and Privacy Rule minimum-necessary (§164.502(b)).
3. **No transport encryption**: plain HTTP only — `http.createServer` in
   `src/server.ts`, no TLS → §164.312(e)(1) transmission security.
4. **PHI at rest is unencrypted plaintext**: `data/vectorstore.json` stores
   every ingested segment's **raw text** (`text: seg.raw`) plus claim
   metadata, and each `output/claim-*.html` is a self-contained copy of the
   **entire claim** that can be carried anywhere and opened in any browser.
   No disk- or field-level encryption → §164.312(a)(1)(ii)(A) (addressable).

5. **Search is a PHI-content oracle**: `GET /api/search?scope=seg` (or
   `all`) — `searchClaims()` in `src/services/search.ts` — returns raw segment
   text (up to 400 chars) for any ingested claim, so anyone can query across
   all claims' PHI content.
6. **No audit controls**: only a stdout request line
   (`method url -> status ms`, from `handle()` in `src/http/router.ts`) — no
   identity, not stored, not protected → §164.312(b).
7. **No session management** (no inactivity timeout / automatic logoff) →
   §164.312(a)(1)(ii)(B).
8. **No integrity or contingency safeguards**: a single JSON file, no
   checksums, no backup/DR story → §164.312(c)(1), §164.308(a)(7).
9. **Defaults widen exposure**: the server binds to `0.0.0.0` by default
   (`HOST` env in `src/server.ts`), and 500 responses echo internal
   `err.message` to the client (`handle()` in `src/http/router.ts`).

### Making it safe: a wrapping API / proxy that enforces claim-view permissions

Keep the app unchanged (or nearly so) and put an **enforcement layer** in
front of it that owns everything the app does not: TLS, identity,
per-claim permissions, and audit.

```
 user (browser)
    │  HTTPS (TLS terminated here)
    ▼
 wrapping API / reverse proxy
  · authenticate the user (SSO/OIDC/SAML + MFA, or strong unique credentials)
  · enforce claim-view permissions on every PHI-touching route
  · append-only audit log of every allow/deny
  · filter list responses to claims the user may view
    │  plain HTTP, internal only
    ▼
 this app — run with HOST=127.0.0.1 (loopback, unreachable outside the proxy)
```

1. **Loopback-only app.** Run with `HOST=127.0.0.1` (or a private interface)
   so only the proxy can reach it; the app never listens on a public
   interface.
2. **TLS at the proxy.** The wrapper terminates HTTPS (nginx, Caddy, or a TLS
   Node server); nothing PHI-shaped ever crosses a wire in the clear
   (§164.312(e)(1)).
3. **Authentication.** The wrapper authenticates every request (corporate
   SSO/OIDC/SAML with MFA preferred; at minimum unique user IDs —
   §164.312(a)(2)(i)) and holds the session; the app stays stateless.
   Enforce inactivity timeouts / automatic logoff (§164.312(a)(1)(ii)(B)).

4. **Claim-view authorization (the core of it).** The wrapper maintains an
   ACL — e.g. `user → { view: [claimIds] }` or a policy like
   `role = biller AND claim.facility = user.facility` — and checks it before
   forwarding, **deny by default**. Since ingest also flows through the
   wrapper, it can capture claim attributes (payer, facility, submitting
   user) at ingest time and auto-grant visibility (e.g. to the submitting
   user + their group). Route rules:

   | Route | Rule |
   | --- | --- |
   | `GET /api/claims`, `GET /` | forward, then **filter** the list to claims the user may view |
   | `GET /api/claims/:id`, `GET /api/claims/:id/raw`, `GET /api/claims/:id/summary` | `canView(user, claimId)`, else **403** (the summary's `deidentify=1` variant is no longer PHI once redacted, but is still gated by default) |
   | `POST\|GET /api/claims/:id/export` | `canView(user, claimId)`, else **403** |
   | `GET /files/claim-<id>.html` | derive `claimId` from the name; `canView(user, claimId)`, else **403** (this also blocks lazy generation for non-viewable claims) |
   | `POST /api/claims` (ingest) | role-gated (e.g. an `ingest` service account / batch role); interactive users denied, or granted visibility only to their own submissions |
   | `GET /api/search` | **deny** (it is a PHI-content oracle); if a demo is needed, allow only `scope=kb` for users holding a search permission |
   | `GET /healthz` | keep it internal; deny at the public edge |

   Log every decision (allow/deny + reason) — this *is* the audit control
   (§164.312(b)).
5. **Treat the exported HTML as a PHI artifact.** Even for an authorized
   viewer, the HTML is a portable, complete copy of the claim. Mitigations:
   serve it only through the wrapper with `Cache-Control: no-store`; prefer
   **short-lived signed URLs** (token bound to `claimId + user + expiry`)
   over the stable `claim-<id>.html` name; add a **per-user watermark**
   (user ID + timestamp) to the generated HTML; and consider generating on
   demand and deleting the file after first authorized delivery (TTL)
   instead of persisting `output/` indefinitely. When only an explanation is
   needed (a ticket, an email, a report), prefer
   `GET /api/claims/:id/summary?deidentify=1`: Safe-Harbor-style redaction
   (names, party IDs, claim numbers, dates, age/sex detail, remarks) keeps
   amounts and service codes, so the billing stays explainable without the
   output being PHI.
6. **Encrypt PHI at rest.** The wrapper cannot encrypt the app's files, so do
   it at the environment: LUKS/dm-crypt (or encrypted cloud volumes) for
   `data/` and `output/`, and run the app as a dedicated least-privilege OS
   user. If file-level (not just disk-level) encryption is required, that is
   an app change: AES-GCM-encrypt segment text in `data/vectorstore.json`
   with a KMS-held key, and stop persisting `output/*.html` — stream the HTML
   from the export endpoint instead.
7. **Integrity + contingency.** Checksum claim text at ingest and verify on
   read (§164.312(c)(1)); encrypted backups of `data/` + a disaster-recovery
   runbook (§164.308(a)(7)).
8. **Operational hygiene.** A risk analysis (§164.308(a)(1)) scoped to the
   wrapper + app; no real PHI in dev environments (keep using the synthetic
   sample); workforce training; and re-audit the data flow before adding
   anything external (LLM API, hosted vector DB) — that would require a BAA.

#### Sketch of the wrapper (Node, schematic — not a full implementation)

```js
// wrapper.js — the enforcement layer in front of the app
const https = require('https');
const BACKEND = 'http://127.0.0.1:8370';        // app: loopback only

const auth  = { /* OIDC/SAML session validation -> { user, roles } */ };
const acl   = { canView(user, claimId) { /* grants or role+attribute policy */ } };
const audit = { log(e) { /* append-only, tamper-protected store */ } };

https.createServer({ key, cert }, (req, res) => {
  const user = auth.user(req);                     // 1) authenticate (else 401)
  if (!user) return res.writeHead(401).end();

  const claimId =
    (req.url.match(/^\/api\/claims\/([A-Za-z0-9-]+)/) || [])[1] ||
    (req.url.match(/^\/files\/claim-([A-Za-z0-9-]+)\.html$/) || [])[1];

  let decision;
  if (req.url === '/healthz' || req.url.startsWith('/api/search'))
    decision = 'deny';                             // no external healthz / search
  else if (req.method === 'POST' && req.url === '/api/claims')
    decision = auth.roles(req).includes('ingest') ? 'allow' : 'deny';
  else if (claimId && !acl.canView(user, claimId))
    decision = 'deny';                             // claim-view permission
  else decision = req.url.startsWith('/api/claims') ? 'filter' : 'allow';

  audit.log({ ts: new Date().toISOString(), user,
              req: req.method + ' ' + req.url, claimId, decision }); // 2) audit
  if (decision === 'deny') return res.writeHead(403).end('Forbidden');
  proxyToBackend(req, res, { decision });          // 3) forward (or filter list)
});
```

## Production readiness

The current shape — one process, JSON state files in the repo root, and the
knowledge base compiled into the code — is right for a local tool and wrong
for production. The primary move is to **separate knowledge, database, and
storage from the code**, which also makes the app tier stateless and
horizontally scalable.

### Separating knowledge, database, and storage from code

| State | Today (in the repo) | Production target |
| --- | --- | --- |
| 837 knowledge base | TS module `src/knowledge837.ts` — definitions ship inside the compiled app; re-seeded into the vector DB at startup | versioned **data** file (e.g. `knowledge/837p-005010.json` or an object-storage path) loaded at boot; KB updates become a data release, no app rebuild |
| vector DB (claim segments + KB records) | `data/vectorstore.json` — one JSON file in the project root, written by the app process | a real database (Postgres + pgvector, Qdrant, …) behind `DATABASE_URL`; the `VectorStore` class in `src/vectorstore.ts` (`add / search / get / byClaim / listMeta / save / load`) is the seam — swap the file backend for a DB backend |
| exports | `output/claim-*.html` in the project root | object storage (S3/GCS) with bucket policies, server-side encryption, lifecycle TTL — served only via the wrapping API's signed URLs; or don't persist at all and stream from `/export` |
| React bundles | `vendor/` in the project root (one-time download) | baked into the container image (no PHI involved; a CDN is also fine) |
| configuration | `PORT` / `HOST` env vars only | full 12-factor config: `DATABASE_URL`, KB path, storage endpoint, log level; secrets (DB creds, storage keys, TLS certs) via a secret manager, never in the repo |

Step 0 (cheap, no schema change): `src/paths.ts` already centralizes
`DATA_FILE` / `OUTPUT_DIR` / `VENDOR_DIR` — make them env-overridable so
state directories live wherever the deployment puts them.

**Knowledge base.** Move the 39 segment specs out of TS into a versioned
shape — `{ version, standard: "005010X222", segments: [{ id, name,
elements: [[code, label, description], …] }] }` — and make
`knowledge837.ts` a loader. Then: multiple KBs can coexist (837P/I/D,
4010/5010); the KB *source* is data you release and review independently of
the app (it may still live in a repo — as data, not code); KB updates
re-seed the `kb` records via an admin tool or migration without touching
claims; and stamping the `kbVersion` into claim metadata at ingest keeps
re-exports stable over time.

**Database.** A natural schema is `claims(claimId PK, createdAt, meta
JSONB, checksum)` + `segments(claimId, segId, segIndex, rawText, vector)`
with index-backed (e.g. HNSW) top-k search and unique constraints.
Embeddings stay local — the deterministic hashing trick needs no external
embedding service, so no PHI leaves the data tier. Idempotent ingest:
derive an idempotency key from the interchange/group control numbers
(ISA05–06, ST02) so resubmitting the same interchange doesn't duplicate
it. If file-level PHI encryption is required (see
[HIPAA considerations](#hipaa-considerations)), it is applied here:
`rawText` stored AES-GCM-encrypted under a KMS key, decrypted only inside
the app.

**Storage.** Exports to S3/GCS: bucket policy allows writes only for the
wrapping API's role; reads only via short-lived signed URLs (ties into the
claim-view ACL); a lifecycle rule deletes objects after N days; SSE
enabled. Alternative: skip persistence entirely — the "file" becomes a
streamed response from the export endpoint, and the only durable PHI is
the database rows.

### Target architecture

```
  browser
     │ HTTPS
     ▼
  wrapping API (authN / authZ / audit — see HIPAA considerations)
     │ internal HTTP
     ▼
 ┌─────────────────────────────────────────────┐
 │  app tier — N stateless pods (this code)    │
 └──────┬──────────────────────────┬───────────┘
        ▼                          ▼
 ┌─────────────────────┐   ┌──────────────────────────┐
 │ Postgres + pgvector │   │ object storage            │
 │  · claims           │   │  · exports → signed URLs │
 │  · segments (PHI)   │   │    + lifecycle TTL       │
 │  · KB records       │   │  · React bundles         │
 └─────────▲───────────┘   └──────────────────────────┘
           │ seeded at boot / on KB release (versioned data,
           │ not code)
 ┌─────────┴──────────────────────────────────────┐
 │ KB definition files: 837p-005010.json,        │
 │ 837i-…, 837d-… (4010/5010, P/I/D)             │
 └────────────────────────────────────────────────┘
```

### Other production-readiness work

1. **Packaging & deploy.** Dockerfile (node:20-alpine, non-root user, no
   public ports — the app listens on loopback/VPC-only behind the
   wrapper), liveness/readiness probes on `/healthz`, k8s or systemd,
   immutable images, rolling deploys with instant rollback.
2. **Observability.** Structured JSON logs with request IDs (log `claimId`
   — metadata — never raw segment text), request/latency metrics (a
   `/metrics` endpoint or log-based), alerting on 5xx rate and slow
   searches; stop echoing `err.message` in 500 responses (`handle()` in
   `src/http/router.ts`) — return a generic error with a request ID and log the
   detail server-side.
3. **API hardening.** Rate limiting per identity, strict content-type on
   ingest, `Cache-Control: no-store` on all PHI responses, request IDs in
   responses; keep CORS off. The 20 MB body cap (`readBody()` in
   `src/http/respond.ts`) moves to the wrapper.
4. **Data lifecycle.** Checksums at ingest (integrity), a retention policy
   + secure deletion (claims, segments, and exported objects shredded
   together), encrypted backups + a DR runbook for the data tier.
5. **CI/CD.** Typecheck + smoke test + a parser fixture regression suite
   (commit the X12 fixtures referenced in [References](#references) as
   test data) on every push; signed images; KB data releases gated by the
   same pipeline (validate KB JSON against the segment-spec shape before
   seeding).
6. **Scale & throughput.** Horizontal scale is now just adding pods
   (state is external); batch ingest for multi-claim interchange files;
   vector search on a database index instead of a full scan of a JSON
   blob.

## Project layout

Two views of the same territory: the file tree first, then an index of the
symbols this README talks about. Anything **external** — sources consulted
while building this — is in [References](#references).

### Files

```
server.ts             entry point (boots the server)
cli.ts                small CLI: list / ingest / export
src/paths.ts          project-root resolution (dist/-safe)
src/embedding.ts      hashing-trick sparse embeddings + cosine similarity
src/vectorstore.ts    file-backed vector DB (JSON) with top-k search
src/parse837.ts       X12 837 parser (segments, elements, stable keys)
src/knowledge837.ts   837 field-definition knowledge base (39 segments)
src/aidefinitions.ts  AI KB gap-fill (optional; fetches missing X12 definitions)
src/rag.ts            retrieval + labeling pipeline
src/summary.ts        plain-English claim summary (full + de-identified)
src/generate.ts       self-contained HTML generator (React baked in)
src/vendor.ts         one-time download of the React UMD bundles
src/store.ts          vector DB singleton + claim ids + KB seeding
src/http/router.ts    route table + dispatch (404/405/500 handling, access log)
src/http/respond.ts   reply helpers handlers use (sendJson/sendHtml/readBody, HttpError)
src/services/claims.ts  claim operations the routes call (ingest/list/meta/raw/summary/export)
src/services/search.ts  vector-DB similarity search
src/routes/index.ts   THE ROUTE TABLE (one register*Routes call per resource)
src/routes/app.ts     GET / | GET /healthz | GET /openapi.json
src/routes/claims.ts  the six /api/claims* endpoints
src/routes/files.ts   GET /files/:name (exports, generated lazily)
src/routes/search.ts  GET /api/search
src/routes/deps.ts    what routes are injected (vector DB, output dir)
src/web/indexPage.ts  builds the index page from its template
src/web/assets.ts     reads the three browser files below into memory
src/web/assets/index.html       index page (claim table + paste-to-ingest)
src/web/assets/claim-view.css   styles for the exported claim view
src/web/assets/claim-view.js    React app baked into every exported claim view
src/server.ts         boot only: vendor bundles, load DB, seed KB, listen
test/smoke.ts         the suite: the step list, and one `ok N - ...` line each
test/steps/           one behavior per file (1-13, with 11a/11b)
test/helpers/         fixtures the steps share (scratch DB, mock AI, real API)
scripts/build-copy.js copies openapi.json + src/web/assets into dist/ (tsc emits only .js)
samples/sample-837.txt  example 837P (005010X222) claim
openapi.json            OpenAPI 3.0 spec (served at /openapi.json, copied to dist/ at build)
data/                 vector DB (generated, git-ignored)
output/               exported HTML files (generated, git-ignored)
vendor/               React UMD bundles (downloaded, git-ignored)
```

### Symbols

Names, not line numbers: a line number rots the moment a handler above it gains
a line, and nothing in CI checks them. Symbol names keep working because grep
doesn't care where the code moved —
`grep -n 'listClaims' src/services/claims.ts`. The one place this README keeps
precise line numbers is the [response-code table](#response-codes-the-router-owns),
where the number *is* the claim being made.

**Routing / HTTP layer**

| File | Symbols |
| --- | --- |
| `src/server.ts` | `PORT` / `HOST` (why the server binds `0.0.0.0`), `logStartup()` (the banner), `boot()`, `http.createServer(router.asHandler())` |
| `src/http/router.ts` | `Router` — `get` / `post` / `add`, `list()`, `handle()`, `asHandler()`; `compile()` (`:name{regex}` → `RegExp`), `decodeSegment()`, `toOpenApiPath()`, `param()`. The 404, the 405 + `Allow`, the `HttpError` → status mapping and the access log all live in `handle()` |
| `src/http/respond.ts` | `HttpError`, `notFoundClaim()`, `sendJson()`, `sendHtml()`, `readBody()` (20 MB cap → 413) |

**Route table and handlers**

| File | Symbols |
| --- | --- |
| `src/routes/index.ts` | `registerRoutes()`, `createRouter({ db, outputDir })` (the injection the tests use) |
| `src/routes/deps.ts` | `AppDeps` — what a route is handed (`db`, `outputDir`) |
| `src/routes/app.ts` | the `/`, `/healthz`, `/openapi.json` routes |
| `src/routes/claims.ts` | `ID` (the `:claimId{…}` path const), `readClaimText()`, `exportResponse()`, `registerClaimRoutes()` |
| `src/routes/files.ts` | `registerFileRoutes()` — `path.basename()` guard, `.html`-only guard, lazy generation |
| `src/routes/search.ts` | the `/api/search` route: `?q=` / `?scope=` / `?k=` parsing, `Missing ?q=` → 400 |

**Services, state, and the exported page**

| File | Symbols |
| --- | --- |
| `src/services/claims.ts` | `ingestClaim()`, `loadLabeledClaim()`, `exportClaim()`, `getMeta()`, `listClaims()`, `getRawClaim()` |
| `src/services/search.ts` | `searchClaims()`, `normalizeScope()`, `parseLimit()` |
| `src/store.ts` | `store` singleton (`data/vectorstore.json`), `newClaimId()` (why ids look like `837-mwp63njn-622b`), `seedKnowledgeBase()` |
| `src/vectorstore.ts` | `VectorStore` — the state seam to swap for a real DB |
| `src/web/indexPage.ts` | `indexHtml()`, `claimRows()` |
| `src/web/assets.ts` | `webAsset()`, `indexTemplate()`, `claimViewCss()`, `claimViewJs()` |
| `src/parse837.ts` | `parse837()` — throws on an empty / segment-less claim (→ 400 at ingest) |
| `src/summary.ts` | `buildClaimSummary()`, and `F` — the element table every read goes through |

**Spec and tests**

| File | What to look at |
| --- | --- |
| `openapi.json` | `components.responses.Error405` (documents the `Allow` header) and `Error413`, referenced by every operation |
| `test/smoke.ts` | the step list itself — read it for what the suite proves |
| `test/steps/` | `04-ingest-label.ts` (reuses `loadLabeledClaim()`), `10-route-table.ts` (route table ⇄ spec, both directions), `11a`/`11b` (every route over real HTTP against a temp DB + temp output dir), `12-readme-anchors.ts` (every `file:line` citation in this README), `13-project-claims.ts` (KB size and the zero-runtime-dependency claim) |
| `test/helpers/` | `fixture.ts` (scratch vector DB shared by the steps, `builtFile()`, `loadLabeled()`), `api.ts` (`startApi()`), `http.ts` (`listen()`, `withServer()`, `call()`), `ai-mocks.ts` (the misbehaving AI endpoints step 9 needs) |

## References

External references consulted while building this project:

- **TrueCommerce/node-x12** — ASC X12 parser + real X12 test fixtures
  (850/856 interchanges) used to confirm the 4010/5010 segment/element
  delimiter conventions (`~` segment terminator, `*` element separator,
  15-element ISA layout with the trailing `:~`/`>~` control marker):
  https://github.com/TrueCommerce/node-x12
- **@mrfentmen/x12-837-mcp** — 837-specific X12 validator with a canonical
  00501 837 sample (ISA layout, `ST*837*…~`, `SE`/`GE`/`IEA` counters):
  https://www.npmjs.com/package/@mrfentmen/x12-837-mcp
- **React 18.3.1 UMD bundles** (baked into every exported HTML file),
  mirrored from unpkg with a jsDelivr fallback:
  https://unpkg.com/react@18.3.1/umd/react.production.min.js
- **X12 837 (005010X222, professional) segment/element definitions** —
  the field names and descriptions in `src/knowledge837.ts` (ISA, GS, ST,
  BHT, N1, N3, N4, HL, CLM, SV1, L, ALX, NT, SBR, BAI, SE, GE, IEA and
  related segments).
- **Routing refactor (the split of `server.ts` into `src/http`, `src/routes`,
  `src/services`)** — no external source. Nothing outside this repo was
  consulted, and no third-party routing code was copied or adapted: the
  router, reply helpers, services, and tests use only the Node standard
  library (`http`, `fs`, `path`, `os`, `crypto`, `assert` — smoke step 13
  asserts that every non-relative import in the project resolves to one),
  plus the conventions already in this codebase.
  `package.json` dependencies are unchanged.

## License

MIT, as declared in `package.json` (`"license": "MIT"`). The package is
`"private": true`, so it is not published to npm.

Two things to settle before distributing this code: the repository has no
`LICENSE` file yet (add the MIT text with the copyright holder named), and the
React / ReactDOM UMD bundles it vendors into `vendor/` are MIT-licensed
upstream — see [References](#references).
