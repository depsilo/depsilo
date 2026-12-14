import { useTranslation } from 'react-i18next'

import Icon from '@/components/Icon'
import StatusMark from '@/components/StatusMark'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import type { NowResponse } from '@/lib/adminApi.types'
import { formatUptimeSeconds, type ServiceStatusModel } from '@/lib/dashboardOverview'
import type { OverviewAttentionItem } from '@/lib/overviewCockpit'
import type { StatusCheck, StatusCheckTone } from '@/lib/overviewState'
import { resolveText } from '@/lib/textRef'

import type { AttentionView } from './attentionText'
import type { NumberLocale } from './format'
import StatusUpstreams from './StatusUpstreams'

const CHECK_MARK: Record<StatusCheckTone, 'ok' | 'slow' | 'down' | 'unknown'> = { ok: 'ok', warning: 'slow', danger: 'down', unknown: 'unknown' }

interface StatusDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The capsule's text, repeated as the dialog's status line. */
  label: string
  checks: StatusCheck[]
  status: ServiceStatusModel
  /** B2's service problems (kind 'problem' and 'disk'), worst first; their actions stay in B2. */
  problems: OverviewAttentionItem[]
  view: (item: OverviewAttentionItem) => AttentionView
  now?: NowResponse
  upstreamsStale: boolean
  upstreamsUpdatedAt: number
  refreshing: boolean
  onRefresh: () => void
  locale: NumberLocale
}

/**
 * The status dialog B0 opens (R-HDR-3, OWNER Q11): the verdict, the four
 * basic checks (数据库, 缓存存储, 上游 13 在用 · 15 备用, 包规则, worst first,
 * 上次状态 · for a reading kept through a failed refresh), the service
 * problems and the Upstream observations.
 */
export default function StatusDialog(props: StatusDialogProps) {
  const { open, onOpenChange, label, checks, status, problems, view, now, refreshing, onRefresh, locale } = props
  const { t } = useTranslation()
  const close = () => onOpenChange(false)
  return (
    <Dialog open={open} onOpenChange={onOpenChange} modal>
      <DialogContent className="ov-dialog" finalFocus>
        <DialogTitle>{t('overview.problemsTitle')}</DialogTitle>
        <div className="ov-dialog-body" data-dashboard-info-dialog>
          <div role="status" className="ov-dialog-status">
            <p className="ov-dialog-verdict">{label}</p>
            {now && <p className="ov-muted">{t('overview.uptimeLabel')} {formatUptimeSeconds(now.uptime_seconds, t)}</p>}
          </div>
          <ul className="ov-dialog-checks" aria-label={t('overview.checksLabel')}>
            {checks.map(check => (
              <li key={check.key} data-check={check.key} data-check-tone={check.tone}>
                <StatusMark kind={CHECK_MARK[check.tone]} />
                <span>{t(check.labelKey)}</span>
                {check.value && <b className="tabular-nums">{resolveText(check.value, t)}</b>}
                <span className="ov-muted">
                  {check.previous && `${t('overview.previousState')} · `}{resolveText(check.state, t)}
                </span>
              </li>
            ))}
          </ul>
          {problems.length > 0 && (
            <ul className="ov-dialog-problems">
              {problems.map(item => {
                const { title, detail } = view(item)
                return (
                  <li key={item.key} data-attention-tone={item.tone}>
                    <h3 className="ov-dialog-h">{title}</h3>
                    {detail && <p className="ov-dialog-note">{detail}</p>}
                  </li>
                )
              })}
            </ul>
          )}
          <StatusUpstreams status={status} stale={props.upstreamsStale} updatedAt={props.upstreamsUpdatedAt} locale={locale} onNavigate={close} />
        </div>
        <DialogFooter>
          <Button variant="outline" size="md" type="button" onClick={onRefresh} aria-busy={refreshing || undefined}>
            <Icon name="refresh" size="sm" />{t('overview.refreshStatus')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
