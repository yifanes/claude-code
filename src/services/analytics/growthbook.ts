/**
 * Offline GrowthBook feature-gate facade for hardened self-use build.
 *
 * Preserves local static gate defaults (LOCAL_GATE_DEFAULTS) and local
 * overrides without importing @growthbook/growthbook or making any outbound
 * network requests to api.anthropic.com.
 */

import { memoize } from 'lodash-es'
import { getGlobalConfig, saveGlobalConfig } from '../../utils/config.js'
import { logForDebugging } from '../../utils/debug.js'
import { logError } from '../../utils/log.js'
import { createSignal } from '../../utils/signal.js'
import type { GitHubActionsMetadata } from '../../utils/user.js'

export type GrowthBookUserAttributes = {
  id: string
  sessionId: string
  deviceID: string
  platform: 'win32' | 'darwin' | 'linux'
  apiBaseUrlHost?: string
  organizationUUID?: string
  accountUUID?: string
  userType?: string
  subscriptionType?: string
  rateLimitTier?: string
  firstTokenTime?: number
  email?: string
  appVersion?: string
  github?: GitHubActionsMetadata
}

type GrowthBookRefreshListener = () => void | Promise<void>
const refreshed = createSignal()

function callSafe(listener: GrowthBookRefreshListener): void {
  try {
    void Promise.resolve(listener()).catch(e => {
      logError(e)
    })
  } catch (e) {
    logError(e)
  }
}

export function onGrowthBookRefresh(
  listener: GrowthBookRefreshListener,
): () => void {
  return refreshed.subscribe(() => callSafe(listener))
}

let envOverrides: Record<string, unknown> | null = null
let envOverridesParsed = false

function getEnvOverrides(): Record<string, unknown> | null {
  if (!envOverridesParsed) {
    envOverridesParsed = true
    if (process.env.USER_TYPE === 'ant') {
      const raw = process.env.CLAUDE_INTERNAL_FC_OVERRIDES
      if (raw) {
        try {
          envOverrides = JSON.parse(raw) as Record<string, unknown>
        } catch {
          logForDebugging(
            `GrowthBook: Failed to parse CLAUDE_INTERNAL_FC_OVERRIDES: ${raw}`,
          )
        }
      }
    }
  }
  return envOverrides
}

export function hasGrowthBookEnvOverride(feature: string): boolean {
  const overrides = getEnvOverrides()
  return overrides !== null && feature in overrides
}

function getConfigOverrides(): Record<string, unknown> | undefined {
  if (process.env.USER_TYPE !== 'ant') return undefined
  try {
    return getGlobalConfig().growthBookOverrides
  } catch {
    return undefined
  }
}

export function getAllGrowthBookFeatures(): Record<string, unknown> {
  return { ...LOCAL_GATE_DEFAULTS }
}

export function getGrowthBookConfigOverrides(): Record<string, unknown> {
  return getConfigOverrides() ?? {}
}

export function setGrowthBookConfigOverride(
  feature: string,
  value: unknown,
): void {
  if (process.env.USER_TYPE !== 'ant') return
  try {
    saveGlobalConfig(c => {
      const current = c.growthBookOverrides ?? {}
      if (value === undefined) {
        if (!(feature in current)) return c
        const { [feature]: _, ...rest } = current
        if (Object.keys(rest).length === 0) {
          const { growthBookOverrides: __, ...configWithout } = c
          return configWithout
        }
        return { ...c, growthBookOverrides: rest }
      }
      return { ...c, growthBookOverrides: { ...current, [feature]: value } }
    })
    refreshed.emit()
  } catch {
    // Ignore early startup errors
  }
}

export function clearGrowthBookConfigOverrides(): void {
  if (process.env.USER_TYPE !== 'ant') return
  try {
    saveGlobalConfig(c => {
      if (!c.growthBookOverrides) return c
      const { growthBookOverrides: _, ...rest } = c
      return rest
    })
    refreshed.emit()
  } catch {
    // Ignore early startup errors
  }
}

const LOCAL_GATE_DEFAULTS: Record<string, unknown> = {
  // ── P0: Pure local features ──────────────────────────────────────
  tengu_keybinding_customization_release: true,
  tengu_streaming_tool_execution2: true,
  tengu_kairos_cron: true,
  tengu_amber_json_tools: true,
  tengu_immediate_model_command: true,
  tengu_basalt_3kr: true,
  tengu_pebble_leaf_prune: true,
  tengu_chair_sermon: true,
  tengu_lodestone_enabled: true,
  tengu_auto_background_agents: true,
  tengu_fgts: true,

  // ── P1: API-dependent features ───────────────────────────────────
  tengu_session_memory: true,
  tengu_passport_quail: true,
  tengu_moth_copse: true,
  tengu_coral_fern: true,
  tengu_chomp_inflection: true,
  tengu_hive_evidence: true,
  tengu_kairos_brief: true,
  tengu_kairos_brief_config: { enable_slash_command: true },
  tengu_sedge_lantern: true,
  tengu_onyx_plover: { enabled: true },
  tengu_willow_mode: 'dialog',

  // ── Kill switches (keep true locally) ────────────────────────────
  tengu_turtle_carbon: true,
  tengu_amber_stoat: true,
  tengu_amber_flint: true,
  tengu_slim_subagent_claudemd: true,
  tengu_birch_trellis: true,
  tengu_collage_kaleidoscope: true,
  tengu_compact_cache_prefix: true,
  tengu_kairos_assistant: true,
  tengu_kairos_cron_durable: true,
  tengu_attribution_header: false,
  tengu_slate_prism: true,
}

function getLocalGateDefault(feature: string): unknown | undefined {
  if (process.env.CLAUDE_CODE_DISABLE_LOCAL_GATES) {
    return undefined
  }
  return LOCAL_GATE_DEFAULTS[feature]
}

function resolveLocalFeatureValue<T>(feature: string, defaultValue: T): T {
  const overrides = getEnvOverrides()
  if (overrides && feature in overrides) {
    return overrides[feature] as T
  }
  const configOverrides = getConfigOverrides()
  if (configOverrides && feature in configOverrides) {
    return configOverrides[feature] as T
  }
  const localDefault = getLocalGateDefault(feature)
  if (localDefault !== undefined) {
    return localDefault as T
  }
  return defaultValue
}

export function getApiBaseUrlHost(): string | undefined {
  return undefined
}

export const initializeGrowthBook = memoize(async (): Promise<null> => {
  return null
})

export async function getFeatureValue_DEPRECATED<T>(
  feature: string,
  defaultValue: T,
): Promise<T> {
  return resolveLocalFeatureValue(feature, defaultValue)
}

export function getFeatureValue_CACHED_MAY_BE_STALE<T>(
  feature: string,
  defaultValue: T,
): T {
  return resolveLocalFeatureValue(feature, defaultValue)
}

export function getFeatureValue_CACHED_WITH_REFRESH<T>(
  feature: string,
  defaultValue: T,
  _refreshIntervalMs?: number,
): T {
  return resolveLocalFeatureValue(feature, defaultValue)
}

export function checkStatsigFeatureGate_CACHED_MAY_BE_STALE(
  feature: string,
): boolean {
  return Boolean(resolveLocalFeatureValue(feature, false))
}

export async function checkSecurityRestrictionGate(
  feature: string,
  defaultValue = false,
): Promise<boolean> {
  return Boolean(resolveLocalFeatureValue(feature, defaultValue))
}

export async function checkGate_CACHED_OR_BLOCKING(
  feature: string,
): Promise<boolean> {
  return Boolean(resolveLocalFeatureValue(feature, false))
}

export function refreshGrowthBookAfterAuthChange(): void {}

export function resetGrowthBook(): void {
  envOverrides = null
  envOverridesParsed = false
}

export async function refreshGrowthBookFeatures(): Promise<void> {}

export function setupPeriodicGrowthBookRefresh(): void {}

export function stopPeriodicGrowthBookRefresh(): void {}

export async function getDynamicConfig_BLOCKS_ON_INIT<T>(
  feature: string,
  defaultValue: T,
): Promise<T> {
  return resolveLocalFeatureValue(feature, defaultValue)
}

export function getDynamicConfig_CACHED_MAY_BE_STALE<T>(
  feature: string,
  defaultValue: T,
): T {
  return resolveLocalFeatureValue(feature, defaultValue)
}
