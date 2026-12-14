import { useTranslation } from 'react-i18next'

/** The translated action, or the raw identifier when there is no label for it. */
export function useAuditActionLabel(): (action: string) => string {
  const { t } = useTranslation()
  return (action: string) => t(`audit.actions.${action.replaceAll('.', '_')}`, { defaultValue: action || '—' })
}
