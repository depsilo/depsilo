import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Info } from 'lucide-react'
/**
 * Shared upstream display component with heartbeat bars.
 * Used by: Monitor, Dashboard, Upstreams
 */
import { useId, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { adminApi } from '@/lib/api'
import EcosystemIcon from '@/components/EcosystemIcon'
import StatusDot from '@/components/StatusDot'
import { HealthMark } from '@/components/StatusMark'
import { isEcosystemType } from '@/lib/ecosystemTypes'
import { ecosystemLabel } from '@/admin/operatorEcosystems'
import type { UpstreamFailure, UpstreamProxySource } from '@/lib/adminApi.types'
import { DEGRADED_LATENCY_MS, upstreamStatus } from '@/lib/upstreamStatus'
import { priorityTiers, upstreamRole } from '@/lib/upstreamGroups'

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
const BEAT_GAP = 2
const BEAT_AREA = 24
const BEAT_MIN = 4
const BEAT_MAX = 18
const BEAT_SLOW_MS = DEGRADED_LATENCY_MS
const BEAT_SCALE_FLOOR_MS = 150

function beatHeight(latency: number, scale: number): number {
  if (latency < 0) return BEAT_AREA
  return BEAT_MIN + Math.round((Math.min(latency, scale) / scale) * (BEAT_MAX - BEAT_MIN))
}

function beatColor(latency: number): string {
  if (latency < 0) return 'color-mix(in oklab, var(--danger) 78%, var(--card))'
  if (latency < BEAT_SLOW_MS) return 'color-mix(in oklab, var(--ok) 82%, var(--card))'
  return 'color-mix(in oklab, var(--warn) 76%, var(--card))'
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

const timeFormatters = new Map<string, Intl.DateTimeFormat>()

function fmtTime(iso: string): string {
  const locale = document.documentElement.lang || 'default'
  let formatter = timeFormatters.get(locale)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale === 'default' ? undefined : locale, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })
    timeFormatters.set(locale, formatter)
  }
  return formatter.format(new Date(iso))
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

function HeartbeatBar({ upstream, showEmptyLabel = false }: { upstream: UpstreamItem; showEmptyLabel?: boolean }) {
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
      className="stripe-focus-ring relative w-full min-w-0 rounded-sm"
      style={{ height: 40 }}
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
      <div
        className="absolute inset-x-0 bottom-1 grid items-end"
        style={{
          // The bars fill the row, so they end where the latency column does.
          gridTemplateColumns: `repeat(${HEARTBEAT_LIMIT}, minmax(0, 1fr))`,
          columnGap: BEAT_GAP,
          height: BEAT_AREA,
          // Baseline: short bars still read as columns rather than as dots.
          borderBottom: '1px solid var(--border)',
        }}
        onMouseLeave={() => setHoveredIdx(null)}
      >
        {displayBeats.map((lat, i) => {
          // Every column keeps the full slot height so each probe stays
          // hoverable; the painted bar inside it is what carries the latency.
          const barHeight = lat === null ? 0 : beatHeight(lat, scale)
          const barColor = lat === null ? 'transparent' : beatColor(lat)
          return (
            <div
              key={i}
              data-heartbeat-beat
              data-heartbeat-index={i}
              data-heartbeat-state={beatState(lat)}
              data-heartbeat-height={barHeight}
              aria-hidden="true"
              style={{
                position: 'relative',
                minWidth: 0,
                height: BEAT_AREA,
                opacity: beats.length === 0 ? 0.4 : (activeIdx !== null && activeIdx !== i ? 0.42 : 1),
                boxShadow: activeIdx === i
                  ? '0 0 0 1px color-mix(in oklab, var(--foreground) 22%, transparent) inset'
                  : 'none',
                transition: 'opacity 140ms cubic-bezier(0.22, 1, 0.36, 1), box-shadow 140ms cubic-bezier(0.22, 1, 0.36, 1)',
              }}
              onMouseEnter={() => setHoveredIdx(i)}
            >
              {barHeight > 0 && (
                <span
                  style={{ position: 'absolute', insetInline: 0, bottom: 0, height: barHeight, background: barColor }}
                />
              )}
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
          className="absolute bottom-full mb-1 px-2 py-1 rounded-sm text-[13px] font-mono whitespace-nowrap pointer-events-none z-10"
          style={{ background: 'var(--foreground)', color: 'var(--background)', left: tooltipLeft, transform: tooltipTransform }}
        >
          {activeDetail}
        </div>
      )}
    </div>
  )
}

// ── Upstream row (name + latency + dot + heartbeat) ────────────────

function UpstreamRow({
  upstream,
  actions,
  metadata,
  operational = false,
  historyReady = true,
  shapeMarks = false,
}: {
  upstream: UpstreamItem
  actions?: React.ReactNode
  metadata?: React.ReactNode
  operational?: boolean
  historyReady?: boolean
  shapeMarks?: boolean
}) {
  const { t } = useTranslation()
  const status = upstreamStatus(upstream)
  const role = upstreamRole(upstream)
  const hasActions = actions !== undefined && actions !== null && actions !== false
  // A failed upstream's average includes the time its failed attempts took,
  // which is not a response latency.
  const latency = status === 'failed' || upstream.has_observations === false ||
    (upstream.has_observations === undefined && upstream.avg_latency_ms <= 1)
    ? '—'
    : `${upstream.avg_latency_ms} ms`
  const statusIndicator = (
    <span
      className="inline-flex shrink-0 items-center gap-1.5 text-[13px] font-medium"
      style={{ color: 'var(--muted-foreground)' }}
    >
      {shapeMarks ? <HealthMark status={status} /> : <StatusDot status={status} />}
      {t(`monitor.${status}`)}
    </span>
  )
  const latencyIndicator = (
    <span
      className="shrink-0 text-[13px] tabular-nums"
      style={{ color: 'var(--muted-foreground)' }}
    >
      {operational ? t('monitor.averageLatency', { value: latency }) : latency}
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
  )

  return (
    <div data-upstream-row data-upstream-status={status} data-upstream-in-use={role ? String(role === 'in_use') : undefined} className="min-w-0">
      {operational ? (
        <>
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            <span className="min-w-0 flex-1 truncate text-[14px] font-semibold" title={upstream.name}>
              {upstream.name}
            </span>
            {hasActions && <div className="flex shrink-0 items-center">{actions}</div>}
          </div>
          <div data-upstream-operational-line className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1">
            {statusIndicator}
            {latencyIndicator}
          </div>
          {metadata !== undefined && metadata !== null && metadata !== false && (
            <div data-upstream-metadata className="mb-1 min-w-0 text-[13px] leading-relaxed text-muted-foreground">
              {metadata}
            </div>
          )}
        </>
      ) : hasActions ? (
        <>
          <div className="flex min-w-0 items-center justify-between gap-2">
            <span
              className="min-w-0 flex-1 truncate text-[13px] font-[400]"
              title={upstream.name}
              style={{ color: 'var(--foreground)' }}
            >
              {upstream.name}
            </span>
            <div className="flex shrink-0 items-center">
              {actions}
            </div>
          </div>
          <div
            data-upstream-operational-line
            className="mb-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1"
          >
            {statusIndicator}
            {latencyIndicator}
            {metadata !== undefined && metadata !== null && metadata !== false && (
              <div data-upstream-metadata className="min-w-0 text-[12px]" style={{ color: 'var(--muted-foreground)' }}>
                {metadata}
              </div>
            )}
          </div>
        </>
      ) : (
        <>
          <div className="mb-1 flex min-w-0 items-center justify-between gap-2">
            <span
              className="min-w-0 flex-1 truncate text-[13px] font-[400]"
              title={upstream.name}
              style={{ color: 'var(--foreground)' }}
            >
              {upstream.name}
            </span>
            <div className="flex shrink-0 items-center gap-2">
              {latencyIndicator}
              {statusIndicator}
            </div>
          </div>
          {metadata !== undefined && metadata !== null && metadata !== false && (
            <div
              data-upstream-metadata
              className="mb-1 min-w-0 text-[12px]"
              style={{ color: 'var(--muted-foreground)' }}
            >
              {metadata}
            </div>
          )}
        </>
      )}
      <HeartbeatBar upstream={upstream} showEmptyLabel={operational && historyReady} />
    </div>
  )
}

// ── Grouped upstream panel (2-col grid) ────────────────────────────

interface UpstreamGroupedPanelProps {
  upstreams: UpstreamItem[]
  renderActions?: (upstream: UpstreamItem) => React.ReactNode
  renderMetadata?: (upstream: UpstreamItem) => React.ReactNode
  /** Rendered in an ecosystem's heading, such as Restore built-in Upstreams. */
  renderGroupActions?: (adapter: string, items: UpstreamItem[]) => React.ReactNode
  /** Splits each ecosystem into its priority groups and explains them. */
  groupByPriority?: boolean
  variant?: 'plain' | 'cards'
  minColumnWidth?: number
  layout?: 'tiles' | 'adaptive'
  /** The Admin's shape marks (StatusMark) instead of the Portal's dots. */
  shapeMarks?: boolean
}

export function UpstreamGroupedPanel({
  upstreams,
  renderActions,
  renderMetadata,
  renderGroupActions,
  groupByPriority = false,
  variant = 'plain',
  minColumnWidth = 360,
  layout = 'tiles',
  shapeMarks = false,
}: UpstreamGroupedPanelProps) {
  const { t } = useTranslation()
  const groupHeadingBaseId = useId()

  const heartbeatUpstreamIDs = useMemo(() => Array.from(new Set(
    upstreams.flatMap(upstream => upstream.id !== undefined && upstream.beats === undefined ? [upstream.id] : []),
  )).sort((left, right) => left - right), [upstreams])

  const {
    data: latencyResponse,
    isError: isLatencyError,
    isRefetchError: isLatencyRefetchError,
    isSuccess: isLatencySuccess,
    refetch: refetchLatencies,
  } = useQuery({
    queryKey: ['admin', 'upstreams', 'latencies', '24h'],
    queryFn: ({ signal }) => adminApi.getUpstreamLatencies('24h', { signal }),
    staleTime: 55_000,
    refetchInterval: 60000,
    retry: false,
    enabled: heartbeatUpstreamIDs.length > 0,
  })

  const seriesByUpstreamID = useMemo(() => new Map(
    (latencyResponse?.data.series ?? []).map(series => [series.upstream_id, series.points] as const),
  ), [latencyResponse])

  const resolvedUpstreams = useMemo(() => upstreams.map(upstream => {
    if (upstream.id === undefined || upstream.beats !== undefined) return upstream
    const points = seriesByUpstreamID.get(upstream.id) ?? []
    return {
      ...upstream,
      beats: points.map(point => point.healthy ? point.latency_ms : -1),
      beatLabels: points.map(point => fmtTime(point.time)),
    }
  }), [seriesByUpstreamID, upstreams])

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
  const showLatencyError = heartbeatUpstreamIDs.length > 0 && (isLatencyError || isLatencyRefetchError)
  const isOperational = layout === 'adaptive'
  // An adaptive operator panel stops at two columns, even on large monitors.
  // Portal tiles retain their existing compact responsive layout.
  const adaptiveColumns = 'repeat(auto-fit, minmax(min(100%, max(360px, calc((100% - 32px) / 2))), 1fr))'

  return (
    <>
      {isOperational && (
        <div className="mb-3 flex min-w-0 items-center gap-1 text-[13px] text-muted-foreground">
          <span>{t('monitor.historyWindow', { count: HEARTBEAT_LIMIT })}</span>
          <Tooltip>
            <TooltipTrigger render={<Button variant="ghost" size="icon" className="size-10 shrink-0" aria-label={t('monitor.historyWindow', { count: HEARTBEAT_LIMIT })} />}>
              <Info className="size-4" aria-hidden="true" />
            </TooltipTrigger>
            <TooltipContent className="max-w-[min(360px,calc(100vw-32px))]">{t('monitor.historyLegend')}</TooltipContent>
          </Tooltip>
        </div>
      )}
      {showLatencyError && (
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
            onClick={() => { void refetchLatencies() }}
          >
            {t('common.retry')}
          </Button>
        </div>
      )}
      <div
        data-upstream-grouped-panel
        data-upstream-panel-layout={layout}
        style={{
          display: 'grid',
          gridTemplateColumns: isOperational ? adaptiveColumns : `repeat(auto-fit, minmax(min(100%, ${minColumnWidth}px), 1fr))`,
          gap: isCards ? 12 : '24px 32px',
          minWidth: 0,
          width: '100%',
        }}
      >
        {groups.map(([adapter, items], groupIndex) => (
          (() => {
            const checkCount = Math.max(0, ...items.map(u => u.beats?.length ?? 0))
            const healthyCount = items.filter(u => upstreamStatus(u) === 'healthy').length
            const usesAdaptiveItemGrid = layout === 'adaptive' && (groups.length === 1 || items.length >= 3)
            const headingId = `${groupHeadingBaseId}-${groupIndex}`
            return (
              <section
                key={adapter}
                data-upstream-group={adapter}
                data-upstream-group-layout={usesAdaptiveItemGrid ? 'full' : 'tile'}
                aria-labelledby={headingId}
                className={isCards ? 'card min-w-0' : 'min-w-0'}
                style={{
                  ...(isCards ? { padding: '12px 14px' } : undefined),
                  ...(usesAdaptiveItemGrid ? { gridColumn: '1 / -1' } : undefined),
                }}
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
                    {!isOperational && <>{t('monitor.historySummary', { count: checkCount })} · </>}{t('monitor.healthySummary', { healthy: healthyCount, total: items.length })}
                  </span>
                  {renderGroupActions?.(adapter, items)}
                </div>
                <div
                  data-upstream-item-grid={usesAdaptiveItemGrid ? 'auto-fill' : 'stack'}
                  className={usesAdaptiveItemGrid ? undefined : 'space-y-5'}
                  style={usesAdaptiveItemGrid ? {
                    display: 'grid',
                    gridTemplateColumns: adaptiveColumns,
                    gap: '20px 32px',
                    minWidth: 0,
                  } : undefined}
                >
                  {(groupByPriority ? priorityTiers(items) : [{ priority: 0, members: items }]).flatMap((tier) => [
                    // A priority group of several members is explained once,
                    // across the whole row, before its members.
                    ...(groupByPriority && tier.members.length > 1 ? [(
                      <p
                        key={`tier-${tier.priority}`}
                        data-upstream-tier-caption={tier.priority}
                        className="text-[12px] leading-5"
                        style={{ color: 'var(--muted-foreground)', gridColumn: '1 / -1' }}
                      >
                        {t('upstreams.groupCaption', { priority: tier.priority })}
                      </p>
                    )] : []),
                    ...tier.members.map((u) => (
                      <UpstreamRow
                        key={u.id ?? `${u.adapter}:${u.name}:${u.url ?? ''}`}
                        upstream={u}
                        actions={renderActions?.(u)}
                        metadata={renderMetadata?.(u)}
                        operational={isOperational}
                        shapeMarks={shapeMarks}
                        historyReady={u.id === undefined || upstreams.find(item => item.id === u.id)?.beats !== undefined || isLatencySuccess}
                      />
                    )),
                  ])}
                </div>
              </section>
            )
          })()
        ))}
      </div>
    </>
  )
}
