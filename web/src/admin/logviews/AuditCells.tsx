import { useTranslation } from 'react-i18next'

import { ecosystemLabel } from '@/admin/operatorEcosystems'
import { MarkWord } from '@/admin/components/MarkWord'
import { PackageName } from '@/admin/components/PackageCell'
import { auditOutcome } from '@/admin/pages/logsOutcome'

import { useAuditActionLabel } from './useAuditActionLabel'
import type { AuditLog } from '@/lib/adminApi.types'

// The audit log's cells, shared by the table, the phone rows and the sheet.

/** The outcome as mark + word; an unknown value stays as muted text. */
export function AuditResult({ value }: { value: string }) {
  const { t } = useTranslation()
  const outcome = auditOutcome(value)
  if (!outcome) return <span className="lw-ph">{value || '—'}</span>
  return <MarkWord kind={outcome.kind}>{t(outcome.word)}</MarkWord>
}

/** The target: the package with its ecosystem logo, or "management" for an Admin event. */
export function AuditTarget({ row }: { row: AuditLog }) {
  const { t } = useTranslation()
  const label = row.ecosystem === 'admin' ? t('audit.management') : ecosystemLabel(row.ecosystem)
  if (!row.package_name) {
    return <span className="admin-pkg"><span className="lw-ph">{label}</span></span>
  }
  return <PackageName ecosystem={row.ecosystem} name={row.package_name} ecosystemText={label} />
}

/** The action: its label and the mono identifier, or the identifier alone in mono. */
export function AuditAction({ action }: { action: string }) {
  const label = useAuditActionLabel()(action)
  return (
    <span className="inline-flex min-w-0 items-baseline gap-2">
      {label !== action
        ? <><span className="text-foreground">{label}</span><code className="lw-mono lw-ph">{action}</code></>
        : <code className="lw-mono">{action || '—'}</code>}
    </span>
  )
}
