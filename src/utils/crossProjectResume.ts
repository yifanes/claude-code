import { CLI_NAME } from '../constants/product.js'
import { getOriginalCwd } from '../bootstrap/state.js'
import type { LogOption } from '../types/logs.js'
import { quote } from './bash/shellQuote.js'
import { getSessionIdFromLog } from './sessionStorage.js'

export type CrossProjectResumeResult =
  | {
      isCrossProject: false
    }
  | {
      isCrossProject: true
      isSameRepoWorktree: true
      projectPath: string
    }
  | {
      isCrossProject: true
      isSameRepoWorktree: false
      command: string
      projectPath: string
    }

/**
 * Check if a log is from a different project directory. Different projects
 * get a `cd <project> && ccx --resume <id>` command; same-repo worktree
 * detection never shipped outside Anthropic, so `isSameRepoWorktree` is
 * always false. `worktreePaths` is accepted for call-site compatibility.
 */
export function checkCrossProjectResume(
  log: LogOption,
  showAllProjects: boolean,
  _worktreePaths: string[] = [],
): CrossProjectResumeResult {
  const currentCwd = getOriginalCwd()
  const projectPath = log.projectPath
  if (!showAllProjects || !projectPath || projectPath === currentCwd) {
    return { isCrossProject: false }
  }
  const sessionId = getSessionIdFromLog(log)
  const command = `cd ${quote([projectPath])} && ${CLI_NAME} --resume ${sessionId}`
  return {
    isCrossProject: true,
    isSameRepoWorktree: false,
    command,
    projectPath,
  }
}
