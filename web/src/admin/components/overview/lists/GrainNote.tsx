import { useTranslation } from 'react-i18next'

import Icon from '@/components/Icon'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

/**
 * Top packages over more than a day are summed by UTC day, so they can include
 * earlier requests of the first day. A 14px info glyph after the chip says so
 * on hover and focus; its accessible name is the sentence itself.
 */
export default function GrainNote() {
  const { t } = useTranslation()
  const note = t('overview.topPackagesDayGrain')
  return (
    <Tooltip>
      <TooltipTrigger render={<button type="button" className="ls-note-btn" aria-label={note} data-top-packages-grain="" />}>
        <Icon name="info" size="sm" />
      </TooltipTrigger>
      <TooltipContent>{note}</TooltipContent>
    </Tooltip>
  )
}
