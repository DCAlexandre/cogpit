/**
 * Smoke e2e over the built app: every connector's fixture session is listed,
 * the Settings panel knows all connectors, previews render markdown through
 * the adapter-owned transcript readers, resumability gates the UI, and a full
 * managed-Ollama chat round-trip streams from the mock endpoint.
 */
import { join } from 'path'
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

test.describe.configure({ mode: 'serial' })

test.beforeAll(async () => {
  mock = await startMockOllama()
  const fx = buildFixtureHome(mock.url)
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

test('claude preview renders markdown and offers resume', async () => {
  await page.getByText(CLAUDE_TITLE).first().click()
  await expect(page.getByTestId('resume-btn')).toBeVisible()
  // The transcript goes through the Claude reader + the shared Markdown renderer.
  await expect(page.locator('.md h1', { hasText: 'Fixture Heading' })).toBeVisible()
  // Opus is priced → the usage card shows an estimated dollar figure.
  await expect(page.getByTestId('session-cost')).toContainText('$')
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
