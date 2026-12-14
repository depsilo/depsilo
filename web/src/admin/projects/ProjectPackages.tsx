import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import AdminPagination from '@/admin/components/AdminPagination'
import { ListPanel } from '@/admin/components/ListPanel'
import { PanelEmpty, PanelError, PanelLoading } from '@/admin/components/PanelState'
import StaleDataNotice from '@/admin/components/StaleDataNotice'
import { ecosystemLabel, operatorEcosystems } from '@/admin/operatorEcosystems'
import DataTable from '@/components/DataTable'
import EcosystemIcon from '@/components/EcosystemIcon'
import { NativeSelect } from '@/components/ui/native-select'
import { isAdminEcosystem } from '@/lib/adminApi.types'
import { adminApi } from '@/lib/api'
import { getApiError } from '@/lib/apiError'

import { useProjectTime } from './projectTime'

const PAGE_SIZE = 20

interface ProjectPackagesProps {
  projectId: number
  page: number
  ecosystem: string
  onPageChange: (page: number) => void
  onEcosystemChange: (ecosystem: string) => void
}

/**
 * A project's packages (recipe A): the ecosystem filter in the toolbar, the
 * total right, the table (package sans 500 over its ecosystem, version
 * mono, first and last seen, downloads numeric) and the pager in the footer.
 */
export default function ProjectPackages({ projectId, page, ecosystem, onPageChange, onEcosystemChange }: ProjectPackagesProps) {
  const { t, i18n } = useTranslation()
  const projectTime = useProjectTime()
  const locale = i18n.resolvedLanguage?.startsWith('zh') ? 'zh-CN' : 'en'
  const query = useQuery({
    queryKey: ['admin', 'projects', projectId, 'packages', page, ecosystem],
    queryFn: ({ signal }) => adminApi.listProjectPackages(projectId, { page, per_page: PAGE_SIZE, ecosystem: ecosystem || undefined }, { signal }),
    retry: false,
  })
  const data = query.data?.data
  const packages = data?.items ?? []
  const total = data?.total ?? 0
  const error = getApiError(query.error)

  const columns = [
    {
      key: 'package_name',
      label: t('name'),
      render: (_v: unknown, row: (typeof packages)[number] & Record<string, unknown>) => (
        <span className="proj-package">
          {isAdminEcosystem(row.ecosystem) && <EcosystemIcon type={row.ecosystem} size={14} />}
          <span className="min-w-0">
            <span className="proj-name">{row.package_name}</span>
            <span className="proj-sub">{ecosystemLabel(row.ecosystem)}</span>
          </span>
        </span>
      ),
    },
    { key: 'version', label: t('projects.version'), render: (v: unknown) => <span className="proj-mono">{(v as string) || '—'}</span> },
    { key: 'first_seen_at', label: t('projects.firstSeen'), optional: true, render: (v: unknown) => <span className="proj-time" title={projectTime.title(v as string)}>{projectTime.text(v as string)}</span> },
    { key: 'last_seen_at', label: t('projects.lastSeen'), render: (v: unknown) => <span className="proj-time" title={projectTime.title(v as string)}>{projectTime.text(v as string)}</span> },
    { key: 'download_count', label: t('projects.downloads'), numeric: true, render: (v: unknown) => ((v as number) ?? 0).toLocaleString(locale) },
  ]

  return (
    <ListPanel
      label={t('projects.packages')}
      title={t('projects.packages')}
      toolbar={(
        <NativeSelect controlSize="sm" className="admin-list-select" aria-label={t('sbom.filterEcosystem')} value={ecosystem} onChange={event => onEcosystemChange(event.target.value)}>
          <option value="">{t('all')}</option>
          {operatorEcosystems.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </NativeSelect>
      )}
      count={data ? t('projects.packagesCount', { count: total, value: total.toLocaleString(locale) }) : undefined}
      notice={data && query.isRefetchError && <StaleDataNotice refreshing={query.isFetching} onRefresh={() => query.refetch()} />}
      footer={<AdminPagination page={page} pageSize={PAGE_SIZE} total={total} ready={query.isSuccess && !query.isFetching} onPageChange={onPageChange} />}
    >
      {query.isPending ? <PanelLoading rows={8} head />
        : query.isError && !data ? (
          <PanelError message={error.status === 403 ? t('common.permissionDenied') : error.message} onRetry={() => { void query.refetch() }} />
        )
        : packages.length === 0 ? <PanelEmpty icon="inventory_2" title={t('projects.noPackages')} hint={t('projects.noPackagesHelp')} />
        : (
          <DataTable
            columns={columns}
            rowHeader="package_name"
            data={packages.map(pkg => ({ ...pkg }))}
            rowKey={row => `${row.ecosystem}:${row.package_name}:${row.version}`}
            ariaLabel={t('projects.packagesTable')}
            minWidth={760}
            bounded
          />
        )}
    </ListPanel>
  )
}
