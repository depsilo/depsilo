import { describe, expect, it } from 'vitest'
import type { CapabilityFact } from '../src/lib/adminApi.types'
import { capabilityCellWordKey, capabilityDataNoteKey, capabilityMatrix, capabilityState, capabilityValueKey, groupCapabilities, severityRows, severityTone } from '../src/admin/security/securityView'
import { filterRules, ruleEcosystemCounts, ruleSelector, specificityParts } from '../src/admin/security/rulesView'
import { actionMark, formatRemaining, pageNumber, quarantineView } from '../src/admin/quarantine/quarantineView'

function fact(overrides: Partial<CapabilityFact>): CapabilityFact {
  return { name: 'proxy_cache', ecosystem: 'npm', support: 'supported', mode: 'block', data_status: 'fresh', ...overrides } as CapabilityFact
}

describe('security severity readout', () => {
  it('keeps non-zero severities, most severe first, with unknown names after the fixed order', () => {
    expect(severityRows({ low: 2, critical: 1, medium: 0, future: 4, unknown: 3, high: 5 })).toEqual([
      { severity: 'critical', count: 1 },
      { severity: 'high', count: 5 },
      { severity: 'low', count: 2 },
      { severity: 'unknown', count: 3 },
      { severity: 'future', count: 4 },
    ])
    expect(severityRows(undefined)).toEqual([])
  })

  it('paints a severity the palette does not know as unknown', () => {
    expect(severityTone('critical')).toBe('critical')
    expect(severityTone('future')).toBe('unknown')
  })
})

describe('security capability panels', () => {
  it('marks a data problem for review before support or mode', () => {
    expect(capabilityState(fact({}))).toBe('on')
    expect(capabilityState(fact({ mode: 'off' }))).toBe('off')
    expect(capabilityState(fact({ support: 'unsupported' }))).toBe('off')
    expect(capabilityState(fact({ mode: 'off', data_status: 'error' }))).toBe('review')
    expect(capabilityState(fact({ data_status: 'stale' }))).toBe('review')
  })

  it('groups facts by capability in API order and counts on and review rows', () => {
    const groups = groupCapabilities([
      fact({ name: 'malicious_blocklist', ecosystem: 'npm' }),
      fact({ name: 'proxy_cache', ecosystem: 'npm' }),
      fact({ name: 'malicious_blocklist', ecosystem: 'pypi', data_status: 'error' }),
      fact({ name: 'malicious_blocklist', ecosystem: 'maven', mode: 'off' }),
    ])
    expect(groups.map(group => [group.name, group.facts.length, group.on, group.review])).toEqual([
      ['malicious_blocklist', 3, 1, 1],
      ['proxy_cache', 1, 1, 0],
    ])
  })

  it('translates known values, including a plain on mode, and leaves others raw', () => {
    expect(capabilityValueKey('on')).toBe('security.enabled')
    expect(capabilityValueKey('warn')).toBe('security.capabilityWarn')
    expect(capabilityValueKey('something_new')).toBeNull()
    expect(capabilityValueKey(undefined)).toBeNull()
  })
})

describe('package rules list', () => {
  const rules = [
    { ecosystem: 'npm', action: 'deny', package_name: 'left-pad', reason: 'Unpublished incident', version: '*' },
    { ecosystem: 'pypi', action: 'allow', package_name: 'requests', reason: 'Reviewed', version: '2.32.3' },
  ]

  it('filters by exact ecosystem and action and searches package, reason and version', () => {
    expect(filterRules(rules, { search: '', ecosystem: '', action: '' })).toHaveLength(2)
    expect(filterRules(rules, { search: '', ecosystem: 'npm', action: 'allow' })).toEqual([])
    expect(filterRules(rules, { search: '', ecosystem: 'npm,pypi', action: '' })).toHaveLength(2)
    expect(ruleEcosystemCounts(rules, { search: '', ecosystem: 'npm', action: '' })).toEqual([{ id: 'npm', count: 1 }, { id: 'pypi', count: 1 }])
    expect(ruleEcosystemCounts(rules, { search: '', ecosystem: '', action: 'allow' })).toEqual([{ id: 'pypi', count: 1 }])
    expect(filterRules(rules, { search: '  INCIDENT ', ecosystem: '', action: '' })).toEqual([rules[0]])
    expect(filterRules(rules, { search: '2.32', ecosystem: '', action: 'allow' })).toEqual([rules[1]])
  })

  it('spells selectors and ranking tuples the way the API does', () => {
    expect(ruleSelector(rules[1])).toBe('pypi/requests@2.32.3')
    expect(ruleSelector(null)).toBe('')
    expect(specificityParts({ priority: 0, ecosystem: 1, package: 2, version: 1, action: 1, id: 7 })).toEqual(['P0', 'E1', 'K2', 'V1', 'A1', '#7'])
    expect(specificityParts(3)).toEqual(['3'])
    expect(specificityParts(undefined)).toEqual([])
  })
})

describe('quarantine views', () => {
  it('marks held requests, tampering, warnings, allowances and revocations differently', () => {
    expect(actionMark('malware_blocked')).toBe('blocked')
    expect(actionMark('integrity_mismatch')).toBe('down')
    expect(actionMark('malware_warned')).toBe('slow')
    expect(actionMark('approved')).toBe('ok')
    expect(actionMark('approval_revoked')).toBe('standby')
  })

  it('reads page and view parameters defensively', () => {
    expect([pageNumber('3'), pageNumber(null), pageNumber('0'), pageNumber('-2'), pageNumber('2.5'), pageNumber('x')]).toEqual([3, 1, 1, 1, 1, 1])
    expect([quarantineView('approvals'), quarantineView('blocklist'), quarantineView('rules'), quarantineView(null)]).toEqual(['approvals', 'blocklist', 'events', 'events'])
  })

  it('counts an override down in hours and minutes, never below zero', () => {
    expect(formatRemaining(((23 * 60) + 59) * 60_000 + 59_000)).toBe('23h 59m')
    expect(formatRemaining(5 * 60_000)).toBe('5m')
    expect(formatRemaining(-1)).toBe('0m')
  })
})

describe('capability matrix', () => {
  it('lays facts out as ecosystem rows and capability columns, the snapshot apart', () => {
    const matrix = capabilityMatrix([
      fact({ name: 'malicious_blocklist', ecosystem: 'npm' }),
      fact({ name: 'malicious_blocklist', ecosystem: 'pypi', mode: 'off' }),
      fact({ name: 'minimum_release_age', ecosystem: 'pypi' }),
      fact({ name: 'policy_snapshot', ecosystem: undefined }),
    ])
    expect(matrix.columns.map(column => column.name)).toEqual(['malicious_blocklist', 'minimum_release_age'])
    expect(matrix.rows).toEqual(['npm', 'pypi'])
    expect(matrix.columns[0].on).toBe(1)
    expect(matrix.columns[1].byEcosystem.get('npm')).toBeUndefined()
    expect(matrix.snapshot?.name).toBe('policy_snapshot')
  })

  it('words a cell by support first, then mode, and notes only telling data states', () => {
    expect(capabilityCellWordKey(fact({ support: 'unsupported' }))).toBe('security.capabilityUnsupported')
    expect(capabilityCellWordKey(fact({ support: 'safety_disabled', mode: 'off' }))).toBe('security.capabilitySafetyDisabled')
    expect(capabilityCellWordKey(fact({ mode: 'off' }))).toBe('security.capabilityOff')
    expect(capabilityCellWordKey(fact({ mode: 'block' }))).toBe('security.capabilityBlock')
    expect(capabilityDataNoteKey(fact({ data_status: 'fresh' }))).toBeNull()
    expect(capabilityDataNoteKey(fact({ data_status: 'stale' }))).toBe('security.capabilityStale')
  })
})
