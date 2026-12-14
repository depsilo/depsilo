/**
 * The Admin number, duration and time formats (design brief R-ENC-1 to
 * R-ENC-24). Every figure the Overview shows goes through one function here,
 * so one format changes in one place. Numbers use grouping in both locales
 * (`48,205`); words that need translation (duration units, ages) come back as
 * a TextRef for the caller to translate. No component formats a number inline.
 *
 * `lib/utils.ts` keeps its older `formatBytes`, `formatBps` and
 * `formatLatency` until the views switch over (their e2e byte and latency
 * strings change in that step); see the API notes for the mapping.
 */
import type { Text, TextRef } from './textRef'

/** R-ENC-17: the one glyph for "cannot be computed or not reported", never zero. */
export const PLACEHOLDER = '—'

/** R-ENC-24: a number and its unit are joined by a no-break space. */
export const NBSP = '\u00A0'

/** R-ENC-3: a standalone KPI count compacts from here, with the full value in `title`. */
export const KPI_COMPACT_FROM = 100_000

/** R-ENC-3: y-axis tick labels compact once the axis top reaches this. */
export const AXIS_COMPACT_FROM = 10_000

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

const groupers = new Map<string, Intl.NumberFormat>()

/** An integer with grouping separators; -0 reads as 0. */
function group(value: number, locale: string): string {
  let formatter = groupers.get(locale)
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, { maximumFractionDigits: 0, useGrouping: true })
    groupers.set(locale, formatter)
  }
  return formatter.format(Math.round(value) || 0)
}

/** R-ENC-2: an integer count with grouping; never decimals, never compact. */
export function formatCount(value: number | null | undefined, locale = 'en'): string {
  return isNumber(value) ? group(value, locale) : PLACEHOLDER
}

/** Three significant digits for a value already scaled to 1 ≤ x < 1,000. */
function threeSignificant(scaled: number): string {
  const two = scaled.toFixed(2)
  if (Number(two) < 10) return two
  const one = scaled.toFixed(1)
  return Number(one) < 100 ? one : scaled.toFixed(0)
}

/**
 * R-ENC-3: `K` and `M` in both locales (OWNER Q18). The `value` style keeps
 * three significant digits (`482K`, `1.31M`) for a standalone KPI value; the
 * `axis` style trims to at most one decimal (`10K`, `7.5K`, `1.5M`). Below
 * 1,000 the count is returned in full. The unit is chosen after rounding, so
 * 999,999 reads `1.00M`.
 */
export function formatCompactCount(value: number | null | undefined, locale = 'en', style: 'value' | 'axis' = 'value'): string {
  if (!isNumber(value)) return PLACEHOLDER
  const sign = value < 0 ? '-' : ''
  const abs = Math.abs(value)
  if (abs < 999.5) return formatCount(value, locale)
  const render = (scaled: number) => (style === 'axis' ? String(Number(scaled.toFixed(1))) : threeSignificant(scaled))
  const thousands = render(abs / 1e3)
  if (Number(thousands) < 1000) return `${sign}${thousands}K`
  const millions = render(abs / 1e6)
  if (Number(millions) < 1000) return `${sign}${millions}M`
  return `${sign}${group(abs / 1e6, locale)}M`
}

/** R-ENC-3, R-MOD-5: a KPI count, compact from 100,000; `full` is for `title` and the accessible name. */
export function formatKpiCount(value: number | null | undefined, locale = 'en'): { text: string; full: string | null } {
  if (!isNumber(value)) return { text: PLACEHOLDER, full: null }
  if (Math.abs(value) < KPI_COMPACT_FROM) return { text: formatCount(value, locale), full: null }
  return { text: formatCompactCount(value, locale), full: formatCount(value, locale) }
}

/** R-ENC-4: requests per minute: `0`, `<0.1`, one decimal below 10 (`0.4`), an integer from 10 (`61`). */
export function formatRate(perMinute: number | null | undefined, locale = 'en'): string {
  if (!isNumber(perMinute) || perMinute < 0) return PLACEHOLDER
  if (perMinute === 0) return '0'
  if (perMinute < 0.1) return '<0.1'
  const oneDecimal = Math.round(perMinute * 10) / 10
  return oneDecimal < 10 ? oneDecimal.toFixed(1) : group(perMinute, locale)
}

/**
 * R-ENC-5: a ratio as a percentage. Exactly 0 and 1 read `0%` and `100%`;
 * a value inside the first or last step reads `<0.1%` / `>99.9%` (`<1%` /
 * `>99%` at 0 digits) rather than rounding to a false 0 or 100; above 100 it
 * reads as computed (`240.5%`). `%` attaches with no space.
 */
export function formatPercent(ratio: number | null | undefined, digits: 0 | 1 = 1): string {
  if (!isNumber(ratio)) return PLACEHOLDER
  const percent = ratio * 100
  if (percent === 0) return '0%'
  if (percent === 100) return '100%'
  const step = digits === 0 ? 1 : 0.1
  if (percent > 0 && percent < step) return digits === 0 ? '<1%' : '<0.1%'
  if (percent > 100 - step && percent < 100) return digits === 0 ? '>99%' : '>99.9%'
  return `${percent.toFixed(digits)}%`
}

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'] as const

/**
 * R-ENC-8: base 1,024. Bytes as an integer; other units one decimal below 100
 * and a grouped integer from 100 (`11.6 KB`, `310 MB`, `1,000 GB`). The unit
 * is chosen after rounding, so 1,023.96 GB reads `1.0 TB`.
 */
export function formatBytes(bytes: number | null | undefined, locale = 'en'): string {
  if (!isNumber(bytes) || bytes < 0) return PLACEHOLDER
  let index = 0
  let value = bytes
  for (;;) {
    const oneDecimal = Math.round(value * 10) / 10
    const whole = index === 0 || oneDecimal >= 100
    const rounded = whole ? Math.round(value) : oneDecimal
    if (rounded >= 1024 && index < BYTE_UNITS.length - 1) {
      value /= 1024
      index += 1
      continue
    }
    return `${whole ? group(rounded, locale) : rounded.toFixed(1)}${NBSP}${BYTE_UNITS[index]}`
  }
}

/** R-ENC-9: a byte rate (`412 KB/s`, `0 B/s`). */
export function formatBps(bytesPerSecond: number | null | undefined, locale = 'en'): string {
  const bytes = formatBytes(bytesPerSecond, locale)
  return bytes === PLACEHOLDER ? bytes : `${bytes}/s`
}

/**
 * R-ENC-10: one latency value (KPI values, recent rows, tooltips): `<1 ms`
 * below 0.5 ms, an integer below a second, `1.34 s`, `30.0 s`, `1.2 min`, and
 * whole minutes from 10. The unit is chosen after rounding (59,999 → `1.0 min`).
 */
export function formatLatency(ms: number | null | undefined, locale = 'en'): string {
  if (!isNumber(ms) || ms < 0) return PLACEHOLDER
  if (ms < 0.5) return `<1${NBSP}ms`
  if (Math.round(ms) < 1000) return `${Math.round(ms)}${NBSP}ms`
  const twoDecimals = Math.round(ms / 10) / 100
  if (twoDecimals < 10) return `${twoDecimals.toFixed(2)}${NBSP}s`
  const oneDecimal = Math.round(ms / 100) / 10
  if (oneDecimal < 60) return `${oneDecimal.toFixed(1)}${NBSP}s`
  const minutes = Math.round(ms / 6000) / 10
  if (minutes < 10) return `${minutes.toFixed(1)}${NBSP}min`
  return `${group(ms / 60_000, locale)}${NBSP}min`
}

/**
 * R-ENC-11: latency in a column (fleet probe number, Fetches by upstream,
 * Ecosystems): integer ms with grouping, the unit once in the header or
 * legend, never seconds. A sub-millisecond average reads `<1`.
 */
export function formatMsColumn(ms: number | null | undefined, locale = 'en'): string {
  if (!isNumber(ms) || ms < 0) return PLACEHOLDER
  if (ms > 0 && ms < 0.5) return '<1'
  return group(ms, locale)
}

const DURATION_UNITS = [
  { key: 'overview.durationSeconds', seconds: 1, next: 60 },
  { key: 'overview.durationMinutes', seconds: 60, next: 60 },
  { key: 'overview.durationHours', seconds: 3_600, next: 24 },
  { key: 'overview.durationDays', seconds: 86_400, next: Infinity },
] as const

/** One decimal below 10, an integer from 10 (R-ENC-12). */
function durationFigure(scaled: number): string {
  const oneDecimal = Math.round(scaled * 10) / 10
  return oneDecimal < 10 ? oneDecimal.toFixed(1) : String(Math.round(scaled))
}

/**
 * R-ENC-12: a duration in one unit, the largest that keeps the value at least
 * 1 (s, min, h, d), rolled up when rounding reaches the next unit (59.6 s →
 * `1.0 min`). An estimate carries `≈` with no space (`≈4.9 h`). Returns the
 * existing `overview.duration*` key with the figure as `value`.
 */
export function formatDuration(ms: number | null | undefined, { estimate = false }: { estimate?: boolean } = {}): Text {
  if (!isNumber(ms) || ms < 0) return PLACEHOLDER
  const prefix = estimate ? '≈' : ''
  const seconds = ms / 1000
  if (seconds === 0) return { key: DURATION_UNITS[0].key, params: { value: `${prefix}0` } }
  let index = DURATION_UNITS.length - 1
  while (index > 0 && seconds / DURATION_UNITS[index].seconds < 1) index -= 1
  let figure = durationFigure(seconds / DURATION_UNITS[index].seconds)
  if (Number(figure) >= DURATION_UNITS[index].next) {
    index += 1
    figure = durationFigure(seconds / DURATION_UNITS[index].seconds)
  }
  return { key: DURATION_UNITS[index].key, params: { value: `${prefix}${figure}` } }
}

/**
 * R-ENC-13: uptime in two integer units (`12 天 4 小时`, `3h 12m`), and
 * `<1 分钟` / `<1m` below a minute instead of a false zero. Uses the
 * existing `now.uptime*` keys.
 */
export function formatUptime(seconds: number | null | undefined): Text {
  if (!isNumber(seconds) || seconds < 0) return PLACEHOLDER
  if (seconds < 60) return { key: 'now.uptimeMin', params: { minutes: '<1' } }
  const days = Math.floor(seconds / 86_400)
  const hours = Math.floor((seconds % 86_400) / 3_600)
  if (days > 0) return { key: 'now.uptimeDH', params: { days, hours } }
  const minutes = Math.floor((seconds % 3_600) / 60)
  if (hours > 0) return { key: 'now.uptimeHM', params: { hours, minutes } }
  return { key: 'now.uptimeMin', params: { minutes } }
}

type Instant = string | number | Date | null | undefined

/** Milliseconds since the epoch, or null for a missing or unparsable instant. */
function toMillis(at: Instant): number | null {
  if (at === null || at === undefined || at === '') return null
  const time = at instanceof Date ? at.getTime() : typeof at === 'number' ? at : Date.parse(at)
  return Number.isFinite(time) ? time : null
}

const pad = (value: number) => String(value).padStart(2, '0')

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
}

/** `12/12` this year, `2025/12/12` another year (local time). */
function dayLabel(date: Date, now: Date): string {
  const day = `${date.getMonth() + 1}/${date.getDate()}`
  return date.getFullYear() === now.getFullYear() ? day : `${date.getFullYear()}/${day}`
}

/**
 * R-ENC-14: the clock time of an event (recent rows, tooltip spans, 更新于):
 * `15:42:17` today, `12/12 11:46` another day, `2025/12/12` another year.
 * Render it in `<time dateTime>` with the ISO instant in `title`.
 */
export function formatClock(at: Instant, nowMs: number = Date.now()): string {
  const time = toMillis(at)
  if (time === null) return PLACEHOLDER
  const date = new Date(time)
  const now = new Date(nowMs)
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`
  if (sameDay(date, now)) return `${clock}:${pad(date.getSeconds())}`
  if (date.getFullYear() === now.getFullYear()) return `${dayLabel(date, now)} ${clock}`
  return dayLabel(date, now)
}

/** R-ENC-16: an anchor (data start, incident start, process start): absolute, no seconds (`12/12 11:40`). */
export function formatAnchor(at: Instant, nowMs: number = Date.now()): string {
  const time = toMillis(at)
  if (time === null) return PLACEHOLDER
  const date = new Date(time)
  return `${dayLabel(date, new Date(nowMs))} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** The UTC calendar date of an instant, as the all-time scope names it (`2025/7/1` in zh). */
export function formatUtcDate(at: Instant, locale = 'en'): string {
  const time = toMillis(at)
  return time === null ? PLACEHOLDER : new Date(time).toLocaleDateString(locale, { timeZone: 'UTC' })
}

/**
 * R-ENC-15: freshness as an age (last activity, last scan, snapshot age,
 * protection last success): just now below 60 s, then minutes, hours, and
 * days below 30 days, older a date. Uses the existing `now.*Ago` keys; put
 * the absolute time in `title` and re-render on the page's refresh tick.
 */
export function formatAge(secondsAgo: number | null | undefined, nowMs: number = Date.now()): Text {
  if (!isNumber(secondsAgo)) return PLACEHOLDER
  const seconds = Math.max(0, secondsAgo)
  if (seconds < 60) return { key: 'now.justNow' }
  if (seconds < 3_600) return { key: 'now.minutesAgo', params: { count: Math.floor(seconds / 60) } }
  if (seconds < 86_400) return { key: 'now.hoursAgo', params: { count: Math.floor(seconds / 3_600) } }
  if (seconds < 30 * 86_400) return { key: 'now.daysAgo', params: { count: Math.floor(seconds / 86_400) } }
  return dayLabel(new Date(nowMs - seconds * 1000), new Date(nowMs))
}

/**
 * R-ENC-15's steps without "ago", for a sentence that states the age itself
 * (包规则快照已过期（3 小时未更新）, `stale (3 h old)`): `<1` minute below 60 s,
 * then whole minutes, hours and days, floored like formatAge. Uses the
 * `overview.duration*` keys with the figure as `value`.
 */
export function formatElapsed(seconds: number | null | undefined, locale = 'en'): Text {
  if (!isNumber(seconds) || seconds < 0) return PLACEHOLDER
  if (seconds < 60) return { key: 'overview.durationMinutes', params: { value: '<1' } }
  if (seconds < 3_600) return { key: 'overview.durationMinutes', params: { value: group(Math.floor(seconds / 60), locale) } }
  if (seconds < 86_400) return { key: 'overview.durationHours', params: { value: group(Math.floor(seconds / 3_600), locale) } }
  return { key: 'overview.durationDays', params: { value: group(Math.floor(seconds / 86_400), locale) } }
}

/** R-ENC-15 for an instant: its age relative to `nowMs`; a future instant reads as just now. */
export function formatAgo(at: Instant, nowMs: number = Date.now()): Text {
  const time = toMillis(at)
  return time === null ? PLACEHOLDER : formatAge((nowMs - time) / 1000, nowMs)
}

/** R-ENC-20: how a change is stated. */
export type DeltaForm = 'relative' | 'points' | 'count'

/** R-ENC-21: which direction is good. Snapshots have no delta at all. */
export type DeltaIntent = 'neutral' | 'higher-better' | 'lower-better'

export type DeltaTone = 'good' | 'bad' | 'neutral'

export interface Delta {
  direction: 'up' | 'down' | 'flat'
  /** Arrow and magnitude (`↑12%`, `↑×12`, `↓0.4 pp`, `↑1,670`); empty when flat, where the view shows 持平 / Flat (`overview.deltaFlat`). */
  text: string
  /** The magnitude alone, for the accessible sentence (`12%`, `×12`, `0.4`, `1,670`). */
  value: string
  /** The signed change in the form's unit: percent, percentage points, or a count. */
  change: number
  /** Good or bad only outside the dead band and for a non-neutral intent; flat is neutral. */
  tone: DeltaTone
  /**
   * The accessible sentence and `title` (较前 24 小时上升 8%). The caller adds
   * the `range` parameter, e.g. `{ key: 'overview.prevRange.24h' }`.
   */
  sentence: TextRef
}

export interface DeltaOptions {
  /** A move smaller than this, in the tone basis unit, keeps the neutral tone (R-ENC-21, OWNER Q15). */
  deadBand?: number
  /**
   * The signed change the tone is judged on when it is not the displayed one:
   * a failure-count delta is coloured by the failure-rate move in points. When
   * the two disagree in direction the tone stays neutral.
   */
  toneChange?: number
  locale?: string
}

/** R-ENC-20: from +1,000% (as shown, after rounding) a relative change reads as a multiplier (`↑×12`). */
const MULTIPLIER_FROM_PERCENT = 1000

/**
 * R-ENC-20: the magnitude as it is shown, rounded half up once: an integer
 * percent, points to one decimal, a whole count. Flat, the dead-band tone and
 * the multiplier are judged on this value, so two deltas that read the same
 * never differ in colour, and a half-way change (0.95 pp, stored as 0.9499…)
 * reads `1.0 pp` rather than rounding down by its binary value. Zero is flat:
 * below 0.5%, below 0.05 pp, or no count change.
 */
function shownMagnitude(form: DeltaForm, change: number): number {
  const magnitude = Math.abs(change)
  return form === 'points'
    ? Math.round(Number((magnitude * 10).toPrecision(12))) / 10
    : Math.round(magnitude)
}

const SENTENCE_KEYS: Record<DeltaForm, { up: string; down: string }> = {
  relative: { up: 'overview.deltaUp', down: 'overview.deltaDown' },
  points: { up: 'overview.deltaPointsUp', down: 'overview.deltaPointsDown' },
  count: { up: 'overview.deltaCountUp', down: 'overview.deltaCountDown' },
}

/**
 * R-ENC-20 to R-ENC-23: the one delta formatter. `relative` compares two
 * magnitudes (bytes, durations, latency) as an integer percent; `points`
 * compares two ratios (0..1) in percentage points with one decimal; `count`
 * states the absolute difference. Flat, tone and the multiplier follow the
 * magnitude as shown (shownMagnitude). Returns null when there is no
 * comparable baseline (a missing value, or a relative change from zero);
 * whether a delta should be shown at all (R-ENC-22) is the caller's gate.
 */
export function formatDelta(
  form: DeltaForm,
  current: number | null | undefined,
  previous: number | null | undefined,
  intent: DeltaIntent,
  options: DeltaOptions = {},
): Delta | null {
  if (!isNumber(current) || !isNumber(previous)) return null
  const locale = options.locale ?? 'en'
  let change: number
  if (form === 'relative') {
    if (previous <= 0 || current < 0) return null
    change = ((current - previous) / previous) * 100
  } else if (form === 'points') {
    change = (current - previous) * 100
  } else {
    change = Math.round(current) - Math.round(previous)
  }
  // Strip float noise, so a change exactly at a threshold (0.05 pp, 0.5%) is judged as written.
  change = Number(change.toPrecision(12))
  const shown = shownMagnitude(form, change)
  if (shown === 0) {
    return { direction: 'flat', text: '', value: '', change, tone: 'neutral', sentence: { key: 'overview.deltaFlatSr' } }
  }
  const direction = change > 0 ? 'up' : 'down'
  const value = form === 'points' ? shown.toFixed(1)
    : form === 'count' ? formatCount(shown, locale)
    : direction === 'up' && shown >= MULTIPLIER_FROM_PERCENT ? `×${formatCount(current / previous, locale)}`
    : `${shown}%`
  const arrow = direction === 'up' ? '↑' : '↓'
  const text = `${arrow}${value}${form === 'points' ? `${NBSP}pp` : ''}`
  const sentence: TextRef = {
    key: SENTENCE_KEYS[form][direction],
    params: form === 'count' ? { value, count: shown } : { value },
  }
  const signedShown = direction === 'up' ? shown : -shown
  return { direction, text, value, change, tone: deltaTone(signedShown, intent, options), sentence }
}

/**
 * R-ENC-21: direction x intent, neutral inside the dead band. `shown` is the
 * signed magnitude as displayed; a `toneChange` basis (the failure-rate move
 * behind a count delta) is not displayed, so it is judged as computed.
 */
function deltaTone(shown: number, intent: DeltaIntent, { deadBand = 0, toneChange }: DeltaOptions): DeltaTone {
  if (intent === 'neutral') return 'neutral'
  const basis = toneChange === undefined ? shown : Number(toneChange.toPrecision(12))
  if (!Number.isFinite(basis) || Math.abs(basis) < deadBand || basis === 0) return 'neutral'
  if (Math.sign(basis) !== Math.sign(shown)) return 'neutral'
  return (intent === 'higher-better') === basis > 0 ? 'good' : 'bad'
}

export interface ValueParts {
  /** `≈`, `<` or `>`, set before the figure with no space. */
  prefix: string
  figure: string
  unit: string
  /** True when the unit attaches with no space (`%`, `K`, `M`). */
  attached: boolean
}

const VALUE_PATTERN = /^([≈<>])?([-−+]?\d[\d.,]*)(\s*)(.*)$/u

/**
 * Splits a formatted value into its parts for the KPI anatomy (R-KPI-2: the
 * unit is set smaller after a no-break space, `%` attached): `38.0 GB`,
 * `>99.9%`, `≈4.9 小时`, `1.31M`. A count fraction keeps its denominator in
 * the unit style, as `splitUnit` does today (R-ENC-7): `0 / 1` is figure `0`
 * and unit `/ 1`. A placeholder is all figure.
 */
export function splitValue(text: string): ValueParts {
  const match = VALUE_PATTERN.exec(text)
  if (!match) return { prefix: '', figure: text, unit: '', attached: false }
  const [, prefix = '', figure, space, unit] = match
  return { prefix, figure, unit, attached: unit !== '' && space === '' }
}
