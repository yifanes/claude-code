import type {
  BetaToolUnion,
  BetaMessage,
  BetaUsage,
} from '@anthropic-ai/sdk/resources/beta/messages/messages.mjs'
import { randomUUID } from 'crypto'
import type {
  AssistantMessage,
  Message,
  StreamEvent,
  SystemAPIErrorMessage,
} from '../../../types/message.js'
import { type Tools } from '../../../Tool.js'
import { toolToAPISchema } from '../../../utils/api.js'
import { logForDebugging } from '../../../utils/debug.js'
import {
  createAssistantAPIErrorMessage,
  normalizeContentFromAPI,
  normalizeMessagesForAPI,
} from '../../../utils/messages.js'
import type { SystemPrompt } from '../../../utils/systemPromptType.js'
import type { ThinkingConfig } from '../../../utils/thinking.js'
import { addToTotalSessionCost } from '../../../cost-tracker.js'
import { calculateUSDCost } from '../../../utils/modelCost.js'
import { updateOpenAIUsage } from '../openai/openaiShared.js'
import {
  classifyThirdPartyError,
  isAbortLikeError,
  withThirdPartyRetry,
} from '../thirdPartyRetry.js'
import type { Options } from '../claude.js'
import { recordLLMObservation } from '../../../services/langfuse/tracing.js'
import {
  convertMessagesToLangfuse,
  convertOutputToLangfuse,
  convertToolsToLangfuse,
} from '../../../services/langfuse/convert.js'
import { streamGeminiGenerateContent } from './client.js'
import {
  anthropicMessagesToGemini,
  resolveGeminiModel,
  adaptGeminiStreamToAnthropic,
  anthropicToolsToGemini,
  anthropicToolChoiceToGemini,
  GEMINI_THOUGHT_SIGNATURE_FIELD,
} from '@ant/model-provider'

export async function* queryModelGemini(
  messages: Message[],
  systemPrompt: SystemPrompt,
  tools: Tools,
  signal: AbortSignal,
  options: Options,
  thinkingConfig: ThinkingConfig,
  allTools: Tools = tools,
): AsyncGenerator<
  StreamEvent | AssistantMessage | SystemAPIErrorMessage,
  void
> {
  try {
    const geminiModel = resolveGeminiModel(options.model)
    const messagesForAPI = normalizeMessagesForAPI(messages, allTools)

    const toolSchemas = await Promise.all(
      tools.map(tool =>
        toolToAPISchema(tool, {
          getToolPermissionContext: options.getToolPermissionContext,
          tools: allTools,
          agents: options.agents,
          allowedAgentTypes: options.allowedAgentTypes,
          model: options.model,
        }),
      ),
    )

    const standardTools = toolSchemas.filter(
      (t): t is BetaToolUnion & { type: string } => {
        const anyTool = t as unknown as Record<string, unknown>
        return (
          anyTool.type !== 'advisor_20260301' &&
          anyTool.type !== 'computer_20250124'
        )
      },
    )

    const { contents, systemInstruction } = anthropicMessagesToGemini(
      messagesForAPI,
      systemPrompt,
    )
    const geminiTools = anthropicToolsToGemini(standardTools)
    const toolChoice = anthropicToolChoiceToGemini(options.toolChoice)

    const createGeminiStream = () =>
      streamGeminiGenerateContent({
        model: geminiModel,
        signal,
        fetchOverride: options.fetchOverride as typeof fetch | undefined,
        body: {
          contents,
          ...(systemInstruction && { systemInstruction }),
          ...(geminiTools.length > 0 && { tools: geminiTools }),
          ...(toolChoice && {
            toolConfig: {
              functionCallingConfig: toolChoice,
            },
          }),
          generationConfig: {
            ...(options.maxOutputTokensOverride !== undefined && {
              maxOutputTokens: options.maxOutputTokensOverride,
            }),
            ...(options.temperatureOverride !== undefined && {
              temperature: options.temperatureOverride,
            }),
            ...(thinkingConfig.type !== 'disabled' && {
              thinkingConfig: {
                includeThoughts: true,
                ...(thinkingConfig.type === 'enabled' && {
                  thinkingBudget: thinkingConfig.budgetTokens,
                }),
              },
            }),
          },
        },
      })

    logForDebugging(
      `[Gemini] Calling model=${geminiModel}, messages=${contents.length}, tools=${geminiTools.length}`,
    )

    // Re-create the request generator on each retry so 429/5xx HTTP errors genuinely re-fetch.
    const { iterator: rawIterator, firstResult } = await withThirdPartyRetry(
      async () => {
        const iterator = createGeminiStream()[Symbol.asyncIterator]()
        const first = await iterator.next()
        return { iterator, firstResult: first }
      },
      {
        signal,
        providerName: 'Gemini',
      },
    )
    const replayStream = (async function* () {
      try {
        if (!firstResult.done) {
          yield firstResult.value
          while (true) {
            const next = await rawIterator.next()
            if (next.done) break
            yield next.value
          }
        }
      } finally {
        await rawIterator.return?.()
      }
    })()

    const adaptedStream = adaptGeminiStreamToAnthropic(
      replayStream,
      geminiModel,
    )
    const contentBlocks: Record<number, Record<string, unknown>> = {}
    const blockTextChunks = new Map<number, string[]>()
    const blockInputChunks = new Map<number, string[]>()
    const blockThinkingChunks = new Map<number, string[]>()
    const collectedMessages: AssistantMessage[] = []
    let partialMessage: BetaMessage | null = null
    let stopReason: string | null = null
    let usage = {
      input_tokens: 0,
      output_tokens: 0,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
    }
    let ttftMs = 0
    const start = Date.now()

    for await (const event of adaptedStream) {
      switch (event.type) {
        case 'message_start':
          partialMessage = event.message
          ttftMs = Date.now() - start
          if (event.message.usage) {
            usage = updateOpenAIUsage(
              usage,
              event.message.usage as unknown as Parameters<
                typeof updateOpenAIUsage
              >[1],
            )
          }
          break
        case 'content_block_start': {
          const idx = event.index
          const cb = event.content_block
          if (cb.type === 'tool_use') {
            contentBlocks[idx] = { ...cb, input: '' }
            blockInputChunks.set(idx, [])
          } else if (cb.type === 'text') {
            contentBlocks[idx] = { ...cb, text: '' }
            blockTextChunks.set(idx, [])
          } else if (cb.type === 'thinking') {
            contentBlocks[idx] = { ...cb, thinking: '', signature: '' }
            blockThinkingChunks.set(idx, [])
          } else {
            contentBlocks[idx] = { ...cb }
          }
          break
        }
        case 'content_block_delta': {
          const idx = event.index
          const delta = event.delta
          const block = contentBlocks[idx]
          if (!block) break

          if (delta.type === 'text_delta') {
            blockTextChunks.get(idx)?.push(delta.text)
          } else if (delta.type === 'input_json_delta') {
            blockInputChunks.get(idx)?.push(delta.partial_json)
          } else if (delta.type === 'thinking_delta') {
            blockThinkingChunks.get(idx)?.push(delta.thinking)
          } else if (delta.type === 'signature_delta') {
            if (block.type === 'thinking') {
              block.signature = delta.signature
            } else {
              block[GEMINI_THOUGHT_SIGNATURE_FIELD] = delta.signature
            }
          }
          break
        }
        case 'content_block_stop': {
          const idx = event.index
          const block = contentBlocks[idx]
          if (!block || !partialMessage) break

          const textChunks = blockTextChunks.get(idx)
          if (textChunks) {
            block.text = textChunks.join('')
            blockTextChunks.delete(idx)
          }
          const inputChunks = blockInputChunks.get(idx)
          if (inputChunks) {
            block.input = inputChunks.join('')
            blockInputChunks.delete(idx)
          }
          const thinkingChunks = blockThinkingChunks.get(idx)
          if (thinkingChunks) {
            block.thinking = thinkingChunks.join('')
            blockThinkingChunks.delete(idx)
          }

          const message: AssistantMessage = {
            message: {
              ...partialMessage,
              content: normalizeContentFromAPI(
                [block] as unknown as BetaMessage['content'],
                allTools,
                options.agentId,
              ),
            } as AssistantMessage['message'],
            requestId: undefined,
            type: 'assistant',
            uuid: randomUUID(),
            timestamp: new Date().toISOString(),
          }
          collectedMessages.push(message)
          yield message
          break
        }
        case 'message_delta': {
          const deltaUsage = event.usage
          if (deltaUsage) {
            usage = updateOpenAIUsage(
              usage,
              deltaUsage as unknown as Parameters<typeof updateOpenAIUsage>[1],
            )
          }
          if (event.delta?.stop_reason != null) {
            stopReason = event.delta.stop_reason
          }
          // Mutate in place so deferred transcript writers keep the updated reference
          const lastMsg = collectedMessages[collectedMessages.length - 1]
          if (lastMsg) {
            if (event.delta?.stop_reason !== undefined) {
              lastMsg.message.stop_reason = event.delta.stop_reason
            }
            if (event.delta?.stop_sequence !== undefined) {
              lastMsg.message.stop_sequence = event.delta.stop_sequence
            }
            if (lastMsg.message.usage) {
              Object.assign(lastMsg.message.usage, usage)
            } else {
              lastMsg.message.usage = {
                ...usage,
              } as AssistantMessage['message']['usage']
            }
          }
          break
        }
        case 'message_stop':
          if (stopReason === 'max_tokens') {
            yield createAssistantAPIErrorMessage({
              content:
                `Output truncated: response exceeded the output token limit. ` +
                `Set CLAUDE_CODE_MAX_OUTPUT_TOKENS to override.`,
              apiError: 'max_output_tokens',
              error: 'unknown',
            })
          }
          if (usage.input_tokens + usage.output_tokens > 0) {
            const costUSD = calculateUSDCost(
              geminiModel,
              usage as unknown as BetaUsage,
            )
            addToTotalSessionCost(
              costUSD,
              usage as unknown as BetaUsage,
              options.model,
            )
          }
          break
      }

      yield {
        type: 'stream_event',
        event,
        ...(event.type === 'message_start' ? { ttftMs } : undefined),
      } as StreamEvent
    }

    // Record LLM observation in Langfuse (no-op if not configured)
    recordLLMObservation(options.langfuseTrace ?? null, {
      model: geminiModel,
      provider: 'gemini',
      input: convertMessagesToLangfuse(messagesForAPI, systemPrompt),
      output: convertOutputToLangfuse(collectedMessages),
      usage: {
        input_tokens: usage.input_tokens,
        output_tokens: usage.output_tokens,
        cache_creation_input_tokens: usage.cache_creation_input_tokens,
        cache_read_input_tokens: usage.cache_read_input_tokens,
      },
      startTime: new Date(start),
      endTime: new Date(),
      completionStartTime: ttftMs > 0 ? new Date(start + ttftMs) : undefined,
      tools: convertToolsToLangfuse(toolSchemas as unknown[]),
      thinking:
        thinkingConfig.type !== 'disabled'
          ? {
              type: thinkingConfig.type,
              ...(thinkingConfig.type === 'enabled' && {
                budgetTokens: thinkingConfig.budgetTokens,
              }),
            }
          : undefined,
    })
  } catch (error) {
    if (isAbortLikeError(error, signal)) {
      throw error
    }
    const errorMessage = error instanceof Error ? error.message : String(error)
    logForDebugging(`[Gemini] Error: ${errorMessage}`, { level: 'error' })
    yield createAssistantAPIErrorMessage({
      content: `API Error: ${errorMessage}`,
      apiError: 'api_error',
      error: classifyThirdPartyError(error),
    })
  }
}
