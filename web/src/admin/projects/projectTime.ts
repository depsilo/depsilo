import { useTranslation } from 'react-i18next'

import { formatAgo } from '@/lib/numberFormat'
import { resolveText } from '@/lib/textRef'
import { formatTime } from '@/lib/utils'

type Translate = Parameters<typeof resolveText>[1]

/**
 * A project activity time as an age, the same in every row of a column
 * (R-ENC-15 through formatAgo): just now, then minutes, hours and days below
 * 30 days, older a date, '—' without a valid time.
 */
export function projectTimeText(value: string, nowMs: number, t: Translate): string {
  return resolveText(formatAgo(value, nowMs), t)
}

/**
 * Project activity in the UI language against the current time: `text` is
 * the age a cell shows, `title` the absolute time its tooltip carries.
 */
export function useProjectTime() {
  const { t } = useTranslation()
  return {
    text: (value: string) => projectTimeText(value, Date.now(), t),
    title: (value: string) => (value && Number.isFinite(Date.parse(value)) ? formatTime(value) : undefined),
  }
}
