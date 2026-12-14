import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { ecosystemLabel } from '@/admin/operatorEcosystems'
import EcosystemIcon from '@/components/EcosystemIcon'
import { KeyValueList } from '@/admin/components/KeyValueList'
import { MarkWord } from '@/admin/components/MarkWord'
import { isAdminEcosystem } from '@/lib/adminApi.types'

import { actionMark } from './quarantineView'
import '@/admin/security/security.css'

/** A decision as its status mark and word (spec §6: never colour alone, never an uppercase badge). */
export function ActionWord({ action }: { action: string }) {
  const { t } = useTranslation()
  return (
    <MarkWord kind={actionMark(action)} data-action={action}>
      {t(`quarantine.action.${action}`, { defaultValue: action })}
    </MarkWord>
  )
}

/** A phone row's identity: package (sans 500), then ecosystem · version (mono). */
export function RowIdentity({ ecosystem, packageName, version }: { ecosystem: string; packageName: ReactNode; version: string }) {
  return (
    <div className="flex min-w-0 items-start gap-2">
      {isAdminEcosystem(ecosystem) && <span className="mt-0.5 shrink-0"><EcosystemIcon type={ecosystem} size={16} /></span>}
      <div className="min-w-0">
        <p className="text-[13px] leading-5 font-medium break-words text-foreground">{packageName}</p>
        <p className="sec-row-meta flex min-w-0 flex-wrap items-center gap-x-2">
          <span>{ecosystemLabel(ecosystem)}</span>
          <span aria-hidden="true">·</span>
          <span className="font-mono break-all">{version}</span>
        </p>
      </div>
    </div>
  )
}

/** Label/value lines of a phone row (12/18), stacked: unruled KeyValueList pairs. */
export function RowFacts({ entries }: { entries: { label: string; value: ReactNode }[] }) {
  return (
    <KeyValueList
      layout="pairs"
      ruled={false}
      labelWidth="narrow"
      items={entries.map(entry => ({ label: entry.label, value: entry.value || '—' }))}
    />
  )
}
