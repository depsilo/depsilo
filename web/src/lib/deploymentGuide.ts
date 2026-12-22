import { providedBuildValue } from './buildVersion'

const REPOSITORY = 'https://github.com/depsilo/depsilo'

/** The deployment guide's section on instances that the internet can reach. */
export const PUBLIC_ACCESS_SECTION = 'instances-reachable-from-the-internet'

/** The deployment guide's section on serving HTTPS from certificate files. */
export const HTTPS_SECTION = 'https-from-certificate-files'

/**
 * The tag of the release a version names, such as `v0.16.0`, or undefined for
 * a development build. Build metadata is not part of a tag.
 */
function releaseTag(version?: string | null): string | undefined {
  const value = providedBuildValue(version)
  if (!value || value.endsWith('-dirty') || /-\d+-g[a-f\d]{7,40}$/i.test(value)) return undefined
  const release = value.match(/^v?(\d+\.\d+\.\d+(?:-[\da-z.-]+)?)(?:\+[\da-z.-]+)?$/i)?.[1]
  return release ? `v${release}` : undefined
}

/**
 * A section of the deployment guide as the running release documents it: at
 * the release's tag, or on master for a development build.
 */
export function deploymentGuideUrl(version: string | null | undefined, section: string): string {
  return `${REPOSITORY}/blob/${releaseTag(version) ?? 'master'}/docs/deployment.md#${section}`
}
