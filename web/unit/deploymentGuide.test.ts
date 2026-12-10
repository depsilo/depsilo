import { describe, expect, it } from 'vitest'

import { PUBLIC_ACCESS_SECTION, deploymentGuideUrl } from '../src/lib/deploymentGuide'

const guide = (ref: string) => `https://github.com/depsilo/depsilo/blob/${ref}/docs/deployment.md#${PUBLIC_ACCESS_SECTION}`

describe('deploymentGuideUrl', () => {
  it.each([
    ['0.16.0', 'v0.16.0'],
    ['v0.16.0', 'v0.16.0'],
    ['0.16.0-rc.1', 'v0.16.0-rc.1'],
    ['0.16.0+docker.2', 'v0.16.0'],
  ])('links release %s to its tag', (version, tag) => {
    expect(deploymentGuideUrl(version, PUBLIC_ACCESS_SECTION)).toBe(guide(tag))
  })

  it.each([
    ['0.15.0-26-g43ca7fe'],
    ['0.16.0-dirty'],
    ['dev'],
    ['unknown'],
    [''],
    [undefined],
    [null],
  ])('links development build %s to master', version => {
    expect(deploymentGuideUrl(version, PUBLIC_ACCESS_SECTION)).toBe(guide('master'))
  })
})
