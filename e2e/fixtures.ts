/**
 * E2E fixtures: a throwaway HOME with one synthetic session per connector, a
 * mock Ollama endpoint, and a pre-seeded meta.json (language pinned to English
 * so text selectors are deterministic whatever the host locale).
 *
 * The app under test never touches the real user data: HOME/USERPROFILE/APPDATA
 * and XDG_CONFIG_HOME all point into the fixture dir, and the managed Ollama
 * store is pinned with COGPIT_OLLAMA_STORE.
 */
import { createServer, type Server } from 'http'
import { mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { AddressInfo } from 'net'

export const CLAUDE_TITLE = 'Fixture claude question'
export const GEMINI_TITLE = 'Gemini fixture prompt'
export const CODEX_TITLE = 'Codex fixture prompt'
export const OLLAMA_TITLE = 'Ollama fixture prompt'
export const OLLAMA_SESSION_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
export const MOCK_REPLY_PLAIN = 'Hello from'
export const MOCK_MODEL = 'mock-model'

const jsonl = (lines: object[]): string => lines.map((l) => JSON.stringify(l)).join('\n') + '\n'

export interface Fixture {
  home: string
  projectDir: string
  env: Record<string, string>
}

export function buildFixtureHome(ollamaUrl: string): Fixture {
  const home = mkdtempSync(join(tmpdir(), 'cogpit-e2e-'))
  const projectDir = join(home, 'fixture-proj')
  mkdirSync(projectDir, { recursive: true })
  // Target of the mock's read_file tool call (repo-tools e2e).
  writeFileSync(join(projectDir, 'tool-target.md'), 'SECRET-MARKER-42 lives in this fixture file.\n')

  // --- Claude Code store -----------------------------------------------------
  const claudeProj = join(home, '.claude', 'projects', 'fixture-proj-encoded')
  mkdirSync(claudeProj, { recursive: true })
  writeFileSync(
    join(claudeProj, '11111111-2222-4333-8444-555555555555.jsonl'),
    jsonl([
      {
        type: 'user',
        sessionId: '11111111-2222-4333-8444-555555555555',
        cwd: projectDir,
        timestamp: '2026-12-25T10:00:00.000Z',
        message: { role: 'user', content: `${CLAUDE_TITLE} with **bold**` }
      },
      {
        type: 'assistant',
        timestamp: '2026-12-25T10:00:10.000Z',
        message: {
          id: 'msg_fixture_1',
          model: 'claude-opus-4-8',
          role: 'assistant',
          content: [{ type: 'text', text: '# Fixture Heading\n\nFixture claude answer.' }],
          usage: { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
        }
      }
    ])
  )

  // --- Gemini / Antigravity store -------------------------------------------
  const conv = '99999999-8888-4777-8666-555544443333'
  const logs = join(home, '.gemini', 'antigravity-cli', 'brain', conv, '.system_generated', 'logs')
  mkdirSync(logs, { recursive: true })
  writeFileSync(
    join(logs, 'transcript.jsonl'),
    jsonl([
      {
        step_index: 0,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        status: 'DONE',
        created_at: '2026-12-25T09:00:00Z',
        content: `<USER_REQUEST>\n${GEMINI_TITLE}\n</USER_REQUEST>`
      },
      {
        step_index: 1,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        created_at: '2026-12-25T09:00:05Z',
        model: 'gemini-helium-high',
        input_tokens: 100,
        cache_read_tokens: 0,
        output_tokens: 20,
        content: 'Gemini fixture answer.'
      }
    ])
  )
  writeFileSync(
    join(home, '.gemini', 'antigravity-cli', 'history.jsonl'),
    jsonl([{ display: GEMINI_TITLE, timestamp: 1798200000000, workspace: projectDir, conversationId: conv }])
  )

  // --- Codex store ------------------------------------------------------------
  const codexDay = join(home, '.codex', 'sessions', '2026', '12', '25')
  mkdirSync(codexDay, { recursive: true })
  const codexId = '01a2ffff-aaaa-7bbb-8ccc-dddddddddddd'
  writeFileSync(
    join(codexDay, `rollout-2026-12-25T09-30-00-${codexId}.jsonl`),
    jsonl([
      {
        timestamp: '2026-12-25T09:30:01.000Z',
        type: 'session_meta',
        payload: { id: codexId, session_id: codexId, timestamp: '2026-12-25T09:30:00.000Z', cwd: projectDir, cli_version: '0.180.0' }
      },
      { timestamp: '2026-12-25T09:30:02.000Z', type: 'turn_context', payload: { model: 'gpt-6.3-astra' } },
      {
        timestamp: '2026-12-25T09:30:03.000Z',
        type: 'response_item',
        payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: CODEX_TITLE }] }
      },
      {
        timestamp: '2026-12-25T09:30:08.000Z',
        type: 'response_item',
        payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Codex fixture answer.' }] }
      }
    ])
  )

  // --- Managed Ollama store (pinned via COGPIT_OLLAMA_STORE) ------------------
  const ollamaStore = join(home, 'ollama-store')
  mkdirSync(join(ollamaStore, 'sessions'), { recursive: true })
  writeFileSync(
    join(ollamaStore, 'sessions', `${OLLAMA_SESSION_ID}.json`),
    JSON.stringify({
      id: OLLAMA_SESSION_ID,
      cwd: projectDir,
      model: MOCK_MODEL,
      createdAt: '2026-12-25T08:00:00.000Z',
      updatedAt: '2026-12-25T08:00:30.000Z',
      usage: { input: 12, output: 8 },
      messages: [
        { role: 'user', content: OLLAMA_TITLE, timestamp: '2026-12-25T08:00:00.000Z' },
        { role: 'assistant', content: 'Earlier local answer.', timestamp: '2026-12-25T08:00:30.000Z' }
      ]
    })
  )

  // --- Settings: pin language + wire the mock endpoint ------------------------
  const meta = JSON.stringify({
    version: 1,
    sessions: {},
    hiddenProjects: [],
    settings: {
      theme: 'dark',
      palette: 'amber',
      displayFont: 'oxanium',
      fontScale: 'md',
      language: 'en',
      showAgents: false,
      showHidden: false,
      terminalMode: 'external',
      groupByProject: true,
      confirmPermanentDelete: true,
      chatMode: false,
      mobileAccess: false,
      mobilePort: 8790,
      ollamaUrl,
      ollamaModel: MOCK_MODEL,
      disabledConnectors: []
    },
    terminals: { list: [], activeKey: null }
  })
  // userData differs by platform and by whether the app set its name — cover all.
  for (const dir of [
    join(home, 'AppData', 'Roaming', 'cogpit'),
    join(home, 'AppData', 'Roaming', 'Cogpit'),
    join(home, 'AppData', 'Roaming', 'Electron'),
    join(home, '.config', 'cogpit'),
    join(home, '.config', 'Cogpit'),
    join(home, '.config', 'Electron')
  ]) {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'meta.json'), meta)
  }

  const env: Record<string, string> = {
    // Deterministic launchability whatever the host/CI PATH looks like: the
    // new-conversation picker must list claude + gemini + ollama, never codex.
    COGPIT_BIN_CLAUDE: '1',
    COGPIT_BIN_GEMINI: '1',
    COGPIT_BIN_CODEX: '0',
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(home, 'AppData', 'Local'),
    XDG_CONFIG_HOME: join(home, '.config'),
    COGPIT_OLLAMA_STORE: ollamaStore
  }
  return { home, projectDir, env }
}

/** Minimal Ollama look-alike: /api/tags lists one model, /api/chat streams a
 *  3-chunk NDJSON reply ending with eval counters. */
export function startMockOllama(): Promise<{ url: string; server: Server }> {
  const server = createServer((req, res) => {
    if (req.url?.startsWith('/api/tags')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          models: [{ name: MOCK_MODEL, size: 4_600_000_000, details: { parameter_size: '7.6B', family: 'qwen2' } }]
        })
      )
      return
    }
    if (req.url?.startsWith('/api/chat')) {
      let body = ''
      req.on('data', (c) => (body += c))
      req.on('end', () => {
        // Tool-calling flow: a prompt containing "use the repo tools" makes the
        // mock request read_file(tool-target.md); the follow-up call (which
        // carries the tool result) answers by echoing that result.
        let parsed: { tools?: unknown; messages?: { role: string; content: string }[] } = {}
        try {
          parsed = JSON.parse(body || '{}')
        } catch {
          /* keep defaults */
        }
        const msgs = parsed.messages ?? []
        const toolResult = msgs.find((m) => m.role === 'tool')
        const lastUser = [...msgs].reverse().find((m) => m.role === 'user')?.content ?? ''
        res.writeHead(200, { 'content-type': 'application/x-ndjson' })
        const chunks = toolResult
          ? [
              { message: { role: 'assistant', content: 'TOOLED: ' } },
              { message: { role: 'assistant', content: toolResult.content.slice(0, 60) } },
              { done: true, prompt_eval_count: 10, eval_count: 5 }
            ]
          : parsed.tools && /use the repo tools/i.test(lastUser)
            ? [
                {
                  message: {
                    role: 'assistant',
                    content: '',
                    tool_calls: [{ function: { name: 'read_file', arguments: { path: 'tool-target.md' } } }]
                  }
                },
                { done: true, prompt_eval_count: 5, eval_count: 2 }
              ]
            : [
                { message: { role: 'assistant', content: `${MOCK_REPLY_PLAIN} ` } },
                { message: { role: 'assistant', content: '**mock**!' } },
                { done: true, prompt_eval_count: 10, eval_count: 5 }
              ]
        let i = 0
        const tick = (): void => {
          if (i >= chunks.length) {
            res.end()
            return
          }
          res.write(JSON.stringify(chunks[i++]) + '\n')
          setTimeout(tick, 60)
        }
        tick()
      })
      return
    }
    res.writeHead(404)
    res.end()
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo
      resolve({ url: `http://127.0.0.1:${port}`, server })
    })
  })
}
