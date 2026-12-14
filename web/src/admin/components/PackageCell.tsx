import { ecosystemLabel } from '@/admin/operatorEcosystems'
import EcosystemIcon from '@/components/EcosystemIcon'
import { isAdminEcosystem } from '@/lib/adminApi.types'
import { cn } from '@/lib/utils'

import './admin-parts.css'

/** Ecosystem logo and name (sans), muted when it is a secondary column. */
export function EcosystemName({ ecosystem, label, muted }: { ecosystem: string; label?: string; muted?: boolean }) {
  return (
    <span className={cn('admin-eco', muted && 'text-muted-foreground')}>
      {isAdminEcosystem(ecosystem) && <EcosystemIcon type={ecosystem} size={14} decorative />}
      {label ?? ecosystemLabel(ecosystem)}
    </span>
  )
}

/**
 * A package cell: the ecosystem logo, named for assistive technology, then
 * the package name in sans 500, truncated with an ellipsis and its full name
 * as the title. `ecosystemText` replaces the label (the audit log's 管理).
 */
export function PackageName({ ecosystem, name, ecosystemText, className }: { ecosystem: string; name: string; ecosystemText?: string; className?: string }) {
  const label = ecosystemText ?? ecosystemLabel(ecosystem)
  return (
    <span className={cn('admin-pkg', className)}>
      {isAdminEcosystem(ecosystem) ? <EcosystemIcon type={ecosystem} size={14} label={label} /> : <span className="sr-only">{label}</span>}
      <span className="admin-pkg-name" title={name || undefined}>{name || '—'}</span>
    </span>
  )
}
