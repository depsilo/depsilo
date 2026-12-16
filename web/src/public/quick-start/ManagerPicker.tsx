import { useTranslation } from 'react-i18next'

import SegmentedFilter from '@/admin/components/SegmentedFilter'
import Icon from '@/components/Icon'
import { managerHintKey, type ManagerConfig } from '@/lib/ecosystemData'

/** The picker's first tab: hand this ecosystem to a coding agent. */
export const AI_TAB = 'ai'

interface Props {
  managers: ManagerConfig[]
  active: string
  onChange: (id: string) => void
}

/**
 * The package managers of an ecosystem as the console's segmented control
 * (AI setup first), the number of managers at the right and one line on the
 * selected one below. The track scrolls sideways on a narrow pane.
 */
export default function ManagerPicker({ managers, active, onChange }: Props) {
  const { t } = useTranslation()
  const activeManager = managers.find(manager => manager.id === active) ?? managers[0]
  const hint = activeManager ? t(managerHintKey(activeManager.id), { defaultValue: activeManager.hint }) : ''
  return (
    <div className="qs-picker">
      <div className="qs-picker-row">
        <SegmentedFilter
          label={t('quickstart.managerPickerLabel')}
          value={activeManager?.id ?? AI_TAB}
          onChange={onChange}
          itemHook="data-manager"
          size="md"
          options={managers.map(manager => ({
            value: manager.id,
            label: manager.name,
            content: manager.id === AI_TAB
              ? <><Icon name="lightbulb" size="sm" />{manager.name}</>
              : undefined,
          }))}
        />
        <span className="qs-picker-count">
          {t('quickstart.managerCount', { count: managers.filter(manager => manager.id !== AI_TAB).length })}
        </span>
      </div>
      <p data-manager-description className="qs-picker-hint">{hint}</p>
    </div>
  )
}
