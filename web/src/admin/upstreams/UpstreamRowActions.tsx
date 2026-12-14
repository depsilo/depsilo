import { useTranslation } from 'react-i18next'

import Icon from '@/components/Icon'
import type { UpstreamItem } from '@/components/UpstreamCard'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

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

function IconAction({ label, icon, onClick, busy, disabled, className }: { label: string; icon: 'refresh' | 'progress_activity' | 'edit' | 'delete'; onClick: () => void; busy?: boolean; disabled?: boolean; className?: string }) {
  return (
    <Tooltip>
      <TooltipTrigger render={
        <Button type="button" variant="ghost" size="icon-xs" data-icon-button aria-label={label} aria-busy={busy || undefined} disabled={disabled} className={className} onClick={onClick} />
      }>
        <Icon name={icon} size="sm" className={icon === 'progress_activity' ? 'animate-spin motion-reduce:animate-none' : undefined} />
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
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
        <IconAction
          label={t('upstreams.checkNamed', { name: upstream.name })}
          icon={rowChecking ? 'progress_activity' : 'refresh'}
          busy={rowChecking}
          disabled={checkingAll || rowChecking}
          onClick={() => onCheck(id)}
        />
      )}
      <IconAction label={t('upstreams.editNamed', { name: upstream.name })} icon="edit" onClick={() => onEdit(upstream)} />
      {id !== undefined && (
        <IconAction
          label={t('upstreams.deleteNamed', { name: upstream.name })}
          icon="delete"
          className="hover:text-danger-text focus-visible:text-danger-text"
          onClick={() => onDelete(upstream)}
        />
      )}
    </span>
  )
}
