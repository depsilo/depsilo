import { createBrowserRouter } from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { lazyRoute } from '@/routing/lazyRoute'

const AppShell = lazyRoute(() => import('@/app/AppShell'), { surface: 'page' })

// A cold visit to a public page starts its page chunk beside the shell's, so
// the first paint stays one round trip away instead of shell, then page. The
// router's own loader (admin/routeLoaders.ts) later resolves the same module
// and reports a failed load; this warm-up stays silent.
const coldPath = window.location.pathname.replace(/(.)\/+$/, '$1').toLowerCase()
const ignoreWarmUpFailure = () => undefined
if (coldPath === '/') void import('@/public/quick-start/QuickStart').catch(ignoreWarmUpFailure)
else if (coldPath === '/monitor') void import('@/public/status/StatusPage').catch(ignoreWarmUpFailure)

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
})

// One shell serves every page. First-run setup gates only the /admin subtree
// (SetupGate is a route element there, see app/AppRoutes.tsx): Quick Start,
// Status and the package routes work before setup.
// A data router provides the shared navigation blocker used by configuration forms.
const router = createBrowserRouter([{
  path: '*',
  element: <AppShell />,
}])

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  )
}
