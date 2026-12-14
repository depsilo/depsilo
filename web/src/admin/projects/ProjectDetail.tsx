import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { AdminGrid } from '@/admin/components/AdminGrid'
import ConfirmActionDialog from '@/admin/components/ConfirmActionDialog'
import { PanelError, PanelLoading } from '@/admin/components/PanelState'
import StaleDataNotice from '@/admin/components/StaleDataNotice'
import Icon from '@/components/Icon'
import { Button } from '@/components/ui/button'
import type { ProjectDetail as ProjectDetailData, ProjectSummary } from '@/lib/adminApi.types'
import { adminApi } from '@/lib/api'
import { getApiError } from '@/lib/apiError'

import { ProjectFormDialog, type ProjectForm, type ProjectToken } from './ProjectDialogs'
import ProjectInfoPanel from './ProjectInfoPanel'
import ProjectPackages from './ProjectPackages'
import SbomExportDialog from './SbomExportDialog'

interface ProjectDetailProps {
  projectId: number
  /** The project as the list knows it, shown until the detail read lands. */
  summary: ProjectSummary | null
  canWrite: boolean
  page: number
  ecosystem: string
  onPageChange: (page: number) => void
  onEcosystemChange: (ecosystem: string) => void
  onToken: (token: ProjectToken) => void
}

/**
 * One project (recipe B, mounted per project): its packages as the main
 * list panel, the project facts and actions beside it (above it in one
 * column). Export, edit and regenerate keep their dialogs.
 */
export default function ProjectDetail({ projectId, summary, canWrite, page, ecosystem, onPageChange, onEcosystemChange, onToken }: ProjectDetailProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const [exportOpen, setExportOpen] = useState(false)
  const [editForm, setEditForm] = useState<ProjectForm | null>(null)
  const [rotateOpen, setRotateOpen] = useState(false)

  const detailQuery = useQuery({
    queryKey: ['admin', 'projects', projectId],
    queryFn: ({ signal }) => adminApi.getProject(projectId, { signal }),
    retry: false,
  })
  const detail: ProjectDetailData | null = detailQuery.data?.data ?? null
  const project: ProjectDetailData | ProjectSummary | null = detail ?? summary

  const editMutation = useMutation({
    mutationFn: (form: ProjectForm) => adminApi.updateProject(projectId, form),
    onSuccess: () => { void queryClient.invalidateQueries({ queryKey: ['admin', 'projects'] }); setEditForm(null) },
  })
  const rotateMutation = useMutation({
    mutationFn: async () => {
      const { data: result } = await adminApi.regenerateProjectToken(projectId)
      onToken({ token: result.token, proxy_url: `${window.location.origin}/p/${project?.slug ?? ''}` })
    },
    onSuccess: () => setRotateOpen(false),
  })

  const detailError = getApiError(detailQuery.error)
  const state = detailQuery.isPending ? <PanelLoading rows={4} density="compact" />
    : detailQuery.isError && !detail ? (
      <PanelError
        className="p-0"
        message={detailError.status === 403 ? t('common.permissionDenied') : detailError.message}
        onRetry={() => { void detailQuery.refetch() }}
      />
    )
    : !detail ? <p className="text-[13px] leading-5 text-muted-foreground">{t('noData')}</p>
    : undefined

  const actions = <>
    <Button variant="outline" size="sm" disabled={!detail} onClick={() => setExportOpen(true)}><Icon name="download" size="sm" />{t('sbom.export')}</Button>
    {canWrite && <>
      <Button variant="outline" size="sm" disabled={!detail} onClick={() => { editMutation.reset(); setEditForm({ name: project?.name ?? '', description: project?.description ?? '' }) }}>{t('projects.editTitle')}</Button>
      <Button variant="outline" size="sm" disabled={!detail} onClick={() => { rotateMutation.reset(); setRotateOpen(true) }}>{t('projects.regenerateToken')}</Button>
    </>}
  </>

  return (
    <>
      {detail && detailQuery.isRefetchError && <StaleDataNotice refreshing={detailQuery.isFetching} onRefresh={() => detailQuery.refetch()} />}
      <AdminGrid layout="main-side">
        <ProjectPackages projectId={projectId} page={page} ecosystem={ecosystem} onPageChange={onPageChange} onEcosystemChange={onEcosystemChange} />
        <ProjectInfoPanel project={project} detail={detail} state={state} actions={actions} />
      </AdminGrid>
      <SbomExportDialog open={exportOpen} projectId={projectId} projectName={project?.name ?? ''} onOpenChange={setExportOpen} />
      <ProjectFormDialog
        mode="edit"
        initial={editForm}
        pending={editMutation.isPending}
        error={editMutation.isError ? getApiError(editMutation.error).message : null}
        canWrite={canWrite}
        onClose={() => setEditForm(null)}
        onSubmit={form => editMutation.mutate(form)}
      />
      <ConfirmActionDialog
        open={rotateOpen}
        title={t('projects.regenerateToken')}
        description={t('projects.rotateWarning')}
        details={[{ label: t('projects.name'), value: project?.name ?? '' }]}
        pending={rotateMutation.isPending}
        cancelLabel={t('cancel')}
        confirmLabel={t('projects.regenerateToken')}
        pendingLabel={t('saving')}
        errorMessage={rotateMutation.isError ? getApiError(rotateMutation.error).message : null}
        onClose={() => setRotateOpen(false)}
        onConfirm={() => { if (canWrite) rotateMutation.mutate() }}
      />
    </>
  )
}
