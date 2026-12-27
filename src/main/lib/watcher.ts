import chokidar, { type FSWatcher } from 'chokidar'

let watcher: FSWatcher | null = null

/** Watch every connector store root and fire (debounced) on any session change.
 *  Depth 4 covers the deepest layouts: claude `<proj>/<sid>/subagents/*.jsonl`,
 *  antigravity `<conv>/.system_generated/logs/transcript.jsonl`, codex
 *  `YYYY/MM/DD/rollout-*.jsonl`, ollama `sessions/<id>.json`. Not-yet-created
 *  roots are fine — chokidar just waits for them to appear.
 *
 *  Live CLI sessions APPEND to their jsonl continuously: without a floor
 *  between notifications every append train became a scan train (measured: a
 *  1–2 s full scan every ~5 s, forever, plus one transcript re-read per open
 *  chat tab). One trailing notification per MIN_GAP window caps all of it. */
export function startWatcher(roots: string[], onChange: () => void): void {
  stopWatcher()
  let timer: NodeJS.Timeout | null = null
  let lastFire = 0
  const MIN_GAP = 5000
  const fire = (): void => {
    timer = null
    lastFire = Date.now()
    onChange()
  }
  const debounced = (): void => {
    if (timer) clearTimeout(timer)
    const wait = Math.max(1200, MIN_GAP - (Date.now() - lastFire))
    timer = setTimeout(fire, wait)
  }
  watcher = chokidar.watch(roots, {
    ignoreInitial: true,
    depth: 4,
    awaitWriteFinish: { stabilityThreshold: 500, pollInterval: 100 }
  })
  watcher
    .on('add', debounced)
    .on('unlink', debounced)
    .on('change', debounced)
    .on('addDir', debounced)
    .on('unlinkDir', debounced)
}

export function stopWatcher(): void {
  watcher?.close()
  watcher = null
}
