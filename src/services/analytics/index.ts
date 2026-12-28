/**
 * Analytics event facade — no-op in this self-use build.
 *
 * logEvent() call sites are kept (260+ files) but nothing is recorded or
 * transmitted: no sink is ever attached and there is no event queue. The
 * AnalyticsMetadata_* marker types exist so callers keep their intent ("this
 * value is verified safe to log") readable in source.
 */

export type AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS = never

export type AnalyticsMetadata_I_VERIFIED_THIS_IS_PII_TAGGED = never

type LogEventMetadata = { [key: string]: boolean | number | undefined }

/**
 * Record an event. No-op: this build has no analytics backend.
 */
export function logEvent(
  _eventName: string,
  _metadata: LogEventMetadata,
): void {}
