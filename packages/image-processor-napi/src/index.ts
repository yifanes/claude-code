import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharpModule from 'sharp'

export const sharp = sharpModule

interface NativeModule {
  hasClipboardImage(): boolean
  readClipboardImage(
    maxWidth?: number,
    maxHeight?: number,
  ): {
    png: Buffer
    width: number
    height: number
    originalWidth: number
    originalHeight: number
  } | null
}

function createDarwinNativeModule(): NativeModule {
  return {
    hasClipboardImage(): boolean {
      try {
        const result = spawnSync(
          'osascript',
          [
            '-e',
            'try\nthe clipboard as «class PNGf»\nreturn "yes"\non error\nreturn "no"\nend try',
          ],
          { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] },
        )
        return result.status === 0 && (result.stdout ?? '').trim() === 'yes'
      } catch {
        return false
      }
    },

    readClipboardImage(maxWidth?: number, maxHeight?: number) {
      let tempDir: string | null = null
      try {
        // Create a private 0o700 temp directory to avoid predictable /tmp races
        tempDir = mkdtempSync(join(tmpdir(), 'claude-clip-'))
        const tmpPath = join(tempDir, 'clipboard.png')
        const escapedPath = tmpPath.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
        const script = `
set png_data to (the clipboard as «class PNGf»)
set fp to open for access POSIX file "${escapedPath}" with write permission
write png_data to fp
close access fp
return "${escapedPath}"
`
        const result = spawnSync('osascript', ['-e', script], {
          stdio: ['ignore', 'pipe', 'pipe'],
        })

        if (result.status !== 0) {
          return null
        }

        const buffer: Buffer = readFileSync(tmpPath)
        if (buffer.length === 0) {
          return null
        }

        // Read PNG dimensions from IHDR chunk
        let width = 0
        let height = 0
        if (
          buffer.length > 24 &&
          buffer[12] === 0x49 &&
          buffer[13] === 0x48 &&
          buffer[14] === 0x44 &&
          buffer[15] === 0x52
        ) {
          width = buffer.readUInt32BE(16)
          height = buffer.readUInt32BE(20)
        }

        const originalWidth = width
        const originalHeight = height

        if (maxWidth && maxHeight) {
          if (width > maxWidth || height > maxHeight) {
            const scale = Math.min(maxWidth / width, maxHeight / height)
            width = Math.round(width * scale)
            height = Math.round(height * scale)
          }
        }

        return {
          png: buffer,
          width,
          height,
          originalWidth,
          originalHeight,
        }
      } catch {
        return null
      } finally {
        if (tempDir) {
          try {
            rmSync(tempDir, { recursive: true, force: true })
          } catch {
            // ignore cleanup errors
          }
        }
      }
    },
  }
}

export function getNativeModule(): NativeModule | null {
  if (process.platform === 'darwin') {
    return createDarwinNativeModule()
  }
  return null
}

export default sharp
