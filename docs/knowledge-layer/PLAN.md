# Portable Knowledge Layer — making cogpit AI-agnostic

> Status: proposal / action plan (December 2026). Not started. Author to triage later.
> Scope: memories, skills, slash-commands, preferences and feedback — made reusable
> across AI agents, the same way `SessionAdapter` already made *sessions* portable.

---

## 1. Problem

cogpit is a cockpit for Claude Code sessions. Its session layer is already
agent-agnostic by design: `SessionAdapter` (`src/main/adapters/types.ts`) states that
"every CLI-specific assumption lives behind this interface so another agent CLI can be
added later without touching the UI, the IPC layer or the session store."

That abstraction stops at **sessions**. The **knowledge** a user accumulates is still
100% Claude-Code-specific, in Claude-owned locations and formats:

- memories → `~/.claude/projects/<encoded-project>/memory/*.md` + `MEMORY.md` index
- skills → `.claude/skills/`
- slash-commands → `.claude/commands/`
- always-on instructions → `CLAUDE.md`

If the user swaps the underlying AI tomorrow, all of that investment is stranded.

**Goal:** knowledge is authored once and reusable with whatever AI cogpit drives, with
the same advantages — no rewrite, no lock-in.

---

## 2. Principle

Mirror the existing adapter philosophy, one layer up.

1. **cogpit owns a canonical, provider-neutral knowledge store.** It is the source of truth.
2. **`KnowledgeAdapter`s project it into each AI's native layout** (and read changes back).
   Swap the AI → swap the adapter, keep the knowledge.
3. **Capture is always explicit.** cogpit never infers a memory by mining a transcript
   (that path hallucinates lessons). It provides frictionless capture + review of
   corrections the user *states*. This is the self-improvement loop, kept honest.

---

## 3. Target architecture

```
          ┌──────────────────────────────┐
          │  Canonical knowledge store    │   cogpit-owned, provider-neutral
          │  (~/.cogpit/knowledge/…)      │   markdown + frontmatter, git-friendly
          └───────────────┬──────────────┘
                          │  materialize ▼   ▲ import (watch)
        ┌─────────────────┴───────┐   ┌──────┴──────────────────┐
        │ KnowledgeAdapter:        │   │ KnowledgeAdapter:        │
        │ claude-code              │   │ <future agent>           │
        │ → ~/.claude/… + CLAUDE.md│   │ → that agent's layout    │
        └──────────────────────────┘   └──────────────────────────┘
```

- **Canonical store** — neutral records for memory / skill / command / preference / feedback.
  Keep Markdown + frontmatter: already portable, human-editable, diffable. We only
  *formalize the fields* so adapters can translate losslessly.
- **`KnowledgeAdapter`** — sibling to `SessionAdapter`, same spirit. Each adapter knows
  one agent's paths, index files, formats and capability vocabulary.
- **Sync** — canonical is source of truth; the adapter *materializes* it into the active
  agent's layout before a session, and a watcher (cogpit already depends on `chokidar`)
  *imports* back edits made from inside a session.

---

## 4. Canonical schema (draft)

One record = frontmatter + markdown body. Common fields plus kind-specific ones:

```yaml
# common
id: kebab-slug
kind: memory | skill | command | preference | feedback
scope: user | project:<name> | global
title: string
tags: [..]
links: [other-id, ..]            # cross-references
provenance:                      # never inferred silently
  created_by: user | agent
  source_session: <id|null>
  created_at: <iso>
status: active | archived
```

Kind-specific:

- **memory** → `type: user|feedback|project|reference`, plus `why` + `how_to_apply`
  (feedback/project). Matches today's Claude memory convention 1:1.
- **skill** → `name`, `description`, `when_to_use`, `invocation` (slash name),
  `allowed_capabilities` (neutral capability names, see §6), `body` (steps).
- **command** → `name`, `args`, `body`.
- **preference** → short rule + rationale (e.g. "HTML emails: `font-weight:500` on body").

---

## 5. Adapter responsibilities (per agent)

Each `KnowledgeAdapter` implements:

- `rootDir()` / path resolution (cf. `src/main/lib/claudePaths.ts`, incl. `CLAUDE_CONFIG_DIR`).
- `materialize(canonical)` → write the agent's files (memory dir + index, skills, commands,
  always-on instructions). Emit a **diff/dry-run** first; never clobber silently.
- `import(providerFiles)` → parse the agent's native files back into canonical records.
- Index generation (Claude's `MEMORY.md`, `CLAUDE.md`).
- Capability-name mapping (§6).
- Secrets guard: never materialize secrets into agent files.

Claude Code adapter v1 is a thin wrapper over what already exists on disk, so the
migration is non-destructive for current users.

---

## 6. Cross-agent gaps to resolve

- **Scope mapping** — Claude splits user-level vs per-project memory dirs; other agents
  may have one flat store. Canonical `scope` must map both ways.
- **Capability vocabulary** — skills reference tool allow-lists; tool names differ per
  agent (`Bash` vs `shell`, etc.). Keep a neutral capability set + per-adapter mapping.
- **Index files** — some agents auto-load an index (MEMORY.md), others inject a system
  prompt. Adapter decides how canonical becomes "always-on".
- **Conflict resolution** — if canonical and provider files both changed, prefer canonical
  but surface the diff for review.

---

## 7. Capture + review loop (UI)

- **Save feedback/memory** affordance: user pastes a correction + one-line *why* → writes a
  canonical `feedback` record → adapter materializes it to the active agent. 10 seconds,
  always from explicit input.
- **Knowledge panel** per scope: list / edit / prune canonical records. Surfaces what the
  agent "knows" so the user curates it and prevents drift.
- No transcript auto-mining.

---

## 8. Incremental delivery

1. Canonical schema + a `knowledge/` reader-writer in `src/main` (no UI yet).
2. `KnowledgeAdapter` interface next to `SessionAdapter`.
3. `claude-code` knowledge adapter — **import only** first (`.claude` → canonical).
4. `materialize` (canonical → `.claude`) with dry-run/diff.
5. `chokidar` watcher for round-trip import of in-session edits.
6. UI: Knowledge panel + Save-feedback capture.
7. A **second adapter** (even a mock/other CLI) to prove the abstraction holds.

---

## 9. References (real code to build on)

- `src/main/adapters/types.ts` — `SessionAdapter` contract to mirror.
- `src/main/adapters/claudeCode.ts` — existing adapter shape (paths, parse, specs).
- `src/main/lib/claudePaths.ts` — Claude path resolution + `CLAUDE_CONFIG_DIR` override.
- `chokidar` (already a dependency) — file watching for round-trip sync.
- Current Claude knowledge layout, for the v1 adapter:
  `~/.claude/projects/<proj>/memory/*.md` + `MEMORY.md`, `.claude/skills/`,
  `.claude/commands/`, `CLAUDE.md`.
