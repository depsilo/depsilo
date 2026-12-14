import { useTranslation } from 'react-i18next'

import { Notice } from '@/admin/components/Notice'
import { packageRuleEcosystems, supportsPackageRuleRanges, supportsPackageRuleVersions } from '@/admin/operatorEcosystems'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { NativeSelect } from '@/components/ui/native-select'
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import type { RuleRequest } from '@/lib/adminApi.types'

interface RuleFormDialogProps {
  open: boolean
  editing: boolean
  /** The form was prefilled from an advisory (draft review). */
  draft: boolean
  form: RuleRequest
  setForm: (form: RuleRequest) => void
  saving: boolean
  errorMessage: string | null
  canWrite: boolean
  onClose: () => void
  onSubmit: (event: React.FormEvent) => void
}

/** 添加规则 / 编辑规则: selector fields with their ecosystem caveats, the action as a segmented pair, a reason. */
export default function RuleFormDialog({ open, editing, draft, form, setForm, saving, errorMessage, canWrite, onClose, onSubmit }: RuleFormDialogProps) {
  const { t } = useTranslation()
  const globalRule = form.ecosystem === '*'
  const versionsSupported = supportsPackageRuleVersions(form.ecosystem)
  const rangesSupported = supportsPackageRuleRanges(form.ecosystem)
  const caveats = [
    globalRule && 'rules.globalRuleHint',
    !globalRule && versionsSupported && !rangesSupported && 'rules.exactOnlyHint',
    form.ecosystem === 'apt' && 'rules.aptVersionHint',
    form.ecosystem === 'npm' && 'rules.npmVersionHint',
    form.ecosystem === 'composer' && 'rules.composerVersionHint',
  ].filter((key): key is string => Boolean(key))

  return (
    <Dialog open={open} onOpenChange={nextOpen => { if (!nextOpen && !saving) onClose() }} modal>
      <DialogContent className="sm:max-w-[480px]" finalFocus closeDisabled={saving}>
        <DialogTitle>{editing ? t('rules.editRule') : t('rules.addRule')}</DialogTitle>
        <form onSubmit={onSubmit} className="grid gap-3">
          <p className="text-[13px] leading-5 text-foreground-2">{t(draft ? 'rules.draftReviewHint' : 'rules.saveImpact')}</p>
          <Field>
            <FieldLabel>{t('rules.ecosystem')}</FieldLabel>
            <NativeSelect value={form.ecosystem} onChange={event => { const ecosystem = event.target.value; setForm({ ...form, ecosystem, ...(ecosystem === '*' ? { package_name: '*', version: '*' } : !supportsPackageRuleVersions(ecosystem) ? { version: '*' } : {}) }) }}>
              <option value="*">{t('rules.allEcosystems')} (*)</option>
              {packageRuleEcosystems.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
            </NativeSelect>
          </Field>
          <Field disabled={globalRule}>
            <FieldLabel>{t('rules.packageName')}</FieldLabel>
            <Input value={form.package_name} onChange={event => setForm({ ...form, package_name: event.target.value })} placeholder={form.ecosystem === 'maven' ? t('rules.mavenPackagePlaceholder') : t('rules.packagePlaceholder')} required disabled={globalRule} />
          </Field>
          <Field disabled={globalRule || !versionsSupported}>
            <FieldLabel>{t('rules.version')}</FieldLabel>
            <Input className="font-mono" value={form.version} onChange={event => setForm({ ...form, version: event.target.value })} placeholder={rangesSupported ? t('rules.versionPlaceholder') : t('rules.exactVersionPlaceholder')} required disabled={globalRule || !versionsSupported} />
          </Field>
          {caveats.map(key => <Notice key={key} tone="warning">{t(key)}</Notice>)}
          <fieldset className="grid gap-1">
            <legend className="mb-1 text-[12px] leading-[18px] font-medium text-muted-foreground">{t('rules.action')}</legend>
            <ToggleGroup
              variant="segmented"
              value={[form.action]}
              onValueChange={values => { const next = values[0]; if (next === 'allow' || next === 'deny') setForm({ ...form, action: next }) }}
              aria-label={t('rules.action')}
              className="w-full [&>*]:flex-1"
            >
              <ToggleGroupItem value="allow">{t('rules.allow')}</ToggleGroupItem>
              <ToggleGroupItem value="deny">{t('rules.deny')}</ToggleGroupItem>
            </ToggleGroup>
          </fieldset>
          <Field>
            <FieldLabel>{t('rules.reason')}</FieldLabel>
            <Textarea value={form.reason} onChange={event => setForm({ ...form, reason: event.target.value })} placeholder={t('rules.reasonPlaceholder')} rows={2} className="resize-none" />
          </Field>
          {errorMessage && <Notice tone="danger">{errorMessage}</Notice>}
          <DialogFooter className="mt-1">
            <Button type="button" variant="outline" disabled={saving} onClick={onClose}>{t('cancel')}</Button>
            <Button type="submit" aria-busy={saving || undefined} disabled={saving || !canWrite}>{saving ? t('saving') : t('save')}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
