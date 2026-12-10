import type {
  BlocklistEcosystem,
  BlocklistErrorKind,
  BlocklistImportProgress,
  BlocklistStatus,
} from '@/lib/adminApi.types'

type BadgeVariant = 'success' | 'warning' | 'destructive' | 'neutral' | 'secondary'

/** How one dataset ecosystem's state reads in the Admin blocklist table. */
export interface EcosystemStateView {
  /** i18n key of the badge label; importing_progress takes {{percent}}. */
  labelKey: string
  variant: BadgeVariant
  /** Whole percent of the work in flight, when its total is known. */
  percent: number | null
  /** i18n key of the muted line under the badge, when one applies. */
  noteKey: string | null
}

type StateInput = Pick<BlocklistEcosystem, 'state' | 'activated_at' | 'imported_at' | 'progress' | 'layout'>

const prefix = 'quarantine.blocklist'

/** The whole percent of an import in flight, or null while its total is unknown. */
export function importPercent(progress: BlocklistImportProgress | undefined): number | null {
  if (!progress || progress.total <= 0) return null
  return Math.min(100, Math.max(0, Math.floor((progress.done * 100) / progress.total)))
}

function layoutNoteKey(layout: BlocklistEcosystem['layout']): string | null {
  return layout === 'archive_only' || layout === 'records_only' ? `${prefix}.layout.${layout}` : null
}

/**
 * A waiting ecosystem that is already activated is queued behind another
 * ecosystem's work; a failing one keeps blocking only when it has data.
 */
export function ecosystemStateView(ecosystem: StateInput): EcosystemStateView {
  switch (ecosystem.state) {
    case 'current':
      return { labelKey: `${prefix}.state.current`, variant: 'success', percent: null, noteKey: layoutNoteKey(ecosystem.layout) }
    case 'importing': {
      const percent = importPercent(ecosystem.progress)
      return {
        labelKey: percent === null ? `${prefix}.state.importing` : `${prefix}.state.importing_progress`,
        variant: 'secondary',
        percent,
        noteKey: ecosystem.progress ? `${prefix}.phase.${ecosystem.progress.phase}` : null,
      }
    }
    case 'failing':
      return ecosystem.imported_at
        ? { labelKey: `${prefix}.state.failing`, variant: 'warning', percent: null, noteKey: `${prefix}.state_note.keeps_blocking` }
        : { labelKey: `${prefix}.state.failing`, variant: 'destructive', percent: null, noteKey: `${prefix}.state_note.no_data` }
    case 'waiting':
      return ecosystem.activated_at
        ? { labelKey: `${prefix}.state.queued`, variant: 'neutral', percent: null, noteKey: `${prefix}.state_note.queued` }
        : { labelKey: `${prefix}.state.waiting`, variant: 'neutral', percent: null, noteKey: `${prefix}.state_note.first_use` }
    case 'offline':
      return { labelKey: `${prefix}.state.offline`, variant: 'neutral', percent: null, noteKey: `${prefix}.state_note.offline` }
    default:
      return { labelKey: `${prefix}.state.not_served`, variant: 'neutral', percent: null, noteKey: null }
  }
}

const hintKinds: Readonly<Record<BlocklistErrorKind, string>> = {
  egress_fake_ip: 'egress_fake_ip',
  egress_shared_address: 'egress_shared_address',
  egress_reserved: 'egress_reserved',
  egress_private: 'egress_private',
  egress_proxy: 'egress_proxy',
  dns: 'unreachable',
  timeout: 'unreachable',
  connection_refused: 'unreachable',
  network: 'unreachable',
  tls: 'tls',
  http_status: 'http_status',
  missing_layout: 'missing_layout',
  invalid_data: 'invalid_data',
  store: 'store',
}

/**
 * The remedy for an ecosystem's last failure, by its kind; null without a
 * failure. A kind from a newer server gets the generic remedy.
 */
export function errorHintKey(ecosystem: Pick<BlocklistEcosystem, 'last_error' | 'error_kind'>): string | null {
  if (!ecosystem.last_error && !ecosystem.error_kind) return null
  const kind = ecosystem.error_kind && Object.hasOwn(hintKinds, ecosystem.error_kind) ? hintKinds[ecosystem.error_kind] : 'unknown'
  return `${prefix}.hint.${kind}`
}

/** What a row offers: downloading an ecosystem still waiting for its first use, or retrying a failing one. */
export function ecosystemAction(ecosystem: Pick<BlocklistEcosystem, 'state' | 'activated_at'>): 'download' | 'retry' | null {
  if (ecosystem.state === 'waiting' && !ecosystem.activated_at) return 'download'
  if (ecosystem.state === 'failing') return 'retry'
  return null
}

/** Whether a sync is in flight, so the status should refresh quickly. */
export function syncInFlight(status: Pick<BlocklistStatus, 'running' | 'ecosystems'>): boolean {
  return status.running || status.ecosystems.some(ecosystem => ecosystem.state === 'importing')
}

/** Whether this instance downloads anything at all: not isolated, and serving a dataset ecosystem. */
export function syncAvailable(status: Pick<BlocklistStatus, 'offline' | 'ecosystems'>): boolean {
  return !status.offline && status.ecosystems.some(ecosystem => ecosystem.state !== 'not_served')
}

/** A check interval in its largest whole unit: 3600 → "1h", 900 → "15m". */
export function formatInterval(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '—'
  for (const [unit, size] of [['d', 86_400], ['h', 3_600], ['m', 60]] as const) {
    if (seconds % size === 0) return `${seconds / size}${unit}`
  }
  return `${seconds}s`
}
