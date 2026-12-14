import { useTranslation } from 'react-i18next'

import Icon from '@/components/Icon'
import { Badge } from '@/components/ui/badge'
import { PLACEHOLDER } from '@/lib/numberFormat'
import type { RuntimeFigures } from '@/lib/overviewResources'
import { isTextRef } from '@/lib/textRef'

import { useResolveText } from '../format'
import { Figure, Readout } from './Readout'
import { splitSentence } from './securityView'

/**
 * The six Runtime readouts (R-MOD-41 to R-MOD-43): CPU on a single-core basis
 * with the cores, memory with its basis badge and limit, Go heap, uptime with
 * 启动于 in its title, host and version (mono, ellipsized, full value in
 * title). `runtimeReady` / `nowReady` false draw skeleton values.
 */
export default function RuntimeReadouts({ figures, runtimeReady, nowReady }: {
  figures: RuntimeFigures
  runtimeReady: boolean
  nowReady: boolean
}) {
  const { t } = useTranslation()
  const resolve = useResolveText()
  const { cpu, memory } = figures
  const dash = (
    <span className="rs-rt-none" data-empty="">
      <span aria-hidden="true">{PLACEHOLDER}</span>
      <span className="sr-only">{t('overview.notCollected')}</span>
    </span>
  )

  let cpuValue = null
  if (cpu?.kind === 'unsupported') cpuValue = <span className="rs-rt-aux">{resolve(cpu.text)}</span>
  else if (cpu) {
    cpuValue = (
      <>
        <Figure text={cpu.value} />
        <span className="rs-rt-aux rs-rt-note">{t('overview.cpuBasisAside', { basis: resolve(cpu.basis) })}</span>
        {cpu.cores && <span className="rs-rt-aux"> · {resolve(cpu.cores)}</span>}
      </>
    )
  } else if (runtimeReady) cpuValue = dash

  let memoryValue = null
  if (memory) {
    const value = memory.value
    let figure
    if (isTextRef(value)) {
      const params = value.params ?? {}
      figure = splitSentence(values => t(value.key, values), ['used', 'limit']).map((part, index) => part.slot
        ? <Figure key={index} text={String(params[part.slot] ?? '')} />
        : <span key={index} className="rs-rt-aux">{part.text}</span>)
    } else figure = <Figure text={value} />
    memoryValue = (
      <>
        {memory.tone && <Icon name="warning" className="rs-rt-glyph" />}
        {figure}
        {memory.badge && <Badge variant="neutral" className="rs-rt-badge">{resolve(memory.badge)}</Badge>}
      </>
    )
  } else if (runtimeReady) memoryValue = dash

  return (
    <dl className="rs-rt">
      <Readout label={t('overview.cpuShort')} value={cpuValue} testId="resource-cpu" />
      <Readout label={t('overview.memoryShort')} value={memoryValue} testId="resource-memory" tone={memory?.tone} />
      <Readout label={t('overview.goHeap')} value={figures.heap ? <Figure text={figures.heap} /> : runtimeReady ? dash : null} />
      <Readout
        label={t('overview.uptimeShort')}
        value={figures.uptime ? resolve(figures.uptime.text) : nowReady ? dash : null}
        title={figures.uptime ? resolve(figures.uptime.title) : undefined}
      />
      <Readout label={t('overview.hostLabel')} value={figures.host ?? (runtimeReady ? dash : null)} title={figures.host ?? undefined} mono={Boolean(figures.host)} />
      <Readout label={t('overview.versionLabel')} value={figures.version ?? (nowReady ? dash : null)} title={figures.version ?? undefined} mono={Boolean(figures.version)} />
    </dl>
  )
}
