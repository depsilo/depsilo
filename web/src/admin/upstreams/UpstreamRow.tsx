import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { HealthMark } from '@/components/StatusMark'
import { HeartbeatBar, type UpstreamItem } from '@/components/UpstreamCard'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'
import { upstreamBadges, upstreamRole } from '@/lib/upstreamGroups'
import { upstreamStatus } from '@/lib/upstreamStatus'

import { FailureReason } from './FailureReason'
import { normalizeProbeInterval } from './probeInterval'
import { upstreamEndpointLabel } from './upstreamForm'

export interface ViaState {
  pending: boolean
  error: boolean
  enabled: boolean
  peers: readonly string[]
}

interface UpstreamRowProps {
  upstream: UpstreamItem
  /** Draw the 24-hour heartbeat strip (off when no Upstream has observations). */
  showBeat: boolean
  /** Print the priority in the facts line (off when the tier caption names it). */
  showPriority: boolean
  /** A shared fake-IP notice explains the cause once; the row keeps its short line. */
  shortFailure: boolean
  /** The last manual check request itself failed. */
  checkFailed: boolean
  via: ViaState
  formatTime: (iso: string) => string
  /** Check, edit and delete (write roles only). They share the name's parent. */
  actions?: ReactNode
}

/**
 * One Upstream as a compact control-room row (guide §4, the Overview's
 * Upstream health panel): a 32px line of health mark and word, name 13/500
 * with its chips, the mono endpoint truncating, the heartbeat when there is
 * history to draw, the average latency and the row icons; then one muted
 * facts line (priority, probe, last check) ending in the connection-details
 * disclosure, which opens under it without moving the grid.
 */
export default function UpstreamRow({ upstream, showBeat, showPriority, shortFailure, checkFailed, via, formatTime, actions }: UpstreamRowProps) {
  const { t } = useTranslation()
  const status = upstreamStatus(upstream)
  const role = upstreamRole(upstream)
  const badges = upstreamBadges({ ...upstream, inUse: undefined })
  // A failed upstream's average includes the time its failed attempts took,
  // which is not a response latency.
  const noLatency = status === 'failed' || upstream.has_observations === false
    || (upstream.has_observations === undefined && upstream.avg_latency_ms <= 1)
  const latency = noLatency ? '—' : `${upstream.avg_latency_ms} ms`
  // The row's status word reads like the page's health filter (Healthy, not
  // the Status page's in-sentence "healthy"); the Chinese words are the same.
  const statusWord = {
    healthy: t('upstreams.statusHealthy'),
    degraded: t('upstreams.statusDegraded'),
    failed: t('upstreams.statusFailed'),
    unknown: t('status.unknown'),
  }[status]
  const endpoint = upstreamEndpointLabel(upstream.url ?? '')
  const probe = upstream.probeMode === 'active' && upstream.workerRunning === false
    ? t('upstreams.probeStopped')
    : upstream.probeMode === 'active'
      ? t('upstreams.activeProbeValue', { interval: normalizeProbeInterval(upstream.probeInterval ?? '—') })
      : t('upstreams.passiveProbeValue')

  return (
    <div
      data-upstream-row
      data-upstream-status={status}
      data-upstream-in-use={role ? String(role === 'in_use') : undefined}
      className="up-row"
    >
      <div className="up-row-head">
        <span className="up-row-status"><HealthMark status={status} />{statusWord}</span>
        <span className="up-row-ident">
          <span className="up-row-name" title={upstream.name}>{upstream.name}</span>
          {role && (
            <Badge variant="neutral" data-upstream-role={role} className={cn(role === 'in_use' && 'up-role-in-use')}>
              {t(`status.role.${role}`)}
            </Badge>
          )}
          {badges.length > 0 && (
            <span data-upstream-badges className="up-row-badges">
              {badges.map(badge => (
                <Badge key={badge} variant={badge === 'forwards_credentials' ? 'warning' : 'outline'} data-upstream-badge={badge} className="up-badge">
                  {t(`upstreams.badge.${badge}`)}
                </Badge>
              ))}
            </span>
          )}
        </span>
        <span className="up-row-url" title={endpoint}>{endpoint}</span>
        {showBeat && <span className="up-row-beat"><HeartbeatBar upstream={upstream} /></span>}
        <span className="up-row-lat" data-slow={status === 'degraded' || undefined} data-empty={noLatency || undefined}>
          <span aria-hidden="true">{latency}</span>
          <span className="sr-only">{t('status.averageLatency', { value: latency })}</span>
        </span>
        {actions}
      </div>
      <div data-upstream-metadata className="up-row-meta">
        {upstream.repos && upstream.repos.length > 0 && (
          <p data-upstream-repos className="up-row-line up-row-repos">{t('upstreams.reposValue', { repos: upstream.repos.join(', ') })}</p>
        )}
        {upstream.failure && status === 'failed' && (
          <div className="up-row-failure"><FailureReason failure={upstream.failure} proxySource={upstream.proxySource} short={shortFailure} /></div>
        )}
        {checkFailed && <p className="up-row-line text-danger-text">{t('upstreams.checkRequestFailedShort')}</p>}
        <div className="up-row-facts">
          {showPriority && <span>{t('upstreams.priorityValue', { priority: upstream.priority ?? 1 })}</span>}
          <span>{probe}</span>
          {upstream.lastCheckedAt
            ? <time dateTime={upstream.lastCheckedAt} title={upstream.lastCheckedAt}>{t('upstreams.lastCheckedValue', { time: formatTime(upstream.lastCheckedAt) })}</time>
            : <span>{t('upstreams.neverChecked')}</span>}
          <UpstreamDetails upstream={upstream} via={via} />
        </div>
      </div>
    </div>
  )
}

function UpstreamDetails({ upstream, via }: { upstream: UpstreamItem; via: ViaState }) {
  const { t } = useTranslation()
  const peer = upstream.via
  return (
    <details className="up-details">
      <summary>{t('upstreams.connectionDetails')}</summary>
      <ul>
        <li>{upstream.has_observations === false ? t('upstreams.successRateUnknown') : t('upstreams.successRateValue', { rate: Math.round((upstream.success_rate ?? 0) * 100) })}</li>
        <li className="up-details-hint">{t('upstreams.successRateHint')}</li>
        <li>{upstream.proxySource === 'default' ? t('upstreams.proxyDefault')
          : upstream.proxySource === 'upstream' || upstream.proxy ? t('upstreams.proxyEnabled')
          : t('upstreams.proxyNotConfigured')}</li>
        <li>{!peer ? t('upstreams.viaDirect')
          : via.pending || via.error ? t('upstreams.viaUnknown', { peer })
          : !via.enabled ? t('upstreams.viaDisabled', { peer })
          : !via.peers.includes(peer) ? t('upstreams.viaNotConfigured', { peer })
          : t('upstreams.viaValue', { peer })}</li>
      </ul>
    </details>
  )
}
