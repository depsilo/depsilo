import { useTranslation } from 'react-i18next'

import { AdminPanel, PanelChip } from '@/admin/components/AdminPanel'
import { Notice } from '@/admin/components/Notice'
import { PanelEmpty, PanelLoading } from '@/admin/components/PanelState'
import { ecosystemLabel } from '@/admin/operatorEcosystems'
import Icon from '@/components/Icon'
import { Button } from '@/components/ui/button'
import { formatCount } from '@/lib/numberFormat'

import type { AttentionQueue } from './useAttentionQueue'

/** The Overview's marks (AttentionPanel): the tone's glyph, coloured by tone (attention.css). */
const TONE_ICON = { danger: 'cancel', warning: 'warning', info: 'info' } as const

/**
 * 待处理 (recipe D): every Overview attention item as a ruled row, in the
 * Overview's order, with its mark, title, impact line and actions; the
 * notes about unobserved and standby Upstreams under the rows. A quiet
 * system reads 当前没有需要处理的运行风险 inside the panel. A failed first
 * read never claims an all-clear.
 */
export default function AttentionQueuePanel({ queue }: { queue: AttentionQueue }) {
  const { t } = useTranslation()
  const { items, view, locale, loading, initialFailure, refreshFailure, fetching, refresh, standbyUpstreams, unobservedUpstreams } = queue
  const tone = items.some(item => item.tone === 'danger') ? 'danger' : items.some(item => item.tone === 'warning') ? 'warning' : undefined
  const retry = (
    <Button type="button" variant="outline" size="sm" aria-busy={fetching || undefined} disabled={fetching} onClick={refresh}>
      {t('attention.retry')}
    </Button>
  )
  const notes = !loading && (unobservedUpstreams.length > 0 || standbyUpstreams.length > 0)

  return (
    <AdminPanel
      title={<span id="attention-queue-title">{t('attention.queueTitle')}</span>}
      aria-labelledby="attention-queue-title"
      chip={!loading && items.length > 0 ? <PanelChip tone={tone}>{formatCount(items.length, locale)}</PanelChip> : undefined}
      flush
      footer={<p className="att-caption">{t('attention.queueHint')}</p>}
      data-attention-queue-panel=""
    >
      {loading ? <PanelLoading rows={3} /> : (
        <>
          {(initialFailure || refreshFailure) && (
            <div className="att-notice">
              {initialFailure
                ? <Notice tone="danger" action={retry}>{t('attention.queueUnavailable')}</Notice>
                : <Notice tone="warning" action={retry}>{t('attention.queueStale')}</Notice>}
            </div>
          )}
          {items.length > 0 && (
            <ul className="att-rows">
              {items.map(item => {
                const { title, detail, actions } = view(item)
                return (
                  <li
                    key={item.key}
                    className="att-row"
                    data-attention-item={item.kind}
                    data-attention-tone={item.tone}
                    data-attention-queue={item.kind === 'public-clients' ? 'public-clients' : undefined}
                  >
                    <Icon name={TONE_ICON[item.tone]} size="sm" className="att-row-mark" />
                    <div className="att-row-text">
                      <h3 className="att-row-title">{title}</h3>
                      {detail && <p className="att-row-detail">{detail}</p>}
                    </div>
                    <div className="att-row-acts">{actions}</div>
                  </li>
                )
              })}
            </ul>
          )}
          {items.length === 0 && !initialFailure && (
            <PanelEmpty icon="task_alt" title={t('attention.allClearTitle')} hint={t('attention.allClearHint')} />
          )}
          {notes && (
            <div className="att-notes">
              {unobservedUpstreams.length > 0 && <p>{t('attention.unobserved', { count: unobservedUpstreams.length })}</p>}
              {standbyUpstreams.length > 0 && (
                <p data-attention-standby>
                  {t('attention.standbyUnreachable', {
                    count: standbyUpstreams.length,
                    names: standbyUpstreams.slice(0, 3)
                      .map(item => t('attention.standbyName', { name: item.name, ecosystem: ecosystemLabel(item.adapter_type) }))
                      .join(t('dashboard.listSeparator')),
                  })}
                </p>
              )}
            </div>
          )}
        </>
      )}
    </AdminPanel>
  )
}
