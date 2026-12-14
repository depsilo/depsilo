import { useTranslation } from 'react-i18next'

import { MarkWord } from '@/admin/components/MarkWord'
import type { CapabilityFact } from '@/lib/adminApi.types'
import { formatTime } from '@/lib/utils'

import { capabilityCellWordKey, capabilityDataNoteKey, capabilityState, capabilityValueKey } from './securityView'

const MARK = { on: 'ok', review: 'slow', off: 'standby' } as const

/** One fact as its mark and short word, with a second line for a telling data state. */
export function CapabilityCell({ fact }: { fact: CapabilityFact }) {
  const { t } = useTranslation()
  const wordKey = capabilityCellWordKey(fact)
  const noteKey = capabilityDataNoteKey(fact)
  const state = capabilityState(fact)
  return (
    <span className="sec-cap-cell" title={fact.last_success_at ? `${t('security.capabilityLastSuccess')} ${formatTime(fact.last_success_at)}` : undefined}>
      <MarkWord kind={MARK[state]}>{wordKey ? t(wordKey) : (fact.mode ?? '—')}</MarkWord>
      {noteKey && <span className="sec-cap-note" data-tone={state === 'review' ? 'warn' : undefined}>{t(noteKey)}</span>}
    </span>
  )
}

/** The policy snapshot as one readout value: mark + word, then its data state. */
export function SnapshotValue({ fact }: { fact: CapabilityFact }) {
  const { t } = useTranslation()
  const wordKey = capabilityCellWordKey(fact)
  const dataKey = capabilityValueKey(fact.data_status)
  return (
    <span className="inline-flex items-center gap-2">
      <MarkWord kind={MARK[capabilityState(fact)]}>{wordKey ? t(wordKey) : (fact.mode ?? '—')}</MarkWord>
      {dataKey && <span className="text-muted-foreground">{t(dataKey)}</span>}
    </span>
  )
}
