import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { AxiosResponse } from 'axios'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router'

import AdminPage from '@/admin/components/AdminPage'
import ConfirmActionDialog from '@/admin/components/ConfirmActionDialog'
import { ecosystemLabel } from '@/admin/operatorEcosystems'
import RefreshControl from '@/admin/components/RefreshControl'
import { readManualRuleDraft } from '@/admin/security/evidence'
import RuleFormDialog from '@/admin/security/RuleFormDialog'
import RulesList from '@/admin/security/RulesList'
import RuleSheet from '@/admin/security/RuleSheet'
import RuleTestDialog from '@/admin/security/RuleTestDialog'
import { filterRules } from '@/admin/security/rulesView'
import Icon from '@/components/Icon'
import { Button } from '@/components/ui/button'
import { usePrincipal } from '@/hooks/usePrincipal'
import { adminApi } from '@/lib/api'
import type { RuleListResponse, RuleRecord, RuleRequest } from '@/lib/adminApi.types'
import { getApiError } from '@/lib/apiError'

const emptyForm: RuleRequest = { ecosystem: 'pypi', package_name: '', version: '*', action: 'deny', reason: '' }

function upsertRule(current: AxiosResponse<RuleListResponse> | undefined, response: AxiosResponse<RuleRecord>): AxiosResponse<RuleListResponse> {
  const rule = response.data
  if (!current) return { ...response, data: { items: [rule], total: 1 } }
  const items = [...current.data.items.filter(item => item.id !== rule.id), rule]
  return { ...current, data: { items, total: items.length } }
}

/** 包规则: recipe A (filters in the list panel's header bar, the rules table); test, add and edit in dialogs. */
export default function Rules() {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const { canWrite } = usePrincipal()
  const [searchParams, setSearchParams] = useSearchParams()
  const suppliedDraft = readManualRuleDraft(searchParams)
  const [dialogOpen, setDialogOpen] = useState(() => Boolean(suppliedDraft))
  const [editId, setEditId] = useState<number | null>(null)
  const [form, setForm] = useState<RuleRequest>(() => suppliedDraft ?? emptyForm)
  const [detail, setDetail] = useState<RuleRecord | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<RuleRecord | null>(null)
  const [testOpen, setTestOpen] = useState(false)
  const filters = { search: searchParams.get('q') ?? '', ecosystem: searchParams.get('filter_ecosystem') ?? '', action: searchParams.get('action') ?? '' }
  function setFilter(key: string, value: string) {
    setSearchParams(current => { const next = new URLSearchParams(current); if (value) next.set(key, value); else next.delete(key); return next }, { replace: true })
  }

  const query = useQuery({ queryKey: ['admin', 'rules'], queryFn: ({ signal }) => adminApi.listRules({ signal }), retry: false })
  const allItems = query.data?.data.items ?? []
  const items = filterRules(allItems, filters)

  const createMutation = useMutation({
    mutationFn: (input: RuleRequest) => adminApi.createRule(input),
    onSuccess: response => { queryClient.setQueryData<AxiosResponse<RuleListResponse>>(['admin', 'rules'], current => upsertRule(current, response)); closeDialog() },
  })
  const updateMutation = useMutation({
    mutationFn: ({ id, data: input }: { id: number; data: RuleRequest }) => adminApi.updateRule(id, input),
    onSuccess: response => { queryClient.setQueryData<AxiosResponse<RuleListResponse>>(['admin', 'rules'], current => upsertRule(current, response)); closeDialog() },
  })
  const deleteMutation = useMutation({
    mutationFn: (id: number) => adminApi.deleteRule(id),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['admin', 'rules'] }); setDeleteTarget(null) },
  })

  function closeDialog() {
    setDialogOpen(false); setEditId(null); setForm(emptyForm)
    if (suppliedDraft) setSearchParams(current => { const next = new URLSearchParams(current); ['draft', 'ecosystem', 'package', 'source'].forEach(key => next.delete(key)); return next }, { replace: true })
  }
  function openCreate() { createMutation.reset(); setEditId(null); setForm({ ...emptyForm }); setDialogOpen(true) }
  function openEdit(rule: RuleRecord) { updateMutation.reset(); setEditId(rule.id); setForm({ ecosystem: rule.ecosystem || '*', package_name: rule.package_name || '', version: rule.version || '*', action: rule.action || 'deny', reason: rule.reason || '' }); setDialogOpen(true) }
  function openDelete(rule: RuleRecord) { deleteMutation.reset(); setDeleteTarget(rule) }
  function closeDelete() { if (deleteMutation.isPending) return; deleteMutation.reset(); setDeleteTarget(null) }
  function handleSubmit(event: React.FormEvent) { event.preventDefault(); if (!canWrite) return; if (editId) updateMutation.mutate({ id: editId, data: form }); else createMutation.mutate(form) }
  const saving = createMutation.isPending || updateMutation.isPending
  const saveError = editId ? updateMutation.error : createMutation.error

  return (
    <AdminPage
      description={t('rules.subtitle')}
      actions={(
        <>
          <RefreshControl updatedAt={query.dataUpdatedAt} fetching={query.isFetching} onRefresh={() => { void query.refetch() }} />
          <Button variant="outline" size="sm" onClick={() => setTestOpen(true)}><Icon name="science" size="sm" />{t('rules.testRule')}</Button>
          {canWrite && <Button size="sm" onClick={openCreate}><Icon name="add" size="sm" />{t('rules.addRule')}</Button>}
        </>
      )}
    >
      <RulesList query={query} allItems={allItems} items={items} filters={filters} setFilter={setFilter} canWrite={canWrite} onOpen={setDetail} onEdit={openEdit} onDelete={openDelete} />
      <RuleFormDialog
        open={dialogOpen && canWrite}
        editing={Boolean(editId)}
        draft={Boolean(suppliedDraft)}
        form={form}
        setForm={setForm}
        saving={saving}
        errorMessage={saveError ? getApiError(saveError).message : null}
        canWrite={canWrite}
        onClose={closeDialog}
        onSubmit={handleSubmit}
      />
      <ConfirmActionDialog
        open={deleteTarget !== null}
        title={t('rules.confirmDelete')}
        description={t('rules.confirmDeleteMsg')}
        details={deleteTarget ? [
          { label: t('rules.packageName'), value: deleteTarget.package_name },
          { label: t('rules.ecosystem'), value: deleteTarget.ecosystem === '*' ? t('rules.allEcosystems') : ecosystemLabel(deleteTarget.ecosystem) },
          { label: t('rules.version'), value: deleteTarget.version, mono: true },
        ] : []}
        cancelLabel={t('cancel')}
        confirmLabel={t('delete')}
        pendingLabel={t('deleting')}
        pending={deleteMutation.isPending}
        errorMessage={deleteTarget && deleteMutation.isError ? getApiError(deleteMutation.error).message : null}
        onClose={closeDelete}
        onConfirm={() => { if (deleteTarget && canWrite) deleteMutation.mutate(deleteTarget.id) }}
      />
      <RuleTestDialog open={testOpen} onClose={() => setTestOpen(false)} />
      <RuleSheet
        rule={detail}
        canWrite={canWrite}
        onClose={() => setDetail(null)}
        onEdit={rule => { setDetail(null); openEdit(rule) }}
        onDelete={rule => { setDetail(null); openDelete(rule) }}
      />
    </AdminPage>
  )
}
