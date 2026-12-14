import { useTranslation } from 'react-i18next'

import Icon from '@/components/Icon'
import { Meter, MeterIndicator, MeterTrack } from '@/components/ui/meter'
import type { DiskLine as DiskModel } from '@/lib/overviewResources'

import { useResolveText } from '../format'
import { splitSentence } from './securityView'

/**
 * R-MOD-35, R-ENC-27: 磁盘已用 299 GB / 954 GB (figures in ink, toned at 90% and
 * 95% with a warning glyph, the same tone as the B2 disk item), 可用 655 GB
 * muted on the right, then the meter (used ÷ total, no ticks) whose
 * accessible text is 磁盘已用 31%.
 */
export default function DiskLine({ disk }: { disk: DiskModel }) {
  const { t } = useTranslation()
  const resolve = useResolveText()
  const params = disk.used.params ?? {}
  const parts = splitSentence(values => t(disk.used.key, values), ['used', 'total'])

  return (
    <div className="rs-disk" data-testid="resource-disk" data-tone={disk.tone ?? undefined}>
      <p className="rs-disk-line">
        {disk.tone && <Icon name="warning" className="rs-disk-glyph" />}
        <span className="rs-disk-used">
          {parts.map((part, index) => part.slot
            ? <b key={index}>{String(params[part.slot] ?? '')}</b>
            : <span key={index}>{part.text}</span>)}
        </span>
        <span className="rs-disk-free">{resolve(disk.free)}</span>
      </p>
      <Meter
        value={Math.min(100, Math.max(0, disk.ratio * 100))}
        aria-label={resolve(disk.meterText)}
        getAriaValueText={() => `${disk.percent}%`}
      >
        <MeterTrack>
          <MeterIndicator tone={disk.tone ?? 'neutral'} />
        </MeterTrack>
      </Meter>
    </div>
  )
}
