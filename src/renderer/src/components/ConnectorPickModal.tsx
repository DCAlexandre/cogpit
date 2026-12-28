/** "Which CLI should run this new conversation?" — shown only when more than one
 *  enabled & launchable connector exists (otherwise the caller launches directly).
 *  Picking Ollama adds a second step: choose the MODEL for this conversation
 *  (listed live from the endpoint, defaulting to the Settings model). */
import { useEffect, useState } from 'react'
import type { ConnectorInfo, OllamaModelInfo } from '@shared/types'
import { Modal } from './ui/modal'
import { connectorMeta } from '@/lib/connectors'
import { ollamaHint } from '@/lib/ollamaHint'
import { useT } from '@/lib/i18n'
import { cn } from '@/lib/utils'

interface Props {
  open: boolean
  onClose: () => void
  /** Folder the new conversation will start in (display only). */
  cwd: string | null
  connectors: ConnectorInfo[]
  /** Settings default for the Ollama model (pre-selected in step 2). */
  defaultModel: string
  /** `engine` is set for universal (cogpit-chat) conversations: the starting engine. */
  onPick: (connectorId: string, model?: string, engine?: 'claude-code' | 'ollama') => void
}

export function ConnectorPickModal({ open, onClose, cwd, connectors, defaultModel, onPick }: Props): JSX.Element {
  const t = useT()
  // 'model' picks an Ollama model; the uni* steps configure a universal chat
  // (starting engine, then its local model when that engine is Ollama).
  const [step, setStep] = useState<'connector' | 'model' | 'uniEngine' | 'uniModel'>('connector')
  const [models, setModels] = useState<OllamaModelInfo[] | null>(null)

  // Fresh dialog on every open.
  useEffect(() => {
    if (open) {
      setStep('connector')
      setModels(null)
    }
  }, [open])

  const loadModels = (): void => {
    void window.api.ollama
      ?.models()
      .then((list) => setModels(list))
      .catch(() => setModels([])) // endpoint down — the default model still shows
  }

  const pick = (id: string): void => {
    if (id === 'ollama') {
      setStep('model')
      loadModels()
      return
    }
    if (id === 'cogpit-chat') {
      setStep('uniEngine')
      return
    }
    onPick(id)
    onClose()
  }

  const pickModel = (model: string): void => {
    if (step === 'uniModel') onPick('cogpit-chat', model, 'ollama')
    else onPick('ollama', model)
    onClose()
  }

  // Default first: the pre-configured model leads the list, and stays usable
  // even when the endpoint is down (free-typed names in Settings).
  const modelList =
    models === null
      ? null
      : (() => {
          const byName = new Map(models.map((m) => [m.name, m]))
          const names = [...new Set([defaultModel, ...models.map((m) => m.name)].filter(Boolean))]
          return names.map((n) => byName.get(n) ?? { name: n, sizeBytes: 0, paramSize: null, family: null })
        })()

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={
        step === 'connector'
          ? t('connectorpick.title')
          : step === 'uniEngine'
            ? t('connectorpick.uniEngineTitle')
            : t('connectorpick.modelTitle')
      }
      className="max-w-md"
    >
      {cwd && <p className="mb-3 truncate font-mono text-xs text-muted-foreground">{cwd}</p>}
      {step === 'uniEngine' ? (
        <div className="space-y-1">
          {connectors.some((c) => c.id === 'claude-code') && (
            <button
              data-testid="pick-uni-claude"
              onClick={() => {
                onPick('cogpit-chat', undefined, 'claude-code')
                onClose()
              }}
              className="flex w-full flex-col rounded-md border border-border/60 px-3 py-2.5 text-left transition-colors hover:border-primary/50 hover:bg-primary/[0.06]"
            >
              <span className="text-sm text-foreground">Claude Code</span>
              <span className="text-[11px] text-muted-foreground">{t('connectorpick.uniClaudeHint')}</span>
            </button>
          )}
          <button
            data-testid="pick-uni-ollama"
            onClick={() => {
              setStep('uniModel')
              loadModels()
            }}
            className="flex w-full flex-col rounded-md border border-border/60 px-3 py-2.5 text-left transition-colors hover:border-primary/50 hover:bg-primary/[0.06]"
          >
            <span className="text-sm text-foreground">Ollama</span>
            <span className="text-[11px] text-muted-foreground">{t('connectorpick.uniOllamaHint')}</span>
          </button>
        </div>
      ) : step === 'connector' ? (
        <div className="space-y-1">
          {connectors.map((c) => {
            const { Icon } = connectorMeta(c.id)
            return (
              <button
                key={c.id}
                data-testid={`pick-${c.id}`}
                onClick={() => pick(c.id)}
                className="group flex w-full items-center gap-3 rounded-md border border-border/60 px-3 py-2.5 text-left transition-colors hover:border-primary/50 hover:bg-primary/[0.06]"
              >
                <Icon className="h-4 w-4 shrink-0 text-primary" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-foreground group-hover:text-primary">{c.label}</span>
                  <span className="block font-mono text-[10px] uppercase tracking-wider text-muted-foreground/60">
                    {t(c.kind === 'managed' ? 'settings.connectorManaged' : 'settings.connectorScanner')}
                  </span>
                </span>
              </button>
            )
          })}
        </div>
      ) : (
        <div className="space-y-1">
          {modelList === null && (
            <p className="py-4 text-center text-sm text-muted-foreground">{t('connectorpick.modelsLoading')}</p>
          )}
          {modelList?.map((m) => (
            <button
              key={m.name}
              data-testid={`pick-model-${m.name}`}
              onClick={() => pickModel(m.name)}
              className={cn(
                'flex w-full flex-col rounded-md border border-border/60 px-3 py-2 text-left transition-colors hover:border-primary/50 hover:bg-primary/[0.06]',
                m.name === defaultModel && 'border-primary/40'
              )}
            >
              <span className={cn('truncate font-mono text-sm', m.name === defaultModel && 'text-primary')}>{m.name}</span>
              <span className="truncate text-[11px] text-muted-foreground">{ollamaHint(t, m)}</span>
            </button>
          ))}
          {modelList !== null && modelList.length === 0 && (
            <p className="py-4 text-center text-sm text-destructive">{t('connectorpick.noModels')}</p>
          )}
        </div>
      )}
    </Modal>
  )
}
