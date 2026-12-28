import { describe, expect, mock, test } from 'bun:test'
import type { SDKAssistantMessageError } from 'src/entrypoints/agentSdkTypes.js'
import { debugMock } from '../../../../tests/mocks/debug.js'

mock.module('src/utils/debug.ts', debugMock)

import {
  classifyThirdPartyError,
  isAbortLikeError,
  isRetryableThirdPartyError,
  parseRetryAfterMs,
} from '../thirdPartyRetry.js'

function errorWithMessage(message: string): Error {
  return new Error(message)
}

describe('isRetryableThirdPartyError', () => {
  test('uses .status when present', () => {
    const e = new Error('boom') as Error & { status?: number }
    e.status = 503
    expect(isRetryableThirdPartyError(e)).toBe(true)
    e.status = 404
    expect(isRetryableThirdPartyError(e)).toBe(false)
  })

  test('uses .statusCode when present', () => {
    const e = new Error('boom') as Error & { statusCode?: number }
    e.statusCode = 429
    expect(isRetryableThirdPartyError(e)).toBe(true)
  })

  test('extracts status from message in common wrapper formats', () => {
    const retryable = [
      '429 Too Many Requests',
      'Error: 429 {"error":"rate limited"}',
      'Error 429',
      'Error code: 429',
      'Request failed with status code 429',
      'status=503',
      'HTTP 502 Bad Gateway',
      'HTTP error 500',
      'Too Many Requests (429)',
      'failed (504)',
      'HTTP 429',
    ]
    for (const msg of retryable) {
      expect(isRetryableThirdPartyError(errorWithMessage(msg))).toBe(true)
    }
  })

  test('non-retryable status in message is not retried', () => {
    for (const msg of [
      'Error: 400 invalid request',
      'status: 401 unauthorized',
      'HTTP 403 forbidden',
      'Error: 402 insufficient quota',
    ]) {
      expect(isRetryableThirdPartyError(errorWithMessage(msg))).toBe(false)
    }
  })

  test('does not match codes embedded in other tokens', () => {
    for (const msg of [
      'model gpt-429 not found',
      'prompt has 14291 tokens',
      '4290 tokens exceeded limit',
      'status: 5000 internal',
      'request id error429abc failed',
    ]) {
      expect(isRetryableThirdPartyError(errorWithMessage(msg))).toBe(false)
    }
  })

  test('network-level messages without a status are retryable', () => {
    for (const msg of ['fetch failed', 'ECONNRESET', 'socket hang up']) {
      expect(isRetryableThirdPartyError(errorWithMessage(msg))).toBe(true)
    }
  })
})

describe('classifyThirdPartyError', () => {
  const cases: Array<[string, SDKAssistantMessageError]> = [
    ['Error: 401', 'authentication_failed'],
    ['status: 403', 'authentication_failed'],
    ['Error: 402', 'billing_error'],
    ['Error: 429', 'rate_limit'],
    ['Error: 400', 'invalid_request'],
    ['(422)', 'invalid_request'],
    ['HTTP 503', 'server_error'],
    ['something else entirely', 'unknown'],
  ]
  for (const [msg, expected] of cases) {
    test(`${msg} → ${expected}`, () => {
      expect(classifyThirdPartyError(errorWithMessage(msg))).toBe(expected)
    })
  }
})

describe('parseRetryAfterMs', () => {
  test('seconds form', () => {
    expect(parseRetryAfterMs('2')).toBe(2000)
    expect(parseRetryAfterMs('0.5')).toBe(500)
    expect(parseRetryAfterMs('0')).toBe(0)
  })

  test('caps at 60s', () => {
    expect(parseRetryAfterMs('3600')).toBe(60_000)
  })

  test('HTTP-date form', () => {
    const in10s = new Date(Date.now() + 10_000).toUTCString()
    const ms = parseRetryAfterMs(in10s)
    expect(ms).toBeGreaterThan(8_000)
    expect(ms).toBeLessThanOrEqual(10_000)
  })

  test('past dates, garbage, and empty values yield undefined', () => {
    expect(parseRetryAfterMs('Thu, 01 Jan 1970 00:00:00 GMT')).toBeUndefined()
    expect(parseRetryAfterMs('soon')).toBeUndefined()
    expect(parseRetryAfterMs('')).toBeUndefined()
    expect(parseRetryAfterMs(null)).toBeUndefined()
    expect(parseRetryAfterMs(undefined)).toBeUndefined()
  })
})

describe('isAbortLikeError', () => {
  test('aborted signal', () => {
    const controller = new AbortController()
    controller.abort()
    expect(isAbortLikeError(new Error('anything'), controller.signal)).toBe(
      true,
    )
  })

  test('AbortError by name', () => {
    const e = new Error('aborted')
    e.name = 'AbortError'
    expect(isAbortLikeError(e)).toBe(true)
    const e2 = new Error('aborted')
    e2.name = 'APIUserAbortError'
    expect(isAbortLikeError(e2)).toBe(true)
  })

  test('ordinary error with live signal is not abort-like', () => {
    expect(
      isAbortLikeError(new Error('boom'), new AbortController().signal),
    ).toBe(false)
  })
})
