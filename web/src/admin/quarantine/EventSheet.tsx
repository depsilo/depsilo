import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'

import { KeyValueList, type KeyValueItem } from '@/admin/components/KeyValueList'
import { getAdminRouteHref } from '@/admin/routes'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { usePrincipal } from '@/hooks/usePrincipal'
import type { QuarantineEvent } from '@/lib/adminApi.types'
import { formatTime } from '@/lib/utils'

import { EcosystemName } from '@/admin/components/PackageCell'
import { ActionWord } from './parts'

/** One event's evidence: the decision and its facts as pairs, then the next step for a writer. */
export default function EventSheet({ event, onClose }: { event: QuarantineEvent | null; onClose: () => void }) {
  const { t } = useTranslation()
  const { canWrite } = usePrincipal()
  const interventionHref = (view: string) => event
    ? `${getAdminRouteHref('quarantine')}?${new URLSearchParams({ tab: view, draft: '1', ecosystem: event.ecosystem, package: event.package, version: event.version })}`
    : ''

  const items: KeyValueItem[] = event ? [
    { label: t('quarantine.col.action'), value: <ActionWord action={event.action} /> },
    { label: t('quarantine.col.ecosystem'), value: <EcosystemName ecosystem={event.ecosystem} /> },
    { label: t('quarantine.col.version'), value: event.version, mono: true },
    { label: t('quarantine.col.reason'), value: <span className="whitespace-pre-wrap">{event.reason || '—'}</span> },
    { label: t('quarantine.col.time'), value: <span className="tabular-nums">{formatTime(event.created_at)}</span> },
    ...(event.threshold_seconds > 0 ? [
      { label: t('quarantine.eventThreshold'), value: <span className="tabular-nums">{t('quarantine.seconds', { count: event.threshold_seconds })}</span> },
      { label: t('quarantine.eventAge'), value: <span className="tabular-nums">{event.age_at_call_seconds > 0 ? t('quarantine.seconds', { count: event.age_at_call_seconds }) : t('quarantine.ageUnavailable')}</span> },
    ] : []),
    { label: t('quarantine.actor'), value: event.actor_id ? `#${event.actor_id}` : t('quarantine.systemActor') },
    ...(event.client_ip ? [{ label: t('quarantine.client'), value: event.client_ip, mono: true }] : []),
  ] : []

  return (
    <Sheet open={event !== null} onOpenChange={open => { if (!open) onClose() }}>
      <SheetContent className="w-full overflow-y-auto sm:w-[480px]" finalFocus>
        <SheetHeader className="p-4 pr-14">
          <SheetTitle>{t('quarantine.eventDetails')}</SheetTitle>
          {event && <SheetDescription className="text-[13px] leading-5 font-medium break-all text-foreground">{event.package}</SheetDescription>}
        </SheetHeader>
        {event && (
          <div className="space-y-4 px-4 pb-6 text-[13px] leading-5">
            <KeyValueList layout="pairs" labelWidth="narrow" items={items} />
            <p className="text-[12px] leading-[18px] text-muted-foreground">{t('quarantine.historicalEvidence')}</p>
            {canWrite && event.action === 'blocked' && (
              <Button render={<Link to={interventionHref('approvals')} />} nativeButton={false} role="link">{t('quarantine.approvals.create')}</Button>
            )}
            {canWrite && event.action === 'malware_blocked' && (
              <Button render={<Link to={interventionHref('blocklist')} />} nativeButton={false} role="link">{t('quarantine.blocklist.add_override')}</Button>
            )}
          </div>
        )}
      </SheetContent>
    </Sheet>
  )
}
