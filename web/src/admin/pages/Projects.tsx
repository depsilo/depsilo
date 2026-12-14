import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router'

import AdminPage from '@/admin/components/AdminPage'
import ConfirmActionDialog from '@/admin/components/ConfirmActionDialog'
import { ListPanel } from '@/admin/components/ListPanel'
import { PanelError, PanelLoading } from '@/admin/components/PanelState'
import StaleDataNotice from '@/admin/components/StaleDataNotice'
import { operatorEcosystems } from '@/admin/operatorEcosystems'
import { ProjectFormDialog, TokenDialog, type ProjectForm, type ProjectToken } from '@/admin/projects/ProjectDialogs'
import ProjectDetail from '@/admin/projects/ProjectDetail'
import ProjectList from '@/admin/projects/ProjectList'
import Icon from '@/components/Icon'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { usePrincipal } from '@/hooks/usePrincipal'
import type { CreateProjectRequest, ProjectSummary } from '@/lib/adminApi.types'
import { adminApi } from '@/lib/api'
import { getApiError } from '@/lib/apiError'

import '@/admin/projects/projects.css'

const EMPTY_FORM: ProjectForm = { name: '', description: '' }

/**
 * 项目管理: the project list (recipe A), or one project (?project=) with its
 * packages and facts (recipe B). The selection, package page and ecosystem
 * filter live in the URL; one-time tokens only in component state.
 */
export default function Projects() {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const { canWrite } = usePrincipal()

  const [searchParams, setSearchParams] = useSearchParams()
  const projectParam = Number(searchParams.get('project'))
  const projectId = Number.isSafeInteger(projectParam) && projectParam > 0 ? projectParam : null
  const requestedPage = Number(searchParams.get('page'))
  const pkgPage = Number.isSafeInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1
  const requestedEcosystem = searchParams.get('ecosystem') ?? ''
  const pkgEcosystem = operatorEcosystems.some(item => item.id === requestedEcosystem) ? requestedEcosystem : ''
  function setSelectedProject(project: ProjectSummary | null) {
    setSearchParams(project ? { project: String(project.id) } : {})
  }
  function setPkgPage(page: number) {
    setSearchParams(current => { const next = new URLSearchParams(current); if (page > 1) next.set('page', String(page)); else next.delete('page'); return next })
  }
  function setPkgEcosystem(ecosystem: string) {
    setSearchParams(current => { const next = new URLSearchParams(current); if (ecosystem) next.set('ecosystem', ecosystem); else next.delete('ecosystem'); next.delete('page'); return next })
  }

  const [createForm, setCreateForm] = useState<ProjectForm | null>(null)
  const [tokenData, setTokenData] = useState<ProjectToken | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<ProjectSummary | null>(null)
  // A token shown for one project never stays open over another.
  const [viewProjectId, setViewProjectId] = useState(projectId)
  if (viewProjectId !== projectId) {
    setViewProjectId(projectId)
    setTokenData(null)
  }

  const query = useQuery({
    queryKey: ['admin', 'projects'],
    queryFn: ({ signal }) => adminApi.listProjects({ signal }),
    retry: false,
  })
  const { data } = query
  const projects = data?.data.items ?? []
  const selectedProject = projects.find(project => project.id === projectId) ?? null

  const createMutation = useMutation({
    mutationFn: async (input: CreateProjectRequest) => {
      const { data: result } = await adminApi.createProject(input)
      // One-time credentials remain in component state, never mutation data.
      if (result.token) setTokenData({ token: result.token, proxy_url: `${window.location.origin}/p/${result.slug}` })
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['admin', 'projects'] })
      setCreateForm(null)
    },
  })
  const deleteMutation = useMutation({
    mutationFn: (id: number) => adminApi.deleteProject(id),
    onSuccess: (_response, deletedProjectId) => {
      void queryClient.invalidateQueries({ queryKey: ['admin', 'projects'] })
      setDeleteTarget(null)
      if (projectId === deletedProjectId) setSelectedProject(null)
    },
  })
  function closeDeleteDialog() {
    if (deleteMutation.isPending) return
    deleteMutation.reset()
    setDeleteTarget(null)
  }

  const apiError = getApiError(query.error)
  const staleNotice = data && query.isRefetchError
    ? <StaleDataNotice refreshing={query.isFetching} onRefresh={() => query.refetch()} />
    : null

  if (query.isPending || (query.isError && !data)) {
    return (
      <AdminPage description={t('projects.subtitle')}>
        <ListPanel label={t('projects.listTitle')}>
          {query.isPending
            ? <PanelLoading rows={4} head />
            : <PanelError message={apiError.status === 403 ? t('common.permissionDenied') : apiError.message} onRetry={() => { void query.refetch() }} />}
        </ListPanel>
      </AdminPage>
    )
  }

  if (projectId) {
    return (
      <AdminPage
        description={t('projects.subtitle')}
        titleLeading={(
          <Tooltip>
            <TooltipTrigger render={
              <Button onClick={() => setSelectedProject(null)} variant="ghost" size="icon-sm" data-icon-button aria-label={t('projects.backToList')} />
            }>
              <Icon name="arrow_back" size="sm" />
            </TooltipTrigger>
            <TooltipContent>{t('projects.backToList')}</TooltipContent>
          </Tooltip>
        )}
        titleAccessory={selectedProject ? (
          <span className="proj-crumb" data-project-crumb>
            <span aria-hidden="true">/</span>
            <span className="proj-crumb-name" title={selectedProject.name}>{selectedProject.name}</span>
          </span>
        ) : undefined}
      >
        <div className="space-y-3">
          {staleNotice}
          <ProjectDetail
            key={projectId}
            projectId={projectId}
            summary={selectedProject}
            canWrite={canWrite}
            page={pkgPage}
            ecosystem={pkgEcosystem}
            onPageChange={setPkgPage}
            onEcosystemChange={setPkgEcosystem}
            onToken={setTokenData}
          />
        </div>
        <TokenDialog token={tokenData} onClose={() => setTokenData(null)} />
      </AdminPage>
    )
  }

  return (
    <AdminPage
      description={t('projects.subtitle')}
      actions={canWrite ? (
        <Button size="sm" onClick={() => { createMutation.reset(); setCreateForm(EMPTY_FORM) }}>
          <Icon name="add" size="sm" />{t('projects.create')}
        </Button>
      ) : undefined}
    >
      <ProjectList
        projects={projects}
        canWrite={canWrite}
        notice={staleNotice}
        onView={setSelectedProject}
        onDelete={project => { deleteMutation.reset(); setDeleteTarget(project) }}
      />
      <ProjectFormDialog
        mode="create"
        initial={createForm}
        pending={createMutation.isPending}
        error={createMutation.isError ? getApiError(createMutation.error).message : null}
        canWrite={canWrite}
        onClose={() => setCreateForm(null)}
        onSubmit={form => createMutation.mutate(form)}
      />
      <TokenDialog token={tokenData} onClose={() => setTokenData(null)} />
      <ConfirmActionDialog
        open={deleteTarget !== null}
        title={t('projects.confirmDelete')}
        description={t('projects.deleteWarning')}
        details={deleteTarget ? [
          { label: t('projects.name'), value: deleteTarget.name },
          { label: t('projects.slug'), value: deleteTarget.slug, mono: true },
        ] : []}
        cancelLabel={t('cancel')}
        confirmLabel={t('delete')}
        pendingLabel={t('deleting')}
        pending={deleteMutation.isPending}
        errorMessage={deleteTarget && deleteMutation.isError ? getApiError(deleteMutation.error).message : null}
        onClose={closeDeleteDialog}
        onConfirm={() => { if (deleteTarget && canWrite) deleteMutation.mutate(deleteTarget.id) }}
      />
    </AdminPage>
  )
}
