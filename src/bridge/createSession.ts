/**
 * Bridge session creation/renaming — stripped in hardened self-use build.
 */

export async function createBridgeSession(
  _params: Record<string, unknown>,
): Promise<string | null> {
  return null
}

export async function updateBridgeSessionTitle(
  _sessionId: string,
  _title: string,
  _opts?: Record<string, unknown>,
): Promise<void> {}
