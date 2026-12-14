import type { ReactNode } from 'react'

import { Skeleton } from '@/components/ui/skeleton'
import { NBSP, splitValue } from '@/lib/numberFormat'

/**
 * One Runtime readout (spec §6 "Runtime (B8)"): key 12/18 muted above the
 * value 13/20 ink; `value` null draws a skeleton while its read is pending.
 */
export function Readout({ label, value, title, mono, testId, tone }: {
  label: string
  value: ReactNode | null
  title?: string
  mono?: boolean
  testId?: string
  tone?: 'warning' | null
}) {
  return (
    <div className="rs-rt-i" title={title} data-testid={testId} data-tone={tone ?? undefined}>
      <dt className="rs-rt-k">{label}</dt>
      <dd className={mono ? 'rs-rt-v rs-mono' : 'rs-rt-v'}>
        {value ?? <Skeleton className="rs-rt-skeleton" />}
      </dd>
    </div>
  )
}

/** A formatted figure with its unit muted (`35.3` `MB`); plain text stays as is. */
export function Figure({ text }: { text: string }) {
  const parts = splitValue(text)
  if (!parts.unit) return <>{text}</>
  return (
    <>
      {parts.prefix}{parts.figure}
      <span className="rs-rt-u">{parts.attached ? parts.unit : `${NBSP}${parts.unit}`}</span>
    </>
  )
}
