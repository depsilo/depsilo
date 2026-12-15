import { useTranslation } from 'react-i18next'

import Icon from '@/components/Icon'
import { Button } from '@/components/ui/button'
import { useTransientState } from '@/hooks/useTransientFlag'
import { copyText } from '@/lib/clipboard'

import './StepCode.css'

interface StepCodeProps {
  /** The shell or file the code belongs to (客户端终端, .npmrc …). */
  caption?: string
  /** The caption is a file path (mono); a shell label stays sans. */
  captionIsFile?: boolean
  code: string
  /** Visible label and accessible name of the copy button (复制配置). */
  copyLabel?: string
  /** Names the copied thing when there is no copyLabel (复制「…」代码). */
  copyName?: string
  copyDisabled?: boolean
}

/**
 * A step's code inside its panel (connect steps, the cascade pairing code):
 * the caption and an sm outline copy button on one line, then the code as a
 * sunken mono block with no frame of its own.
 */
export default function StepCode({ caption, captionIsFile = false, code, copyLabel, copyName, copyDisabled = false }: StepCodeProps) {
  const { t } = useTranslation()
  const [copyState, showCopyState] = useTransientState<'idle' | 'copied' | 'failed'>('idle')
  const label = copyLabel ?? (copyName ? t('quickstart.copyNamedCode', { name: copyName }) : t('quickstart.copyCode'))
  async function copy() {
    if (await copyText(code)) showCopyState('copied', 2_000)
    else showCopyState('failed', 3_000)
  }
  const status = copyState === 'copied' ? t('quickstart.copied') : copyState === 'failed' ? t('quickstart.copyFailed') : ''
  return (
    <div className="connection-code" data-connection-code>
      <div className="connection-code-head">
        {caption && <span className={captionIsFile ? 'connection-code-caption font-mono' : 'connection-code-caption'}>{caption}</span>}
        <Button type="button" variant="outline" size="sm" className="ml-auto" disabled={copyDisabled} aria-label={label} data-copy-state={copyState} onClick={() => { void copy() }}>
          <Icon name={copyState === 'copied' ? 'check' : 'content_copy'} size="sm" />
          {status || (copyLabel ?? t('quickstart.copy'))}
        </Button>
        <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">{status}</span>
      </div>
      <pre className="connection-code-body" tabIndex={0}><code>{code}</code></pre>
    </div>
  )
}
