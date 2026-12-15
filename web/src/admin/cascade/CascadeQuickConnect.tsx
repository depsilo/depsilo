import { useId, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { AdminPanel, PanelLink } from '@/admin/components/AdminPanel'
import { Notice } from '@/admin/components/Notice'
import StepCode from '@/admin/connect/StepCode'
import { getAdminRouteHref } from '@/admin/routes'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { adminApi } from '@/lib/api'
import { getApiError } from '@/lib/apiError'
import type { AdminCascadeJoinResponse, AdminCascadePairingResponse } from '@/lib/adminApi.types'

interface CascadeQuickConnectProps {
  canWrite: boolean
  /** Called after pairing or joining changed the cascade state. */
  onChanged: () => void
}

function loopbackAddress(value: string): boolean {
  try {
    const host = new URL(value).hostname.replace(/^\[|\]$/g, '')
    return host === 'localhost' || host === '::1' || /^127\./.test(host)
  } catch {
    return false
  }
}

/**
 * Pairing in two pastes: the parent generates a code, the child pastes it.
 * Both sides take effect at once, without a restart.
 */
export default function CascadeQuickConnect({ canWrite, onChanged }: CascadeQuickConnectProps) {
  const { t } = useTranslation()
  const [tab, setTab] = useState('join')
  const [address, setAddress] = useState(() => window.location.origin)
  const [code, setCode] = useState('')
  const [routeAll, setRouteAll] = useState(true)
  const [pairing, setPairing] = useState<AdminCascadePairingResponse | null>(null)
  const [joined, setJoined] = useState<AdminCascadeJoinResponse | null>(null)
  const addressId = useId()
  const codeId = useId()
  const routeAllId = useId()

  const pairMutation = useMutation({
    mutationFn: async () => (await adminApi.createCascadePairing(address.trim())).data,
    onSuccess: data => {
      setPairing(data)
      if (data.enabled_now) onChanged()
    },
  })
  const joinMutation = useMutation({
    mutationFn: async () => (await adminApi.joinCascade({ code: code.trim(), route_all: routeAll })).data,
    onSuccess: data => {
      setJoined(data)
      setCode('')
      onChanged()
    },
  })

  return <AdminPanel title={t('cascade.quick.title')} data-cascade-pairing className="min-w-0">
    <Tabs value={tab} onValueChange={value => setTab(String(value))}>
      <TabsList aria-label={t('cascade.quick.title')} className="w-full [&>*]:flex-1">
        <TabsTrigger value="join">{t('cascade.pairing.tabJoin')}</TabsTrigger>
        <TabsTrigger value="parent">{t('cascade.pairing.tabParent')}</TabsTrigger>
        <TabsTrigger value="client">{t('cascade.quick.tabClient')}</TabsTrigger>
      </TabsList>

      <TabsContent value="join" className="space-y-3 pt-3 text-[13px] leading-5">
        <p className="text-foreground-2">{t('cascade.pairing.joinGuide')}</p>
        <form
          className="space-y-3"
          onSubmit={event => { event.preventDefault(); if (code.trim()) joinMutation.mutate() }}
        >
          <fieldset className="space-y-3" disabled={!canWrite || joinMutation.isPending}>
            <Field>
              <FieldLabel htmlFor={codeId}>{t('cascade.pairing.codeLabel')}</FieldLabel>
              <Textarea
                id={codeId}
                className="min-h-20 font-mono text-[12px]"
                value={code}
                spellCheck={false}
                autoComplete="off"
                placeholder="depsilo-pair-1.…"
                onChange={event => setCode(event.target.value)}
              />
            </Field>
            <Field orientation="horizontal">
              <Checkbox id={routeAllId} checked={routeAll} onCheckedChange={value => setRouteAll(Boolean(value))} />
              <FieldLabel htmlFor={routeAllId}>{t('cascade.pairing.routeAll')}</FieldLabel>
            </Field>
            <p className="text-[12px] leading-[18px] text-muted-foreground">{t('cascade.pairing.routeAllHint')}</p>
            <Button type="submit" size="sm" disabled={!code.trim()} aria-busy={joinMutation.isPending || undefined}>
              {t(joinMutation.isPending ? 'cascade.pairing.joining' : 'cascade.pairing.join')}
            </Button>
          </fieldset>
        </form>
        {joinMutation.isError && (
          <Notice tone="danger">{t('cascade.pairing.joinFailed', { reason: getApiError(joinMutation.error).message })}</Notice>
        )}
        {joined && !joinMutation.isError && (
          <Notice tone="ok" data-cascade-joined>
            <div className="space-y-1">
              <p>{routeAll && !joined.restart_required
                ? t('cascade.pairing.joined', { url: joined.url, peer: joined.peer, count: joined.bound })
                : t('cascade.pairing.joinedNoRoute', { url: joined.url, peer: joined.peer })}</p>
              {joined.skipped.length > 0 && <p>{t('cascade.pairing.skipped', { list: joined.skipped.join(', ') })}</p>}
            </div>
          </Notice>
        )}
        {joined?.insecure_http_allowed && <Notice tone="warning">{t('cascade.pairing.insecureEnabled')}</Notice>}
        {joined?.restart_required && <Notice tone="warning">{t('cascade.pendingRestart')}</Notice>}
      </TabsContent>

      <TabsContent value="parent" className="space-y-3 pt-3 text-[13px] leading-5">
        <p className="text-foreground-2">{t('cascade.pairing.parentGuide')}</p>
        <form
          className="space-y-3"
          onSubmit={event => { event.preventDefault(); pairMutation.mutate() }}
        >
          <fieldset className="space-y-3" disabled={!canWrite || pairMutation.isPending}>
            <Field>
              <FieldLabel htmlFor={addressId}>{t('cascade.pairing.addressLabel')}</FieldLabel>
              <Input id={addressId} className="font-mono" value={address} autoComplete="off" spellCheck={false} onChange={event => { setAddress(event.target.value); setPairing(null) }} />
              <FieldDescription>{t('cascade.pairing.addressHint')}</FieldDescription>
            </Field>
            {loopbackAddress(address) && <Notice tone="warning">{t('cascade.pairing.loopbackWarning')}</Notice>}
            <Button type="submit" size="sm" disabled={!address.trim()} aria-busy={pairMutation.isPending || undefined}>
              {t(pairMutation.isPending ? 'cascade.pairing.generating' : 'cascade.pairing.generate')}
            </Button>
          </fieldset>
        </form>
        {pairMutation.isError && (
          <Notice tone="danger">{t('cascade.pairing.generateFailed', { reason: getApiError(pairMutation.error).message })}</Notice>
        )}
        {pairing && (
          <div className="space-y-2" data-cascade-pairing-code>
            {pairing.enabled_now && <Notice tone="ok">{t('cascade.pairing.enabledNow')}</Notice>}
            {pairing.restart_required && <Notice tone="warning">{t('cascade.pendingRestart')}</Notice>}
            <StepCode key={pairing.code} caption={t('cascade.pairing.codeLabel')} copyName={t('cascade.pairing.codeLabel')} code={pairing.code} />
            <p className="text-[12px] leading-[18px] text-muted-foreground">{t('cascade.pairing.codeSecret')}</p>
          </div>
        )}
      </TabsContent>

      <TabsContent value="client" className="space-y-3 pt-3 text-[13px] leading-5">
        <p className="text-foreground-2">{t('cascade.quick.clientGuide')}</p>
        <PanelLink to={getAdminRouteHref('connect')}>{t('cascade.quick.viewAllClients')}</PanelLink>
      </TabsContent>
    </Tabs>
    <div className="mt-3 space-y-1 pt-3 text-[12px] leading-[18px] text-muted-foreground shadow-[inset_0_1px_0_var(--divider)]">
      <p>{t('cascade.pairing.cliHint')}</p>
      <p>{t('cascade.quick.scopeHint')}</p>
    </div>
  </AdminPanel>
}
