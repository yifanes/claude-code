export type APIProvider = 'firstParty' | 'openai'

export function isThirdPartyAPIProvider(provider: APIProvider): boolean {
  return provider !== 'firstParty'
}
