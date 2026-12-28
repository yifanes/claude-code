/**
 * Langfuse tracing — stripped in hardened self-use build.
 */

export type LangfuseSpan = {
  id?: string
  end?: () => void
  update?: (data: Record<string, unknown>) => void
}

export function createTrace(
  _params: Record<string, unknown>,
): LangfuseSpan | null {
  return null
}

export function recordLLMObservation(
  _rootSpan: LangfuseSpan | null,
  _params: Record<string, unknown>,
): void {}

export function recordToolObservation(
  _rootSpan: LangfuseSpan | null,
  _params: Record<string, unknown>,
): void {}

export function createToolBatchSpan(
  _rootSpan: LangfuseSpan | null,
  _params?: Record<string, unknown>,
): LangfuseSpan | null {
  return null
}

export function endToolBatchSpan(_batchSpan: LangfuseSpan | null): void {}

export function createSubagentTrace(
  _params: Record<string, unknown>,
): LangfuseSpan | null {
  return null
}

export function createChildSpan(
  _parentSpan: LangfuseSpan | null,
  _nameOrParams: string | Record<string, unknown>,
  _input?: unknown,
  _metadata?: Record<string, unknown>,
): LangfuseSpan | null {
  return null
}

export function endTrace(
  _rootSpan: LangfuseSpan | null,
  _output?: unknown,
  _statusOrMetadata?: string | Record<string, unknown>,
): void {}
