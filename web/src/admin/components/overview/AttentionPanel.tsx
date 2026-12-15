import { useTranslation } from 'react-i18next'

import { getAdminRouteHref } from '@/admin/routes'
import Icon from '@/components/Icon'
import { attentionOverflowText } from '@/lib/overviewAttention'
import type { OverviewAttentionItem } from '@/lib/overviewCockpit'
import type { AttentionLayout } from '@/lib/overviewState'
import { resolveText } from '@/lib/textRef'

import type { AttentionView } from './attentionText'
import type { NumberLocale } from './format'
import { Panel, PanelChip, PanelLink } from './Panel'

type Layout = AttentionLayout<OverviewAttentionItem>
type View = (item: OverviewAttentionItem) => AttentionView

const TONE_ICON = { danger: 'cancel', warning: 'warning', info: 'info' } as const

/**
 * B2 in its panel form (spec §6 "Attention", brief §3.4 B2): any danger or
 * warning item. Unboxed cells in 3 / 2 / 1 columns (two grid rows at L and M,
 * three items at S; layoutAttention caps them), then one line: the overflow
 * naming up to three hidden items and counting the rest, ending with its
 * 全部事项 link, or the single info item when nothing else is hidden. Titles,
 * details and the overflow line wrap instead of being cut (top.css).
 */
export default function AttentionPanel({ layout, view, columns, locale }: { layout: Layout; view: View; columns: 1 | 2 | 3; locale: NumberLocale }) {
  const { t } = useTranslation()
  const allLink = <PanelLink to={getAdminRouteHref('attention')}>{t('overview.attentionAll')}</PanelLink>
  const tone = layout.tone === 'danger' ? 'danger' : 'warning'
  return (
    <Panel
      title={t('overview.attentionTitle')}
      chip={<PanelChip tone={tone}>{layout.count.toLocaleString(locale)}</PanelChip>}
      action={allLink}
      data-dashboard-attention=""
      data-attention-form="panel"
      className="ov-attention"
    >
      <div className="ov-att-grid" data-cols={columns}>
        {layout.shown.map(item => {
          const { title, detail, actions } = view(item)
          return (
            <article key={item.key} className="ov-att-item" data-attention-item={item.kind} data-attention-tone={item.tone}>
              <div className="ov-att-head">
                <Icon name={TONE_ICON[item.tone]} size="sm" />
                <h3 className="ov-att-title">{title}</h3>
                <span className="ov-att-acts">{actions}</span>
              </div>
              {detail && <p className="ov-att-detail">{detail}</p>}
            </article>
          )
        })}
      </div>
      {layout.hidden.length > 0 && (
        <div className="ov-att-more" data-attention-overflow>
          <span className="ov-att-more-titles">
            {resolveText(attentionOverflowText(layout.hidden.map(item => view(item).title), locale), t)}
          </span>
          <span className="ov-sep" aria-hidden="true">·</span>
          {allLink}
        </div>
      )}
      {layout.hidden.length === 0 && layout.line && <AttentionInfoLine item={layout.line} view={view} />}
    </Panel>
  )
}

function AttentionInfoLine({ item, view }: { item: OverviewAttentionItem; view: View }) {
  const { title, actions } = view(item)
  return (
    <div className="ov-att-more" data-attention-item={item.kind} data-attention-tone={item.tone}>
      <span className="ov-att-more-titles">{title}</span>
      <span className="ov-sep" aria-hidden="true">·</span>
      {actions}
    </div>
  )
}

/**
 * B2 without a panel, as the left part of the context line: the compact form
 * (info items only: the first item's title and action, then 另有 N 项) or the
 * unconfirmed note that stands where an all-clear cannot be claimed.
 */
export function AttentionLine({ layout, view }: { layout: Layout; view: View }) {
  const { t } = useTranslation()
  if (layout.form === 'unconfirmed' && layout.note) {
    return <p className="ov-att-line ov-att-unconfirmed" data-dashboard-attention="" data-attention-form="unconfirmed">{resolveText(layout.note, t)}</p>
  }
  const first = layout.shown[0]
  if (layout.form !== 'compact' || !first) return null
  const { title, actions } = view(first)
  return (
    <div className="ov-att-line" data-dashboard-attention="" data-attention-form="compact" data-attention-item={first.kind} data-attention-tone={first.tone}>
      <Icon name="info" size="sm" />
      <span className="ov-att-line-title">{title}</span>
      {/* Each separator travels with the link after it: a wrapped line never ends in a lone dot. */}
      <span className="ov-att-line-act"><span className="ov-sep" aria-hidden="true">·</span>{actions}</span>
      {layout.hidden.length > 0 && (
        <>
          <span className="ov-muted">{t('overview.attentionMoreCompact', { count: layout.hidden.length })}</span>
          <span className="ov-att-line-act">
            <span className="ov-sep" aria-hidden="true">·</span>
            <PanelLink to={getAdminRouteHref('attention')}>{t('overview.attentionAll')}</PanelLink>
          </span>
        </>
      )}
    </div>
  )
}
