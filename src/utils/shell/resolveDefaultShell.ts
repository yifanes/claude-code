import { getInitialSettings } from '../settings/settings.js'

/**
 * Resolve the default shell for input-box `!` commands and agent preference.
 *
 * Resolution order:
 *   1. settings.defaultShell (explicit user/project setting)
 *   2. otherwise → 'bash'
 *
 * 'powershell' is still accepted as a configured value for settings
 * compatibility, but PowerShellTool is not part of this build so callers
 * route every command through BashTool.
 */
export function resolveDefaultShell(): 'bash' | 'powershell' {
  const configured = getInitialSettings().defaultShell
  if (configured === 'bash' || configured === 'powershell') {
    return configured
  }
  return 'bash'
}
