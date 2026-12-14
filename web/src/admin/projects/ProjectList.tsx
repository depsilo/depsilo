import { useTranslation } from 'react-i18next'

import { ListPanel } from '@/admin/components/ListPanel'
import { PanelEmpty } from '@/admin/components/PanelState'
import RowIconAction from '@/admin/components/RowIconAction'
import DataTable from '@/components/DataTable'
import Icon from '@/components/Icon'
import { Button } from '@/components/ui/button'
import type { ProjectSummary } from '@/lib/adminApi.types'

import { useProjectTime } from './projectTime'

interface ProjectListProps {
  projects: ProjectSummary[]
  canWrite: boolean
  /** The stale-data notice when the latest refresh failed. */
  notice?: React.ReactNode
  onView: (project: ProjectSummary) => void
  onDelete: (project: ProjectSummary) => void
}

/**
 * The project list (recipe A): one list panel with the count, the table
 * (name sans 500 over its slug in mono, packages numeric, last activity,
 * view and delete), or the empty state inside the panel. Creating a project
 * stays the page's one header action.
 */
export default function ProjectList({ projects, canWrite, notice, onView, onDelete }: ProjectListProps) {
  const { t, i18n } = useTranslation()
  const projectTime = useProjectTime()
  const locale = i18n.resolvedLanguage?.startsWith('zh') ? 'zh-CN' : 'en'
  const columns = [
    {
      key: 'name',
      label: t('projects.name'),
      render: (_v: unknown, row: ProjectSummary & Record<string, unknown>) => (
        <span className="proj-name-cell">
          <span className="proj-name">{row.name}</span>
          {row.slug && row.slug !== row.name && <span className="proj-slug">{row.slug}</span>}
        </span>
      ),
    },
    { key: 'description', label: t('projects.description'), optional: true, render: (v: unknown) => <span className="proj-muted">{(v as string) || '—'}</span> },
    { key: 'package_count', label: t('projects.packageCount'), numeric: true, render: (v: unknown) => ((v as number) ?? 0).toLocaleString(locale) },
    { key: 'last_activity_at', label: t('projects.lastActivity'), render: (v: unknown) => <span className="proj-time" title={projectTime.title(v as string)}>{projectTime.text(v as string)}</span> },
    {
      key: 'id',
      label: t('actions'),
      actions: true,
      render: (_v: unknown, row: ProjectSummary & Record<string, unknown>) => (
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="xs" type="button" aria-label={t('projects.viewNamed', { name: row.name })} onClick={() => onView(row)}>
            <Icon name="visibility" size="sm" />
            {t('projects.view')}
          </Button>
          {canWrite && <RowIconAction label={t('projects.deleteNamed', { name: row.name })} icon="delete" danger onClick={() => onDelete(row)} />}
        </div>
      ),
    },
  ]

  return (
    <ListPanel
      label={t('projects.listTitle')}
      title={t('projects.listTitle')}
      count={t('projects.count', { count: projects.length, value: projects.length.toLocaleString(locale) })}
      notice={notice}
    >
      {projects.length === 0 ? (
        <PanelEmpty icon="folder_managed" title={t('projects.noProjects')} hint={t('projects.noProjectsHint') || undefined} />
      ) : (
        <DataTable
          columns={columns}
          data={projects.map(project => ({ ...project }))}
          rowKey={row => row.id as number}
          ariaLabel={t('projects.table')}
          minWidth={720}
          bounded
        />
      )}
    </ListPanel>
  )
}
