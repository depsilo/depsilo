import { useEffect, useId, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import TransferRow from '@/admin/cache/TransferRow'
import { AdminPanel, PanelChip } from '@/admin/components/AdminPanel'
import { PanelEmpty, PanelError, PanelLoading } from '@/admin/components/PanelState'
import StaleDataNotice from '@/admin/components/StaleDataNotice'
import { useListLocale } from '@/admin/components/useListLocale'
import { Button } from '@/components/ui/button'
import { adminApi } from '@/lib/api'
import { getApiError } from '@/lib/apiError'
import { formatCount } from '@/lib/numberFormat'
import '@/admin/cache/cache.css'

/**
 * 下载任务: recent cache fills as a side panel of ruled rows. Finished fills
 * fold away behind the header's 展开 toggle; an active or failed one opens
 * the list again.
 */
export default function DownloadTransfers() {
  const { t } = useTranslation()
  const locale = useListLocale()
  const listId = useId()
  const queryClient = useQueryClient()
  const query = useQuery({
    queryKey: ['cache-transfers'],
    queryFn: async ({ signal }) => (await adminApi.getCacheTransfers({ signal })).data,
    refetchInterval: 2000,
    retry: false,
  })
  const data = query.data
  const completed = data?.items.filter(item => item.status === 'cached').map(item => `${item.id}:${item.finished_at}`).join('|') ?? ''
  const previousCompleted = useRef('')
  useEffect(() => {
    if (!query.isError && completed !== previousCompleted.current) {
      previousCompleted.current = completed
      void queryClient.invalidateQueries({ queryKey: ['admin', 'cache'] })
    }
  }, [completed, query.isError, queryClient])
  const error = getApiError(query.error)
  const items = data?.items.slice(0, 12) ?? []
  // Finished cache fills are history; only active or failed ones need the
  // operator. The first successful read decides whether the list opens, a new
  // active or failed fill opens it again, and nothing ever closes it on its own,
  // so a fill being watched stays visible after it completes.
  const needsAttention = items.some(item => item.status !== 'cached')
  const [open, setOpen] = useState(true)
  const [seen, setSeen] = useState<{ decided: boolean; attention: boolean }>({ decided: false, attention: false })
  if (query.isSuccess && (!seen.decided || seen.attention !== needsAttention)) {
    setSeen({ decided: true, attention: needsAttention })
    if (!seen.decided || needsAttention) setOpen(needsAttention)
  }
  const failed = query.isError && (!data || error.status === 403)
  const showList = !query.isPending && !failed && items.length > 0

  let body
  if (query.isPending) body = <PanelLoading rows={2} />
  else if (failed) {
    body = <PanelError message={t(error.status === 403 ? 'cache.transfers.permission' : 'cache.transfers.unavailable')} onRetry={() => { void query.refetch() }} />
  } else if (items.length === 0) {
    body = <PanelEmpty icon="download" title={t('cache.transfers.empty')} />
  } else if (!open) {
    body = <p className="px-3 py-2 text-[13px] leading-5 text-foreground-2">{t('cache.transfers.folded', { count: items.length })}</p>
  } else {
    body = (
      <ul id={listId} className="cw-rows" data-transfer-list>
        {items.map(item => <TransferRow key={item.id} item={item} />)}
      </ul>
    )
  }

  return (
    <AdminPanel
      title={t('cache.transfers.title')}
      aria-label={t('cache.transfers.title')}
      chip={showList ? <PanelChip>{formatCount(items.length, locale)}</PanelChip> : undefined}
      action={showList ? (
        <Button type="button" variant="ghost" size="xs" aria-label={open ? t('cache.transfers.collapseNamed') : t('cache.transfers.expandNamed', { count: items.length })} aria-expanded={open} aria-controls={open ? listId : undefined} data-transfers-toggle onClick={() => setOpen(value => !value)}>
          {t(open ? 'cache.transfers.collapse' : 'cache.transfers.expand')}
        </Button>
      ) : undefined}
      flush
      data-cache-transfers
    >
      {!failed && data && query.isRefetchError && <div className="px-3 pt-2"><StaleDataNotice onRefresh={() => query.refetch()} /></div>}
      {body}
      {showList && open && data && data.items.length > items.length && (
        <p className="cw-note">{t('cache.transfers.shown', { shown: items.length, count: data.items.length })}</p>
      )}
      <p className="cw-note">{t('cache.transfers.scope')}</p>
    </AdminPanel>
  )
}
