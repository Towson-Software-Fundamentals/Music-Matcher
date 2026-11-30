import { z } from 'zod'
import { createGetter, sameApi, settleSources, toListening } from './http'
import { challengeFor, createState, createVerifier, pendingBase, takeCallback } from './pkce'
import type { ImportArtist, ImportError, ImportTrack, KeyValueStore, ListeningSource, Listening, Outcome } from './types'

/**
 * F09D: SoundCloud sign-in (OAuth 2.1 Authorization Code with PKCE) and listening-data fetch.
 * SoundCloud treats every app as confidential, so the code is swapped for a token by the soundcloud-token
 * Edge Function, which holds the client secret. The token comes back to the browser, is held in memory only
 * for the reads below, and is never stored or logged.
 */

export const SC_AUTHORIZE_URL = 'https://secure.soundcloud.com/authorize'
export const SC_API_URL = 'https://api.soundcloud.com'
export const SC_PKCE_STORAGE_KEY = 'soundcloud-import-pkce'
/** One page of 200 each: the likes endpoints share a 500-requests-a-day budget per app. */
export const SC_MAX_FOLLOWED = 200
export const SC_MAX_LIKED = 200

const pendingSchema = z.object(pendingBase).strict()

export async function startSoundCloudAuthorization(options: { clientId: string; redirectUri: string; storage: KeyValueStore }): Promise<string> {
  const pending = { verifier: createVerifier(), state: createState() }
  options.storage.setItem(SC_PKCE_STORAGE_KEY, JSON.stringify(pending))
  const url = new URL(SC_AUTHORIZE_URL)
  url.search = new URLSearchParams({
    client_id: options.clientId, redirect_uri: options.redirectUri, response_type: 'code',
    code_challenge: await challengeFor(pending.verifier), code_challenge_method: 'S256', state: pending.state,
  }).toString()
  return url.toString()
}

export type CodeExchange = (request: { code: string; codeVerifier: string; redirectUri: string }) => Promise<Outcome<{ accessToken: string }>>

/** Handle the redirect back from SoundCloud. Always clears the stored one-time values, whatever the outcome. */
export async function completeSoundCloudAuthorization(options: {
  params: URLSearchParams; redirectUri: string; storage: KeyValueStore; exchange: CodeExchange
}): Promise<Outcome<{ accessToken: string }>> {
  const callback = takeCallback(options.params, options.storage, SC_PKCE_STORAGE_KEY, pendingSchema)
  if (!callback.ok) return callback
  try {
    return await options.exchange({ code: callback.code, codeVerifier: callback.pending.verifier, redirectUri: options.redirectUri })
  } catch {
    return { ok: false, error: 'PROVIDER_UNAVAILABLE' }
  }
}

// ---- Listening data ----

// Items are checked one by one so a single odd entry (a removed track, say) doesn't drop the whole list.
const trackSchema = z.object({
  title: z.string(), user: z.object({ username: z.string() }).nullish(), genre: z.string().nullish(),
})
const userSchema = z.object({ username: z.string() })
const listSchema = z.union([
  z.array(z.unknown()).transform(collection => ({ collection, next_href: null as string | null })),
  z.object({ collection: z.array(z.unknown()), next_href: z.string().nullish() }),
])

function toTrack(raw: unknown): ImportTrack[] {
  const parsed = trackSchema.safeParse(raw)
  if (!parsed.success) return []
  const { title, user, genre } = parsed.data
  const genres = genre?.trim() ? [genre.trim()] : []
  return [{ name: title, artists: user ? [{ name: user.username }] : [], genres }]
}
function toArtist(raw: unknown): ImportArtist[] {
  const parsed = userSchema.safeParse(raw)
  return parsed.success ? [{ name: parsed.data.username }] : []
}

/**
 * Read followed accounts, liked tracks and recent plays. Same rules as Spotify: one retry per request,
 * a failed list is reported as incomplete, and a 403 means SoundCloud refused this account.
 * SoundCloud has no "top" lists, so those stay empty.
 */
export async function fetchSoundCloudListening(options: {
  accessToken: string; fetch: typeof fetch; timeoutMs?: number; retryDelayMs?: number
}): Promise<Outcome<Listening>> {
  const get = createGetter({ ...options, label: 'SoundCloud', authorization: `OAuth ${options.accessToken}`, forbidden: [403] })
  async function paged<T>(first: string, max: number, map: (raw: unknown) => T[]) {
    const items: T[] = []
    let url: string | null = first
    while (url && items.length < max) {
      let page: z.infer<typeof listSchema>
      try { page = await get(url, listSchema) } catch (error) { if (items.length === 0) throw error; break }
      items.push(...page.collection.flatMap(map))
      url = sameApi(SC_API_URL, page.next_href)
    }
    return items.slice(0, max)
  }
  const sources: [ListeningSource, Promise<ImportArtist[] | ImportTrack[]>][] = [
    ['followedArtists', paged(`${SC_API_URL}/me/followings?limit=200&linked_partitioning=true`, SC_MAX_FOLLOWED, toArtist)],
    ['likedTracks', paged(`${SC_API_URL}/me/likes/tracks?limit=200&linked_partitioning=true`, SC_MAX_LIKED, toTrack)],
    ['recentTracks', get(`${SC_API_URL}/me/recently-played/tracks`, listSchema).then(page => page.collection.flatMap(toTrack))],
  ]
  return toListening(await settleSources(sources))
}

export const SOUNDCLOUD_ERROR_MESSAGES: Record<ImportError, string> = {
  CANCELLED: 'SoundCloud import was cancelled. Nothing was changed.',
  STATE_MISMATCH: 'This SoundCloud import link expired. Start the import again.',
  NOT_ALLOWLISTED: 'SoundCloud didn’t allow access to this account’s likes and follows.',
  PROVIDER_UNAVAILABLE: 'SoundCloud is unavailable right now. Try again or add music manually.',
  NO_DATA: 'This SoundCloud account has no likes, follows or recent plays to import yet.',
}
