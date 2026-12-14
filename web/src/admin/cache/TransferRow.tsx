import { useTranslation } from 'react-i18next'

import { MarkWord } from '@/admin/components/MarkWord'
import { operatorEcosystems } from '@/admin/operatorEcosystems'
import type { StatusMarkKind } from '@/components/StatusMark'
import { Progress, ProgressIndicator, ProgressTrack } from '@/components/ui/progress'
import type { CacheTransfer } from '@/lib/adminApi.types'
import { formatBytes, formatTime } from '@/lib/utils'

import './cache.css'

const STATUS_MARK: Record<string, StatusMarkKind> = {
  cached: 'ok',
  failed: 'failed',
  resuming: 'slow',
}

/**
 * One cache fill: the artifact file name (mono, one truncated line with the
 * full name in its title) and its state as a mark and word, the progress bar
 * while it is not cached, then the facts in sans tabular figures.
 */
export default function TransferRow({ item }: { item: CacheTransfer }) {
  const { t } = useTranslation()
  const ecosystem = item.ecosystem === 'extra:pytorch' ? 'PyTorch' : operatorEcosystems.find(entry => entry.id === item.ecosystem)?.label ?? item.ecosystem.replace(/^extra:/, '')
  const percent = item.total_bytes > 0 ? Math.min(100, Math.max(0, Math.round(item.downloaded_bytes / item.total_bytes * 100))) : undefined
  const size = `${formatBytes(item.downloaded_bytes)} / ${item.total_bytes > 0 ? formatBytes(item.total_bytes) : t('cache.transfers.unknown')}`
  return (
    <li className="flex flex-col gap-1.5" data-transfer-status={item.status}>
      <div className="cw-row-line">
        <p className="min-w-0 flex-1 truncate font-mono text-[12px] leading-[18px] text-foreground" title={item.name}>{item.name}</p>
        <MarkWord kind={STATUS_MARK[item.status] ?? 'live'} className="flex-none text-[12px] leading-[18px]">{t(`cache.transfers.${item.status}`)}</MarkWord>
      </div>
      {item.status !== 'cached' && (
        <Progress value={percent ?? null} aria-label={t('cache.transfers.progress', { name: item.name })} aria-valuetext={size}>
          <ProgressTrack>
            <ProgressIndicator style={item.finished_at ? { animation: 'none' } : undefined} />
          </ProgressTrack>
        </Progress>
      )}
      <div className="cw-row-facts">
        <span>{size}</span>
        {percent !== undefined && <span>{percent}%</span>}
        {!item.finished_at && <span>{t('cache.transfers.rate', { rate: formatBytes(item.bytes_per_second) })}</span>}
        <span>{ecosystem}{item.upstream ? ` · ${item.upstream}` : ''}</span>
        <span>{formatTime(item.started_at)}</span>
      </div>
      {item.resume_attempts > 0 && <p className="cw-row-facts">{t('cache.transfers.resumes', { count: item.resume_attempts })} · {t('cache.transfers.offset', { bytes: formatBytes(item.resume_offset) })}</p>}
      {item.status === 'cached' && <p className="cw-row-facts">{t('cache.transfers.saved')}</p>}
      {item.status === 'failed' && <p className="cw-row-facts">{t('cache.transfers.failedDetail')}</p>}
    </li>
  )
}
