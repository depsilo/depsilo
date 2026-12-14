import { useTranslation } from 'react-i18next'

import { ecosystemLabel } from '@/admin/operatorEcosystems'
import { Badge } from '@/components/ui/badge'

import type { CapabilityFact } from '@/lib/adminApi.types'

import { CapabilityCell } from './CapabilityCell'
import { CAPABILITY_LABEL_KEYS, type CapabilityMatrix } from './securityView'

/** Phones: one ruled row per capability, its n/total on, and a disclosure of its ecosystems. */
export function CapabilityPhoneList({ matrix }: { matrix: CapabilityMatrix }) {
  const { t } = useTranslation()
  const label = (name: string) => CAPABILITY_LABEL_KEYS[name] ? t(CAPABILITY_LABEL_KEYS[name]) : name.replaceAll('_', ' ')
  return (
    <ul className="admin-rows sm:hidden" aria-label={t('security.capabilityTitle')} data-capability-mobile-list>
      {matrix.columns.map(column => (
        <li key={column.name} data-capability={column.name}>
          <details className="sec-cap-disclosure">
            <summary>
              <span className="font-medium text-foreground">{label(column.name)}</span>
              <Badge variant={column.review > 0 ? 'warning' : 'neutral'} className="ml-auto tabular-nums">
                {t('security.capabilityEnabledCount', { on: column.on, total: column.facts.length })}
              </Badge>
            </summary>
            <ul className="sec-cap-facts">
              {column.facts.map(fact => (
                <li key={fact.ecosystem ?? 'overall'}>
                  <span>{fact.ecosystem ? ecosystemLabel(fact.ecosystem) : t('security.capabilityOverall')}</span>
                  <CapabilityCell fact={fact} />
                </li>
              ))}
            </ul>
          </details>
        </li>
      ))}
    </ul>
  )
}

/** The notes a cell cannot carry, listed once: the Docker age gate and recent failures. */
export function CapabilityNotes({ matrix }: { matrix: CapabilityMatrix }) {
  const { t } = useTranslation()
  const facts = matrix.columns.flatMap(column => column.facts)
  const docker = facts.filter(fact => fact.name === 'minimum_release_age' && fact.ecosystem === 'docker' && fact.support === 'safety_disabled')
  const failures = facts.filter(fact => fact.recent_failure)
  if (docker.length === 0 && failures.length === 0) return null
  const where = (fact: CapabilityFact) => `${fact.ecosystem ? ecosystemLabel(fact.ecosystem) : t('security.capabilityOverall')} · ${CAPABILITY_LABEL_KEYS[fact.name] ? t(CAPABILITY_LABEL_KEYS[fact.name]) : fact.name}`
  return (
    <ul className="sec-cap-notes">
      {docker.map(fact => <li key={`docker-${fact.name}`}><span className="text-foreground-2">{where(fact)}</span>: {t('security.dockerAgeExcluded')}</li>)}
      {failures.map(fact => (
        <li key={`failure-${fact.name}-${fact.ecosystem ?? ''}`} className="text-[color:var(--danger-text)]">
          <span className="text-foreground-2">{where(fact)}</span>: {t('security.capabilityRecentFailure')}: {fact.recent_failure}
        </li>
      ))}
    </ul>
  )
}
