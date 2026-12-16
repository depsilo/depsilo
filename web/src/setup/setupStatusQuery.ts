import { queryOptions } from '@tanstack/react-query'

import { setupApi } from '@/lib/api'

/**
 * The anonymous GET /api/v1/setup/status read. SetupGate decides the /admin
 * subtree from it (and re-reads a cached "setup required" when it mounts);
 * the top bar's sign-in button reads it (only without a token) to say
 * 完成初始设置 before the first administrator exists.
 */
export const setupStatusQuery = queryOptions({
  queryKey: ['setup-status'],
  queryFn: setupApi.getStatus,
  retry: false,
  staleTime: Infinity,
})
