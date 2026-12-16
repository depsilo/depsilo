import { useTranslation } from 'react-i18next'

import { Notice } from '@/admin/components/Notice'
import CodeBlock from '@/components/CodeBlock'
import Icon from '@/components/Icon'
import type { NotServedReason } from '@/lib/servedEcosystems'

/** Says that this instance does not serve the ecosystem, and why or how to enable it. */
export function NotServedNotice({ name, reason }: { name: string; reason: NotServedReason }) {
  const { t } = useTranslation()
  return (
    <Notice tone="info" data-quickstart-not-served={reason} title={t('quickstart.notServed.title', { name })}>
      <p className="m-0 max-w-[72ch]">{t(`quickstart.notServed.${reason}`)}</p>
    </Notice>
  )
}

/** Where the manager reads its configuration, per operating system, behind a disclosure. */
export function PathsDisclosure({ paths }: { paths: { os: string; path: string }[] }) {
  const { t } = useTranslation()
  return (
    <details className="config-disclosure qs-paths">
      <summary className="qs-summary list-none">
        {t('quickstart.whereReadsFrom')}
        <span className="disclosure-chevron inline-flex"><Icon name="expand_more" size="sm" /></span>
      </summary>
      <dl className="qs-paths-list">
        {paths.map(path => (
          <div key={`${path.os}-${path.path}`} className="qs-paths-row">
            <dt>{path.os}</dt>
            <dd title={path.path}>{path.path}</dd>
          </div>
        ))}
      </dl>
    </details>
  )
}

interface Note {
  text: string
  body?: string
  file?: string
  lang?: string
}

/** The manager's caveats (lockfiles, checksum databases, tokens), each with its snippet. */
export function ManagerNotes({ notes }: { notes: Note[] }) {
  const { t } = useTranslation()
  if (notes.length === 0) return null
  return (
    <section data-quickstart-notes aria-labelledby="quickstart-notes-title" className="qs-notes">
      <h3 id="quickstart-notes-title" className="qs-caption">{t('quickstart.notesTitle')}</h3>
      <ul className="qs-notes-list">
        {notes.map(note => (
          <li key={note.text}>
            <p className="qs-note-text">{t(note.text)}</p>
            {note.body && (
              <CodeBlock
                filename={note.file}
                code={note.body}
                language={note.lang}
                copyName={note.file ?? t('quickstart.notesTitle')}
                flat
              />
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}
