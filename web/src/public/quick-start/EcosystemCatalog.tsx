import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { AdminPanel } from '@/admin/components/AdminPanel'
import EcosystemIcon from '@/components/EcosystemIcon'
import Icon, { type IconName } from '@/components/Icon'
import SearchField from '@/components/SearchField'
import StatusMark from '@/components/StatusMark'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { LANGUAGES, ecosystemLabelKey, groupLabelKey, type Language, type LanguageGroup } from '@/lib/ecosystemData'
import { servesLanguage } from '@/lib/servedEcosystems'

/** A catalog entry that is not a package ecosystem, e.g. AI setup. */
export interface CatalogEntry {
  id: string
  name: string
  subtitle: string
  icon: IconName
}

interface Props {
  selected: string
  onSelect: (id: string) => void
  /** Listed first, above every ecosystem group. */
  leading?: CatalogEntry[]
  /** Listed last, under the "Optional" group. */
  optional?: CatalogEntry[]
  /**
   * The ecosystems this instance serves, by adapter name. A language none of
   * whose managers is served reads as not enabled; undefined marks nothing.
   */
  served?: ReadonlySet<string>
}

interface EntryProps {
  id: string
  name: string
  title: string
  icon: ReactNode
  selected: string
  onSelect: (id: string) => void
  /** Phone rail: a pill of intrinsic width in one sideways-scrolling row. */
  rail?: boolean
  /** Undefined for entries that are not ecosystems; otherwise whether this instance serves it. */
  served?: boolean
}

const GROUP_ORDER: LanguageGroup[] = ['os', 'lang', 'data', 'infra']

function Entry({ id, name, title, icon, selected, onSelect, rail = false, served }: EntryProps) {
  const { t } = useTranslation()
  const active = id === selected
  const notServed = served === false
  return (
    <button
      type="button"
      aria-pressed={active}
      data-active={active ? 'true' : undefined}
      data-catalog-entry={id}
      data-not-served={notServed ? 'true' : undefined}
      title={notServed ? `${title} · ${t('quickstart.catalog.notEnabled')}` : title}
      onClick={() => onSelect(id)}
      className={rail ? 'qs-entry qs-entry-rail' : 'qs-entry'}
    >
      <span aria-hidden="true" className="qs-entry-icon">{icon}</span>
      <span className="qs-entry-name">
        {name}
        {notServed && <span className="sr-only">{`, ${t('quickstart.catalog.notEnabled')}`}</span>}
      </span>
      {!rail && served !== undefined && (
        <StatusMark kind={served ? 'ok' : 'standby'} title={t(served ? 'quickstart.catalog.served' : 'quickstart.catalog.notEnabled')} className="qs-entry-mark" />
      )}
    </button>
  )
}

function matches(query: string, ...fields: string[]): boolean {
  return fields.join(' ').toLocaleLowerCase().includes(query)
}

/**
 * Quick Start's directory panel: AI setup first, the ecosystems by group in
 * dense 32px rows with a served or not-served mark, the compile cache last.
 * Phones get one sideways-scrolling rail instead, so the configuration stays
 * within reach.
 */
export default function EcosystemCatalog({ selected, onSelect, leading = [], optional = [], served }: Props) {
  const { t } = useTranslation()
  const [query, setQuery] = useState('')
  const railLayout = useMediaQuery('(max-width: 899px)')

  const normalizedQuery = query.trim().toLocaleLowerCase()
  const languages = normalizedQuery
    ? LANGUAGES.filter(language => matches(
        normalizedQuery,
        language.id,
        language.name,
        t(ecosystemLabelKey(language.subtitleKey)),
        ...language.managers.flatMap(manager => [manager.id, manager.name]),
      ))
    : LANGUAGES
  const leadingEntries = normalizedQuery ? leading.filter(entry => matches(normalizedQuery, entry.id, entry.name, entry.subtitle)) : leading
  const optionalEntries = normalizedQuery ? optional.filter(entry => matches(normalizedQuery, entry.id, entry.name, entry.subtitle)) : optional
  const matchCount = languages.length + leadingEntries.length + optionalEntries.length

  function entry(item: CatalogEntry, rail = false) {
    return (
      <Entry
        key={item.id}
        id={item.id}
        name={item.name}
        title={`${item.name} · ${item.subtitle}`}
        icon={<Icon name={item.icon} size="sm" />}
        selected={selected}
        onSelect={onSelect}
        rail={rail}
      />
    )
  }

  function language(item: Language, rail = false) {
    return (
      <Entry
        key={item.id}
        id={item.id}
        name={item.name}
        title={`${item.name} · ${t(ecosystemLabelKey(item.subtitleKey))}`}
        icon={<EcosystemIcon type={item.iconAdapter} size={rail ? 14 : 16} decorative />}
        selected={selected}
        onSelect={onSelect}
        rail={rail}
        served={served === undefined ? undefined : servesLanguage(item, served)}
      />
    )
  }

  function group(id: string, label: string, items: ReactNode[]) {
    if (items.length === 0) return null
    return (
      <section key={id} aria-labelledby={`ecosystem-group-${id}`} className="qs-group">
        <h3 id={`ecosystem-group-${id}`} className="qs-caption">{label}</h3>
        <ul className="qs-list">{items.map((item, index) => <li key={index}>{item}</li>)}</ul>
      </section>
    )
  }

  function directory() {
    const byGroup: Record<LanguageGroup, Language[]> = { os: [], lang: [], data: [], infra: [] }
    for (const item of languages) byGroup[item.group].push(item)
    return (
      <>
        {leadingEntries.length > 0 && <ul className="qs-list qs-leading">{leadingEntries.map(item => <li key={item.id}>{entry(item)}</li>)}</ul>}
        {GROUP_ORDER.map(id => group(id, t(groupLabelKey(id)), byGroup[id].map(item => language(item))))}
        {group('optional', t('quickstart.catalog.optionalGroup'), optionalEntries.map(item => entry(item)))}
      </>
    )
  }

  return (
    <AdminPanel title={t('quickstart.pickEcosystem')} className="qs-catalog" data-quickstart-catalog flush>
      <nav aria-label={t('quickstart.pickEcosystem')} className="qs-catalog-nav">
        <div role="search" className="qs-catalog-search">
          <SearchField
            type="search"
            value={query}
            onChange={event => setQuery(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Escape') {
                setQuery('')
                event.currentTarget.blur()
              }
            }}
            aria-label={t('quickstart.searchEcosystems')}
            placeholder={t('quickstart.searchEcosystemPlaceholder')}
            autoComplete="off"
          />
        </div>
        {normalizedQuery ? (
          <div className="qs-directory">
            <span className="sr-only" aria-live="polite">{t('quickstart.searchResultCount', { count: matchCount })}</span>
            {matchCount > 0 ? directory() : (
              <p className="qs-no-match">{t('quickstart.noEcosystemMatch', { query: query.trim() })}</p>
            )}
          </div>
        ) : railLayout ? (
          <div data-eco-rail className="qs-rail">
            {leading.map(item => entry(item, true))}
            {LANGUAGES.map(item => language(item, true))}
            {optional.map(item => entry(item, true))}
          </div>
        ) : (
          <div className="qs-directory">{directory()}</div>
        )}
      </nav>
    </AdminPanel>
  )
}
