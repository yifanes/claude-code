/**
 * Cross-session peer discovery — stripped in hardened self-use build
 * (UDS/LAN pipes and Remote Control bridge disabled).
 */

export type PeerSession = {
  id: string
  name: string
  cwd?: string
  transport: 'uds' | 'bridge'
  address: string
}

export async function discoverPeerSessions(): Promise<PeerSession[]> {
  return []
}

export async function sendToPeerSession(
  _peerId: string,
  _message: string,
): Promise<{ ok: boolean; error?: string }> {
  return {
    ok: false,
    error: 'Peer sessions are disabled in this hardened build.',
  }
}

export async function postInterClaudeMessage(
  _target: string,
  _message: string,
  _opts?: Record<string, unknown>,
): Promise<{ ok: boolean; error?: string }> {
  return {
    ok: false,
    error: 'Peer sessions are disabled in this hardened build.',
  }
}
