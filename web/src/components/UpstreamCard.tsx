/**
 * The upstream item shared by the Status page and the Upstreams workspace,
 * and its latency heartbeat strip.
 */
import { useId, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { UpstreamFailure, UpstreamProxySource } from '@/lib/adminApi.types'
import { DEGRADED_LATENCY_MS } from '@/lib/upstreamStatus'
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
    : `${displayLabels[activeIdx] ? `${displayLabels[activeIdx]} · ` : ''}${beatLabel(displayBeats[activeIdx], t('status.noLatencyData'), t('status.failed'))}`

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
      aria-label={t('status.latencyHistoryNamed', { name: upstream.name })}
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
        {t('status.latencyHistoryInstructions')}
      </span>
      {showEmptyLabel && beats.length === 0 && (
        <span className="absolute inset-x-0 top-1 text-[12px] text-muted-foreground">
          {t('status.noObservations')}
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
          className="hb-detail absolute bottom-full mb-1 px-2 py-1 rounded-sm text-[13px] font-mono whitespace-nowrap pointer-events-none z-10"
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
