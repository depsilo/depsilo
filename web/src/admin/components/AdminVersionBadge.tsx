import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { adminApi } from '@/lib/api'
import { buildVersionLabel, providedBuildValue } from '@/lib/buildVersion'

/**
 * The build badge beside the wordmark in the Admin top bar. The visible badge
 * is 18px tall; the button around it is 40px, so the bar keeps its height while
 * the target stays reachable. Its tooltip names version, commit and build date.
 */
export default function AdminVersionBadge({ version }: { version?: string }) {
  const { t } = useTranslation()
  const query = useQuery({
    queryKey: ['admin', 'capabilities', 'summary'],
    queryFn: ({ signal }) => adminApi.getCapabilitySummary({ signal }),
    staleTime: 60_000,
    retry: false,
  })
  const build = query.data?.data ?? { version }
  const pending = query.isPending && !version
  const label = pending ? '…' : buildVersionLabel(build)
  const fields = [
    [t('nav.version'), build.version],
    [t('nav.commit'), 'commit' in build ? build.commit : undefined],
    [t('nav.buildDate'), 'build_date' in build ? build.build_date : undefined],
  ]

  return (
    <Tooltip>
      <TooltipTrigger render={(
        <button
          type="button"
          data-admin-version
          aria-label={`${t('nav.versionDetails')}: ${label}`}
          aria-busy={pending || undefined}
          className="admin-version"
        >
          <span className="admin-version-label">{label}</span>
        </button>
      )} />
      <TooltipContent>{(
        <span className="block max-w-[260px] space-y-1 break-all leading-relaxed">
          {pending ? t('loading') : fields.map(([name, value]) => (
            <span key={name} className="block">
              <span className="font-semibold">{name}: </span>
              {providedBuildValue(value) ?? t('nav.versionUnavailable')}
            </span>
          ))}
        </span>
      )}</TooltipContent>
    </Tooltip>
  )
}
