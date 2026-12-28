/**
 * REPL Bridge types — Remote Control runtime stripped in hardened self-use build.
 */

import type {
  SDKControlRequest,
  SDKControlResponse,
  SDKMessage,
} from '../entrypoints/agentSdkTypes.js'
import type { Message } from '../types/message.js'

export type ReplBridgeHandle = {
  bridgeSessionId: string
  environmentId: string
  sessionIngressUrl: string
  writeMessages(messages: Message[]): void
  writeSdkMessages(messages: SDKMessage[]): void
  markTranscriptReset?(): void
  sendControlRequest(request: SDKControlRequest): void
  sendControlResponse(response: SDKControlResponse): void
  sendControlCancelRequest(requestId: string): void
  sendResult(): void
  teardown(): Promise<void>
}

export type BridgeState = 'ready' | 'connected' | 'reconnecting' | 'failed'
