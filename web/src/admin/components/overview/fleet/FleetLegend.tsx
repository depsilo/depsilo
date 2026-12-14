import { useTranslation } from 'react-i18next'

import StatusMark, { type StatusMarkKind } from '@/components/StatusMark'
import { FLEET_STATE_KEYS } from '@/lib/overviewUpstreams'
import type { FleetState } from '@/lib/overviewThresholds'

const LEGEND_MARK: Record<FleetState, StatusMarkKind> = {
  healthy: 'ok',
  slow: 'slow',
  unavailable: 'down',
  standby: 'standby',
  'standby-unreachable': 'standby-down',
}

/**
 * The fleet key (R-MOD-23): the four states, standby unreachable only while
 * one exists, then 数字：探测延迟 ms. In the header bar, or as one body line
 * under the rows (`placement="body"`) under a 710px panel (960 in English);
 * the body line wraps between items, never inside one.
 */
export default function FleetLegend({ states, placement }: { states: readonly FleetState[]; placement: 'head' | 'body' }) {
  const { t } = useTranslation()
  return (
    <ul className="ov-fleet-legend" data-placement={placement} data-fleet-legend={placement}>
      {states.map(state => (
        <li key={state}>
          <StatusMark kind={LEGEND_MARK[state]} />
          {t(FLEET_STATE_KEYS[state])}
        </li>
      ))}
      <li>{t('overview.fleetLatencyNote')}</li>
    </ul>
  )
}
