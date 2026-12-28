import type { Command } from '../commands.js'
import type { LocalCommandCall } from '../types/command.js'
import { getAPIProvider } from '../utils/model/providers.js'
import { updateSettingsForSource } from '../utils/settings/settings.js'
import { getSettings_DEPRECATED } from '../utils/settings/settings.js'
import { applyConfigEnvironmentVariables } from '../utils/managedEnv.js'

// Get merged env: process.env + settings.env (from userSettings)
function getMergedEnv(): Record<string, string> {
  const settings = getSettings_DEPRECATED()
  const merged: Record<string, string> = Object.fromEntries(
    Object.entries(process.env).filter(
      (e): e is [string, string] => e[1] !== undefined,
    ),
  )
  if (settings?.env) {
    Object.assign(merged, settings.env)
  }
  return merged
}

const validProviders = ['anthropic', 'openai'] as const
type ProviderArg = (typeof validProviders)[number]

const call: LocalCommandCall = async (args, _context) => {
  const arg = args.trim().toLowerCase()

  // No argument: show current provider
  if (!arg) {
    const current = getAPIProvider()
    return { type: 'text', value: `Current API provider: ${current}` }
  }

  // unset - clear settings, fallback to env vars
  if (arg === 'unset') {
    updateSettingsForSource('userSettings', { modelType: undefined })
    delete process.env.CLAUDE_CODE_USE_OPENAI
    applyConfigEnvironmentVariables()
    return {
      type: 'text',
      value: 'API provider cleared (will use environment variables).',
    }
  }

  if (!validProviders.includes(arg as ProviderArg)) {
    return {
      type: 'text',
      value: `Invalid provider: ${arg}\nValid: ${validProviders.join(', ')}, unset`,
    }
  }

  // Check env vars when switching to openai (including settings.env)
  if (arg === 'openai') {
    const mergedEnv = getMergedEnv()
    const hasKey = !!mergedEnv.OPENAI_API_KEY
    const hasUrl = !!mergedEnv.OPENAI_BASE_URL
    if (!hasKey || !hasUrl) {
      updateSettingsForSource('userSettings', { modelType: 'openai' })
      const missing = []
      if (!hasKey) missing.push('OPENAI_API_KEY')
      if (!hasUrl) missing.push('OPENAI_BASE_URL')
      return {
        type: 'text',
        value: `Switched to OpenAI provider.\nWarning: Missing env vars: ${missing.join(', ')}\nConfigure them in settings.env or your environment.`,
      }
    }
  }

  // Both providers are stored in settings.json (persistent)
  delete process.env.CLAUDE_CODE_USE_OPENAI
  updateSettingsForSource('userSettings', {
    modelType: arg as 'anthropic' | 'openai',
  })
  // Ensure settings.env gets applied to process.env
  applyConfigEnvironmentVariables()
  return { type: 'text', value: `API provider set to ${arg}.` }
}

const provider = {
  type: 'local',
  name: 'provider',
  description: 'Switch API provider (anthropic/openai)',
  aliases: ['api'],
  argumentHint: '[anthropic|openai|unset]',
  supportsNonInteractive: true,
  load: () => Promise.resolve({ call }),
} satisfies Command

export default provider
