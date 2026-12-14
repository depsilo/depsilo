import { useTranslation } from 'react-i18next'

import Icon from '@/components/Icon'
import { Button } from '@/components/ui/button'
import { Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import type { QuarantineApproval } from '@/lib/adminApi.types'
import { formatTime } from '@/lib/utils'

import { EcosystemName } from '@/admin/components/PackageCell'
import { dangerOnHover } from '@/admin/components/RowIconAction'
import { ActionWord, RowFacts, RowIdentity } from './parts'

interface ApprovalsTableProps {
  items: QuarantineApproval[]
  canWrite: boolean
  onRevoke: (row: QuarantineApproval) => void
}

/** The approvals: ruled rows on phones, the default table otherwise. */
export default function ApprovalsTable({ items, canWrite, onRevoke }: ApprovalsTableProps) {
  const { t } = useTranslation()
  return (
    <>
      <ul aria-label={t('quarantine.approvals.table')} data-quarantine-mobile-list="approvals" className="admin-rows sm:hidden">
        {items.map(row => (
          <li key={row.id} className="space-y-1.5">
            <div className="flex min-w-0 items-start justify-between gap-3">
              <RowIdentity ecosystem={row.ecosystem} packageName={row.package} version={row.version} />
              <div className="shrink-0 text-[12px] leading-[18px]"><ActionWord action="approved" /></div>
            </div>
            <RowFacts entries={[
              { label: t('quarantine.col.reason'), value: row.reason },
              { label: t('quarantine.col.created_at'), value: formatTime(row.created_at) },
            ]} />
            {canWrite && (
              <Button className={`w-full ${dangerOnHover}`} variant="outline" onClick={() => onRevoke(row)}>
                <Icon name="undo" size="sm" /> {t('quarantine.revoke.cta')}
              </Button>
            )}
          </li>
        ))}
      </ul>
      <div className="hidden sm:block">
        <TableContainer label={t('quarantine.approvals.table')} minWidth={820} className="admin-scroll-region">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('quarantine.col.package')}</TableHead>
                <TableHead>{t('quarantine.col.version')}</TableHead>
                <TableHead>{t('quarantine.col.ecosystem')}</TableHead>
                <TableHead>{t('quarantine.col.reason')}</TableHead>
                <TableHead>{t('quarantine.col.created_at')}</TableHead>
                <TableHead><span className="sr-only">{t('actions')}</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map(row => (
                <TableRow key={row.id}>
                  <TableCell rowHeader className="font-medium [overflow-wrap:anywhere]">{row.package}</TableCell>
                  <TableCell className="font-mono text-[12px] leading-[18px] text-foreground-2">{row.version}</TableCell>
                  <TableCell><EcosystemName ecosystem={row.ecosystem} muted /></TableCell>
                  <TableCell className="max-w-[28rem] text-[12px] leading-[18px] whitespace-normal text-muted-foreground">{row.reason}</TableCell>
                  <TableCell className="whitespace-nowrap text-muted-foreground tabular-nums">{formatTime(row.created_at)}</TableCell>
                  <TableCell className="w-px text-right whitespace-nowrap">
                    {canWrite && (
                      <Button size="xs" variant="ghost" className={dangerOnHover} onClick={() => onRevoke(row)}>
                        <Icon name="undo" size="sm" /> {t('quarantine.revoke.cta')}
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      </div>
    </>
  )
}
