import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router'

import { parseEcosystemList, parseTimeRange, resolveTimeWindow, serializeEcosystemList, writeTimeRange, type TimePreset, type TimeRangeValue } from '@/admin/listFilters'

/** What one log page accepts in its URL. Keep it a module constant. */
export interface LogListOptions {
  /** The preset the page opens on; it stays out of the URL. */
  defaultRange: TimePreset
  /** Result filter values besides "all". */
  results: readonly string[]
  allowEcosystem: (id: string) => boolean
  /** Cleans up a parameter that only this page has. */
  canonicalizeExtra?: (next: URLSearchParams) => void
}

/** Reads a positive whole number written in plain digits. */
export function parsePositiveInteger(value: string | null): number | null {
  if (value === null || !/^[1-9]\d*$/.test(value)) return null
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) ? parsed : null
}

function writeOptional(params: URLSearchParams, name: string, value: string | undefined) {
  if (value) params.set(name, value)
  else params.delete(name)
}

/**
 * The one URL form of a log list: trimmed, without defaults or values the
 * page cannot show. Parameters the list does not own are kept.
 */
export function canonicalizeLogParams(current: URLSearchParams, options: LogListOptions): URLSearchParams {
  const next = new URLSearchParams(current)
  writeOptional(next, 'package', current.get('package')?.trim())
  writeOptional(next, 'ecosystem', serializeEcosystemList(parseEcosystemList(current.get('ecosystem'), options.allowEcosystem)))
  const result = current.get('result')
  writeOptional(next, 'result', result !== null && options.results.includes(result) ? result : undefined)
  writeTimeRange(next, parseTimeRange(current, options.defaultRange), options.defaultRange)
  const page = parsePositiveInteger(current.get('page')) ?? 1
  writeOptional(next, 'page', page > 1 ? String(page) : undefined)
  options.canonicalizeExtra?.(next)
  return next
}

/**
 * The filters and page of a log list, kept in the URL so that a view can be
 * reloaded, shared, and left with Back. Every edit is a history entry; only
 * the canonical rewrite of a URL replaces the entry it corrects.
 */
export function useLogListParams(options: LogListOptions) {
  const { defaultRange } = options
  const [searchParams, setSearchParams] = useSearchParams()
  const serialized = searchParams.toString()
  const params = canonicalizeLogParams(searchParams, options)
  const serializedCanonical = params.toString()
  // The newest parameters, ahead of the render: a second edit made before the
  // router commits the first one must build on it.
  const latest = useRef(params)
  const appliedPackage = params.get('package') ?? ''
  const ecosystems = parseEcosystemList(params.get('ecosystem'), options.allowEcosystem)
  const result = params.get('result') ?? 'all'
  const timeRange = parseTimeRange(params, defaultRange)
  const page = parsePositiveInteger(params.get('page')) ?? 1
  // Presets count back from this moment; refreshing moves it to now.
  const [anchor, setAnchor] = useState(() => Date.now())
  const [search, setSearch] = useState(appliedPackage)

  useEffect(() => {
    const next = new URLSearchParams(serializedCanonical)
    latest.current = next
    if (serialized !== serializedCanonical) setSearchParams(next, { replace: true })
  }, [serializedCanonical, serialized, setSearchParams])

  useEffect(() => {
    setSearch(appliedPackage)
  }, [appliedPackage])

  /** Writes parameters that leave the page number alone. */
  function write(mutator: (next: URLSearchParams) => void) {
    const next = new URLSearchParams(latest.current)
    mutator(next)
    latest.current = next
    setSearchParams(next)
  }

  /** Writes a filter; the matching rows start again at page one. */
  function writeFilter(mutator: (next: URLSearchParams) => void) {
    write((next) => {
      mutator(next)
      next.delete('page')
    })
  }

  return {
    /** The canonical parameters, for the ones only this page has. */
    params,
    applied: { package: appliedPackage, ecosystems, result, timeRange, page },
    timeWindow: resolveTimeWindow(timeRange, anchor),
    hasFilters: Boolean(appliedPackage || ecosystems.length > 0 || result !== 'all' || timeRange.preset !== defaultRange),
    /** The text in the search field, applied by `applySearch`. */
    search,
    setSearch,
    write,
    applySearch: () => writeFilter(next => writeOptional(next, 'package', search.trim())),
    setEcosystems: (ids: string[]) => writeFilter(next => writeOptional(next, 'ecosystem', serializeEcosystemList(ids))),
    setResult: (value: string) => writeFilter(next => writeOptional(next, 'result', value === 'all' ? undefined : value)),
    setTimeRange: (value: TimeRangeValue) => {
      setAnchor(Date.now())
      writeFilter(next => writeTimeRange(next, value, defaultRange))
    },
    setPage: (nextPage: number) => write(next => writeOptional(next, 'page', nextPage > 1 ? String(nextPage) : undefined)),
    clear: () => {
      setSearch('')
      writeFilter((next) => {
        next.delete('package')
        next.delete('ecosystem')
        next.delete('result')
        writeTimeRange(next, { preset: defaultRange }, defaultRange)
      })
    },
    /** A relative window moves to now (a new query); a fixed one refetches. */
    refresh: (refetch: () => unknown) => {
      if (timeRange.preset !== 'custom' && timeRange.preset !== 'all') setAnchor(Date.now())
      else void refetch()
    },
  }
}
