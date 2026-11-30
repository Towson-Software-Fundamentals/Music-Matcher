import { z } from 'zod'
import { createGetter, sameApi, settleSources, toListening } from './http'
import { challengeFor, createState, createVerifier, pendingBase, takeCallback } from './pkce'
import type { ImportArtist, ImportError, ImportTrack, KeyValueStore, Listening, ListeningSource, Outcome } from './types'

/**
 * F09A: Spotify sign-in (Authorization Code with PKCE) and listening-data fetch, entirely in the browser.
 * The access token is only ever held in memory by the caller; nothing here writes it to storage or logs it.
 */

export { base64url, challengeFor, createVerifier } from './pkce'
export type { ImportError, Listening, ListeningSource, Outcome } from './types'
export type SpotifyArtist = ImportArtist
export type SpotifyTrack = ImportTrack

export const SPOTIFY_SCOPES = ['user-top-read', 'user-follow-read', 'user-read-recently-played', 'user-library-read'] as const
export const AUTHORIZE_URL = 'https://accounts.spotify.com/authorize'
export const TOKEN_URL = 'https://accounts.spotify.com/api/token'
export const API_URL = 'https://api.spotify.com/v1'
export const PKCE_STORAGE_KEY = 'spotify-import-pkce'
/** Page caps for the paged endpoints (50 per page). */
export const MAX_FOLLOWED = 200
export const MAX_LIKED = 200

export type TimeRange = 'short_term' | 'medium_term' | 'long_term'

const pendingSchema = z.object({ ...pendingBase, timeRange: z.enum(['short_term', 'medium_term', 'long_term']) }).strict()
export type PendingAuthorization = z.infer<typeof pendingSchema>

/** Build the Spotify consent URL and remember the one-time values for the callback (per-tab sessionStorage). */
export async function startAuthorization(options: {
  clientId: string; redirectUri: string; timeRange?: TimeRange; storage: KeyValueStore
}): Promise<string> {
  const pending: PendingAuthorization = { verifier: createVerifier(), state: createState(), timeRange: options.timeRange ?? 'medium_term' }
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
  const callback = takeCallback(options.params, options.storage, PKCE_STORAGE_KEY, pendingSchema)
  if (!callback.ok) return callback
  const { pending, code } = callback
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

const topArtistsSchema = z.object({ items: z.array(artistSchema) })
const topTracksSchema = z.object({ items: z.array(trackSchema) })
const followedSchema = z.object({ artists: z.object({ items: z.array(artistSchema), next: z.string().nullable().optional() }) })
// Recently played and liked songs can include unavailable items with a null track.
const recentSchema = z.object({ items: z.array(z.object({ track: trackSchema.nullable() })) })
const likedSchema = z.object({ items: z.array(z.object({ track: trackSchema.nullable() })), next: z.string().nullable().optional() })

/**
 * Fetch everything the import needs. Each request is retried once on a rate limit (429), server error or
 * network failure/timeout. One list failing doesn't sink the import: the rest are returned and the failed
 * ones are listed in `incomplete`. Any 403 means the account isn't on the app's tester allowlist.
 */
export async function fetchListening(options: {
  accessToken: string; timeRange: TimeRange; fetch: typeof fetch; timeoutMs?: number; retryDelayMs?: number
}): Promise<Outcome<Listening>> {
  const get = createGetter({ ...options, label: 'Spotify', authorization: `Bearer ${options.accessToken}`, forbidden: [403] })
  // Paged lists keep the pages already loaded if a later page fails.
  async function paged<T, P>(first: string, max: number, schema: z.ZodType<P>, read: (page: P) => { items: T[]; next: string | null }) {
    const items: T[] = []
    let url: string | null = first
    while (url && items.length < max) {
      let page: P
      try { page = await get(url, schema) } catch (error) { if (items.length === 0) throw error; break }
      const { items: more, next } = read(page)
      items.push(...more)
      url = sameApi(API_URL, next)
    }
    return items.slice(0, max)
  }

  const range = encodeURIComponent(options.timeRange)
  const sources: [ListeningSource, Promise<ImportArtist[] | ImportTrack[]>][] = [
    ['topArtists', get(`${API_URL}/me/top/artists?limit=50&time_range=${range}`, topArtistsSchema).then(r => r.items)],
    ['topTracks', get(`${API_URL}/me/top/tracks?limit=50&time_range=${range}`, topTracksSchema).then(r => r.items)],
    ['followedArtists', paged(`${API_URL}/me/following?type=artist&limit=50`, MAX_FOLLOWED, followedSchema,
      page => ({ items: page.artists.items, next: page.artists.next ?? null }))],
    ['recentTracks', get(`${API_URL}/me/player/recently-played?limit=50`, recentSchema).then(r => r.items.flatMap(i => i.track ? [i.track] : []))],
    ['likedTracks', paged(`${API_URL}/me/tracks?limit=50`, MAX_LIKED, likedSchema,
      page => ({ items: page.items.flatMap(item => item.track ? [item.track] : []), next: page.next ?? null }))],
  ]
  return toListening(await settleSources(sources))
}

/** Spotify's development mode only serves accounts the app owner adds by email. */
export const BETA_SEATS = 5
export const BETA_CONTACT = 'hello@billymitchell.dev'

export const IMPORT_ERROR_MESSAGES: Record<ImportError, string> = {
  CANCELLED: 'Spotify import was cancelled. Nothing was changed.',
  STATE_MISMATCH: 'This Spotify import link expired. Start the import again.',
  NOT_ALLOWLISTED: `Your Spotify account isn’t on the beta list yet. Email ${BETA_CONTACT} with your Spotify account’s email to be added (${BETA_SEATS} spots).`,
  PROVIDER_UNAVAILABLE: 'Spotify is unavailable right now. Try again or add music manually.',
  NO_DATA: 'Spotify doesn’t have enough listening history for this account yet.',
}
