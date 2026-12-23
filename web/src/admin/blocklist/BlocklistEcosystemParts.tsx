import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { ecosystemStateView } from '@/admin/blocklist/syncStatus'
import { ecosystemLabel } from '@/admin/operatorEcosystems'
import EcosystemIcon from '@/components/EcosystemIcon'
import StatusMark, { type StatusMarkKind } from '@/components/StatusMark'
import type { BlocklistEcosystem } from '@/lib/adminApi.types'
import { isEcosystemType } from '@/lib/ecosystemTypes'
import { formatBytes } from '@/lib/utils'

import '@/admin/security/security.css'
import { KeyValueList } from '@/admin/components/KeyValueList'

/** Badge variants of the state view as marks: ready, a problem in its tone, or waiting. */
const STATE_MARK: Record<string, StatusMarkKind> = {
  success: 'ok',
  warning: 'slow',
  destructive: 'down',
  secondary: 'fetched',
  neutral: 'standby',
}

/** An ecosystem's dataset state as mark + word, with its muted note under the word. */
export function StateWord({ ecosystem }: { ecosystem: BlocklistEcosystem }) {
  const { t } = useTranslation()
  const view = ecosystemStateView(ecosystem)
  return (
    <span className="flex min-w-0 flex-col">
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-foreground" data-state-variant={view.variant}>
        <StatusMark kind={STATE_MARK[view.variant] ?? 'standby'} />
        {t(view.labelKey, { percent: view.percent ?? 0 })}
      </span>
      {view.noteKey && <span className="max-w-[260px] text-[12px] leading-[18px] whitespace-normal text-muted-foreground">{t(view.noteKey)}</span>}
    </span>
  )
}

/** A table value with a quieter second line under it. */
export function TwoLine({ main, sub, end }: { main: ReactNode; sub: ReactNode; end?: boolean }) {
  return (
    <span className={`flex flex-col ${end ? 'items-end' : ''}`}>
      <span className="text-foreground-2">{main}</span>
      {sub && <span className="text-[12px] leading-[18px] whitespace-nowrap text-muted-foreground">{sub}</span>}
    </span>
  )
}

interface PhoneListProps {
  ecosystems: BlocklistEcosystem[]
  number: (value: number) => string
  time: (value: string | null) => string
  held: (ecosystem: BlocklistEcosystem) => ReactNode
  failure: (ecosystem: BlocklistEcosystem) => ReactNode
  action: (ecosystem: BlocklistEcosystem, wide: boolean) => ReactNode
}

/** Phones: one ruled row per ecosystem (name beside its state, then readouts). */
export function EcosystemPhoneList({ ecosystems, number, time, held, failure, action }: PhoneListProps) {
  const { t } = useTranslation()
  return (
    <ul aria-label={t('quarantine.blocklist.ecosystems_table')} data-blocklist-mobile-list className="admin-rows sm:hidden">
      {ecosystems.map(ecosystem => (
        <li key={ecosystem.ecosystem} className="space-y-2" data-blocklist-ecosystem={ecosystem.ecosystem}>
          <div className="flex min-w-0 items-start justify-between gap-3">
            <span className="inline-flex shrink-0 items-center gap-1.5 text-[13px] leading-5 font-medium">
              {isEcosystemType(ecosystem.ecosystem) && <EcosystemIcon type={ecosystem.ecosystem} size={16} />}
              <span>{ecosystemLabel(ecosystem.ecosystem)}</span>
            </span>
            <span className="min-w-0 text-right text-[12px] leading-[18px] [&>span]:items-end"><StateWord ecosystem={ecosystem} /></span>
          </div>
          {ecosystem.state !== 'not_served' && (
            <KeyValueList
              layout="strip"
              ruled={false}
              items={[
                { id: 'advisories', label: t('quarantine.blocklist.col.advisories'), value: <>{number(ecosystem.advisories)} · {t('quarantine.blocklist.entries_count', { count: ecosystem.entries })}</> },
                { id: 'data', label: t('quarantine.blocklist.col.data_as_of'), value: time(ecosystem.data_as_of) },
                { id: 'checked', label: t('quarantine.blocklist.col.checked'), value: time(ecosystem.checked_at) },
                { id: 'next', label: t('quarantine.blocklist.col.next_check'), value: time(ecosystem.next_check_at) },
                { id: 'downloaded', label: t('quarantine.blocklist.col.downloaded'), value: <>{formatBytes(ecosystem.bytes_total)} · {t('quarantine.blocklist.last_run_bytes', { size: formatBytes(ecosystem.bytes_last_run) })}</> },
                { id: 'held', label: t('quarantine.blocklist.col.held'), value: held(ecosystem) },
              ]}
            />
          )}
          {failure(ecosystem)}
          {action(ecosystem, true)}
        </li>
      ))}
    </ul>
  )
}
