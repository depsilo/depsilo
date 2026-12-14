import { useQuery } from '@tanstack/react-query'

import { adminApi } from '@/lib/api'

/** The capability summary, shared by the matrix and the scan panel's policy snapshot row. */
export function useCapabilitySummary() {
  return useQuery({
    queryKey: ['admin', 'capabilities', 'summary'],
    refetchInterval: 60_000,
    queryFn: ({ signal }) => adminApi.getCapabilitySummary({ signal }),
    retry: false,
  })
}
