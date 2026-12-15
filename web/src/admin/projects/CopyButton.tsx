import { useTranslation } from 'react-i18next'

import CopyIconButton from '@/admin/components/CopyIconButton'
import { useAppToast } from '@/components/Toast'
import { useTransientFlag } from '@/hooks/useTransientFlag'
import { copyText } from '@/lib/clipboard'

/** CopyIconButton with the clipboard call and the copied / failed toast. */
export default function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, showCopied] = useTransientFlag()
  const { t } = useTranslation()
  const toast = useAppToast()
  async function handleClick() {
    if (await copyText(text)) {
      showCopied()
      toast.show({ tone: 'success', message: t('common.copied') })
    } else toast.show({ tone: 'danger', message: t('projects.copyFailed') })
  }
  return <CopyIconButton label={label} copied={copied} onCopy={() => { void handleClick() }} />
}
