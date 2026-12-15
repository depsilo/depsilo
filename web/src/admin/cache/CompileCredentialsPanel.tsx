import type { UseQueryResult } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { AdminPanel, PanelChip } from '@/admin/components/AdminPanel'
import { MarkWord } from '@/admin/components/MarkWord'
import { Notice } from '@/admin/components/Notice'
import { PanelEmpty, PanelError, PanelLoading } from '@/admin/components/PanelState'
import { dangerOnHover } from '@/admin/components/RowIconAction'
import StaleDataNotice from '@/admin/components/StaleDataNotice'
import { useListLocale } from '@/admin/components/useListLocale'
import DataTable from '@/components/DataTable'
import Icon from '@/components/Icon'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { NativeSelect } from '@/components/ui/native-select'
import type { adminApi } from '@/lib/api'
import type { CompileCacheCredential, CompileCachePermissions } from '@/lib/adminApi.types'
import { getApiError } from '@/lib/apiError'
import { formatCount } from '@/lib/numberFormat'
import { formatTime } from '@/lib/utils'

import './cache.css'

type CredentialsQuery = UseQueryResult<Awaited<ReturnType<typeof adminApi.listCompileCacheCredentials>>>

interface CompileCredentialsPanelProps {
  query: CredentialsQuery
  /** The newest read of either query, so 即将过期 and 已过期 follow the data rather than the wall clock. */
  now: number
  filter: string
  onFilterChange: (value: string) => void
  canWrite: boolean
  canManageCredentials: boolean
  /** The service is enabled; credentials are created only then. */
  enabled: boolean
  revokePending: boolean
  onCreate: () => void
  onRevoke: (credential: CompileCacheCredential) => void
}

/** 构建凭据: one flush panel, the create action in the header bar and the filter in a sub-row under it. */
export default function CompileCredentialsPanel({ query, now, filter, onFilterChange, canWrite, canManageCredentials, enabled, revokePending, onCreate, onRevoke }: CompileCredentialsPanelProps) {
  const { t } = useTranslation()
  const locale = useListLocale()
  const response = query.data
  const credentials = response?.data.items ?? []
  const filtered = credentials.filter(credential => filter === 'all' || (filter === 'expired') === Boolean(credential.expires_at && new Date(credential.expires_at).getTime() <= now))
  const error = getApiError(query.error)
  const createButton = (size: 'sm' | 'xs') => (
    <Button type="button" size={size} disabled={!enabled} onClick={onCreate}>
      <Icon name="add" size="sm" />
      {t('compileCache.createCredential')}
    </Button>
  )

  const columns = [
    { key: 'name', label: t('name'), render: (value: unknown) => <span className="font-medium text-foreground">{value as string}</span> },
    { key: 'namespace', label: t('compileCache.namespace'), render: (value: unknown) => <code className="font-mono text-[12px] leading-[18px] text-foreground-2">{value as string}</code> },
    {
      key: 'permissions',
      label: t('compileCache.permissions'),
      render: (value: unknown) => {
        const permissions = value as CompileCachePermissions
        return <Badge variant={permissions === 'readwrite' ? 'success' : 'neutral'}>{t(permissions === 'readwrite' ? 'compileCache.readwrite' : 'compileCache.readonly')}</Badge>
      },
    },
    {
      key: 'last_used_at',
      label: t('compileCache.lastUsed'),
      render: (value: unknown) => <span className="cw-time">{value ? formatTime(value as string) : t('compileCache.neverUsed')}</span>,
    },
    {
      key: 'expires_at',
      label: t('compileCache.credentialStatus'),
      render: (value: unknown) => {
        const expired = Boolean(value && new Date(value as string).getTime() <= now)
        const expiring = Boolean(value && !expired && new Date(value as string).getTime() - now < 7 * 86400000)
        return (
          <div className="flex flex-wrap items-baseline gap-x-2">
            <MarkWord kind={expired ? 'standby' : expiring ? 'slow' : 'ok'}>{t(expired ? 'compileCache.expired' : expiring ? 'compileCache.expiring' : 'compileCache.active')}</MarkWord>
            <span className="cw-sub tabular-nums">{value ? formatTime(value as string) : t('compileCache.neverExpires')}</span>
          </div>
        )
      },
    },
    {
      key: 'id',
      label: t('actions'),
      actions: true,
      render: (_value: unknown, row: CompileCacheCredential & Record<string, unknown>) => canManageCredentials ? (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className={dangerOnHover}
          disabled={revokePending}
          aria-label={t('compileCache.revokeNamed', { name: row.name })}
          onClick={(event) => { event.stopPropagation(); onRevoke(row) }}
        >
          {t('compileCache.revoke')}
        </Button>
      ) : null,
    },
  ]

  let body
  if (query.isPending) body = <PanelLoading rows={3} head />
  else if (query.isError && !response) {
    body = <PanelError message={error.status === 403 ? t('common.permissionDenied') : t('compileCache.credentialsLoadError')} onRetry={() => { void query.refetch() }} />
  } else if (credentials.length === 0) {
    body = (
      <PanelEmpty
        className="min-h-40"
        icon="key"
        title={t('compileCache.noCredentials')}
        hint={t('compileCache.noCredentialsHint') || undefined}
        action={canManageCredentials && enabled ? createButton('sm') : undefined}
      />
    )
  } else {
    body = (
      <>
        <DataTable columns={columns} data={filtered.map(credential => ({ ...credential }))} rowKey={row => row.id as number} ariaLabel={t('compileCache.credentialsTable')} minWidth={740} />
        <p className="cw-note">{t('compileCache.credentialsHint')}</p>
      </>
    )
  }

  return (
    <AdminPanel
      title={t('compileCache.credentialsTitle')}
      chip={response && credentials.length > 0 ? <PanelChip>{formatCount(credentials.length, locale)}</PanelChip> : undefined}
      action={canManageCredentials && credentials.length > 0 ? createButton('xs') : undefined}
      flush
      data-compile-cache-credentials
    >
      {/* The filter is a sub-row under the header bar (a list's subbar), so the bar keeps its 36px controls. */}
      {credentials.length > 0 && (
        <div className="admin-list-subbar">
          <NativeSelect controlSize="sm" className="admin-list-select" aria-label={t('compileCache.credentialStatus')} value={filter} onChange={event => onFilterChange(event.target.value)}>
            <option value="all">{t('compileCache.allCredentials')}</option>
            <option value="active">{t('compileCache.active')}</option>
            <option value="expired">{t('compileCache.expired')}</option>
          </NativeSelect>
        </div>
      )}
      {((canWrite && !canManageCredentials) || (response && query.isRefetchError)) && (
        <div className="space-y-2 px-3 pt-2">
          {canWrite && !canManageCredentials && <Notice tone="info">{t('account.credentialRestriction')}</Notice>}
          {response && query.isRefetchError && <StaleDataNotice message={t('compileCache.credentialsStale')} refreshing={query.isFetching} onRefresh={() => query.refetch()} />}
        </div>
      )}
      {body}
    </AdminPanel>
  )
}
