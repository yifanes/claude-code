import type {
  BetaToolUnion,
  BetaMessage,
  BetaUsage,
} from '@anthropic-ai/sdk/resources/beta/messages/messages.mjs'
import type { SystemPrompt } from '../../../utils/systemPromptType.js'
import type {
  Message,
  StreamEvent,
  SystemAPIErrorMessage,
  AssistantMessage,
} from '../../../types/message.js'
import type { Tools } from '../../../Tool.js'
import type {
  ChatCompletionChunk,
  ChatCompletionCreateParamsStreaming,
} from 'openai/resources/chat/completions/completions.mjs'
import { getGrokClient } from './client.js'
import { updateOpenAIUsage } from '../openai/openaiShared.js'
import {
  classifyThirdPartyError,
  isAbortLikeError,
  withThirdPartyRetry,
} from '../thirdPartyRetry.js'
import {
  anthropicMessagesToOpenAI,
  anthropicToolsToOpenAI,
  anthropicToolChoiceToOpenAI,
  adaptOpenAIStreamToAnthropic,
  resolveGrokModel,
} from '@ant/model-provider'
import { normalizeMessagesForAPI } from '../../../utils/messages.js'
import type { SDKAssistantMessageError } from '../../../entrypoints/agentSdkTypes.js'
import { toolToAPISchema } from '../../../utils/api.js'
import { logForDebugging } from '../../../utils/debug.js'
import { addToTotalSessionCost } from '../../../cost-tracker.js'
import { calculateUSDCost } from '../../../utils/modelCost.js'
import { recordLLMObservation } from '../../../services/langfuse/tracing.js'
import {
  convertMessagesToLangfuse,
  convertOutputToLangfuse,
  convertToolsToLangfuse,
} from '../../../services/langfuse/convert.js'
import type { Options } from '../claude.js'
import { randomUUID } from 'crypto'
import {
  createAssistantAPIErrorMessage,
  normalizeContentFromAPI,
} from '../../../utils/messages.js'

/**
 * Grok (xAI) query path. Grok uses an OpenAI-compatible API, so we reuse
 * the OpenAI message/tool converters and stream adapter. Only the client
 * (different base URL + API key) and model mapping are Grok-specific.
 */
export async function* queryModelGrok(
  messages: Message[],
  systemPrompt: SystemPrompt,
  tools: Tools,
  signal: AbortSignal,
  options: Options,
  allTools: Tools = tools,
): AsyncGenerator<
  StreamEvent | AssistantMessage | SystemAPIErrorMessage,
  void
> {
  try {
    const grokModel = resolveGrokModel(options.model)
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
        const anyT = t as unknown as Record<string, unknown>
        return (
          anyT.type !== 'advisor_20260301' && anyT.type !== 'computer_20250124'
        )
      },
    )

    const openaiMessages = anthropicMessagesToOpenAI(
      messagesForAPI,
      systemPrompt,
    )
    const openaiTools = anthropicToolsToOpenAI(standardTools)
    const openaiToolChoice = anthropicToolChoiceToOpenAI(options.toolChoice)

    const client = getGrokClient({
      maxRetries: 0,
      fetchOverride: options.fetchOverride as typeof fetch | undefined,
      source: options.querySource,
    })

    logForDebugging(
      `[Grok] Calling model=${grokModel}, messages=${openaiMessages.length}, tools=${openaiTools.length}`,
    )

    const stream = await withThirdPartyRetry(
      () =>
        client.chat.completions.create(
          {
            model: grokModel,
            messages: openaiMessages,
            ...(options.maxOutputTokensOverride !== undefined && {
              max_tokens: options.maxOutputTokensOverride,
            }),
            ...(openaiTools.length > 0 && {
              tools: openaiTools,
              ...(openaiToolChoice && { tool_choice: openaiToolChoice }),
            }),
            stream: true,
            stream_options: { include_usage: true },
            ...(options.temperatureOverride !== undefined && {
              temperature: options.temperatureOverride,
            }),
          } as ChatCompletionCreateParamsStreaming,
          {
            signal,
          },
        ),
      { signal, providerName: 'Grok' },
    )

    const adaptedStream = adaptOpenAIStreamToAnthropic(
      stream as AsyncIterable<ChatCompletionChunk>,
      grokModel,
    )

    const contentBlocks: Record<number, Record<string, unknown>> = {}
    const collectedMessages: AssistantMessage[] = []
    const blockTextChunks = new Map<number, string[]>()
    const blockInputChunks = new Map<number, string[]>()
    const blockThinkingChunks = new Map<number, string[]>()
    let partialMessage: BetaMessage | null = null
    let stopReason: string | null = null
    let usage: {
      input_tokens: number
      output_tokens: number
      cache_creation_input_tokens: number
      cache_read_input_tokens: number
    } = {
      input_tokens: 0,
      output_tokens: 0,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
    }
    let ttftMs = 0
    const start = Date.now()

    for await (const event of adaptedStream) {
      switch (event.type) {
        case 'message_start': {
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
        }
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
            block.signature = delta.signature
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

          const m: AssistantMessage = {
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
          collectedMessages.push(m)
          yield m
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
          break
      }

      if (
        event.type === 'message_stop' &&
        usage.input_tokens + usage.output_tokens > 0
      ) {
        const costUSD = calculateUSDCost(
          grokModel,
          usage as unknown as BetaUsage,
        )
        addToTotalSessionCost(
          costUSD,
          usage as unknown as BetaUsage,
          options.model,
        )
      }

      yield {
        type: 'stream_event',
        event,
        ...(event.type === 'message_start' ? { ttftMs } : undefined),
      } as StreamEvent
    }

    // Record LLM observation in Langfuse (no-op if not configured)
    recordLLMObservation(options.langfuseTrace ?? null, {
      model: grokModel,
      provider: 'grok',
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
    })
  } catch (error) {
    if (isAbortLikeError(error, signal)) {
      throw error
    }
    const errorMessage = error instanceof Error ? error.message : String(error)
    logForDebugging(`[Grok] Error: ${errorMessage}`, { level: 'error' })
    yield createAssistantAPIErrorMessage({
      content: `API Error: ${errorMessage}`,
      apiError: 'api_error',
      error: classifyThirdPartyError(error),
    })
  }
}
