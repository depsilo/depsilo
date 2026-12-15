import { useEffect, useId, useRef } from 'react'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'

/** The Portal's 404. The Admin draws its own inside the shell (AdminNotFound in AdminApp). */
export default function RouteNotFound() {
  const { t } = useTranslation()
  const titleId = useId()
  const routeStateRef = useRef<HTMLElement>(null)

  useEffect(() => {
    routeStateRef.current?.focus()
  }, [])

  return (
    <section
      ref={routeStateRef}
      data-route-state="not-found"
      aria-labelledby={titleId}
      tabIndex={-1}
      className="programmatic-focus-target grid min-h-60 place-items-center px-4 py-12 text-center"
    >
      <div className="max-w-[520px]">
        <p aria-hidden="true" className="font-mono text-[13px] font-[600] text-[var(--brand-text)]">
          404
        </p>
        <h1 id={titleId} className="mt-2 text-[22px] font-[600] text-[var(--foreground)]">
          {t('notFound.title')}
        </h1>
        <p className="mt-2 text-[13px] leading-6 text-[var(--muted-foreground)]">
          {t('notFound.hint')}
        </p>
        <Link
          to="/"
          className="stripe-focus-ring mt-5 inline-flex min-h-[40px] items-center justify-center rounded-sm px-3 py-1.5 text-[13px] font-[500] no-underline transition-[background,transform] duration-150 active:scale-[0.96]"
          style={{
            color: 'var(--primary-foreground)',
            background: 'var(--primary)',
            boxShadow: 'inset 0 1px 0 color-mix(in oklab, white 16%, transparent), 0 1px 2px rgba(0, 0, 0, 0.18)',
          }}
        >
          {t('notFound.portalAction')}
        </Link>
      </div>
    </section>
  )
}
