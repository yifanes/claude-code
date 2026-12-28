/**
 * Remote Control / Bridge feature gates — permanently disabled in hardened self-use build.
 */

export function isBridgeEnabled(): boolean {
  return false
}

export async function isBridgeEnabledBlocking(): Promise<boolean> {
  return false
}

export async function getBridgeDisabledReason(): Promise<string | null> {
  return 'Remote Control / Bridge is disabled in this hardened self-use build.'
}

export function isEnvLessBridgeEnabled(): boolean {
  return false
}

export function isCseShimEnabled(): boolean {
  return false
}

export function checkBridgeMinVersion(): string | null {
  return 'Remote Control / Bridge is disabled in this hardened self-use build.'
}

export function getCcrAutoConnectDefault(): boolean {
  return false
}

export function isCcrMirrorEnabled(): boolean {
  return false
}
