import { useTranslation } from 'react-i18next'

import CopyIconButton from '@/admin/components/CopyIconButton'
import { useTransientState } from '@/hooks/useTransientFlag'
import { copyText } from '@/lib/clipboard'
import { resolveServiceOrigin } from '@/lib/packageManagerConfig'

/**
 * The service endpoint every client points at, shown without its scheme for
 * density and copied in full. It sits in the public pages' header rows, not
 * in the shared top bar, so the signed-in bar does not crowd.
 */
export default function EndpointChip() {
  const { t } = useTranslation()
  const [copyState, showCopyState] = useTransientState<'idle' | 'copied' | 'failed'>('idle')
  const url = resolveServiceOrigin()
  const compact = url.replace(/^https?:\/\//, '')

  async function handleCopy() {
    if (await copyText(url)) showCopyState('copied', 2_000)
    else showCopyState('failed', 3_000)
  }

  return (
    <span
      data-endpoint-chip
      data-copy-state={copyState}
      title={url}
      className="inline-flex h-8 min-w-0 max-w-full items-center gap-1 rounded-[var(--ui-radius-md)] bg-[var(--muted)] pl-2.5 pr-1 shadow-[inset_0_0_0_1px_var(--divider)]"
    >
      <span className="min-w-0 truncate font-mono text-[12px] leading-[18px] text-[var(--foreground-2)]">{compact}</span>
      <CopyIconButton
        label={t('endpointChip.copyNamed', { endpoint: url })}
        copied={copyState === 'copied'}
        onCopy={() => { void handleCopy() }}
      />
      <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {copyState === 'copied'
          ? t('endpointChip.copied')
          : copyState === 'failed' ? t('endpointChip.copyFailed') : ''}
      </span>
    </span>
  )
}
