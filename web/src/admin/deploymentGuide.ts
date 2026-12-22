import { useQuery } from '@tanstack/react-query'

import { adminApi } from '@/lib/api'
import { deploymentGuideUrl } from '@/lib/deploymentGuide'

/**
 * A section of the deployment guide for the running release. It shares the
 * shell's capability query for the version.
 */
export function useDeploymentGuideUrl(section: string): string {
  const query = useQuery({
    queryKey: ['admin', 'capabilities', 'summary'],
    queryFn: ({ signal }) => adminApi.getCapabilitySummary({ signal }),
    staleTime: 60_000,
    retry: false,
  })
  return deploymentGuideUrl(query.data?.data.version, section)
}
