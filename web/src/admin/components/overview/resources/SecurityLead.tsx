import { useTranslation } from 'react-i18next'

import Icon from '@/components/Icon'
import { Empty, EmptyDescription, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import type { SecurityDashboard } from '@/lib/adminApi.types'
import { lastScan, securityLead, severityBar } from '@/lib/overviewResources'

import { useResolveText } from '../format'
import type { PanelContext } from '../types'
import { securityBodyKind, splitSentence } from './securityView'
import SeverityBar from './SeverityBar'

/**
 * The top of the Security panel (R-MOD-37 to R-MOD-39, spec §6): with
 * findings, the lead (only the vulnerability count and its glyph toned), the
 * severity bar and legend, and 上次扫描 as an age; otherwise one centred block,
 * 尚未完成漏洞扫描 before the first scan has finished (首次扫描进行中 while it
 * runs) or 未发现已知漏洞 with 上次扫描 3 小时前 under it.
 */
export default function SecurityLead({ ctx, security }: { ctx: PanelContext; security: SecurityDashboard }) {
  const { t } = useTranslation()
  const resolve = useResolveText()
  const kind = securityBodyKind(security)
  const scan = lastScan(security, ctx.nowMs)

  if (kind === 'not-scanned') {
    return (
      <Empty className="rs-sec-empty" data-security-state="not-scanned">
        <EmptyMedia variant="icon"><Icon name="radar" /></EmptyMedia>
        <EmptyTitle>{t('overview.securityNotScanned')}</EmptyTitle>
        {security.scan_in_progress && <EmptyDescription>{t('overview.securityFirstScan')}</EmptyDescription>}
      </Empty>
    )
  }
  if (kind === 'clean') {
    const sub = scan && scan.title !== null ? t('overview.lastScanAgo', { ago: resolve(scan.text) }) : scan ? resolve(scan.text) : null
    return (
      <Empty className="rs-sec-empty" data-security-state="clean" title={scan?.title ?? undefined}>
        <EmptyMedia variant="icon"><Icon name="security" /></EmptyMedia>
        <EmptyTitle>{t('overview.securityLeadNone')}</EmptyTitle>
        {sub && <EmptyDescription className="tabular-nums">{sub}</EmptyDescription>}
      </Empty>
    )
  }

  const lead = securityLead(security, ctx.locale)
  const counts = lead?.text.params ?? {}
  const parts = splitSentence(params => t('overview.securityLead', params), ['vulnerabilities', 'packages'])
  return (
    <div className="rs-sec-findings" data-security-state="findings">
      <p className="rs-sec-lead" data-tone={lead?.tone ?? undefined}>
        <Icon name={lead?.tone === 'danger' ? 'block' : 'warning'} className="rs-sec-glyph" />
        <span>
          {parts.map((part, index) => part.slot
            ? <b key={index} data-slot={part.slot}>{String(counts[part.slot] ?? '')}</b>
            : <span key={index}>{part.text}</span>)}
        </span>
      </p>
      <SeverityBar model={severityBar(security.by_severity, ctx.locale)} />
      {scan && (
        <div className="rs-kv" title={scan.title ?? undefined} data-security-scan="">
          <span className="rs-kv-k">{t('overview.lastScan')}</span>
          <span className="rs-kv-v">{resolve(scan.text)}</span>
        </div>
      )}
    </div>
  )
}
