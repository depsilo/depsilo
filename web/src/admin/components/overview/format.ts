import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'

import { resolveText, type Text } from '@/lib/textRef'

/** The locale the Overview formats numbers and dates in (foundation-api §1). */
export type NumberLocale = 'zh-CN' | 'en'

export function useNumberLocale(): NumberLocale {
  const { i18n } = useTranslation()
  return i18n.resolvedLanguage?.startsWith('zh') ? 'zh-CN' : 'en'
}

/** Resolves model text (a TextRef or a formatted string) with the current language. */
export function useResolveText(): (text: Text) => string {
  const { t } = useTranslation()
  return useCallback((text: Text) => resolveText(text, t), [t])
}
