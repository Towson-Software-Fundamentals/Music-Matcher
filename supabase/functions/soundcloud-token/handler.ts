import { z } from 'zod'

/**
 * F09D: swap a SoundCloud authorization code for an access token. SoundCloud treats every app as confidential,
 * so the client secret has to stay here. Only signed-in users can call it, the redirect URI must be this app's
 * callback, and only the short-lived access token goes back (the refresh token is dropped). Nothing is stored,
 * and neither the code nor any token is logged.
 */
export const SC_TOKEN_URL = 'https://secure.soundcloud.com/oauth/token'
export const CALLBACK_PATH = '/import/soundcloud/callback'

export type Deps = {
  env: (name: string) => string | undefined
  /** Resolve a bearer token to an Auth user ID, or null when invalid/expired. */
  getUserId: (token: string) => Promise<string | null>
  fetch: typeof fetch
  log?: (message: string, detail?: Record<string, unknown>) => void
}

const requestSchema = z.object({
  code: z.string().min(1).max(1024),
  codeVerifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/),
  redirectUri: z.string().max(512),
}).strict()
const tokenSchema = z.object({ access_token: z.string().min(1) })

export function createHandler(deps: Deps) {
  const log = deps.log ?? ((message, detail) => console.error(message, detail ?? ''))
  return async (request: Request): Promise<Response> => {
    const origin = deps.env('APP_ORIGIN') ?? 'http://127.0.0.1:5180'
    const headers = {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Vary': 'Origin',
    }
    const fail = (status: number, code: string, message: string) =>
      new Response(JSON.stringify({ data: null, error: { code, message } }), { status, headers })
    const unavailable = () => fail(503, 'PROVIDER_UNAVAILABLE', 'SoundCloud import is unavailable right now.')

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers })
    if (request.method !== 'POST') return fail(405, 'VALIDATION_FAILED', 'Use POST.')

    const clientId = deps.env('SOUNDCLOUD_CLIENT_ID')
    const clientSecret = deps.env('SOUNDCLOUD_CLIENT_SECRET')
    if (!clientId || !clientSecret) {
      log('SoundCloud client credentials are not configured')
      return unavailable()
    }

    const token = request.headers.get('authorization')?.replace(/^Bearer /i, '')
    if (!token) return fail(401, 'UNAUTHENTICATED', 'Please sign in.')
    if (!await deps.getUserId(token)) return fail(401, 'UNAUTHENTICATED', 'Your session expired. Please sign in again.')

    let raw: unknown
    try {
      const text = await request.text()
      if (new TextEncoder().encode(text).length > 4096) return fail(400, 'VALIDATION_FAILED', 'Request is too large.')
      raw = JSON.parse(text)
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error
      return fail(400, 'VALIDATION_FAILED', 'Invalid JSON.')
    }
    const parsed = requestSchema.safeParse(raw)
    if (!parsed.success) return fail(400, 'VALIDATION_FAILED', 'Invalid SoundCloud sign-in request.')
    const { code, codeVerifier, redirectUri } = parsed.data
    // Only this app's own callback: the secret is never used to finish someone else's sign-in flow.
    if (redirectUri !== `${origin}${CALLBACK_PATH}`) return fail(400, 'VALIDATION_FAILED', 'Invalid SoundCloud redirect.')

    let response: Response
    try {
      response = await deps.fetch(SC_TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json; charset=utf-8' },
        body: new URLSearchParams({
          grant_type: 'authorization_code', client_id: clientId, client_secret: clientSecret,
          redirect_uri: redirectUri, code_verifier: codeVerifier, code,
        }),
        signal: AbortSignal.timeout(10000),
      })
    } catch {
      log('SoundCloud token request failed', { status: 'network' })
      return unavailable()
    }
    if (response.status === 400 || response.status === 401) {
      log('SoundCloud rejected the code', { status: response.status })
      return fail(400, 'INVALID_GRANT', 'This SoundCloud sign-in expired. Start the import again.')
    }
    if (!response.ok) {
      log('SoundCloud token request failed', { status: response.status })
      return unavailable()
    }
    const body = tokenSchema.safeParse(await response.json().catch(() => null))
    if (!body.success) {
      log('SoundCloud token response not understood')
      return unavailable()
    }
    return new Response(JSON.stringify({ data: { accessToken: body.data.access_token }, error: null }), { status: 200, headers })
  }
}
