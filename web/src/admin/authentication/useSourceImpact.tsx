import { useQuery } from '@tanstack/react-query'

import AuthenticationImpact from '@/admin/components/AuthenticationImpact'
import { authenticationApi } from '@/lib/authenticationApi'

/**
 * Who a removal or a session-resetting save affects. While the impact is
 * needed, `ready` holds the action back until a current answer has loaded.
 */
export function useSourceImpact({ sourceId, needed }: { sourceId: string; needed: boolean }) {
  const impact = useQuery({
    queryKey: ['admin', 'authentication', 'impact', sourceId],
    queryFn: async ({ signal }) => (await authenticationApi.sourceImpact(sourceId, { signal })).data,
    enabled: needed,
    retry: false,
  })
  return {
    ready: !needed || Boolean(impact.data && !impact.isFetching && !impact.isError),
    panel: <AuthenticationImpact data={impact.isError ? undefined : impact.data} pending={impact.isFetching} retry={() => { void impact.refetch() }} />,
  }
}
