import chokidar, { type FSWatcher } from 'chokidar'

let watcher: FSWatcher | null = null

/** Watch every connector store root and fire (debounced) on any session change.
 *  Depth 4 covers the deepest layouts: claude `<proj>/<sid>/subagents/*.jsonl`,
 *  antigravity `<conv>/.system_generated/logs/transcript.jsonl`, codex
 *  `YYYY/MM/DD/rollout-*.jsonl`, ollama `sessions/<id>.json`. Not-yet-created
 *  roots are fine — chokidar just waits for them to appear. */
export function startWatcher(roots: string[], onChange: () => void): void {
  stopWatcher()
  let timer: NodeJS.Timeout | null = null
  const debounced = (): void => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(onChange, 400)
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
