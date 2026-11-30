import type { z } from 'zod'
import type { ImportError, Listening, ListeningSource, Outcome } from './types'

/** F09: JSON GET with one retry, shared by the provider clients. Never logs the token or response bodies. */

export class ProviderFailure extends Error {
  constructor(readonly reason: ImportError) { super(reason) }
}

const MAX_RETRY_WAIT_MS = 5000

export function createGetter(options: {
  label: string; authorization: string; fetch: typeof fetch; timeoutMs?: number; retryDelayMs?: number
  /** Status codes that mean "this account isn't allowed" rather than a passing failure. */
  forbidden: number[]
}) {
  const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
  return async function get<T>(url: string, schema: z.ZodType<T>): Promise<T> {
    const endpoint = new URL(url).pathname
    for (let attempt = 0; ; attempt++) {
      let response: Response
      try {
        response = await options.fetch(url, {
          headers: { Authorization: options.authorization, Accept: 'application/json' },
          signal: AbortSignal.timeout(options.timeoutMs ?? 10000),
        })
      } catch {
        console.warn(`${options.label} request failed`, { endpoint, status: 'network', attempt })
        if (attempt === 0) { await wait(options.retryDelayMs ?? 1000); continue }
        throw new ProviderFailure('PROVIDER_UNAVAILABLE')
      }
      if (options.forbidden.includes(response.status)) throw new ProviderFailure('NOT_ALLOWLISTED')
      if (response.ok) {
        const parsed = schema.safeParse(await response.json().catch(() => null))
        if (parsed.success) return parsed.data
        console.warn(`${options.label} response not understood`, { endpoint })
        throw new ProviderFailure('PROVIDER_UNAVAILABLE')
      }
      console.warn(`${options.label} request failed`, { endpoint, status: response.status, attempt })
      if (attempt === 0 && (response.status === 429 || response.status >= 500)) {
        const retryAfter = Number(response.headers.get('Retry-After'))
        await wait(Math.min(retryAfter > 0 ? retryAfter * 1000 : options.retryDelayMs ?? 1000, MAX_RETRY_WAIT_MS))
        continue
      }
      throw new ProviderFailure('PROVIDER_UNAVAILABLE')
    }
  }
}

/**
 * Run each named source; one failing doesn't sink the import. Returns the failures to report as incomplete.
 * Rethrows anything that isn't a ProviderFailure (a bug), and turns an access refusal into NOT_ALLOWLISTED.
 */
export async function settleSources<K extends string, V>(sources: [K, Promise<V>][]) {
  const settled = await Promise.allSettled(sources.map(([, promise]) => promise))
  const failures = settled.flatMap(r => r.status === 'rejected' ? [r.reason] : [])
  for (const reason of failures) if (!(reason instanceof ProviderFailure)) throw reason
  const values = new Map<K, V>()
  const failed: K[] = []
  settled.forEach((result, index) => {
    if (result.status === 'fulfilled') values.set(sources[index][0], result.value)
    else failed.push(sources[index][0])
  })
  const refused = (failures as ProviderFailure[]).some(f => f.reason === 'NOT_ALLOWLISTED')
  return { values, failed, refused, allFailed: failed.length === sources.length }
}

/** Only follow pagination links that stay on the provider's API. */
export const sameApi = (base: string, next: string | null | undefined) => next && next.startsWith(`${base}/`) ? next : null

/** Turn settled sources into the import result: a refusal or total failure wins, all-empty lists mean no data. */
export function toListening(result: { values: Map<ListeningSource, unknown[]>; failed: ListeningSource[]; refused: boolean; allFailed: boolean }): Outcome<Listening> {
  if (result.refused) return { ok: false, error: 'NOT_ALLOWLISTED' }
  if (result.allFailed) return { ok: false, error: 'PROVIDER_UNAVAILABLE' }
  const data: Listening = { topArtists: [], topTracks: [], followedArtists: [], recentTracks: [], likedTracks: [] }
  for (const [key, value] of result.values) (data[key] as unknown[]) = value
  if (result.failed.length) data.incomplete = result.failed
  const lists = [data.topArtists, data.topTracks, data.followedArtists, data.recentTracks, data.likedTracks]
  if (lists.every(list => list.length === 0)) return { ok: false, error: result.failed.length ? 'PROVIDER_UNAVAILABLE' : 'NO_DATA' }
  return { ok: true, data }
}
