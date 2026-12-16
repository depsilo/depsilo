import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'

import { AdminPanel, PanelChip } from '@/admin/components/AdminPanel'
import SegmentedFilter from '@/admin/components/SegmentedFilter'
import { ADMIN_LOGIN_PATH, getAdminRouteHref } from '@/admin/routes'
import CodeBlock from '@/components/CodeBlock'
import Icon from '@/components/Icon'
import { Button } from '@/components/ui/button'
import { resolveServiceOrigin } from '@/lib/packageManagerConfig'
import { useSession } from '@/lib/session'

import StepHeading from './StepHeading'

type Client = 'ccache' | 'sccache'

/**
 * The client setting with placeholders for the namespace and build token
 * an operator issues in the cache workspace. Mirrors the format that page
 * generates with a real token (internal/api/admin/compile_cache.go): ccache
 * reaches HTTPS storage through a helper, which only receives `@`-prefixed
 * attributes.
 */
function clientConfig(client: Client, endpoint: string, namespace: string, token: string): string {
  if (client === 'sccache') {
    return `[cache.webdav]\nendpoint = "${endpoint}/sccache/v1/${namespace}"\ntoken = "${token}"`
  }
  const bearer = endpoint.toLowerCase().startsWith('https://') ? '@bearer-token' : 'bearer-token'
  return `export CCACHE_REMOTE_STORAGE='${endpoint}/ccache/v1/${namespace}|${bearer}=${token}'`
}

/**
 * The catalog's compile cache entry, in the same pane shape as an ecosystem:
 * a client picker and numbered steps. Step 1 sends an operator to the cache
 * workspace that issues build tokens; signed out, it goes through sign-in.
 */
export default function CompileCachePane() {
  const { t } = useTranslation()
  const session = useSession()
  const endpoint = resolveServiceOrigin()
  const [client, setClient] = useState<Client>('ccache')
  const config = clientConfig(client, endpoint, t('quickstart.cc.namespacePlaceholder'), t('quickstart.cc.tokenPlaceholder'))
  const verify = `${client} --zero-stats\n${client} gcc -c hello.c -o hello.o\n${client} --show-stats`
  const workspace = getAdminRouteHref('compileCache')
  const signedIn = session.state === 'signed-in'

  return (
    <AdminPanel
      title={<><Icon name="memory" size="sm" />{t('quickstart.cc.paneTitle')}</>}
      chip={<PanelChip>{t('quickstart.catalog.optionalGroup')}</PanelChip>}
      data-quickstart-pane="compile-cache"
      className="qs-pane"
      bodyClassName="qs-pane-body"
    >
      <div className="qs-picker">
        <SegmentedFilter
          label={t('quickstart.cc.clientLabel')}
          value={client}
          onChange={setClient}
          size="md"
          options={(['ccache', 'sccache'] as const).map(item => ({ value: item, label: item }))}
        />
        <p className="qs-picker-hint">{t(client === 'ccache' ? 'quickstart.cc.ccacheHint' : 'quickstart.cc.sccacheHint')}</p>
      </div>

      <div className="qs-steps">
        <section aria-labelledby="quickstart-cc-credential" className="qs-step">
          <StepHeading id="quickstart-cc-credential" number={1} title={t('quickstart.cc.credentialTitle')} description={t('quickstart.cc.credentialDescription')} />
          <div className="qs-step-body">
            <Button
              size="sm"
              className="self-start"
              render={<Link to={signedIn ? workspace : `${ADMIN_LOGIN_PATH}?next=${encodeURIComponent(workspace)}`} />}
              nativeButton={false}
              role="link"
              data-quickstart-cc-action={signedIn ? 'workspace' : 'sign-in'}
            >
              {t(signedIn ? 'quickstart.compileCacheAction' : 'quickstart.cc.signInForToken')}
              <Icon name="arrow_forward" size="sm" />
            </Button>
          </div>
        </section>

        <section aria-labelledby="quickstart-cc-client" className="qs-step">
          <StepHeading
            id="quickstart-cc-client"
            number={2}
            title={t('quickstart.cc.configTitle')}
            description={t(client === 'ccache' ? 'quickstart.cc.ccacheConfigDescription' : 'quickstart.cc.sccacheConfigDescription')}
          />
          <div className="qs-step-body">
            <CodeBlock
              filename={client === 'ccache' ? 'shell' : '~/.config/sccache/config'}
              code={config}
              language={client === 'ccache' ? 'sh' : 'toml'}
              copyName={client === 'ccache' ? 'CCACHE_REMOTE_STORAGE' : t('quickstart.cc.sccacheConfigName')}
              flat
            />
          </div>
        </section>

        <section aria-labelledby="quickstart-cc-verify" className="qs-step">
          <StepHeading id="quickstart-cc-verify" number={3} title={t('quickstart.verifyStep')} description={t('quickstart.cc.verifyDescription')} />
          <div className="qs-step-body">
            <CodeBlock code={verify} language="sh" copyName={t('quickstart.verifyStep')} flat />
          </div>
        </section>

        <details className="config-disclosure qs-paths">
          <summary className="qs-summary list-none">
            {t('quickstart.compileCacheDetails')}
            <span className="disclosure-chevron inline-flex"><Icon name="expand_more" size="sm" /></span>
          </summary>
          <ul className="qs-facts">
            <li><Icon name="cloud_sync" size="sm" /><span>{t('quickstart.compileCacheProtocol')}</span></li>
            <li><Icon name="storage" size="sm" /><span>{t('quickstart.compileCacheStorage')}</span></li>
            <li data-tone="warning"><Icon name="info" size="sm" /><span>{t('quickstart.compileCacheLimitation')}</span></li>
          </ul>
        </details>
      </div>
    </AdminPanel>
  )
}
