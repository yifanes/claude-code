import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

function isValidCommandName(command: string): boolean {
  return Boolean(command) && !/[\0\r\n]/.test(command)
}

async function whichNodeAsync(command: string): Promise<string | null> {
  if (!isValidCommandName(command)) return null

  if (process.platform === 'win32') {
    try {
      // Pass command as argv (no shell) and prevent CWD search via env
      const { stdout } = await execFileAsync('where.exe', [command], {
        encoding: 'utf-8',
        windowsHide: true,
        env: { ...process.env, NoDefaultCurrentDirectoryInExePath: '1' },
      })
      return stdout.trim().split(/\r?\n/)[0] || null
    } catch {
      return null
    }
  }

  try {
    const { stdout } = await execFileAsync('which', [command], {
      encoding: 'utf-8',
    })
    return stdout.trim().split(/\r?\n/)[0] || null
  } catch {
    return null
  }
}

function whichNodeSync(command: string): string | null {
  if (!isValidCommandName(command)) return null

  if (process.platform === 'win32') {
    try {
      const stdout = execFileSync('where.exe', [command], {
        encoding: 'utf-8',
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
        env: { ...process.env, NoDefaultCurrentDirectoryInExePath: '1' },
      })
      return stdout.trim().split(/\r?\n/)[0] || null
    } catch {
      return null
    }
  }

  try {
    const stdout = execFileSync('which', [command], {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    return stdout.trim().split(/\r?\n/)[0] || null
  } catch {
    return null
  }
}

const bunWhich =
  typeof Bun !== 'undefined' && typeof Bun.which === 'function'
    ? Bun.which
    : null

/**
 * Finds the full path to a command executable.
 * Uses Bun.which when running in Bun (fast, no process spawn),
 * otherwise spawns the platform-appropriate command without a shell.
 *
 * @param command - The command name to look up
 * @returns The full path to the command, or null if not found
 */
export const which: (command: string) => Promise<string | null> = bunWhich
  ? async command => bunWhich(command)
  : whichNodeAsync

/**
 * Synchronous version of `which`.
 *
 * @param command - The command name to look up
 * @returns The full path to the command, or null if not found
 */
export const whichSync: (command: string) => string | null =
  bunWhich ?? whichNodeSync
