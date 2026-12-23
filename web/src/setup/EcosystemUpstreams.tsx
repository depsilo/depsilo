import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { Field, FieldLabel, FieldDescription } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import EcosystemIcon, { type EcosystemType } from '../components/EcosystemIcon'
import Icon from '../components/Icon'
import { defaultForwardCredentials, forwardsCredentialsToThirdParty, parseRepos } from '../lib/upstreamGroups'
import { ecosystemDefaults, setupEcosystemPayload, upstreamHost, type UpstreamDefault } from './defaults'
import {
  addUpstream, removeUpstream, updateUpstream, type SetupDraft, type SetupDraftChange, type SetupValidation,
} from './setupDraft'

interface EcosystemUpstreamsProps {
  draft: SetupDraft
  onChange: (change: SetupDraftChange) => void
  /** The rows to mark now; undefined while the page shows no errors yet. */
  invalidURLs: SetupValidation['invalidUpstreamURLs'] | undefined
  /** The ecosystem whose rows are open. */
  expandedKey: string | null
  onExpandedKeyChange: (key: string | null) => void
  disabled: boolean
}

/** The Upstream rows of each enabled ecosystem, one ecosystem open at a time. */
export default function EcosystemUpstreams({
  draft, onChange, invalidURLs, expandedKey, onExpandedKeyChange, disabled,
}: EcosystemUpstreamsProps) {
  const { t } = useTranslation()
  const editRow = (key: string, index: number, change: Partial<UpstreamDefault>) =>
    onChange((latest) => updateUpstream(latest, key, index, change))

  return (
    <section aria-labelledby="setup-upstreams-heading" className="mt-7">
      <div className="mb-3">
        <h2 id="setup-upstreams-heading" className="text-[14px] font-[600] leading-5 text-[var(--foreground)]">
          {t('setup.configure_upstreams')}
        </h2>
        <p className="mt-1 text-[12px] leading-[18px] text-[var(--muted-foreground)]">{t('setup.configure_upstreams_hint')}</p>
      </div>
      <div className="space-y-2">
        {ecosystemDefaults.filter((ecosystem) => draft.selected.has(ecosystem.key)).map((ecosystem) => {
          const expanded = expandedKey === ecosystem.key
          const ecosystemUpstreams = draft.upstreams[ecosystem.key]
          const panelId = `setup-${ecosystem.key}-upstreams`
          const payload = setupEcosystemPayload(ecosystem.upstreams, ecosystemUpstreams)
          const automaticHosts = ecosystem.upstreams
            .map((upstream) => upstream.official
              ? t('setup.official_host', { host: upstreamHost(upstream.url) })
              : upstreamHost(upstream.url))
            .join(', ')
          return (
            <div key={ecosystem.key} data-setup-ecosystem={ecosystem.key} className="overflow-hidden rounded-md border border-[var(--border)]">
              <Button
                variant="ghost"
                type="button"
                aria-expanded={expanded}
                aria-controls={panelId}
                aria-label={t('setup.customize_named', { name: ecosystem.label })}
                disabled={disabled}
                className="stripe-focus-ring flex min-h-[var(--ui-row-default)] w-full items-center gap-2.5 px-3 text-left text-[var(--foreground)] transition-colors duration-[var(--ui-transition-duration)] hover:bg-[var(--accent)]"
                onClick={() => onExpandedKeyChange(expanded ? null : ecosystem.key)}
              >
                <EcosystemIcon type={ecosystem.key as EcosystemType} size={16} decorative />
                <span className="min-w-0 flex-1 truncate text-[13px] font-[500]">{ecosystem.label}</span>
                <span data-setup-upstream-summary className="min-w-0 max-w-[60%] truncate text-[12px] leading-[18px] text-[var(--muted-foreground)]">
                  {payload.builtin_upstreams
                    ? payload.upstreams.length > 0
                      ? t('setup.automatic_summary_with_rows', { hosts: automaticHosts, count: payload.upstreams.length })
                      : t('setup.automatic_summary', { hosts: automaticHosts })
                    : t('setup.upstreams_count_value', { count: ecosystemUpstreams.length })}
                </span>
                <span className="shrink-0 text-[12px] leading-[18px] font-[500] text-[var(--brand-text)]">{t('setup.customize')}</span>
                <Icon name="expand_more" size="sm" className={`transition-transform duration-[var(--ui-transition-duration)] ${expanded ? 'rotate-180' : ''}`} />
              </Button>
              {expanded && (
                <div id={panelId} className="space-y-4 border-t border-[var(--border)] bg-[var(--muted)] p-3 sm:p-4">
                  <p className="text-[12px] leading-[18px] text-[var(--muted-foreground)]">
                    {ecosystem.upstreams.length === 0
                      ? t('setup.no_builtins_hint', { name: ecosystem.label })
                      : payload.builtin_upstreams
                        ? t('setup.builtins_kept_hint')
                        : t('setup.builtins_replaced_hint')}
                  </p>
                  {ecosystem.key === 'huggingface' && (
                    <p data-setup-hf-token-note className="text-[12px] leading-[18px] text-[var(--muted-foreground)]">
                      {t('setup.hf_token_note')}
                    </p>
                  )}
                  {ecosystemUpstreams.map((upstream, index) => {
                    const trusted = upstream.forward_credentials ?? defaultForwardCredentials(upstream.url)
                    const urlInvalid = invalidURLs?.[ecosystem.key]?.includes(index) ?? false
                    return (
                    <div key={`${ecosystem.key}-${index}`} className="space-y-3">
                    <div
                      className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,0.8fr)_minmax(0,1.5fr)_80px_40px] sm:items-end"
                    >
                      <Field disabled={disabled}>
                        <FieldLabel>{t('setup.upstream_name')}</FieldLabel>
                        <Input
                          value={upstream.name}
                          disabled={disabled}
                          onChange={(event) => editRow(ecosystem.key, index, { name: event.target.value })}
                        />
                      </Field>
                      <Field invalid={urlInvalid} disabled={disabled}>
                        <FieldLabel>{t('setup.upstream_url')}</FieldLabel>
                        <Input aria-invalid={urlInvalid || undefined} className="font-mono"
                          value={upstream.url}
                          disabled={disabled}
                          onChange={(event) => editRow(ecosystem.key, index, { url: event.target.value })}
                        />
                      </Field>
                      <Field disabled={disabled}>
                        <FieldLabel>{t('setup.priority')}</FieldLabel>
                        <Input
                          type="number"
                          value={upstream.priority}
                          min={1}
                          disabled={disabled}
                          onChange={(event) => editRow(ecosystem.key, index, { priority: Number(event.target.value) })}
                        />
                      </Field>
                      <Button
                        type="button"
                        variant="destructive"
                        size="sm"
                        className="min-h-[var(--ui-control-md)] min-w-[var(--ui-control-md)] px-2"
                        disabled={disabled}
                        aria-label={t('setup.remove_upstream', {
                          name: upstream.name || `${ecosystem.label} ${index + 1}`,
                        })}
                        onClick={() => onChange((latest) => removeUpstream(latest, ecosystem.key, index))}
                      >
                        <Icon name="delete" size="sm" />
                      </Button>
                    </div>
                    {ecosystem.key === 'apt' && (
                      <Field disabled={disabled}>
                        <FieldLabel>{t('setup.repos')}</FieldLabel>
                        <Input className="font-mono"
                          value={(upstream.repos ?? []).join(', ')}
                          placeholder="debian, debian-security"
                          disabled={disabled}
                          onChange={(event) => editRow(ecosystem.key, index, { repos: parseRepos(event.target.value) })}
                        />
                        <FieldDescription>{t('setup.repos_hint')}</FieldDescription>
                      </Field>
                    )}
                    {ecosystem.key === 'huggingface' && (
                      <div className="space-y-1">
                        <label className="flex min-h-[var(--ui-row-default)] items-center gap-2 text-[12px] leading-[18px] text-[var(--foreground)]">
                          <input
                            type="checkbox"
                            className="size-4"
                            checked={trusted}
                            disabled={disabled}
                            onChange={(event) => editRow(ecosystem.key, index, { forward_credentials: event.target.checked })}
                          />
                          {t('setup.forward_credentials')}
                        </label>
                        {forwardsCredentialsToThirdParty(upstream.url, trusted) && (
                          <p role="note" data-setup-trust-warning className="text-[12px] leading-[18px] text-[var(--warn-text)]">
                            {t('upstreams.forwardCredentialsWarning')}
                          </p>
                        )}
                      </div>
                    )}
                    </div>
                    )
                  })}
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={disabled}
                    onClick={() => onChange((latest) => addUpstream(latest, ecosystem.key))}
                  >
                    <Icon name="add" size="sm" />
                    {t('setup.add_upstream')}
                  </Button>
                </div>
              )}
            </div>
          )
        })}
      </div>
    </section>
  )
}
