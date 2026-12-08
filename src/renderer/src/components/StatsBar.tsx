import type { Stats } from '@shared/types'
import { formatBytes, formatRelative, formatTokens, formatUsd } from '@/lib/format'
import { useT } from '@/lib/i18n'

export function StatsBar({ stats }: { stats: Stats }): JSX.Element {
  const t = useT()
  return (
    <div className="flex items-center gap-5 border-t border-border bg-background/60 px-4 py-1.5">
      <Readout label={t('stats.sessions')} value={stats.totalSessions} />
      <Readout label={t('stats.agents')} value={stats.totalAgents} />
      <Readout label={t('stats.projects')} value={stats.projectCount} />
      <Readout label={t('stats.disk')} value={formatBytes(stats.totalBytes)} />
      <Readout label={t('stats.tokens')} value={formatTokens(stats.totalTokens)} />
      <Readout
        label={t('stats.cost')}
        value={formatUsd(stats.totalCostUsd)}
        title={t('panel.costDisclaimer')}
      />
      <div className="flex-1" />
      <div className="flex items-center gap-2">
        <span className="led led-active animate-led-pulse" />
        <span className="hud-label">{t('stats.lastActivity')}</span>
        <span className="font-mono text-[11px] text-foreground/80">{formatRelative(stats.lastActivity)}</span>
      </div>
    </div>
  )
}

function Readout({
  label,
  value,
  title
}: {
  label: string
  value: number | string
  title?: string
}): JSX.Element {
  return (
    <span className="flex items-baseline gap-1.5" title={title}>
      <span className="font-mono text-[13px] font-medium tabular-nums text-primary phosphor">{value}</span>
      <span className="hud-label">{label}</span>
    </span>
  )
}
