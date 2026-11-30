import { describe, expect, it, vi } from 'vitest'
import {
  API_URL, AUTHORIZE_URL, MAX_FOLLOWED, MAX_LIKED, PKCE_STORAGE_KEY, SPOTIFY_SCOPES, TOKEN_URL,
  challengeFor, completeAuthorization, createVerifier, fetchListening, startAuthorization, type Listening,
} from '../src/features/streaming-import/spotify'
import { buildCandidates, deriveGenres, remainingRoom, toPreferenceInputs } from '../src/features/streaming-import/mapping'
import { validatePreferences } from '../src/shared/contracts'

const TOKEN = 'secret-access-token-123'
const clientId = '0123456789abcdef0123456789abcdef'
const redirectUri = 'http://127.0.0.1:5180/import/spotify/callback'

function memoryStorage() {
  const map = new Map<string, string>()
  return {
    map,
    getItem: vi.fn((k: string) => map.get(k) ?? null),
    setItem: vi.fn((k: string, v: string) => { map.set(k, v) }),
    removeItem: vi.fn((k: string) => { map.delete(k) }),
  }
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const artist = (name: string, genres: string[] = []) => ({ name, genres, id: name })
const track = (name: string, ...artists: string[]) => ({ name, artists: artists.map(a => ({ name: a })) })

/** A fake Spotify Web API. `override` can replace any response by path. */
function fakeSpotify(data: Partial<{
  top: ReturnType<typeof artist>[]; tracks: ReturnType<typeof track>[]; followed: ReturnType<typeof artist>[]
  recent: ReturnType<typeof track>[]; liked: (ReturnType<typeof track> | null)[]
}> = {}, override: (path: string) => Response | null = () => null) {
  const calls: string[] = []
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    calls.push(url.pathname + url.search)
    expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${TOKEN}`)
    const replaced = override(url.pathname)
    if (replaced) return replaced
    const page = <T>(all: T[]) => {
      const offset = Number(url.searchParams.get('offset') ?? 0)
      return { items: all.slice(offset, offset + 50), next: offset + 50 < all.length ? `${url.origin}${url.pathname}?limit=50&offset=${offset + 50}` : null }
    }
    switch (url.pathname) {
      case '/v1/me/top/artists': return json({ items: data.top ?? [] })
      case '/v1/me/top/tracks': return json({ items: data.tracks ?? [] })
      case '/v1/me/following': {
        expect(url.searchParams.get('type')).toBe('artist')
        const all = data.followed ?? []
        const after = Number(url.searchParams.get('after') ?? 0)
        const items = all.slice(after, after + 50)
        return json({ artists: { items, next: after + 50 < all.length ? `${API_URL}/me/following?type=artist&limit=50&after=${after + 50}` : null } })
      }
      case '/v1/me/player/recently-played': return json({ items: (data.recent ?? []).map(t => ({ track: t, played_at: '2026-11-29T00:00:00Z' })) })
      case '/v1/me/tracks': { const p = page(data.liked ?? []); return json({ items: p.items.map(t => ({ track: t })), next: p.next }) }
      default: throw new Error(`unexpected ${url.pathname}`)
    }
  })
  return { fetch: fetchMock as unknown as typeof fetch, calls }
}
const listen = (fetchImpl: typeof fetch) => fetchListening({ accessToken: TOKEN, timeRange: 'medium_term', fetch: fetchImpl, retryDelayMs: 0 })
const empty: Listening = { topArtists: [], followedArtists: [], topTracks: [], recentTracks: [], likedTracks: [] }

describe('Spotify PKCE sign-in', () => {
  it('derives the RFC 7636 test-vector challenge', async () => {
    expect(await challengeFor('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM')
  })

  it('creates unpadded, URL-safe verifiers of valid length', () => {
    const verifiers = new Set(Array.from({ length: 20 }, createVerifier))
    expect(verifiers.size).toBe(20)
    for (const v of verifiers) expect(v).toMatch(/^[A-Za-z0-9_-]{64}$/)
  })

  it('builds the consent URL with the four read scopes and stores the one-time values', async () => {
    const storage = memoryStorage()
    const url = new URL(await startAuthorization({ clientId, redirectUri, timeRange: 'long_term', storage }))
    expect(`${url.origin}${url.pathname}`).toBe(AUTHORIZE_URL)
    expect(url.searchParams.get('scope')).toBe('user-top-read user-follow-read user-read-recently-played user-library-read')
    expect(SPOTIFY_SCOPES.some(s => /modify|write|private|email/.test(s))).toBe(false)
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    expect(url.searchParams.get('redirect_uri')).toBe(redirectUri)
    const pending = JSON.parse(storage.map.get(PKCE_STORAGE_KEY)!)
    expect(url.searchParams.get('state')).toBe(pending.state)
    expect(url.searchParams.get('code_challenge')).toBe(await challengeFor(pending.verifier))
    expect(pending.timeRange).toBe('long_term')
    expect(url.toString()).not.toContain(pending.verifier)
  })

  async function callback(params: Record<string, string>, tokenResponse: () => Response | Promise<Response> = () => json({ access_token: TOKEN, token_type: 'Bearer', refresh_token: 'r' })) {
    const storage = memoryStorage()
    await startAuthorization({ clientId, redirectUri, storage })
    const { state, verifier } = JSON.parse(storage.map.get(PKCE_STORAGE_KEY)!)
    const fetchMock = vi.fn<(url: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(async () => tokenResponse())
    const result = await completeAuthorization({
      params: new URLSearchParams(Object.fromEntries(Object.entries(params).map(([k, v]) => [k, v.replace('{state}', state)]))),
      clientId, redirectUri, storage, fetch: fetchMock as unknown as typeof fetch,
    })
    return { result, storage, fetchMock, verifier }
  }

  it('exchanges the code with the verifier and returns the token only in memory', async () => {
    const { result, storage, fetchMock, verifier } = await callback({ code: 'abc', state: '{state}' })
    expect(result).toEqual({ ok: true, data: { accessToken: TOKEN, timeRange: 'medium_term' } })
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe(TOKEN_URL)
    const body = new URLSearchParams(String(init?.body))
    expect(Object.fromEntries(body)).toEqual({ grant_type: 'authorization_code', code: 'abc', redirect_uri: redirectUri, client_id: clientId, code_verifier: verifier })
    expect(storage.map.has(PKCE_STORAGE_KEY)).toBe(false)
    for (const call of storage.setItem.mock.calls) expect(call.join(' ')).not.toContain(TOKEN)
  })

  it('reports cancel, state mismatch, missing values and expired codes, clearing stored values each time', async () => {
    for (const [params, error, token] of [
      [{ error: 'access_denied', state: '{state}' }, 'CANCELLED', undefined],
      [{ code: 'abc', state: 'wrong' }, 'STATE_MISMATCH', undefined],
      [{ code: 'abc' }, 'STATE_MISMATCH', undefined],
      [{ state: '{state}' }, 'STATE_MISMATCH', undefined],
      [{ code: 'abc', state: '{state}' }, 'STATE_MISMATCH', () => json({ error: 'invalid_grant' }, 400)],
      [{ code: 'abc', state: '{state}' }, 'PROVIDER_UNAVAILABLE', () => json({}, 503)],
      [{ code: 'abc', state: '{state}' }, 'PROVIDER_UNAVAILABLE', () => { throw new TypeError('network') }],
      [{ code: 'abc', state: '{state}' }, 'PROVIDER_UNAVAILABLE', () => json({ nope: true })],
    ] as const) {
      const { result, storage } = await callback(params as Record<string, string>, token)
      expect(result, JSON.stringify(params)).toEqual({ ok: false, error })
      expect(storage.map.has(PKCE_STORAGE_KEY)).toBe(false)
    }
  })

  it('rejects a callback with no stored values (opened in another tab)', async () => {
    const storage = memoryStorage()
    const result = await completeAuthorization({ params: new URLSearchParams({ code: 'abc', state: 'x'.repeat(32) }), clientId, redirectUri, storage, fetch: vi.fn() as unknown as typeof fetch })
    expect(result).toEqual({ ok: false, error: 'STATE_MISMATCH' })
  })
})

describe('fetching listening data', () => {
  it('fetches top items, follows, recent plays and liked songs with the chosen range', async () => {
    const spotify = fakeSpotify({ top: [artist('Tems')], tracks: [track('Essence', 'Wizkid', 'Tems')], followed: [artist('Burna Boy')], recent: [track('Calm Down', 'Rema')], liked: [track('Water', 'Tyla'), null] })
    const result = await fetchListening({ accessToken: TOKEN, timeRange: 'short_term', fetch: spotify.fetch, retryDelayMs: 0 })
    expect(result.ok && result.data).toMatchObject({
      topArtists: [{ name: 'Tems' }], topTracks: [{ name: 'Essence' }], followedArtists: [{ name: 'Burna Boy' }],
      recentTracks: [{ name: 'Calm Down' }], likedTracks: [{ name: 'Water' }],
    })
    expect(spotify.calls.filter(c => c.startsWith('/v1/me/top/')).every(c => c.includes('time_range=short_term'))).toBe(true)
  })

  it('follows pages for follows and liked songs up to the caps', async () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => artist(`Artist ${i}`))
    const spotify = fakeSpotify({ followed: many(260), liked: Array.from({ length: 230 }, (_, i) => track(`Song ${i}`, 'X')) })
    const result = await listen(spotify.fetch)
    expect(result.ok && result.data.followedArtists).toHaveLength(MAX_FOLLOWED)
    expect(result.ok && result.data.likedTracks).toHaveLength(MAX_LIKED)
    expect(spotify.calls.filter(c => c.startsWith('/v1/me/following'))).toHaveLength(4)
  })

  it('does not follow pagination links to other hosts', async () => {
    const spotify = fakeSpotify({}, path => path === '/v1/me/tracks'
      ? json({ items: [{ track: track('One', 'A') }], next: 'https://evil.example/steal' }) : null)
    const result = await listen(spotify.fetch)
    expect(result.ok && result.data.likedTracks).toHaveLength(1)
    expect(spotify.calls.some(c => c.includes('steal'))).toBe(false)
  })

  it('maps 403 to the limited-beta error, even when other lists load', async () => {
    const spotify = fakeSpotify({ top: [artist('A')] }, p => p === '/v1/me/following' ? json({ error: { status: 403 } }, 403) : null)
    expect(await listen(spotify.fetch)).toEqual({ ok: false, error: 'NOT_ALLOWLISTED' })
    expect(spotify.calls.filter(c => c.startsWith('/v1/me/following'))).toHaveLength(1) // 403 is not retried
  })

  it('retries a rate limit, server error or network failure once and then succeeds', async () => {
    for (const first of [() => json({}, 429), () => json({}, 503), () => { throw new TypeError('offline') }]) {
      let failed = false
      const spotify = fakeSpotify({ tracks: [track('Essence', 'Wizkid')] }, p => {
        if (p !== '/v1/me/top/tracks' || failed) return null
        failed = true
        return first()
      })
      const result = await listen(spotify.fetch)
      expect(result).toMatchObject({ ok: true, data: { topTracks: [{ name: 'Essence' }] } })
      expect(result.ok && result.data.incomplete).toBeUndefined()
      expect(spotify.calls.filter(c => c.startsWith('/v1/me/top/tracks'))).toHaveLength(2)
    }
  })

  it('honours Retry-After, capped at 5 seconds', async () => {
    vi.useFakeTimers()
    try {
      let calls = 0
      const spotify = fakeSpotify({ top: [artist('A')] }, p => p === '/v1/me/top/artists' && calls++ === 0
        ? new Response('{}', { status: 429, headers: { 'Retry-After': '30' } }) : null)
      const pending = listen(spotify.fetch)
      await vi.advanceTimersByTimeAsync(4999)
      expect(calls).toBe(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(await pending).toMatchObject({ ok: true, data: { topArtists: [{ name: 'A' }] } })
    } finally { vi.useRealTimers() }
  })

  it('keeps the lists that loaded when another keeps failing, and says which are missing', async () => {
    for (const status of [401, 429, 500, 503]) {
      const result = await listen(fakeSpotify({ top: [artist('A')] }, p => p === '/v1/me/top/tracks' ? json({}, status) : null).fetch)
      expect(result).toMatchObject({ ok: true, data: { topArtists: [{ name: 'A' }], incomplete: ['topTracks'] } })
    }
    const garbled = await listen(fakeSpotify({ followed: [artist('B')] }, p => p === '/v1/me/top/artists' ? json({ items: 'nope' }) : null).fetch)
    expect(garbled).toMatchObject({ ok: true, data: { followedArtists: [{ name: 'B' }], incomplete: ['topArtists'] } })
  })

  it('keeps earlier pages when a later page fails', async () => {
    const all = Array.from({ length: 120 }, (_, i) => track(`Song ${i}`, 'X'))
    const spotify = fakeSpotify({ liked: all })
    const original = spotify.fetch
    const flaky = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).includes('/me/tracks') && String(input).includes('offset=100') ? json({}, 500) : original(input, init)) as unknown as typeof fetch
    const result = await listen(flaky)
    expect(result.ok && result.data.likedTracks).toHaveLength(100)
    expect(result.ok && result.data.incomplete).toBeUndefined()
  })

  it('reports unavailable when nothing loads, or only failures and empty lists', async () => {
    const network = vi.fn(async () => { throw new TypeError('offline') }) as unknown as typeof fetch
    expect(await listen(network)).toEqual({ ok: false, error: 'PROVIDER_UNAVAILABLE' })
    expect(await listen(fakeSpotify({}, p => p === '/v1/me/top/artists' ? json({}, 500) : null).fetch)).toEqual({ ok: false, error: 'PROVIDER_UNAVAILABLE' })
  })

  it('times out slow requests', async () => {
    const slow = vi.fn((_: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('timeout', 'TimeoutError')))
    })) as unknown as typeof fetch
    expect(await fetchListening({ accessToken: TOKEN, timeRange: 'medium_term', fetch: slow, timeoutMs: 20, retryDelayMs: 0 })).toEqual({ ok: false, error: 'PROVIDER_UNAVAILABLE' })
  })

  it('reports no data for a brand-new account', async () => {
    expect(await listen(fakeSpotify().fetch)).toEqual({ ok: false, error: 'NO_DATA' })
  })
})

describe('mapping to preference candidates', () => {
  const listening: Listening = {
    topArtists: [artist('Burna Boy', ['afrobeats', 'afropop']), artist('Tems', ['afrobeats', 'alternative r&b']), artist('  Rema ', ['afrobeats'])],
    followedArtists: [artist('burna boy', ['afrobeats']), artist('Arijit Singh', ['filmi']), artist('', ['x']), artist('x'.repeat(201))],
    topTracks: [track('Essence', 'Wizkid', 'Tems'), track('Last Last', 'Burna Boy')],
    recentTracks: [track('essence', 'Wizkid'), track('Calm Down', 'Rema'), track('Calm Down', 'Rema')],
    likedTracks: [track('Tum Hi Ho', 'Arijit Singh'), track('Last  Last', 'Burna Boy')],
  }

  it('merges duplicates across lists and records every source', () => {
    const { artists, songs } = buildCandidates(listening, [])
    expect(artists.map(a => [a.name, a.sources])).toEqual([
      ['Burna Boy', ['top', 'followed']], ['Tems', ['top']], ['Rema', ['top']], ['Arijit Singh', ['followed']],
    ])
    expect(songs.map(s => [s.name, s.sources, s.subtitle])).toEqual([
      ['Essence', ['top', 'recent'], 'Wizkid, Tems'], ['Last Last', ['top', 'liked'], 'Burna Boy'],
      ['Calm Down', ['recent'], 'Rema'], ['Tum Hi Ho', ['liked'], 'Arijit Singh'],
    ])
    expect(artists.map(a => a.rank)).toEqual([1, 2, 3, 4])
  })

  it('derives genres by artist count, counting each artist once, and hides them when absent', () => {
    expect(deriveGenres([...listening.topArtists, ...listening.followedArtists])).toEqual(['afrobeats', 'afropop', 'alternative r&b', 'filmi', 'x'])
    expect(buildCandidates({ ...empty, topArtists: [artist('No Genres')] }, []).genres).toEqual([])
    const many = Array.from({ length: 15 }, (_, i) => artist(`A${i}`, [`genre ${String(i).padStart(2, '0')}`]))
    expect(deriveGenres(many)).toHaveLength(10)
  })

  it('marks items already in the draft and never ticks them', () => {
    const { artists, songs } = buildCandidates(listening, [{ type: 'artist', displayValue: 'TEMS' }, { type: 'song', displayValue: ' calm  down ' }])
    expect(artists.find(a => a.name === 'Tems')).toMatchObject({ alreadyAdded: true, selected: false })
    expect(songs.find(s => s.name === 'Calm Down')).toMatchObject({ alreadyAdded: true, selected: false })
    expect(artists.find(a => a.name === 'Burna Boy')).toMatchObject({ alreadyAdded: false, selected: true })
  })

  it('ticks up to 15 artists, 15 songs and 5 genres in rank order', () => {
    const big: Listening = {
      ...empty,
      topArtists: Array.from({ length: 40 }, (_, i) => artist(`Artist ${i}`, [`g${i % 8}`])),
      topTracks: Array.from({ length: 40 }, (_, i) => track(`Song ${i}`, 'X')),
    }
    const c = buildCandidates(big, [])
    expect(c.artists.filter(a => a.selected).map(a => a.rank)).toEqual(Array.from({ length: 15 }, (_, i) => i + 1))
    expect(c.songs.filter(s => s.selected)).toHaveLength(15)
    expect(c.genres.filter(g => g.selected)).toHaveLength(5)
    expect(remainingRoom(c, 0)).toBe(100 - 35)
  })

  it('takes turns across types when the profile is nearly full (95 used)', () => {
    const big: Listening = { ...empty, topArtists: Array.from({ length: 20 }, (_, i) => artist(`Artist ${i}`, ['pop'])), topTracks: Array.from({ length: 20 }, (_, i) => track(`Song ${i}`, 'X')) }
    const existing = Array.from({ length: 95 }, (_, i) => ({ type: 'genre' as const, displayValue: `existing ${i}` }))
    const c = buildCandidates(big, existing)
    expect([...c.artists, ...c.songs, ...c.genres].filter(x => x.selected).map(x => x.type)).toEqual(['artist', 'artist', 'song', 'song', 'genre'])
    expect(remainingRoom(c, 95)).toBe(0)
    expect(validatePreferences([...existing.map(e => ({ ...e, source: 'custom' as const })), ...toPreferenceInputs(c)])).toBeNull()
  })

  it('selects nothing when the profile is already full', () => {
    const existing = Array.from({ length: 100 }, (_, i) => ({ type: 'genre' as const, displayValue: `existing ${i}` }))
    const c = buildCandidates(listening, existing)
    expect(toPreferenceInputs(c)).toEqual([])
  })

  it('produces valid custom preferences with cleaned names and no overlong or blank entries', () => {
    const inputs = toPreferenceInputs(buildCandidates(listening, []))
    expect(inputs.every(i => i.source === 'custom')).toBe(true)
    expect(inputs).toContainEqual({ type: 'artist', source: 'custom', displayValue: 'Rema' })
    expect(inputs.some(i => i.source === 'custom' && (i.displayValue.length === 0 || i.displayValue.length > 200))).toBe(false)
    expect(validatePreferences(inputs)).toBeNull()
  })
})
