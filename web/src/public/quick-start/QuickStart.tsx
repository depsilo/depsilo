import './quick-start.css'

import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router'

import AdminPage from '@/admin/components/AdminPage'
import { Notice } from '@/admin/components/Notice'
import EndpointChip from '@/components/EndpointChip'
import { LANGUAGES } from '@/lib/ecosystemData'
import { isLoopbackServiceOrigin, resolveServiceOrigin } from '@/lib/packageManagerConfig'
import { servedEcosystems } from '@/lib/servedEcosystems'
import { useServiceStats } from '@/lib/serviceStats'
import { useSession } from '@/lib/session'
import { readLocalStorage, writeLocalStorage } from '@/lib/storage'

import AIIntegrationPane from './AIIntegration'
import CompileCachePane from './CompileCachePane'
import ConfigurePane from './ConfigurePane'
import EcosystemCatalog, { type CatalogEntry } from './EcosystemCatalog'
import ServiceStrip from './ServiceStrip'
import { quickStartEntry, VERIFY_QUERY } from './verifyTarget'

/** The catalog entry a visitor last opened; a first visit opens AI setup. */
const SELECTION_KEY = 'depsilo.quickstart-selection.v1'
const AI_ENTRY = 'ai'
const COMPILE_CACHE_ENTRY = 'compile-cache'

function readSelection(): string {
  const stored = readLocalStorage(SELECTION_KEY)
  const known = stored === AI_ENTRY || stored === COMPILE_CACHE_ENTRY || LANGUAGES.some(language => language.id === stored)
  return stored && known ? stored : AI_ENTRY
}

/**
 * Quick Start (`/`), the same for every visitor: the page band with the
 * endpoint to copy, the service strip, then the ecosystem directory beside
 * the selected guide. A cold visit reaches working configuration with no
 * sign-in and one click. Signed in, each guide whose client has a small test
 * request ends with the first-client check; `/?verify=1` (where Setup
 * finishes) opens it.
 */
export default function QuickStart() {
  const { t } = useTranslation()
  const endpoint = resolveServiceOrigin()
  const [searchParams] = useSearchParams()
  const [entry] = useState(() => quickStartEntry(readSelection(), searchParams.get(VERIFY_QUERY) === '1'))
  const [selected, setSelected] = useState(entry.selected)
  // The entry's manager tab and open check apply until the visitor picks another entry.
  const [atEntry, setAtEntry] = useState(true)
  const signedIn = useSession().state === 'signed-in'
  // The guides of ecosystems this instance does not serve say how an
  // administrator enables them instead of showing commands that would fail.
  const { data: stats } = useServiceStats()
  const served = servedEcosystems(stats)
  const pytorchIndexPath = stats?.extra_indexes?.find(index => index.kind === 'pytorch')?.path
  const isolated = stats?.service.offline === true

  const leading: CatalogEntry[] = [
    { id: AI_ENTRY, name: t('quickstart.catalog.ai'), subtitle: t('quickstart.catalog.aiSubtitle'), icon: 'lightbulb' },
  ]
  const optional: CatalogEntry[] = [
    { id: COMPILE_CACHE_ENTRY, name: t('quickstart.catalog.compileCache'), subtitle: 'ccache · sccache', icon: 'memory' },
  ]

  function select(id: string) {
    setSelected(id)
    setAtEntry(false)
    writeLocalStorage(SELECTION_KEY, id)
  }

  return (
    <AdminPage title={t('quickstart.title')} description={t('quickstart.flowIntro')} actions={<EndpointChip />}>
      <div className="flex flex-col gap-3">
        {isLoopbackServiceOrigin(endpoint) && (
          <Notice tone="info" data-loopback-endpoint>{t('common.loopbackEndpoint', { address: endpoint })}</Notice>
        )}
        <ServiceStrip
          onOpenEcosystem={id => {
            select(id)
            document.getElementById('quickstart-configure')?.scrollIntoView({ block: 'start' })
          }}
        />
        <section id="quickstart-configure" data-quickstart-primary aria-labelledby="quickstart-config-title" className="qs-layout">
          <h2 id="quickstart-config-title" className="sr-only">{t('quickstart.primaryTitle')}</h2>
          <EcosystemCatalog selected={selected} onSelect={select} leading={leading} optional={optional} served={served} />
          {selected === AI_ENTRY ? (
            <AIIntegrationPane />
          ) : selected === COMPILE_CACHE_ENTRY ? (
            <CompileCachePane />
          ) : (
            <ConfigurePane
              key={selected}
              languageId={selected}
              endpoint={endpoint}
              pytorchIndexPath={pytorchIndexPath}
              served={served}
              isolated={isolated}
              initialManagerId={atEntry ? entry.managerId : undefined}
              verify={{ enabled: signedIn, open: atEntry && entry.verifyOpen, restored: atEntry ? entry.restored : null }}
            />
          )}
        </section>
      </div>
    </AdminPage>
  )
}
