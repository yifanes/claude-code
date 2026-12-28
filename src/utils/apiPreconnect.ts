/**
 * Startup API preconnect — disabled in hardened self-use build so no
 * unsolicited HEAD requests are sent to api.anthropic.com at startup.
 */
export function preconnectAnthropicApi(): void {}
