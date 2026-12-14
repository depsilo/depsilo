import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router'

import { usePrincipal } from '@/hooks/usePrincipal'
import { adminApi } from '@/lib/api'
import type { BlocklistOverrideListResponse, MalwareOverride } from '@/lib/adminApi.types'
import { getApiError } from '@/lib/apiError'

import OverrideDialog, { type OverrideForm } from './OverrideDialog'
import RevokeDialog from './RevokeDialog'

/**
 * Creating and revoking malware overrides: the dialogs and their state. A
 * `draft=1` link (from an event's evidence) opens the create dialog with the
 * event's coordinate.
 */
export function useOverrideEditor({ ecosystems, statusFailed }: { ecosystems: { id: string; label: string }[]; statusFailed: boolean }) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const { canWrite } = usePrincipal()
  const [params, setParams] = useSearchParams()
  const [createOpen, setCreateOpen] = useState(params.get('draft') === '1')
  const [allVersions, setAllVersions] = useState(false)
  const [form, setForm] = useState<OverrideForm>({ ecosystem: params.get('ecosystem') || 'npm', package: params.get('package') || '', version: params.get('version') || '', reason: '' })
  function closeCreate() { setCreateOpen(false); setParams(current => { const next = new URLSearchParams(current); next.delete('draft'); next.delete('version'); return next }, { replace: true }) }
  const [revokeTarget, setRevokeTarget] = useState<MalwareOverride | null>(null)
  const [revokeReason, setRevokeReason] = useState('')

  const createM = useMutation({
    mutationFn: async () => (await adminApi.createBlocklistOverride({ ...form, package: form.package.trim(), version: allVersions ? '' : form.version.trim(), reason: form.reason.trim() })).data,
    onSuccess: (created) => {
      qc.setQueryData<BlocklistOverrideListResponse>(['admin', 'blocklist', 'overrides'], current => current ? {
        ...current,
        items: [...current.items.filter(item => item.id !== created.id), created],
      } : { items: [created], now: created.created_at })
      qc.invalidateQueries({ queryKey: ['admin', 'quarantine'] })
      closeCreate()
      setAllVersions(false)
      setForm({ ecosystem: 'npm', package: '', version: '', reason: '' })
    },
  })
  const revokeM = useMutation({
    mutationFn: () => adminApi.revokeBlocklistOverride(revokeTarget!.id, { reason: revokeReason.trim() }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['admin', 'blocklist'] })
      qc.invalidateQueries({ queryKey: ['admin', 'quarantine'] })
      setRevokeTarget(null)
      setRevokeReason('')
    },
  })

  const openCreate = (ecosystem: string) => {
    createM.reset()
    setAllVersions(false)
    setForm({ ecosystem, package: '', version: '', reason: '' })
    setCreateOpen(true)
  }
  const openRevoke = (row: MalwareOverride) => { revokeM.reset(); setRevokeTarget(row); setRevokeReason('') }

  const dialogs = (
    <>
      <OverrideDialog open={createOpen && canWrite} form={form} setForm={setForm} allVersions={allVersions} setAllVersions={setAllVersions} ecosystems={ecosystems} statusFailed={statusFailed} canWrite={canWrite} mutation={createM} onClose={closeCreate} />
      <RevokeDialog
        open={!!revokeTarget}
        impact={revokeTarget ? t('quarantine.blocklist.revokeImpact', { eco: revokeTarget.ecosystem, pkg: revokeTarget.package, ver: revokeTarget.version || t('quarantine.blocklist.all_versions') }) : ''}
        reason={revokeReason}
        onReasonChange={setRevokeReason}
        pending={revokeM.isPending}
        errorMessage={revokeM.isError ? getApiError(revokeM.error).message : null}
        canWrite={canWrite}
        onClose={() => setRevokeTarget(null)}
        onConfirm={() => revokeM.mutate()}
      />
    </>
  )
  return { openCreate, openRevoke, dialogs }
}
