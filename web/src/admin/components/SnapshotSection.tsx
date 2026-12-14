import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import SnapshotActivationDialog from '@/admin/cache/SnapshotActivationDialog'
import SnapshotCreateForm from '@/admin/cache/SnapshotCreateForm'
import SnapshotTable from '@/admin/cache/SnapshotTable'
import { AdminPanel, PanelChip } from '@/admin/components/AdminPanel'
import ConfirmActionDialog from '@/admin/components/ConfirmActionDialog'
import { Notice } from '@/admin/components/Notice'
import { PanelEmpty, PanelError, PanelLoading } from '@/admin/components/PanelState'
import StaleDataNotice from '@/admin/components/StaleDataNotice'
import { useListLocale } from '@/admin/components/useListLocale'
import Icon from '@/components/Icon'
import { Button } from '@/components/ui/button'
import { usePrincipal } from '@/hooks/usePrincipal'
import { adminApi } from '@/lib/api'
import type { Snapshot } from '@/lib/adminApi.types'
import { getApiError } from '@/lib/apiError'
import { formatCount } from '@/lib/numberFormat'

// SnapshotSection is the freeze / golden-snapshot control on the cache page:
// promote the current cache, import/export manifests, and switch
// snapshot-only mode on or off. `?view=snapshots` scrolls to it.
export default function SnapshotSection() {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const { canWrite } = usePrincipal()
  const locale = useListLocale()
  const [searchParams] = useSearchParams()
  const panel = useRef<HTMLElement>(null)
  const [activationTarget, setActivationTarget] = useState<Snapshot | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const [name, setName] = useState('')
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<Snapshot | null>(null)
  const focusSnapshots = searchParams.get('view') === 'snapshots'
  useEffect(() => { if (focusSnapshots) panel.current?.scrollIntoView({ block: 'start' }) }, [focusSnapshots])

  const snapshotsQuery = useQuery({ queryKey: ['admin', 'snapshots'], queryFn: ({ signal }) => adminApi.listSnapshots({ signal }), retry: false })
  const detailQuery = useQuery({
    queryKey: ['admin', 'snapshots', activationTarget?.id],
    queryFn: ({ signal }) => adminApi.getSnapshot(activationTarget!.id, { signal }),
    enabled: activationTarget !== null, retry: false,
  })
  const data = snapshotsQuery.data?.data
  const snapshots = data?.items ?? []
  const activeId = data?.active_snapshot_id ?? 0
  const activeName = data?.active_snapshot ?? ''

  function invalidate() { void queryClient.invalidateQueries({ queryKey: ['admin', 'snapshots'] }) }
  function fail(err: unknown) { setError(getApiError(err).message) }

  const createMutation = useMutation({
    mutationFn: () => adminApi.createSnapshot({ name: name.trim(), note: note.trim() }),
    onSuccess: () => { setName(''); setNote(''); setError(''); invalidate() },
    onError: fail,
  })
  const activateMutation = useMutation({
    mutationFn: (id: number) => adminApi.activateSnapshot(id),
    onSuccess: () => { setActivationTarget(null); setError(''); invalidate() },
    onError: fail,
  })
  const deleteMutation = useMutation({
    mutationFn: (id: number) => adminApi.deleteSnapshot(id),
    onSuccess: () => { setDeleteTarget(null); setError(''); invalidate() },
    onError: fail,
  })
  const importMutation = useMutation({
    mutationFn: async (file: File) => adminApi.importSnapshot(await file.text()),
    onSuccess: () => { setError(''); invalidate() },
    onError: fail,
  })

  async function handleExport(snapshot: Snapshot) {
    try {
      const response = await adminApi.exportSnapshot(snapshot.id)
      const url = URL.createObjectURL(new Blob([response.data], { type: 'application/json' }))
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `snapshot-${snapshot.name}.json`
      document.body.appendChild(anchor)
      anchor.click()
      document.body.removeChild(anchor)
      URL.revokeObjectURL(url)
    } catch (err) {
      fail(err)
    }
  }

  const snapshotError = getApiError(snapshotsQuery.error)
  let body
  if (snapshotsQuery.isPending) body = <PanelLoading rows={3} head />
  else if (snapshotsQuery.isError && !data) body = <PanelError message={snapshotError.status === 403 ? t('common.permissionDenied') : snapshotError.message} onRetry={() => { void snapshotsQuery.refetch() }} />
  else if (snapshots.length === 0) body = <PanelEmpty icon="storage" title={t('snapshot.empty')} />
  else {
    body = (
      <SnapshotTable
        snapshots={snapshots}
        activeId={activeId}
        canWrite={canWrite}
        activatePending={activateMutation.isPending}
        onActivate={snapshot => { activateMutation.reset(); setActivationTarget(snapshot) }}
        onDeactivate={() => activateMutation.mutate(0)}
        onExport={snapshot => { void handleExport(snapshot) }}
        onDelete={setDeleteTarget}
      />
    )
  }

  return (
    <AdminPanel
      ref={panel}
      title={t('snapshot.title')}
      chip={data ? <PanelChip>{formatCount(snapshots.length, locale)}</PanelChip> : undefined}
      action={canWrite ? (
        <>
          <input ref={fileInput} type="file" accept="application/json,.json" className="hidden" aria-label={t('snapshot.import')} onChange={(event) => {
            const file = event.target.files?.[0]
            if (file) importMutation.mutate(file)
            event.target.value = ''
          }} />
          <Button variant="outline" size="xs" onClick={() => fileInput.current?.click()} disabled={importMutation.isPending}>
            <Icon name="upload_file" size="sm" />
            {importMutation.isPending ? t('snapshot.importing') : t('snapshot.import')}
          </Button>
        </>
      ) : undefined}
      flush
      className="scroll-mt-3"
      data-snapshots
    >
      {(error || activeId !== 0 || (data && snapshotsQuery.isRefetchError)) && (
        <div className="space-y-2 px-3 pt-2 pb-2">
          {error && <Notice tone="danger">{error}</Notice>}
          {activeId !== 0 && (
            <Notice tone="warning" action={canWrite && <Button variant="outline" size="sm" onClick={() => activateMutation.mutate(0)} disabled={activateMutation.isPending}>{t('snapshot.deactivate')}</Button>}>
              {t('snapshot.activeNotice', { name: activeName })}
            </Notice>
          )}
          {data && snapshotsQuery.isRefetchError && <StaleDataNotice onRefresh={() => snapshotsQuery.refetch()} />}
        </div>
      )}
      {canWrite && <SnapshotCreateForm name={name} note={note} onNameChange={setName} onNoteChange={setNote} pending={createMutation.isPending} onCreate={() => createMutation.mutate()} />}
      {body}
      <p className="cw-note">{t('snapshot.description')}</p>
      <SnapshotActivationDialog
        target={activationTarget}
        detail={detailQuery}
        pending={activateMutation.isPending}
        errorMessage={activateMutation.isError ? getApiError(activateMutation.error).message : null}
        canWrite={canWrite}
        onClose={() => setActivationTarget(null)}
        onConfirm={snapshot => activateMutation.mutate(snapshot.id)}
      />
      <ConfirmActionDialog
        open={deleteTarget !== null}
        title={t('snapshot.deleteTitle')}
        description={t('snapshot.deleteDescription', { name: deleteTarget?.name ?? '' })}
        cancelLabel={t('cancel')}
        confirmLabel={t('delete')}
        pendingLabel={t('loading')}
        pending={deleteMutation.isPending}
        errorMessage={deleteMutation.isError ? getApiError(deleteMutation.error).message : undefined}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => { if (canWrite && deleteTarget) deleteMutation.mutate(deleteTarget.id) }}
      />
    </AdminPanel>
  )
}
