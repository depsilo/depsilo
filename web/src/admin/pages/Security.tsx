import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router'

import AdminPage from '@/admin/components/AdminPage'
import ImportView from '@/admin/security/ImportView'
import OverviewView from '@/admin/security/OverviewView'
import SuggestionsView from '@/admin/security/SuggestionsView'
import VulnerabilitiesView from '@/admin/security/VulnerabilitiesView'
import SegmentedFilter from '@/admin/components/SegmentedFilter'

const VIEWS = ['overview', 'vulnerabilities', 'suggestions', 'import'] as const
type SecurityView = (typeof VIEWS)[number]

/**
 * 漏洞情报: the header band carries the security workspace's tabs and, on
 * the right, the view switcher (总览 / 漏洞 / 修复建议 / 离线导入); the view
 * is the `tab` search parameter, so each view is deep-linkable and an
 * unknown one is replaced by the overview without a history entry.
 */
export default function Security() {
  const { t } = useTranslation()
  const [searchParams, setSearchParams] = useSearchParams()
  const serializedSearchParams = searchParams.toString()
  const requestedTab = searchParams.get('tab')
  const hasValidTab = (VIEWS as readonly string[]).includes(requestedTab ?? '')
  const tab: SecurityView = hasValidTab ? requestedTab as SecurityView : 'overview'
  const activeTabRef = useRef(tab)
  useEffect(() => {
    activeTabRef.current = tab
  }, [tab])
  useEffect(() => {
    if (requestedTab === null || hasValidTab) return
    const nextParams = new URLSearchParams(serializedSearchParams)
    nextParams.delete('tab')
    setSearchParams(nextParams, { replace: true })
  }, [hasValidTab, requestedTab, serializedSearchParams, setSearchParams])

  function selectView(nextTab: SecurityView) {
    if (nextTab === activeTabRef.current) return
    activeTabRef.current = nextTab
    const nextParams = new URLSearchParams(searchParams)
    if (nextTab === 'overview') nextParams.delete('tab')
    else nextParams.set('tab', nextTab)
    setSearchParams(nextParams)
  }

  const labels: Record<SecurityView, string> = {
    overview: t('security.overview'),
    vulnerabilities: t('security.vulnerabilities'),
    suggestions: t('security.suggestions'),
    import: t('security.offlineImport'),
  }

  return (
    <AdminPage
      description={t('security.subtitle')}
      actions={(
        <SegmentedFilter
          size="md"
          itemHook="data-view"
          data-view-switch
          label={t('security.view')}
          value={tab}
          options={VIEWS.map(value => ({ value, label: labels[value] }))}
          onChange={selectView}
        />
      )}
    >
      <div className="space-y-3">
        {tab === 'overview' && <OverviewView />}
        {tab === 'vulnerabilities' && <VulnerabilitiesView />}
        {tab === 'suggestions' && <SuggestionsView />}
        {tab === 'import' && <ImportView />}
      </div>
    </AdminPage>
  )
}
