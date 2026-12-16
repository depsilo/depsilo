import { useQuery } from '@tanstack/react-query'
import { authApi } from '@/lib/api'
import { canManageCredentials } from '@/lib/principalPermissions'
import type { Principal } from '@/lib/adminApi.types'

const principalQueryKey = ['auth', 'principal'] as const

function canWrite(principal: Principal | undefined): boolean {
  return principal?.can_write === true
}

export function usePrincipal(enabled = true) {
  const query = useQuery({
    queryKey: principalQueryKey,
    queryFn: async ({ signal }) => (await authApi.me({ signal })).data,
    enabled,
    retry: false,
    // The bar and the /admin gate read the principal at different moments; a
    // later mount must show a failed read (with its retry), not quietly
    // repeat it.
    retryOnMount: false,
    staleTime: 30_000,
  })
  return { ...query, principal: query.data, canWrite: canWrite(query.data), canManageCredentials: canManageCredentials(query.data) }
}
