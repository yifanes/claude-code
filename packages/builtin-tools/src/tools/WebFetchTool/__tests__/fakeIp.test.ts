import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  mock,
  test,
} from 'bun:test'
import { logMock } from '../../../../../../tests/mocks/log'
import { setupAxiosMock } from '../../../../../../tests/mocks/axios'

type MockAxiosResponse = {
  data: unknown
  headers: Record<string, unknown>
  status: number
  statusText: string
}

type LookupRecord = { address: string; family: 4 | 6 }

// `lookup` is reassigned per test; the module mock reads the current value.
let lookupImpl: (hostname: string) => Promise<LookupRecord[]>
let getImpl: (
  url: string,
  config?: Record<string, unknown>,
) => Promise<MockAxiosResponse>
const getCalls: Array<{ url: string; config?: Record<string, unknown> }> = []

const axiosHandle = setupAxiosMock()
axiosHandle.stubs.get = (url: string, config?: Record<string, unknown>) => {
  getCalls.push({ url, config })
  return getImpl(url, config)
}
axiosHandle.stubs.isAxiosError = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  (error as { isAxiosError?: unknown }).isAxiosError === true

mock.module('node:dns/promises', () => ({
  lookup: (hostname: string) => lookupImpl(hostname),
}))

mock.module('src/services/analytics/index.js', () => ({
  logEvent: () => {},
}))

mock.module('src/services/api/claude.js', () => ({
  queryHaiku: async () => ({ message: { content: [] } }),
}))

mock.module('src/utils/http.js', () => ({
  getWebFetchUserAgent: () => 'TestAgent/1.0',
}))

mock.module('src/utils/log.ts', logMock)

mock.module('src/utils/mcpOutputStorage.js', () => ({
  isBinaryContentType: () => false,
  persistBinaryContent: async () => ({ filepath: '/tmp/x', size: 0 }),
}))

mock.module('src/utils/settings/settings.js', () => ({
  getInitialSettings: () => ({}),
  getSettings_DEPRECATED: () => ({ skipWebFetchPreflight: true }),
}))

const FAKE_IP = '198.18.0.18'
const REAL_IP = '140.82.113.3'
const DOH_HOSTS = ['223.5.5.5', '1.12.12.12', '1.1.1.1']

function dohResponse(addresses: string[], type = 1) {
  return {
    data: {
      Status: 0,
      Answer: addresses.map(data => ({ type, data })),
    },
    headers: {},
    status: 200,
    statusText: 'OK',
  }
}

function htmlResponse() {
  return {
    data: new TextEncoder().encode('<html><body>ok</body></html>').buffer,
    headers: { 'content-type': 'text/html' },
    status: 200,
    statusText: 'OK',
  }
}

function isDohUrl(url: string): boolean {
  return DOH_HOSTS.some(host => url.includes(host))
}

beforeEach(() => {
  getCalls.length = 0
  lookupImpl = async () => [{ address: FAKE_IP, family: 4 }]
  getImpl = async url =>
    isDohUrl(url) ? dohResponse([REAL_IP]) : htmlResponse()
})

beforeAll(() => {
  axiosHandle.useStubs = true
})

afterAll(() => {
  axiosHandle.useStubs = false
})

describe('isFakeIpAddress', () => {
  test('recognises the IPv4 fake-ip range 198.18.0.0/15', async () => {
    const { isFakeIpAddress } = await import('../utils')
    expect(isFakeIpAddress('198.18.0.1')).toBe(true)
    expect(isFakeIpAddress('198.19.255.255')).toBe(true)
    expect(isFakeIpAddress('198.20.0.1')).toBe(false)
    expect(isFakeIpAddress('198.17.255.255')).toBe(false)
  })

  test('recognises the IPv6 fake-ip range 2001:2::/48', async () => {
    const { isFakeIpAddress } = await import('../utils')
    expect(isFakeIpAddress('2001:2::1')).toBe(true)
    expect(isFakeIpAddress('2001:2:0:ffff::1')).toBe(true)
    expect(isFakeIpAddress('2001:2:1::1')).toBe(false)
    expect(isFakeIpAddress('2001:db8::1')).toBe(false)
  })

  test('does not flag ordinary public addresses', async () => {
    const { isFakeIpAddress } = await import('../utils')
    expect(isFakeIpAddress(REAL_IP)).toBe(false)
    expect(isFakeIpAddress('2606:4700::6810:84e5')).toBe(false)
    expect(isFakeIpAddress('::1')).toBe(false)
  })
})

describe('getWithPermittedRedirects under a fake-ip proxy', () => {
  test('validates the hostname over DoH and connects via the placeholder IP', async () => {
    const { getWithPermittedRedirects } = await import('../utils')
    const result = await getWithPermittedRedirects(
      'https://github.com/page',
      new AbortController().signal,
      () => false,
    )

    expect('type' in result).toBe(false)
    if (!('type' in result)) {
      expect(
        new TextDecoder().decode(new Uint8Array(result.data as ArrayBuffer)),
      ).toContain('ok')
    }

    const dohCalls = getCalls.filter(c => isDohUrl(c.url))
    expect(dohCalls.length).toBeGreaterThan(0)
    expect(dohCalls[0]!.config?.params).toMatchObject({ name: 'github.com' })

    const fetchCall = getCalls.find(c => !isDohUrl(c.url))!
    expect(fetchCall.url).toBe('https://github.com/page')
    // Must connect to the fake IP so the proxy can map it back to the hostname.
    const lookup = fetchCall.config?.lookup as (
      h: string,
      o: object,
      cb: Function,
    ) => void
    lookup('github.com', {}, (err: Error | null, address: string) => {
      expect(err).toBeNull()
      expect(address).toBe(FAKE_IP)
    })
  })

  test('blocks a hostname whose real address is private even though DNS returned a fake IP', async () => {
    lookupImpl = async () => [{ address: FAKE_IP, family: 4 }]
    getImpl = async url =>
      isDohUrl(url) ? dohResponse(['127.0.0.1']) : htmlResponse()

    const { getWithPermittedRedirects } = await import('../utils')
    await expect(
      getWithPermittedRedirects(
        'https://127.0.0.1.nip.io/admin',
        new AbortController().signal,
        () => false,
      ),
    ).rejects.toThrow(/SSRF blocked.*127\.0\.0\.1/)

    expect(getCalls.some(c => !isDohUrl(c.url))).toBe(false)
  })

  test('blocks when DoH reports a private IPv6 address', async () => {
    getImpl = async (url, config) => {
      if (!isDohUrl(url)) return htmlResponse()
      const type = (config?.params as { type?: string } | undefined)?.type
      return type === 'AAAA' ? dohResponse(['fd00::1'], 28) : dohResponse([])
    }

    const { getWithPermittedRedirects } = await import('../utils')
    await expect(
      getWithPermittedRedirects(
        'https://example.com/page',
        new AbortController().signal,
        () => false,
      ),
    ).rejects.toThrow(/SSRF blocked.*fd00::1/)
  })

  test('fails open when every DoH resolver is unreachable', async () => {
    getImpl = async url => {
      if (isDohUrl(url)) throw new Error('ECONNREFUSED')
      return htmlResponse()
    }

    const { getWithPermittedRedirects } = await import('../utils')
    const result = await getWithPermittedRedirects(
      'https://github.com/page',
      new AbortController().signal,
      () => false,
    )
    expect('type' in result).toBe(false)
    // 3 endpoints × (A + AAAA)
    expect(getCalls.filter(c => isDohUrl(c.url)).length).toBe(6)
    expect(getCalls.some(c => !isDohUrl(c.url))).toBe(true)
  })

  test('rejects when DoH returns no records', async () => {
    getImpl = async url => (isDohUrl(url) ? dohResponse([]) : htmlResponse())

    const { getWithPermittedRedirects } = await import('../utils')
    await expect(
      getWithPermittedRedirects(
        'https://does-not-exist.invalid/',
        new AbortController().signal,
        () => false,
      ),
    ).rejects.toThrow(/no addresses/)
    expect(getCalls.some(c => !isDohUrl(c.url))).toBe(false)
  })

  test('a hostname that resolves to a mix of real and placeholder addresses is not treated as fake-ip', async () => {
    lookupImpl = async () => [
      { address: REAL_IP, family: 4 },
      { address: FAKE_IP, family: 4 },
    ]

    const { getWithPermittedRedirects } = await import('../utils')
    // The placeholder is in a reserved range, so the ordinary path rejects it.
    await expect(
      getWithPermittedRedirects(
        'https://example.com/page',
        new AbortController().signal,
        () => false,
      ),
    ).rejects.toThrow(/SSRF blocked/)
    expect(getCalls.some(c => isDohUrl(c.url))).toBe(false)
  })
})
