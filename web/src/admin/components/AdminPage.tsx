import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation } from 'react-router'

import { resolveAppRoute, resolveWorkspaceNavigation } from '../routes'
import AdminLocalNav from './AdminLocalNav'
import PolicyStatusNotice from './PolicyStatusNotice'

/** `setup`: the first-run form's centred 720px column (band title included), beside Sign in's centred column. */
export type AdminPageWidth = 'fluid' | 'readable' | 'setup'

interface AdminPageProps {
  children: ReactNode
  title?: ReactNode | false
  description?: ReactNode
  /** A back button placed before the title (a detail view's way back to its list). */
  titleLeading?: ReactNode
  /** Compact status shown in the header band after the title or tabs, for a page whose header is its summary. */
  titleAccessory?: ReactNode
  actions?: ReactNode
  width?: AdminPageWidth
  /**
   * `false` keeps the workspace's sub-page tabs out of the band, so the title
   * shows instead: for a view of a route the operator cannot use (the
   * administrator-required state), whose siblings they cannot open either.
   */
  workspaceTabs?: boolean
  /**
   * `false` keeps the policy notice (and its status probe) off a placeholder
   * view: a route still loading or a gate still checking the session must
   * not probe the policy runtime, and the real page mounts the notice when
   * it lands.
   */
  policyNotice?: boolean
}

const widthClasses: Record<AdminPageWidth, string> = {
  fluid: '',
  readable: 'max-w-3xl',
  setup: 'max-w-[720px]',
}

/**
 * Shared page chrome below the Admin top bar: the header band, the page
 * description, the readable width, and the content seam.
 *
 * The header band is one 44px row. Its left side holds the page title, or the
 * workspace's sub-page tabs when the route has sibling destinations (the route
 * title then stays in the accessibility tree as the h1), followed by an
 * optional status slot; the page's actions sit on the right. The description
 * follows under the band.
 */
export default function AdminPage({
  children,
  title,
  description,
  titleLeading,
  titleAccessory,
  actions,
  width = 'fluid',
  workspaceTabs: showWorkspaceTabs = true,
  policyNotice = true,
}: AdminPageProps) {
  const { t } = useTranslation()
  const location = useLocation()
  const activeRoute = resolveAppRoute(location.pathname)
  const resolvedTitle = title === false
    ? undefined
    : (title ?? (activeRoute ? t(activeRoute.titleKey) : undefined))
  const workspaceTabs = showWorkspaceTabs ? resolveWorkspaceNavigation(location.pathname) : undefined
  const hasBand = Boolean(workspaceTabs || resolvedTitle || titleLeading || titleAccessory || actions)
  const hasHeader = hasBand || Boolean(description)

  return (
    <div
      data-admin-page
      data-admin-page-width={width}
      className={`mx-auto min-w-0 w-full ${widthClasses[workspaceTabs ? 'fluid' : width]}`}
    >
      {hasHeader && (
        <header data-admin-page-header className="min-w-0">
          {hasBand && (
            <div
              data-admin-page-band
              className={`admin-page-band ${workspaceTabs ? 'admin-page-band-tabs' : ''}`}
            >
              <div className="admin-page-band-start">
                {titleLeading}
                {workspaceTabs ? (
                  <>
                    {resolvedTitle && (
                      <h1 data-admin-page-title className="sr-only">
                        {resolvedTitle}
                      </h1>
                    )}
                    <AdminLocalNav workspace={workspaceTabs} />
                  </>
                ) : resolvedTitle && (
                  <h1 data-admin-page-title className="admin-page-heading">
                    {resolvedTitle}
                  </h1>
                )}
                {titleAccessory}
              </div>
              {actions && (
                <div data-admin-page-actions className="admin-page-band-actions">
                  {actions}
                </div>
              )}
            </div>
          )}
          {description && (
            <div data-admin-page-description className="admin-page-description min-w-0">
              {description}
            </div>
          )}
        </header>
      )}
      <div data-admin-page-content className={`min-w-0 ${workspaceTabs && width === 'readable' ? 'max-w-3xl' : ''}`}>
        {/* Policy runtime status belongs to the page that owns policy, not to a
            shell banner above every page. Overview surfaces it in the
            attention queue instead. */}
        {policyNotice && activeRoute?.navGroup === 'security' && <PolicyStatusNotice />}
        {children}
      </div>
    </div>
  )
}
