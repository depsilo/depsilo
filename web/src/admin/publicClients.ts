import type { QueryClient } from '@tanstack/react-query'

import { useDeploymentGuideUrl } from '@/admin/deploymentGuide'
import { PUBLIC_ACCESS_SECTION } from '@/lib/deploymentGuide'

/** The Settings query of the record of public clients and its acknowledgement. */
export const PUBLIC_CLIENTS_QUERY_KEY = ['admin', 'public-clients'] as const

/**
 * Refetches every query that reports the acknowledgement: the Overview's
 * status for each range, the Attention page's and the Settings tab's.
 */
export function refreshPublicClients(queryClient: QueryClient) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: ['admin', 'overview'] }),
    queryClient.invalidateQueries({ queryKey: ['admin', 'dashboard'], exact: true }),
    queryClient.invalidateQueries({ queryKey: PUBLIC_CLIENTS_QUERY_KEY }),
  ])
}

/** The deployment guide's section on instances the internet can reach, for the running release. */
export function usePublicAccessGuideUrl(): string {
  return useDeploymentGuideUrl(PUBLIC_ACCESS_SECTION)
}
