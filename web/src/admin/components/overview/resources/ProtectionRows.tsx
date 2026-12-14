import { useTranslation } from 'react-i18next'

import StatusMark, { type StatusMarkKind } from '@/components/StatusMark'
import { PROTECTION_NOTE_KEYS, type ProtectionMark, type ProtectionRow } from '@/lib/overviewResources'

import { useResolveText } from '../format'
import { protectionText } from './securityView'

/** R-MOD-40 marks: filled circle, triangle, hollow circle (off, or waiting for first use). */
const MARK_KIND: Record<ProtectionMark, StatusMarkKind> = {
  ok: 'ok',
  warning: 'slow',
  off: 'standby',
  waiting: 'standby',
}

/**
 * 防护覆盖: one 24px row per capability (mark, name, mode · coverage right in
 * `--foreground-2`). A warning row names its ecosystems in the warning text
 * colour and mirrors its B2 item; 上次成功 rides the row's `title`. The words
 * carry every state, so the mark is decorative.
 */
export default function ProtectionRows({ rows, locale }: { rows: readonly ProtectionRow[]; locale: string }) {
  const { t } = useTranslation()
  const resolve = useResolveText()

  return (
    <ul className="rs-prot">
      {rows.map(row => {
        const text = protectionText(row, row.issue ? PROTECTION_NOTE_KEYS[row.issue.issue] : null, locale)
        const claim = text.claim ? resolve(text.claim) : null
        const note = text.note ? resolve(text.note) : null
        const title = [claim ?? resolve(row.coverage), note, row.noteTitle ? resolve(row.noteTitle) : null]
          .filter(Boolean).join(' · ')
        return (
          <li key={row.key} className="rs-kv" data-protection={row.key} data-mark={row.mark} title={title}>
            <span className="rs-kv-k rs-prot-name">
              <StatusMark kind={MARK_KIND[row.mark]} />
              <span>{t(row.labelKey)}</span>
            </span>
            <span className="rs-kv-v rs-prot-value" data-off={row.mark === 'off' || undefined}>
              {claim}
              {claim && note && ' · '}
              {note && <span className="rs-prot-note">{note}</span>}
            </span>
          </li>
        )
      })}
    </ul>
  )
}
