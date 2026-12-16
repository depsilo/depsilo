import {
  Component,
  createContext,
  Suspense,
  type ComponentType,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useRef,
} from 'react'
import { useLocation } from 'react-router'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'

/** `page`: the route fills the screen; `content`: it renders inside a shell. */
export type RouteSurface = 'content' | 'page'

interface LazyRouteOptions {
  surface?: RouteSurface
}

/** The loading and failure views of the lazy routes below a provider. */
export interface RouteStateViews {
  Loading: ComponentType<{ surface: RouteSurface }>
  Failure: ComponentType<{ surface: RouteSurface }>
}

/**
 * Lets a surface draw its own route states: AppShell provides the shell's.
 * Without a provider (the app root, while the shell itself loads) the
 * views below render, unchanged.
 */
export const RouteStateViewsContext = createContext<RouteStateViews | null>(null)

/** Route component that can be warmed before the user navigates to it. */
export type LazyRouteComponent<Props extends object> = ComponentType<Props> & {
  preload: () => void
}

interface RouteErrorCatcherProps {
  children: ReactNode
  fallback: ReactNode
  pathname: string
}

interface RouteErrorCatcherState {
  failed: boolean
  pathname: string
}

class RouteErrorCatcher extends Component<RouteErrorCatcherProps, RouteErrorCatcherState> {
  state: RouteErrorCatcherState = {
    failed: false,
    pathname: this.props.pathname,
  }

  static getDerivedStateFromError(): Partial<RouteErrorCatcherState> {
    return { failed: true }
  }

  static getDerivedStateFromProps(
    props: RouteErrorCatcherProps,
    state: RouteErrorCatcherState,
  ): Partial<RouteErrorCatcherState> | null {
    if (props.pathname !== state.pathname) {
      return { failed: false, pathname: props.pathname }
    }
    return null
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children
  }
}

function surfaceClassName(surface: RouteSurface) {
  return surface === 'page' ? 'min-h-screen' : 'min-h-40'
}

function RouteLoading({ surface }: { surface: RouteSurface }) {
  const { t } = useTranslation()
  const status = (
    <div
      data-route-state="loading"
      role="status"
      aria-live="polite"
      aria-busy="true"
      className={`grid place-items-center px-4 py-10 ${surfaceClassName(surface)}`}
    >
      <span className="text-[13px] text-[var(--muted-foreground)]">{t('loading')}</span>
    </div>
  )
  // A page-filling route (the shell itself) is the document's main content
  // while it loads.
  return surface === 'page' ? <main aria-busy="true">{status}</main> : status
}

function RouteFailure({ surface }: { surface: RouteSurface }) {
  const { t } = useTranslation()
  const titleId = useId()
  const containerRef = useRef<HTMLElement>(null)

  useEffect(() => {
    containerRef.current?.focus()
  }, [])

  return (
    <section
      ref={containerRef}
      data-route-state="error"
      role="alert"
      aria-labelledby={titleId}
      tabIndex={-1}
      className={`programmatic-focus-target grid place-items-center px-4 py-10 ${surfaceClassName(surface)}`}
    >
      <div
        className="w-full max-w-[520px] rounded-md border border-[var(--danger-border)] bg-[var(--card)] p-5 shadow-[var(--shadow-pop)]"
      >
        <h2 id={titleId} className="text-[17px] font-[600] text-[var(--foreground)]">
          {t('routeError.title')}
        </h2>
        <p className="mt-2 text-[13px] leading-6 text-[var(--muted-foreground)]">
          {t('routeError.hint')}
        </p>
        <Button className="mt-4" type="button" onClick={() => window.location.reload()}>
          {t('routeError.reload')}
        </Button>
      </div>
    </section>
  )
}

export function lazyRoute<Props extends object>(
  load: () => Promise<{ default: ComponentType<Props> }>,
  { surface = 'content' }: LazyRouteOptions = {},
): LazyRouteComponent<Props> {
  // `React.lazy` suspends on a component's first render even when its chunk is
  // already in memory, so a hover-warmed route still flashes the fallback on
  // the way in. Caching the resolved component instead lets a warm route render
  // synchronously, which is what makes prefetching actually pay off.
  let resolved: ComponentType<Props> | undefined
  let pending: Promise<void> | undefined
  let failure: unknown

  const start = (): Promise<void> => {
    if (!pending && !resolved && !failure) {
      pending = load().then(
        module => { resolved = module.default },
        error => { failure = error },
      )
    }
    return pending ?? Promise.resolve()
  }

  function RouteContent(props: Props) {
    if (failure) throw failure
    if (!resolved) throw start()
    const Resolved = resolved
    return <Resolved {...props} />
  }

  function LazyRoute(props: Props) {
    const { pathname } = useLocation()
    const views = useContext(RouteStateViewsContext)
    const Failure = views?.Failure ?? RouteFailure
    const Loading = views?.Loading ?? RouteLoading
    return (
      <RouteErrorCatcher
        pathname={pathname}
        fallback={<Failure surface={surface} />}
      >
        <Suspense fallback={<Loading surface={surface} />}>
          <RouteContent {...props} />
        </Suspense>
      </RouteErrorCatcher>
    )
  }

  LazyRoute.preload = () => { void start() }
  LazyRoute.displayName = 'LazyRoute'
  return LazyRoute as LazyRouteComponent<Props>
}
