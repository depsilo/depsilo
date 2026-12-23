import { useQuery } from '@tanstack/react-query'

import { capabilitySummaryQuery } from '@/admin/queries'

/** The capability summary, shared by the matrix and the scan panel's policy snapshot row. */
export function useCapabilitySummary() {
  return useQuery({
    ...capabilitySummaryQuery,
    refetchInterval: 60_000,
  })
}
