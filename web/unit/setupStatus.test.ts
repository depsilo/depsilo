import type { AxiosAdapter } from 'axios'
import { afterAll, describe, expect, it } from 'vitest'
import api, { setupApi } from '../src/lib/api'

const originalAdapter = api.defaults.adapter

afterAll(() => {
  api.defaults.adapter = originalAdapter
})

async function decode(body: unknown) {
  const adapter: AxiosAdapter = async config => ({
    data: body, status: 200, statusText: 'OK', headers: {}, config,
  })
  api.defaults.adapter = adapter
  return setupApi.getStatus()
}

const pending = {
  needs_setup: true, token_required: true, listen_port: 23333,
  token_command: 'depsilo setup token', config_exists: false,
}

describe('setup status decoding', () => {
  it('reads the listening port, the existing-configuration flag and the automatic cache size', async () => {
    expect(await decode({
      needs_setup: true, token_required: true, listen_port: 24646,
      token_command: 'depsilo setup token --port 24646 --host ::1', config_exists: true,
      cache_automatic_size_gb: 120,
    })).toEqual({
      kind: 'setup-required', tokenRequired: true, listenPort: 24646,
      tokenCommand: 'depsilo setup token --port 24646 --host ::1', configExists: true,
      cacheAutomaticSizeGB: 120,
    })
    expect(await decode({ ...pending, cache_automatic_size_gb: -1 })).toMatchObject({ cacheAutomaticSizeGB: null })
    expect(await decode(pending)).toMatchObject({ cacheAutomaticSizeGB: null })
    expect(await decode({ needs_setup: false, token_required: false, listen_port: 24646 }))
      .toEqual({ kind: 'configured' })
  })

  it('rejects a pending setup without a listening port that can be one', async () => {
    // The value starts the port field, which setup writes to config.toml.
    for (const port of [undefined, 0, -1, 65536, 70000, 23333.5, '23333', null, true, Number.NaN]) {
      await expect(decode({ ...pending, listen_port: port }), String(port)).rejects.toThrow('Invalid setup status response')
    }
    for (const port of [1, 65535]) {
      expect(await decode({ ...pending, listen_port: port }), String(port)).toMatchObject({ listenPort: port })
    }
  })

  it('accepts only a token command that is one', async () => {
    for (const command of [undefined, 1, null, {}, '', 'rm -rf /', 'depsilo setup tokens', 'depsilo setup token\nrm -rf /',
      `depsilo setup token --host ${'x'.repeat(300)}`]) {
      await expect(decode({ ...pending, token_command: command }), String(command)).rejects.toThrow('Invalid setup status response')
    }
    for (const command of ['depsilo setup token', "depsilo setup token --host '::1%$(id)'"]) {
      expect(await decode({ ...pending, token_command: command }), command).toMatchObject({ tokenCommand: command })
    }
  })

  it('requires a boolean existing-configuration flag', async () => {
    for (const flag of [undefined, 'true', 1, null, {}]) {
      await expect(decode({ ...pending, config_exists: flag }), String(flag)).rejects.toThrow('Invalid setup status response')
    }
    expect(await decode({ ...pending, config_exists: false })).toMatchObject({ configExists: false })
  })

  it('rejects a response without the two required fields', async () => {
    await expect(decode({ needs_setup: true })).rejects.toThrow('Invalid setup status response')
    await expect(decode([])).rejects.toThrow('Invalid setup status response')
  })
})
