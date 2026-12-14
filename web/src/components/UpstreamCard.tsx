import { Button } from '@/components/ui/button'
/**
 * Shared upstream display component with heartbeat bars.
 * Used by: the Portal's Monitor (grouped tiles); the Admin's Upstreams page
 * reuses HeartbeatBar and useUpstreamHistory.
 */
import { useId, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import EcosystemIcon from '@/components/EcosystemIcon'
import StatusDot from '@/components/StatusDot'
import { isEcosystemType } from '@/lib/ecosystemTypes'
import { ecosystemLabel } from '@/admin/operatorEcosystems'
import type { UpstreamFailure, UpstreamProxySource } from '@/lib/adminApi.types'
import { DEGRADED_LATENCY_MS, upstreamStatus } from '@/lib/upstreamStatus'
import { upstreamRole } from '@/lib/upstreamGroups'
import { useUpstreamHistory } from '@/components/useUpstreamHistory'
import './heartbeat.css'

// ── Types ──────────────────────────────────────────────────────────

export interface UpstreamItem {
  id?: number
  name: string
  adapter: string
  healthy: boolean
  avg_latency_ms: number
  success_rate: number
  has_observations?: boolean
  url?: string
  proxy?: string
  via?: string
  priority?: number
  beats?: (number | null)[]
  beatLabels?: string[]
  probeMode?: 'active' | 'passive'
  probeInterval?: string
  lastCheckedAt?: string | null
  workerRunning?: boolean
  /** Admin only: explanation of the newest failed check. */
  failure?: UpstreamFailure | null
  /** Admin only: where the effective proxy comes from. */
  proxySource?: UpstreamProxySource
  /** Whether the Upstream carries traffic now; absent when the server did not say. */
  inUse?: boolean
  /** Admin only: Depsilo keeps the row equal to the release's built-in. */
  builtin?: boolean
  /** Admin only: the official source of a built-in. */
  official?: boolean
  /** Admin only: the Upstream receives the credentials clients send. */
  forwardCredentials?: boolean
  /** Admin only: the APT repositories the Upstream serves; empty serves all. */
  repos?: string[]
}

// ── Heartbeat bar ──────────────────────────────────────────────────
//
// Height carries latency, colour carries the latency tier, and the two
// channels are kept independent so a failed probe can never read as a fast
// one. A probe that failed to answer has no latency to draw, so it is the one
// column allowed to reach the top of the 24px slot (healthy probes are capped
// at 18px); "down" is therefore a difference in shape as well as in colour.
// A slot with no sample paints nothing at all, so "never measured" can never
// read as "measured fast"; the baseline keeps the empty window legible.
//
// Red is reserved for DOWN (-1): a slow-but-alive upstream must never
// paint the panel in danger color — a wall of red on a page whose
// header says "0 failed" reads as a contradiction. Amber follows the same
// rule: a probe turns amber only at the latency that labels an upstream
// "degraded" (lib/upstreamStatus.ts). A lower per-probe floor painted every
// cross-region mirror amber under a "healthy" label, because those answer
// in hundreds of milliseconds as a matter of geography. Height still
// separates a 20 ms mirror from a 300 ms one within the green tier.
const HEARTBEAT_LIMIT = 44
const BEAT_AREA = 24
const BEAT_MIN = 4
const BEAT_MAX = 18
const BEAT_SLOW_MS = DEGRADED_LATENCY_MS
const BEAT_SCALE_FLOOR_MS = 150

function beatHeight(latency: number, scale: number): number {
  if (latency < 0) return BEAT_AREA
  return BEAT_MIN + Math.round((Math.min(latency, scale) / scale) * (BEAT_MAX - BEAT_MIN))
}

/** Exposed on each beat so the encoding can be asserted without reading styles. */
function beatState(latency: number | null): 'none' | 'ok' | 'slow' | 'down' {
  if (latency === null) return 'none'
  if (latency < 0) return 'down'
  return latency < BEAT_SLOW_MS ? 'ok' : 'slow'
}

function beatLabel(latency: number | null, noDataLabel: string, failedLabel: string): string {
  if (latency === null) return noDataLabel
  if (latency < 0) return failedLabel
  return `${latency}ms`
}

function normalizeBeats(
  beats: (number | null)[],
  labels: string[] = [],
  limit = HEARTBEAT_LIMIT,
): { beats: (number | null)[]; labels: string[] } {
  if (beats.length <= limit) {
    return { beats, labels }
  }

  return {
    beats: beats.slice(-limit),
    labels: labels.slice(-limit),
  }
}

export function HeartbeatBar({ upstream, showEmptyLabel = false }: { upstream: UpstreamItem; showEmptyLabel?: boolean }) {
  const { t } = useTranslation()
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null)
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null)
  const detailId = useId()
  const instructionsId = useId()
  const normalized = useMemo(
    () => normalizeBeats(upstream.beats ?? [], upstream.beatLabels),
    [upstream.beats, upstream.beatLabels],
  )
  const beats = normalized.beats
  const resolvedLabels = normalized.labels
  // One scale per row: the strip answers "how has this upstream behaved",
  // while the average printed beside it answers "how does it compare".
  // Anchoring the denominator at 150ms keeps an all-fast row from being
  // stretched into a dramatic-looking chart.
  const scale = useMemo(() => {
    const measured = (upstream.beats ?? [])
      .filter((beat): beat is number => beat !== null && beat >= 0)
    return Math.max(BEAT_SCALE_FLOOR_MS, ...measured)
  }, [upstream.beats])
  const emptySlots = Math.max(0, HEARTBEAT_LIMIT - beats.length)
  const displayBeats = [...Array(emptySlots).fill(null), ...beats]
  const displayLabels = [...Array(emptySlots).fill(''), ...resolvedLabels]
  const activeIdx = hoveredIdx ?? selectedIdx
  const latestIdx = displayBeats.length - 1
  const firstDataIdx = beats.length > 0 ? emptySlots : latestIdx
  const tooltipLeft = activeIdx === null
    ? '0%'
    : `${((activeIdx + 0.5) / displayBeats.length) * 100}%`
  const tooltipTransform = activeIdx === null || activeIdx < 6
    ? 'translateX(0)'
    : activeIdx > displayBeats.length - 7
      ? 'translateX(-100%)'
      : 'translateX(-50%)'
  const activeDetail = activeIdx === null
    ? ''
    : `${displayLabels[activeIdx] ? `${displayLabels[activeIdx]} · ` : ''}${beatLabel(displayBeats[activeIdx], t('monitor.noLatencyData'), t('monitor.failed'))}`

  function moveSelection(delta: number) {
    setSelectedIdx(current =>
      Math.max(firstDataIdx, Math.min(latestIdx, (current ?? latestIdx) + delta)),
    )
  }

  return (
    <div
      data-upstream-heartbeat
      data-heartbeat-empty={beats.length === 0 || undefined}
      className="hb stripe-focus-ring relative w-full min-w-0 rounded-sm"
      tabIndex={0}
      aria-label={t('monitor.latencyHistoryNamed', { name: upstream.name })}
      aria-describedby={`${instructionsId}${activeIdx === null ? '' : ` ${detailId}`}`}
      aria-keyshortcuts="ArrowLeft ArrowRight Home End Enter Space Escape"
      onFocus={() => { setSelectedIdx(current => current ?? latestIdx) }}
      onBlur={() => {
        setHoveredIdx(null)
        setSelectedIdx(null)
      }}
      onPointerDown={event => {
        event.currentTarget.focus({ preventScroll: true })
        const bounds = event.currentTarget.getBoundingClientRect()
        const ratio = bounds.width > 0
          ? (event.clientX - bounds.left) / bounds.width
          : 1
        const pointerIdx = Math.floor(ratio * displayBeats.length)
        setSelectedIdx(
          Math.max(firstDataIdx, Math.min(latestIdx, pointerIdx)),
        )
      }}
      onKeyDown={event => {
        if (event.key === 'ArrowLeft') {
          event.preventDefault()
          moveSelection(-1)
        } else if (event.key === 'ArrowRight') {
          event.preventDefault()
          moveSelection(1)
        } else if (event.key === 'Home') {
          event.preventDefault()
          setSelectedIdx(firstDataIdx)
        } else if (event.key === 'End' || event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          setSelectedIdx(latestIdx)
        } else if (event.key === 'Escape') {
          event.preventDefault()
          setHoveredIdx(null)
          setSelectedIdx(null)
        }
      }}
    >
      <span id={instructionsId} className="sr-only">
        {t('monitor.latencyHistoryInstructions')}
      </span>
      {showEmptyLabel && beats.length === 0 && (
        <span className="absolute inset-x-0 top-1 text-[12px] text-muted-foreground">
          {t('monitor.noObservations')}
        </span>
      )}
      {/* The bars fill the row, so they end where the latency column does;
          the baseline keeps short bars reading as columns (heartbeat.css). */}
      <div className="hb-track absolute inset-x-0 bottom-1 grid items-end" onMouseLeave={() => setHoveredIdx(null)}>
        {displayBeats.map((lat, i) => {
          // Every column keeps the full slot height so each probe stays
          // hoverable; the painted bar inside it is what carries the latency.
          const barHeight = lat === null ? 0 : beatHeight(lat, scale)
          return (
            <div
              key={i}
              data-heartbeat-beat
              data-heartbeat-index={i}
              data-heartbeat-state={beatState(lat)}
              data-heartbeat-height={barHeight}
              data-heartbeat-dim={(activeIdx !== null && activeIdx !== i) || undefined}
              data-heartbeat-active={activeIdx === i || undefined}
              aria-hidden="true"
              className="hb-beat"
              onMouseEnter={() => setHoveredIdx(i)}
            >
              {barHeight > 0 && <span className="hb-bar" />}
            </div>
          )
        })}
      </div>
      {activeIdx !== null && (
        <div
          id={detailId}
          data-heartbeat-detail
          role="status"
          aria-live="polite"
          aria-atomic="true"
          className="hb-detail absolute bottom-full mb-1 px-2 py-1 rounded-sm text-[13px] tabular-nums whitespace-nowrap pointer-events-none z-10"
          style={{ left: tooltipLeft, transform: tooltipTransform }}
        >
          {activeDetail}
        </div>
      )}
    </div>
  )
}

/** How many probes a heartbeat strip shows (the Admin names the window). */
export const HEARTBEAT_WINDOW = HEARTBEAT_LIMIT

// ── Upstream row (name + latency + dot + heartbeat) ────────────────

function UpstreamRow({ upstream }: { upstream: UpstreamItem }) {
  const { t } = useTranslation()
  const status = upstreamStatus(upstream)
  const role = upstreamRole(upstream)
  // A failed upstream's average includes the time its failed attempts took,
  // which is not a response latency.
  const latency = status === 'failed' || upstream.has_observations === false ||
    (upstream.has_observations === undefined && upstream.avg_latency_ms <= 1)
    ? '—'
    : `${upstream.avg_latency_ms} ms`

  return (
    <div data-upstream-row data-upstream-status={status} data-upstream-in-use={role ? String(role === 'in_use') : undefined} className="min-w-0">
      <div className="mb-1 flex min-w-0 items-center justify-between gap-2">
        <span
          className="min-w-0 flex-1 truncate text-[13px] font-[400]"
          title={upstream.name}
          style={{ color: 'var(--foreground)' }}
        >
          {upstream.name}
        </span>
        <div className="flex shrink-0 items-center gap-2">
          <span
            className="shrink-0 text-[13px] tabular-nums"
            style={{ color: 'var(--muted-foreground)' }}
          >
            {latency}
            {role && (
              <span
                data-upstream-role={role}
                className="ml-2 rounded-sm border px-1.5 py-px text-[11px] font-medium"
                style={role === 'in_use'
                  ? { borderColor: 'var(--brand)', color: 'var(--brand-text)' }
                  : { borderColor: 'var(--border)', color: 'var(--muted-foreground)' }}
              >
                {t(`monitor.role.${role}`)}
              </span>
            )}
          </span>
          <span
            className="inline-flex shrink-0 items-center gap-1.5 text-[13px] font-medium"
            style={{ color: 'var(--muted-foreground)' }}
          >
            <StatusDot status={status} />
            {t(`monitor.${status}`)}
          </span>
        </div>
      </div>
      <HeartbeatBar upstream={upstream} />
    </div>
  )
}

// ── Grouped upstream panel (Portal tiles) ──────────────────────────

interface UpstreamGroupedPanelProps {
  upstreams: UpstreamItem[]
  variant?: 'plain' | 'cards'
  minColumnWidth?: number
}

export function UpstreamGroupedPanel({
  upstreams,
  variant = 'plain',
  minColumnWidth = 360,
}: UpstreamGroupedPanelProps) {
  const { t } = useTranslation()
  const groupHeadingBaseId = useId()
  const history = useUpstreamHistory(upstreams)
  const resolvedUpstreams = history.upstreams

  const groups = useMemo(() => {
    const map = new Map<string, UpstreamItem[]>()
    for (const u of resolvedUpstreams) {
      const key = u.adapter
      if (!map.has(key)) map.set(key, [])
      map.get(key)!.push(u)
    }
    return Array.from(map.entries())
  }, [resolvedUpstreams])

  if (upstreams.length === 0) {
    return <p className="text-[13px] py-4" style={{ color: 'var(--muted-foreground)' }}>{t('monitor.noUpstreams')}</p>
  }

  const isCards = variant === 'cards'

  return (
    <>
      {history.failed && (
        <div
          data-upstream-history-error
          role="status"
          className="mb-3 flex min-h-10 items-center justify-between gap-3 rounded-md border px-3 py-2 text-[12px]"
          style={{ borderColor: 'var(--warn-border)', color: 'var(--warn-text)', background: 'var(--warn-fill)' }}
        >
          <span>{t('monitor.historyUnavailable')}</span>
          <Button variant="link"
            type="button"
            className="min-h-[40px] px-0 font-semibold"
            style={{ color: 'var(--foreground)' }}
            onClick={() => { void history.refetch() }}
          >
            {t('common.retry')}
          </Button>
        </div>
      )}
      <div
        data-upstream-grouped-panel
        data-upstream-panel-layout="tiles"
        style={{
          display: 'grid',
          gridTemplateColumns: `repeat(auto-fit, minmax(min(100%, ${minColumnWidth}px), 1fr))`,
          gap: isCards ? 12 : '24px 32px',
          minWidth: 0,
          width: '100%',
        }}
      >
        {groups.map(([adapter, items], groupIndex) => {
          const checkCount = Math.max(0, ...items.map(u => u.beats?.length ?? 0))
          const healthyCount = items.filter(u => upstreamStatus(u) === 'healthy').length
          const headingId = `${groupHeadingBaseId}-${groupIndex}`
          return (
            <section
              key={adapter}
              data-upstream-group={adapter}
              data-upstream-group-layout="tile"
              aria-labelledby={headingId}
              className={isCards ? 'card min-w-0' : 'min-w-0'}
              style={isCards ? { padding: '12px 14px' } : undefined}
            >
              <div
                className="mb-3 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 pb-2"
                style={{ borderBottom: '1px solid var(--border)' }}
              >
                <h2
                  id={headingId}
                  className="flex min-w-0 items-center gap-2 text-[14px] font-semibold"
                  style={{ color: 'var(--foreground)' }}
                >
                  {isEcosystemType(adapter) && <EcosystemIcon type={adapter} size={14} useColor decorative />}
                  <span className="min-w-0 truncate">
                    {ecosystemLabel(adapter)}
                  </span>
                </h2>
                <span
                  className="ml-auto shrink-0 text-[12px] tabular-nums"
                  style={{ color: 'var(--muted-foreground)' }}
                >
                  {t('monitor.historySummary', { count: checkCount })} · {t('monitor.healthySummary', { healthy: healthyCount, total: items.length })}
                </span>
              </div>
              <div data-upstream-item-grid="stack" className="space-y-5">
                {items.map((u) => (
                  <UpstreamRow key={u.id ?? `${u.adapter}:${u.name}:${u.url ?? ''}`} upstream={u} />
                ))}
              </div>
            </section>
          )
        })}
      </div>
    </>
  )
}
