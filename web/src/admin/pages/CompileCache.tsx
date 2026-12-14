import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { ClientConfigDialog, CreateCredentialDialog } from '@/admin/cache/CompileDialogs'
import CompileCredentialsPanel from '@/admin/cache/CompileCredentialsPanel'
import { CompileEndpointsPanel, CompileGuidePanel, type CopiedValue } from '@/admin/cache/CompileSidePanels'
import CompileStatusPanel from '@/admin/cache/CompileStatusPanel'
import { AdminGrid } from '@/admin/components/AdminGrid'
import AdminPage from '@/admin/components/AdminPage'
import ConfirmActionDialog from '@/admin/components/ConfirmActionDialog'
import RefreshControl from '@/admin/components/RefreshControl'
import { dangerOnHover } from '@/admin/components/RowIconAction'
import Icon from '@/components/Icon'
import { useAppToast } from '@/components/Toast'
import { Button } from '@/components/ui/button'
import { usePrincipal } from '@/hooks/usePrincipal'
import { useTransientState } from '@/hooks/useTransientFlag'
import { adminApi } from '@/lib/api'
import type { CompileCacheCredential, CreateCompileCacheCredentialRequest } from '@/lib/adminApi.types'
import { getApiError } from '@/lib/apiError'
import { copyText } from '@/lib/clipboard'
import { formatBytes } from '@/lib/utils'
import '@/admin/cache/cache.css'

const DEFAULT_FORM: CreateCompileCacheCredentialRequest = { name: '', namespace: '', permissions: 'readwrite', ttl_days: 30 }
const NAMESPACE_PATTERN = /^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/

interface OneTimeClientConfigurations {
  ccache: string
  sccache: string
}

export default function CompileCache() {
  const { t, i18n } = useTranslation()
  const queryClient = useQueryClient()
  const toast = useAppToast()
  const { canWrite, canManageCredentials } = usePrincipal()
  const [createOpen, setCreateOpen] = useState(false)
  const [form, setForm] = useState<CreateCompileCacheCredentialRequest>(DEFAULT_FORM)
  const [clientConfigurations, setClientConfigurations] = useState<OneTimeClientConfigurations | null>(null)
  const [copiedValue, showCopiedValue, resetCopiedValue] = useTransientState<CopiedValue | null>(null)
  const [revokeTarget, setRevokeTarget] = useState<CompileCacheCredential | null>(null)
  const [cleanupOpen, setCleanupOpen] = useState(false)
  const [credentialFilter, setCredentialFilter] = useState('all')
  const [client, setClient] = useState<'ccache' | 'sccache'>('ccache')

  const statusQuery = useQuery({
    queryKey: ['admin', 'compile-cache', 'status'],
    queryFn: ({ signal }) => adminApi.getCompileCacheStatus({ signal }),
    retry: false,
    refetchInterval: 30000,
  })
  const credentialsQuery = useQuery({
    queryKey: ['admin', 'compile-cache', 'credentials'],
    queryFn: ({ signal }) => adminApi.listCompileCacheCredentials({ signal }),
    retry: false,
  })

  const status = statusQuery.data?.data
  const now = Math.max(statusQuery.dataUpdatedAt, credentialsQuery.dataUpdatedAt)
  const numberFormatter = new Intl.NumberFormat(i18n.resolvedLanguage ?? i18n.language)

  const createMutation = useMutation({
    mutationFn: async (request: CreateCompileCacheCredentialRequest) => {
      const response = await adminApi.createCompileCacheCredential(request)
      // Keep the one-time secret in page memory only. Returning it here would
      // retain it in React Query's mutation cache after the dialog is closed.
      setClientConfigurations({ ccache: response.data.ccache_remote_storage, sccache: response.data.sccache_config })
    },
    onSuccess: () => {
      setCreateOpen(false)
      setForm(DEFAULT_FORM)
      void queryClient.invalidateQueries({ queryKey: ['admin', 'compile-cache', 'credentials'] })
    },
  })

  const revokeMutation = useMutation({
    mutationFn: (id: number) => adminApi.deleteCompileCacheCredential(id),
    onSuccess: () => {
      toast.show({ tone: 'success', message: t('compileCache.revokeSuccess') })
      setRevokeTarget(null)
    },
    onSettled: () => { void queryClient.invalidateQueries({ queryKey: ['admin', 'compile-cache', 'credentials'] }) },
  })

  const cleanupMutation = useMutation({
    mutationFn: async () => (await adminApi.cleanupCompileCache()).data,
    onSuccess: (result) => {
      toast.show({ tone: 'success', message: t('compileCache.cleanupSuccess', { count: result.removed_entries, bytes: formatBytes(result.reclaimed_bytes) }) })
      setCleanupOpen(false)
    },
    onSettled: () => { void queryClient.invalidateQueries({ queryKey: ['admin', 'compile-cache', 'status'] }) },
  })

  const normalizedName = form.name.trim()
  const normalizedNamespace = form.namespace.trim().toLowerCase()
  const formValid = normalizedName.length > 0 && normalizedName.length <= 128 && NAMESPACE_PATTERN.test(normalizedNamespace)

  function openCreateDialog() {
    createMutation.reset()
    setForm(DEFAULT_FORM)
    setCreateOpen(true)
  }
  function closeCreateDialog() {
    if (createMutation.isPending) return
    setCreateOpen(false)
    setForm(DEFAULT_FORM)
    createMutation.reset()
  }
  function handleCreate(event: FormEvent) {
    event.preventDefault()
    if (!canManageCredentials || !formValid) return
    createMutation.mutate({ ...form, name: normalizedName, namespace: normalizedNamespace })
  }
  function closeClientConfigurations() {
    setClientConfigurations(null)
    resetCopiedValue()
    createMutation.reset()
  }
  async function copyValue(value: string, target: CopiedValue) {
    if (!await copyText(value)) return
    showCopiedValue(target)
  }
  function refreshAll() {
    void statusQuery.refetch()
    void credentialsQuery.refetch()
  }

  const isRefreshing = statusQuery.isFetching || credentialsQuery.isFetching
  const credentialsPanel = (
    <CompileCredentialsPanel
      query={credentialsQuery}
      now={now}
      filter={credentialFilter}
      onFilterChange={setCredentialFilter}
      canWrite={canWrite}
      canManageCredentials={canManageCredentials}
      enabled={Boolean(status?.enabled)}
      revokePending={revokeMutation.isPending}
      onCreate={openCreateDialog}
      onRevoke={credential => { revokeMutation.reset(); setRevokeTarget(credential) }}
    />
  )
  const main = (
    <div className="cw-stack">
      <CompileStatusPanel query={statusQuery} numberFormatter={numberFormatter} />
      {credentialsPanel}
    </div>
  )

  return (
    <AdminPage
      description={t('compileCache.subtitle')}
      actions={(
        <>
          <RefreshControl updatedAt={now} fetching={isRefreshing} onRefresh={refreshAll} />
          {canWrite && (
            <Button type="button" variant="outline" size="sm" className={dangerOnHover} disabled={!status?.enabled} onClick={() => { cleanupMutation.reset(); setCleanupOpen(true) }}>
              <Icon name="delete_sweep" size="sm" />
              {t('compileCache.cleanup')}
            </Button>
          )}
        </>
      )}
    >
      <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {copiedValue ? t('compileCache.copied') : ''}
      </span>
      {/* The side column (endpoints, how to connect) exists only for an enabled service. */}
      {status?.enabled ? (
        <AdminGrid layout="main-side">
          {main}
          <div className="cw-stack">
            <CompileEndpointsPanel endpoints={status.endpoints} copied={copiedValue} onCopy={(value, target) => { void copyValue(value, target) }} />
            <CompileGuidePanel />
          </div>
        </AdminGrid>
      ) : main}

      <CreateCredentialDialog
        open={createOpen}
        form={form}
        onFormChange={setForm}
        valid={formValid}
        pending={createMutation.isPending}
        canManage={canManageCredentials}
        errorMessage={createMutation.isError ? getApiError(createMutation.error).message : null}
        onClose={closeCreateDialog}
        onSubmit={handleCreate}
      />
      <ClientConfigDialog
        configurations={clientConfigurations}
        client={client}
        onClientChange={setClient}
        copied={copiedValue}
        onCopy={(value, target) => { void copyValue(value, target) }}
        onClose={closeClientConfigurations}
      />
      <ConfirmActionDialog
        open={revokeTarget !== null}
        title={t('compileCache.revokeTitle')}
        description={t('compileCache.revokeHint', { name: revokeTarget?.name, namespace: revokeTarget?.namespace })}
        cancelLabel={t('cancel')}
        confirmLabel={t('compileCache.confirmRevoke')}
        pendingLabel={t('compileCache.revoking')}
        pending={revokeMutation.isPending}
        errorMessage={revokeMutation.isError ? getApiError(revokeMutation.error).message : undefined}
        onClose={() => { setRevokeTarget(null); revokeMutation.reset() }}
        onConfirm={() => { if (revokeTarget && canManageCredentials) revokeMutation.mutate(revokeTarget.id) }}
      />
      <ConfirmActionDialog
        open={cleanupOpen}
        title={t('compileCache.cleanupTitle')}
        description={t('compileCache.cleanupHint')}
        cancelLabel={t('cancel')}
        confirmLabel={t('compileCache.confirmCleanup')}
        pendingLabel={t('compileCache.cleaning')}
        pending={cleanupMutation.isPending}
        errorMessage={cleanupMutation.isError ? getApiError(cleanupMutation.error).message : undefined}
        onClose={() => { setCleanupOpen(false); cleanupMutation.reset() }}
        onConfirm={() => { if (status?.enabled && canWrite) cleanupMutation.mutate() }}
      />
    </AdminPage>
  )
}
