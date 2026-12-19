/**
 * HTTP/HTTPS proxy helper built on `undici`'s `ProxyAgent` and Node's native `fetch`.
 */
import { ProxyAgent, type Dispatcher } from 'undici'

export type FetchLike = (input: string | URL, init?: RequestInit & { dispatcher?: Dispatcher }) => Promise<Response>

export function detectEnvProxy(env: NodeJS.ProcessEnv = process.env): string {
  const candidate = env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy || env.ALL_PROXY || env.all_proxy || ''
  return candidate.trim()
}

export function normalizeProxyUrl(value: string | undefined): string {
  const trimmed = (value ?? '').trim()
  if (!trimmed) return ''
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error(`Invalid proxy URL: ${trimmed}`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported proxy protocol "${parsed.protocol}" (use http:// or https://)`)
  }
  return parsed.toString().replace(/\/$/, '')
}

export class ProxyFetchClient {
  private cachedProxyUrl = ''
  private agent: ProxyAgent | null = null
  private readonly baseFetch: FetchLike
  private readonly env: NodeJS.ProcessEnv

  constructor(options?: { fetchImpl?: FetchLike; env?: NodeJS.ProcessEnv }) {
    this.baseFetch = options?.fetchImpl ?? (globalThis.fetch as FetchLike)
    this.env = options?.env ?? process.env
  }

  resolveProxyUrl(configuredProxyUrl?: string): string {
    const explicit = (configuredProxyUrl ?? '').trim()
    if (explicit) return normalizeProxyUrl(explicit)
    const detected = detectEnvProxy(this.env)
    if (!detected) return ''
    try {
      return normalizeProxyUrl(detected)
    } catch {
      return ''
    }
  }

  private getDispatcher(proxyUrl: string): Dispatcher | undefined {
    if (!proxyUrl) {
      this.closeAgent()
      return undefined
    }
    if (this.agent && this.cachedProxyUrl === proxyUrl) {
      return this.agent
    }
    this.closeAgent()
    this.agent = new ProxyAgent(proxyUrl)
    this.cachedProxyUrl = proxyUrl
    return this.agent
  }

  async fetch(
    input: string | URL,
    init: RequestInit = {},
    configuredProxyUrl?: string,
  ): Promise<Response> {
    const proxyUrl = this.resolveProxyUrl(configuredProxyUrl)
    const dispatcher = this.getDispatcher(proxyUrl)
    if (dispatcher) {
      return this.baseFetch(input, { ...init, dispatcher })
    }
    return this.baseFetch(input, init)
  }

  closeAgent(): void {
    if (this.agent) {
      void this.agent.close().catch(() => {})
      this.agent = null
      this.cachedProxyUrl = ''
    }
  }

  dispose(): void {
    this.closeAgent()
  }
}
