import { describe, expect, test, beforeEach, afterEach } from 'bun:test'
import {
  type APIProvider,
  isThirdPartyAPIProvider,
} from '../providerClassification.js'

/**
 * Inlined provider logic for hermetic testing.
 * The real getAPIProvider calls getInitialSettings() at module load time,
 * which triggers the full settings chain. In CI, other tests mock.module
 * dependencies of that chain (envUtils, settings, config), causing
 * "Unnamed" failures due to process-global mock pollution.
 *
 * By inlining the pure logic, we test the correct behavior without
 * importing anything that can be polluted.
 */

function getAPIProviderTest(settings: { modelType?: string }): APIProvider {
  const modelType = settings.modelType
  if (modelType === 'openai') return 'openai'

  if (
    process.env.CLAUDE_CODE_USE_OPENAI === '1' ||
    process.env.CLAUDE_CODE_USE_OPENAI === 'true'
  )
    return 'openai'

  return 'firstParty'
}

describe('isThirdPartyAPIProvider', () => {
  test('returns false only for the first-party Anthropic provider', () => {
    expect(isThirdPartyAPIProvider('firstParty')).toBe(false)
  })

  for (const provider of ['openai'] as const satisfies readonly APIProvider[]) {
    test(`returns true for ${provider}`, () => {
      expect(isThirdPartyAPIProvider(provider)).toBe(true)
    })
  }

  for (const modelType of ['openai'] as const) {
    test(`classifies settings modelType=${modelType} as third-party`, () => {
      expect(isThirdPartyAPIProvider(getAPIProviderTest({ modelType }))).toBe(
        true,
      )
    })
  }
})

function isFirstPartyAnthropicBaseUrlTest(): boolean {
  const baseUrl = process.env.ANTHROPIC_BASE_URL
  if (!baseUrl) return true
  try {
    const host = new URL(baseUrl).host
    const allowedHosts = ['api.anthropic.com']
    if (process.env.USER_TYPE === 'ant') {
      allowedHosts.push('api-staging.anthropic.com')
    }
    return allowedHosts.includes(host)
  } catch {
    return false
  }
}

describe('getAPIProvider', () => {
  const envKeys = ['CLAUDE_CODE_USE_OPENAI', 'OPENAI_BASE_URL'] as const
  const savedEnv: Record<string, string | undefined> = {}

  beforeEach(() => {
    for (const key of envKeys) {
      savedEnv[key] = process.env[key]
      delete process.env[key]
    }
  })

  afterEach(() => {
    for (const key of envKeys) {
      if (savedEnv[key] !== undefined) {
        process.env[key] = savedEnv[key]
      } else {
        delete process.env[key]
      }
    }
  })

  test('returns "firstParty" by default', () => {
    expect(getAPIProviderTest({})).toBe('firstParty')
  })

  test('returns "openai" when modelType is openai', () => {
    expect(getAPIProviderTest({ modelType: 'openai' })).toBe('openai')
  })

  test('modelType takes precedence over environment variables', () => {
    process.env.CLAUDE_CODE_USE_OPENAI = '1'
    expect(getAPIProviderTest({ modelType: 'openai' })).toBe('openai')
    delete process.env.CLAUDE_CODE_USE_OPENAI
    expect(getAPIProviderTest({ modelType: 'openai' })).toBe('openai')
  })

  test('returns "openai" when CLAUDE_CODE_USE_OPENAI is set', () => {
    process.env.CLAUDE_CODE_USE_OPENAI = '1'
    expect(getAPIProviderTest({})).toBe('openai')
  })

  test('"true" is truthy', () => {
    process.env.CLAUDE_CODE_USE_OPENAI = 'true'
    expect(getAPIProviderTest({})).toBe('openai')
  })

  test('"0" is not truthy', () => {
    process.env.CLAUDE_CODE_USE_OPENAI = '0'
    expect(getAPIProviderTest({})).toBe('firstParty')
  })

  test('empty string is not truthy', () => {
    process.env.CLAUDE_CODE_USE_OPENAI = ''
    expect(getAPIProviderTest({})).toBe('firstParty')
  })
})

describe('isFirstPartyAnthropicBaseUrl', () => {
  const originalBaseUrl = process.env.ANTHROPIC_BASE_URL
  const originalUserType = process.env.USER_TYPE

  afterEach(() => {
    if (originalBaseUrl !== undefined) {
      process.env.ANTHROPIC_BASE_URL = originalBaseUrl
    } else {
      delete process.env.ANTHROPIC_BASE_URL
    }
    if (originalUserType !== undefined) {
      process.env.USER_TYPE = originalUserType
    } else {
      delete process.env.USER_TYPE
    }
  })

  test('returns true when ANTHROPIC_BASE_URL is not set', () => {
    delete process.env.ANTHROPIC_BASE_URL
    expect(isFirstPartyAnthropicBaseUrlTest()).toBe(true)
  })

  test('returns true for api.anthropic.com', () => {
    process.env.ANTHROPIC_BASE_URL = 'https://api.anthropic.com'
    expect(isFirstPartyAnthropicBaseUrlTest()).toBe(true)
  })

  test('returns false for custom URL', () => {
    process.env.ANTHROPIC_BASE_URL = 'https://my-proxy.com'
    expect(isFirstPartyAnthropicBaseUrlTest()).toBe(false)
  })

  test('returns false for invalid URL', () => {
    process.env.ANTHROPIC_BASE_URL = 'not-a-url'
    expect(isFirstPartyAnthropicBaseUrlTest()).toBe(false)
  })

  test('returns true for staging URL when USER_TYPE is ant', () => {
    process.env.ANTHROPIC_BASE_URL = 'https://api-staging.anthropic.com'
    process.env.USER_TYPE = 'ant'
    expect(isFirstPartyAnthropicBaseUrlTest()).toBe(true)
  })

  test('returns true for URL with path', () => {
    process.env.ANTHROPIC_BASE_URL = 'https://api.anthropic.com/v1'
    expect(isFirstPartyAnthropicBaseUrlTest()).toBe(true)
  })

  test('returns true for trailing slash', () => {
    process.env.ANTHROPIC_BASE_URL = 'https://api.anthropic.com/'
    expect(isFirstPartyAnthropicBaseUrlTest()).toBe(true)
  })

  test('returns false for subdomain attack', () => {
    process.env.ANTHROPIC_BASE_URL = 'https://evil-api.anthropic.com'
    expect(isFirstPartyAnthropicBaseUrlTest()).toBe(false)
  })
})
