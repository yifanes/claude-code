/**
 * REPL Bridge initializer — permanently disabled in hardened self-use build.
 */

import type {
  SDKControlResponse,
  SDKUserMessage,
} from '../entrypoints/agentSdkTypes.js'
import type { BridgeState, ReplBridgeHandle } from './replBridge.js'

export type InitBridgeOptions = {
  onInboundMessage?: (msg: SDKUserMessage) => void
  onPermissionResponse?: (response: SDKControlResponse) => void
  onInterrupt?: () => void
  onSetModel?: (model: string) => void
  onSetMaxThinkingTokens?: (maxTokens: number | null) => void
  onStateChange?: (state: BridgeState, detail?: string) => void
  [key: string]: unknown
}

export async function initReplBridge(
  options: InitBridgeOptions,
): Promise<ReplBridgeHandle | null> {
  options.onStateChange?.(
    'failed',
    'Remote Control / Bridge is disabled in this hardened self-use build.',
  )
  return null
}
