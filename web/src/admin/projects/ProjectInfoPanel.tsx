import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'

import { AdminPanel } from '@/admin/components/AdminPanel'
import { KeyValueList } from '@/admin/components/KeyValueList'
import { ecosystemLabel } from '@/admin/operatorEcosystems'
import { getAdminRouteHref } from '@/admin/routes'
import EcosystemIcon from '@/components/EcosystemIcon'
import Icon from '@/components/Icon'
import type { ProjectDetail, ProjectSummary } from '@/lib/adminApi.types'
import { isAdminEcosystem } from '@/lib/adminApi.types'

import CopyButton from './CopyButton'
import { useProjectTime } from './projectTime'

interface ProjectInfoPanelProps {
  project: ProjectDetail | ProjectSummary | null
  /** The detail read: breakdown by ecosystem; null while it loads or failed. */
  detail: ProjectDetail | null
  /** Loading, error or stale state of the detail read, shown inside the body. */
  state?: ReactNode
  /** Export, edit and token actions (footer, right). */
  actions: ReactNode
}

/**
 * The selected project (side): its name as the panel title, the description,
 * the project address with its copy icon, package count, last activity and
 * the ecosystem breakdown, then how clients use the address.
 */
export default function ProjectInfoPanel({ project, detail, state, actions }: ProjectInfoPanelProps) {
  const { t, i18n } = useTranslation()
  const projectTime = useProjectTime()
  const locale = i18n.resolvedLanguage?.startsWith('zh') ? 'zh-CN' : 'en'
  const proxyUrl = `${window.location.origin}/p/${project?.slug ?? ''}`
  const ecosystems = Object.entries(detail?.ecosystem_breakdown ?? {})
  return (
    <AdminPanel
      title={<span className="proj-title">{project?.name}</span>}
      className="proj-info"
      footer={<div className="proj-info-actions">{actions}</div>}
      data-project-info=""
    >
      {state ?? (detail && (
        <div className="proj-info-body">
          {project?.description && <p className="proj-description">{project.description}</p>}
          <KeyValueList
            layout="pairs"
            labelWidth="narrow"
            items={[
              {
                label: t('projects.proxyUrl'),
                value: (
                  <span className="proj-proxy">
                    <span data-project-proxy-value className="proj-proxy-value">{proxyUrl}</span>
                    <span data-project-proxy-copy className="flex-none"><CopyButton text={proxyUrl} label={t('projects.copyProxyUrl')} /></span>
                  </span>
                ),
                rowProps: { 'data-project-proxy-row': '' },
              },
              { label: t('projects.packageCount'), value: <span className="tabular-nums">{(project?.package_count ?? 0).toLocaleString(locale)}</span> },
              { label: t('projects.lastActivity'), value: <span className="tabular-nums" title={projectTime.title(project?.last_activity_at ?? '')}>{projectTime.text(project?.last_activity_at ?? '')}</span> },
              ...(ecosystems.length > 0 ? [{
                label: t('projects.ecosystemBreakdown'),
                value: (
                  <span className="proj-ecosystems">
                    {ecosystems.map(([ecosystem, count]) => (
                      <span key={ecosystem} className="proj-ecosystem">
                        {isAdminEcosystem(ecosystem) && <EcosystemIcon type={ecosystem} size={12} />}
                        {ecosystemLabel(ecosystem)}
                        <span className="proj-ecosystem-count">{count.toLocaleString(locale)}</span>
                      </span>
                    ))}
                  </span>
                ),
              }] : []),
            ]}
          />
          <p className="proj-hint">{t('projects.connectionHint')}</p>
          <Link to={getAdminRouteHref('connect')} className="admin-link proj-guide-link">
            {t('projects.connectionGuide')}<Icon name="chevron_right" size="sm" />
          </Link>
        </div>
      ))}
    </AdminPanel>
  )
}
