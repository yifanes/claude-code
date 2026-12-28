/**
 * Metrics opt-out check — stripped in hardened self-use build.
 * Always reports metrics disabled with zero network calls.
 */

type MetricsStatus = {
  enabled: boolean
  hasError: boolean
}

export async function checkMetricsEnabled(): Promise<MetricsStatus> {
  return { enabled: false, hasError: false }
}
