import { BASH_TOOL_NAME } from '@claude-code-best/builtin-tools/tools/BashTool/toolName.js'

/**
 * PowerShellTool was removed from this build (Windows-only). The name is kept
 * as a constant because permission rules, compaction allow-lists and the
 * system prompt still reference it by string; a tool that never exists simply
 * never matches.
 */
export const POWERSHELL_TOOL_NAME = 'PowerShell'

export const SHELL_TOOL_NAMES: string[] = [BASH_TOOL_NAME, POWERSHELL_TOOL_NAME]
