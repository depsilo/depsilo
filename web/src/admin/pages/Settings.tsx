import { useEffect, useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import AdminPage from '@/admin/components/AdminPage'
import { AdminPanel } from '@/admin/components/AdminPanel'
import { Notice } from '@/admin/components/Notice'
import { PanelError, PanelLoading } from '@/admin/components/PanelState'
import PublicClientsSettings from '@/admin/components/PublicClientsSettings'
import WebhookTab from '@/admin/components/WebhookTab'
import SettingsForms from '@/admin/settings/SettingsForms'
import { SettingsNotices, SettingsReviewDialog } from '@/admin/settings/SettingsNotices'
import {
  afterSave, allFields, buildPatch, databaseTabs, draftFrom, mutationErrorMessage, rebaseDraft, restoreDraft,
  scopeDraft, scopeErrors, sectionFields, storeDraft, tabIcons, tabLabels, validateDraft, validationLocations, validationOrder,
  type SettingsDraft, type SettingsSectionKey, type SettingsValidationErrors, type TabKey,
} from '@/admin/settings/settingsDraft'
import { Button } from '@/components/ui/button'
import Icon from '@/components/Icon'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useAppToast } from '@/components/Toast'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { usePrincipal } from '@/hooks/usePrincipal'
import { adminApi } from '@/lib/api'
import type { AdminSettingsResponse, UpdateAdminSettingsRequest, UpdateAdminSettingsResponse } from '@/lib/adminApi.types'

type SaveScope = 'all' | SettingsSectionKey
interface SaveRequest { request: UpdateAdminSettingsRequest; fields: readonly (keyof SettingsDraft)[]; scope: SaveScope }

const tabOf = (key: keyof SettingsDraft): TabKey => key === 'logLevel' ? 'basic' : validationLocations[key].tab

export default function Settings() {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const toast = useAppToast()
  const desktopTabs = useMediaQuery('(min-width: 768px)')
  const { principal, canWrite } = usePrincipal()
  const [activeTab, setActiveTab] = useState<TabKey>('basic')
  const [draft, setDraft] = useState<SettingsDraft | null>(null)
  const [validationErrors, setValidationErrors] = useState<SettingsValidationErrors>({})
  const [inlineError, setInlineError] = useState<string | null>(null)
  const [lastResult, setLastResult] = useState<UpdateAdminSettingsResponse | null>(null)
  // The snapshot the draft was last aligned with (React's "adjust state while rendering").
  const [synced, setSynced] = useState<AdminSettingsResponse | undefined>(undefined)
  const [reviewOpen, setReviewOpen] = useState(false)
  const [restored, setRestored] = useState(false)
  // Whether the last edit's draft reached session storage (private windows,
  // blocked storage, a full quota); set by the handlers that change the draft.
  const [draftStored, setDraftStored] = useState(true)
  const draftStorageKey = principal ? `depsilo:settings-draft:${window.location.origin}:${principal.id}` : null

  const settingsQuery = useQuery<AdminSettingsResponse>({
    queryKey: ['admin', 'settings'],
    queryFn: async ({ signal }) => (await adminApi.getSettings({ signal })).data,
  })

  if (settingsQuery.data && settingsQuery.data !== synced) {
    const previous = synced?.configured
    const next = settingsQuery.data.configured
    const recovered = !previous && draftStorageKey ? restoreDraft(draftStorageKey, draftFrom(next)) : null
    setSynced(settingsQuery.data)
    if (recovered) setRestored(true)
    setDraft(current => current && previous ? rebaseDraft(current, previous, next) : recovered ?? draftFrom(next))
  }

  const baseDraft = settingsQuery.data ? draftFrom(settingsQuery.data.configured) : null
  const changedFields = draft && baseDraft ? allFields.filter(key => draft[key] !== baseDraft[key]) : []
  const dirty = changedFields.length > 0
  // Rebased and saved drafts are rewritten here; edits record their own write
  // result in the handlers below, so the dirty notice never claims a kept draft.
  useEffect(() => {
    storeDraft(draftStorageKey, draft, settingsQuery.data?.configured)
  }, [draft, settingsQuery.data, draftStorageKey])
  useEffect(() => {
    if (!dirty) return
    const protect = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', protect)
    return () => window.removeEventListener('beforeunload', protect)
  }, [dirty])

  const updateMutation = useMutation({
    mutationFn: async ({ request }: SaveRequest) => (await adminApi.updateSettings(request)).data,
    onSuccess: (response, { fields }) => {
      queryClient.setQueryData<AdminSettingsResponse>(['admin', 'settings'], response)
      // A section save keeps the other sections' edits; a full save leaves none.
      setDraft(current => afterSave(current, response.configured, fields))
      setValidationErrors({})
      setInlineError(null)
      setLastResult(response)
      setReviewOpen(false)
      setRestored(false)
      const tone = response.blocked_by_override.length || response.restart_required.length ? 'warning' : 'success'
      const message = response.blocked_by_override.length
        ? t('settings.blockedOverrideTitle')
        : response.restart_required.length
          ? t('settings.pendingRestartTitle')
          : response.applied_now.length
            ? t('settings.appliedNowTitle')
            : t('settings.noChanges')
      toast.show({ tone, message })
    },
    onError: error => {
      setInlineError(mutationErrorMessage(error, t('settings.saveError')))
      setLastResult(null)
    },
  })
  const savingScope = updateMutation.isPending ? updateMutation.variables?.scope : undefined

  const renderTabs = (content: ReactNode, marked: (key: TabKey) => boolean) => (
    <Tabs value={activeTab} onValueChange={value => setActiveTab(value as TabKey)} orientation={desktopTabs ? 'vertical' : 'horizontal'} className="data-[orientation=vertical]:grid data-[orientation=vertical]:grid-cols-[180px_minmax(0,1fr)] data-[orientation=vertical]:items-start data-[orientation=vertical]:gap-3 xl:data-[orientation=vertical]:grid-cols-[200px_minmax(0,1fr)]">
      <TabsList aria-label={t('settings.tabsLabel')} activateOnFocus className="settings-nav data-[orientation=vertical]:w-full">
        {(Object.keys(tabLabels) as TabKey[]).map(key => <TabsTrigger key={key} value={key}><Icon name={tabIcons[key]} size="sm" />{t(tabLabels[key])}{marked(key) ? ' ·' : ''}</TabsTrigger>)}
      </TabsList>
      <TabsContent value={activeTab} className="min-w-0">{content}</TabsContent>
    </Tabs>
  )
  const marked = (key: TabKey) => changedFields.some(field => tabOf(field) === key)
  const page = (content: ReactNode, actions?: ReactNode) => (
    <AdminPage description={t('settings.subtitle')} actions={actions}>{content}</AdminPage>
  )

  // The public-access acknowledgement and notification settings are database-owned.
  if (databaseTabs.includes(activeTab)) return page(renderTabs(
    <div className="space-y-3">
      {activeTab === 'webhooks' && !canWrite && <Notice tone="warning">{t('settings.readOnlyPrincipal')}</Notice>}
      {dirty && <p className="text-[12px] leading-[18px] text-muted-foreground">{t('settings.draftRetained')}</p>}
      {activeTab === 'publicAccess' ? <PublicClientsSettings /> : <WebhookTab />}
    </div>,
    marked,
  ))

  if (settingsQuery.isError && !settingsQuery.data) {
    return page(renderTabs(
      <AdminPanel title={t(tabLabels[activeTab])} flush>
        <PanelError message={t('settings.loadError')} onRetry={() => { void settingsQuery.refetch() }} />
      </AdminPanel>,
      marked,
    ))
  }

  if (!settingsQuery.data || !draft) {
    return page(renderTabs(
      <AdminPanel title={t(tabLabels[activeTab])} flush><PanelLoading rows={3} /></AdminPanel>,
      marked,
    ))
  }

  const data = settingsQuery.data
  const globallyReadOnly = !canWrite || !data.config_writable
  const updateDraft = <K extends keyof SettingsDraft>(key: K, value: SettingsDraft[K]) => {
    const next = draft ? { ...draft, [key]: value } : draft
    setDraft(next)
    setDraftStored(storeDraft(draftStorageKey, next, data.configured))
    setValidationErrors(current => {
      if (!current[key as keyof SettingsValidationErrors]) return current
      const next = { ...current }
      delete next[key as keyof SettingsValidationErrors]
      return next
    })
    setInlineError(null)
    setLastResult(null)
  }
  const resetFields = (fields: readonly (keyof SettingsDraft)[]) => {
    const next = afterSave(draft, data.configured, fields)
    setDraft(next)
    setDraftStored(storeDraft(draftStorageKey, next, data.configured))
    setValidationErrors(current => {
      const next = { ...current }
      for (const field of fields) delete next[field as keyof SettingsValidationErrors]
      return next
    })
    setInlineError(null)
    setLastResult(null)
  }
  const save = (scope: SaveScope = 'all') => {
    if (globallyReadOnly || updateMutation.isPending) return
    const fields = scope === 'all' ? allFields : sectionFields[scope]
    const errors = scopeErrors(validateDraft(draft), fields)
    setValidationErrors(errors)
    const firstInvalid = validationOrder.find(key => errors[key])
    if (firstInvalid) {
      setReviewOpen(false)
      setInlineError(null)
      setLastResult(null)
      const location = validationLocations[firstInvalid]
      setActiveTab(location.tab)
      window.requestAnimationFrame(() => document.getElementById(location.id)?.focus())
      return
    }
    const request = buildPatch(scopeDraft(draft, data.configured, fields), data.configured)
    if (!request) {
      setValidationErrors({})
      setInlineError(null)
      setLastResult(null)
      toast.show({ tone: 'success', message: t('settings.noChanges') })
      return
    }
    updateMutation.mutate({ request, fields, scope })
  }
  const discardAll = () => { const next = draftFrom(data.configured); setDraft(next); setDraftStored(storeDraft(draftStorageKey, next, data.configured)); setValidationErrors({}); setInlineError(null); setLastResult(null); setRestored(false) }

  return page(
    <div className="min-w-0 space-y-3">
      <SettingsNotices
        data={data}
        dirtyCount={changedFields.length}
        draftNote={t(!draftStored ? 'settings.draftNotStored' : restored ? 'settings.draftRestored' : 'settings.draftRetained')}
        onReview={() => setReviewOpen(true)}
        onDiscard={discardAll}
        discardDisabled={updateMutation.isPending}
        stale={settingsQuery.isError ? `${t('settings.stale')} ${mutationErrorMessage(settingsQuery.error, t('settings.stale'))}` : null}
        refreshing={settingsQuery.isFetching}
        onRefresh={() => settingsQuery.refetch()}
        inlineError={!reviewOpen ? inlineError : null}
        lastResult={lastResult}
        canWrite={canWrite}
      />
      {renderTabs(
        <SettingsForms
          tab={activeTab}
          data={data}
          draft={draft}
          baseDraft={baseDraft!}
          errors={validationErrors}
          readOnly={globallyReadOnly}
          pending={updateMutation.isPending}
          savingScope={savingScope}
          onChange={updateDraft}
          onReset={resetFields}
          onSave={save}
        />,
        marked,
      )}
      <SettingsReviewDialog
        open={reviewOpen}
        onOpenChange={setReviewOpen}
        data={data}
        changed={changedFields}
        base={baseDraft!}
        draft={draft}
        error={inlineError}
        saveDisabled={globallyReadOnly || updateMutation.isPending}
        onSave={() => save('all')}
      />
    </div>,
    <Button type="button" variant="outline" size="sm" aria-busy={savingScope === 'all' || undefined} disabled={globallyReadOnly || updateMutation.isPending} onClick={() => save('all')}>
      <Icon name="save" size="sm" />
      {savingScope === 'all' ? t('saving') : t('settings.saveAll')}
    </Button>,
  )
}
