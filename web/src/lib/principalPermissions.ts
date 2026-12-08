import type { Principal } from './adminApi.types'

export function canManageCredentials(principal: Principal | undefined): boolean {
  if (!principal?.can_write || principal.permission_source !== 'local' || !['password', 'api_token'].includes(principal.login_method)) return false
  return principal.can_manage_credentials
}
