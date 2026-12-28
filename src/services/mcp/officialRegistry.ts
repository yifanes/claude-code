/**
 * Official MCP registry prefetch — stripped in hardened self-use build.
 * Zero outbound network requests to api.anthropic.com/mcp-registry.
 */

export async function prefetchOfficialMcpUrls(): Promise<void> {}

export function isOfficialMcpUrl(_normalizedUrl: string): boolean {
  return false
}

export function resetOfficialMcpUrlsForTesting(): void {}
