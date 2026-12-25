/** "Which CLI should run this new conversation?" — shown only when more than one
 *  enabled & launchable connector exists (otherwise the caller launches directly).
 *  Pure chooser: the folder was already picked by the caller. */
import type { ConnectorInfo } from '@shared/types'
import { Modal } from './ui/modal'
import { connectorMeta } from '@/lib/connectors'
import { useT } from '@/lib/i18n'

interface Props {
  open: boolean
  onClose: () => void
  /** Folder the new conversation will start in (display only). */
  cwd: string | null
  connectors: ConnectorInfo[]
  onPick: (connectorId: string) => void
}

export function ConnectorPickModal({ open, onClose, cwd, connectors, onPick }: Props): JSX.Element {
  const t = useT()
  return (
    <Modal open={open} onClose={onClose} title={t('connectorpick.title')} className="max-w-md">
      {cwd && <p className="mb-3 truncate font-mono text-xs text-muted-foreground">{cwd}</p>}
      <div className="space-y-1">
        {connectors.map((c) => {
          const { Icon } = connectorMeta(c.id)
          return (
            <button
              key={c.id}
              data-testid={`pick-${c.id}`}
              onClick={() => {
                onPick(c.id)
                onClose()
              }}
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
    </Modal>
  )
}
