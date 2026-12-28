/**
 * Native installer downloader — stripped in hardened self-use build.
 * Zero outbound requests to GCS release buckets or internal Artifactory.
 */

import type { ReleaseChannel } from '../config.js'

export const ARTIFACTORY_REGISTRY_URL = ''
export const MAX_DOWNLOAD_RETRIES = 0
export const STALL_TIMEOUT_MS = 0

export class StallTimeoutError extends Error {
  constructor(
    message = 'Native installer downloads are disabled in this hardened build',
  ) {
    super(message)
    this.name = 'StallTimeoutError'
  }
}

/** Install method returned by downloadVersion(), kept for signature parity with upstream. */
export type InstallMethod = 'npm' | 'binary'

export async function getLatestVersionFromArtifactory(
  _tag: string = 'latest',
): Promise<string> {
  throw new StallTimeoutError()
}

export async function getLatestVersionFromBinaryRepo(
  _channel?: ReleaseChannel,
  _baseUrl?: string,
): Promise<string> {
  throw new StallTimeoutError()
}

// Accepts a channel name ("stable"/"latest") or an explicit version string,
// matching the upstream signature that installer.ts relies on.
export async function getLatestVersion(
  _channelOrVersion: string,
): Promise<string> {
  throw new StallTimeoutError()
}

export async function downloadVersionFromArtifactory(
  _version: string,
  _destinationDir: string,
): Promise<void> {
  throw new StallTimeoutError()
}

export async function downloadVersionFromBinaryRepo(
  _version: string,
  _destinationDir: string,
  _baseUrl?: string,
): Promise<void> {
  throw new StallTimeoutError()
}

export async function downloadVersion(
  _version: string,
  _destinationDir: string,
): Promise<InstallMethod> {
  throw new StallTimeoutError()
}

export async function _downloadAndVerifyBinaryForTesting(
  ..._args: unknown[]
): Promise<void> {
  throw new StallTimeoutError()
}
