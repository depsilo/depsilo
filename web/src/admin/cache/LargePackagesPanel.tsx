import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { AdminPanel } from '@/admin/components/AdminPanel'
import { PackageName } from '@/admin/components/PackageCell'
import { useListLocale } from '@/admin/components/useListLocale'
import { Button } from '@/components/ui/button'
import type { CacheDistributionResponse } from '@/lib/adminApi.types'
import { formatBytes } from '@/lib/numberFormat'

import './cache.css'

const FIRST = 6

/** 大体积缓存包: the largest named packages, the first six until 显示全部 opens the rest. */
export default function LargePackagesPanel({ packages }: { packages: CacheDistributionResponse['top_packages'] }) {
  const { t } = useTranslation()
  const locale = useListLocale()
  const [all, setAll] = useState(false)
  const shown = all ? packages : packages.slice(0, FIRST)
  return (
    <AdminPanel
      title={t('cache.largeObjects')}
      action={packages.length > FIRST ? (
        <Button type="button" variant="ghost" size="xs" aria-expanded={all} onClick={() => setAll(value => !value)}>
          {all ? t('cache.showFewer') : t('cache.showAll', { count: packages.length })}
        </Button>
      ) : undefined}
      flush
      data-cache-large-packages
    >
      <ul className="cw-rows">
        {shown.map(item => (
          <li key={`${item.type}:${item.name}`} className="cw-row-line py-1! text-[13px] leading-5">
            <PackageName ecosystem={item.type} name={item.name} className="min-w-0 flex-1" />
            <span className="flex-none font-medium text-foreground tabular-nums">{formatBytes(item.size, locale)}</span>
          </li>
        ))}
      </ul>
      <p className="cw-note">{t('cache.largeObjectsHint')}</p>
    </AdminPanel>
  )
}
