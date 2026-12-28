#!/usr/bin/env bun
/**
 * Fail fast when the running Bun is too old for this project.
 *
 * `import { feature } from 'bun:bundle'` and the `--feature` CLI flag are only
 * recognized by newer Bun releases. On older versions every `bun:bundle` import
 * fails with a misleading "Cannot find package 'bundle'", `--feature X` is
 * parsed as a script name ("Script not found"), and Bun.build chokes on
 * feature-gated require() calls that should have been dead-code-eliminated.
 *
 * The minimum version is read from package.json `engines.bun` (single source
 * of truth; keep .tool-versions in sync).
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

type Semver = { major: number; minor: number; patch: number }

function parseSemver(version: string): Semver | null {
  const match = version.trim().match(/^(\d+)\.(\d+)\.(\d+)/)
  if (!match) return null
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  }
}

function compareSemver(a: Semver, b: Semver): number {
  for (const key of ['major', 'minor', 'patch'] as const) {
    if (a[key] !== b[key]) return a[key] - b[key]
  }
  return 0
}

/** Minimum Bun version declared in package.json `engines.bun` (e.g. ">=1.3.13"). */
export function getMinimumBunVersion(): string {
  const here = dirname(fileURLToPath(import.meta.url))
  const pkg = JSON.parse(
    readFileSync(join(here, '..', 'package.json'), 'utf8'),
  ) as {
    engines?: { bun?: string }
  }
  const range = pkg.engines?.bun ?? ''
  const match = range.match(/\d+\.\d+\.\d+/)
  if (!match) {
    throw new Error(
      `package.json engines.bun is missing or unparsable: "${range}"`,
    )
  }
  return match[0]
}

/**
 * Throws a descriptive error when `Bun.version` is below the declared minimum.
 * No-op when the check passes.
 */
export function assertBunVersion(): void {
  const min = getMinimumBunVersion()
  const current = parseSemver(Bun.version)
  const required = parseSemver(min)
  if (!current || !required) return
  if (compareSemver(current, required) >= 0) return
  throw new Error(
    `Bun ${min} or newer is required (package.json engines.bun), but found Bun ${Bun.version} at ${process.execPath}.\n` +
      `  This project relies on \`bun:bundle\` / \`--feature\`, which older Bun releases do not support.\n` +
      `  Upgrade with \`bun upgrade\` or install the pinned version from .tool-versions.`,
  )
}
