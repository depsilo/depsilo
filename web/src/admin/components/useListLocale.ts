import { useTranslation } from 'react-i18next'

/** The number and date locale of an Admin list: zh-CN under Chinese, en otherwise. */
export function useListLocale(): 'zh-CN' | 'en' {
  const { i18n } = useTranslation()
  return i18n.resolvedLanguage?.startsWith('zh') ? 'zh-CN' : 'en'
}
