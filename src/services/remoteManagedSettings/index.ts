/**
 * Remote Managed Settings Service — stripped in hardened self-use build.
 * Zero remote config fetching or background polling.
 */

import { createHash } from 'crypto'
import type { SettingsJson } from '../../utils/settings/types.js'
import { jsonStringify } from '../../utils/slowOperations.js'

function sortKeysDeep(obj: unknown): unknown {
  if (Array.isArray(obj)) {
    return obj.map(sortKeysDeep)
  }
  if (obj !== null && typeof obj === 'object') {
    const sorted: Record<string, unknown> = {}
    for (const key of Object.keys(obj).sort()) {
      sorted[key] = sortKeysDeep((obj as Record<string, unknown>)[key])
    }
    return sorted
  }
  return obj
}

export function computeChecksumFromSettings(settings: SettingsJson): string {
  const sorted = sortKeysDeep(settings)
  const canonical = jsonStringify(sorted)
  return `sha256:${createHash('sha256').update(canonical).digest('hex')}`
}

export function initializeRemoteManagedSettingsLoadingPromise(): void {}

export function isEligibleForRemoteManagedSettings(): boolean {
  return false
}

export async function waitForRemoteManagedSettingsToLoad(): Promise<void> {}

export async function clearRemoteManagedSettingsCache(): Promise<void> {}

export async function loadRemoteManagedSettings(): Promise<void> {}

export async function refreshRemoteManagedSettings(): Promise<void> {}

export function startBackgroundPolling(): void {}

export function stopBackgroundPolling(): void {}
