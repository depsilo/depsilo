import { useTranslation } from 'react-i18next'

import { KeyValueList } from '@/admin/components/KeyValueList'
import { ecosystemLabel } from '@/admin/operatorEcosystems'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import type { RuleRecord } from '@/lib/adminApi.types'
import { formatTime } from '@/lib/utils'

import { RuleActionWord } from './RuleActionWord'
import { ruleSelector } from './rulesView'

interface RuleSheetProps {
  rule: RuleRecord | null
  canWrite: boolean
  onClose: () => void
  onEdit: (rule: RuleRecord) => void
  onDelete: (rule: RuleRecord) => void
}

/** A rule's detail: selector and facts as pairs, its reason, then edit / delete for writers. */
export default function RuleSheet({ rule, canWrite, onClose, onEdit, onDelete }: RuleSheetProps) {
  const { t } = useTranslation()
  return (
    <Sheet open={rule !== null} onOpenChange={open => { if (!open) onClose() }}>
      <SheetContent className="w-full overflow-y-auto sm:w-[480px]" finalFocus>
        <SheetHeader className="p-4 pr-14">
          <SheetTitle className="break-all">{rule?.package_name}</SheetTitle>
          {rule && <SheetDescription className="font-mono text-[12px] leading-[18px] break-all">{ruleSelector(rule)}</SheetDescription>}
        </SheetHeader>
        {rule && (
          <div className="space-y-4 px-4 pb-6 text-[13px] leading-5">
            <KeyValueList
              layout="pairs"
              labelWidth="narrow"
              items={[
                { label: t('rules.action'), value: <RuleActionWord action={rule.action} /> },
                { label: t('rules.ecosystem'), value: rule.ecosystem === '*' ? t('rules.allEcosystems') : ecosystemLabel(rule.ecosystem) },
                { label: t('rules.version'), value: rule.version === '*' ? t('rules.allVersions') : rule.version, mono: rule.version !== '*' },
                { label: t('rules.reason'), value: <span className="whitespace-pre-wrap">{rule.reason || '—'}</span> },
                { label: t('rules.author'), value: rule.created_by || '—' },
                { label: t('rules.updated'), value: <span className="tabular-nums">{formatTime(rule.updated_at || rule.created_at)}</span> },
              ]}
            />
            <p className="text-[12px] leading-[18px] text-muted-foreground">{t('rules.testScope')}</p>
            {canWrite && (
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => onEdit(rule)}>{t('rules.editRule')}</Button>
                <Button variant="destructive" onClick={() => onDelete(rule)}>{t('delete')}</Button>
              </div>
            )}
          </div>
        )}
      </SheetContent>
    </Sheet>
  )
}
