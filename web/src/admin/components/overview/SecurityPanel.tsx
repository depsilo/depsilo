import { useId } from 'react'
import { useTranslation } from 'react-i18next'

import { getAdminRouteHref } from '@/admin/routes'
import { Skeleton } from '@/components/ui/skeleton'
import { getApiError } from '@/lib/apiError'
import { buildProtectionRows } from '@/lib/overviewResources'

import { Panel, PanelError, PanelLink } from './Panel'
import type { useBlocklistStatus, useCapabilityFacts, useSecuritySummary } from './queries'
import ProtectionRows from './resources/ProtectionRows'
import SecurityLead from './resources/SecurityLead'
import type { PanelContext } from './types'
import './resources/kv.css'
import './resources/security.css'

export interface SecurityPanelProps {
  ctx: PanelContext
  /** GET /admin/security/dashboard: vulnerabilities, severities, last scan, scan in progress. */
  security: ReturnType<typeof useSecuritySummary>
  /** Capability facts (shared with the shell's query): protection coverage per capability. */
  capabilities: ReturnType<typeof useCapabilityFacts>
  /**
   * GET /admin/blocklist/status: per-ecosystem download state for the
   * blocklist row. B2 builds its protection items from the same rows
   * (buildProtectionRows → protectionIssues), so the row's warning mark and
   * the B2 item never disagree (R-STATE-4 (5)).
   */
  blocklist: ReturnType<typeof useBlocklistStatus>
}

function SkeletonRows({ rows, tall }: { rows: number; tall?: boolean }) {
  return (
    <div className="rs-skeleton" data-query-state="loading" aria-hidden="true">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="rs-skeleton-row" data-tall={tall && index === 1 ? '' : undefined}>
          <Skeleton className="rs-skeleton-bar" />
        </div>
      ))}
    </div>
  )
}

/**
 * B8 Security (9 at L, 12 at M, 24 at S): the vulnerability lead, severity
 * bar and last scan (or the honest centred state), then 防护覆盖 with one row
 * per capability in every state (R-MOD-37 to R-MOD-40). The open-suggestion
 * count is not here: it lives in B2.
 */
export default function SecurityPanel({ ctx, security, capabilities, blocklist }: SecurityPanelProps) {
  const { t } = useTranslation()
  const captionId = useId()
  const failure = (query: { error: unknown; refetch: () => unknown }) => ({
    permission: getApiError(query.error).status === 403,
    onRetry: () => { void query.refetch() },
  })

  let lead
  if (security.data) lead = <SecurityLead ctx={ctx} security={security.data} />
  else if (security.isPending) lead = <SkeletonRows rows={3} tall />
  else lead = <PanelError failure={failure(security)} message={t('overview.securityUnavailable')} />

  let protections
  if (capabilities.data) {
    const rows = buildProtectionRows(capabilities.data, blocklist.data, { locale: ctx.locale, nowMs: ctx.nowMs })
    protections = <ProtectionRows rows={rows} locale={ctx.locale} />
  } else if (capabilities.isPending) protections = <SkeletonRows rows={5} />
  else {
    protections = getApiError(capabilities.error).status === 403
      ? <p className="rs-prot-error">{t('common.permissionDenied')}</p>
      : <p className="rs-prot-error" role="status">{t('overview.protectionUnavailable')}</p>
  }

  return (
    <Panel
      title={t('overview.securityTitle')}
      action={<PanelLink to={getAdminRouteHref('security')}>{t('overview.linkSecurity')}</PanelLink>}
      bodyClassName="rs-sec-body"
      data-dashboard-security=""
    >
      {lead}
      <section className="rs-protections" aria-labelledby={captionId} data-dashboard-protections="">
        <h3 id={captionId} className="rs-caption">{t('overview.protectionTitle')}</h3>
        {protections}
      </section>
    </Panel>
  )
}
