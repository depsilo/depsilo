import type { TFunction } from 'i18next'

import { MarkWord } from '@/admin/components/MarkWord'
import RowIconAction, { dangerOnHover } from '@/admin/components/RowIconAction'
import type { StatusMarkKind } from '@/components/StatusMark'
import { Button } from '@/components/ui/button'
import type { AdminUser, APITokenSummary } from '@/lib/adminApi.types'
import { tokenStatus } from '@/lib/tokenStatus'
import { formatTime } from '@/lib/utils'


type UserRow = AdminUser & Record<string, unknown>
type TokenRow = APITokenSummary & Record<string, unknown>

const muted = 'text-[12px] leading-[18px] tabular-nums text-muted-foreground'
const slot = <span aria-hidden="true" className="inline-block size-[var(--ui-btn-icon-xs)] flex-none" />
const isLocal = (user: AdminUser) => !user.permission_source || user.permission_source === 'local'

interface UserColumnOptions {
  t: TFunction
  canWrite: boolean
  isSelf: (user: AdminUser) => boolean
  toggling: ReadonlySet<number>
  onEdit: (user: AdminUser) => void
  onToggle: (user: AdminUser) => void
}

export function userColumns({ t, canWrite, isSelf, toggling, onEdit, onToggle }: UserColumnOptions) {
  return [
    {
      key: 'username', label: t('users.user'), render: (_v: unknown, row: UserRow) => (
        <span className="flex min-w-0 items-center gap-2">
          <span aria-hidden="true" className="flex size-6 flex-none items-center justify-center rounded-[var(--ui-radius-sm)] bg-[var(--brand-soft)] text-[12px] leading-[18px] font-semibold text-[var(--brand-text)]">
            {row.username?.[0]?.toUpperCase() || '?'}
          </span>
          <span className="truncate font-medium text-foreground">{row.username}</span>
        </span>
      ),
    },
    { key: 'role', label: t('users.role'), render: (v: unknown) => t(v === 'admin' ? 'users.admin' : 'users.readonly') },
    {
      key: 'enabled', label: t('common.status'), render: (v: unknown) => (
        <MarkWord kind={v ? 'ok' : 'standby'}>{v ? t('users.enabled') : t('users.disabled')}</MarkWord>
      ),
    },
    {
      key: 'permission_source', label: t('account.permissionSource'), optional: true, render: (v: unknown) => (
        <span className="text-foreground-2">{t(v && v !== 'local' ? 'account.externalSource' : 'account.localSource')}</span>
      ),
    },
    { key: 'last_login_at', label: t('users.lastLogin'), render: (v: unknown) => <span className={muted}>{v ? formatTime(v as string) : '—'}</span> },
    { key: 'created_at', label: t('users.createdAt'), optional: true, render: (v: unknown) => <span className={muted}>{v ? formatTime(v as string) : '—'}</span> },
    {
      key: 'id', label: t('actions'), actions: true, render: (_v: unknown, row: UserRow) => canWrite ? (
        <span className="flex items-center gap-1">
          {/* Fixed slots: an absent action keeps its place, so each icon holds its column across rows. */}
          {isLocal(row) ? <RowIconAction label={t('users.editNamed', { name: row.username })} icon="edit" onClick={() => onEdit(row)} /> : slot}
          {isSelf(row) ? slot : (
            <RowIconAction
              label={t(row.enabled ? 'users.disableNamed' : 'users.enableNamed', { name: row.username })}
              icon={row.enabled ? 'person_off' : 'person'}
              busy={toggling.has(row.id)}
              disabled={toggling.has(row.id)}
              danger={row.enabled}
              onClick={() => onToggle(row)}
            />
          )}
        </span>
      ) : null,
    },
  ]
}

const TOKEN_MARK: Record<ReturnType<typeof tokenStatus>, StatusMarkKind> = {
  active: 'ok', expired: 'down-warning', unknown: 'unknown', ownerDisabled: 'down-warning',
  ownerMissing: 'down-warning', externalOwner: 'down-warning', restricted: 'slow',
}

interface TokenColumnOptions {
  t: TFunction
  canWrite: boolean
  users: AdminUser[]
  /** The users list, or undefined while it cannot be trusted (its read failed). */
  knownUsers: AdminUser[] | undefined
  now: number
  onRevoke: (token: APITokenSummary) => void
}

export function tokenColumns({ t, canWrite, users, knownUsers, now, onRevoke }: TokenColumnOptions) {
  return [
    { key: 'name', label: t('name'), render: (v: unknown) => <span className="font-medium text-foreground">{v as string}</span> },
    { key: 'user_id', label: t('users.owner'), render: (v: unknown) => users.find(user => user.id === v)?.username ?? t('users.ownerUnknown', { id: v }) },
    {
      key: 'status', label: t('common.status'), render: (_v: unknown, row: TokenRow) => {
        const state = tokenStatus(row, knownUsers, now)
        return <MarkWord kind={TOKEN_MARK[state]}>{t(`users.tokenStates.${state}`)}</MarkWord>
      },
    },
    { key: 'permissions', label: t('users.declaredPermissions'), render: (v: unknown) => t(v === 'readwrite' ? 'users.readwrite' : 'users.readonly') },
    { key: 'last_used_at', label: t('users.lastUsed'), render: (v: unknown) => <span className={muted}>{v ? formatTime(v as string) : t('users.neverUsed')}</span> },
    { key: 'expires_at', label: t('users.expiresAt'), optional: true, render: (v: unknown) => <span className={muted}>{v ? formatTime(v as string) : t('users.neverExpires')}</span> },
    {
      key: 'id', label: t('actions'), actions: true, render: (_v: unknown, row: TokenRow) => canWrite ? (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className={dangerOnHover}
          onClick={(event) => { event.stopPropagation(); onRevoke(row) }}
        >
          {t('users.revoke')}
        </Button>
      ) : null,
    },
  ]
}
