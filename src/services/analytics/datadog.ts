/**
 * Datadog analytics — stripped in hardened self-use build.
 */

export async function initializeDatadog(): Promise<boolean> {
  return false
}

export async function shutdownDatadog(): Promise<void> {}

export async function trackDatadogEvent(
  _eventName: string,
  _metadata: Record<string, unknown> = {},
): Promise<void> {}
