/**
 * Daemon worker entry point.
 * Remote Control bridge worker has been removed in this hardened self-use build.
 */
const EXIT_CODE_PERMANENT = 78 // EX_CONFIG from sysexits.h

export async function runDaemonWorker(kind?: string): Promise<void> {
  if (!kind) {
    console.error('Error: --daemon-worker requires a worker kind')
    process.exitCode = EXIT_CODE_PERMANENT
    return
  }

  console.error(
    `Error: daemon worker kind '${kind}' is disabled in this hardened build`,
  )
  process.exitCode = EXIT_CODE_PERMANENT
}
