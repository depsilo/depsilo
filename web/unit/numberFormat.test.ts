import type { TFunction } from 'i18next'
import { describe, expect, it } from 'vitest'

import {
  formatAge,
  formatAgo,
  formatAnchor,
  formatBps,
  formatBytes,
  formatClock,
  formatCompactCount,
  formatCount,
  formatDelta,
  formatDuration,
  formatElapsed,
  formatKpiCount,
  formatLatency,
  formatMsColumn,
  formatPercent,
  formatRate,
  formatUptime,
  formatUtcDate,
  NBSP,
  PLACEHOLDER,
  splitValue,
} from '../src/lib/numberFormat'
import { resolveText } from '../src/lib/textRef'

/** Expected strings are written with plain spaces; the formatters use a no-break space. */
const nb = (text: string) => text.replaceAll(' ', NBSP)

/** A stub t that shows the key and its interpolated params. */
const t = ((key: string, params?: Record<string, unknown>) => (
  params ? `${key}(${Object.entries(params).map(([name, value]) => `${name}=${String(value)}`).join(',')})` : key
)) as unknown as TFunction

describe('formatCount (R-ENC-2)', () => {
  it('groups integers and never shows decimals', () => {
    expect(formatCount(48205)).toBe('48,205')
    expect(formatCount(48205, 'zh-CN')).toBe('48,205')
    expect(formatCount(12.6)).toBe('13')
    expect(formatCount(0)).toBe('0')
    expect(formatCount(-0)).toBe('0')
    expect(formatCount(9_007_199_254_740_991)).toBe('9,007,199,254,740,991')
  })

  it('uses the placeholder for missing or invalid values, never zero', () => {
    for (const value of [null, undefined, Number.NaN, Number.POSITIVE_INFINITY]) expect(formatCount(value)).toBe(PLACEHOLDER)
    expect(PLACEHOLDER).toBe('—')
  })
})

describe('formatCompactCount and formatKpiCount (R-ENC-3)', () => {
  it('keeps three significant digits for a KPI value and rolls over after rounding', () => {
    expect(formatCompactCount(999)).toBe('999')
    expect(formatCompactCount(482_000)).toBe('482K')
    expect(formatCompactCount(1_310_000)).toBe('1.31M')
    expect(formatCompactCount(9_996)).toBe('10.0K')
    expect(formatCompactCount(999_999)).toBe('1.00M')
    expect(formatCompactCount(4_820_000_000)).toBe('4,820M')
  })

  it('uses K and M in both locales and trims axis labels', () => {
    expect(formatCompactCount(482_000, 'zh-CN')).toBe('482K')
    expect(formatCompactCount(10_000, 'en', 'axis')).toBe('10K')
    expect(formatCompactCount(7_500, 'en', 'axis')).toBe('7.5K')
    expect(formatCompactCount(1_500_000, 'en', 'axis')).toBe('1.5M')
    expect(formatCompactCount(null)).toBe(PLACEHOLDER)
  })

  it('compacts a KPI count only from 100,000 and keeps the full value for title', () => {
    expect(formatKpiCount(99_999)).toEqual({ text: '99,999', full: null })
    expect(formatKpiCount(100_000)).toEqual({ text: '100K', full: '100,000' })
    expect(formatKpiCount(1_308_939)).toEqual({ text: '1.31M', full: '1,308,939' })
    expect(formatKpiCount(undefined)).toEqual({ text: PLACEHOLDER, full: null })
  })
})

describe('formatRate (R-ENC-4)', () => {
  it('states zero, tiny, small and large rates', () => {
    expect(formatRate(0)).toBe('0')
    expect(formatRate(0.04)).toBe('<0.1')
    expect(formatRate(0.1)).toBe('0.1')
    expect(formatRate(0.4)).toBe('0.4')
    expect(formatRate(9.94)).toBe('9.9')
    expect(formatRate(9.96)).toBe('10')
    expect(formatRate(61.4)).toBe('61')
    expect(formatRate(12_345)).toBe('12,345')
    expect(formatRate(-1)).toBe(PLACEHOLDER)
    expect(formatRate(null)).toBe(PLACEHOLDER)
  })
})

describe('formatPercent (R-ENC-5, R-ENC-6)', () => {
  it('pins zero, one and the ends at both precisions', () => {
    expect(formatPercent(0)).toBe('0%')
    expect(formatPercent(1)).toBe('100%')
    expect(formatPercent(1, 0)).toBe('100%')
    expect(formatPercent(3 / 48_205)).toBe('<0.1%')
    expect(formatPercent(0.001)).toBe('0.1%')
    expect(formatPercent(0.004, 0)).toBe('<1%')
    expect(formatPercent(0.9995)).toBe('>99.9%')
    expect(formatPercent(0.995, 0)).toBe('>99%')
    expect(formatPercent(0.999)).toBe('99.9%')
  })

  it('formats ordinary values with fixed digits and above 100% as computed', () => {
    expect(formatPercent(0.912)).toBe('91.2%')
    expect(formatPercent(0.61, 0)).toBe('61%')
    expect(formatPercent(1.02, 0)).toBe('102%')
    expect(formatPercent(2.405)).toBe('240.5%')
  })

  it('never turns a missing ratio into 0%', () => {
    expect(formatPercent(null)).toBe(PLACEHOLDER)
    expect(formatPercent(Number.NaN)).toBe(PLACEHOLDER)
    expect(formatPercent(0 / 0, 0)).toBe(PLACEHOLDER)
  })
})

describe('formatBytes and formatBps (R-ENC-8, R-ENC-9)', () => {
  it('uses base 1,024, integer bytes, one decimal below 100 and grouped integers above', () => {
    expect(formatBytes(0)).toBe(nb('0 B'))
    expect(formatBytes(187)).toBe(nb('187 B'))
    expect(formatBytes(11.6 * 1024)).toBe(nb('11.6 KB'))
    expect(formatBytes(310 * 1024 ** 2)).toBe(nb('310 MB'))
    expect(formatBytes(400 * 1024 ** 3)).toBe(nb('400 GB'))
    expect(formatBytes(1000 * 1024 ** 3)).toBe(nb('1,000 GB'))
  })

  it('chooses the unit after rounding', () => {
    expect(formatBytes(1023.96 * 1024 ** 3)).toBe(nb('1.0 TB'))
    expect(formatBytes(1023.6)).toBe(nb('1.0 KB'))
    expect(formatBytes(99.96 * 1024)).toBe(nb('100 KB'))
    expect(formatBytes(2 * 1024 ** 6)).toBe(nb('2,048 PB'))
  })

  it('appends /s for rates and refuses negative or missing input', () => {
    expect(formatBps(0)).toBe(nb('0 B/s'))
    expect(formatBps(412 * 1024)).toBe(nb('412 KB/s'))
    expect(formatBytes(-1)).toBe(PLACEHOLDER)
    expect(formatBps(undefined)).toBe(PLACEHOLDER)
  })
})

describe('formatLatency and formatMsColumn (R-ENC-10, R-ENC-11)', () => {
  it('pins every unit boundary of a single latency', () => {
    expect(formatLatency(0)).toBe(nb('<1 ms'))
    expect(formatLatency(0.4)).toBe(nb('<1 ms'))
    expect(formatLatency(0.5)).toBe(nb('1 ms'))
    expect(formatLatency(412)).toBe(nb('412 ms'))
    expect(formatLatency(999.4)).toBe(nb('999 ms'))
    expect(formatLatency(999.6)).toBe(nb('1.00 s'))
    expect(formatLatency(1340)).toBe(nb('1.34 s'))
    expect(formatLatency(9_999)).toBe(nb('10.0 s'))
    expect(formatLatency(30_000)).toBe(nb('30.0 s'))
    expect(formatLatency(59_999)).toBe(nb('1.0 min'))
    expect(formatLatency(72_000)).toBe(nb('1.2 min'))
    expect(formatLatency(600_000)).toBe(nb('10 min'))
    expect(formatLatency(null)).toBe(PLACEHOLDER)
    expect(formatLatency(-5)).toBe(PLACEHOLDER)
  })

  it('keeps columns in grouped integer milliseconds, never seconds', () => {
    expect(formatMsColumn(1870)).toBe('1,870')
    expect(formatMsColumn(115.4)).toBe('115')
    expect(formatMsColumn(0)).toBe('0')
    expect(formatMsColumn(0.2)).toBe('<1')
    expect(formatMsColumn(undefined)).toBe(PLACEHOLDER)
  })
})

describe('formatDuration (R-ENC-12) and formatUptime (R-ENC-13)', () => {
  it('uses the largest unit that keeps the value at least 1, with the estimate sign', () => {
    expect(formatDuration(4.9 * 3_600_000, { estimate: true })).toEqual({ key: 'overview.durationHours', params: { value: '≈4.9' } })
    expect(formatDuration(32 * 60_000)).toEqual({ key: 'overview.durationMinutes', params: { value: '32' } })
    expect(formatDuration(45_000)).toEqual({ key: 'overview.durationSeconds', params: { value: '45' } })
    expect(formatDuration(500)).toEqual({ key: 'overview.durationSeconds', params: { value: '0.5' } })
    expect(formatDuration(3 * 86_400_000)).toEqual({ key: 'overview.durationDays', params: { value: '3.0' } })
  })

  it('rolls up when rounding reaches the next unit and never invents a false zero', () => {
    expect(formatDuration(59_960)).toEqual({ key: 'overview.durationMinutes', params: { value: '1.0' } })
    expect(formatDuration(0)).toEqual({ key: 'overview.durationSeconds', params: { value: '0' } })
    expect(formatDuration(null)).toBe(PLACEHOLDER)
    expect(resolveText(formatDuration(4.9 * 3_600_000, { estimate: true }), t)).toBe('overview.durationHours(value=≈4.9)')
  })

  it('states uptime in two integer units and <1 below a minute', () => {
    expect(formatUptime(30)).toEqual({ key: 'now.uptimeMin', params: { minutes: '<1' } })
    expect(formatUptime(59)).toEqual({ key: 'now.uptimeMin', params: { minutes: '<1' } })
    expect(formatUptime(60)).toEqual({ key: 'now.uptimeMin', params: { minutes: 1 } })
    expect(formatUptime(3 * 3600 + 12 * 60)).toEqual({ key: 'now.uptimeHM', params: { hours: 3, minutes: 12 } })
    expect(formatUptime(12 * 86_400 + 4 * 3600 + 59)).toEqual({ key: 'now.uptimeDH', params: { days: 12, hours: 4 } })
    expect(formatUptime(undefined)).toBe(PLACEHOLDER)
  })
})

describe('clock, anchor and age (R-ENC-14 to R-ENC-16)', () => {
  // Local wall-clock instants, so the expectations hold in any time zone.
  const now = new Date(2026, 11, 13, 15, 42, 17).getTime()

  it('shows a clock today, a short date and time this year, and a date in another year', () => {
    expect(formatClock(new Date(2026, 11, 13, 9, 5, 7), now)).toBe('09:05:07')
    expect(formatClock(new Date(2026, 11, 12, 11, 46, 3).toISOString(), now)).toBe('12/12 11:46')
    expect(formatClock(new Date(2025, 11, 12, 11, 46).getTime(), now)).toBe('2025/12/12')
    expect(formatClock('not a date', now)).toBe(PLACEHOLDER)
    expect(formatClock(null, now)).toBe(PLACEHOLDER)
  })

  it('states an anchor without seconds, with the year only in another year', () => {
    expect(formatAnchor(new Date(2026, 11, 12, 11, 40, 59), now)).toBe('12/12 11:40')
    expect(formatAnchor(new Date(2025, 0, 2, 8, 5), now)).toBe('2025/1/2 08:05')
  })

  it('keeps the all-time date in UTC', () => {
    expect(formatUtcDate('2025-07-01T00:00:00Z', 'zh-CN')).toBe('2025/7/1')
    expect(formatUtcDate(undefined)).toBe(PLACEHOLDER)
  })

  it('states freshness as an age and a date past 30 days', () => {
    expect(formatAge(0, now)).toEqual({ key: 'now.justNow' })
    expect(formatAge(59, now)).toEqual({ key: 'now.justNow' })
    expect(formatAge(60, now)).toEqual({ key: 'now.minutesAgo', params: { count: 1 } })
    expect(formatAge(3 * 3600 + 5, now)).toEqual({ key: 'now.hoursAgo', params: { count: 3 } })
    expect(formatAge(29 * 86_400, now)).toEqual({ key: 'now.daysAgo', params: { count: 29 } })
    expect(formatAge(40 * 86_400, now)).toBe('11/3')
    expect(formatAge(-10, now)).toEqual({ key: 'now.justNow' })
    expect(formatAgo(new Date(now - 2 * 3_600_000).toISOString(), now)).toEqual({ key: 'now.hoursAgo', params: { count: 2 } })
    expect(formatAgo(null, now)).toBe(PLACEHOLDER)
  })

  it('states an elapsed age without "ago" in the same steps, for a sentence that says it', () => {
    expect(formatElapsed(59)).toEqual({ key: 'overview.durationMinutes', params: { value: '<1' } })
    expect(formatElapsed(60)).toEqual({ key: 'overview.durationMinutes', params: { value: '1' } })
    expect(formatElapsed(3 * 3600 + 59 * 60)).toEqual({ key: 'overview.durationHours', params: { value: '3' } })
    expect(formatElapsed(1_234 * 86_400)).toEqual({ key: 'overview.durationDays', params: { value: '1,234' } })
    expect(formatElapsed(-1)).toBe(PLACEHOLDER)
    expect(formatElapsed(Number.NaN)).toBe(PLACEHOLDER)
  })
})

describe('formatDelta (R-ENC-20 to R-ENC-23)', () => {
  it('states relative changes as integer percent, from +1,000% as a multiplier', () => {
    expect(formatDelta('relative', 92, 100, 'neutral')).toMatchObject({ direction: 'down', text: '↓8%', value: '8%', tone: 'neutral' })
    expect(formatDelta('relative', 112, 100, 'neutral')?.text).toBe('↑12%')
    expect(formatDelta('relative', 1_200, 100, 'neutral')?.text).toBe('↑×12')
    expect(formatDelta('relative', 1_099, 100, 'neutral')?.text).toBe('↑999%')
    expect(formatDelta('relative', 12, 1, 'neutral', { locale: 'en' })?.text).toBe('↑×12')
  })

  it('is flat below the flat threshold of each form', () => {
    const flat = formatDelta('relative', 100.4, 100, 'lower-better', { deadBand: 10 })
    expect(flat).toMatchObject({ direction: 'flat', text: '', tone: 'neutral', sentence: { key: 'overview.deltaFlatSr' } })
    expect(formatDelta('relative', 100.5, 100, 'neutral')?.direction).toBe('up')
    expect(formatDelta('points', 0.9124, 0.912, 'higher-better')?.direction).toBe('flat')
    expect(formatDelta('points', 0.9125, 0.912, 'higher-better')?.text).toBe(nb('↑0.1 pp'))
    expect(formatDelta('count', 3, 3, 'lower-better')?.direction).toBe('flat')
  })

  it('keeps the neutral tone inside the dead band and colours outside it by intent', () => {
    const inside = formatDelta('points', 0.912, 0.916, 'higher-better', { deadBand: 1 })
    expect(inside).toMatchObject({ direction: 'down', text: nb('↓0.4 pp'), tone: 'neutral' })
    expect(formatDelta('points', 0.877, 0.916, 'higher-better', { deadBand: 1 })?.tone).toBe('bad')
    expect(formatDelta('points', 0.93, 0.92, 'higher-better', { deadBand: 1 })?.tone).toBe('good')
    // Exactly at the dead band is outside it.
    expect(formatDelta('relative', 110, 100, 'lower-better', { deadBand: 10 })?.tone).toBe('bad')
    expect(formatDelta('relative', 109, 100, 'lower-better', { deadBand: 10 })?.tone).toBe('neutral')
    expect(formatDelta('relative', 90, 100, 'lower-better', { deadBand: 10 })?.tone).toBe('good')
  })

  it('colours a failure count by the failure-rate move and ignores a disagreeing rate', () => {
    const busy = formatDelta('count', 3, 5, 'lower-better', { deadBand: 0.1, toneChange: -0.004 })
    expect(busy).toMatchObject({ direction: 'down', text: '↓2', tone: 'neutral', sentence: { key: 'overview.deltaCountDown', params: { value: '2', count: 2 } } })
    expect(formatDelta('count', 1_675, 5, 'lower-better', { deadBand: 0.1, toneChange: 3.5 })).toMatchObject({ text: '↑1,670', tone: 'bad' })
    expect(formatDelta('count', 10, 5, 'lower-better', { deadBand: 0.1, toneChange: -0.5 })?.tone).toBe('neutral')
  })

  it('returns null without a baseline: a missing value or a relative change from zero', () => {
    expect(formatDelta('relative', 10, 0, 'neutral')).toBeNull()
    expect(formatDelta('relative', 10, null, 'neutral')).toBeNull()
    expect(formatDelta('points', undefined, 0.5, 'higher-better')).toBeNull()
    expect(formatDelta('count', 4, 0, 'lower-better')?.text).toBe('↑4')
  })

  it('names the sentence keys per form and direction', () => {
    expect(formatDelta('relative', 108, 100, 'neutral')?.sentence).toEqual({ key: 'overview.deltaUp', params: { value: '8%' } })
    expect(formatDelta('points', 0.5, 0.6, 'higher-better')?.sentence).toEqual({ key: 'overview.deltaPointsDown', params: { value: '10.0' } })
  })

  it('judges flat, tone and the multiplier on the magnitude as shown, rounded half up', () => {
    // 0.96 pp reads ↑1.0 pp, so it takes the colour of an exact 1.0 pp.
    expect(formatDelta('points', 0.9, 0.8904, 'higher-better', { deadBand: 1 })).toMatchObject({ text: nb('↑1.0 pp'), tone: 'good' })
    expect(formatDelta('points', 0.9, 0.89, 'higher-better', { deadBand: 1 })).toMatchObject({ text: nb('↑1.0 pp'), tone: 'good' })
    // A half-way magnitude rounds up, whatever its binary value (0.95 is stored as 0.9499…).
    expect(formatDelta('points', 0.9, 0.8905, 'higher-better', { deadBand: 1 })).toMatchObject({ text: nb('↑1.0 pp'), tone: 'good' })
    expect(formatDelta('points', 0.9, 0.8906, 'higher-better', { deadBand: 1 })).toMatchObject({ text: nb('↑0.9 pp'), tone: 'neutral' })
    // 9.6% reads ↑10%, so it takes the colour of an exact 10%.
    expect(formatDelta('relative', 109.6, 100, 'lower-better', { deadBand: 10 })).toMatchObject({ text: '↑10%', tone: 'bad' })
    expect(formatDelta('relative', 109.4, 100, 'lower-better', { deadBand: 10 })).toMatchObject({ text: '↑9%', tone: 'neutral' })
    // A change that rounds to 1,000% reads as a multiplier, never an ungrouped 1000%.
    expect(formatDelta('relative', 1_099.9, 100, 'neutral')?.text).toBe('↑×11')
    expect(formatDelta('relative', 1_099.4, 100, 'neutral')?.text).toBe('↑999%')
    expect(formatDelta('relative', 100.49, 100, 'neutral')?.direction).toBe('flat')
    // A tone basis that is not shown (the failure-rate move) is judged as computed.
    expect(formatDelta('count', 6, 5, 'lower-better', { deadBand: 0.1, toneChange: 0.096 })?.tone).toBe('neutral')
  })
})

describe('splitValue (R-KPI-2)', () => {
  it('splits figure, unit and prefix, with a count fraction\'s denominator as its unit', () => {
    expect(splitValue(nb('38.0 GB'))).toEqual({ prefix: '', figure: '38.0', unit: 'GB', attached: false })
    expect(splitValue('>99.9%')).toEqual({ prefix: '>', figure: '99.9', unit: '%', attached: true })
    expect(splitValue('1.31M')).toEqual({ prefix: '', figure: '1.31', unit: 'M', attached: true })
    // R-ENC-7: `0 / 1` sets `/ 1` in the unit style, as splitUnit does today.
    expect(splitValue(nb('0 / 1'))).toEqual({ prefix: '', figure: '0', unit: nb('/ 1'), attached: false })
    expect(splitValue(nb('12 / 19'))).toEqual({ prefix: '', figure: '12', unit: nb('/ 19'), attached: false })
    expect(splitValue(nb('≈4.9 小时'))).toEqual({ prefix: '≈', figure: '4.9', unit: '小时', attached: false })
    expect(splitValue(PLACEHOLDER)).toEqual({ prefix: '', figure: PLACEHOLDER, unit: '', attached: false })
  })
})

describe('both locales (R-TEST-12)', () => {
  it('groups the same way in zh and en and keeps K and M', () => {
    for (const locale of ['en', 'zh-CN']) {
      expect(formatBytes(1000 * 1024 ** 3, locale)).toBe(nb('1,000 GB'))
      expect(formatLatency(12 * 60 * 60_000, locale)).toBe(nb('720 min'))
      expect(formatRate(12_345, locale)).toBe('12,345')
      expect(formatMsColumn(1870, locale)).toBe('1,870')
      expect(formatKpiCount(1_310_000, locale)).toEqual({ text: '1.31M', full: '1,310,000' })
      expect(formatPercent(3 / 48_205)).toBe('<0.1%')
    }
  })
})
