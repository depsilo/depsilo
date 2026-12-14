import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { useAppToast } from '@/components/Toast'
import { adminApi } from '@/lib/api'
import type { CacheCleanupResponse } from '@/lib/adminApi.types'
import { getApiError } from '@/lib/apiError'
import { readLocalStorage, writeLocalStorage } from '@/lib/storage'

import type { WarmupState } from './WarmupDialog'

const WARMUP_JOB_KEY = 'depsilo:last-warmup-job'

/**
 * The cache page's two maintenance flows, unchanged from before the restyle:
 * the planned LRU cleanup (a read-only preview whose plan id the cleanup
 * must name) and index warmup (a job remembered in this browser).
 */
export function useCacheMaintenance() {
  const queryClient = useQueryClient()
  const toast = useAppToast()

  const [cleanupOpen, setCleanupOpen] = useState(false)
  const [cleanupResult, setCleanupResult] = useState<CacheCleanupResponse | null>(null)
  const [cleanupSession, setCleanupSession] = useState(0)

  const cleanupPreview = useQuery({
    queryKey: ['admin', 'cache', 'cleanup-preview', cleanupSession],
    queryFn: ({ signal }) => adminApi.previewCacheCleanup({ page: 1, page_size: 8 }, { signal }),
    enabled: cleanupOpen,
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })

  const cleanup = useMutation({
    mutationFn: async () => {
      const planId = cleanupPreview.data?.data.plan_id
      // The confirm button is disabled without a plan; never fall back to a broad reclaim.
      if (!planId) throw new Error('cleanup preview has no plan')
      return (await adminApi.cleanupCache(planId)).data
    },
    onSuccess: (result) => {
      setCleanupResult(result)
      const outcome = result.outcome || (result.failed || result.skipped ? 'partial' : 'succeeded')
      if (outcome === 'succeeded' && !result.interrupted) {
        setCleanupOpen(false)
        toast.show({ tone: 'success', message: result.message })
      } else {
        toast.show({ tone: outcome === 'failed' ? 'danger' : 'warning', message: result.message })
      }
    },
    onSettled: () => {
      void queryClient.invalidateQueries({
        queryKey: ['admin', 'cache'],
        predicate: query => query.queryKey[2] !== 'cleanup-preview',
      })
    },
  })

  function openCleanup() { cleanup.reset(); setCleanupResult(null); setCleanupSession(value => value + 1); setCleanupOpen(true) }
  function closeCleanup() { if (cleanup.isPending) return; cleanup.reset(); setCleanupResult(null); setCleanupOpen(false) }
  function newCleanupPreview() { cleanup.reset(); setCleanupSession(value => value + 1) }

  const [warmupOpen, setWarmupOpen] = useState(false)
  const [cancelWarmupOpen, setCancelWarmupOpen] = useState(false)
  const [warmupEco, setWarmupEco] = useState('pypi')
  const [warmupText, setWarmupText] = useState('')
  const [warmupJobId, setWarmupJobId] = useState<string | null>(() => readLocalStorage(WARMUP_JOB_KEY))
  const [warmupState, setWarmupState] = useState<WarmupState>({ status: 'idle' })

  const warmupJob = useQuery({
    queryKey: ['admin', 'cache', 'warmup', warmupJobId],
    queryFn: ({ signal }) => adminApi.getWarmup(warmupJobId as string, { signal }),
    enabled: warmupOpen && warmupJobId !== null,
    refetchInterval: query => {
      if (query.state.error) return false
      const status = query.state.data?.data.status
      return status && ['succeeded', 'partial', 'failed', 'cancelled', 'interrupted'].includes(status) ? false : 1500
    },
    retry: false,
  })
  const cancelWarmup = useMutation({
    mutationFn: () => adminApi.cancelWarmup(warmupJobId as string),
    onSuccess: () => { setCancelWarmupOpen(false); void warmupJob.refetch() },
  })
  const retryWarmup = useMutation({
    mutationFn: () => adminApi.retryWarmup(warmupJobId as string),
    onSuccess: (response) => {
      const nextID = response.data?.job_id
      if (nextID) {
        setWarmupJobId(nextID)
        writeLocalStorage(WARMUP_JOB_KEY, nextID)
        setWarmupState({ status: 'accepted', count: response.data.packages || 0 })
      }
    },
  })

  async function startWarmup(packages: string[]) {
    setWarmupState({ status: 'submitting' })
    try {
      const res = await adminApi.warmupCache({ ecosystem: warmupEco, packages })
      setWarmupJobId(res.data?.job_id || null)
      if (res.data?.job_id) writeLocalStorage(WARMUP_JOB_KEY, res.data.job_id)
      setWarmupState({ status: 'accepted', count: res.data?.packages || packages.length })
    } catch (error) {
      setWarmupState({ status: 'failed', message: getApiError(error).message })
    }
  }

  return {
    cleanup: {
      open: cleanupOpen, result: cleanupResult, preview: cleanupPreview, mutation: cleanup,
      openDialog: openCleanup, close: closeCleanup, newPreview: newCleanupPreview,
      errorMessage: cleanup.isError ? getApiError(cleanup.error).message : null,
    },
    warmup: {
      open: warmupOpen, openDialog: () => { setWarmupOpen(true); setWarmupState({ status: 'idle' }) }, close: () => setWarmupOpen(false),
      ecosystem: warmupEco, setEcosystem: setWarmupEco, text: warmupText, setText: setWarmupText,
      state: warmupState, jobId: warmupJobId, job: warmupJob, start: startWarmup,
      cancel: cancelWarmup, retry: retryWarmup, cancelOpen: cancelWarmupOpen, setCancelOpen: setCancelWarmupOpen,
    },
  }
}
