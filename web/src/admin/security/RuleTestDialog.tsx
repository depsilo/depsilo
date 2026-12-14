import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Notice } from '@/admin/components/Notice'
import { packageRuleEcosystems } from '@/admin/operatorEcosystems'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { NativeSelect } from '@/components/ui/native-select'
import { adminApi } from '@/lib/api'
import type { RuleTestResponse } from '@/lib/adminApi.types'
import { getApiError } from '@/lib/apiError'

import RuleTestResult from './RuleTestResult'

type RuleTestState = RuleTestResponse | { error: string }

/** 测试包规则: a package coordinate against the saved rules; the answer replaces itself on every edit. */
export default function RuleTestDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation()
  const [testForm, setTestForm] = useState({ ecosystem: 'pypi', package: '', version: '' })
  const [testResult, setTestResult] = useState<RuleTestState | null>(null)
  const [testLoading, setTestLoading] = useState(false)

  async function handleTest() {
    setTestLoading(true)
    setTestResult(null)
    try {
      const res = await adminApi.testRule(testForm)
      setTestResult(res.data)
    } catch (error: unknown) {
      setTestResult({ error: getApiError(error).message })
    } finally {
      setTestLoading(false)
    }
  }
  function updateTestField(field: 'ecosystem' | 'package' | 'version', value: string) {
    setTestForm(current => ({ ...current, [field]: value }))
    // A previous decision belongs to the previous coordinate; never leave it
    // visible while the operator edits a new one.
    setTestResult(null)
  }

  return (
    <Dialog open={open} onOpenChange={nextOpen => { if (!nextOpen && !testLoading) { onClose(); setTestResult(null) } }} modal>
      <DialogContent className="sm:max-w-[560px]" finalFocus closeDisabled={testLoading}>
        <DialogTitle>{t('rules.testTitle')}</DialogTitle>
        <form className="grid gap-3" onSubmit={event => { event.preventDefault(); if (testForm.package && !testLoading) void handleTest() }}>
          <p className="text-[13px] leading-5 text-foreground-2">{t('rules.testScope')}</p>
          <div className="grid gap-3 sm:grid-cols-[minmax(0,10rem)_minmax(0,1fr)_minmax(0,9rem)] sm:items-end">
            <Field disabled={testLoading}>
              <FieldLabel>{t('rules.ecosystem')}</FieldLabel>
              <NativeSelect value={testForm.ecosystem} disabled={testLoading} onChange={event => updateTestField('ecosystem', event.target.value)}>
                {packageRuleEcosystems.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
              </NativeSelect>
            </Field>
            <Field disabled={testLoading}>
              <FieldLabel>{t('rules.packageName')}</FieldLabel>
              <Input value={testForm.package} disabled={testLoading} onChange={event => updateTestField('package', event.target.value)} placeholder={testForm.ecosystem === 'maven' ? t('rules.mavenPackagePlaceholder') : t('rules.packagePlaceholder')} />
            </Field>
            <Field disabled={testLoading}>
              <FieldLabel>{t('rules.version')}</FieldLabel>
              <Input className="font-mono" value={testForm.version} disabled={testLoading} onChange={event => updateTestField('version', event.target.value)} placeholder={t('rules.testVersionPlaceholder')} />
            </Field>
          </div>
          <Button type="submit" aria-busy={testLoading || undefined} disabled={testLoading || !testForm.package} className="w-full">{testLoading ? t('rules.testing') : t('rules.testBtn')}</Button>
        </form>
        {testResult && !('error' in testResult) && <RuleTestResult result={testResult} />}
        {testResult && 'error' in testResult && <Notice tone="danger">{testResult.error}</Notice>}
      </DialogContent>
    </Dialog>
  )
}
