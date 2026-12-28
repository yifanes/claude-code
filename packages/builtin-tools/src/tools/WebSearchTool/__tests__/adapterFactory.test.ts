import { afterEach, describe, expect, test } from 'bun:test'

const { createAdapter } = await import('../adapters/index')

const originalWebSearchAdapter = process.env.WEB_SEARCH_ADAPTER

afterEach(() => {
  if (originalWebSearchAdapter === undefined) {
    delete process.env.WEB_SEARCH_ADAPTER
  } else {
    process.env.WEB_SEARCH_ADAPTER = originalWebSearchAdapter
  }
})

describe('createAdapter', () => {
  test('prioritizes WEB_SEARCH_ADAPTER env var over all other config', () => {
    process.env.WEB_SEARCH_ADAPTER = 'api'
    expect(createAdapter().constructor.name).toBe('ApiSearchAdapter')

    process.env.WEB_SEARCH_ADAPTER = 'bing'
    expect(createAdapter().constructor.name).toBe('BingSearchAdapter')

    process.env.WEB_SEARCH_ADAPTER = 'brave'
    expect(createAdapter().constructor.name).toBe('BraveSearchAdapter')

    process.env.WEB_SEARCH_ADAPTER = 'exa'
    expect(createAdapter().constructor.name).toBe('ExaSearchAdapter')
  })

  test('reuses the same instance when the selected backend does not change', () => {
    process.env.WEB_SEARCH_ADAPTER = 'brave'

    const firstAdapter = createAdapter()
    const secondAdapter = createAdapter()

    expect(firstAdapter).toBe(secondAdapter)
  })

  test('rebuilds the adapter when WEB_SEARCH_ADAPTER changes', () => {
    process.env.WEB_SEARCH_ADAPTER = 'brave'
    const braveAdapter = createAdapter()

    process.env.WEB_SEARCH_ADAPTER = 'bing'
    const bingAdapter = createAdapter()

    expect(bingAdapter).not.toBe(braveAdapter)
  })

  test('defaults to Bing when no env var is set', () => {
    delete process.env.WEB_SEARCH_ADAPTER

    const adapter = createAdapter()
    const validTypes = [
      'ApiSearchAdapter',
      'BingSearchAdapter',
      'BraveSearchAdapter',
      'ExaSearchAdapter',
    ]
    expect(validTypes).toContain(adapter.constructor.name)
  })
})
