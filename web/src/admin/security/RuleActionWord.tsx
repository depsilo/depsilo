import { useTranslation } from 'react-i18next'

import { MarkWord } from '@/admin/components/MarkWord'

/** A rule's action as mark + word: allow is the filled circle, deny the blocked square. */
export function RuleActionWord({ action }: { action: string }) {
  const { t } = useTranslation()
  const allow = action === 'allow'
  return (
    <MarkWord kind={allow ? 'ok' : 'blocked'} data-rule-action={allow ? 'allow' : 'deny'}>
      {allow ? t('rules.allow') : t('rules.deny')}
    </MarkWord>
  )
}
