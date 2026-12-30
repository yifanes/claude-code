export const PRODUCT_URL = 'https://github.com/claude-code-best/claude-code'

/**
 * Binary name this build is installed as. Must match package.json "bin".
 * Used in user-facing hints (resume hints, tips); keep in sync when renaming.
 */
export const CLI_NAME = 'ccx'

// Claude Code Remote session URLs
export const CLAUDE_AI_BASE_URL = 'https://claude.ai'
export const CLAUDE_AI_STAGING_BASE_URL = 'https://claude-ai.staging.ant.dev'
export const CLAUDE_AI_LOCAL_BASE_URL = 'http://localhost:4000'

/**
 * Determine if we're in a staging environment for remote sessions.
 * Checks session ID format and ingress URL.
 */
export function isRemoteSessionStaging(
  sessionId?: string,
  ingressUrl?: string,
): boolean {
  return (
    sessionId?.includes('_staging_') === true ||
    ingressUrl?.includes('staging') === true
  )
}

/**
 * Determine if we're in a local-dev environment for remote sessions.
 * Checks session ID format (e.g. `session_local_...`) and ingress URL.
 */
export function isRemoteSessionLocal(
  sessionId?: string,
  ingressUrl?: string,
): boolean {
  return (
    sessionId?.includes('_local_') === true ||
    ingressUrl?.includes('localhost') === true
  )
}

/**
 * Get the base URL for Claude AI based on environment.
 * For localhost, derives the base URL from the ingress URL to preserve the
 * actual server port instead of using the hardcoded default (4000).
 */
export function getClaudeAiBaseUrl(
  sessionId?: string,
  ingressUrl?: string,
): string {
  if (isRemoteSessionLocal(sessionId, ingressUrl)) {
    // If an ingress URL is available, extract its origin to keep the correct port.
    // Self-hosted servers may run on any port (default 3000), not just 4000.
    if (ingressUrl) {
      try {
        const parsed = new URL(ingressUrl)
        return parsed.origin
      } catch {
        // Fall through to default
      }
    }
    return CLAUDE_AI_LOCAL_BASE_URL
  }
  if (isRemoteSessionStaging(sessionId, ingressUrl)) {
    return CLAUDE_AI_STAGING_BASE_URL
  }
  return CLAUDE_AI_BASE_URL
}

/**
 * claude.ai/code URL for a session. `cse_*` session ids are mapped to the
 * `session_*` form the web app expects (the GrowthBook-gated shim from the
 * former bridge is gone; the mapping is now unconditional, which only
 * affects URLs printed for remote sessions).
 */
export function getRemoteSessionUrl(
  sessionId: string,
  ingressUrl?: string,
): string {
  const compatId = sessionId.startsWith('cse_')
    ? 'session_' + sessionId.slice('cse_'.length)
    : sessionId
  const bridgeBaseUrl = process.env.CLAUDE_BRIDGE_BASE_URL
  if (bridgeBaseUrl) {
    const base = bridgeBaseUrl.replace(/\/+$/, '')
    return `${base}/code/${compatId}`
  }
  const baseUrl = getClaudeAiBaseUrl(compatId, ingressUrl)
  return `${baseUrl}/code/${compatId}`
}
