import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { adminApi } from '@/lib/api'
import { buildVersionLabel, providedBuildValue } from '@/lib/buildVersion'

interface AdminVersionBadgeProps {
  /** The version the anonymous stats poll reports. */
  version?: string
  /** The stats poll has not answered yet (a failed poll is not pending). */
  versionPending: boolean
  /**
   * Signed in: the tooltip adds commit and build date from the authenticated
   * capability summary. Signed out the badge shows the stats version only and
   * never reads an Admin API.
   */
  detailed: boolean
}

/**
 * The build badge beside the wordmark in the top bar. The visible badge is
 * 18px tall; the button around it is 40px, so the bar keeps its height while
 * the target stays reachable. Its tooltip names the version, and for a
 * signed-in operator the commit and build date.
 */
export default function AdminVersionBadge({ version, versionPending, detailed }: AdminVersionBadgeProps) {
  const { t } = useTranslation()
  const query = useQuery({
    queryKey: ['admin', 'capabilities', 'summary'],
    queryFn: ({ signal }) => adminApi.getCapabilitySummary({ signal }),
    enabled: detailed,
    staleTime: 60_000,
    retry: false,
  })
  const build = (detailed ? query.data?.data : undefined) ?? { version }
  // Signed out, a failed stats poll reads "—" (version unavailable), not an
  // endless "…".
  const pending = detailed ? query.isPending && !version : versionPending && !version
  const label = pending ? '…' : buildVersionLabel(build)
  const fields = [
    [t('nav.version'), build.version],
    ...(detailed
      ? [
          [t('nav.commit'), 'commit' in build ? build.commit : undefined],
          [t('nav.buildDate'), 'build_date' in build ? build.build_date : undefined],
        ]
      : []),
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
        <span className="block max-w-[260px] space-y-1 break-all">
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
