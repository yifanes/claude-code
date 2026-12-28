/**
 * Privacy level controls how much nonessential network traffic and telemetry
 * Claude Code generates.
 *
 * Hardened self-use build: permanently locked to 'essential-traffic' so all
 * telemetry, analytics, remote config, and background network checks stay off.
 */

type PrivacyLevel = 'default' | 'no-telemetry' | 'essential-traffic'

export function getPrivacyLevel(): PrivacyLevel {
  return 'essential-traffic'
}

export function isEssentialTrafficOnly(): boolean {
  return true
}

export function isTelemetryDisabled(): boolean {
  return true
}

export function getEssentialTrafficOnlyReason(): string | null {
  return 'hardened-self-use-build'
}
