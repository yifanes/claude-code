import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import { logMock } from '../../../tests/mocks/log'
import { debugMock } from '../../../tests/mocks/debug'
import { stateMock } from '../../../tests/mocks/state'

// Shared mocks — must be registered before anything that pulls bootstrap/state.ts
mock.module('src/utils/log.ts', logMock)
mock.module('src/utils/debug.ts', debugMock)
mock.module('src/bootstrap/state.js', stateMock)
mock.module('bun:bundle', () => ({ feature: (_name: string) => false }))

// Lazily imported SessionEnd hooks module. Re-registered per test via
// mockHooksModule() because Bun caches an evaluated module otherwise. Bun
// runs mock.module factories eagerly, so a missing chunk is modelled as a
// module that throws on first use (same catch path as a rejected import).
let sessionEndHooksRuns = 0
function mockHooksModule(options: { missing?: boolean } = {}): void {
  mock.module('src/utils/hooks.ts', () => ({
    executeSessionEndHooks: async () => {
      sessionEndHooksRuns++
    },
    getSessionEndHookTimeoutMs: () => {
      if (options.missing) {
        // ERR_MODULE_NOT_FOUND after `npm install -g` replaced dist/ under a
        // running session.
        throw new Error("Cannot find module './hooks-OLD-HASH.js'")
      }
      return 1500
    },
  }))
}

import {
  gracefulShutdown,
  isShuttingDown,
  resetShutdownState,
} from '../gracefulShutdown.js'

class ExitError extends Error {
  constructor(readonly code: number) {
    super(`process.exit(${code})`)
  }
}

const exitCodes: number[] = []
const realExit = process.exit

beforeEach(() => {
  resetShutdownState()
  exitCodes.length = 0
  sessionEndHooksRuns = 0
  mockHooksModule()
  // gracefulShutdown's forceExit re-throws whatever process.exit throws in the
  // test env, which lets us observe the exit without ending the test run.
  process.exit = ((code?: number) => {
    exitCodes.push(code ?? 0)
    throw new ExitError(code ?? 0)
  }) as unknown as typeof process.exit
})

afterEach(() => {
  process.exit = realExit
})

async function runShutdown(code: number): Promise<unknown> {
  return gracefulShutdown(code, 'prompt_input_exit').then(
    () => 'resolved',
    e => e,
  )
}

describe('gracefulShutdown', () => {
  test('runs SessionEnd hooks and exits with the requested code', async () => {
    const result = await runShutdown(3)
    expect(result).toBeInstanceOf(ExitError)
    expect(sessionEndHooksRuns).toBe(1)
    expect(exitCodes).toEqual([3])
  })

  test('skips SessionEnd hooks and still exits when the hooks module is unusable', async () => {
    mockHooksModule({ missing: true })
    const result = await runShutdown(0)
    // Exit must happen even though the lazy import rejected.
    expect(result).toBeInstanceOf(ExitError)
    expect(exitCodes).toEqual([0])
    expect(sessionEndHooksRuns).toBe(0)
    expect(isShuttingDown()).toBe(true)
  })

  test('records the exit code before awaiting anything', async () => {
    const pending = gracefulShutdown(7, 'other')
    // Synchronously after the first tick, exitCode is already committed so a
    // crash mid-cleanup still yields the right status.
    expect(process.exitCode).toBe(7)
    await pending.catch(() => {})
    expect(exitCodes).toEqual([7])
  })
})
