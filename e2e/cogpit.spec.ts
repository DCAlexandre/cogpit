/**
 * Smoke e2e over the built app: every connector's fixture session is listed,
 * the Settings panel knows all connectors, previews render markdown through
 * the adapter-owned transcript readers, resumability gates the UI, and a full
 * managed-Ollama chat round-trip streams from the mock endpoint.
 */
import { join } from 'path'
import { readFileSync } from 'fs'
import type { Server } from 'http'
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import {
  buildFixtureHome,
  startMockOllama,
  CLAUDE_TITLE,
  GEMINI_TITLE,
  CODEX_TITLE,
  OLLAMA_TITLE,
  MOCK_REPLY_PLAIN
} from './fixtures'

const ROOT = join(__dirname, '..')

let app: ElectronApplication
let page: Page
let mock: { url: string; server: Server }
let projectDir: string

test.describe.configure({ mode: 'serial' })

test.beforeAll(async () => {
  mock = await startMockOllama()
  const fx = buildFixtureHome(mock.url)
  projectDir = fx.projectDir
  app = await electron.launch({
    args: ['.'],
    cwd: ROOT,
    env: { ...(process.env as Record<string, string>), ...fx.env }
  })
  page = await app.firstWindow()
  // The scan of the tiny fixture store is fast; the list is the ready signal.
  await expect(page.getByTestId('session-row').first()).toBeVisible({ timeout: 30_000 })
})

test.afterAll(async () => {
  await app?.close()
  mock?.server.close()
})

test('lists one session per connector', async () => {
  await expect(page.getByText(CLAUDE_TITLE)).toBeVisible()
  await expect(page.getByText(GEMINI_TITLE)).toBeVisible()
  await expect(page.getByText(CODEX_TITLE)).toBeVisible()
  await expect(page.getByText(OLLAMA_TITLE)).toBeVisible()
})

test('settings shows every connector with its availability', async () => {
  await page.getByTestId('open-settings').click()
  for (const id of ['claude-code', 'gemini-cli', 'codex-cli', 'ollama']) {
    await expect(page.getByTestId(`connector-${id}`)).toBeVisible()
  }
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('connector-claude-code')).toBeHidden()
})

test('disabling a connector hides its sessions; the last one cannot be disabled', async () => {
  await page.getByTestId('open-settings').click()
  // Switch gemini off → its session leaves the list after the rescan.
  await page.getByTestId('connector-toggle-gemini-cli').click()
  await page.keyboard.press('Escape')
  await expect(page.getByText(GEMINI_TITLE)).toBeHidden()
  await expect(page.getByText(CLAUDE_TITLE)).toBeVisible()

  // Switch everything else off: the remaining toggle must refuse (disabled).
  await page.getByTestId('open-settings').click()
  await page.getByTestId('connector-toggle-codex-cli').click()
  await page.getByTestId('connector-toggle-ollama').click()
  await page.getByTestId('connector-toggle-cogpit-chat').click()
  await expect(page.getByTestId('connector-toggle-claude-code')).toBeDisabled()

  // Back to all-enabled for the next tests.
  for (const id of ['gemini-cli', 'codex-cli', 'ollama', 'cogpit-chat']) {
    await page.getByTestId(`connector-toggle-${id}`).click()
  }
  await page.keyboard.press('Escape')
  await expect(page.getByText(GEMINI_TITLE)).toBeVisible()
})

test('claude preview renders markdown and offers resume', async () => {
  await page.getByText(CLAUDE_TITLE).first().click()
  await expect(page.getByTestId('resume-btn')).toBeVisible()
  // The transcript goes through the Claude reader + the shared Markdown renderer.
  await expect(page.locator('.md h1', { hasText: 'Fixture Heading' })).toBeVisible()
  // Opus is priced → the usage card shows an estimated dollar figure.
  await expect(page.getByTestId('session-cost')).toContainText('$')
})

test('pinning a message adds a jump-back strip that survives reopening', async () => {
  // The claude preview is still open from the previous test. Pin the first
  // message: the strip appears with its excerpt.
  await page.getByTestId('pin-msg').first().click()
  await expect(page.getByTestId('pins-strip')).toBeVisible()
  await expect(page.getByTestId('pin-item')).toHaveCount(1)

  // Jump: the target row gets the transient highlight ring.
  await page.getByTestId('pin-item').click()
  await expect(page.locator('.ring-2')).toHaveCount(1)

  // Pins are per-session AND persisted: the gemini preview has none, coming
  // back to the claude one restores the strip from the userData store.
  await page.getByText(GEMINI_TITLE).first().click()
  await expect(page.getByText('Gemini fixture answer.')).toBeVisible()
  await expect(page.getByTestId('pins-strip')).toBeHidden()
  await page.getByText(CLAUDE_TITLE).first().click()
  await expect(page.getByTestId('pins-strip')).toBeVisible()

  // Unpin (the filled button is the pinned one) → the strip goes away.
  await page.locator('[data-testid="pin-msg"][aria-pressed="true"]').click()
  await expect(page.getByTestId('pins-strip')).toBeHidden()
})

test('antigravity sessions are preview-only (no resume)', async () => {
  await page.getByText(GEMINI_TITLE).first().click()
  await expect(page.getByText('Gemini fixture answer.')).toBeVisible()
  await expect(page.getByTestId('resume-btn')).toBeHidden()
})

test('managed ollama chat streams a reply from the endpoint', async () => {
  // Resume on a managed session opens the dock CHAT, not a terminal.
  await page.getByText(OLLAMA_TITLE).first().click()
  await expect(page.getByTestId('resume-btn')).toBeVisible()
  await page.getByTestId('resume-btn').click()

  const input = page.getByPlaceholder('Message…')
  await expect(input).toBeVisible()
  // Scope to the chat view: the SessionPanel preview renders the same thread.
  const chat = page.getByTestId('chat-scroll')
  // The pre-seeded thread is already rendered in the chat view.
  await expect(chat.getByText('Earlier local answer.')).toBeVisible()

  await input.fill('ping from e2e')
  await input.press('Enter')
  await expect(chat.getByText('ping from e2e')).toBeVisible()
  // Streamed reply lands progressively, markdown rendered (**mock** → <strong>).
  await expect(chat.locator('.md strong', { hasText: 'mock' })).toBeVisible({ timeout: 15_000 })

  // Follow-bottom: after streaming, the chat scroll sits at the end.
  const atBottom = await page.getByTestId('chat-scroll').evaluate((el) => {
    return el.scrollHeight - el.scrollTop - el.clientHeight < 80
  })
  expect(atBottom).toBe(true)
})

test('local model consults the read-only repo tools before answering', async () => {
  // Same open chat tab: the mock answers this prompt with a read_file tool
  // call, Cogpit executes it (sandboxed to the fixture project) and loops the
  // result back — the final answer embeds the file content.
  const chat = page.getByTestId('chat-scroll')
  const input = page.getByPlaceholder('Message…')
  await input.fill('use the repo tools please')
  await input.press('Enter')
  await expect(chat.getByText(/SECRET-MARKER-42/)).toBeVisible({ timeout: 15_000 })
  // The assistant turn carries the tool chip.
  await expect(chat.getByText('⚙ read_file')).toBeVisible()
})

// Runs AFTER the streaming test: it opens a second chat tab, so chat-scoped
// locators from earlier tests would stop being unique.
test('new conversation asks which connector when several can launch', async () => {
  // Right-click the project in the sidebar → "New conversation" opens the picker
  // (claude + gemini + ollama are launchable in this fixture; codex is not).
  await page.getByRole('button', { name: /fixture-proj/ }).first().click({ button: 'right' })
  await page.getByText('New conversation').first().click()
  await expect(page.getByTestId('pick-claude-code')).toBeVisible()
  await expect(page.getByTestId('pick-gemini-cli')).toBeVisible()
  await expect(page.getByTestId('pick-ollama')).toBeVisible()
  await expect(page.getByTestId('pick-codex-cli')).toBeHidden()
  // Picking Ollama adds a model step (listed from the mock endpoint, Settings
  // default pre-highlighted), then starts a managed chat (no terminal) — a
  // fresh tab appended after the previous test's one, hence .last().
  await expect(page.getByTestId('pick-cogpit-chat')).toBeVisible()
  await page.getByTestId('pick-ollama').click()
  await expect(page.getByTestId('pick-model-mock-model')).toBeVisible()
  // The model row carries a human hint derived from /api/tags details (7.6B → balanced).
  await expect(page.getByTestId('pick-model-mock-model')).toContainText('7.6B')
  await expect(page.getByTestId('pick-model-mock-model')).toContainText('Balanced')
  await page.getByTestId('pick-model-mock-model').click()
  await expect(page.getByPlaceholder('Message…').last()).toBeVisible()
})

test('a routine run creates a tagged universal conversation', async () => {
  // Create a routine against the fixture project + mock endpoint, run it NOW,
  // and watch its "⏱" conversation land in the library.
  await page.getByTestId('open-settings').click()
  await page.getByTestId('open-routines').click()
  await page.getByRole('button', { name: 'New routine' }).click()
  await page.getByPlaceholder('E.g.: Issue triage').fill('E2E routine')
  await page.getByPlaceholder('C:\\projects\\my-app').fill(projectDir)
  await page.getByPlaceholder('Settings default').fill('mock-model')
  await page.getByPlaceholder('E.g.: List the failing tests and propose fixes…').fill('say hello')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('E2E routine')).toBeVisible()
  await page.getByRole('button', { name: 'Run now' }).click()
  await page.keyboard.press('Escape') // close the modal; the run continues PC-side
  await expect(page.getByText('⏱ E2E routine').first()).toBeVisible({ timeout: 15_000 })
})

test('universal multi-engine conversation runs its ollama turns', async () => {
  // Create via the picker: universal chat → starting engine Ollama → model.
  await page.getByRole('button', { name: /fixture-proj/ }).first().click({ button: 'right' })
  await page.getByText('New conversation').first().click()
  await page.getByTestId('pick-cogpit-chat').click()
  await expect(page.getByTestId('pick-uni-ollama')).toBeVisible()
  await page.getByTestId('pick-uni-ollama').click()
  await expect(page.getByTestId('pick-model-mock-model')).toBeVisible()
  await page.getByTestId('pick-model-mock-model').click()

  // The dock opened the universal chat tab: the composer carries the engine
  // switch (themed Select) and the turn streams from the mock endpoint.
  const input = page.getByPlaceholder('Message…').last()
  await expect(input).toBeVisible()
  await expect(page.getByRole('button', { name: 'Engine for the next message' }).last()).toBeVisible()
  await input.fill('hello universal')
  await input.press('Enter')
  const chat = page.getByTestId('chat-scroll').last()
  await expect(chat.getByText('hello universal')).toBeVisible()
  await expect(chat.locator('.md strong', { hasText: 'mock' })).toBeVisible({ timeout: 15_000 })
})

test('project AI profile materializes managed blocks (and no native selects anywhere)', async () => {
  // Native <select> popups are OS-rendered and ignore the palette — banned.
  expect(await page.locator('select').count()).toBe(0)

  await page.getByRole('button', { name: /fixture-proj/ }).first().click({ button: 'right' })
  await page.getByText('Project AI profile…').click()
  await page.getByPlaceholder(/pnpm typecheck/).fill('Always answer in French.')
  // The engine dropdown is the themed listbox, with keyboard + ARIA semantics.
  // (Its accessible name is the aria-label, not the visible value.)
  await page.getByRole('button', { name: 'Preferred engine for new conversations' }).click()
  await expect(page.getByRole('listbox')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('listbox')).toBeHidden()

  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText(/generated: AGENTS.md/)).toBeVisible()
  const agents = readFileSync(join(projectDir, 'AGENTS.md'), 'utf8')
  const claude = readFileSync(join(projectDir, 'CLAUDE.md'), 'utf8')
  expect(agents).toContain('Always answer in French.')
  expect(agents).toContain('cogpit:begin')
  expect(claude).toContain('Always answer in French.')
  await page.keyboard.press('Escape')
})

test('connector filter narrows the session list', async () => {
  // The popover closes on backdrop click (there is no Escape handler).
  const closePopover = (): Promise<void> => page.locator('div.fixed.inset-0.z-20').click({ position: { x: 8, y: 500 } })
  await page.getByRole('button', { name: 'Filters' }).click()
  await page.getByText('Gemini (Antigravity)').first().click()
  await closePopover()
  await expect(page.getByText(GEMINI_TITLE)).toBeVisible()
  await expect(page.getByText(CLAUDE_TITLE)).toBeHidden()
  // Tapping the active connector again goes back to "all".
  await page.getByRole('button', { name: 'Filters' }).click()
  await page.getByText('Gemini (Antigravity)').first().click()
  await closePopover()
  await expect(page.getByText(CLAUDE_TITLE)).toBeVisible()
})
