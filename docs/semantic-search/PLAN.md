# Local semantic search

Status: **proposed**. Design doc — no implementation yet.

## Goal

"Find the conversation where we discussed the scroll bug" — without the exact
words. Semantic (embedding-based) search over every conversation, **100 % local**:
embeddings computed by the user's own Ollama endpoint, nothing leaves the machine,
no account, no server. Degrades gracefully: when Ollama is unreachable or the
feature is off, search behaves exactly as today.

## What exists

- A full-text index built during the scan (`src/main/lib/sessions.ts`,
  `searchText`), **main-process only** — the hard rule that index content never
  ships to the renderer stays untouched. Renderer and mobile get ids + snippets.
- A parse cache keyed by `path + mtime + size` — the invalidation pattern the
  embedding index reuses as-is.
- A managed Ollama client (`src/main/chat/ollama.ts`) that already knows the
  endpoint and streams; the embed call is a tiny sibling (`POST /api/embed`).

## Design

### Index

- One sidecar per session file under `<userData>/embeddings/`:
  `<sha1(path)>.bin` (raw little-endian Float32 matrix) + `<sha1>.json` meta
  `{ path, mtime, size, model, dim, chunks: [{offset, len, preview}] }`.
- **Chunking**: transcript text in ~1 000-char windows, 200-char overlap,
  user+assistant text only (no tool dumps). A typical store stays in the
  tens-of-thousands of chunks — brute-force cosine over an in-memory Float32
  matrix is milliseconds at that scale. **No vector DB** until profiling says
  otherwise (it won't for a personal store).
- **Model**: default `nomic-embed-text` (small, strong, permissive license);
  overridable in Settings. The meta records model+dim — switching models simply
  invalidates sidecars lazily (re-embed on next pass).
- **Indexer**: a low-priority queue that runs AFTER a scan completes, skips
  sessions whose `path+mtime+size` match their sidecar, pauses while any chat is
  streaming (don't fight the user for the GPU), and batches `/api/embed` inputs.
  First cold pass on a big store is background work spread over minutes — fine.

### Query

- Embed the query (one call), cosine against all loaded chunk vectors, take the
  top K per session, max-pool to a session score.
- **Hybrid ranking**: merge lexical hits (current engine) and semantic hits with
  reciprocal-rank fusion. Lexical exact matches stay on top; semantic fills the
  "I don't remember the words" tail. Results marked `semantic: true` get a subtle
  "~" badge in the list.
- Same IPC surface (`search`), same renderer contract (ids + snippets — the
  chunk `preview` field provides the snippet). Mobile inherits it through the
  bridge `search` message for free.

### Settings

- `semanticSearch: boolean` (default **off** — it downloads a model and burns
  GPU/CPU in the background; opt-in is honest), `embedModel: string`.
- Settings row shows index coverage ("1 240 / 1 310 conversations indexed") and
  a "rebuild" action.

## Failure modes

| Case | Behavior |
|---|---|
| Ollama down / no embed model | lexical-only, silently (one log line) |
| Model pulled but tiny context | chunking already bounds input size |
| Model switched | sidecar dim/model mismatch → lazy re-embed |
| Huge store, first run | background queue, UI never blocks, coverage visible in Settings |

## Phases

1. **Indexer + hybrid search on desktop** (lib `embeddings.ts`, settings, badge)
   — the whole value. ~2 days.
2. **Mobile**: nothing to do beyond verifying the bridge path (ids only). ~0.
3. **"Related conversations"** in `SessionPanel`: nearest sessions to the open
   one — same matrix, one more cosine. Cheap, delightful. ~0.5 day.

Disruption: main-process only + Settings UI → full restart on deploy; no schema
change to existing stores; the feature is additive and opt-in.
