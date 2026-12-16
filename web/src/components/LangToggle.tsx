import { Button } from '@/components/ui/button'
import { useTranslation } from 'react-i18next'

// An md icon-sized control (32 fine, 40 on touch) showing EN / 中 in Inter
// 12/600 rather than a mono square.
export default function LangToggle() {
  const { i18n, t } = useTranslation()
  const isZh = i18n.language === 'zh'

  function toggle() {
    const next = isZh ? 'en' : 'zh'
    void i18n.changeLanguage(next)
  }

  return (
    <Button variant="ghost"
      type="button"
      onClick={toggle}
      data-language-toggle=""
      className="min-h-[var(--ui-btn-icon)] min-w-[var(--ui-btn-icon)] px-2 text-[12px] leading-[18px] font-semibold text-muted-foreground"
      aria-label={t(isZh ? 'language.switchToEnglish' : 'language.switchToChinese')}
      title={t(isZh ? 'language.switchToEnglish' : 'language.switchToChinese')}
    >
      {isZh ? 'EN' : '中'}
    </Button>
  )
}
