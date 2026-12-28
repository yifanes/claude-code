/**
 * GPT-5.6 family model metadata for the OpenAI API-key path.
 *
 * ChatGPT OAuth / Codex subscription auth was removed from this build; these
 * constants only describe models that may still be reached through the
 * OpenAI-compatible Chat Completions API.
 */

/** GPT-5.6 family context window on the API (model card). */
export const CHATGPT_API_CONTEXT_WINDOW = 1_050_000

/** Official GPT-5.6 family max output tokens (OpenAI model card). */
export const CHATGPT_CODEX_MAX_OUTPUT_TOKENS = 128_000

function normalizeChatGPTModelId(model: string): string {
  return (model.split('/').pop() ?? model).toLowerCase().replace(/\[1m\]$/i, '')
}

export function isGpt56FamilyModel(model: string): boolean {
  const normalized = normalizeChatGPTModelId(model)
  return normalized === 'gpt-5.6' || normalized.startsWith('gpt-5.6-')
}

export function getChatGPTModelContextWindow(
  model: string,
): number | undefined {
  if (!isGpt56FamilyModel(model)) {
    return undefined
  }
  return CHATGPT_API_CONTEXT_WINDOW
}
