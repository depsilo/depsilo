import { useTranslation } from 'react-i18next'

import { AdminPanel, PanelChip, PanelLink } from '@/admin/components/AdminPanel'
import { Notice } from '@/admin/components/Notice'
import { PanelEmpty, PanelError, PanelLoading } from '@/admin/components/PanelState'
import { EcosystemName } from '@/admin/components/PackageCell'
import { getAdminRouteHref } from '@/admin/routes'
import { Badge } from '@/components/ui/badge'
import { NativeSelect } from '@/components/ui/native-select'
import { Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import type { AdminCascadeInfo, AdminUpstream } from '@/lib/adminApi.types'

function truncateMiddle(value: string, max = 48): string {
  const characters = Array.from(value)
  if (characters.length <= max) return value
  const half = Math.floor((max - 1) / 2)
  return `${characters.slice(0, half).join('')}…${characters.slice(-half).join('')}`
}

interface CascadeBindingsProps {
  info: AdminCascadeInfo
  upstreams: AdminUpstream[]
  peerNames: ReadonlySet<string>
  unresolved: number
  bound: number
  state: 'pending' | 'error' | 'success'
  canWrite: boolean
  saving: boolean
  onRetry: () => void
  onRebind: (upstream: AdminUpstream, via: string) => void
}

/**
 * The egress bindings of every Upstream (spec §6 tables): a flush panel
 * with the warnings as notice lines above a default-density table; the
 * via column is an sm select for write roles and a word otherwise.
 */
export default function CascadeBindings({ info, upstreams, peerNames, unresolved, bound, state, canWrite, saving, onRetry, onRebind }: CascadeBindingsProps) {
  const { t } = useTranslation()
  const headings = [
    t('cascade.upstreamEcosystem'),
    t('cascade.upstreamName'),
    t('cascade.upstreamURL'),
    t('cascade.upstreamVia'),
  ]
  return (
    <AdminPanel
      title={t('cascade.upstreamsTitle')}
      chip={state === 'success' && upstreams.length > 0 ? <PanelChip tone={unresolved > 0 ? 'warning' : undefined}>{`${bound} / ${upstreams.length}`}</PanelChip> : undefined}
      action={<PanelLink to={getAdminRouteHref('upstreams')}>{t('cascade.manageUpstreams')}</PanelLink>}
      flush
    >
      {state === 'pending' && <PanelLoading rows={6} head />}
      {state === 'error' && <PanelError message={t('cascade.bindingsUnavailable')} onRetry={onRetry} />}
      {state === 'success' && upstreams.length === 0 && <PanelEmpty icon="cloud_sync" title={t('cascade.noBindings')} />}
      {state === 'success' && upstreams.length > 0 && (
        <>
          <div className="cas-bindings-notes">
            {unresolved > 0 && <Notice tone="warning" variant="line">{t('cascade.unresolvedBody', { count: unresolved })}</Notice>}
            {canWrite && !info.enabled && <Notice tone="info" variant="line">{t('cascade.rebindRuntimeDisabled')}</Notice>}
          </div>
          <TableContainer label={t('cascade.upstreamsTitle')} minWidth={680} className="admin-scroll-region">
            <Table>
              <TableHeader>
                <TableRow>
                  {headings.map(heading => <TableHead key={heading} scope="col">{heading}</TableHead>)}
                  <TableHead scope="col" numeric>{t('cascade.upstreamPriority')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {upstreams.map(upstream => {
                  const via = upstream.via ?? ''
                  const missing = via !== '' && !peerNames.has(via)
                  return (
                    <TableRow key={upstream.id} data-cascade-upstream={upstream.id}>
                      <TableCell className="text-foreground-2"><EcosystemName ecosystem={upstream.adapter_type} /></TableCell>
                      <TableCell rowHeader>{upstream.name}</TableCell>
                      <TableCell className="font-mono text-[12px] leading-[18px] text-foreground-2">
                        <span title={upstream.url}>{truncateMiddle(upstream.url)}</span>
                      </TableCell>
                      <TableCell>
                        {canWrite ? (
                          <NativeSelect
                            controlSize="sm"
                            aria-label={t('cascade.upstreamVia')}
                            value={via}
                            disabled={saving}
                            onChange={event => onRebind(upstream, event.target.value)}
                          >
                            <option value="">{t('cascade.viaDirect')}</option>
                            {info.enabled && info.peers.map(peer => (
                              <option key={peer.name} value={peer.name}>{peer.name}</option>
                            ))}
                            {missing && <option value={via}>{t('cascade.viaMissing', { peer: via })}</option>}
                          </NativeSelect>
                        ) : missing ? (
                          <Badge variant="warning">{t('cascade.viaMissing', { peer: via })}</Badge>
                        ) : (
                          <span>{via || t('cascade.viaDirect')}</span>
                        )}
                      </TableCell>
                      <TableCell numeric>{upstream.priority}</TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </TableContainer>
        </>
      )}
    </AdminPanel>
  )
}
