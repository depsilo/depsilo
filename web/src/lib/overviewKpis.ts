/**
 * The KPI band (design brief R-KPI-1 to R-KPI-8): eight tiles in four pairs,
 * value (节省流量, 命中率), traffic (客户端下载, 回源流量), time (回源耗时,
 * 节省等待) and health (失败请求, 缓存占用). Each tile states one value, at most
 * one delta, at most one context line, how available its value is, and which
 * page-wide notice explains its state; that notice is said once, in the
 * notice line (overviewState.ts), never inside a tile.
 */
import type { DashboardPeriod, DashboardRange, DashboardResponse, RuntimeResponse } from './adminApi.types'
import {
  CACHE_ATTENTION_MARGIN,
  DELTA_DEADBAND,
  latencyComparison,
  lruThresholdInForce,
  MIN_RATE_SAMPLES,
  timeSavedMs,
  type ServiceProblem,
} from './dashboardOverview'
import {
  formatDuration,
  formatBytes,
  formatCount,
  formatDelta,
  formatKpiCount,
  formatLatency,
  formatPercent,
  NBSP,
  PLACEHOLDER,
  type Delta,
  type DeltaForm,
  type DeltaIntent,
  type DeltaOptions,
} from './numberFormat'
import { sparkSeries } from './overviewChart'
import type { ActivityBucket } from './overviewCockpit'
import { cacheCapacityTone, failureTier, type AlertTone } from './overviewThresholds'
import type { Text, TextRef } from './textRef'

/** The existing `data-tile` values, kept so selectors stay on the same elements (R-TEST-9). */
export type KpiTileId = 'cache' | 'hit-rate' | 'served' | 'origin' | 'latency' | 'time-saved' | 'errors' | 'cache-usage'

/** R-KPI-1 order: value, traffic, time, health. */
export const KPI_ORDER: readonly KpiTileId[] = ['cache', 'hit-rate', 'served', 'origin', 'latency', 'time-saved', 'errors', 'cache-usage']

/**
 * measured: a computed value; zero: a value the API measured as zero (shown
 * in ink, never hidden); partial: measured since the notice line's data
 * start; unavailable: the placeholder, which never stands for zero.
 */
export type KpiAvailability = 'measured' | 'zero' | 'partial' | 'unavailable'

/** The page-wide statement a tile's state depends on (R-STATE-3), said once in the notice line. */
export type KpiNotice = 'empty-period' | 'data-start' | 'zero-hits'

export type KpiMark =
  /** R-CHART-6: saved in the hit role, upstream in the fetched role; only when visible (≥3 non-zero buckets). */
  | { kind: 'spark'; series: 'hit' | 'fetched'; values: number[] }
  /** R-CHART-2, R-MOD-1: hits ÷ (hits + fetched) on a track; never below 20 requests. */
  | { kind: 'share'; ratio: number }
  /** R-MOD-6, R-CHART-5: usage on a track, a tick at the LRU threshold, warning fill above LRU + 5. */
  | { kind: 'meter'; ratio: number; tick: number; warnAbove: number; tone: 'warning' | null }

export interface KpiDelta extends Delta {
  /** The dead band the tone was judged against (points or percent), null for a neutral metric. */
  deadBand: number | null
  /** R-KPI-3: a neutral delta (neutral metric, flat, or inside its dead band) is the first to hide. */
  yieldsFirst: boolean
}

/** R-KPI-7: the help popover's one link, as an Admin route id and query. */
export interface KpiLink {
  route: 'accessLogs' | 'upstreams' | 'cache'
  search?: string
}

export interface KpiTile {
  id: KpiTileId
  labelKey: string
  intent: DeltaIntent | 'snapshot'
  /**
   * The value as shown: a formatted number (`38.0 GB`, `91.2%`, `0 / 1`,
   * `1.31M`), a duration TextRef (`≈4.9 小时`), or PLACEHOLDER. Resolve it and
   * split it with splitValue for the figure, unit and prefix (R-KPI-2).
   */
  value: Text
  /** The full value for `title` and the accessible name when `value` is compact (R-ENC-3). */
  fullValue: string | null
  /** Visually hidden reason beside a placeholder (R-ENC-17); null when the context line states it. */
  reason: TextRef | null
  availability: KpiAvailability
  delta: KpiDelta | null
  /** Exactly one context line, or none (R-KPI-1, R-KPI-8). */
  context: Text | null
  /** R-KPI-6: tiles 7 and 8 only; the value stays in ink. */
  tone: AlertTone | null
  mark: KpiMark | null
  notice: KpiNotice | null
  link: KpiLink | null
}

export interface KpiBandInput {
  /** GET /admin/dashboard for the selected range. Without it every period tile is a placeholder. */
  overview?: Pick<DashboardResponse, 'window' | 'prev' | 'range' | 'origin_coverage' | 'cache_lru_threshold_percent'>
  /** GET /admin/runtime: the cache snapshot behind tile 8. */
  runtime?: Pick<RuntimeResponse, 'cache'>
  /**
   * The service status's problems. Tile 8 is toned exactly when the Attention
   * cache item exists (R-KPI-6), so pass `status.problems`; without them the
   * tile compares its own usage with the same rule.
   */
  problems?: readonly Pick<ServiceProblem, 'code'>[]
  /** Activity buckets of the same range, for the saved and upstream sparks; omit while the trend is another range. */
  sparkBuckets?: readonly ActivityBucket[]
  locale?: string
}

const LABEL_KEYS: Record<KpiTileId, string> = {
  cache: 'overview.savedLabel',
  'hit-rate': 'overview.hitRateTile',
  served: 'overview.servedLabel',
  origin: 'overview.originTrafficLabel',
  latency: 'overview.latencyTile',
  'time-saved': 'overview.timeSavedLabel',
  errors: 'overview.errorsLabel',
  'cache-usage': 'overview.cacheUsageLabel',
}

/** R-KPI-4: direction semantics. */
const INTENTS: Record<KpiTileId, DeltaIntent | 'snapshot'> = {
  cache: 'neutral',
  'hit-rate': 'higher-better',
  served: 'neutral',
  origin: 'neutral',
  latency: 'lower-better',
  'time-saved': 'neutral',
  errors: 'lower-better',
  'cache-usage': 'snapshot',
}

const LINKS: Partial<Record<KpiTileId, KpiLink>> = {
  'hit-rate': { route: 'accessLogs', search: '?result=miss' },
  origin: { route: 'upstreams' },
  latency: { route: 'upstreams' },
  errors: { route: 'accessLogs' },
  'cache-usage': { route: 'cache' },
}

/** The key naming the previous period in a delta sentence (较前 24 小时). */
export function previousRangeKey(range: DashboardRange): string {
  return `overview.prevRange.${range}`
}

/**
 * What the selected period's numbers cover (R-ENC-19, R-ENC-22, B1 scope).
 * Metering starts when the database is created, so no recorded request
 * predates `origin_coverage.since` and the period's totals are complete
 * whenever metering is measured, even for a period that starts earlier.
 * Read by the B1 context line and the KPI band.
 */
export interface DataScope {
  /** `origin_coverage.measured`: the upstream totals and the saving are known. */
  measured: boolean
  /**
   * The data start when it is later than the range start (never for 全部时间):
   * values were measured since it, deltas are withheld (R-KPI-5), and B1's
   * scope segment says 数据自 {{time}} 起 once.
   */
  dataSince: string | null
  /** The previous period starts at or after the data start, so origin-derived deltas may use it (`originComparable`). */
  prevMetered: boolean
}

export function dataScope(overview?: Pick<DashboardResponse, 'range' | 'origin_coverage'>): DataScope {
  const coverage = overview?.origin_coverage
  const range = overview?.range
  const measured = coverage?.measured === true
  const sinceText = measured ? coverage?.since ?? null : null
  const since = sinceText ? Date.parse(sinceText) : NaN
  if (!range || range.key === 'all' || !Number.isFinite(since)) return { measured, dataSince: null, prevMetered: false }
  const start = Date.parse(range.start)
  const end = Date.parse(range.end)
  return {
    measured,
    dataSince: Number.isFinite(start) && since > start ? sinceText : null,
    prevMetered: Number.isFinite(start) && Number.isFinite(end) && since <= start - (end - start),
  }
}

interface BandContext {
  period?: DashboardPeriod
  prev?: DashboardPeriod
  range?: DashboardRange
  scope: DataScope
  /** The period starts before the data start (`scope.dataSince`). */
  partial: boolean
  /** R-ENC-22 and R-KPI-5: a delta may be computed at all. */
  comparable: boolean
  /** R-ENC-22: and also for the saving and the upstream traffic. */
  originComparable: boolean
  empty: boolean
  buckets: readonly ActivityBucket[]
  locale: string
}

const EMPTY_REASON: TextRef = { key: 'overview.emptyPeriod' }
const NO_HITS: TextRef = { key: 'overview.noHitsYet' }
const UNAVAILABLE_REASON: TextRef = { key: 'overview.statisticsUnavailable' }

function tile(id: KpiTileId, fields: Partial<KpiTile> & Pick<KpiTile, 'value' | 'availability'>): KpiTile {
  return {
    id, labelKey: LABEL_KEYS[id], intent: INTENTS[id], fullValue: null, reason: null, delta: null,
    context: null, tone: null, mark: null, notice: null, link: LINKS[id] ?? null, ...fields,
  }
}

function placeholder(id: KpiTileId, reason: TextRef | null, fields: Partial<KpiTile> = {}): KpiTile {
  return tile(id, { value: PLACEHOLDER, availability: 'unavailable', reason, ...fields })
}

/** A measured value: partial before zero, so a value since the data start always says so. */
function availabilityOf(context: BandContext, value: number): KpiAvailability {
  return context.partial ? 'partial' : value === 0 ? 'zero' : 'measured'
}

/** The page notice explaining a tile's state: empty period, then zero hits, then the data start. */
function noticeOf(context: BandContext, zeroHits = false): KpiNotice | null {
  return context.empty ? 'empty-period' : zeroHits ? 'zero-hits' : context.partial ? 'data-start' : null
}

function kpiDelta(
  context: BandContext, form: DeltaForm, current: number | null, previous: number | null,
  intent: DeltaIntent, options: DeltaOptions = {},
): KpiDelta | null {
  const result = formatDelta(form, current, previous, intent, { ...options, locale: context.locale })
  if (!result || !context.range) return null
  const range: TextRef = { key: previousRangeKey(context.range) }
  return {
    ...result,
    sentence: { key: result.sentence.key, params: { ...result.sentence.params, range } },
    deadBand: intent === 'neutral' ? null : options.deadBand ?? null,
    yieldsFirst: result.tone === 'neutral',
  }
}

/** OWNER Q2: a period without a hit saved nothing, whatever the byte difference (sparse: 0 B, not 1.3 KB). */
function savedBytes(period: DashboardPeriod): number | null {
  return period.hit_requests > 0 ? period.saved_bytes : 0
}

/** R-CHART-6: a spark only with measured upstream traffic and at least three non-zero buckets. */
function meteredSpark(context: BandContext, series: 'hit' | 'fetched', valueOf: (bucket: ActivityBucket) => number): KpiMark | null {
  if (!context.scope.measured || context.buckets.length === 0) return null
  const spark = sparkSeries(context.buckets.map(valueOf))
  return spark.visible ? { kind: 'spark', series, values: spark.values } : null
}

function savedTile(context: BandContext): KpiTile {
  const { period, prev, locale } = context
  if (!period) return placeholder('cache', UNAVAILABLE_REASON)
  const zeroHits = period.hit_requests <= 0
  const saved = savedBytes(period)
  // Null only while metering is not measured (R-ENC-19).
  if (saved === null) return placeholder('cache', { key: 'overview.originNotCollected' }, { notice: noticeOf(context) })
  return tile('cache', {
    value: formatBytes(saved, locale),
    availability: availabilityOf(context, saved),
    context: context.empty ? null
      : zeroHits ? NO_HITS
      : period.bytes_served > 0 ? { key: 'overview.shareOfDownloads', params: { percent: formatPercent(saved / period.bytes_served, 0) } }
      : null,
    delta: context.originComparable && prev ? kpiDelta(context, 'relative', saved, savedBytes(prev), 'neutral') : null,
    mark: meteredSpark(context, 'hit', bucket => (
      bucket.hits > 0 ? Math.max(0, bucket.bytesHit + bucket.bytesMiss - bucket.bytesUpstream) : 0
    )),
    notice: noticeOf(context, zeroHits),
  })
}

function hitRateTile(context: BandContext): KpiTile {
  const { period, prev, locale } = context
  if (!period) return placeholder('hit-rate', UNAVAILABLE_REASON)
  const requests = period.total_requests
  const hits = period.hit_requests
  if (requests <= 0) return placeholder('hit-rate', EMPTY_REASON, { notice: 'empty-period' })
  // R-ENC-7 (OWNER Q5): below 20 requests the ratio is stated as counts, with no bar and no delta.
  if (requests < MIN_RATE_SAMPLES) {
    return tile('hit-rate', {
      value: `${formatCount(hits, locale)}${NBSP}/${NBSP}${formatCount(requests, locale)}`,
      availability: availabilityOf(context, hits),
      context: { key: 'overview.hitRateSmall' },
      notice: noticeOf(context, hits <= 0),
    })
  }
  const ratio = hits / requests
  const answered = hits + period.miss_requests
  return tile('hit-rate', {
    value: formatPercent(ratio, 1),
    availability: availabilityOf(context, hits),
    context: { key: 'overview.hitRateCount', params: { count: hits, value: formatCount(hits, locale) } },
    delta: context.comparable && prev
      ? kpiDelta(context, 'points', ratio, prev.hit_requests / prev.total_requests, 'higher-better', { deadBand: DELTA_DEADBAND.hitRatePoints })
      : null,
    mark: answered > 0 ? { kind: 'share', ratio: hits / answered } : null,
    notice: noticeOf(context, hits <= 0),
  })
}

function servedTile(context: BandContext): KpiTile {
  const { period, prev, locale } = context
  if (!period) return placeholder('served', UNAVAILABLE_REASON)
  return tile('served', {
    value: formatBytes(period.bytes_served, locale),
    availability: availabilityOf(context, period.bytes_served),
    context: context.empty ? null
      : { key: 'overview.servedRequests', params: { count: period.total_requests, value: formatCount(period.total_requests, locale) } },
    delta: context.comparable && prev ? kpiDelta(context, 'relative', period.bytes_served, prev.bytes_served, 'neutral') : null,
    notice: noticeOf(context),
  })
}

function originTile(context: BandContext): KpiTile {
  const { period, prev, locale } = context
  if (!period) return placeholder('origin', UNAVAILABLE_REASON)
  if (!context.scope.measured) return placeholder('origin', { key: 'overview.originNotCollected' }, { notice: noticeOf(context) })
  // The fetch count stays in every state: background fetches happen without client requests.
  return tile('origin', {
    value: formatBytes(period.upstream_bytes, locale),
    availability: availabilityOf(context, period.upstream_bytes),
    context: { key: 'overview.originRequestsTotal', params: { count: period.upstream_requests, value: formatCount(period.upstream_requests, locale) } },
    delta: context.originComparable && prev ? kpiDelta(context, 'relative', period.upstream_bytes, prev.upstream_bytes, 'neutral') : null,
    mark: meteredSpark(context, 'fetched', bucket => bucket.bytesUpstream),
    notice: noticeOf(context),
  })
}

function latencyTile(context: BandContext): KpiTile {
  const { period, prev, locale } = context
  if (!period) return placeholder('latency', UNAVAILABLE_REASON)
  if (context.empty) return placeholder('latency', EMPTY_REASON, { notice: 'empty-period' })
  const current = latencyComparison(period)
  const hitContext: TextRef | null = period.hit_requests <= 0 ? NO_HITS
    : current.hitMs !== null ? { key: 'overview.hitTimeContext', params: { latency: formatLatency(current.hitMs, locale) } }
    : null
  // No fetch in the period: the reason names it, the context still states the hit time.
  if (current.missMs === null) {
    return placeholder('latency', { key: 'overview.originByUpstreamEmpty' }, { context: hitContext, notice: noticeOf(context) })
  }
  const previous = latencyComparison(prev)
  const samplesSuffice = current.missSamples >= MIN_RATE_SAMPLES && previous.missSamples >= MIN_RATE_SAMPLES
  return tile('latency', {
    value: formatLatency(current.missMs, locale),
    availability: availabilityOf(context, current.missMs),
    context: hitContext,
    delta: context.comparable && samplesSuffice
      ? kpiDelta(context, 'relative', current.missMs, previous.missMs, 'lower-better', { deadBand: DELTA_DEADBAND.latencyPercent })
      : null,
    notice: noticeOf(context),
  })
}

function timeSavedTile(context: BandContext): KpiTile {
  const { period, prev, locale } = context
  if (!period) return placeholder('time-saved', UNAVAILABLE_REASON)
  if (context.empty) return placeholder('time-saved', EMPTY_REASON, { notice: 'empty-period' })
  const current = latencyComparison(period)
  // R-KPI-5: the one tile-specific reason, visible as the context line.
  if (!current.sufficient) return placeholder('time-saved', null, { context: { key: 'overview.timeSavedInsufficient' }, notice: noticeOf(context) })
  const saved = timeSavedMs(period)
  if (saved === null) return placeholder('time-saved', null, { context: { key: 'overview.timeSavedNoGap' }, notice: noticeOf(context) })
  const gap = (current.missMs ?? 0) - (current.hitMs ?? 0)
  return tile('time-saved', {
    value: formatDuration(saved, { estimate: true }),
    availability: availabilityOf(context, saved),
    context: { key: 'overview.timeSavedBasis', params: { gap: formatLatency(gap, locale) } },
    // timeSavedMs(prev) is null unless both latency sides of prev have 20 samples (R-ENC-22).
    delta: context.comparable ? kpiDelta(context, 'relative', saved, timeSavedMs(prev), 'neutral') : null,
    notice: noticeOf(context),
  })
}

function errorsTile(context: BandContext): KpiTile {
  const { period, prev, locale } = context
  if (!period) return placeholder('errors', UNAVAILABLE_REASON)
  const { errors, total_requests: requests } = period
  const count = formatKpiCount(errors, locale)
  const rate = requests > 0 ? errors / requests : null
  const prevRate = prev && prev.total_requests > 0 ? prev.errors / prev.total_requests : null
  return tile('errors', {
    value: count.text,
    fullValue: count.full,
    availability: availabilityOf(context, errors),
    context: context.empty || rate === null ? null
      : requests < MIN_RATE_SAMPLES ? { key: 'overview.errorsSmallSample', params: { count: requests, value: formatCount(requests, locale) } }
      : { key: 'overview.errorRate', params: { percent: formatPercent(rate, 1) } },
    // R-ENC-28: a property of the selected range; it never changes the status label.
    // It has no B2 item on purpose: B2 lists current problems while the tiles
    // describe the selected period, so a toned failures tile mirrors nothing.
    tone: failureTier(errors, requests),
    // R-ENC-21: the count moves, but the tone follows the failure-rate move in points.
    delta: context.comparable && prev && rate !== null && prevRate !== null
      ? kpiDelta(context, 'count', errors, prev.errors, 'lower-better', {
        deadBand: DELTA_DEADBAND.failureRatePoints, toneChange: (rate - prevRate) * 100,
      })
      : null,
    notice: noticeOf(context),
  })
}

function cacheUsageTile(input: KpiBandInput, locale: string): KpiTile {
  const cache = input.runtime?.cache
  if (!cache) return placeholder('cache-usage', { key: 'overview.resourcesUnavailable' })
  // Bytes are known with the objects; the package count may lag (reconcileCacheInventory).
  if (cache.entries === null) return placeholder('cache-usage', { key: 'overview.cacheInventoryUnavailable' })
  const quota = cache.quota_bytes ?? 0
  if (quota <= 0) {
    return tile('cache-usage', {
      value: formatBytes(cache.logical_bytes, locale),
      availability: cache.logical_bytes === 0 ? 'zero' : 'measured',
      context: { key: cache.storage_type === 's3' ? 'overview.s3NoQuotaShort' : 'overview.noQuotaShort' },
    })
  }
  const ratio = cache.logical_bytes / quota
  const lru = lruThresholdInForce(input.overview?.cache_lru_threshold_percent)
  // R-KPI-6: toned exactly when the Attention cache item exists.
  const tone = input.problems
    ? (input.problems.some(problem => problem.code === 'cache') ? 'warning' : null)
    : cacheCapacityTone(ratio * 100, input.overview?.cache_lru_threshold_percent)
  return tile('cache-usage', {
    value: formatPercent(ratio, 0),
    availability: cache.logical_bytes === 0 ? 'zero' : 'measured',
    context: `${formatBytes(cache.logical_bytes, locale)}${NBSP}/${NBSP}${formatBytes(quota, locale)}`,
    tone,
    mark: { kind: 'meter', ratio: Math.min(1, Math.max(0, ratio)), tick: lru / 100, warnAbove: (lru + CACHE_ATTENTION_MARGIN) / 100, tone },
  })
}

/**
 * R-KPI-1 to R-KPI-8: the eight tiles in brief order from the dashboard
 * payloads. Rendered by
 * overview/KpiBand.tsx. A missing `overview` makes every period tile a
 * placeholder with the statisticsUnavailable reason; the view shows its own
 * error row (R-KPI-8) and skeletons while loading.
 */
export function buildKpiBand(input: KpiBandInput): KpiTile[] {
  const overview = input.overview
  const period = overview?.window
  const prev = overview?.prev ?? undefined
  const range = overview?.range.key
  const scope = dataScope(overview)
  const partial = scope.dataSince !== null
  const comparable = Boolean(period && prev && range && range !== 'all' && !partial
    && period.total_requests >= MIN_RATE_SAMPLES && prev.total_requests >= MIN_RATE_SAMPLES)
  const locale = input.locale ?? 'en'
  const context: BandContext = {
    period, prev, range, scope, partial, comparable,
    originComparable: comparable && scope.prevMetered,
    empty: period?.total_requests === 0,
    buckets: input.sparkBuckets ?? [],
    locale,
  }
  const tiles: Record<KpiTileId, KpiTile> = {
    cache: savedTile(context),
    'hit-rate': hitRateTile(context),
    served: servedTile(context),
    origin: originTile(context),
    latency: latencyTile(context),
    'time-saved': timeSavedTile(context),
    errors: errorsTile(context),
    'cache-usage': cacheUsageTile(input, locale),
  }
  return KPI_ORDER.map(id => tiles[id])
}
