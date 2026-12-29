#!/usr/bin/env bun
/**
 * Download the official ripgrep release binary into src/utils/vendor/ripgrep/
 * so `bun run build` / `build:vite` bundles it into dist/vendor/ripgrep/ and
 * the installed CLI does not depend on a system-wide `rg`.
 *
 *   bun run vendor:rg            # download if missing
 *   bun run vendor:rg -- --force # re-download even if present
 *
 * The vendor directory is gitignored (binary), so re-run this after a
 * `git clean -xdf`.
 */
import { chmodSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

const REPO_ROOT = join(import.meta.dir, '..')
const VENDOR_ROOT = join(REPO_ROOT, 'src', 'utils', 'vendor', 'ripgrep')

function targetTriple(): { arch: string; platform: string; asset: string } {
  const arch =
    process.arch === 'arm64'
      ? 'aarch64'
      : process.arch === 'x64'
        ? 'x86_64'
        : ''
  const platform = process.platform
  if (!arch || !(platform === 'darwin' || platform === 'linux')) {
    throw new Error(`Unsupported platform: ${process.platform}-${process.arch}`)
  }
  // ripgrep ships `…-aarch64-apple-darwin` and `…-x86_64-unknown-linux-musl`.
  const asset =
    platform === 'darwin'
      ? `${arch}-apple-darwin`
      : `${arch}-unknown-linux-musl`
  // The CLI looks the binary up at vendor/ripgrep/<process.arch>-<process.platform>/rg.
  return { arch: process.arch, platform, asset }
}

async function sha256(bytes: ArrayBuffer): Promise<string> {
  return new Bun.CryptoHasher('sha256').update(bytes).digest('hex')
}

async function main() {
  const force = process.argv.includes('--force')
  const { arch, platform, asset } = targetTriple()
  const dest = join(VENDOR_ROOT, `${arch}-${platform}`, 'rg')

  if (!force && existsSync(dest)) {
    console.log(`ripgrep already present at ${dest}`)
    return
  }

  console.log('Resolving latest ripgrep release…')
  const release = (await (
    await fetch(
      'https://api.github.com/repos/BurntSushi/ripgrep/releases/latest',
      {
        headers: { 'user-agent': 'ccx-vendor-ripgrep' },
      },
    )
  ).json()) as {
    tag_name: string
    assets: Array<{ name: string; browser_download_url: string }>
  }

  const tarball = release.assets.find(a => a.name.endsWith(`-${asset}.tar.gz`))
  if (!tarball) throw new Error(`No asset for ${asset} in ${release.tag_name}`)

  console.log(`Downloading ${tarball.name}`)
  const bytes = await (await fetch(tarball.browser_download_url)).arrayBuffer()
  const expected = (
    await (await fetch(`${tarball.browser_download_url}.sha256`)).text()
  )
    .trim()
    .split(/\s+/)[0]
  const actual = await sha256(bytes)
  if (expected !== actual) {
    throw new Error(`sha256 mismatch: expected ${expected}, got ${actual}`)
  }
  console.log(`sha256 OK (${actual})`)

  const tmp = join(import.meta.dir, '..', '.rg-download')
  await Bun.write(join(tmp, 'rg.tar.gz'), bytes)
  const extract = Bun.spawnSync(['tar', 'xzf', 'rg.tar.gz'], { cwd: tmp })
  if (!extract.success)
    throw new Error(`tar failed: ${extract.stderr.toString()}`)

  // The tarball layout is ripgrep-<ver>-<triple>/rg; find the binary.
  const found = Array.from(
    new Bun.Glob('*/rg').scanSync({ cwd: tmp, onlyFiles: true }),
  )
  const extracted = Array.from(found)[0]
  if (!extracted) throw new Error('rg binary not found in tarball')

  mkdirSync(join(VENDOR_ROOT, `${arch}-${platform}`), { recursive: true })
  await Bun.write(dest, Bun.file(join(tmp, extracted)))
  chmodSync(dest, 0o755)
  Bun.spawnSync(['rm', '-rf', tmp])

  const version = Bun.spawnSync([dest, '--version']).stdout.toString().trim()
  console.log(`Installed ${version} → ${dest}`)
}

main().catch(err => {
  console.error(err instanceof Error ? err.message : String(err))
  process.exit(1)
})
