# Prompt templates

Status: **proposed**. Design doc — no implementation yet.

## Problem

The same prompts get retyped everywhere: review this PR, triage the issues, write
the standup, summarize what changed. Today they live in three disconnected places —
muscle memory (conversations), frozen copies (each routine's `prompt` field), and
per-project instructions (AI profiles). There is no reusable, parameterized prompt
object that all of them share.

## Concept

A **template** is a named, reusable prompt with placeholders:

```ts
interface PromptTemplate {
  id: string
  name: string            // "PR review"
  description: string     // one line, shown in the picker
  body: string            // "Review the diff of {branch} against main. Focus on {focus}."
  engine?: 'claude-code' | 'ollama' | null   // suggested engine (optional)
  model?: string | null   // suggested Ollama model (optional)
  tags: string[]          // filter chips: review / triage / docs…
  createdAt: string
  updatedAt: string
}
```

Placeholders are `{name}` tokens. Two kinds:

- **Built-ins**, resolved automatically at insert time: `{project}` (folder name),
  `{cwd}`, `{date}`, `{branch}` (git branch of the session's cwd when known).
- **User variables**: anything else. On insert, a small themed form (one input per
  unknown placeholder) asks for values — v1 keeps this dead simple, no tab-stops
  inside the composer.

## Storage & plumbing

Same pattern as routines (the proven shape):

- Store: `<userData>/templates.json`, array of `PromptTemplate`.
- `src/main/lib/templates.ts`: list/save/delete (+ clamp/validate).
- IPC `templates:list|save|delete` → `window.api.templates`, typed in
  `src/shared/types.ts`.
- i18n keys under a new `templates.` namespace fragment.

Nothing engine-specific: a template is text until it is inserted somewhere.

## UI

1. **Composer integration (the core).** A template button (BookMarked icon) in the
   ChatView composer + typing `/` at position 0 opens the themed picker (reuses the
   `ui/select` listbox pattern — NEVER a native control): fuzzy filter by
   name/tag, Enter inserts the resolved body into the input (after the variables
   form if needed). If the template suggests an engine and the conversation is
   universal, pre-select it in the engine Select.
2. **Manager.** Settings → Actions → "Templates…" modal, same list+editor layout
   as `RoutinesModal` (list rows + editor with name, description, tags, body
   textarea, optional engine/model).
3. **Routines editor**: a "Start from template…" button that copies a resolved
   body into the routine prompt (routines keep a frozen copy — a routine must not
   silently change when a template is edited).
4. **Terminal sessions**: out of scope for v1 (the pty owns the input line);
   possible later via paste-to-pty.

## v2 — portable, per-project templates

Store additional templates as markdown files in the repo
(`.cogpit/templates/*.md` with YAML frontmatter) so they are versioned with the
project and shared with the team. The global picker merges user templates +
project templates (project ones badged). This deliberately converges with the
knowledge-layer plan (`docs/knowledge-layer/PLAN.md`) — same "portable project
knowledge" idea, same discovery mechanism.

## Mobile

v1: none. v2: `templates:list` over the bridge, picker in the mobile composer
(button-popup pattern). The resolved text travels as a normal `send`.

## Tests & effort

- Selftest: placeholder resolution (built-ins, unknown vars, `{` escaping).
- e2e: create a template in the manager, insert it from the composer, assert the
  resolved text lands in the input.
- Effort: ~1 day v1 (store + manager + picker + insert), renderer-heavy, one new
  main lib. Disruption: touches main (new IPC) → full restart on deploy.
