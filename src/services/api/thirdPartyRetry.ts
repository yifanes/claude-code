import type { SDKAssistantMessageError } from 'src/entrypoints/agentSdkTypes.js'
import { logForDebugging } from 'src/utils/debug.js'
import { sleep } from 'src/utils/sleep.js'

const RETRYABLE_STATUS_CODES = new Set([408, 429, 500, 502, 503, 504, 529])
const MAX_RETRY_AFTER_MS = 60_000

/**
 * Extract an HTTP status code from an error message when the error object
 * carries no `.status`/`.statusCode` (common with hand-rolled fetch clients).
 *
 * Accepts the common shapes:
 *   "429 Too Many Requests"                 (bare, at start)
 *   "Error: 429 {...}"                       (custom client wrapper)
 *   "Request failed with status code 429"   (axios default)
 *   "HTTP 503 Service Unavailable"
 *   "Too Many Requests (429)" / "failed (502)"
 *
 * The code must be delimited by a word boundary or ")" so that "4290 tokens"
 * or "14291" do not match, and every prefix is \b-anchored so "gpt-429" does
 * not either.
 */
const STATUS_CONTEXT_RE =
  /(?:\bstatus(?:\s+code)?\s*[:=]?\s*|\bhttp(?:\s+error)?\s*[:=]?\s*|\berror(?:\s+code)?\s*[:=]?\s*|\bfailed\s*\(\s*|\(\s*|^)\s*(400|401|402|403|404|408|422|429|500|502|503|504|529)(?=\b|\))/i

function extractHttpStatus(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined
  const e = error as Record<string, unknown>
  if (typeof e.status === 'number') return e.status
  if (typeof e.statusCode === 'number') return e.statusCode
  const msg = e.message
  if (typeof msg === 'string') {
    const match = msg.match(STATUS_CONTEXT_RE)
    if (match) return Number(match[1])
  }
  return undefined
}

export function parseRetryAfterMs(
  header: string | null | undefined,
): number | undefined {
  if (!header) return undefined
  const trimmed = header.trim()
  if (!trimmed) return undefined
  const secs = Number(trimmed)
  if (Number.isFinite(secs) && secs >= 0) {
    return Math.min(Math.ceil(secs * 1000), MAX_RETRY_AFTER_MS)
  }
  const dateMs = Date.parse(trimmed)
  if (!Number.isNaN(dateMs)) {
    const delta = dateMs - Date.now()
    if (delta > 0) {
      return Math.min(delta, MAX_RETRY_AFTER_MS)
    }
  }
  return undefined
}

function extractRetryAfterMs(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined
  const e = error as Record<string, unknown>
  if (
    typeof e.retryAfterMs === 'number' &&
    Number.isFinite(e.retryAfterMs) &&
    e.retryAfterMs > 0
  ) {
    return Math.min(e.retryAfterMs, MAX_RETRY_AFTER_MS)
  }
  const headers = e.headers as
    | { get?: (name: string) => string | null; [key: string]: unknown }
    | undefined
  if (headers) {
    const raw =
      typeof headers.get === 'function'
        ? headers.get('retry-after')
        : typeof headers['retry-after'] === 'string'
          ? headers['retry-after']
          : typeof headers['Retry-After'] === 'string'
            ? headers['Retry-After']
            : undefined
    return parseRetryAfterMs(raw)
  }
  return undefined
}

export function isAbortLikeError(
  error: unknown,
  signal?: AbortSignal,
): boolean {
  if (signal?.aborted) return true
  if (error instanceof Error) {
    return error.name === 'AbortError' || error.name === 'APIUserAbortError'
  }
  return false
}

export function isRetryableThirdPartyError(error: unknown): boolean {
  const status = extractHttpStatus(error)
  if (status !== undefined) {
    return RETRYABLE_STATUS_CODES.has(status)
  }
  const msg = (
    error instanceof Error ? error.message : String(error)
  ).toLowerCase()
  return (
    msg.includes('fetch failed') ||
    msg.includes('econnreset') ||
    msg.includes('etimedout') ||
    msg.includes('econnrefused') ||
    msg.includes('socket hang up') ||
    msg.includes('network error') ||
    msg.includes('connection error') ||
    msg.includes('terminated')
  )
}

export function classifyThirdPartyError(
  error: unknown,
): SDKAssistantMessageError {
  const status = extractHttpStatus(error)
  if (status === 401 || status === 403) return 'authentication_failed'
  if (status === 402) return 'billing_error'
  if (status === 429) return 'rate_limit'
  if (status === 400 || status === 422) return 'invalid_request'
  if (status !== undefined && status >= 500) return 'server_error'
  return 'unknown'
}

export async function withThirdPartyRetry<T>(
  fn: () => Promise<T>,
  options: {
    signal: AbortSignal
    providerName: string
    maxRetries?: number
  },
): Promise<T> {
  const maxRetries = options.maxRetries ?? 3
  let lastError: unknown
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (options.signal.aborted) {
      throw new DOMException('Aborted', 'AbortError')
    }
    try {
      return await fn()
    } catch (error) {
      lastError = error
      if (isAbortLikeError(error, options.signal)) {
        throw error
      }
      if (attempt >= maxRetries || !isRetryableThirdPartyError(error)) {
        throw error
      }
      const retryAfterMs = extractRetryAfterMs(error)
      const baseDelayMs = Math.min(1000 * 2 ** attempt, 8000)
      const jitterMs = Math.floor(Math.random() * 250)
      const delayMs = retryAfterMs ?? baseDelayMs + jitterMs
      logForDebugging(
        `[${options.providerName}] Transient error (attempt ${attempt + 1}/${maxRetries}), retrying in ${delayMs}ms: ${error instanceof Error ? error.message : String(error)}`,
        { level: 'warn' },
      )
      await sleep(delayMs, options.signal, { throwOnAbort: true })
    }
  }
  throw lastError
}
