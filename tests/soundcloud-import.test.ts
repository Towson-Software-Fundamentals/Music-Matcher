import { describe, expect, it, vi } from 'vitest'
import {
  SC_API_URL, SC_AUTHORIZE_URL, SC_PKCE_STORAGE_KEY, completeSoundCloudAuthorization, fetchSoundCloudListening, startSoundCloudAuthorization,
} from '../src/features/streaming-import/soundcloud'
import { buildCandidates } from '../src/features/streaming-import/mapping'
import { challengeFor } from '../src/features/streaming-import/pkce'
import { createHandler, SC_TOKEN_URL, type Deps } from '../supabase/functions/soundcloud-token/handler.ts'

// F09D: SoundCloud import client, mapping and the soundcloud-token Edge Function. No live calls.
const TOKEN = 'sc-access-token-123'
const clientId = 'AbCdEf0123456789AbCdEf0123456789'
const redirectUri = 'https://app.test/import/soundcloud/callback'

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
const scTrack = (title: string, username: string, genre: string | null = null) => ({ title, user: { username }, genre, urn: `soundcloud:tracks:${title}` })

describe('SoundCloud sign-in', () => {
  it('builds the consent URL with PKCE and remembers the one-time values', async () => {
    const storage = memoryStorage()
    const url = new URL(await startSoundCloudAuthorization({ clientId, redirectUri, storage }))
    expect(url.origin + url.pathname).toBe(SC_AUTHORIZE_URL)
    const saved = JSON.parse(storage.map.get(SC_PKCE_STORAGE_KEY)!)
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: clientId, redirect_uri: redirectUri, response_type: 'code',
      code_challenge: await challengeFor(saved.verifier), code_challenge_method: 'S256', state: saved.state,
    })
  })

  it('sends the code and verifier to the exchange, and clears the stored values', async () => {
    const storage = memoryStorage()
    await startSoundCloudAuthorization({ clientId, redirectUri, storage })
    const { state, verifier } = JSON.parse(storage.map.get(SC_PKCE_STORAGE_KEY)!)
    const exchange = vi.fn(async () => ({ ok: true as const, data: { accessToken: TOKEN } }))
    const result = await completeSoundCloudAuthorization({ params: new URLSearchParams({ code: 'abc', state }), redirectUri, storage, exchange })
    expect(result).toEqual({ ok: true, data: { accessToken: TOKEN } })
    expect(exchange).toHaveBeenCalledWith({ code: 'abc', codeVerifier: verifier, redirectUri })
    expect(storage.map.has(SC_PKCE_STORAGE_KEY)).toBe(false)
  })

  it('rejects a cancelled consent, a wrong state, and a failing exchange without leaking', async () => {
    const exchange = vi.fn(async () => { throw new Error('network') })
    for (const [params, error] of [[{ error: 'access_denied' }, 'CANCELLED'], [{ code: 'abc', state: 'forged-state-value-1234' }, 'STATE_MISMATCH']] as const) {
      const storage = memoryStorage()
      await startSoundCloudAuthorization({ clientId, redirectUri, storage })
      expect(await completeSoundCloudAuthorization({ params: new URLSearchParams(params), redirectUri, storage, exchange })).toEqual({ ok: false, error })
    }
    expect(exchange).not.toHaveBeenCalled()
    const storage = memoryStorage()
    await startSoundCloudAuthorization({ clientId, redirectUri, storage })
    const { state } = JSON.parse(storage.map.get(SC_PKCE_STORAGE_KEY)!)
    expect(await completeSoundCloudAuthorization({ params: new URLSearchParams({ code: 'abc', state }), redirectUri, storage, exchange }))
      .toEqual({ ok: false, error: 'PROVIDER_UNAVAILABLE' })
  })
})

function fakeSoundCloud(override: (path: string) => Response | null = () => null) {
  const calls: string[] = []
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    calls.push(url.pathname + url.search)
    expect(new Headers(init?.headers).get('Authorization')).toBe(`OAuth ${TOKEN}`)
    const replaced = override(url.pathname)
    if (replaced) return replaced
    switch (url.pathname) {
      case '/me/followings': return json({ collection: [{ username: 'Tems' }, { username: 'Odunsi' }], next_href: null })
      case '/me/likes/tracks': return json({ collection: [scTrack('Free Mind', 'Tems', 'R&B'), { title: 7 }, scTrack('Wet', 'Odunsi', 'Alté')], next_href: null })
      case '/me/recently-played/tracks': return json([scTrack('Free Mind', 'Tems', 'R&B'), scTrack('Ojuelegba', 'Wizkid', null)])
      default: throw new Error(`unexpected ${url.pathname}`)
    }
  })
  return { fetch: fetchMock as unknown as typeof fetch, calls }
}
const listen = (fetchImpl: typeof fetch) => fetchSoundCloudListening({ accessToken: TOKEN, fetch: fetchImpl, retryDelayMs: 0 })

describe('SoundCloud listening data', () => {
  it('reads follows, likes and recent plays, skipping entries it can’t read', async () => {
    const sc = fakeSoundCloud()
    const result = await listen(sc.fetch)
    expect(result).toEqual({ ok: true, data: {
      topArtists: [], topTracks: [], followedArtists: [{ name: 'Tems' }, { name: 'Odunsi' }],
      likedTracks: [{ name: 'Free Mind', artists: [{ name: 'Tems' }], genres: ['R&B'] }, { name: 'Wet', artists: [{ name: 'Odunsi' }], genres: ['Alté'] }],
      recentTracks: [{ name: 'Free Mind', artists: [{ name: 'Tems' }], genres: ['R&B'] }, { name: 'Ojuelegba', artists: [{ name: 'Wizkid' }], genres: [] }],
    } })
    expect(sc.calls).toContain('/me/likes/tracks?limit=200&linked_partitioning=true')
    // One page each: likes share a small daily budget per app.
    expect(sc.calls).toHaveLength(3)
  })

  it('reports a failed list as incomplete, a 403 as refused, and ignores next links off the API', async () => {
    const partial = await listen(fakeSoundCloud(path => path === '/me/recently-played/tracks' ? json({}, 503) : null).fetch)
    expect(partial.ok && partial.data.incomplete).toEqual(['recentTracks'])
    expect(await listen(fakeSoundCloud(path => path === '/me/followings' ? json({}, 403) : null).fetch)).toEqual({ ok: false, error: 'NOT_ALLOWLISTED' })
    const offsite = fakeSoundCloud(path => path === '/me/followings' ? json({ collection: [{ username: 'A' }], next_href: 'https://evil.example/me/followings' }) : null)
    await listen(offsite.fetch)
    expect(offsite.calls.some(c => c.includes('evil'))).toBe(false)
    expect(SC_API_URL).toBe('https://api.soundcloud.com')
  })

  it('returns NO_DATA for an empty account', async () => {
    const empty = fakeSoundCloud(path => path === '/me/recently-played/tracks' ? json([]) : json({ collection: [] }))
    expect(await listen(empty.fetch)).toEqual({ ok: false, error: 'NO_DATA' })
  })

  it('maps to candidates with genres from track tags, counting a repeated track once', async () => {
    const result = await listen(fakeSoundCloud().fetch)
    if (!result.ok) throw new Error('expected data')
    const candidates = buildCandidates(result.data, [], 'soundcloud')
    expect(candidates.artists.map(a => [a.name, a.sources, a.provider])).toEqual([['Tems', ['followed'], 'soundcloud'], ['Odunsi', ['followed'], 'soundcloud']])
    expect(candidates.songs.map(s => [s.name, s.subtitle, s.sources])).toEqual([
      ['Free Mind', 'Tems', ['recent', 'liked']], ['Ojuelegba', 'Wizkid', ['recent']], ['Wet', 'Odunsi', ['liked']],
    ])
    expect(candidates.genres.map(g => g.name)).toEqual(['Alté', 'R&B'])
  })
})

describe('soundcloud-token Edge Function', () => {
  const SECRET = 'sc-client-secret-xyz'
  const body = { code: 'the-code', codeVerifier: 'v'.repeat(64), redirectUri }
  function setup(options: { env?: Record<string, string | undefined>; response?: Response | Error } = {}) {
    const env: Record<string, string | undefined> = { SOUNDCLOUD_CLIENT_ID: clientId, SOUNDCLOUD_CLIENT_SECRET: SECRET, APP_ORIGIN: 'https://app.test', ...options.env }
    const fetchMock = vi.fn(async (...call: [RequestInfo | URL, RequestInit?]) => {
      void call
      const next = options.response ?? json({ access_token: TOKEN, refresh_token: 'refresh-me', expires_in: 3600 })
      if (next instanceof Error) throw next
      return next
    })
    const logs: string[] = []
    const deps: Deps = {
      env: name => env[name], getUserId: async token => token === 'good-token' ? 'user-1' : null,
      fetch: fetchMock as unknown as typeof fetch, log: (message, detail) => logs.push(`${message} ${JSON.stringify(detail ?? {})}`),
    }
    return { handler: createHandler(deps), fetchMock, logs }
  }
  const post = (payload: unknown, token: string | null = 'good-token') => new Request('https://fn.test/soundcloud-token', {
    method: 'POST', headers: token ? { authorization: `Bearer ${token}` } : {}, body: typeof payload === 'string' ? payload : JSON.stringify(payload),
  })

  it('exchanges the code with the secret and returns only the access token', async () => {
    const { handler, fetchMock, logs } = setup()
    const response = await handler(post(body))
    expect(response.status).toBe(200)
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('https://app.test')
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    const text = await response.text()
    expect(JSON.parse(text)).toEqual({ data: { accessToken: TOKEN }, error: null })
    expect(text).not.toContain('refresh-me')
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe(SC_TOKEN_URL)
    expect(Object.fromEntries(init!.body as URLSearchParams)).toEqual({
      grant_type: 'authorization_code', client_id: clientId, client_secret: SECRET, redirect_uri: redirectUri, code_verifier: body.codeVerifier, code: 'the-code',
    })
    expect(logs).toEqual([])
  })

  it('refuses without credentials configured, without sign-in, or for another redirect', async () => {
    expect((await setup({ env: { SOUNDCLOUD_CLIENT_SECRET: undefined } }).handler(post(body))).status).toBe(503)
    expect((await setup().handler(post(body, null))).status).toBe(401)
    expect((await setup().handler(post(body, 'bad-token'))).status).toBe(401)
    const other = setup()
    const response = await other.handler(post({ ...body, redirectUri: 'https://evil.example/import/soundcloud/callback' }))
    expect(response.status).toBe(400)
    expect(other.fetchMock).not.toHaveBeenCalled()
    expect((await setup().handler(post('{not json'))).status).toBe(400)
    expect((await setup().handler(post({ ...body, extra: 1 }))).status).toBe(400)
  })

  it('maps SoundCloud failures and never logs the code, secret or token', async () => {
    const rejected = setup({ response: json({ error: 'invalid_grant' }, 400) })
    const response = await rejected.handler(post(body))
    expect(response.status).toBe(400)
    expect((await response.json()).error.code).toBe('INVALID_GRANT')
    expect((await setup({ response: json({}, 502) }).handler(post(body))).status).toBe(503)
    const network = setup({ response: new Error('down') })
    expect((await network.handler(post(body))).status).toBe(503)
    const all = [...rejected.logs, ...network.logs].join('\n')
    for (const secret of ['the-code', SECRET, TOKEN]) expect(all).not.toContain(secret)
  })

  it('answers the CORS preflight and rejects other methods', async () => {
    const { handler } = setup()
    expect((await handler(new Request('https://fn.test/x', { method: 'OPTIONS' }))).status).toBe(204)
    expect((await handler(new Request('https://fn.test/x', { method: 'GET' }))).status).toBe(405)
  })
})
