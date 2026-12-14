import { useTranslation } from 'react-i18next'

import { AdminPanel } from '@/admin/components/AdminPanel'
import CopyIconButton from '@/admin/components/CopyIconButton'

import './cache.css'

export type CopiedValue = 'ccache-endpoint' | 'sccache-endpoint' | 'ccache-config' | 'sccache-config'

interface EndpointsPanelProps {
  endpoints: { ccache: string; sccache: string }
  copied: CopiedValue | null
  onCopy: (value: string, target: CopiedValue) => void
}

/** 客户端端点: one ruled row per client, the URL in mono, and a named copy icon. */
export function CompileEndpointsPanel({ endpoints, copied, onCopy }: EndpointsPanelProps) {
  const { t } = useTranslation()
  return (
    <AdminPanel title={t('compileCache.endpoints')} flush data-compile-cache-endpoints>
      <ul className="cw-rows">
        {(['ccache', 'sccache'] as const).map(client => {
          const target = `${client}-endpoint` as CopiedValue
          return (
            <li key={client} className="flex min-w-0 items-start gap-2">
              <div className="min-w-0 flex-1">
                <p className="text-[13px] leading-5 font-medium text-foreground">{client}</p>
                <code className="block font-mono text-[12px] leading-[18px] break-all text-foreground-2">{endpoints[client]}</code>
              </div>
              <CopyIconButton label={t('compileCache.copyClientEndpoint', { client })} copied={copied === target} onCopy={() => onCopy(endpoints[client], target)} />
            </li>
          )
        })}
      </ul>
    </AdminPanel>
  )
}

/** 接入构建客户端: the three steps from credential to a confirmed remote hit. */
export function CompileGuidePanel() {
  const { t } = useTranslation()
  return (
    <AdminPanel title={t('compileCache.connectTitle')} data-compile-cache-guide>
      <p className="text-[13px] leading-5 text-foreground-2">{t('compileCache.connectHint')}</p>
    </AdminPanel>
  )
}
