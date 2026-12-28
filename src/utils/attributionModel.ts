import { resolveOpenAIModel } from '@ant/model-provider'
import { getMainLoopModel } from './model/model.js'
import { getAPIProvider } from './model/providers.js'

function resolveProviderModel(anthropicModel: string): string {
  if (getAPIProvider() === 'openai') {
    return resolveOpenAIModel(anthropicModel)
  }
  return anthropicModel
}

export function getRealModelName(): string {
  return resolveProviderModel(getMainLoopModel())
}
