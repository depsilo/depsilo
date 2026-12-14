import { useTranslation } from 'react-i18next'

import { AdminPanel, PanelChip } from '@/admin/components/AdminPanel'
import { Notice } from '@/admin/components/Notice'
import { PanelLoading } from '@/admin/components/PanelState'
import { ecosystemLabel } from '@/admin/operatorEcosystems'
import { Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow } from '@/components/ui/table'

import { CapabilityCell } from './CapabilityCell'
import { CapabilityNotes, CapabilityPhoneList } from './CapabilityParts'
import { CAPABILITY_LABEL_KEYS, capabilityMatrix, capabilityState, type CapabilityMatrix } from './securityView'
import { useCapabilitySummary } from './useCapabilitySummary'

/**
 * 运行时能力状态 as one flush matrix: rows are ecosystems, columns are
 * capabilities (each header with its n/total chip), a cell is a mark and a
 * short word, with the data state under it when it says something. Notes
 * (the Docker age gate, a recent failure) are listed once under the matrix.
 * Phones read one row per capability with a disclosure of its ecosystems.
 * The policy snapshot is a readout row of the scan panel instead.
 */
export default function CapabilityPanels() {
  const { t } = useTranslation()
  const query = useCapabilitySummary()
  const matrix = capabilityMatrix(query.data?.data.capabilities ?? [])
  const review = matrix.columns.reduce((sum, column) => sum + column.review, 0)

  return (
    <AdminPanel
      title={t('security.capabilityTitle')}
      chip={review > 0 ? <PanelChip tone="warning">{t('security.capabilityNeedsReview')}</PanelChip> : undefined}
      flush
      data-security-capabilities
    >
      {query.isPending ? (
        <div aria-busy="true">
          <PanelLoading rows={6} density="compact" head />
          <span className="sr-only">{t('security.capabilityLoading')}</span>
        </div>
      ) : query.isError ? (
        <div className="p-3"><Notice tone="warning">{t('security.capabilityUnavailable')}</Notice></div>
      ) : matrix.columns.length === 0 ? (
        <div className="p-3"><Notice tone="warning">{t('security.capabilityNoData')}</Notice></div>
      ) : (
        <>
          <CapabilityPhoneList matrix={matrix} />
          <div className="hidden sm:block"><MatrixTable matrix={matrix} /></div>
          <CapabilityNotes matrix={matrix} />
        </>
      )}
    </AdminPanel>
  )
}

function MatrixTable({ matrix }: { matrix: CapabilityMatrix }) {
  const { t } = useTranslation()
  const label = (name: string) => CAPABILITY_LABEL_KEYS[name] ? t(CAPABILITY_LABEL_KEYS[name]) : name.replaceAll('_', ' ')
  return (
    <TableContainer label={t('security.capabilityTable')} minWidth={140 + matrix.columns.length * 120} className="sec-cap-matrix">
      <Table density="compact">
        <TableHeader>
          <TableRow>
            <TableHead scope="col">{t('security.ecosystem')}</TableHead>
            {matrix.columns.map(column => (
              <TableHead key={column.name} scope="col" data-capability={column.name}>
                <span className="sec-cap-head">
                  {label(column.name)}
                  <span className="sec-cap-count" data-tone={column.review > 0 ? 'warn' : undefined}>{`${column.on}/${column.facts.length}`}</span>
                </span>
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {matrix.rows.map(ecosystem => (
            <TableRow key={ecosystem || 'overall'} data-capability-fact={ecosystem || 'overall'}>
              <TableCell rowHeader className="font-medium text-foreground">{ecosystem ? ecosystemLabel(ecosystem) : t('security.capabilityOverall')}</TableCell>
              {matrix.columns.map(column => {
                const fact = column.byEcosystem.get(ecosystem)
                return (
                  <TableCell key={column.name} data-capability={column.name} data-state={fact ? capabilityState(fact) : undefined}>
                    {fact ? <CapabilityCell fact={fact} /> : <span className="text-muted-foreground">—</span>}
                  </TableCell>
                )
              })}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableContainer>
  )
}
