import { useTranslation } from 'react-i18next'

import Icon from '@/components/Icon'
import { Button } from '@/components/ui/button'
import type { BlocklistSyncRequest } from '@/lib/adminApi.types'

interface BlocklistActionsProps {
  canSync: boolean
  pending: BlocklistSyncRequest | null
  onAddOverride: () => void
  onFullCheck: () => void
  onSync: () => void
}

/** The dataset panel's footer: add an override, a full check, and Sync now (the one primary). */
export default function BlocklistActions({ canSync, pending, onAddOverride, onFullCheck, onSync }: BlocklistActionsProps) {
  const { t } = useTranslation()
  const syncingAll = pending !== null && !pending.ecosystem && !pending.full
  return (
    <div className="flex w-full flex-wrap items-center justify-end gap-2">
      <Button size="sm" variant="outline" onClick={onAddOverride}>
        <Icon name="add" size="sm" /> {t('quarantine.blocklist.add_override')}
      </Button>
      <Button size="sm" variant="outline" disabled={!canSync || pending !== null} onClick={onFullCheck}>
        <Icon name="rule" size="sm" /> {t('quarantine.blocklist.full_check')}
      </Button>
      <Button size="sm" onClick={onSync} aria-busy={syncingAll || undefined} disabled={!canSync || pending !== null}>
        <Icon name="sync" size="sm" /> {syncingAll ? t('quarantine.blocklist.syncing') : t('quarantine.blocklist.sync_now')}
      </Button>
    </div>
  )
}
