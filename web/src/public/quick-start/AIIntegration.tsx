import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { AdminPanel } from '@/admin/components/AdminPanel'
import { Notice } from '@/admin/components/Notice'
import CodeBlock from '@/components/CodeBlock'
import Icon from '@/components/Icon'
import { resolveServiceOrigin } from '@/lib/packageManagerConfig'

import { integrationPromptPath, type AIScope } from './integrationPrompt'
import StepHeading from './StepHeading'

/**
 * Handing the setup to a coding agent, as three steps: a short starter
 * prompt that points the agent at this service's integration guide, the full
 * guide for agents that cannot reach it, and what to check in the agent's
 * change. With a scope the guide and the starter cover that ecosystem only.
 * The prompts read at 14/22 (the readability exception for copy-paste text).
 */
export function AIIntegrationSteps({ scope }: { scope?: AIScope }) {
  const { t } = useTranslation()
  const endpoint = resolveServiceOrigin()
  const path = integrationPromptPath(scope)
  const guideUrl = `${endpoint}${path}`
  const idPrefix = scope ? `quickstart-ai-${scope.id}` : 'quickstart-ai'
  const starter = scope
    ? t('quickstart.ai.starterScoped', { guide: guideUrl, name: scope.name })
    : t('quickstart.ai.starter', { guide: guideUrl })

  const full = useQuery<string>({
    queryKey: ['integration-prompt', scope?.id ?? null],
    queryFn: async ({ signal }) => {
      const response = await fetch(path, { signal })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      return response.text()
    },
    staleTime: 5 * 60 * 1000,
  })

  return (
    <>
      <section aria-labelledby={`${idPrefix}-starter`} className="qs-step">
        <StepHeading
          id={`${idPrefix}-starter`}
          number={1}
          title={t('quickstart.ai.starterTitle')}
          description={scope ? t('quickstart.ai.starterScopedDescription', { name: scope.name }) : t('quickstart.ai.starterDescription')}
        />
        <div className="qs-step-body">
          <CodeBlock filename={t('quickstart.ai.starterFile')} code={starter} language="text" copyName={t('quickstart.ai.starterFile')} flat wrap prompt />
          <p className="qs-step-note">
            <Icon name="info" size="sm" />
            {t('quickstart.ai.reachNote', { endpoint })}
          </p>
        </div>
      </section>

      <section aria-labelledby={`${idPrefix}-full`} className="qs-step">
        <StepHeading
          id={`${idPrefix}-full`}
          number={2}
          title={t('quickstart.ai.fullTitle')}
          description={scope ? t('quickstart.ai.fullScopedDescription', { name: scope.name }) : t('quickstart.ai.fullDescription')}
        />
        <div className="qs-step-body">
          {full.isError ? (
            <Notice tone="danger">{t('quickstart.aiIntegrationError')}</Notice>
          ) : (
            <details data-quickstart-full-prompt className="config-disclosure qs-paths">
              <summary className="qs-summary list-none">
                {full.data ? t('quickstart.ai.fullShow', { lines: full.data.split('\n').length }) : t('quickstart.loading')}
                <span className="disclosure-chevron inline-flex"><Icon name="expand_more" size="sm" /></span>
              </summary>
              <div className="qs-full-prompt">
                {full.data && <CodeBlock code={full.data} language="markdown" copyName={t('quickstart.ai.fullFile')} flat wrap prompt />}
              </div>
            </details>
          )}
        </div>
      </section>

      <section aria-labelledby={`${idPrefix}-review`} className="qs-step">
        <StepHeading
          id={`${idPrefix}-review`}
          number={3}
          title={t('quickstart.ai.reviewTitle')}
          description={scope ? t('quickstart.ai.reviewScopedDescription', { name: scope.name }) : t('quickstart.ai.reviewDescription')}
        />
      </section>
    </>
  )
}

/** The catalog's "AI setup" entry: the whole project handed to a coding agent. */
export default function AIIntegrationPane() {
  const { t } = useTranslation()
  return (
    <AdminPanel
      title={<><Icon name="lightbulb" size="sm" />{t('quickstart.ai.paneTitle')}</>}
      extra={<span className="qs-panel-extra">{t('quickstart.ai.agents')}</span>}
      data-quickstart-pane="ai"
      className="qs-pane"
      bodyClassName="qs-pane-body"
    >
      <p className="qs-intro">{t('quickstart.ai.intro')}</p>
      <div className="qs-steps">
        <AIIntegrationSteps />
      </div>
    </AdminPanel>
  )
}
