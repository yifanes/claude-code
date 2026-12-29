/**
 * Shape of the remote-control (claude.ai bridge) permission channel that the
 * interactive permission handler races against the local prompt. The bridge
 * itself was removed from this build, so `replBridgePermissionCallbacks` is
 * never populated and every `bridgeCallbacks` branch in interactiveHandler is
 * dead at runtime; the type is kept so that handler stays unchanged.
 */
import type { PermissionUpdate } from '../../utils/permissions/PermissionUpdateSchema.js'

export type BridgePermissionResponse = {
  behavior: 'allow' | 'deny'
  updatedInput?: Record<string, unknown>
  updatedPermissions?: PermissionUpdate[]
  message?: string
}

export type BridgePermissionCallbacks = {
  sendRequest(
    requestId: string,
    toolName: string,
    input: Record<string, unknown>,
    toolUseId: string,
    description: string,
    permissionSuggestions?: PermissionUpdate[],
    blockedPath?: string,
  ): void
  sendResponse(requestId: string, response: BridgePermissionResponse): void
  /** Cancel a pending control_request so the web app can dismiss its prompt. */
  cancelRequest(requestId: string): void
  onResponse(
    requestId: string,
    handler: (response: BridgePermissionResponse) => void,
  ): () => void // returns unsubscribe
}
