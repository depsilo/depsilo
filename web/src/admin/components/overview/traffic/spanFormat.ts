import type { TFunction } from 'i18next'

import type { DashboardRange } from '@/lib/adminApi.types'
import type { ActivityBucket } from '@/lib/overviewCockpit'

type Span = Pick<ActivityBucket, 'end'> & { start: number; dataStart?: number }

export interface SpanFormat {
  /** The x-axis tick label of a column: a clock time at 1 h and 24 h, a day otherwise. */
  tick: (bucket: Pick<ActivityBucket, 'start'>, range: DashboardRange) => string
  /** "11/10 12:00–15:00"; a span from one midnight to another is named by its days. */
  span: (bucket: Span) => string
  /** "10:00–10:30" when the span lies within one day, else the full span. */
  short: (bucket: Span) => string
}

/**
 * Column and span labels in local time, or in UTC for day-grained series
 * whose buckets are UTC days (isUtcDaySeries). Shared by
 * ActivityChart, ActivityPeaks and the table view so they agree.
 */
export function spanFormat(locale: string, utc = false): SpanFormat {
  const timeZone = utc ? 'UTC' : undefined
  const day = new Intl.DateTimeFormat(locale, { month: 'numeric', day: 'numeric', timeZone })
  const clock = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone })
  const atMidnight = (date: Date) => utc
    ? date.getUTCHours() === 0 && date.getUTCMinutes() === 0 && date.getUTCSeconds() === 0
    : date.getHours() === 0 && date.getMinutes() === 0 && date.getSeconds() === 0
  const span = (bucket: Span) => {
    const from = bucket.dataStart ?? bucket.start
    const start = new Date(from * 1000)
    const end = new Date(bucket.end * 1000)
    const lastDay = new Date(bucket.end * 1000 - 1)
    if (atMidnight(start) && atMidnight(end) && bucket.end - from >= 86400) {
      return day.format(start) === day.format(lastDay) ? day.format(start) : `${day.format(start)}–${day.format(lastDay)}`
    }
    const sameDay = day.format(start) === day.format(lastDay)
    return `${day.format(start)} ${clock.format(start)}–${sameDay ? '' : `${day.format(end)} `}${clock.format(end)}`
  }
  return {
    tick: (bucket, range) => (range === '1h' || range === '24h' ? clock : day).format(new Date(bucket.start * 1000)),
    span,
    short: bucket => {
      const from = bucket.dataStart ?? bucket.start
      const start = new Date(from * 1000)
      const lastDay = new Date(bucket.end * 1000 - 1)
      if (bucket.end - from < 86400 && day.format(start) === day.format(lastDay)) {
        return `${clock.format(start)}–${clock.format(new Date(bucket.end * 1000))}`
      }
      return span(bucket)
    },
  }
}

/** The column width in words (`30 分钟`, `2 小时`, `1 天`) for the chip and the chart label. */
export function spanLabel(seconds: number, t: TFunction): string {
  if (seconds >= 86400) return t('overview.spanDays', { count: seconds / 86400 })
  if (seconds >= 3600) return t('overview.spanHours', { count: seconds / 3600 })
  return t('overview.spanMinutes', { count: Math.max(1, Math.round(seconds / 60)) })
}
