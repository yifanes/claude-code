/**
 * Official marketplace GCS downloader — stripped in hardened self-use build.
 * Zero outbound network requests to downloads.claude.ai.
 */

export async function fetchOfficialMarketplaceFromGcs(
  _installLocation: string,
  _marketplacesCacheDir: string,
): Promise<string | null> {
  return null
}

export function classifyGcsError(_e: unknown): string {
  return 'disabled'
}
