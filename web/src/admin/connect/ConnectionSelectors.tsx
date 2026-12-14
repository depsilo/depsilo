import { useId, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { AdminPanel } from '@/admin/components/AdminPanel'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { isLoopbackServiceOrigin } from '@/lib/packageManagerConfig'

/** One sm selector of the toolbar row: its label beside the trigger. */
export function ConnectionSelect<Value extends string>({ label, value, options, disabled, onValueChange }: {
  label: string; value: Value; options: { value: Value; label: string }[]
  disabled: boolean; onValueChange: (value: Value) => void
}) {
  const id = useId()
  return (
    <div className="connection-field">
      <Label htmlFor={id} className="connection-field-label">{label}</Label>
      <Select value={value} items={options} disabled={disabled} onValueChange={next => {
        if (next !== null && next !== value) onValueChange(next)
      }}>
        <SelectTrigger id={id} className="connection-trigger h-[var(--ui-control-sm)] min-w-0 text-[13px] text-foreground">
          <SelectValue className="min-w-0 whitespace-normal break-words" />
        </SelectTrigger>
        <SelectContent>
          {options.map(option => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  )
}

interface SelectorPanelProps {
  endpoint: string
  /** The selectors (ConnectionSelect), one toolbar row that wraps. */
  fields: ReactNode
  /** Readiness and Upstream notices for the chosen ecosystem. */
  health: ReactNode
}

/**
 * 选择客户端: the client selectors as one row of sm fields, then the
 * instance address the commands use, the note on open package routes, a
 * loopback warning, and what could stop the first request.
 */
export default function SelectorPanel({ endpoint, fields, health }: SelectorPanelProps) {
  const { t } = useTranslation()
  return (
    <AdminPanel title={t('onboarding.chooseClient')} className="connection-selector" bodyClassName="connection-selector-body">
      <div className="connection-selector-fields">{fields}</div>
      <p className="connection-origin"><span>{t('onboarding.instanceAddress')}</span><code>{endpoint}</code></p>
      <p data-open-package-routes className="connection-note">{t('onboarding.openPackageRoutes')}</p>
      {isLoopbackServiceOrigin(endpoint) && <p data-loopback-endpoint className="connection-note">{t('common.loopbackEndpoint', { address: endpoint })}</p>}
      {health}
    </AdminPanel>
  )
}
