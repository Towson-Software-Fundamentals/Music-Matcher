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
const recentSchema = z.object({ items: z.array(z.object({ track: trackSchema })) })
// Liked songs can include local files or unavailable items with a null track.
const likedSchema = z.object({ items: z.array(z.object({ track: trackSchema.nullable() })), next: z.string().nullable().optional() })

export type Listening = {
  topArtists: SpotifyArtist[]; followedArtists: SpotifyArtist[]
  topTracks: SpotifyTrack[]; recentTracks: SpotifyTrack[]; likedTracks: SpotifyTrack[]
}

class SpotifyFailure extends Error {
  constructor(readonly reason: ImportError) { super(reason) }
}

/** Fetch everything the import needs. Any 403 means the account isn't on the app's tester allowlist. */
export async function fetchListening(options: {
  accessToken: string; timeRange: TimeRange; fetch: typeof fetch; timeoutMs?: number
}): Promise<Outcome<Listening>> {
  const get = async <T>(url: string, schema: z.ZodType<T>): Promise<T> => {
    let response: Response
    try {
      response = await options.fetch(url, {
        headers: { Authorization: `Bearer ${options.accessToken}` },
        signal: AbortSignal.timeout(options.timeoutMs ?? 10000),
      })
    } catch {
      throw new SpotifyFailure('PROVIDER_UNAVAILABLE')
    }
    if (response.status === 403) throw new SpotifyFailure('NOT_ALLOWLISTED')
    if (!response.ok) throw new SpotifyFailure('PROVIDER_UNAVAILABLE')
    const parsed = schema.safeParse(await response.json().catch(() => null))
    if (!parsed.success) throw new SpotifyFailure('PROVIDER_UNAVAILABLE')
    return parsed.data
  }
  // Only follow pagination links that point back at the Spotify API.
  const sameApi = (next: string | null | undefined) => next && next.startsWith(`${API_URL}/`) ? next : null

  const followed = async () => {
    const artists: SpotifyArtist[] = []
    let url: string | null = `${API_URL}/me/following?type=artist&limit=50`
    while (url && artists.length < MAX_FOLLOWED) {
      const page: z.infer<typeof followedSchema> = await get(url, followedSchema)
      artists.push(...page.artists.items)
      url = sameApi(page.artists.next)
    }
    return artists.slice(0, MAX_FOLLOWED)
  }
  const liked = async () => {
    const tracks: SpotifyTrack[] = []
    let url: string | null = `${API_URL}/me/tracks?limit=50`
    while (url && tracks.length < MAX_LIKED) {
      const page: z.infer<typeof likedSchema> = await get(url, likedSchema)
      tracks.push(...page.items.flatMap(item => item.track ? [item.track] : []))
      url = sameApi(page.next)
    }
    return tracks.slice(0, MAX_LIKED)
  }

  const range = encodeURIComponent(options.timeRange)
  try {
    const [topArtists, topTracks, followedArtists, recent, likedTracks] = await Promise.all([
      get(`${API_URL}/me/top/artists?limit=50&time_range=${range}`, topArtistsSchema).then(r => r.items),
      get(`${API_URL}/me/top/tracks?limit=50&time_range=${range}`, topTracksSchema).then(r => r.items),
      followed(),
      get(`${API_URL}/me/player/recently-played?limit=50`, recentSchema).then(r => r.items.map(i => i.track)),
      liked(),
    ])
    const data = { topArtists, topTracks, followedArtists, recentTracks: recent, likedTracks }
    if (Object.values(data).every(list => list.length === 0)) return { ok: false, error: 'NO_DATA' }
    return { ok: true, data }
  } catch (error) {
    if (error instanceof SpotifyFailure) return { ok: false, error: error.reason }
    throw error
  }
}

export const IMPORT_ERROR_MESSAGES: Record<ImportError, string> = {
  CANCELLED: 'Spotify import was cancelled. Nothing was changed.',
  STATE_MISMATCH: 'This Spotify import link expired. Start the import again.',
  NOT_ALLOWLISTED: 'Spotify import is in limited beta, and your Spotify account isn’t enabled yet.',
  PROVIDER_UNAVAILABLE: 'Spotify is unavailable right now. Try again or add music manually.',
  NO_DATA: 'Spotify doesn’t have enough listening history for this account yet.',
}
