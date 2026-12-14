import { useTranslation } from 'react-i18next'

import RowIconAction from '@/admin/components/RowIconAction'
import type { UpstreamItem } from '@/components/UpstreamCard'

interface UpstreamRowActionsProps {
  upstream: UpstreamItem
  /** A check of every Upstream is running. */
  checkingAll: boolean
  /** This row's own check is running. */
  rowChecking: boolean
  onCheck: (id: number) => void
  onEdit: (upstream: UpstreamItem) => void
  onDelete: (upstream: UpstreamItem) => void
}

/**
 * A row's check, edit and delete icons (write roles only). Neutral ghost
 * icons; delete takes the danger colour only on hover and focus and confirms
 * in a dialog, as on Package Rules.
 */
export default function UpstreamRowActions({ upstream, checkingAll, rowChecking, onCheck, onEdit, onDelete }: UpstreamRowActionsProps) {
  const { t } = useTranslation()
  const id = upstream.id
  return (
    <span className="up-row-actions">
      {id !== undefined && (
        <RowIconAction
          label={t('upstreams.checkNamed', { name: upstream.name })}
          icon="refresh"
          busy={rowChecking}
          disabled={checkingAll || rowChecking}
          onClick={() => onCheck(id)}
        />
      )}
      <RowIconAction label={t('upstreams.editNamed', { name: upstream.name })} icon="edit" onClick={() => onEdit(upstream)} />
      {id !== undefined && (
        <RowIconAction
          label={t('upstreams.deleteNamed', { name: upstream.name })}
          icon="delete"
          danger
          onClick={() => onDelete(upstream)}
        />
      )}
    </span>
  )
}
