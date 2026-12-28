/**
 * Langfuse client — stripped in hardened self-use build.
 */

export function isLangfuseEnabled(): boolean {
  return false
}

export function getLangfuseProcessor(): null {
  return null
}

export function initLangfuse(): boolean {
  return false
}

export async function flushLangfuse(): Promise<void> {}

export async function shutdownLangfuse(): Promise<void> {}
