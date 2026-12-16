import { useQuery } from '@tanstack/react-query'
import { canManageCredentials } from '@/lib/principalPermissions'
import type { Principal } from '@/lib/adminApi.types'
import { principalQuery, useSessionToken } from '@/lib/session'

function canWrite(principal: Principal | undefined): boolean {
  return principal?.can_write === true
}

/** The signed-in principal and what it may do (the session's /auth/me read). */
export function usePrincipal() {
  const query = useQuery(principalQuery(useSessionToken()))
  return { ...query, principal: query.data, canWrite: canWrite(query.data), canManageCredentials: canManageCredentials(query.data) }
}
