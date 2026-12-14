import { type ReactNode } from 'react'

interface SectionHeaderProps {
  title: string
  action?: ReactNode
  /** Subtle subtitle under the title (e.g. range descriptor). */
  hint?: string
  /** Keep dense dashboard sections grouped by spacing instead of another rule. */
  divider?: boolean
  /**
   * `caption` is the section caption inside a panel (spec §6): 12/18 500 in
   * the muted text role, 4px above its content, no rule, no action.
   */
  variant?: 'title' | 'caption'
}

// An Admin section heading. The default is a section title in the panel-title
// role (14/20 600) over a 1px `--divider` rule; `caption` names a group inside
// a panel (`流量最高的时段`, `防护覆盖`).
export default function SectionHeader({ title, action, hint, divider = true, variant = 'title' }: SectionHeaderProps) {
  if (variant === 'caption') {
    return <h3 data-section-caption className="mb-1 text-[12px] leading-[18px] font-[500] text-muted-foreground">{title}</h3>
  }
  return (
    <header className={`mb-4 flex flex-col gap-3 pb-2 sm:flex-row sm:items-end sm:justify-between ${divider ? 'border-b border-[var(--divider)]' : ''}`}>
      <div className="min-w-0">
        <h2 className="text-[14px] leading-5 font-[600] text-foreground">
          {title}
        </h2>
        {hint && (
          <p className="mt-1 text-[12px] leading-[18px] text-muted-foreground">
            {hint}
          </p>
        )}
      </div>
      {action && <div className="flex min-w-0 w-full flex-wrap items-center gap-2 sm:w-auto">{action}</div>}
    </header>
  )
}
