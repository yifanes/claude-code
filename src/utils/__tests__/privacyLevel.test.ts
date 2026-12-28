import { describe, expect, test } from 'bun:test'
import {
  getPrivacyLevel,
  isEssentialTrafficOnly,
  isTelemetryDisabled,
  getEssentialTrafficOnlyReason,
} from '../privacyLevel'

describe('privacyLevel (hardened self-use build)', () => {
  test("permanently returns 'essential-traffic'", () => {
    expect(getPrivacyLevel()).toBe('essential-traffic')
  })

  test('isEssentialTrafficOnly always returns true', () => {
    expect(isEssentialTrafficOnly()).toBe(true)
  })

  test('isTelemetryDisabled always returns true', () => {
    expect(isTelemetryDisabled()).toBe(true)
  })

  test('getEssentialTrafficOnlyReason returns hardened build reason', () => {
    expect(getEssentialTrafficOnlyReason()).toBeTruthy()
  })
})
