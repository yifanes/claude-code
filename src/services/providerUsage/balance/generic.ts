import type { ProviderBalance } from '../types.js'
import type { BalanceProvider } from './types.js'

/**
 * Generic URL+key balance provider.
 *
 * Environment:
 *   CLAUDE_CODE_BALANCE_URL        — GET endpoint returning JSON (required)
 *   CLAUDE_CODE_BALANCE_KEY        — optional Bearer token (falls back to OPENAI_API_KEY / ANTHROPIC_API_KEY)
 *   CLAUDE_CODE_BALANCE_JSON_PATH  — dot path into the JSON for the remaining number (default: "balance")
 *                                    array indices allowed, e.g. "data.0.credit"
 *   CLAUDE_CODE_BALANCE_CURRENCY   — display currency label (default: "USD")
 *
 * Kept intentionally permissive so any OpenAI-compatible "my balance" endpoint
 * can be wired up without writing new code.
 */

function pickAtPath(obj: unknown, path: string): unknown {
  if (!path) return obj
  const parts = path.split('.').filter(Boolean)
  let cur: unknown = obj
  for (const part of parts) {
    if (cur === null || cur === undefined) return undefined
    if (Array.isArray(cur)) {
      const idx = Number(part)
      if (!Number.isFinite(idx)) return undefined
      cur = cur[idx]
    } else if (typeof cur === 'object') {
      cur = (cur as Record<string, unknown>)[part]
    } else {
      return undefined
    }
  }
  return cur
}

const PRIVATE_IP_RE =
  /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|127\.|0\.|fc|fd|fe[89ab]|ff|\[::|\[0:)/i

function assertSafeBalanceUrl(raw: string): URL {
  const parsed = new URL(raw)
  if (parsed.protocol !== 'https:') {
    throw new Error(`https required for balance URL, got ${parsed.protocol}`)
  }
  const host = parsed.hostname.toLowerCase()
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    PRIVATE_IP_RE.test(host)
  ) {
    throw new Error(`private/reserved host not allowed: ${parsed.hostname}`)
  }
  return parsed
}

export const genericBalanceProvider: BalanceProvider = {
  providerId: 'generic',

  isEnabled(): boolean {
    return Boolean(process.env.CLAUDE_CODE_BALANCE_URL)
  },

  async fetchBalance(signal?: AbortSignal): Promise<ProviderBalance | null> {
    const rawUrl = process.env.CLAUDE_CODE_BALANCE_URL
    if (!rawUrl) return null

    let url: URL
    try {
      url = assertSafeBalanceUrl(rawUrl)
    } catch {
      return null
    }

    // Require explicit CLAUDE_CODE_BALANCE_KEY — never fall back to primary
    // OPENAI_API_KEY / ANTHROPIC_API_KEY to prevent credential exfiltration.
    const key = process.env.CLAUDE_CODE_BALANCE_KEY || ''
    const path = process.env.CLAUDE_CODE_BALANCE_JSON_PATH || 'balance'
    const currency = process.env.CLAUDE_CODE_BALANCE_CURRENCY || 'USD'

    let res: Response
    try {
      res = await fetch(url.href, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          ...(key ? { Authorization: `Bearer ${key}` } : {}),
        },
        signal,
      })
    } catch {
      return null
    }
    if (!res.ok) return null

    let data: unknown
    try {
      data = await res.json()
    } catch {
      return null
    }

    const raw = pickAtPath(data, path)
    const remaining = typeof raw === 'number' ? raw : Number(raw)
    if (!Number.isFinite(remaining)) return null

    return {
      currency,
      remaining,
      updatedAt: Math.floor(Date.now() / 1000),
    }
  },
}
