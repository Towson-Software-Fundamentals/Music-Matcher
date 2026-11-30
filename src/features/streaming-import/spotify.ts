import { z } from 'zod'

/**
 * F09A: Spotify sign-in (Authorization Code with PKCE) and listening-data fetch, entirely in the browser.
 * The access token is only ever held in memory by the caller; nothing here writes it to storage or logs it.
 */

export const SPOTIFY_SCOPES = ['user-top-read', 'user-follow-read', 'user-read-recently-played', 'user-library-read'] as const
export const AUTHORIZE_URL = 'https://accounts.spotify.com/authorize'
export const TOKEN_URL = 'https://accounts.spotify.com/api/token'
export const API_URL = 'https://api.spotify.com/v1'
export const PKCE_STORAGE_KEY = 'spotify-import-pkce'
/** Page caps for the paged endpoints (50 per page). */
export const MAX_FOLLOWED = 200
export const MAX_LIKED = 200

export type TimeRange = 'short_term' | 'medium_term' | 'long_term'
export type ImportError = 'CANCELLED' | 'STATE_MISMATCH' | 'NOT_ALLOWLISTED' | 'PROVIDER_UNAVAILABLE' | 'NO_DATA'
export type Outcome<T> = { ok: true; data: T } | { ok: false; error: ImportError }
type KeyValueStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

// ---- PKCE helpers ----

export function base64url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
/** 64-character verifier from 48 random bytes (RFC 7636 allows 43-128 unreserved characters). */
export function createVerifier(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(48)))
}
export async function challengeFor(verifier: string): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))))
}

const pendingSchema = z.object({
  verifier: z.string().min(43).max(128), state: z.string().min(16), timeRange: z.enum(['short_term', 'medium_term', 'long_term']),
}).strict()
export type PendingAuthorization = z.infer<typeof pendingSchema>

/** Build the Spotify consent URL and remember the one-time values for the callback (per-tab sessionStorage). */
export async function startAuthorization(options: {
  clientId: string; redirectUri: string; timeRange?: TimeRange; storage: KeyValueStore
}): Promise<string> {
  const pending: PendingAuthorization = {
    verifier: createVerifier(), state: base64url(crypto.getRandomValues(new Uint8Array(24))), timeRange: options.timeRange ?? 'medium_term',
  }
  options.storage.setItem(PKCE_STORAGE_KEY, JSON.stringify(pending))
  const url = new URL(AUTHORIZE_URL)
  url.search = new URLSearchParams({
    client_id: options.clientId, response_type: 'code', redirect_uri: options.redirectUri,
    scope: SPOTIFY_SCOPES.join(' '), state: pending.state,
    code_challenge_method: 'S256', code_challenge: await challengeFor(pending.verifier),
  }).toString()
  return url.toString()
}

const tokenSchema = z.object({ access_token: z.string().min(1), token_type: z.string() })

/**
 * Handle the redirect back from Spotify. Always clears the stored one-time values, whatever the outcome.
 * Returns the access token (memory only) and the chosen time range.
 */
export async function completeAuthorization(options: {
  params: URLSearchParams; clientId: string; redirectUri: string; storage: KeyValueStore; fetch: typeof fetch; timeoutMs?: number
}): Promise<Outcome<{ accessToken: string; timeRange: TimeRange }>> {
  const raw = options.storage.getItem(PKCE_STORAGE_KEY)
  options.storage.removeItem(PKCE_STORAGE_KEY)
  if (options.params.get('error')) return { ok: false, error: 'CANCELLED' }
  let pending: PendingAuthorization
  try {
    const parsed = pendingSchema.safeParse(raw ? JSON.parse(raw) : null)
    if (!parsed.success) return { ok: false, error: 'STATE_MISMATCH' }
    pending = parsed.data
  } catch {
    return { ok: false, error: 'STATE_MISMATCH' }
  }
  const code = options.params.get('code')
  if (!code || options.params.get('state') !== pending.state) return { ok: false, error: 'STATE_MISMATCH' }
  try {
    const response = await options.fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code', code, redirect_uri: options.redirectUri,
        client_id: options.clientId, code_verifier: pending.verifier,
      }),
      signal: AbortSignal.timeout(options.timeoutMs ?? 10000),
    })
    // An expired or reused code is a 400: treat like an expired link so the user starts again.
    if (response.status === 400) return { ok: false, error: 'STATE_MISMATCH' }
    if (!response.ok) return { ok: false, error: 'PROVIDER_UNAVAILABLE' }
    const token = tokenSchema.safeParse(await response.json())
    if (!token.success) return { ok: false, error: 'PROVIDER_UNAVAILABLE' }
    return { ok: true, data: { accessToken: token.data.access_token, timeRange: pending.timeRange } }
  } catch {
    return { ok: false, error: 'PROVIDER_UNAVAILABLE' }
  }
}

// ---- Listening data ----

const artistSchema = z.object({ name: z.string(), genres: z.array(z.string()).optional() })
const trackSchema = z.object({ name: z.string(), artists: z.array(z.object({ name: z.string() })).default([]) })
export type SpotifyArtist = z.infer<typeof artistSchema>
export type SpotifyTrack = z.infer<typeof trackSchema>

const topArtistsSchema = z.object({ items: z.array(artistSchema) })
const topTracksSchema = z.object({ items: z.array(trackSchema) })
const followedSchema = z.object({ artists: z.object({ items: z.array(artistSchema), next: z.string().nullable().optional() }) })
// Recently played and liked songs can include unavailable items with a null track.
const recentSchema = z.object({ items: z.array(z.object({ track: trackSchema.nullable() })) })
const likedSchema = z.object({ items: z.array(z.object({ track: trackSchema.nullable() })), next: z.string().nullable().optional() })

export type ListeningSource = 'topArtists' | 'topTracks' | 'followedArtists' | 'recentTracks' | 'likedTracks'
export type Listening = {
  topArtists: SpotifyArtist[]; followedArtists: SpotifyArtist[]
  topTracks: SpotifyTrack[]; recentTracks: SpotifyTrack[]; likedTracks: SpotifyTrack[]
  /** Lists Spotify didn't return (after one retry). The import still goes ahead with the rest. */
  incomplete?: ListeningSource[]
}

class SpotifyFailure extends Error {
  constructor(readonly reason: ImportError) { super(reason) }
}

const MAX_RETRY_WAIT_MS = 5000

/**
 * Fetch everything the import needs. Each request is retried once on a rate limit (429), server error or
 * network failure/timeout. One list failing doesn't sink the import: the rest are returned and the failed
 * ones are listed in `incomplete`. Any 403 means the account isn't on the app's tester allowlist.
 */
export async function fetchListening(options: {
  accessToken: string; timeRange: TimeRange; fetch: typeof fetch; timeoutMs?: number; retryDelayMs?: number
}): Promise<Outcome<Listening>> {
  const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
  const get = async <T>(url: string, schema: z.ZodType<T>): Promise<T> => {
    const endpoint = new URL(url).pathname
    for (let attempt = 0; ; attempt++) {
      let response: Response
      try {
        response = await options.fetch(url, {
          headers: { Authorization: `Bearer ${options.accessToken}` },
          signal: AbortSignal.timeout(options.timeoutMs ?? 10000),
        })
      } catch {
        console.warn('Spotify request failed', { endpoint, status: 'network', attempt })
        if (attempt === 0) { await wait(options.retryDelayMs ?? 1000); continue }
        throw new SpotifyFailure('PROVIDER_UNAVAILABLE')
      }
      if (response.status === 403) throw new SpotifyFailure('NOT_ALLOWLISTED')
      if (response.ok) {
        const parsed = schema.safeParse(await response.json().catch(() => null))
        if (parsed.success) return parsed.data
        console.warn('Spotify response not understood', { endpoint })
        throw new SpotifyFailure('PROVIDER_UNAVAILABLE')
      }
      console.warn('Spotify request failed', { endpoint, status: response.status, attempt })
      if (attempt === 0 && (response.status === 429 || response.status >= 500)) {
        const retryAfter = Number(response.headers.get('Retry-After'))
        await wait(Math.min(retryAfter > 0 ? retryAfter * 1000 : options.retryDelayMs ?? 1000, MAX_RETRY_WAIT_MS))
        continue
      }
      throw new SpotifyFailure('PROVIDER_UNAVAILABLE')
    }
  }
  // Only follow pagination links that point back at the Spotify API.
  const sameApi = (next: string | null | undefined) => next && next.startsWith(`${API_URL}/`) ? next : null
  // Paged lists keep the pages already loaded if a later page fails.
  async function paged<T, P>(first: string, max: number, schema: z.ZodType<P>, read: (page: P) => { items: T[]; next: string | null }) {
    const items: T[] = []
    let url: string | null = first
    while (url && items.length < max) {
      let page: P
      try { page = await get(url, schema) } catch (error) { if (items.length === 0) throw error; break }
      const { items: more, next } = read(page)
      items.push(...more)
      url = sameApi(next)
    }
    return items.slice(0, max)
  }

  const range = encodeURIComponent(options.timeRange)
  const sources: [ListeningSource, Promise<SpotifyArtist[] | SpotifyTrack[]>][] = [
    ['topArtists', get(`${API_URL}/me/top/artists?limit=50&time_range=${range}`, topArtistsSchema).then(r => r.items)],
    ['topTracks', get(`${API_URL}/me/top/tracks?limit=50&time_range=${range}`, topTracksSchema).then(r => r.items)],
    ['followedArtists', paged(`${API_URL}/me/following?type=artist&limit=50`, MAX_FOLLOWED, followedSchema,
      page => ({ items: page.artists.items, next: page.artists.next ?? null }))],
    ['recentTracks', get(`${API_URL}/me/player/recently-played?limit=50`, recentSchema).then(r => r.items.flatMap(i => i.track ? [i.track] : []))],
    ['likedTracks', paged(`${API_URL}/me/tracks?limit=50`, MAX_LIKED, likedSchema,
      page => ({ items: page.items.flatMap(item => item.track ? [item.track] : []), next: page.next ?? null }))],
  ]
  const settled = await Promise.allSettled(sources.map(([, promise]) => promise))
  const failures = settled.flatMap(r => r.status === 'rejected' ? [r.reason] : [])
  for (const reason of failures) if (!(reason instanceof SpotifyFailure)) throw reason
  if (failures.some(f => f.reason === 'NOT_ALLOWLISTED')) return { ok: false, error: 'NOT_ALLOWLISTED' }
  if (failures.length === sources.length) return { ok: false, error: 'PROVIDER_UNAVAILABLE' }

  const data: Listening = { topArtists: [], topTracks: [], followedArtists: [], recentTracks: [], likedTracks: [] }
  const incomplete: ListeningSource[] = []
  settled.forEach((result, index) => {
    const key = sources[index][0]
    if (result.status === 'fulfilled') (data[key] as unknown[]) = result.value
    else incomplete.push(key)
  })
  if (incomplete.length) data.incomplete = incomplete
  const lists = [data.topArtists, data.topTracks, data.followedArtists, data.recentTracks, data.likedTracks]
  if (lists.every(list => list.length === 0)) return { ok: false, error: incomplete.length ? 'PROVIDER_UNAVAILABLE' : 'NO_DATA' }
  return { ok: true, data }
}

export const IMPORT_ERROR_MESSAGES: Record<ImportError, string> = {
  CANCELLED: 'Spotify import was cancelled. Nothing was changed.',
  STATE_MISMATCH: 'This Spotify import link expired. Start the import again.',
  NOT_ALLOWLISTED: 'Spotify import is in limited beta, and your Spotify account isn’t enabled yet.',
  PROVIDER_UNAVAILABLE: 'Spotify is unavailable right now. Try again or add music manually.',
  NO_DATA: 'Spotify doesn’t have enough listening history for this account yet.',
}
