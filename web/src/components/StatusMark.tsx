import { cn } from '@/lib/utils'

// The Admin's status marks (spec §6 "Status marks"): 8px shapes that carry
// meaning by shape as well as colour, always paired with a word or a title.
//   ok, hit, fetched      filled circle (`--ok`, `--viz-hit`, `--viz-fetched`)
//   slow                  `--warn` triangle, 9 wide
//   down                  `--danger` square, radius 2
//   down-warning          `--warn` square (a standby that is down)
//   blocked               `--warn` square
//   failed                `--danger` 6px diamond (a failed request)
//   standby, unknown      hollow 1.5px `--muted-foreground` ring
//   standby-down          hollow square (standby unreachable)
//   live                  6px `--ok` dot that pulses once every 2s
// The Portal keeps StatusDot; this is the Admin's mark.
export type StatusMarkKind =
  | 'ok' | 'hit' | 'fetched' | 'slow' | 'down' | 'down-warning' | 'blocked'
  | 'failed' | 'standby' | 'unknown' | 'standby-down' | 'live'

const shape: Record<StatusMarkKind, string> = {
  ok: 'rounded-full bg-ok',
  hit: 'rounded-full bg-viz-hit',
  fetched: 'rounded-full bg-viz-fetched',
  slow: 'w-[9px] bg-warn [clip-path:polygon(50%_0,100%_100%,0_100%)]',
  down: 'rounded-[2px] bg-danger',
  'down-warning': 'rounded-[2px] bg-warn',
  blocked: 'rounded-[2px] bg-warn',
  failed: 'm-px size-1.5 rotate-45 bg-danger',
  standby: 'rounded-full shadow-[inset_0_0_0_1.5px_var(--muted-foreground)]',
  unknown: 'rounded-full shadow-[inset_0_0_0_1.5px_var(--muted-foreground)]',
  'standby-down': 'rounded-[2px] shadow-[inset_0_0_0_1.5px_var(--muted-foreground)]',
  // `dot-live` (index.css) pulses in currentColor and stops under reduced
  // motion; the Admin pulses it once every 2s (admin/admin-theme.css).
  live: 'm-px size-1.5 rounded-full bg-ok text-ok dot-live',
}

interface StatusMarkProps {
  kind: StatusMarkKind
  /** Hover text; the mark stays hidden from assistive technology. */
  title?: string
  /** Names the mark for assistive technology when no adjacent word does. */
  label?: string
  className?: string
}

export default function StatusMark({ kind, title, label, className }: StatusMarkProps) {
  return (
    <span
      data-status-mark={kind}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      title={title}
      // Forced colours would drop the fills and the ring shadows; the marks
      // keep their own paint there because the shape is the signal.
      className={cn('inline-block size-2 flex-none forced-color-adjust-none', shape[kind], className)}
    />
  )
}

type HealthStatus = 'healthy' | 'degraded' | 'failed' | 'unknown'

const healthKind: Record<HealthStatus, StatusMarkKind> = {
  healthy: 'ok',
  degraded: 'slow',
  failed: 'down',
  unknown: 'unknown',
}

// An Upstream's runtime health as a mark: healthy circle, degraded (slow)
// triangle, failed (down) square, unknown ring.
export function HealthMark({ status, ...props }: Omit<StatusMarkProps, 'kind'> & { status: HealthStatus }) {
  return <StatusMark kind={healthKind[status]} {...props} />
}
