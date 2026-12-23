import { queryOptions, type QueryClient } from '@tanstack/react-query'

import { adminApi } from '@/lib/api'

/*
 * Server resources that more than one file reads or writes. A reader spreads
 * the options and adds its own timing; a writer passes `.queryKey`, which
 * carries the cached type to getQueryData and setQueryData. The cached shapes
 * differ: capabilities and latencies keep the whole Axios response.
 */

/** Every ordinary Upstream, as the Upstreams workspace edits it. */
export const upstreamListQuery = queryOptions({
  queryKey: ['admin', 'upstreams'],
  queryFn: async ({ signal }) => (await adminApi.listUpstreams({ signal })).data,
  retry: false,
})

/** The 24-hour probe history. Its key extends the list's, so invalidating the list refreshes it too. */
export const upstreamLatenciesQuery = queryOptions({
  queryKey: [...upstreamListQuery.queryKey, 'latencies', '24h'],
  queryFn: ({ signal }) => adminApi.getUpstreamLatencies('24h', { signal }),
  retry: false,
})

/**
 * Stops a list read in flight before a write, so an older answer cannot
 * overwrite the result. The latency history keeps loading.
 */
export function cancelUpstreamListRead(queryClient: QueryClient): Promise<void> {
  return queryClient.cancelQueries({ queryKey: upstreamListQuery.queryKey, exact: true })
}

/** The cascade peers this instance runs with. */
export const cascadeInfoQuery = queryOptions({
  queryKey: ['admin', 'cascade'],
  queryFn: async ({ signal }) => (await adminApi.getCascadeInfo({ signal })).data,
  retry: false,
})

/** The running build and what each protection covers. */
export const capabilitySummaryQuery = queryOptions({
  queryKey: ['admin', 'capabilities', 'summary'],
  queryFn: ({ signal }) => adminApi.getCapabilitySummary({ signal }),
  retry: false,
})
