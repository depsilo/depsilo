import { Button } from '@/components/ui/button'
import { useTranslation } from 'react-i18next'
import { useThemePreference, type ThemePreference } from '@/lib/theme'
import Icon, { type IconName } from './Icon'

const CYCLE: ThemePreference[] = ['system', 'light', 'dark']

const ICONS: Record<ThemePreference, IconName> = {
  light: 'light_mode',
  dark: 'dark_mode',
  system: 'computer',
}

interface ThemeToggleProps {
  labeled?: boolean
}

// Follows the control scale through the Button size tokens (icon: 32 fine,
// 40 on touch).
export default function ThemeToggle({ labeled = false }: ThemeToggleProps) {
  const { t } = useTranslation()
  const [theme, setTheme] = useThemePreference()

  const LABELS: Record<ThemePreference, string> = {
    light: t('theme.light'),
    dark: t('theme.dark'),
    system: t('theme.auto'),
  }

  function cycle() {
    const idx = CYCLE.indexOf(theme)
    setTheme(CYCLE[(idx + 1) % CYCLE.length])
  }

  const label = t('theme.changeNamed', { theme: LABELS[theme] })
  const visibleLabel = t('theme.controlNamed', { theme: LABELS[theme] })

  if (labeled) {
    // The 12px label sits on its 18px line, not the button's 20px.
    const labelText = 'text-[12px] leading-[18px] font-[600]'
    return (
      <Button variant="ghost"
        type="button"
        data-theme-toggle="labeled"
        aria-label={visibleLabel}
        title={label}
        onClick={cycle}
        className="h-[var(--ui-btn-md)] min-w-[var(--ui-btn-icon)] gap-1.5 px-2.5 text-muted-foreground"
      >
        <Icon name={ICONS[theme]} size="sm" />
        <span className={`${labelText} sm:hidden`}>{LABELS[theme]}</span>
        <span className={`hidden ${labelText} sm:inline`}>
          {visibleLabel}
        </span>
      </Button>
    )
  }

  return (
    <Button type="button" data-theme-toggle="icon" title={label} onClick={cycle} variant="ghost" size="icon" data-icon-button aria-label={label} className="text-muted-foreground">
      <Icon name={ICONS[theme]} size="sm" />
    </Button>
  )
}
