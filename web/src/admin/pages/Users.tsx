import { useEffect, useState } from 'react'
import type { AxiosResponse } from 'axios'
import { useTranslation } from 'react-i18next'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useListLocale } from '@/admin/components/useListLocale'
import { adminApi, AUTH_SESSION_EXPIRED_EVENT } from '@/lib/api'
import { formatCount } from '@/lib/numberFormat'
import { removeLocalStorage } from '@/lib/storage'
import { formatTime } from '@/lib/utils'
import { copyText } from '@/lib/clipboard'
import { Button } from '@/components/ui/button'
import Icon from '@/components/Icon'
import DataTable from '@/components/DataTable'
import AdminPage from '@/admin/components/AdminPage'
import { AdminPanel, PanelChip } from '@/admin/components/AdminPanel'
import { Notice } from '@/admin/components/Notice'
import { PanelEmpty, PanelError, PanelLoading } from '@/admin/components/PanelState'
import RefreshControl from '@/admin/components/RefreshControl'
import StaleDataNotice from '@/admin/components/StaleDataNotice'
import ConfirmActionDialog from '@/admin/components/ConfirmActionDialog'
import UserFormDialog, { type UserForm } from '@/admin/users/UserFormDialog'
import { TokenFormDialog, TokenResultDialog } from '@/admin/users/TokenDialogs'
import { tokenColumns, userColumns } from '@/admin/users/userColumns'
import { usePrincipal } from '@/hooks/usePrincipal'
import { useTransientState } from '@/hooks/useTransientFlag'
import { getApiError } from '@/lib/apiError'
import type {
  AdminUser,
  APITokenSummary,
  CreateAPITokenRequest,
  CreateUserRequest,
  UpdateUserRequest,
} from '@/lib/adminApi.types'

function upsertUser(current: AxiosResponse<AdminUser[]> | undefined, response: AxiosResponse<AdminUser>): AxiosResponse<AdminUser[]> {
  const user = response.data
  if (!current) return { ...response, data: [user] }
  const exists = current.data.some((item) => item.id === user.id)
  return {
    ...current,
    data: exists ? current.data.map((item) => item.id === user.id ? user : item) : [...current.data, user],
  }
}

const emptyUserForm = (): UserForm => ({ username: '', password: '', role: 'readonly' })
const emptyTokenForm = (): CreateAPITokenRequest => ({ name: '', permissions: 'readonly', ttl: '7d' })

export default function Users() {
  const { t } = useTranslation()
  const locale = useListLocale()
  const queryClient = useQueryClient()
  const { principal, canManageCredentials: canWrite } = usePrincipal()
  const [userDialogOpen, setUserDialogOpen] = useState(false)
  const [editUserId, setEditUserId] = useState<number | null>(null)
  const [userForm, setUserForm] = useState<UserForm>(emptyUserForm)
  const [tokenDialogOpen, setTokenDialogOpen] = useState(false)
  const [tokenForm, setTokenForm] = useState<CreateAPITokenRequest>(emptyTokenForm)
  const [createdToken, setCreatedToken] = useState<string | null>(null)
  const [tokenResultOpen, setTokenResultOpen] = useState(false)
  const [copied, showCopied, resetCopied] = useTransientState(false)
  const [togglingUserIds, setTogglingUserIds] = useState<ReadonlySet<number>>(() => new Set())
  const [disableTarget, setDisableTarget] = useState<AdminUser | null>(null)
  const [revokeTarget, setRevokeTarget] = useState<APITokenSummary | null>(null)
  const [enableFailure, setEnableFailure] = useState<{ user: AdminUser; error: unknown } | null>(null)
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [])

  const usersQuery = useQuery({ queryKey: ['admin', 'users'], queryFn: ({ signal }) => adminApi.listUsers({ signal }), retry: false })
  const tokensQuery = useQuery({ queryKey: ['admin', 'tokens'], queryFn: ({ signal }) => adminApi.listTokens({ signal }), retry: false })
  const usersData = usersQuery.data
  const tokensData = tokensQuery.data
  const users = usersData?.data ?? []
  const tokens = tokensData?.data ?? []
  const isSelf = (user: AdminUser) => user.id === principal?.id

  const createUserMutation = useMutation({ mutationFn: (data: CreateUserRequest) => adminApi.createUser(data), onSuccess: (response) => { queryClient.setQueryData<AxiosResponse<AdminUser[]>>(['admin', 'users'], (current) => upsertUser(current, response)); closeUserDialog() } })
  const updateUserMutation = useMutation({ mutationFn: ({ id, data }: { id: number; data: UpdateUserRequest }) => adminApi.updateUser(id, data), onSuccess: (response, { id, data }) => {
    queryClient.setQueryData<AxiosResponse<AdminUser[]>>(['admin', 'users'], (current) => upsertUser(current, response))
    closeUserDialog()
    if (id === principal?.id && data.password && principal.auth_method === 'jwt') {
      removeLocalStorage('token')
      window.dispatchEvent(new Event(AUTH_SESSION_EXPIRED_EVENT))
    }
  } })
  const toggleUserMutation = useMutation({
    mutationFn: ({ id, enabled }: { id: number; enabled: boolean }) => adminApi.updateUser(id, { enabled }),
    onMutate: ({ id }) => {
      setTogglingUserIds((current) => new Set(current).add(id))
      setEnableFailure(null)
    },
    onSuccess: (response, variables) => {
      queryClient.setQueryData<AxiosResponse<AdminUser[]>>(['admin', 'users'], (current) => upsertUser(current, response))
      if (!variables.enabled) setDisableTarget(null)
    },
    onError: (error, variables) => {
      if (variables.enabled) {
        const user = users.find((item) => item.id === variables.id)
        if (user) setEnableFailure({ user, error })
      }
    },
    onSettled: (_data, _error, { id }) => setTogglingUserIds((current) => {
      const next = new Set(current)
      next.delete(id)
      return next
    }),
  })
  const createTokenMutation = useMutation({
    mutationFn: async (data: CreateAPITokenRequest) => {
      const response = await adminApi.createToken(data)
      // Do not retain the one-time secret in the mutation cache.
      setCreatedToken(response.data.token)
    },
    onSuccess: () => {
      setTokenDialogOpen(false)
      setTokenResultOpen(true)
      setTokenForm(emptyTokenForm())
      void queryClient.invalidateQueries({ queryKey: ['admin', 'tokens'] })
    },
  })
  const deleteTokenMutation = useMutation({
    mutationFn: (id: number) => adminApi.deleteToken(id),
    onSuccess: () => {
      setRevokeTarget(null)
      queryClient.invalidateQueries({ queryKey: ['admin', 'tokens'] })
    },
  })

  function closeUserDialog() { setUserDialogOpen(false); setEditUserId(null); setUserForm(emptyUserForm()) }
  function openCreateUser() { createUserMutation.reset(); setEditUserId(null); setUserForm(emptyUserForm()); setUserDialogOpen(true) }
  function openEditUser(user: AdminUser) { if (user.permission_source && user.permission_source !== 'local') return; updateUserMutation.reset(); setEditUserId(user.id); setUserForm({ username: user.username, password: '', role: user.role }); setUserDialogOpen(true) }
  function openDisableDialog(user: AdminUser) {
    toggleUserMutation.reset()
    setDisableTarget(user)
  }
  function closeDisableDialog() {
    if (toggleUserMutation.isPending) return
    setDisableTarget(null)
    toggleUserMutation.reset()
  }
  function enableUser(user: AdminUser) {
    if (!canWrite) return
    toggleUserMutation.reset()
    toggleUserMutation.mutate({ id: user.id, enabled: true })
  }
  function openTokenDialog() {
    createTokenMutation.reset()
    setTokenForm(emptyTokenForm())
    setTokenDialogOpen(true)
  }
  function closeTokenDialog() {
    if (createTokenMutation.isPending) return
    setTokenDialogOpen(false)
    createTokenMutation.reset()
  }
  function closeTokenResult() {
    setTokenResultOpen(false)
    setCreatedToken(null)
    resetCopied()
    createTokenMutation.reset()
  }
  function openRevokeDialog(token: APITokenSummary) {
    deleteTokenMutation.reset()
    setRevokeTarget(token)
  }
  function closeRevokeDialog() {
    if (deleteTokenMutation.isPending) return
    setRevokeTarget(null)
    deleteTokenMutation.reset()
  }
  function handleUserSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!canWrite) return
    if (editUserId) {
      if (!['local', undefined].includes(users.find(user => user.id === editUserId)?.permission_source)) return
      const data: UpdateUserRequest = {}
      if (editUserId !== principal?.id) data.role = userForm.role
      if (userForm.password) data.password = userForm.password
      updateUserMutation.mutate({ id: editUserId, data })
    } else {
      createUserMutation.mutate(userForm)
    }
  }
  function handleTokenSubmit(e: React.FormEvent) { e.preventDefault(); if (canWrite) createTokenMutation.mutate(tokenForm) }
  async function copyToken() {
    if (!createdToken) return
    if (await copyText(createdToken)) {
      showCopied(true)
    }
  }
  function refreshAll() {
    void usersQuery.refetch()
    void tokensQuery.refetch()
    setNow(Date.now())
  }

  const isUserSaving = createUserMutation.isPending || updateUserMutation.isPending
  const userSaveError = editUserId ? updateUserMutation.error : createUserMutation.error
  const usersApiError = getApiError(usersQuery.error)
  const tokensApiError = getApiError(tokensQuery.error)
  const updatedAt = Math.max(usersQuery.dataUpdatedAt, tokensQuery.dataUpdatedAt)

  const userTable = userColumns({
    t, canWrite, isSelf, toggling: togglingUserIds,
    onEdit: openEditUser,
    onToggle: (user) => { if (user.enabled) openDisableDialog(user); else enableUser(user) },
  })
  const tokenTable = tokenColumns({
    t, canWrite, users, knownUsers: usersQuery.isError ? undefined : usersData?.data, now, onRevoke: openRevokeDialog,
  })

  return (
    <AdminPage
      description={t('users.subtitle')}
      actions={<>
        <RefreshControl updatedAt={updatedAt} fetching={usersQuery.isFetching || tokensQuery.isFetching} onRefresh={refreshAll} />
        {canWrite && <Button onClick={openCreateUser} size="sm"><Icon name="person_add" size="sm" />{t('users.addUser')}</Button>}
      </>}
    >
    <div className="space-y-3">
      {!canWrite && principal?.can_write && <Notice tone="info">{t('account.credentialRestriction')}</Notice>}
      <AdminPanel
        title={t('users.title')}
        chip={usersData && <PanelChip>{formatCount(users.length, locale)}</PanelChip>}
        flush
        data-users-panel
      >
        {usersQuery.isPending ? (
          <PanelLoading rows={4} head />
        ) : usersQuery.isError && !usersData ? (
          <PanelError message={usersApiError.status === 403 ? t('common.permissionDenied') : usersApiError.message} onRetry={() => { void usersQuery.refetch() }} />
        ) : (
          <>
            {(usersQuery.isRefetchError || enableFailure) && (
              <div className="space-y-2 p-3 shadow-[inset_0_-1px_0_var(--divider)]">
                {usersQuery.isRefetchError && <StaleDataNotice refreshing={usersQuery.isFetching} onRefresh={() => usersQuery.refetch()} />}
                {enableFailure && (
                  <Notice
                    tone="danger"
                    title={t('users.enableFailed', { name: enableFailure.user.username })}
                    action={<>
                      <Button type="button" variant="outline" size="sm" disabled={togglingUserIds.has(enableFailure.user.id)} onClick={() => enableUser(enableFailure.user)}>{t('common.retry')}</Button>
                      <Button type="button" variant="ghost" size="sm" disabled={togglingUserIds.has(enableFailure.user.id)} onClick={() => setEnableFailure(null)}>{t('common.close')}</Button>
                    </>}
                  >
                    <p>{getApiError(enableFailure.error).message}</p>
                  </Notice>
                )}
              </div>
            )}
            {users.length === 0 ? (
              <PanelEmpty icon="group" title={t('users.noUsers')} />
            ) : (
              <DataTable columns={userTable} data={users.map((user) => ({ ...user }))} rowKey={(row) => row.id as number} ariaLabel={t('users.table')} minWidth={760} />
            )}
          </>
        )}
      </AdminPanel>

      <AdminPanel
        title={t('users.apiTokensTitle')}
        chip={tokensData && <PanelChip>{formatCount(tokens.length, locale)}</PanelChip>}
        action={canWrite ? <Button variant="outline" size="xs" onClick={openTokenDialog}><Icon name="key" size="sm" />{t('users.generateToken')}</Button> : undefined}
        flush
        data-tokens-panel
      >
        {tokensQuery.isPending ? (
          <PanelLoading rows={3} head />
        ) : tokensQuery.isError && !tokensData ? (
          <PanelError message={tokensApiError.status === 403 ? t('common.permissionDenied') : tokensApiError.message} onRetry={() => { void tokensQuery.refetch() }} />
        ) : (
          <>
            {tokensQuery.isRefetchError && (
              <div className="p-3 shadow-[inset_0_-1px_0_var(--divider)]">
                <StaleDataNotice refreshing={tokensQuery.isFetching} onRefresh={() => tokensQuery.refetch()} />
              </div>
            )}
            {tokens.length === 0 ? (
              <PanelEmpty icon="key" title={t('users.noTokens')} hint={t('users.noTokensHint')} />
            ) : (
              <DataTable columns={tokenTable} data={tokens.map((token) => ({ ...token }))} rowKey={(row) => row.id as number} ariaLabel={t('users.tokensTable')} minWidth={760} />
            )}
          </>
        )}
      </AdminPanel>

      <UserFormDialog
        open={userDialogOpen}
        editUserId={editUserId}
        self={editUserId !== null && editUserId === principal?.id}
        form={userForm}
        onChange={setUserForm}
        saving={isUserSaving}
        canWrite={canWrite}
        error={userSaveError ? getApiError(userSaveError).message : null}
        onSubmit={handleUserSubmit}
        onClose={closeUserDialog}
      />
      <TokenFormDialog
        open={tokenDialogOpen}
        ownerName={principal?.username}
        form={tokenForm}
        onChange={setTokenForm}
        pending={createTokenMutation.isPending}
        canWrite={canWrite}
        error={createTokenMutation.isError ? getApiError(createTokenMutation.error).message : null}
        onSubmit={handleTokenSubmit}
        onClose={closeTokenDialog}
      />
      <TokenResultDialog open={tokenResultOpen} token={createdToken} copied={copied} onCopy={() => { void copyToken() }} onClose={closeTokenResult} />

      <ConfirmActionDialog
        open={disableTarget !== null}
        title={t('users.disableNamed', { name: disableTarget?.username ?? '' })}
        description={t('users.disableImpact', { name: disableTarget?.username ?? '' })}
        details={disableTarget ? [
          { label: t('users.user'), value: disableTarget.username },
          { label: t('users.role'), value: t(disableTarget.role === 'admin' ? 'users.admin' : 'users.readonly') },
          { label: t('common.status'), value: t('users.enabled') },
        ] : []}
        cancelLabel={t('cancel')}
        confirmLabel={t('users.disableNamed', { name: disableTarget?.username ?? '' })}
        pendingLabel={t('users.disabling')}
        pending={toggleUserMutation.isPending && disableTarget !== null}
        errorMessage={disableTarget && toggleUserMutation.isError ? getApiError(toggleUserMutation.error).message : null}
        onClose={closeDisableDialog}
        onConfirm={() => {
          if (disableTarget && canWrite) toggleUserMutation.mutate({ id: disableTarget.id, enabled: false })
        }}
      />

      <ConfirmActionDialog
        open={revokeTarget !== null}
        title={t('users.revokeTitle')}
        description={t('users.revokeImpact', { name: revokeTarget?.name ?? '' })}
        details={revokeTarget ? [
          { label: t('name'), value: revokeTarget.name },
          { label: t('users.permissions'), value: t(revokeTarget.permissions === 'readwrite' ? 'users.readwrite' : 'users.readonly') },
          { label: t('users.expiresAt'), value: revokeTarget.expires_at ? formatTime(revokeTarget.expires_at) : t('users.neverExpires') },
        ] : []}
        cancelLabel={t('cancel')}
        confirmLabel={t('users.confirmRevoke')}
        pendingLabel={t('users.revoking')}
        pending={deleteTokenMutation.isPending}
        errorMessage={revokeTarget && deleteTokenMutation.isError ? getApiError(deleteTokenMutation.error).message : null}
        onClose={closeRevokeDialog}
        onConfirm={() => {
          if (revokeTarget && canWrite) deleteTokenMutation.mutate(revokeTarget.id)
        }}
      />
    </div>
    </AdminPage>
  )
}
