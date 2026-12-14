import { useMemo } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import CascadeBindings from '@/admin/cascade/CascadeBindings'
import CascadeConfigForm from '@/admin/cascade/CascadeConfigForm'
import CascadeQuickConnect from '@/admin/cascade/CascadeQuickConnect'
import CascadeTopology from '@/admin/cascade/CascadeTopology'
import { AdminGrid } from '@/admin/components/AdminGrid'
import AdminPage from '@/admin/components/AdminPage'
import { AdminPanel } from '@/admin/components/AdminPanel'
import { Notice } from '@/admin/components/Notice'
import { PanelError, PanelLoading } from '@/admin/components/PanelState'
import RefreshControl from '@/admin/components/RefreshControl'
import StaleDataNotice from '@/admin/components/StaleDataNotice'
import { useAppToast } from '@/components/Toast'
import { usePrincipal } from '@/hooks/usePrincipal'
import { adminApi } from '@/lib/api'
import { getApiError } from '@/lib/apiError'
import type { AdminUpstream, UpstreamMutationRequest } from '@/lib/adminApi.types'

export default function Cascade() {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const toast = useAppToast()
  const { canWrite, canManageCredentials } = usePrincipal()

  const infoQuery = useQuery({
    queryKey: ['admin', 'cascade'],
    queryFn: async ({ signal }) => (await adminApi.getCascadeInfo({ signal })).data,
    retry: false,
    staleTime: 30_000,
  })
  const upstreamsQuery = useQuery({
    queryKey: ['admin', 'upstreams'],
    queryFn: async ({ signal }) => (await adminApi.listUpstreams({ signal })).data,
    retry: false,
  })
  const configQuery = useQuery({
    queryKey: ['admin', 'cascade-config'],
    queryFn: async ({ signal }) => (await adminApi.getCascadeConfig({ signal })).data,
    retry: false,
    staleTime: 30_000,
  })

  const info = infoQuery.data
  const config = configQuery.data
  const upstreams = useMemo(() => upstreamsQuery.data?.items ?? [], [upstreamsQuery.data])
  const boundUpstreams = useMemo(
    () => upstreams.filter(upstream => (upstream.via ?? '').trim() !== ''),
    [upstreams],
  )
  const peerNames = useMemo(
    () => new Set((info?.peers ?? []).map(peer => peer.name)),
    [info],
  )
  const unresolved = useMemo(
    () => boundUpstreams.filter(upstream => !peerNames.has(upstream.via ?? '')),
    [boundUpstreams, peerNames],
  )
  const showStale = Boolean(info && (infoQuery.isRefetchError || upstreamsQuery.isRefetchError || configQuery.isRefetchError))
  const loadError = getApiError(infoQuery.error)

  const rebindMutation = useMutation({
    mutationFn: ({ id, request }: { id: number; request: UpstreamMutationRequest }) =>
      adminApi.updateUpstream(id, request),
    onSuccess: ({ data }) => {
      toast.show({
        tone: 'success',
        message: t('cascade.rebindSaved', {
          name: data.name,
          target: data.via ? data.via : t('cascade.viaDirect'),
        }),
      })
      void queryClient.invalidateQueries({ queryKey: ['admin', 'upstreams'] })
      void queryClient.invalidateQueries({ queryKey: ['admin', 'cascade'] })
    },
    onError: (error) => {
      toast.show({
        tone: 'danger',
        message: t('cascade.rebindFailed', { reason: getApiError(error).message }),
      })
    },
  })

  function rebindUpstream(upstream: AdminUpstream, via: string) {
    rebindMutation.mutate({
      id: upstream.id,
      request: {
        adapter_type: upstream.adapter_type,
        name: upstream.name,
        url: upstream.url,
        proxy: upstream.proxy,
        priority: upstream.priority,
        probe_mode: upstream.probe_mode,
        probe_interval: upstream.probe_interval,
        via,
      },
    })
  }


  const fetching = infoQuery.isFetching || upstreamsQuery.isFetching || configQuery.isFetching
  const configError = getApiError(configQuery.error)
  const showNotices = !canWrite || (config && !config.config_writable) || config?.pending_restart || showStale
  const invalidateAll = () => {
    void queryClient.invalidateQueries({ queryKey: ['admin', 'cascade-config'] })
    void queryClient.invalidateQueries({ queryKey: ['admin', 'cascade'] })
    void queryClient.invalidateQueries({ queryKey: ['admin', 'upstreams'] })
  }

  return (
    <AdminPage
      description={t('cascade.subtitle')}
      actions={(
        <RefreshControl
          updatedAt={infoQuery.dataUpdatedAt}
          fetching={fetching}
          onRefresh={() => {
            void infoQuery.refetch()
            void upstreamsQuery.refetch()
            void configQuery.refetch()
          }}
        />
      )}
    >
      <div className="space-y-3">
        {infoQuery.isPending ? (
          <AdminPanel title={t('cascade.runtimeTitle')}>
            <PanelLoading rows={4} density="compact" />
          </AdminPanel>
        ) : infoQuery.isError && !info ? (
          <AdminPanel title={t('cascade.runtimeTitle')}>
            <PanelError
              message={loadError.status === 403 ? t('common.permissionDenied') : t('cascade.loadError')}
              onRetry={() => { void infoQuery.refetch() }}
            />
          </AdminPanel>
        ) : info ? (
          <>
            {showNotices && (
              <div className="space-y-2">
                {!canWrite && <Notice tone="info">{t('cascade.readonlyPrincipal')}</Notice>}
                {canWrite && config && !config.config_writable && <Notice tone="warning">{t('cascade.configReadOnly')}</Notice>}
                {config?.pending_restart && <Notice tone="warning">{t('cascade.pendingRestart')}</Notice>}
                {showStale && (
                  <StaleDataNotice
                    message={t('cascade.stale')}
                    refreshing={infoQuery.isFetching || upstreamsQuery.isFetching}
                    onRefresh={() => {
                      void infoQuery.refetch()
                      void upstreamsQuery.refetch()
                    }}
                  />
                )}
              </div>
            )}

            <CascadeTopology
              info={info}
              boundUpstreams={upstreamsQuery.isSuccess ? boundUpstreams.length : null}
              unresolved={upstreamsQuery.isSuccess ? unresolved.length : 0}
            />

            <AdminGrid layout="main-side">
              <AdminPanel title={t('cascade.configSectionTitle')} data-grid-align="start">
                <div className="space-y-3">
                  {canWrite && !canManageCredentials && <Notice tone="info">{t('account.credentialRestriction')}</Notice>}
                  {configQuery.isPending ? (
                    <PanelLoading rows={5} />
                  ) : configQuery.isError && !config ? (
                    <PanelError
                      message={configError.status === 403 ? t('common.permissionDenied') : t('cascade.loadError')}
                      onRetry={() => { void configQuery.refetch() }}
                    />
                  ) : config ? (
                    <CascadeConfigForm
                      state={config}
                      canWrite={canManageCredentials}
                      onSaved={(result) => {
                        toast.show({
                          tone: 'success',
                          message: t(result.restart_required ? 'cascade.configSavedRestart' : 'cascade.configSaved'),
                        })
                        invalidateAll()
                      }}
                    />
                  ) : null}
                </div>
              </AdminPanel>

              <CascadeQuickConnect canWrite={canManageCredentials} onChanged={invalidateAll} />
            </AdminGrid>

            <CascadeBindings
              info={info}
              upstreams={upstreams}
              peerNames={peerNames}
              unresolved={unresolved.length}
              bound={boundUpstreams.length}
              state={upstreamsQuery.isPending ? 'pending' : upstreamsQuery.isError && !upstreamsQuery.data ? 'error' : 'success'}
              canWrite={canWrite}
              saving={rebindMutation.isPending}
              onRetry={() => { void upstreamsQuery.refetch() }}
              onRebind={rebindUpstream}
            />
          </>
        ) : null}
      </div>
    </AdminPage>
  )
}
