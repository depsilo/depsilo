import { useTranslation } from 'react-i18next'

import AttentionQueuePanel from '@/admin/attention/AttentionQueuePanel'
import RecentDecisionsPanel from '@/admin/attention/RecentDecisionsPanel'
import { useAttentionQueue } from '@/admin/attention/useAttentionQueue'
import AdminPage from '@/admin/components/AdminPage'

import '@/admin/attention/attention.css'

/**
 * 待处理 (recipe D): the Overview's attention items in full, then the recent
 * supply-chain decisions as a full-width table under them.
 */
export default function Attention() {
  const { t } = useTranslation()
  const queue = useAttentionQueue()
  return (
    <AdminPage description={t('attention.subtitle')}>
      <div className="space-y-3">
        <AttentionQueuePanel queue={queue} />
        <RecentDecisionsPanel query={queue.quarantineQuery} />
      </div>
    </AdminPage>
  )
}
