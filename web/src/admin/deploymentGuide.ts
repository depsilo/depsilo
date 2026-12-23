import { useQuery } from '@tanstack/react-query'

import { capabilitySummaryQuery } from '@/admin/queries'
import { deploymentGuideUrl } from '@/lib/deploymentGuide'

/**
 * A section of the deployment guide for the running release. It shares the
 * shell's capability query for the version.
 */
export function useDeploymentGuideUrl(section: string): string {
  const query = useQuery({
    ...capabilitySummaryQuery,
    staleTime: 60_000,
  })
  return deploymentGuideUrl(query.data?.data.version, section)
}
