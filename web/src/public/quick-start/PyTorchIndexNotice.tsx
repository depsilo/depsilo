import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'

import SegmentedFilter from '@/admin/components/SegmentedFilter'
import CodeBlock from '@/components/CodeBlock'
import Icon from '@/components/Icon'
import { Badge } from '@/components/ui/badge'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'

interface Props {
  endpoint: string
  path: string
  client: 'pip' | 'uv'
}

const validChannel = /^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/
const OTHER = 'other'

// Convenience choices mirror the current stable wheel channels published at
// https://pytorch.org/get-started/previous-versions/. The custom choice keeps
// Depsilo compatible with older and newly added official channels.
const channelChoices = [
  { channel: 'cpu', label: 'CPU' },
  { channel: 'cu126', label: 'CUDA 12.6' },
  { channel: 'cu130', label: 'CUDA 13.0' },
  { channel: 'cu132', label: 'CUDA 13.2' },
  { channel: 'rocm7.2', label: 'ROCm 7.2' },
] as const

/**
 * The PyTorch build indexes as an info notice under Python's pip, venv and
 * uv steps: a disclosure with the compute platform (segmented, or any other
 * official channel typed in), the isolated index URL and the install command.
 */
export default function PyTorchIndexNotice({ endpoint, path, client }: Props) {
  const { t } = useTranslation()
  const titleId = useId()
  const [choice, setChoice] = useState<string>('cpu')
  const [customChannel, setCustomChannel] = useState('')
  const customMode = choice === OTHER
  const channel = customMode ? customChannel : choice
  const normalized = channel.trim().toLowerCase()
  const hasValue = normalized.length > 0
  const valid = hasValue && channel.trim() === normalized && validChannel.test(normalized)
  const invalid = hasValue && !valid
  const serviceURL = endpoint.replace(/\/+$/, '')
  const route = path.replace(/^\/+|\/+$/g, '')
  const indexURL = `${serviceURL}/${route}/${normalized}/simple/`
  const plainHTTP = /^http:\/\//i.test(serviceURL)
  const host = serviceURL.replace(/^https?:\/\//i, '')
  const executable = client === 'uv' ? 'uv pip' : 'pip'
  // uv deprecates --index-url in favour of --default-index; pip has only the former.
  const indexOption = client === 'uv' ? '--default-index' : '--index-url'
  const command = [
    `${executable} install torch torchvision torchaudio \\`,
    `  ${indexOption} ${indexURL}${plainHTTP ? ' \\' : ''}`,
    ...(plainHTTP ? [`  --trusted-host ${host}`] : []),
  ].join('\n')

  return (
    <aside data-pytorch-index aria-labelledby={titleId} className="qs-pytorch">
      <details className="config-disclosure">
        <summary className="qs-pytorch-summary list-none">
          <Icon name="inventory_2" size="sm" className="qs-pytorch-icon" />
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-2">
              <span id={titleId} className="qs-pytorch-title">{t('quickstart.pytorchIndexTitle')}</span>
              <Badge variant="neutral">{t('quickstart.pytorchIndexCache')}</Badge>
            </span>
            <span className="qs-pytorch-text">{t('quickstart.pytorchIndexSummary')}</span>
          </span>
          <span className="qs-pytorch-show">
            <span className="hidden sm:inline">{t('quickstart.pytorchIndexShowCommand')}</span>
            <span className="disclosure-chevron inline-flex"><Icon name="expand_more" size="sm" /></span>
          </span>
        </summary>

        <div className="qs-pytorch-body">
          <p className="qs-pytorch-text">{t('quickstart.pytorchIndexDescription')}</p>
          <div className="flex flex-col gap-1">
            <span className="qs-caption" aria-hidden="true">{t('quickstart.pytorchIndexPlatformLabel')}</span>
            <SegmentedFilter
              label={t('quickstart.pytorchIndexPlatformLabel')}
              value={choice}
              onChange={setChoice}
              size="md"
              options={[
                ...channelChoices.map(item => ({ value: item.channel, label: item.label })),
                { value: OTHER, label: t('quickstart.pytorchIndexOtherChannel') },
              ]}
            />
            <p className="qs-pytorch-text">{t('quickstart.pytorchIndexPlatformHint')}</p>
          </div>

          {customMode && (
            <Field invalid={invalid} className="max-w-[420px]">
              <FieldLabel>{t('quickstart.pytorchIndexCustomChannelLabel')}</FieldLabel>
              <Input
                aria-invalid={invalid || undefined}
                className="font-mono"
                value={customChannel}
                onChange={event => setCustomChannel(event.target.value)}
                maxLength={64}
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
              />
              {invalid
                ? <FieldError match>{t('quickstart.pytorchIndexChannelError')}</FieldError>
                : <FieldDescription>{t('quickstart.pytorchIndexCustomChannelHint')}</FieldDescription>}
            </Field>
          )}
          {valid && (
            <>
              <div aria-live="polite" aria-atomic="true" className="qs-pytorch-index">
                <span>{t('quickstart.pytorchIndexEndpointLabel')}</span>
                <code>{indexURL}</code>
              </div>
              <CodeBlock
                filename={`${executable} · ${normalized}`}
                code={command}
                language="sh"
                copyName={t('quickstart.pytorchIndexCommand', { client: executable, channel: normalized })}
                flat
              />
            </>
          )}
        </div>
      </details>
    </aside>
  )
}
