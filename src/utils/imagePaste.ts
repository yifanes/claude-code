import { feature } from 'bun:bundle'
import { randomBytes } from 'crypto'
import { execa } from 'execa'
import { mkdtemp, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { basename, extname, isAbsolute, join } from 'path'
import { getFeatureValue_CACHED_MAY_BE_STALE } from '../services/analytics/growthbook.js'
import { getImageProcessor } from '@claude-code-best/builtin-tools/tools/FileReadTool/imageProcessor.js'
import { execFileNoThrowWithCwd } from './execFileNoThrow.js'
import { getFsImplementation } from './fsOperations.js'
import {
  detectImageFormatFromBase64,
  type ImageDimensions,
  ImageResizeError,
  maybeResizeAndDownsampleImageBuffer,
} from './imageResizer.js'
import { logError } from './log.js'

// Native NSPasteboard reader. GrowthBook gate tengu_collage_kaleidoscope is
// a kill switch (default on). Falls through to osascript when off.
// The gate string is inlined at each callsite INSIDE the feature() condition
// — module-scope helpers are NOT tree-shaken (see docs/feature-gating.md).

type SupportedPlatform = 'darwin' | 'linux' | 'win32'

// Threshold in characters for when to consider text a "large paste"
export const PASTE_THRESHOLD = 800
function getClipboardCommands(screenshotPath: string) {
  const platform = process.platform as SupportedPlatform

  // Platform-specific clipboard commands. `screenshotPath` is a fresh file in
  // a per-paste temp directory (see readClipboardImage).
  const commands: Record<
    SupportedPlatform,
    {
      checkImage: string
      saveImage: string
      getPath: string
    }
  > = {
    darwin: {
      checkImage: `osascript -e 'the clipboard as «class PNGf»'`,
      saveImage: `osascript -e 'set png_data to (the clipboard as «class PNGf»)' -e 'set fp to open for access POSIX file "${screenshotPath}" with write permission' -e 'set eof fp to 0' -e 'write png_data to fp' -e 'close access fp'`,
      getPath: `osascript -e 'get POSIX path of (the clipboard as «class furl»)'`,
    },
    linux: {
      checkImage:
        'xclip -selection clipboard -t TARGETS -o 2>/dev/null | grep -E "image/(png|jpeg|jpg|gif|webp|bmp)" || wl-paste -l 2>/dev/null | grep -E "image/(png|jpeg|jpg|gif|webp|bmp)"',
      saveImage: `xclip -selection clipboard -t image/png -o > "${screenshotPath}" 2>/dev/null || wl-paste --type image/png > "${screenshotPath}" 2>/dev/null || xclip -selection clipboard -t image/bmp -o > "${screenshotPath}" 2>/dev/null || wl-paste --type image/bmp > "${screenshotPath}"`,
      getPath:
        'xclip -selection clipboard -t text/plain -o 2>/dev/null || wl-paste 2>/dev/null',
    },
    win32: {
      checkImage:
        'powershell -NoProfile -Command "(Get-Clipboard -Format Image) -ne $null"',
      saveImage: `powershell -NoProfile -Command "$img = Get-Clipboard -Format Image; if ($img) { $img.Save('${screenshotPath.replace(/\\/g, '\\\\')}', [System.Drawing.Imaging.ImageFormat]::Png) }"`,
      getPath: 'powershell -NoProfile -Command "Get-Clipboard"',
    },
  }

  return commands[platform] || commands.linux
}

export type ImageWithDimensions = {
  base64: string
  mediaType: string
  dimensions?: ImageDimensions
}

/**
 * Outcome of reading an image from the clipboard. `no-image` means the
 * clipboard genuinely has no image; `error` means there was one but we failed
 * to save/process it — callers must not report that as "no image".
 */
export type ClipboardImageResult =
  | ({ kind: 'image' } & ImageWithDimensions)
  | { kind: 'no-image'; reason: string }
  | { kind: 'error'; message: string }

function firstLine(text: string | undefined): string {
  return (text ?? '').trim().split('\n')[0]?.trim() ?? ''
}

/**
 * Check if clipboard contains an image without retrieving it.
 */
export async function hasImageInClipboard(): Promise<boolean> {
  if (process.platform !== 'darwin') {
    return false
  }
  if (
    feature('NATIVE_CLIPBOARD_IMAGE') &&
    getFeatureValue_CACHED_MAY_BE_STALE('tengu_collage_kaleidoscope', true)
  ) {
    // Native NSPasteboard check (~0.03ms warm). Fall through to osascript
    // when the module/export is missing. Catch a throw too: it would surface
    // as an unhandled rejection in useClipboardImageHint's setTimeout.
    try {
      const { getNativeModule } = await import('image-processor-napi')
      const nativeModule = getNativeModule()
      if (nativeModule && 'hasClipboardImage' in nativeModule) {
        const hasImage = (nativeModule as unknown as Record<string, Function>)
          .hasClipboardImage
        if (hasImage) return hasImage()
      }
    } catch (e) {
      logError(e as Error)
    }
  }
  const result = await execFileNoThrowWithCwd('osascript', [
    '-e',
    'the clipboard as «class PNGf»',
  ])
  return result.code === 0
}

/**
 * Reads an image from the clipboard with a truthful outcome.
 *
 * Each call saves into its own temp directory. The previous implementation
n * used one fixed filename shared by every Claude Code instance on the machine:
 * AppleScript's `write` does not truncate, so a larger leftover produced a
 * corrupt PNG; a read-only leftover made every later paste fail; and two
 * presses racing on the same file surfaced as a bogus "No image found".
 */
export async function readClipboardImage(): Promise<ClipboardImageResult> {
  const platform = process.platform as SupportedPlatform
  // Use CLAUDE_CODE_TMPDIR if set, otherwise fall back to platform defaults.
  // tmpdir() honors $TMPDIR so non-/tmp environments (Termux/Android, containers) work out of the box.
  const baseTmpDir =
    process.env.CLAUDE_CODE_TMPDIR ||
    (platform === 'win32' ? process.env.TEMP || 'C:\\Temp' : tmpdir())
  let tempDir: string | undefined
  try {
    tempDir = await mkdtemp(join(baseTmpDir, 'claude-clipboard-'))
    const { checkImage, saveImage } = getClipboardCommands(
      join(tempDir, 'screenshot.png'),
    )

    // Check if clipboard has image
    const checkResult = await execa(checkImage, {
      shell: true,
      reject: false,
    })
    if (checkResult.exitCode !== 0) {
      return {
        kind: 'no-image',
        reason:
          firstLine(checkResult.stderr) || `exit code ${checkResult.exitCode}`,
      }
    }

    // Save the image
    const saveResult = await execa(saveImage, {
      shell: true,
      reject: false,
    })
    if (saveResult.exitCode !== 0) {
      return {
        kind: 'error',
        message: `could not save the clipboard image (${firstLine(saveResult.stderr) || `exit code ${saveResult.exitCode}`})`,
      }
    }

    return {
      kind: 'image',
      ...(await processImageBuffer(
        await readFileBytes(join(tempDir, 'screenshot.png')),
        'png',
      )),
    }
  } catch (error) {
    return {
      kind: 'error',
      message: error instanceof Error ? error.message : String(error),
    }
  } finally {
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true })
    }
  }
}

/**
 * Loads an image file for the API: converts BMP to PNG (not API-supported,
 * WSL2 writes BMP by default), caps size/dimensions, detects the real format.
 * Throws ImageResizeError with a user-facing message when the image cannot be
 * brought within limits.
 */
async function processImageBuffer(
  imageBuffer: Buffer,
  ext: string,
): Promise<ImageWithDimensions> {
  if (imageBuffer.length === 0) {
    throw new ImageResizeError('Image file is empty (0 bytes)')
  }

  // BMP is not supported by the API — convert to PNG via Sharp.
  const isBmp =
    imageBuffer.length >= 2 &&
    imageBuffer[0] === 0x42 &&
    imageBuffer[1] === 0x4d
  const normalized = isBmp ? await bmpToPng(imageBuffer) : imageBuffer

  // Resize if needed to stay under 5MB API limit
  const resized = await maybeResizeAndDownsampleImageBuffer(
    normalized,
    normalized.length,
    ext,
  )
  const base64Image = resized.buffer.toString('base64')

  // Detect format from magic bytes
  const mediaType = detectImageFormatFromBase64(base64Image)

  return {
    base64: base64Image,
    mediaType,
    dimensions: resized.dimensions,
  }
}

async function readFileBytes(path: string): Promise<Buffer> {
  try {
    return getFsImplementation().readFileBytesSync(path)
  } catch (error) {
    throw new Error(
      `could not read the saved clipboard image (${error instanceof Error ? error.message : String(error)})`,
    )
  }
}

async function bmpToPng(imageBuffer: Buffer): Promise<Buffer> {
  const sharp = await getImageProcessor()
  return sharp(imageBuffer).png().toBuffer()
}

/**
 * Convenience wrapper that drops the failure reason. Prefer readClipboardImage()
 * when the UI should tell "no image" apart from "could not process".
 */
export async function getImageFromClipboard(): Promise<ImageWithDimensions | null> {
  const result = await readClipboardImage()
  return result.kind === 'image' ? result : null
}

export async function getImagePathFromClipboard(): Promise<string | null> {
  const { getPath } = getClipboardCommands('unused')

  try {
    // Try to get text from clipboard
    const result = await execa(getPath, {
      shell: true,
      reject: false,
    })
    if (result.exitCode !== 0 || !result.stdout) {
      return null
    }
    return result.stdout.trim()
  } catch (e) {
    logError(e as Error)
    return null
  }
}

/**
 * Regex pattern to match supported image file extensions. Kept in sync with
 * MIME_BY_EXT in BriefTool/upload.ts — attachments.ts uses this to set isImage
 * on the wire, and remote viewers fetch /preview iff isImage is true. An ext
 * here but not in MIME_BY_EXT (e.g. bmp) uploads as octet-stream and has no
 * /preview variant → broken thumbnail.
 */
export const IMAGE_EXTENSION_REGEX = /\.(png|jpe?g|gif|webp)$/i

/**
 * Remove outer single or double quotes from a string
 * @param text Text to clean
 * @returns Text without outer quotes
 */
function removeOuterQuotes(text: string): string {
  if (
    (text.startsWith('"') && text.endsWith('"')) ||
    (text.startsWith("'") && text.endsWith("'"))
  ) {
    return text.slice(1, -1)
  }
  return text
}

/**
 * Remove shell escape backslashes from a path (for macOS/Linux/WSL)
 * On Windows systems, this function returns the path unchanged
 * @param path Path that might contain shell-escaped characters
 * @returns Path with escape backslashes removed (on macOS/Linux/WSL only)
 */
function stripBackslashEscapes(path: string): string {
  const platform = process.platform as SupportedPlatform

  // On Windows, don't remove backslashes as they're part of the path
  if (platform === 'win32') {
    return path
  }

  // On macOS/Linux/WSL, handle shell-escaped paths
  // Double-backslashes (\\) represent actual backslashes in the filename
  // Single backslashes followed by special chars are shell escapes

  // First, temporarily replace double backslashes with a placeholder
  // Use random salt to prevent injection attacks where path contains literal placeholder
  const salt = randomBytes(8).toString('hex')
  const placeholder = `__DOUBLE_BACKSLASH_${salt}__`
  const withPlaceholder = path.replace(/\\\\/g, placeholder)

  // Remove single backslashes that are shell escapes
  // This handles cases like "name\ \(15\).png" -> "name (15).png"
  const withoutEscapes = withPlaceholder.replace(/\\(.)/g, '$1')

  // Replace placeholders back to single backslashes
  return withoutEscapes.replace(new RegExp(placeholder, 'g'), '\\')
}

/**
 * Check if a given text represents an image file path
 * @param text Text to check
 * @returns Boolean indicating if text is an image path
 */
export function isImageFilePath(text: string): boolean {
  const cleaned = removeOuterQuotes(text.trim())
  const unescaped = stripBackslashEscapes(cleaned)
  return IMAGE_EXTENSION_REGEX.test(unescaped)
}

/**
 * Clean and normalize a text string that might be an image file path
 * @param text Text to process
 * @returns Cleaned text with quotes removed, whitespace trimmed, and shell escapes removed, or null if not an image path
 */
export function asImageFilePath(text: string): string | null {
  const cleaned = removeOuterQuotes(text.trim())
  const unescaped = stripBackslashEscapes(cleaned)

  if (IMAGE_EXTENSION_REGEX.test(unescaped)) {
    return unescaped
  }

  return null
}

/**
 * Try to find and read an image file, falling back to clipboard search
 * @param text Pasted text that might be an image filename or path
 * @returns Object containing the image path and base64 data, or null if not found
 */
export async function tryReadImageFromPath(
  text: string,
): Promise<(ImageWithDimensions & { path: string }) | null> {
  // Strip terminal added spaces or quotes to dragged in paths
  const cleanedPath = asImageFilePath(text)

  if (!cleanedPath) {
    return null
  }

  const imagePath = cleanedPath
  let imageBuffer

  try {
    if (isAbsolute(imagePath)) {
      imageBuffer = getFsImplementation().readFileBytesSync(imagePath)
    } else {
      // VSCode Terminal just grabs the text content which is the filename
      // instead of getting the full path of the file pasted with cmd-v. So
      // we check if it matches the filename of the image in the clipboard.
      const clipboardPath = await getImagePathFromClipboard()
      if (clipboardPath && imagePath === basename(clipboardPath)) {
        imageBuffer = getFsImplementation().readFileBytesSync(clipboardPath)
      }
    }
  } catch (e) {
    logError(e as Error)
    return null
  }
  if (!imageBuffer) {
    return null
  }

  const ext = extname(imagePath).slice(1).toLowerCase() || 'png'
  const processed = await processImageBuffer(imageBuffer, ext)
  return {
    path: imagePath,
    base64: processed.base64,
    mediaType: processed.mediaType,
    dimensions: processed.dimensions,
  }
}
