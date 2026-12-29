/**
 * Background-session entry point. Called from `cli.tsx` via `claude daemon [subcommand]`
 * and the legacy `ps`/`logs`/`attach`/`kill` aliases; `bg/attach/logs/kill/ps`
 * delegate to cli/bg.ts. `status` (default) lists sessions.
 */
export async function daemonMain(args: string[]): Promise<void> {
  const subcommand = args[0] || 'status'

  switch (subcommand) {
    // --- Unified status ---
    case 'status':
    case 'ps':
      await showUnifiedStatus()
      break

    // --- Session management (delegates to bg.ts) ---
    case 'bg': {
      const bg = await import('../cli/bg.js')
      await bg.handleBgStart(args.slice(1))
      break
    }
    case 'attach': {
      const bg = await import('../cli/bg.js')
      await bg.attachHandler(args[1])
      break
    }
    case 'logs': {
      const bg = await import('../cli/bg.js')
      await bg.logsHandler(args[1])
      break
    }
    case 'kill': {
      const bg = await import('../cli/bg.js')
      await bg.killHandler(args[1])
      break
    }

    case '--help':
    case '-h':
    case 'help':
      printHelp()
      break
    default:
      console.error(`Unknown daemon subcommand: ${subcommand}`)
      printHelp()
      process.exitCode = 1
  }
}

function printHelp(): void {
  console.log(`
Claude Code — background session management

USAGE
  claude daemon [subcommand]

SUBCOMMANDS
  status      Show session status (default)
  bg          Start a background session
  attach      Attach to a background session
  logs        Show session logs
  kill        Kill a session
  help        Show this help

REPL
  /daemon [subcommand]    Same commands available in interactive mode
  -h, --help                Show this help
`)
}

async function showUnifiedStatus(): Promise<void> {
  const bg = await import('../cli/bg.js')
  await bg.psHandler([])
}
