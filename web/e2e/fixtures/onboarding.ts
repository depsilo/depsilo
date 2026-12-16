import type { Page, Request } from '@playwright/test'

import type { AdminUpstream, OnboardingDeliveryEvent, OnboardingEvent, OnboardingStatusResponse } from '../../src/lib/adminApi.types'

// Builders for the onboarding status the first-client check polls
// (GET /api/v1/admin/onboarding/status) and the Upstreams it warns about.

export const onboardingStartedAt = '2026-08-20T10:00:00Z'
export const ONBOARDING_SESSION_KEY = 'depsilo.admin.onboarding-session.v2'

export function requestEvent(id: number, outcome: string, statusCode = 200, overrides: Partial<OnboardingEvent> = {}): OnboardingEvent {
  return { id, request_id: `request-${id}`, action: 'download', ecosystem: 'pypi', package_name: 'six', version: '1.17.0', outcome,
    status_code: statusCode, created_at: '2026-08-20T10:00:01Z', ...overrides }
}

export function delivery(id: number, outcome: string, overrides: Partial<OnboardingDeliveryEvent> = {}): OnboardingDeliveryEvent {
  return { ...requestEvent(id, outcome), request_id: `request-${id}`, cache_key: 'pypi/six-1.17.0.whl', method: 'GET', dependency_kind: 'artifact',
    delivery_result: 'completed', bytes_sent: 11050, successful_artifact_download: true, ...overrides }
}

/** A metadata delivery: a related request that proves no download. */
export function metadataDelivery(id: number, outcome: string, overrides: Partial<OnboardingDeliveryEvent> = {}): OnboardingDeliveryEvent {
  return delivery(id, outcome, { version: '', cache_key: 'pypi/simple/six/index.html', dependency_kind: 'metadata',
    successful_artifact_download: false, ...overrides })
}

export function onboardingResponse(overrides: Partial<OnboardingStatusResponse> = {}): OnboardingStatusResponse {
  return { status: 'completed', started_at: onboardingStartedAt, next_after_id: 10, events: [], has_more: false,
    next_delivery_after_id: 'delivery-baseline', delivery_events: [], deliveries_has_more: false, ...overrides }
}

/** The first read of an observation (its baseline) carries no cursor. */
export function isBaseline(request: Request) {
  return !new URL(request.url()).searchParams.has('after_id')
}

export function failingUpstream(id: number, ecosystem: string, name: string): AdminUpstream {
  return { id, adapter_type: ecosystem, name, url: 'https://packages.example.test', proxy: '', priority: 1,
    probe_mode: 'active', probe_interval: '1m', via: '', healthy: false, avg_latency_ms: 0, success_rate: 0,
    last_checked_at: null, has_observations: false, runtime_sample_count: 0, worker_running: true,
    proxy_source: '', last_failure: null, repos: [], forward_credentials: false, builtin: false, official: false,
    in_use: true, created_at: onboardingStartedAt, updated_at: onboardingStartedAt }
}

/** The observation this tab keeps for a reload. */
export function storedObservation(page: Page) {
  return page.evaluate(key => JSON.parse(sessionStorage.getItem(key) ?? '{}') as Record<string, unknown>, ONBOARDING_SESSION_KEY)
}

/** Collects the PUT /admin/onboarding statuses and answers like the server. */
export function onboardingWrites() {
  const writes: string[] = []
  return {
    writes,
    respond: (request: Request) => {
      const { status } = request.postDataJSON() as { status: string }
      writes.push(status)
      return { status }
    },
  }
}
