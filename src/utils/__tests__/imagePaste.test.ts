import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import { readdirSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import sharp from 'sharp'
import { logMock } from '../../../tests/mocks/log'
import { debugMock } from '../../../tests/mocks/debug'

// Shared mocks — registered before anything that pulls bootstrap/state.ts.
mock.module('bun:bundle', () => ({ feature: (_name: string) => false }))
mock.module('src/utils/log.ts', logMock)
mock.module('src/utils/debug.ts', debugMock)
mock.module('src/services/analytics/growthbook.js', () => ({
  getFeatureValue_CACHED_MAY_BE_STALE: (_key: string, defaultValue: unknown) =>
    defaultValue,
}))
mock.module('src/utils/execFileNoThrow.ts', () => ({
  execFileNoThrowWithCwd: async () => ({ code: 1, stdout: '', stderr: '' }),
}))
mock.module('src/utils/fsOperations.ts', () => ({
  getFsImplementation: () => ({
    readFileBytesSync: (path: string) => readFileSync(path),
  }),
}))

// Image processor: real sharp (available in the repo), or forced failure.
let imageProcessorAvailable = true
mock.module(
  '@claude-code-best/builtin-tools/tools/FileReadTool/imageProcessor.js',
  () => ({
    getImageProcessor: async () => {
      if (!imageProcessorAvailable) {
        throw new Error(
          'Could not load the sharp module using the darwin-arm64 runtime',
        )
      }
      return sharp
    },
  }),
)

// execa stands in for the osascript round-trips. "save" writes the canned PNG
// to whatever path the command carries, like the real AppleScript does.
type ExecaState = {
  checkExit: number
  checkStderr: string
  saveExit: number
  savedBytes: Buffer
  savedPaths: string[]
}
const execaState: ExecaState = {
  checkExit: 0,
  checkStderr: '',
  saveExit: 0,
  savedBytes: Buffer.alloc(0),
  savedPaths: [],
}
mock.module('execa', () => ({
  execa: async (command: string) => {
    const isSave = command.includes('set png_data')
    if (!isSave) {
      return {
        exitCode: execaState.checkExit,
        stdout: '',
        stderr: execaState.checkStderr,
      }
    }
    if (execaState.saveExit !== 0) {
      return {
        exitCode: execaState.saveExit,
        stdout: '',
        stderr: 'File is already open',
      }
    }
    const path = /POSIX file "([^"]+)"/.exec(command)?.[1]
    if (!path) throw new Error('test harness: no path in save command')
    execaState.savedPaths.push(path)
    writeFileSync(path, execaState.savedBytes)
    return { exitCode: 0, stdout: '', stderr: '' }
  },
}))

import {
  getImageFromClipboard,
  readClipboardImage,
  type ClipboardImageResult,
} from '../imagePaste.js'

let smallPng: Buffer
let hugePng: Buffer
const tempRoot = process.env.CLAUDE_CODE_TMPDIR ?? tmpdir()
const clipboardTempDirs = () =>
  readdirSync(tempRoot).filter(name => name.startsWith('claude-clipboard-'))

const image = (r: ClipboardImageResult) => (r.kind === 'image' ? r : null)

beforeEach(async () => {
  execaState.checkExit = 0
  execaState.checkStderr = ''
  execaState.saveExit = 0
  execaState.savedPaths = []
  imageProcessorAvailable = true
  smallPng ??= await sharp({
    create: { width: 2, height: 2, channels: 3, background: '#fff' },
  })
    .png()
    .toBuffer()
  hugePng ??= await sharp({
    create: { width: 2400, height: 2200, channels: 3, background: '#000' },
  })
    .png()
    .toBuffer()
  execaState.savedBytes = smallPng
})

afterEach(() => {
  // Every paste must clean up after itself.
  expect(clipboardTempDirs()).toEqual([])
})

describe('readClipboardImage', () => {
  test('returns the clipboard image and removes its temp directory', async () => {
    const result = await readClipboardImage()
    const img = image(result)
    expect(img).not.toBeNull()
    expect(img!.mediaType).toBe('image/png')
    expect(img!.dimensions).toMatchObject({
      originalWidth: 2,
      originalHeight: 2,
    })
    expect(Buffer.from(img!.base64, 'base64').equals(smallPng)).toBe(true)
    expect(execaState.savedPaths).toHaveLength(1)
  })

  test('reports no-image (with the reason) when the clipboard check fails', async () => {
    execaState.checkExit = 1
    execaState.checkStderr =
      'error execution error: Can’t get «class PNGf» from clipboard. (-25112)'
    const result = await readClipboardImage()
    expect(result).toEqual({
      kind: 'no-image',
      reason:
        'error execution error: Can’t get «class PNGf» from clipboard. (-25112)',
    })
    expect(execaState.savedPaths).toEqual([])
  })

  test('reports an error (not "no image") when saving fails', async () => {
    execaState.saveExit = 1
    const result = await readClipboardImage()
    expect(result.kind).toBe('error')
    expect((result as { message: string }).message).toContain(
      'could not save the clipboard image',
    )
  })

  test('concurrent reads do not collide on a shared temp file', async () => {
    const [a, b] = await Promise.all([
      readClipboardImage(),
      readClipboardImage(),
    ])
    expect(image(a)).not.toBeNull()
    expect(image(b)).not.toBeNull()
    expect(new Set(execaState.savedPaths).size).toBe(2)
  })

  test('downsizes an oversized screenshot when the image processor is available', async () => {
    execaState.savedBytes = hugePng
    const img = image(await readClipboardImage())
    expect(img).not.toBeNull()
    expect(img!.dimensions).toMatchObject({
      originalWidth: 2400,
      originalHeight: 2200,
    })
    expect(img!.dimensions!.displayWidth).toBeLessThanOrEqual(2000)
  })

  test('surfaces the real failure when an oversized image cannot be processed', async () => {
    execaState.savedBytes = hugePng
    imageProcessorAvailable = false
    const result = await readClipboardImage()
    expect(result.kind).toBe('error')
    expect((result as { message: string }).message).toContain('exceed')
  })

  test('small images pass through untouched when the image processor is unavailable', async () => {
    imageProcessorAvailable = false
    const img = image(await readClipboardImage())
    expect(img).not.toBeNull()
    expect(img!.base64).toBe(smallPng.toString('base64'))
  })
})

describe('getImageFromClipboard', () => {
  test('returns the image on success and null otherwise', async () => {
    expect(await getImageFromClipboard()).not.toBeNull()
    execaState.checkExit = 1
    expect(await getImageFromClipboard()).toBeNull()
  })
})

describe('clipboard temp paths', () => {
  test('live under the configured tmp root', async () => {
    await readClipboardImage()
    expect(execaState.savedPaths[0]).toContain(
      join(tempRoot, 'claude-clipboard-'),
    )
  })
})
