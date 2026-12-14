import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQueryClient } from '@tanstack/react-query'

import { useAppToast } from '@/components/Toast'
import { adminApi } from '@/lib/api'
import { upstreamStatus } from '@/lib/upstreamStatus'
import type { AdminUpstreamListResponse } from '@/lib/adminApi.types'

import type { CheckRecord } from './CheckResults'
import type { RuntimeCheckOutcome, UpstreamRuntimeModel } from './runtimeModel'
import { upstreamErrorMessage } from './upstreamForm'

interface BulkCheckSummary {
  healthy: number
  degraded: number
  failed: number
  requestFailed: number
}

/**
 * Manual Upstream checks (one row, or all with four workers): the progress,
 * the per-row request failures, the bulk summary and the check records the
 * results sheet lists. Results reconcile into the list query through the
 * runtime model, so a stale list read never overwrites a newer check.
 */
export function useUpstreamChecks(runtimeModel: UpstreamRuntimeModel) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const toast = useAppToast()
  const cancelListRead = () => queryClient.cancelQueries({ queryKey: ['admin', 'upstreams'], exact: true })
  const [checking, setChecking] = useState(false)
  const [checkingIds, setCheckingIds] = useState<ReadonlySet<number>>(() => new Set())
  const [checkProgress, setCheckProgress] = useState({ completed: 0, total: 0 })
  const [checkFailures, setCheckFailures] = useState<ReadonlySet<number>>(() => new Set())
  const [bulkCheckSummary, setBulkCheckSummary] = useState<BulkCheckSummary | null>(null)
  const [checkRecords, setCheckRecords] = useState<CheckRecord[]>([])
  const [resultsOpen, setResultsOpen] = useState(false)


  function removeCheckFailure(id: number) {
    setCheckRecords(current => current.filter(record => record.upstream.id !== id))
    setCheckFailures((current) => {
      if (!current.has(id)) return current
      const next = new Set(current)
      next.delete(id)
      return next
    })
  }

  function rememberChecks(outcomes: RuntimeCheckOutcome[]) {
    const latest = queryClient.getQueryData<AdminUpstreamListResponse>(['admin', 'upstreams'])
    const reconciliation = runtimeModel.applyChecks(latest, outcomes)
    if (reconciliation.data) queryClient.setQueryData(['admin', 'upstreams'], reconciliation.data)
    const receivedAt = new Date().toISOString()
    const records: CheckRecord[] = reconciliation.accepted.map(result => ({ upstream: result.upstream, result, receivedAt }))
    for (const failure of reconciliation.failures) {
      const upstream = latest?.items.find(item => item.id === failure.upstreamId)
      if (upstream) records.push({ upstream, receivedAt, requestError: upstreamErrorMessage(failure.reason, t) })
    }
    if (records.length) {
      setCheckRecords(current => {
        const next = new Map(current.map(record => [record.upstream.id, record]))
        for (const record of records) next.set(record.upstream.id, record)
        return [...next.values()]
      })
    }
    return reconciliation
  }

  async function checkAll() {
    if (checking || checkingIds.size > 0 || (queryClient.getQueryData<AdminUpstreamListResponse>(['admin', 'upstreams'])?.items ?? []).length === 0) return
    setChecking(true)
    setBulkCheckSummary(null)
    setCheckFailures(new Set())
    setCheckRecords([])
    const allUpstreams = queryClient.getQueryData<AdminUpstreamListResponse>(['admin', 'upstreams'])?.items ?? []
    setCheckProgress({ completed: 0, total: allUpstreams.length })
    try {
      await cancelListRead()
      const batch = allUpstreams.map((upstream) => ({
        upstream,
        ticket: runtimeModel.beginCheck(upstream),
      }))
      const outcomes: RuntimeCheckOutcome[] = new Array(batch.length)
      let cursor = 0
      const workerCount = Math.min(4, batch.length)
      const workers = Array.from({ length: workerCount }, async () => {
        while (cursor < batch.length) {
          const index = cursor
          cursor += 1
          const { upstream, ticket } = batch[index]
          try {
            const { data: result } = await adminApi.checkUpstream(upstream.id)
            outcomes[index] = {
              status: 'fulfilled',
              ticket,
              result,
            }
          } catch (reason) {
            outcomes[index] = { status: 'rejected', ticket, reason }
          } finally {
            rememberChecks([outcomes[index]])
            setCheckProgress((current) => ({
              ...current,
              completed: current.completed + 1,
            }))
          }
        }
      })
      await Promise.all(workers)
      const latest = queryClient.getQueryData<AdminUpstreamListResponse>(['admin', 'upstreams'])
      const reconciliation = runtimeModel.applyChecks(latest, outcomes)
      if (reconciliation.data) {
        queryClient.setQueryData<AdminUpstreamListResponse>(['admin', 'upstreams'], reconciliation.data)
      }
      const accepted = reconciliation.accepted
      const failedIDs = new Set(reconciliation.failures.map(failure => failure.upstreamId))
      setCheckFailures(failedIDs)
      const summary: BulkCheckSummary = {
        healthy: accepted.filter(result => upstreamStatus(result.upstream) === 'healthy').length,
        degraded: accepted.filter(result => upstreamStatus(result.upstream) === 'degraded').length,
        failed: accepted.filter(result => upstreamStatus(result.upstream) === 'failed').length,
        requestFailed: failedIDs.size,
      }
      setBulkCheckSummary(summary)
      void queryClient.invalidateQueries({ queryKey: ['admin', 'upstreams', 'latencies', '24h'] })
    } finally {
      setChecking(false)
    }
  }

  async function checkOne(id: number) {
    if (checking || checkingIds.has(id)) return
    const current = queryClient.getQueryData<AdminUpstreamListResponse>(['admin', 'upstreams'])
    const upstream = current?.items.find((item) => item.id === id)
    if (!upstream) return
    const ticket = runtimeModel.beginCheck(upstream)
    setBulkCheckSummary(null)
    removeCheckFailure(id)
    setCheckingIds((current) => new Set(current).add(id))
    try {
      await cancelListRead()
      const { data: result } = await adminApi.checkUpstream(id)
      const reconciliation = rememberChecks([{ status: 'fulfilled', ticket, result }])
      const acceptedResult = reconciliation.accepted[0]
      if (!acceptedResult || !reconciliation.data) return
      queryClient.setQueryData<AdminUpstreamListResponse>(['admin', 'upstreams'], reconciliation.data)
      void queryClient.invalidateQueries({ queryKey: ['admin', 'upstreams', 'latencies', '24h'] })
      const probe = acceptedResult.check
      toast.show({
        tone: probe.healthy ? 'success' : 'warning',
        message: probe.healthy
          ? t('upstreams.checkHealthy', { name: upstream.name, latency: probe.latency_ms })
          : t('upstreams.checkUnhealthy', { name: upstream.name, reason: probe.error || t('upstreams.checkReasonUnavailable') }),
      })
    } catch (checkError) {
      const reconciliation = rememberChecks([{
        status: 'rejected',
        ticket,
        reason: checkError,
      }])
      if (reconciliation.failures.length === 0) return
      setCheckFailures((current) => new Set(current).add(id))
      toast.show({
        tone: 'danger',
        message: t('upstreams.checkFailed', {
          name: upstream.name,
          reason: upstreamErrorMessage(checkError, t),
        }),
      })
    } finally {
      setCheckingIds((current) => {
        const next = new Set(current)
        next.delete(id)
        return next
      })
    }
  }

  const bulkCheckMessage = bulkCheckSummary
    ? bulkCheckSummary.requestFailed > 0
      ? t('upstreams.checkAllResultWithFailures', {
          healthy: bulkCheckSummary.healthy,
          degraded: bulkCheckSummary.degraded,
          failed: bulkCheckSummary.failed,
          requestFailed: bulkCheckSummary.requestFailed,
        })
      : t('upstreams.checkAllResult', {
          healthy: bulkCheckSummary.healthy,
          degraded: bulkCheckSummary.degraded,
          failed: bulkCheckSummary.failed,
        })
    : ''
  return {
    checking, checkingIds, checkProgress, checkFailures, bulkCheckSummary, setBulkCheckSummary,
    checkRecords, resultsOpen, setResultsOpen, bulkCheckMessage, removeCheckFailure, checkAll, checkOne,
  }
}
