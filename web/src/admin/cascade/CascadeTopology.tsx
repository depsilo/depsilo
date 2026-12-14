import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { AdminPanel, PanelChip } from '@/admin/components/AdminPanel'
import { KeyValueList, type KeyValueItem } from '@/admin/components/KeyValueList'
import Icon, { type IconName } from '@/components/Icon'
import StatusMark from '@/components/StatusMark'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTransientState } from '@/hooks/useTransientFlag'
import type { AdminCascadeInfo } from '@/lib/adminApi.types'
import { copyText } from '@/lib/clipboard'

import './cascade.css'

interface CascadeTopologyProps {
  info: AdminCascadeInfo
  boundUpstreams: number | null
  unresolved: number
}

function FlowNode({ icon, title, subtitle, mono = false, current = false }: {
  icon: IconName
  title: ReactNode
  subtitle?: ReactNode
  mono?: boolean
  current?: boolean
}) {
  return (
    <div data-cascade-node data-current={current || undefined} className="cas-node">
      <span className="cas-node-icon" aria-hidden="true"><Icon name={icon} size="sm" /></span>
      <span className="cas-node-text">
        <span className="cas-node-title">{title}</span>
        {subtitle && <span className={mono ? 'cas-node-sub font-mono' : 'cas-node-sub'}>{subtitle}</span>}
      </span>
    </div>
  )
}

function FlowArrow({ label, active }: { label: string; active: boolean }) {
  return (
    <span className="cas-arrow" data-active={active || undefined}>
      <span className="cas-arrow-label">{label}</span>
      <span className="cas-arrow-line" aria-hidden="true" />
    </span>
  )
}

/**
 * The runtime panel of the Cascade page: the request path (clients, this
 * instance, its parents or the origin) on the left, the readout of the
 * instance, relay path and bindings on the right, and one line per parent
 * with a mark and a word.
 */
export default function CascadeTopology({ info, boundUpstreams, unresolved }: CascadeTopologyProps) {
  const { t } = useTranslation()
  const [copied, showCopied] = useTransientState(false)
  const peers = info.peers
  const roleLabel = !info.enabled
    ? t('cascade.roleDisabled')
    : (peers.length > 0 ? t('cascade.roleBothShort') : t('cascade.roleParentShort'))
  const peerTitle = peers.length > 0
    ? peers.slice(0, 2).map(peer => peer.name).join(' · ') + (peers.length > 2 ? ` +${peers.length - 2}` : '')
    : t('cascade.topology.direct')

  // The readout always fills the panel's right column: the mode and the
  // parent first, so a disabled or unconfigured instance still reads framed.
  const items: KeyValueItem[] = [
    { id: 'role', label: t('cascade.roleLabel'), value: roleLabel },
    { id: 'parent', label: t('cascade.peersLabel'), value: peers.length > 0 ? peerTitle : t('cascade.topology.direct') },
  ]
  if (info.enabled) items.push({ id: 'hops', label: t('cascade.config.maxHops'), value: info.max_hops })
  if (info.enabled && info.instance_id) {
    items.push({
      id: 'instance',
      label: t('cascade.instanceId'),
      mono: true,
      value: (
        <span className="cas-kv-copy">
          <span className="truncate" title={info.instance_id}>{info.instance_id}</span>
          <Tooltip>
            <TooltipTrigger render={
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={t('cascade.copyInstanceId')}
                onClick={() => { void copyText(info.instance_id).then(ok => { if (ok) showCopied(true) }) }}
              />
            }>
              <Icon name={copied ? 'check' : 'content_copy'} size="sm" />
            </TooltipTrigger>
            <TooltipContent>{t('cascade.copyInstanceId')}</TooltipContent>
          </Tooltip>
        </span>
      ),
    })
    items.push({ id: 'relay', label: t('cascade.relayPath'), value: info.relay_path, mono: true })
  }
  if (boundUpstreams === null || boundUpstreams > 0 || info.enabled) {
    // The label keeps a trailing space so the readout reads "label value" as text.
    items.push({ id: 'bound', label: <>{t('cascade.boundLabel')}{' '}</>, value: boundUpstreams ?? '—' })
  }
  if (unresolved > 0) {
    items.push({
      id: 'unresolved',
      label: <>{t('cascade.unresolvedLabel')}{' '}</>,
      value: <span className="cas-warn">{unresolved}</span>,
    })
  }
  const peerLines = info.enabled ? peers.filter(peer => peer.last_failure || peer.last_success_at) : []

  return (
    <AdminPanel
      data-cascade-topology
      title={t('cascade.runtimeTitle')}
      chip={<PanelChip tone={info.enabled ? 'ok' : undefined}>{t(info.enabled ? 'cascade.enabled' : 'cascade.disabled')}</PanelChip>}
    >
      <div className="cas-runtime-frame">
      <div className="cas-runtime">
        <div className="cas-flow">
          <FlowNode icon="computer" title={t('cascade.topology.clients')} subtitle="npm · pip · go" />
          <FlowArrow label={t('cascade.topology.serviceRequests')} active={info.enabled} />
          <FlowNode
            icon="hub"
            title={roleLabel}
            subtitle={info.enabled && info.instance_id ? t('cascade.topology.instance', { id: info.instance_id.slice(0, 10) }) : undefined}
            current
          />
          <FlowArrow
            label={peers.length > 0 ? t('cascade.topology.originRequests') : t('cascade.topology.direct')}
            active={info.enabled && peers.length > 0}
          />
          <FlowNode
            icon={peers.length > 0 ? 'cloud_sync' : 'database'}
            title={peerTitle}
            subtitle={peers.length > 0 ? peers[0].url : t('cascade.topology.directHint')}
            mono={peers.length > 0}
          />
        </div>
        <div className="cas-readout">
            <KeyValueList items={items} aria-label={t('cascade.runtimeTitle')} />
            {(peerLines.length > 0 || (info.enabled && peers.length > 0)) && (
              <ul className="cas-peers">
                {peerLines.map(peer => peer.last_failure ? (
                  <li key={peer.name} data-cascade-peer-fallback={peer.name} title={peer.last_failure}>
                    <StatusMark kind="down-warning" />
                    <span>{t('cascade.peerFallback', { name: peer.name, reason: peer.last_failure })}</span>
                  </li>
                ) : (
                  <li key={peer.name} data-cascade-peer-ok={peer.name}>
                    <StatusMark kind="ok" />
                    <span>{t('cascade.peerHealthy', { name: peer.name })}</span>
                  </li>
                ))}
                {info.enabled && peers.length > 0 && (
                  <li className="cas-peers-note">{t(info.direct_fallback ? 'cascade.fallbackOn' : 'cascade.fallbackOff')}</li>
                )}
              </ul>
            )}
        </div>
      </div>
      </div>
    </AdminPanel>
  )
}
