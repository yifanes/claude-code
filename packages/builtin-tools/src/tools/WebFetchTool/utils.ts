import { lookup as dnsLookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import axios, {
  type AddressFamily,
  type AxiosResponse,
  type LookupAddress as AxiosLookupAddress,
} from 'axios'
import { LRUCache } from 'lru-cache'
import {
  type AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
  logEvent,
} from 'src/services/analytics/index.js'
import { queryHaiku } from 'src/services/api/claude.js'
import { AbortError } from 'src/utils/errors.js'
import { getWebFetchUserAgent } from 'src/utils/http.js'
import { logError } from 'src/utils/log.js'
import {
  isBinaryContentType,
  persistBinaryContent,
} from 'src/utils/mcpOutputStorage.js'
import { getSettings_DEPRECATED } from 'src/utils/settings/settings.js'
import { asSystemPrompt } from 'src/utils/systemPromptType.js'
import { isPreapprovedHost } from './preapproved.js'
import { makeSecondaryModelPrompt } from './prompt.js'

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata',
])

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number)
  if (
    parts.length !== 4 ||
    parts.some(p => !Number.isInteger(p) || p < 0 || p > 255)
  ) {
    return true
  }
  const [a, b, c] = parts as [number, number, number, number]
  if (a === 0) return true // 0.0.0.0/8
  if (a === 10) return true // 10.0.0.0/8 (RFC1918)
  if (a === 100 && b >= 64 && b <= 127) return true // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true // 169.254.0.0/16 (link-local / cloud IMDS)
  if (a === 172 && b >= 16 && b <= 31) return true // 172.16.0.0/12 (RFC1918)
  if (a === 192 && b === 0 && c === 0) return true // 192.0.0.0/24 (IETF protocol)
  if (a === 192 && b === 0 && c === 2) return true // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 88 && c === 99) return true // 192.88.99.0/24 (6to4 relay anycast)
  if (a === 192 && b === 168) return true // 192.168.0.0/16 (RFC1918)
  if (a === 198 && (b === 18 || b === 19)) return true // 198.18.0.0/15 (benchmark)
  if (a === 198 && b === 51 && c === 100) return true // 198.51.100.0/24 (TEST-NET-2)
  if (a === 203 && b === 0 && c === 113) return true // 203.0.113.0/24 (TEST-NET-3)
  if (a >= 224) return true // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved
  return false
}

function expandIpv6Groups(addr: string): number[] | null {
  let working = addr
  let tailHextets: number[] = []
  if (working.includes('.')) {
    const lastColon = working.lastIndexOf(':')
    if (lastColon === -1) return null
    const v4 = working.slice(lastColon + 1)
    working = working.slice(0, lastColon)
    const octets = v4.split('.').map(Number)
    if (
      octets.length !== 4 ||
      octets.some(n => !Number.isInteger(n) || n < 0 || n > 255)
    ) {
      return null
    }
    tailHextets = [
      (octets[0]! << 8) | octets[1]!,
      (octets[2]! << 8) | octets[3]!,
    ]
  }

  const dbl = working.indexOf('::')
  if (dbl !== -1 && working.indexOf('::', dbl + 2) !== -1) {
    return null
  }
  let head: string[]
  let tail: string[]
  if (dbl === -1) {
    head = working.split(':')
    tail = []
  } else {
    const headStr = working.slice(0, dbl)
    const tailStr = working.slice(dbl + 2)
    head = headStr === '' ? [] : headStr.split(':')
    tail = tailStr === '' ? [] : tailStr.split(':')
  }

  const target = 8 - tailHextets.length
  const fill = target - head.length - tail.length
  if (fill < 0) return null

  const hex = [...head, ...new Array<string>(fill).fill('0'), ...tail]
  const nums = hex.map(h => parseInt(h, 16))
  if (nums.some(n => Number.isNaN(n) || n < 0 || n > 0xffff)) {
    return null
  }
  nums.push(...tailHextets)
  return nums.length === 8 ? nums : null
}

function hextetsToIpv4(hi: number, lo: number): string {
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = rawIp
    .trim()
    .replace(/^\[|\]$/g, '')
    .split('%')[0]!
    .toLowerCase()
  const family = isIP(ip)
  if (family === 4) {
    return isPrivateOrReservedIpv4(ip)
  }
  if (family === 6) {
    const g = expandIpv6Groups(ip)
    if (!g) return true
    const [g0, g1, g2, g3, g4, g5, g6, g7] = g as [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ]
    // ::/96 (includes :: unspecified, ::1 loopback, and deprecated IPv4-compatible ::a.b.c.d)
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
      return true
    }
    // ::ffff:0:0/96 (IPv4-mapped IPv6, in any compressed or expanded form)
    if (
      g0 === 0 &&
      g1 === 0 &&
      g2 === 0 &&
      g3 === 0 &&
      g4 === 0 &&
      g5 === 0xffff
    ) {
      return isPrivateOrReservedIpv4(hextetsToIpv4(g6, g7))
    }
    // ::ffff:0:0:0/96 (IPv4-translated SIIT)
    if (
      g0 === 0 &&
      g1 === 0 &&
      g2 === 0 &&
      g3 === 0 &&
      g4 === 0xffff &&
      g5 === 0
    ) {
      return isPrivateOrReservedIpv4(hextetsToIpv4(g6, g7))
    }
    // 64:ff9b::/96 (NAT64 well-known prefix)
    if (
      g0 === 0x0064 &&
      g1 === 0xff9b &&
      g2 === 0 &&
      g3 === 0 &&
      g4 === 0 &&
      g5 === 0
    ) {
      return isPrivateOrReservedIpv4(hextetsToIpv4(g6, g7))
    }
    // 64:ff9b:1::/48 (NAT64 local-use)
    if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0x0001) return true
    // 100::/64 (Discard-Only)
    if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return true
    // 2001::/23 (IETF protocol assignments incl. Teredo 2001::/32 & benchmarking)
    if (g0 === 0x2001 && (g1 & 0xfe00) === 0) return true
    // 2001:db8::/32 (Documentation)
    if (g0 === 0x2001 && g1 === 0x0db8) return true
    // 2002::/16 (6to4 — embeds IPv4 in g1:g2, deprecated by RFC 7526)
    if (g0 === 0x2002) return true
    // fc00::/7 (ULA), fe80::/10 (link-local), fec0::/10 (site-local), ff00::/8 (multicast)
    if ((g0 & 0xfe00) === 0xfc00) return true
    if ((g0 & 0xffc0) === 0xfe80) return true
    if ((g0 & 0xffc0) === 0xfec0) return true
    if ((g0 & 0xff00) === 0xff00) return true
    return false
  }
  return false
}

function isBlockedHostname(hostname: string): boolean {
  const normalized = hostname
    .trim()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
    .toLowerCase()
  if (!normalized) return true
  if (BLOCKED_HOSTNAMES.has(normalized)) return true
  if (
    normalized.endsWith('.localhost') ||
    normalized.endsWith('.local') ||
    normalized.endsWith('.internal')
  ) {
    return true
  }
  if (isIP(normalized) !== 0) {
    return isPrivateOrReservedIp(normalized)
  }
  return false
}

type PinnedAddress = { address: string; family: AddressFamily }

// ── fake-ip proxy support ─────────────────────────────────────────────────────
//
// TUN-mode proxies (Clash / mihomo / sing-box) in "fake-ip" DNS mode answer every
// lookup with a placeholder from 198.18.0.0/15 (2001:2::/48 for IPv6) and map the
// placeholder back to the hostname when the connection is made. The system resolver
// therefore says nothing about the real target, and because those ranges are
// RFC-reserved every public host would look "private". When that is detected we
// validate the hostname through DNS-over-HTTPS instead — queried by IP literal, so
// the proxy's DNS is bypassed entirely — and still connect via the placeholder; the
// proxy performs the real resolution and connection.

/** Placeholder ranges handed out by fake-ip proxies. */
export function isFakeIpAddress(rawIp: string): boolean {
  const ip = rawIp
    .trim()
    .replace(/^\[|\]$/g, '')
    .split('%')[0]!
    .toLowerCase()
  const family = isIP(ip)
  if (family === 4) {
    const [a, b] = ip.split('.').map(Number)
    return a === 198 && (b === 18 || b === 19) // 198.18.0.0/15
  }
  if (family === 6) {
    const g = expandIpv6Groups(ip)
    if (!g) return false
    // 2001:2::/48 (RFC 5180 benchmarking; mihomo's default fake-ip-range6)
    return g[0] === 0x2001 && g[1] === 0x0002 && g[2] === 0
  }
  return false
}

// DNS-over-HTTPS JSON endpoints (RFC 8484 "dns-json" shape), queried by IP literal
// so they work regardless of how the system resolver is configured. Ordered for
// reachability from mainland China; the first one that answers wins.
const DOH_JSON_ENDPOINTS = [
  { url: 'https://223.5.5.5/resolve', label: 'AliDNS' },
  { url: 'https://1.12.12.12/dns-query', label: 'DNSPod' },
  { url: 'https://1.1.1.1/dns-query', label: 'Cloudflare' },
] as const

type DohResponse = {
  Status?: number
  Answer?: Array<{ type?: number; data?: string }>
}

async function dohQuery(
  endpoint: string,
  hostname: string,
  type: 'A' | 'AAAA',
): Promise<string[]> {
  const { data } = await axios.get<DohResponse>(endpoint, {
    params: { name: hostname, type },
    headers: { accept: 'application/dns-json' },
    timeout: 5000,
    responseType: 'json',
  })
  if (data.Status !== 0 || !Array.isArray(data.Answer)) return []
  const wanted = type === 'A' ? 1 : 28
  return data.Answer.filter(a => a.type === wanted && a.data).map(a => a.data!)
}

/**
 * Resolve `hostname` through DoH. Returns `null` when every endpoint failed
 * (network error / timeout), otherwise the real A/AAAA addresses (possibly empty).
 */
async function resolveViaDoh(hostname: string): Promise<string[] | null> {
  let lastError: unknown
  for (const endpoint of DOH_JSON_ENDPOINTS) {
    try {
      const [v4, v6] = await Promise.all([
        dohQuery(endpoint.url, hostname, 'A'),
        dohQuery(endpoint.url, hostname, 'AAAA'),
      ])
      const addresses = [...v4, ...v6]
      if (addresses.length > 0) return addresses
    } catch (error) {
      lastError = error
    }
  }
  return lastError === undefined ? [] : null
}

function toPinned(
  records: Array<{ address: string; family: number }>,
): PinnedAddress[] {
  return records.map(record => ({
    address: record.address,
    family: record.family === 6 ? 6 : 4,
  }))
}

async function assertSafePublicUrl(url: string): Promise<PinnedAddress[]> {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error('Invalid URL')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Blocked URL protocol: ${parsed.protocol}`)
  }
  if (parsed.username || parsed.password) {
    throw new Error('URLs with embedded credentials are not allowed')
  }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, '')
  if (isBlockedHostname(hostname)) {
    throw new Error(
      `SSRF blocked: access to private or internal host "${hostname}" is not allowed`,
    )
  }
  const literalFamily = isIP(hostname)
  if (literalFamily !== 0) {
    return [{ address: hostname, family: literalFamily === 6 ? 6 : 4 }]
  }
  const records = await dnsLookup(hostname, { all: true })
  if (records.length === 0) {
    throw new Error(`DNS resolution returned no addresses for "${hostname}"`)
  }

  // Fake-ip proxy: validate the real target over DoH, then connect to the
  // placeholder so the proxy can map it back to the hostname.
  if (records.every(record => isFakeIpAddress(record.address))) {
    const realAddresses = await resolveViaDoh(hostname).catch(
      (error: unknown) => {
        // Fail open on resolver failure: the per-domain approval prompt remains the
        // primary boundary, and this is no weaker than not resolving at all.
        logError(
          new Error(
            `WebFetch: fake-ip proxy detected for "${hostname}" but every DoH resolver failed; allowing request (${error instanceof Error ? error.message : String(error)})`,
          ),
        )
        return null
      },
    )
    if (realAddresses === null) {
      return toPinned(records)
    }
    if (realAddresses.length === 0) {
      throw new Error(`DNS resolution returned no addresses for "${hostname}"`)
    }
    for (const address of realAddresses) {
      if (isPrivateOrReservedIp(address)) {
        throw new Error(
          `SSRF blocked: "${hostname}" resolved to private or internal IP ${address}`,
        )
      }
    }
    return toPinned(records)
  }

  const pinned: PinnedAddress[] = []
  for (const record of records) {
    if (isPrivateOrReservedIp(record.address)) {
      throw new Error(
        `SSRF blocked: "${hostname}" resolved to private or internal IP ${record.address}`,
      )
    }
    pinned.push({
      address: record.address,
      family: record.family === 6 ? 6 : 4,
    })
  }
  return pinned
}

function createPinnedLookup(pinned: PinnedAddress[]) {
  return (
    _hostname: string,
    options: object,
    callback: (
      err: Error | null,
      address: AxiosLookupAddress | AxiosLookupAddress[],
      family?: AddressFamily,
    ) => void,
  ): void => {
    const wantsAll = 'all' in options && options.all === true
    const first = pinned[0]
    if (!first) {
      callback(new Error('No pinned IP address available'), '')
      return
    }
    if (wantsAll) {
      callback(null, pinned)
    } else {
      callback(null, first.address, first.family)
    }
  }
}

// Custom error class for egress proxy blocks
class EgressBlockedError extends Error {
  readonly domain: string
  constructor(domain: string) {
    super(
      JSON.stringify({
        error_type: 'EGRESS_BLOCKED',
        domain,
        message: `Access to ${domain} is blocked by the network egress proxy.`,
      }),
    )
    this.domain = domain
    this.name = 'EgressBlockedError'
  }
}

// Cache for storing fetched URL content
type CacheEntry = {
  bytes: number
  code: number
  codeText: string
  content: string
  contentType: string
  persistedPath?: string
  persistedSize?: number
}

// Cache with 15-minute TTL and 50MB size limit
// LRUCache handles automatic expiration and eviction
const CACHE_TTL_MS = 15 * 60 * 1000 // 15 minutes
const MAX_CACHE_SIZE_BYTES = 50 * 1024 * 1024 // 50MB

const URL_CACHE = new LRUCache<string, CacheEntry>({
  maxSize: MAX_CACHE_SIZE_BYTES,
  ttl: CACHE_TTL_MS,
})

export function clearWebFetchCache(): void {
  URL_CACHE.clear()
}

function responseHeaderToString(value: unknown): string | undefined {
  if (typeof value === 'string') {
    return value
  }
  if (Array.isArray(value)) {
    const parts = value
      .map(responseHeaderToString)
      .filter((part): part is string => part !== undefined)
    return parts.length > 0 ? parts.join(', ') : undefined
  }
  return undefined
}

function getResponseHeader(
  headers: AxiosResponse<unknown>['headers'],
  name: string,
): string | undefined {
  const headersWithGet = headers as { get?: (headerName: string) => unknown }
  if (typeof headersWithGet.get === 'function') {
    const value = responseHeaderToString(headersWithGet.get(name))
    if (value !== undefined) {
      return value
    }
  }

  return responseHeaderToString(headers[name.toLowerCase()])
}

// Lazy singleton — defers the turndown → @mixmark-io/domino import (~1.4MB
// retained heap) until the first HTML fetch, and reuses one instance across
// calls (construction builds 15 rule objects; .turndown() is stateless).
// @types/turndown ships only `export =` (no .d.mts), so TS types the import
// as the class itself while Bun wraps CJS in { default } — hence the cast.
type TurndownCtor = typeof import('turndown')
let turndownServicePromise: Promise<InstanceType<TurndownCtor>> | undefined
function getTurndownService(): Promise<InstanceType<TurndownCtor>> {
  return (turndownServicePromise ??= import('turndown').then(m => {
    const Turndown = (m as unknown as { default: TurndownCtor }).default
    return new Turndown()
  }))
}

// PSR requested limiting the length of URLs to 250 to lower the potential
// for a data exfiltration. However, this is too restrictive for some customers'
// legitimate use cases, such as JWT-signed URLs (e.g., cloud service signed URLs)
// that can be much longer. We already require user approval for each domain,
// which provides a primary security boundary. In addition, Claude Code has
// other data exfil channels, and this one does not seem relatively high risk,
// so I'm removing that length restriction. -ab
const MAX_URL_LENGTH = 2000

// Per PSR:
// "Implement resource consumption controls because setting limits on CPU,
// memory, and network usage for the Web Fetch tool can prevent a single
// request or user from overwhelming the system."
const MAX_HTTP_CONTENT_LENGTH = 10 * 1024 * 1024

// Timeout for the main HTTP fetch request (60 seconds).
// Prevents hanging indefinitely on slow/unresponsive servers.
// Overridable via settings.webFetchHttpTimeoutMs (set in /web-tools panel).
const DEFAULT_FETCH_TIMEOUT_MS = 60_000

function getFetchTimeoutMs(): number {
  const settings = getSettings_DEPRECATED() as Record<string, unknown> & {
    webFetchHttpTimeoutMs?: number
  }
  return settings.webFetchHttpTimeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS
}

// Cap same-host redirect hops. Without this a malicious server can return
// a redirect loop (/a → /b → /a …) and the per-request timeout
// (controlled by settings.webFetchHttpTimeoutMs)
// resets on every hop, hanging the tool until user interrupt. 10 matches
// common client defaults (axios=5, follow-redirects=21, Chrome=20).
const MAX_REDIRECTS = 10

// Truncate to not spend too many tokens
export const MAX_MARKDOWN_LENGTH = 100_000

export function isPreapprovedUrl(url: string): boolean {
  try {
    const parsedUrl = new URL(url)
    return isPreapprovedHost(parsedUrl.hostname, parsedUrl.pathname)
  } catch {
    return false
  }
}

export function validateURL(url: string): boolean {
  if (url.length > MAX_URL_LENGTH) {
    return false
  }

  let parsed
  try {
    parsed = new URL(url)
  } catch {
    return false
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false
  }

  // As long as we aren't supporting aiming to cookies or internal domains,
  // we should block URLs with usernames/passwords too, even though these
  // seem exceedingly unlikely.
  if (parsed.username || parsed.password) {
    return false
  }

  // Block loopback, RFC1918 private IPs, link-local / cloud IMDS, and local hostnames
  const hostname = parsed.hostname
  if (isBlockedHostname(hostname)) {
    return false
  }
  const parts = hostname.split('.')
  if (parts.length < 2) {
    return false
  }

  return true
}

/**
 * Check if a redirect is safe to follow
 * Allows redirects that:
 * - Add or remove "www." in the hostname
 * - Keep the origin the same but change path/query params
 * - Or both of the above
 */
export function isPermittedRedirect(
  originalUrl: string,
  redirectUrl: string,
): boolean {
  try {
    const parsedOriginal = new URL(originalUrl)
    const parsedRedirect = new URL(redirectUrl)

    if (parsedRedirect.protocol !== parsedOriginal.protocol) {
      return false
    }

    if (parsedRedirect.port !== parsedOriginal.port) {
      return false
    }

    if (parsedRedirect.username || parsedRedirect.password) {
      return false
    }

    // Now check hostname conditions
    // 1. Adding www. is allowed: example.com -> www.example.com
    // 2. Removing www. is allowed: www.example.com -> example.com
    // 3. Same host (with or without www.) is allowed: paths can change
    const stripWww = (hostname: string) => hostname.replace(/^www\./, '')
    const originalHostWithoutWww = stripWww(parsedOriginal.hostname)
    const redirectHostWithoutWww = stripWww(parsedRedirect.hostname)
    return originalHostWithoutWww === redirectHostWithoutWww
  } catch (_error) {
    return false
  }
}

/**
 * Helper function to handle fetching URLs with custom redirect handling
 * Recursively follows redirects if they pass the redirectChecker function
 *
 * Per PSR:
 * "Do not automatically follow redirects because following redirects could
 * allow for an attacker to exploit an open redirect vulnerability in a
 * trusted domain to force a user to make a request to a malicious domain
 * unknowingly"
 */
type RedirectInfo = {
  type: 'redirect'
  originalUrl: string
  redirectUrl: string
  statusCode: number
}

export async function getWithPermittedRedirects(
  url: string,
  signal: AbortSignal,
  redirectChecker: (originalUrl: string, redirectUrl: string) => boolean,
  depth = 0,
): Promise<AxiosResponse<ArrayBuffer> | RedirectInfo> {
  if (depth > MAX_REDIRECTS) {
    throw new Error(`Too many redirects (exceeded ${MAX_REDIRECTS})`)
  }
  const pinned = await assertSafePublicUrl(url)
  try {
    return await axios.get(url, {
      signal,
      timeout: getFetchTimeoutMs(),
      maxRedirects: 0,
      responseType: 'arraybuffer',
      maxContentLength: MAX_HTTP_CONTENT_LENGTH,
      lookup: createPinnedLookup(pinned),
      headers: {
        Accept: 'text/markdown, text/html, */*',
        'User-Agent': getWebFetchUserAgent(),
      },
    })
  } catch (error) {
    if (
      axios.isAxiosError(error) &&
      error.response &&
      [301, 302, 303, 307, 308].includes(error.response.status)
    ) {
      const redirectLocation = getResponseHeader(
        error.response.headers,
        'location',
      )
      if (!redirectLocation) {
        throw new Error('Redirect missing Location header')
      }

      // Resolve relative URLs against the original URL
      const redirectUrl = new URL(redirectLocation, url).toString()

      if (redirectChecker(url, redirectUrl)) {
        // Recursively follow the permitted redirect
        return getWithPermittedRedirects(
          redirectUrl,
          signal,
          redirectChecker,
          depth + 1,
        )
      } else {
        // Return redirect information to the caller
        return {
          type: 'redirect',
          originalUrl: url,
          redirectUrl,
          statusCode: error.response.status,
        }
      }
    }

    // Detect egress proxy blocks: the proxy returns 403 with
    // X-Proxy-Error: blocked-by-allowlist when egress is restricted
    if (
      axios.isAxiosError(error) &&
      error.response?.status === 403 &&
      getResponseHeader(error.response.headers, 'x-proxy-error') ===
        'blocked-by-allowlist'
    ) {
      const hostname = new URL(url).hostname
      throw new EgressBlockedError(hostname)
    }

    throw error
  }
}

function isRedirectInfo(
  response: AxiosResponse<ArrayBuffer> | RedirectInfo,
): response is RedirectInfo {
  return 'type' in response && response.type === 'redirect'
}

export type FetchedContent = {
  content: string
  bytes: number
  code: number
  codeText: string
  contentType: string
  persistedPath?: string
  persistedSize?: number
}

export async function getURLMarkdownContent(
  url: string,
  abortController: AbortController,
): Promise<FetchedContent | RedirectInfo> {
  if (!validateURL(url)) {
    throw new Error('Invalid URL')
  }

  // Check cache (LRUCache handles TTL automatically)
  const cachedEntry = URL_CACHE.get(url)
  if (cachedEntry) {
    return {
      bytes: cachedEntry.bytes,
      code: cachedEntry.code,
      codeText: cachedEntry.codeText,
      content: cachedEntry.content,
      contentType: cachedEntry.contentType,
      persistedPath: cachedEntry.persistedPath,
      persistedSize: cachedEntry.persistedSize,
    }
  }

  let parsedUrl: URL
  let upgradedUrl = url

  try {
    parsedUrl = new URL(url)

    // Upgrade http to https if needed
    if (parsedUrl.protocol === 'http:') {
      parsedUrl.protocol = 'https:'
      upgradedUrl = parsedUrl.toString()
    }

    const hostname = parsedUrl.hostname

    if (process.env.USER_TYPE === 'ant') {
      logEvent('tengu_web_fetch_host', {
        hostname:
          hostname as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      })
    }
  } catch (e) {
    logError(e)
  }

  const response = await getWithPermittedRedirects(
    upgradedUrl,
    abortController.signal,
    isPermittedRedirect,
  )

  // Check if we got a redirect response
  if (isRedirectInfo(response)) {
    return response
  }

  const rawBuffer = Buffer.from(response.data)
  // Release the axios-held ArrayBuffer copy; rawBuffer owns the bytes now.
  // This lets GC reclaim up to MAX_HTTP_CONTENT_LENGTH (10MB) before Turndown
  // builds its DOM tree (which can be 3-5x the HTML size).
  ;(response as { data: unknown }).data = null
  const contentType = getResponseHeader(response.headers, 'content-type') ?? ''

  // Binary content: save raw bytes to disk with a proper extension so Claude
  // can inspect the file later. We still fall through to the utf-8 decode +
  // Haiku path below — for PDFs in particular the decoded string has enough
  // ASCII structure (/Title, text streams) that Haiku can summarize it, and
  // the saved file is a supplement rather than a replacement.
  let persistedPath: string | undefined
  let persistedSize: number | undefined
  if (isBinaryContentType(contentType)) {
    const persistId = `webfetch-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const result = await persistBinaryContent(rawBuffer, contentType, persistId)
    if (!('error' in result)) {
      persistedPath = result.filepath
      persistedSize = result.size
    }
  }

  const bytes = rawBuffer.length
  const htmlContent = rawBuffer.toString('utf-8')

  let markdownContent: string
  let contentBytes: number
  if (contentType.includes('text/html')) {
    markdownContent = (await getTurndownService()).turndown(htmlContent)
    contentBytes = Buffer.byteLength(markdownContent)
  } else {
    // It's not HTML - just use it raw. The decoded string's UTF-8 byte
    // length equals rawBuffer.length (modulo U+FFFD replacement on invalid
    // bytes — negligible for cache eviction accounting), so skip the O(n)
    // Buffer.byteLength scan.
    markdownContent = htmlContent
    contentBytes = bytes
  }

  // Store the fetched content in cache. Note that it's stored under
  // the original URL, not the upgraded or redirected URL.
  const entry: CacheEntry = {
    bytes,
    code: response.status,
    codeText: response.statusText,
    content: markdownContent,
    contentType,
    persistedPath,
    persistedSize,
  }
  // lru-cache requires positive integers; clamp to 1 for empty responses.
  URL_CACHE.set(url, entry, { size: Math.max(1, contentBytes) })
  return entry
}

export async function applyPromptToMarkdown(
  prompt: string,
  markdownContent: string,
  signal: AbortSignal,
  isNonInteractiveSession: boolean,
  isPreapprovedDomain: boolean,
): Promise<string> {
  // Truncate content to avoid "Prompt is too long" errors from the secondary model
  const truncatedContent =
    markdownContent.length > MAX_MARKDOWN_LENGTH
      ? markdownContent.slice(0, MAX_MARKDOWN_LENGTH) +
        '\n\n[Content truncated due to length...]'
      : markdownContent

  const modelPrompt = makeSecondaryModelPrompt(
    truncatedContent,
    prompt,
    isPreapprovedDomain,
  )
  const assistantMessage = await queryHaiku({
    systemPrompt: asSystemPrompt([]),
    userPrompt: modelPrompt,
    signal,
    options: {
      querySource: 'web_fetch_apply',
      agents: [],
      isNonInteractiveSession,
      hasAppendSystemPrompt: false,
      mcpTools: [],
    },
  })

  // We need to bubble this up, so that the tool call throws, causing us to return
  // an is_error tool_use block to the server, and render a red dot in the UI.
  if (signal.aborted) {
    throw new AbortError()
  }

  const { content } = assistantMessage.message!
  if (content!.length > 0) {
    const contentBlock = content![0]
    if (
      contentBlock &&
      typeof contentBlock === 'object' &&
      'text' in contentBlock
    ) {
      return (contentBlock as { text: string }).text
    }
  }
  return 'No response from model'
}
