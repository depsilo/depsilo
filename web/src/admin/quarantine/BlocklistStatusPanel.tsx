import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { formatInterval, syncAvailable } from '@/admin/blocklist/syncStatus'
import { KeyValueList } from '@/admin/components/KeyValueList'
import { AdminPanel, PanelChip } from '@/admin/components/AdminPanel'
import { Notice } from '@/admin/components/Notice'
import StatusMark from '@/components/StatusMark'
import type { BlocklistStatus } from '@/lib/adminApi.types'

import '@/admin/security/security.css'

interface BlocklistStatusPanelProps {
  status: BlocklistStatus & { enabled: true }
  /** The page's sync and override buttons, shown in the footer for writers. */
  actions: ReactNode
  /** A failed sync request (outside the full-check dialog). */
  syncError: string | null
  requested: boolean
  /** The per-ecosystem table. */
  children: ReactNode
}

/**
 * The dataset (恶意包阻断) in one panel: the mode as the chip, in the
 * product's words (拦截, or 仅提醒 in warn mode, never an action), the
 * readout strip (entries, check interval, source, proxy), the next-step
 * note, the per-ecosystem table, and the sync buttons in the footer.
 */
export default function BlocklistStatusPanel({ status, actions, syncError, requested, children }: BlocklistStatusPanelProps) {
  const { t, i18n } = useTranslation()
  const warn = status.mode === 'warn'
  const viaProxy = status.proxy_source && status.proxy_source !== 'direct'

  return (
    <AdminPanel
      title={t('security.capability_malicious_blocklist')}
      chip={<PanelChip tone={warn ? 'warning' : 'ok'}>{warn ? t('security.capabilityWarn') : t('security.capabilityBlock')}</PanelChip>}
      extra={status.running && (
        <span className="inline-flex items-center gap-1.5 text-[12px] leading-[18px] text-foreground-2">
          <StatusMark kind="live" />
          {t('quarantine.blocklist.running')}
        </span>
      )}
      footer={actions}
      flush
      data-blocklist-status
    >
      <div className="shadow-[inset_0_-1px_0_var(--divider)]">
        <KeyValueList
          layout="strip"
          aria-label={t('security.capability_malicious_blocklist')}
          items={[
            { id: 'entries', label: t('quarantine.blocklist.entries'), value: <span className="font-semibold">{status.entry_count.toLocaleString(i18n.language)}</span> },
            { id: 'interval', label: t('quarantine.blocklist.interval'), value: t('quarantine.blocklist.interval_value', { interval: formatInterval(status.sync_interval_seconds) }) },
            { id: 'source', label: t('quarantine.blocklist.source'), value: <span title={status.source || undefined}>{status.source || '—'}</span>, mono: Boolean(status.source) },
            {
              id: 'proxy',
              label: t('quarantine.blocklist.proxy'),
              rowProps: { 'data-blocklist-proxy': status.proxy_source || 'none' },
              value: !status.proxy_source ? '—' : !viaProxy ? t('quarantine.blocklist.proxy_none') : (
                <span className="flex min-w-0 items-baseline gap-2">
                  <span className={`min-w-0 truncate text-[12px] text-foreground-2${status.proxy ? ' font-mono' : ''}`} title={status.proxy || undefined}>{status.proxy || '—'}</span>
                  <span className="flex-none text-[12px] text-muted-foreground">{t(`quarantine.blocklist.proxy_via.${status.proxy_source}`)}</span>
                </span>
              ),
            },
          ]}
        />
      </div>
      <div className="space-y-2 px-3 py-2 shadow-[inset_0_-1px_0_var(--divider)]">
        {status.offline ? (
          <Notice tone="info">{t('quarantine.blocklist.offline_notice')}</Notice>
        ) : (
          <p className="text-[12px] leading-[18px] text-muted-foreground">
            {syncAvailable(status) ? t('quarantine.blocklist.first_use', { interval: formatInterval(status.sync_interval_seconds) }) : t('quarantine.blocklist.none_served')}
          </p>
        )}
        {syncError && <Notice tone="danger">{syncError}</Notice>}
        {requested && <p role="status" className="text-[12px] leading-[18px] text-[color:var(--ok-text)]">{t('quarantine.blocklist.requested')}</p>}
      </div>
      {children}
    </AdminPanel>
  )
}
