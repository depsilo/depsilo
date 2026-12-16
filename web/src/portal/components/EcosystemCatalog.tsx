import { Toggle } from '@/components/ui/toggle'
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { getRouteHref } from '@/admin/routes'
import { useTranslation } from 'react-i18next'
import EcosystemIcon from '@/components/EcosystemIcon'
import Icon, { type IconName } from '@/components/Icon'
import { Input } from '@/components/ui/input'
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
   * whose managers is served reads as not enabled; undefined labels nothing.
   */
  served?: ReadonlySet<string>
}

interface EntryButtonProps {
  id: string
  name: string
  subtitle: string
  icon: ReactNode
  selected: string
  onSelect: (id: string) => void
  compact?: boolean
  /**
   * Phone rail: intrinsic width so a whole list can scroll sideways in one
   * row.
   */
  rail?: boolean
  /** Set when this instance does not serve the entry: the label says so. */
  notServedLabel?: string
}

const GROUP_ORDER: LanguageGroup[] = ['os', 'lang', 'data', 'infra']
const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)'

function EntryButton({
  id,
  name,
  subtitle,
  icon,
  selected,
  onSelect,
  compact = false,
  rail = false,
  notServedLabel,
}: EntryButtonProps) {
  const active = id === selected
  const notServed = notServedLabel !== undefined

  return (
    <Toggle
      type="button"
      pressed={active}
      data-active={active ? 'true' : undefined}
      data-catalog-entry={id}
      data-not-served={notServed ? 'true' : undefined}
      title={notServed ? `${name} · ${notServedLabel}` : name}
      onPressedChange={() => onSelect(id)}
      className="stripe-focus-ring active:scale-[0.98] min-h-[40px]"
      style={{
        // Contains the absolutely positioned screen-reader label of a
        // not-served entry, so it scrolls and clips with the phone rail
        // instead of widening the page.
        position: 'relative',
        display: 'flex',
        alignItems: 'center',
        gap: rail ? 8 : compact ? 6 : 12,
        width: rail ? 'auto' : '100%',
        flexShrink: rail ? 0 : undefined,
        minHeight: rail || compact ? 40 : 52,
        padding: rail ? '6px 12px 6px 8px' : compact ? '4px' : '8px',
        // The selected row takes the brand tint, keyline, and label together:
        // the accent surface is reserved for hover, because brand text on it
        // lands at 4.23:1 and misses AA.
        background: active ? 'var(--brand-soft)' : 'transparent',
        border: `1px solid ${active ? 'var(--brand-border)' : 'transparent'}`,
        borderRadius: compact ? 6 : 8,
        textAlign: 'left',
        cursor: 'pointer',
        transition: `background-color 140ms ${EASE}, border-color 140ms ${EASE}, transform 140ms ${EASE}`,
      }}
      onMouseEnter={event => {
        if (!active) event.currentTarget.style.background = 'var(--accent)'
      }}
      onMouseLeave={event => {
        if (!active) event.currentTarget.style.background = 'transparent'
      }}
    >
      <span
        aria-hidden="true"
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: rail ? 22 : compact ? 24 : 32,
          height: rail ? 22 : compact ? 24 : 32,
          borderRadius: rail ? 5 : 6,
          // The glyph tile keeps the card colour wherever the row itself is
          // raised or tinted; only the flat desktop row falls back to the
          // soft page surface.
          background: active
            ? 'var(--accent)'
            : rail
              ? 'var(--card)'
              : 'color-mix(in oklab, var(--muted) 78%, transparent)',
          flexShrink: 0,
        }}
      >
        {icon}
      </span>
      <span style={{ minWidth: 0, flex: rail ? '0 0 auto' : 1 }}>
        <span
          style={{
            display: 'block',
            overflow: 'hidden',
            // A language this instance does not serve stays selectable, so
            // its guide can say how to enable it, but reads as secondary.
            color: active ? 'var(--brand-text)' : notServed ? 'var(--muted-foreground)' : 'var(--foreground)',
            fontSize: rail ? 13 : compact ? 12.5 : 14,
            fontWeight: active ? 600 : 500,
            lineHeight: 1.25,
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {name}
          {notServed && <span className="sr-only">{`, ${notServedLabel}`}</span>}
        </span>
        {/* The phone rail and the compact grid are icon + name only: a
            second line costs more height than the extra words are worth
            there. */}
        {!rail && !compact && (
          <span
            style={{
              display: 'block',
              overflow: 'hidden',
              marginTop: 2,
              color: 'var(--muted-foreground)',
              fontSize: 12,
              lineHeight: 1.25,
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {subtitle}
          </span>
        )}
      </span>
    </Toggle>
  )
}

function matches(query: string, ...fields: string[]): boolean {
  return fields.join(' ').toLocaleLowerCase().includes(query)
}

export default function EcosystemCatalog({ selected, onSelect, leading = [], optional = [], served }: Props) {
  const { t } = useTranslation()
  const [query, setQuery] = useState('')
  // Phones get one scrollable row instead of the full grouped directory:
  // stacked, the 14 ecosystems pushed the actual configuration more than a
  // screen down the page.
  const railLayout = useMediaQuery('(max-width: 899px)')

  const normalizedQuery = query.trim().toLocaleLowerCase()
  const matchingLanguages = normalizedQuery
    ? LANGUAGES.filter(language => matches(
        normalizedQuery,
        language.id,
        language.name,
        t(ecosystemLabelKey(language.subtitleKey)),
        ...language.managers.flatMap(manager => [manager.id, manager.name]),
      ))
    : LANGUAGES
  const matchingLeading = normalizedQuery
    ? leading.filter(entry => matches(normalizedQuery, entry.id, entry.name, entry.subtitle))
    : leading
  const matchingOptional = normalizedQuery
    ? optional.filter(entry => matches(normalizedQuery, entry.id, entry.name, entry.subtitle))
    : optional
  const matchCount = matchingLanguages.length + matchingLeading.length + matchingOptional.length

  function entryIcon(entry: CatalogEntry) {
    return <Icon name={entry.icon} size="sm" className="text-[var(--brand-text)]" />
  }

  function notServedLabel(language: Language): string | undefined {
    if (servesLanguage(language, served)) return undefined
    return t('quickstart.catalog.notEnabled')
  }

  function languageIcon(language: Language, size: number) {
    return <EcosystemIcon type={language.iconAdapter} size={size} useColor />
  }

  function renderLeading(entries: CatalogEntry[]) {
    if (entries.length === 0) return null
    return (
      <ul className="m-0 flex list-none flex-col gap-1 p-0">
        {entries.map(entry => (
          <li key={entry.id}>
            <EntryButton {...entry} icon={entryIcon(entry)} selected={selected} onSelect={onSelect} />
          </li>
        ))}
      </ul>
    )
  }

  function renderOptional(entries: CatalogEntry[]) {
    if (entries.length === 0) return null
    return (
      <section aria-labelledby="ecosystem-group-optional">
        <h4 id="ecosystem-group-optional" className="m-0 mb-1 text-[12px] font-[500] text-[var(--muted-foreground)]">
          {t('quickstart.catalog.optionalGroup')}
        </h4>
        <ul className="m-0 grid list-none grid-cols-1 gap-1 p-0">
          {entries.map(entry => (
            <li key={entry.id}>
              <EntryButton {...entry} icon={entryIcon(entry)} selected={selected} onSelect={onSelect} compact />
            </li>
          ))}
        </ul>
      </section>
    )
  }

  function renderGroupedLanguages(languages: Language[]) {
    const groups: Record<LanguageGroup, Language[]> = { os: [], lang: [], data: [], infra: [] }
    for (const language of languages) groups[language.group].push(language)

    return GROUP_ORDER.map(group => {
      const items = groups[group]
      if (items.length === 0) return null

      return (
        <section key={group} aria-labelledby={`ecosystem-group-${group}`}>
          <h4
            id={`ecosystem-group-${group}`}
            className="m-0 mb-1 text-[12px] font-[500] text-[var(--muted-foreground)]"
          >
            {t(groupLabelKey(group))}
          </h4>
          <ul className="m-0 grid list-none grid-cols-1 gap-1 p-0 min-[360px]:grid-cols-2">
            {items.map(language => (
              <li key={language.id}>
                <EntryButton
                  id={language.id}
                  name={language.name}
                  subtitle={t(ecosystemLabelKey(language.subtitleKey))}
                  icon={languageIcon(language, 14)}
                  selected={selected}
                  onSelect={onSelect}
                  compact
                  notServedLabel={notServedLabel(language)}
                />
              </li>
            ))}
          </ul>
        </section>
      )
    })
  }

  function renderRail() {
    return (
      <div
        data-eco-rail
        className="eco-rail -mx-1.5 flex gap-1.5 overflow-x-auto px-1.5 py-1"
      >
        {leading.map(entry => (
          <EntryButton key={entry.id} {...entry} icon={entryIcon(entry)} selected={selected} onSelect={onSelect} rail />
        ))}
        {LANGUAGES.map(language => (
          <EntryButton
            key={language.id}
            id={language.id}
            name={language.name}
            subtitle={t(ecosystemLabelKey(language.subtitleKey))}
            icon={languageIcon(language, 13)}
            selected={selected}
            onSelect={onSelect}
            rail
            notServedLabel={notServedLabel(language)}
          />
        ))}
        {optional.map(entry => (
          <EntryButton key={entry.id} {...entry} icon={entryIcon(entry)} selected={selected} onSelect={onSelect} rail />
        ))}
      </div>
    )
  }

  return (
    <nav
      aria-label={t('quickstart.pickEcosystem')}
      className="eco-catalog flex flex-col border-b border-[var(--border)] min-[900px]:border-r min-[900px]:border-b-0"
      style={{
        minWidth: 0,
        padding: '16px 12px 20px',
        // A rail, not a card: the tint keeps the column reading as a
        // directory when the configuration pane next to it is taller.
        background: 'var(--muted)',
      }}
    >
      <h3 className="m-0 text-[16px] font-[600] leading-[1.3] text-[var(--foreground)]">
        {t('quickstart.pickEcosystem')}
      </h3>

      <div className="relative mt-3" role="search">
        <Icon
          name="search"
          size="sm"
          className="pointer-events-none absolute left-3 top-1/2 z-10 -translate-y-1/2 text-[var(--muted-foreground)]"
        />
        <Input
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
          className="pl-9"
          style={{ background: 'var(--card)' }}
        />
      </div>

      {normalizedQuery ? (
        <div className="mt-4 flex flex-col gap-4">
          <span className="sr-only" aria-live="polite">
            {t('quickstart.searchResultCount', { count: matchCount })}
          </span>
          {matchCount > 0 ? (
            <>
              {renderLeading(matchingLeading)}
              {renderGroupedLanguages(matchingLanguages)}
              {renderOptional(matchingOptional)}
            </>
          ) : (
            <p className="m-0 py-4 text-[13px] leading-[1.5] text-[var(--muted-foreground)]">
              {t('quickstart.noEcosystemMatch', { query: query.trim() })}
            </p>
          )}
        </div>
      ) : railLayout ? (
        <div className="mt-4">{renderRail()}</div>
      ) : (
        <div className="mt-4 flex flex-col gap-3">
          {renderLeading(leading)}
          <div className="flex flex-col gap-3 border-t border-[var(--border)] pt-3">
            {renderGroupedLanguages(LANGUAGES)}
            {renderOptional(optional)}
          </div>
        </div>
      )}

      {!railLayout && (
        <div className="mt-auto pt-6">
          <Link
            to={getRouteHref('status')}
            className="stripe-focus-ring -ml-2 inline-flex min-h-10 items-center gap-1.5 rounded-md px-2 text-[13px] font-[500] no-underline hover:bg-[var(--card)]"
            style={{ color: 'var(--muted-foreground)' }}
          >
            {t('quickstart.viewUpstreamHealth')}
            <Icon name="arrow_forward" size="sm" />
          </Link>
        </div>
      )}
    </nav>
  )
}
