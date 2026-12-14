import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router'
import AdminPage from '@/admin/components/AdminPage'
import AuthenticationEditor from '@/admin/components/AuthenticationEditor'
import LDAPAuthenticationEditor from '@/admin/components/LDAPAuthenticationEditor'
import { AdminPanel } from '@/admin/components/AdminPanel'
import { Notice } from '@/admin/components/Notice'
import { PanelError, PanelLoading } from '@/admin/components/PanelState'
import RefreshControl from '@/admin/components/RefreshControl'
import SourceList from '@/admin/authentication/SourceList'
import { ProtocolDialog, RemovalView } from '@/admin/authentication/SourceDialogs'
import { newLDAPAuthenticationSource } from '@/lib/ldapAuthentication'
import Icon from '@/components/Icon'
import { Button } from '@/components/ui/button'
import { usePrincipal } from '@/hooks/usePrincipal'
import { authenticationApi } from '@/lib/authenticationApi'
import type { AuthenticationSourcesResponse, AuthenticationSourceState } from '@/lib/adminApi.types'
import { newAuthenticationSource } from '@/lib/authenticationSettings'

const queryKey = ['admin', 'authentication', 'sources'] as const
const newSourceID = () => `source-${crypto.getRandomValues(new Uint32Array(1))[0].toString(36)}`

export default function Authentication() {
  const { t } = useTranslation()
  const { canManageCredentials } = usePrincipal()
  const queryClient = useQueryClient()
  const [params, setParams] = useSearchParams()
  const [chooseProtocol, setChooseProtocol] = useState(false)
  const [newSource, setNewSource] = useState<AuthenticationSourceState>(() => newAuthenticationSource(newSourceID(), window.location.origin))
  const [restoring, setRestoring] = useState(false)
  const [restoreError, setRestoreError] = useState(false)
  const query = useQuery({ queryKey, queryFn: async ({ signal }) => (await authenticationApi.sources({ signal })).data, retry: false, refetchOnWindowFocus: false })
  const sourceID = params.get('source')
  const creating = params.get('new') === '1'
  const selected = creating ? newSource : query.data?.sources.find(source => source.id === sourceID)
  const canCreate = canManageCredentials && query.data?.config_writable && !query.isFetching && !query.isRefetchError
  const back = () => setParams({})
  function updated(source: AuthenticationSourceState) {
    queryClient.setQueryData<AuthenticationSourcesResponse>(queryKey, current => current ? {
      ...current, sources: current.sources.some(item => item.id === source.id) ? current.sources.map(item => item.id === source.id ? source : item) : [...current.sources, source],
    } : { sources: [source], config_writable: true })
    if (creating) setParams({ source: source.id }, { replace: true })
  }
  async function restore(source: AuthenticationSourceState) {
    setRestoring(true); setRestoreError(false)
    try { updated((await authenticationApi.restoreSource(source.id)).data) }
    catch { setRestoreError(true) }
    finally { setRestoring(false) }
  }
  function choose(protocol: 'oidc' | 'ldap') {
    const id = newSourceID()
    setNewSource(protocol === 'ldap' ? newLDAPAuthenticationSource(id) : newAuthenticationSource(id, window.location.origin))
    setChooseProtocol(false)
    setParams({ new: '1' })
  }
  const listView = !sourceID && !creating

  function body() {
    if (query.isPending) {
      return <AdminPanel title={t('authentication.sources')} flush><PanelLoading rows={3} /></AdminPanel>
    }
    if (!query.data) {
      return <AdminPanel title={t('authentication.sources')} flush><PanelError message={t('authentication.loadError')} onRetry={() => { void query.refetch() }} /></AdminPanel>
    }
    if (sourceID || creating) {
      if (selected?.configured) {
        const editorProps = {
          creating,
          configWritable: query.data.config_writable,
          stale: query.isRefetchError,
          fetching: query.isFetching,
          refresh: () => { void query.refetch() },
          onBack: back,
          onSaved: updated,
          onDeleted: () => { back(); void queryClient.invalidateQueries({ queryKey }) },
        }
        return selected.protocol === 'ldap'
          ? <LDAPAuthenticationEditor key={`${creating ? 'new' : 'saved'}-${selected.id}`} source={selected} {...editorProps} />
          : <AuthenticationEditor key={`${creating ? 'new' : 'saved'}-${selected.id}`} source={selected} {...editorProps} />
      }
      return <RemovalView source={selected} canRestore={Boolean(canCreate)} restoring={restoring} restoreError={restoreError} onBack={back} onRestore={source => { void restore(source) }} />
    }
    return (
      <div className="space-y-3">
        {query.isRefetchError && <Notice tone="warning">{t('authentication.stale')}</Notice>}
        {!canManageCredentials && <Notice tone="info">{t('authentication.localAdminRequired')}</Notice>}
        {!query.data.config_writable && <Notice tone="warning">{t('authentication.readonlyConfig')}</Notice>}
        <SourceList sources={query.data.sources} onConfigure={source => { setRestoreError(false); setParams({ source: source.id }) }} />
      </div>
    )
  }

  return (
    <AdminPage
      description={t('authentication.subtitle')}
      actions={listView && <>
        <RefreshControl updatedAt={query.dataUpdatedAt} fetching={query.isFetching} onRefresh={() => { void query.refetch() }} />
        {canManageCredentials && <Button size="sm" disabled={!canCreate} onClick={() => setChooseProtocol(true)}><Icon name="add" size="sm" />{t('authentication.addSource')}</Button>}
      </>}
    >
      {body()}
      <ProtocolDialog open={chooseProtocol} onOpenChange={setChooseProtocol} onChoose={choose} />
    </AdminPage>
  )
}
