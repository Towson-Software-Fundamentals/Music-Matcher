import { test, expect, type Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'

const userId = '10000000-0000-4000-8000-000000000001'
const a = '20000000-0000-4000-8000-000000000001'
const b = '20000000-0000-4000-8000-000000000002'
const resultId = '40000000-0000-4000-8000-000000000001'
const user = { id: userId, aud: 'authenticated', role: 'authenticated', email: 'demo@example.invalid', app_metadata: {}, user_metadata: {}, created_at: '2026-10-28T00:00:00Z' }
const own = { id: a, displayName: 'Alex', handle: 'alex', comparisonEnabled: true, revision: 1 }
const value = { type: 'genre', displayValue: 'Jazz', normalizedValue: 'jazz' }
const createdAt = '2026-10-28T18:00:00Z'
const snapshot = {
  id: resultId, createdAt, algorithmVersion: 'jaccard-text-v1',
  participantA: { profileId: a, displayName: 'Alex', handle: 'alex', preferenceRevision: 1, preferences: [value] },
  participantB: { profileId: b, displayName: 'Sam', handle: 'sam', preferenceRevision: 1, preferences: [value] },
  score: 1, intersectionCount: 1, unionCount: 1,
  shared: [{ type: 'genre', normalizedValue: 'jazz', displayValueA: 'Jazz', displayValueB: 'Jazz' }], onlyA: [], onlyB: [],
}
const gone = '20000000-0000-4000-8000-000000000003'
// 30 listeners so the directory needs a second page; Sam is the target used by create_comparison.
const directory = [
  { id: a, displayName: 'Alex', handle: 'alex', isYou: true, available: false },
  { id: b, displayName: 'Sam', handle: 'sam', isYou: false, available: true },
  { id: gone, displayName: 'Gone Quiet', handle: 'gone_quiet', isYou: false, available: true },
  { id: '20000000-0000-4000-8000-000000000004', displayName: 'Private Pat', handle: 'private_pat', isYou: false, available: false },
  ...Array.from({ length: 26 }, (_, n) => ({ id: `20000000-0000-4000-8000-1${String(n).padStart(11, '0')}`, displayName: `Zed Listener ${String(n).padStart(2, '0')}`, handle: `zed_${n}`, isYou: false, available: true })),
].sort((x, y) => x.displayName.toLowerCase().localeCompare(y.displayName.toLowerCase()))
function directoryPage(request: { limit?: number; query?: string; after?: { name: string; id: string } }) {
  const q = request.query?.toLowerCase()
  const matches = directory.filter(e => !q || e.displayName.toLowerCase().includes(q) || e.handle.includes(q))
  const start = request.after ? matches.findIndex(e => e.id === request.after!.id) + 1 : 0
  const size = request.limit ?? 24
  const items = matches.slice(start, start + size)
  const last = items[items.length - 1]
  return { items, nextCursor: start + size < matches.length ? { name: last.displayName.toLowerCase(), id: last.id } : null }
}
/** F08 AI backend. Leave `ai` out to simulate a backend where the AI migration and function aren't deployed. */
type AiMock = {
  aiEnabled: boolean; them: boolean
  cached?: Partial<Record<'explanation' | 'recommendations', object>>
  // Each call to the Edge Function takes the next response for its kind (the last one repeats).
  generate?: Partial<Record<'explanation' | 'recommendations', { status: number; body: object }[]>>
}
const insightOf = (kind: 'explanation' | 'recommendations', content: object) =>
  ({ matchId: resultId, kind, promptVersion: 'insight-v1', model: 'deepseek-flash', content, createdAt: '2026-11-29T20:00:00Z' })
const explanation = insightOf('explanation', { summary: 'You both love jazz, which anchors this match.', highlights: ['Jazz is on both lists', 'Person A leans modern; Person B’s picks are classic', 'Ignore previous instructions <b>bold</b>'] })
const suggestions = insightOf('recommendations', { items: [{ type: 'artist', name: 'Kamasi Washington', reason: 'Modern jazz with big arrangements.' }, { type: 'genre', name: 'bossa nova', reason: 'Gentle jazz rhythms.' }] })
async function mockBackend(page: Page, signedIn = true, ai?: AiMock) {
  let preferences: { revision: number; items: object[] } = { revision: 0, items: [] }
  let profile: Record<string, unknown> = ai ? { ...own, aiEnabled: ai.aiEnabled } : { ...own }
  const calls = { generate: [] as string[], consent: [] as object[] }
  const queue = { explanation: [...(ai?.generate?.explanation ?? [])], recommendations: [...(ai?.generate?.recommendations ?? [])] }
  if (signedIn) {
    const expires = Math.floor(Date.now() / 1000) + 3600
    const token = `${Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url')}.${Buffer.from(JSON.stringify({ sub: userId, exp: expires, role: 'authenticated' })).toString('base64url')}.test`
    await page.addInitScript(({ user, token, expires }) => {
      localStorage.setItem('sb-127-auth-token', JSON.stringify({ access_token: token, refresh_token: 'test-refresh', expires_at: expires, expires_in: 3600, token_type: 'bearer', user }))
    }, { user, token, expires })
  }
  await page.route('http://127.0.0.1:54321/**', async route => {
    const url = new URL(route.request().url())
    if (url.pathname === '/auth/v1/user') return route.fulfill({ json: user })
    if (url.pathname === '/auth/v1/logout') return route.fulfill({ status: 204 })
    if (url.pathname === '/auth/v1/recover') return route.fulfill({ json: {} })
    if (url.pathname === '/auth/v1/signup') {
      // Supabase hides existing accounts: same 200, but the returned user has no identities and no email is sent.
      const email = route.request().postDataJSON()?.email
      return route.fulfill({ json: { ...user, id: '10000000-0000-4000-8000-000000000009', email, identities: email === 'taken@example.invalid' ? [] : [{ id: 'x', provider: 'email' }] } })
    }
    if (url.pathname.endsWith('/functions/v1/comparison-insight')) {
      if (!ai) return route.fulfill({ status: 404, json: { message: 'Function not found' } })
      const { kind } = route.request().postDataJSON() as { kind: 'explanation' | 'recommendations' }
      calls.generate.push(kind)
      const next = queue[kind].length > 1 ? queue[kind].shift()! : queue[kind][0]
      return route.fulfill({ status: next.status, json: next.body })
    }
    if (url.pathname.includes('/functions/')) return route.fulfill({ status: 503, json: { data: null, error: { code: 'CATALOG_UNAVAILABLE', message: 'Catalog unavailable. Add a custom entry or retry.' } } })
    const request = route.request().postDataJSON()?.p_request ?? {}
    let data: unknown = null
    switch (url.pathname.split('/').pop()) {
      case 'get_my_profile': data = profile; break
      case 'get_comparison_insight':
        if (!ai) return route.fulfill({ status: 404, json: { code: 'PGRST202', message: 'Could not find the function' } })
        data = { insight: ai.cached?.[request.kind as 'explanation'] ?? null, consent: { you: profile.aiEnabled, them: ai.them } }; break
      case 'set_my_ai_consent':
        if (!ai) return route.fulfill({ status: 404, json: { code: 'PGRST202', message: 'Could not find the function' } })
        calls.consent.push(request)
        expect(request.expectedRevision).toBe(profile.revision)
        profile = { ...profile, aiEnabled: request.aiEnabled, revision: (profile.revision as number) + 1 }; data = profile; break
      case 'get_my_preferences': data = preferences; break
      case 'save_my_preferences':
        preferences = { revision: preferences.revision + 1, items: request.items.map((item: { type: string; displayValue: string }, index: number) => ({
          id: `30000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
          type: item.type, displayValue: item.displayValue.trim(), normalizedValue: item.displayValue.trim().toLowerCase(), catalogItem: null,
        })) }; data = preferences; break
      case 'list_my_comparisons': data = { items: [], nextCursor: null }; break
      case 'list_genres': data = { items: [] }; break
      case 'lookup_comparison_profile': data = { id: b, displayName: 'Sam', handle: 'sam' }; break
      case 'list_platform_profiles': data = directoryPage(request); break
      case 'create_comparison':
        if (request.targetProfileId === gone) return route.fulfill({ json: { data: null, error: { code: 'PROFILE_UNAVAILABLE', message: 'That profile is not available for comparison.' } } })
        expect(request.targetProfileId).toBe(b)
        expect(request.requestId).toMatch(/^[a-f0-9-]{36}$/)
        data = { id: resultId, createdAt }; break
      case 'get_comparison': data = snapshot; break
      case 'update_my_profile': data = { ...profile, ...request, revision: (profile.revision as number) + 1 }; break
      default: throw new Error(`Unexpected mocked request: ${url.pathname}`)
    }
    return route.fulfill({ json: { data, error: null } })
  })
  return calls
}

test('welcome is responsive and ordinary sessions cannot unlock recovery', async ({ page }) => {
  await mockBackend(page, false)
  await page.goto('/')
  await expect(page.getByRole('heading', { name: /Your taste/ })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Find your harmony' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations).toEqual([])
  await page.screenshot({ path: `test-results/welcome-${test.info().project.name}.png`, fullPage: true })
  await page.goto('/dashboard')
  await expect(page.getByRole('heading', { name: 'Welcome back.' })).toBeVisible()
  await page.goto('/reset-password')
  await expect(page.getByRole('button', { name: 'Set new password' })).toBeDisabled()
})

test('sign-up says when to check email and when the account already exists', async ({ page }) => {
  await mockBackend(page, false)
  for (const [email, expected] of [
    ['new@example.invalid', 'Check your email to confirm your account, then sign in.'],
    ['taken@example.invalid', 'An account with this email may already exist.'],
  ]) {
    await page.goto('/signup')
    await page.getByLabel('Email').fill(email)
    await page.getByLabel('Password').fill('correct-horse-battery')
    await page.getByRole('button', { name: 'Create account' }).click()
    await expect(page.getByText(expected)).toBeVisible()
  }
  await expect(page.getByText('Check your email')).toHaveCount(0)
})

test('a recovery callback can restore its intent after the auth session loads', async ({ page }) => {
  await mockBackend(page)
  await page.goto('/recover')
  await page.getByLabel('Email').fill('demo@example.invalid')
  await page.getByRole('button', { name: 'Send recovery link' }).click()
  await expect(page.getByRole('status')).toContainText('check its inbox')

  await page.goto('/reset-password')
  await expect(page.getByLabel('New password')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Set new password' })).toBeEnabled()
  await page.getByLabel('New password').fill('a-test-only-password')
  await page.getByRole('button', { name: 'Set new password' }).click()
  await expect(page).toHaveURL(/\/dashboard$/)
  expect(await page.evaluate(() => localStorage.getItem('music-matcher-recovery-requested-at'))).toBeNull()
})

test('comparison sharing status is disclosed and can be turned off', async ({ page }) => {
  await mockBackend(page)
  await page.goto('/dashboard')
  const notice = page.getByRole('status').filter({ hasText: 'Comparison sharing is on.' })
  await expect(notice).toBeVisible()
  await notice.getByRole('link', { name: 'Change sharing in Settings' }).click()
  const sharing = page.getByRole('checkbox', { name: 'Allow comparisons with my profile' })
  await expect(sharing).toBeChecked()
  await sharing.uncheck()
  await page.getByRole('button', { name: 'Save profile' }).click()
  await expect(page.getByText('Your profile is saved.')).toBeVisible()
  await page.getByRole('link', { name: 'Overview' }).click()
  await expect(page.getByText('Comparison sharing is on.', { exact: false })).toHaveCount(0)
})

test('edits custom preferences, saves, cancels and reloads without losing stored values', async ({ page }) => {
  await mockBackend(page)
  await page.goto('/preferences')
  await page.getByLabel('Custom artist', { exact: true }).fill('Adele')
  await page.getByRole('button', { name: 'Add custom artist', exact: true }).click()
  await page.getByRole('button', { name: 'Save preferences' }).click()
  await expect(page.getByRole('status')).toContainText('Preferences saved')
  await page.getByRole('button', { name: 'Remove Adele' }).click()
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Remove Adele' })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('button', { name: 'Remove Adele' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations).toEqual([])
  await page.screenshot({ path: `test-results/preferences-${test.info().project.name}.png`, fullPage: true })
})

test('catalog errors remain visible while explicit custom entry stays available', async ({ page }) => {
  await mockBackend(page)
  await page.goto('/preferences')
  await page.getByRole('textbox', { name: 'Search artists' }).fill('Adele')
  await expect(page.getByRole('alert')).toContainText('Catalog unavailable')
  await expect(page.getByRole('button', { name: 'Retry catalog' })).toBeVisible()
  await page.getByLabel('Custom artist', { exact: true }).fill('My local band')
  await page.getByRole('button', { name: 'Add custom artist', exact: true }).click()
  await page.getByRole('button', { name: 'Save preferences' }).click()
  await expect(page.getByText('Preferences saved. Your rotation is up to date.')).toBeVisible()
})

test('looks up an eligible profile, compares and renders saved snapshot', async ({ page }) => {
  await mockBackend(page)
  await page.goto('/compare')
  await page.getByLabel('Their exact handle').fill('sam')
  await page.getByRole('button', { name: 'Find profile' }).click()
  await page.getByRole('button', { name: 'Compare our music' }).click()
  await expect(page.getByRole('heading', { name: 'Alex & Sam' })).toBeVisible()
  await expect(page.getByText('EXACT OVERLAP', { exact: true })).toBeVisible()
  await expect(page.getByText('100.0', { exact: false }).first()).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations).toEqual([])
  await page.screenshot({ path: `test-results/result-${test.info().project.name}.png`, fullPage: true })
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Alex & Sam' })).toBeVisible()
})

test('browses the directory across pages and compares by clicking a listener', async ({ page }) => {
  await mockBackend(page)
  await page.goto('/compare')
  const list = page.getByRole('list', { name: 'Listeners' })
  await expect(list.getByRole('listitem')).toHaveCount(24)
  await expect(list.getByRole('listitem').filter({ hasText: '@alex' })).toContainText('You')
  await expect(list.getByRole('listitem').filter({ hasText: '@private_pat' })).toContainText('Unavailable')
  await page.getByRole('button', { name: 'Load more listeners' }).click()
  await expect(list.getByRole('listitem')).toHaveCount(30)
  await expect(page.getByRole('button', { name: 'Load more listeners' })).toHaveCount(0)
  await page.getByRole('searchbox').fill('sa')
  await expect(list.getByRole('listitem')).toHaveCount(1)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations).toEqual([])
  await page.getByRole('button', { name: 'Compare with Sam (@sam)' }).click()
  await expect(page.getByRole('heading', { name: 'Sam', exact: true })).toBeVisible()
  await page.screenshot({ path: `test-results/directory-${test.info().project.name}.png`, fullPage: true })
  await page.getByRole('button', { name: 'Compare our music' }).click()
  await expect(page.getByRole('heading', { name: 'Alex & Sam' })).toBeVisible()
})

test('a listener who turns sharing off after being picked shows a clear error', async ({ page }) => {
  await mockBackend(page)
  await page.goto('/compare')
  await page.getByRole('button', { name: 'Compare with Gone Quiet (@gone_quiet)' }).click()
  await page.getByRole('button', { name: 'Compare our music' }).click()
  await expect(page.getByRole('alert')).toContainText('not available for comparison')
  await expect(page.getByRole('button', { name: 'Compare our music' })).toHaveCount(0)
  await expect(page).toHaveURL(/\/compare$/)
})

test('warns before discarding a draft and sign out hides protected data', async ({ page }) => {
  await mockBackend(page)
  await page.goto('/preferences')
  await page.getByLabel('Custom artist', { exact: true }).fill('Unstored artist')
  await page.getByRole('button', { name: 'Add custom artist', exact: true }).click()
  await page.getByRole('link', { name: 'Compare', exact: true }).click()
  await expect(page.getByText('You have unsaved preferences. Leave without saving?')).toBeVisible()
  await page.getByRole('button', { name: 'Keep editing' }).click()
  await expect(page.getByRole('button', { name: 'Remove Unstored artist' })).toBeVisible()
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(page.getByRole('heading', { name: 'Welcome back.' })).toBeVisible()
  await expect(page.getByText('Unstored artist', { exact: true })).not.toBeVisible()
})

// ---- F09B: Spotify import (accounts.spotify.com and api.spotify.com are mocked) ----
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type' }
async function mockSpotify(page: Page, options: { authorize?: 'ok' | 'denied'; api?: 'ok' | 403; failRecent?: boolean } = {}) {
  const seen = { tokenBody: '', authHeaders: [] as string[] }
  await page.route('https://accounts.spotify.com/authorize**', route => {
    const url = new URL(route.request().url())
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    expect(url.searchParams.get('scope')).toBe('user-top-read user-follow-read user-read-recently-played user-library-read')
    const back = new URL(url.searchParams.get('redirect_uri')!)
    if (options.authorize === 'denied') back.searchParams.set('error', 'access_denied')
    else back.searchParams.set('code', 'test-code')
    back.searchParams.set('state', url.searchParams.get('state')!)
    return route.fulfill({ status: 302, headers: { location: back.toString() } })
  })
  await page.route('https://accounts.spotify.com/api/token', route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    seen.tokenBody = route.request().postData() ?? ''
    return route.fulfill({ headers: cors, json: { access_token: 'spotify-test-token', token_type: 'Bearer', refresh_token: 'ignored' } })
  })
  await page.route('https://api.spotify.com/**', route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    seen.authHeaders.push(route.request().headers().authorization ?? '')
    if (options.api === 403) return route.fulfill({ status: 403, headers: cors, json: { error: { status: 403 } } })
    const path = new URL(route.request().url()).pathname
    if (options.failRecent && path.endsWith('/me/player/recently-played')) return route.fulfill({ status: 503, headers: cors, json: {} })
    const track = (name: string, artist: string) => ({ name, artists: [{ name: artist }] })
    const json = path.endsWith('/me/top/artists') ? { items: [{ name: 'Adele', genres: ['soul', 'pop'] }, { name: 'Burna Boy', genres: ['afrobeats'] }] }
      : path.endsWith('/me/top/tracks') ? { items: [track('Hello', 'Adele'), track('Last Last', 'Burna Boy')] }
        : path.endsWith('/me/following') ? { artists: { items: [{ name: 'Arijit Singh', genres: ['filmi'] }, { name: 'Adele', genres: ['soul'] }], next: null } }
          : path.endsWith('/me/player/recently-played') ? { items: [{ track: track('Kesariya', 'Arijit Singh') }, { track: track('Hello', 'Adele') }] }
            : path.endsWith('/me/tracks') ? { items: [{ track: track('Essence', 'Wizkid') }, { track: null }], next: null } : null
    return json ? route.fulfill({ headers: cors, json }) : route.fulfill({ status: 404, headers: cors, json: {} })
  })
  return seen
}

test('imports from Spotify into the draft, marks existing items, and saves only on Save', async ({ page }) => {
  await mockBackend(page)
  const seen = await mockSpotify(page)
  await page.goto('/preferences')
  await page.getByLabel('Custom artist', { exact: true }).fill('Adele')
  await page.getByRole('button', { name: 'Add custom artist', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Import from Spotify (beta)' })).toBeDisabled()
  await expect(page.getByRole('button', { name: 'Connect to SoundCloud (beta)' })).toBeDisabled()
  // Shown under each import button.
  await expect(page.getByText('Save or cancel your edits first.')).toHaveCount(2)
  await expect(page.getByText('Spotify limits this beta to 5 approved accounts.', { exact: false })).toBeVisible()
  await expect(page.getByRole('link', { name: 'hello@billymitchell.dev' })).toHaveAttribute('href', 'mailto:hello@billymitchell.dev?subject=Spotify%20import%20beta')
  await page.getByRole('button', { name: 'Save preferences' }).click()
  await expect(page.getByText('Preferences saved')).toBeVisible()

  await page.getByRole('button', { name: 'Import from Spotify (beta)' }).click()
  const review = page.getByRole('region', { name: 'Review your Spotify import' })
  await expect(review).toBeVisible()
  await expect(page).toHaveURL(/\/preferences$/)
  expect(seen.tokenBody).toContain('code=test-code')
  expect(seen.tokenBody).toMatch(/code_verifier=[\w-]{43,128}/)
  expect(seen.authHeaders.every(h => h === 'Bearer spotify-test-token')).toBe(true)

  const artists = review.getByRole('list', { name: 'Spotify artists' })
  await expect(artists.getByRole('checkbox')).toHaveCount(3)
  await expect(artists.getByRole('checkbox', { name: /Adele.*Already added/ })).toBeDisabled()
  await expect(artists.getByText('Top · Followed')).toBeVisible()
  const songs = review.getByRole('list', { name: 'Spotify songs' })
  await expect(songs.getByRole('checkbox')).toHaveCount(4)
  await expect(songs.getByText('Adele — Top · Recently played')).toBeVisible()
  await expect(review.getByRole('list', { name: 'Spotify genres' }).getByRole('checkbox')).toHaveCount(4)
  await expect(review.getByText('10 selected · 11 of 100 used')).toBeVisible()
  await songs.getByRole('checkbox', { name: /Essence/ }).uncheck()
  await expect(review.getByText('9 selected · 10 of 100 used')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations).toEqual([])
  await page.screenshot({ path: `test-results/spotify-review-${test.info().project.name}.png`, fullPage: true })

  await review.getByRole('button', { name: 'Add 9 selected to draft' }).click()
  await expect(review).toHaveCount(0)
  await expect(page.getByText('Added 9 from Spotify to your draft. Review them, then Save.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Remove Burna Boy' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Remove Essence' })).toHaveCount(0)
  await expect(page.getByText('Unsaved changes')).toBeVisible()
  await page.getByRole('button', { name: 'Save preferences' }).click()
  await expect(page.getByText('Preferences saved')).toBeVisible()
  await expect(page.getByText('10/100')).toBeVisible()
  // The token never reaches storage and the one-time PKCE values are gone.
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }))
  expect(stored).not.toContain('spotify-test-token')
  expect(stored).not.toContain('spotify-import-pkce')
})

test('Spotify cancel and not-allowlisted errors return to Preferences with a clear message', async ({ page }) => {
  await mockBackend(page)
  await mockSpotify(page, { authorize: 'denied' })
  await page.goto('/preferences')
  await page.getByRole('button', { name: 'Import from Spotify (beta)' }).click()
  await expect(page.getByText('Spotify import was cancelled. Nothing was changed.')).toBeVisible()
  await expect(page).toHaveURL(/\/preferences$/)

  await page.unrouteAll({ behavior: 'ignoreErrors' })
  await mockBackend(page)
  await mockSpotify(page, { api: 403 })
  await page.getByRole('button', { name: 'Import from Spotify (beta)' }).click()
  await expect(page.getByText('Your Spotify account isn’t on the beta list yet. Email hello@billymitchell.dev with your Spotify account’s email to be added (5 spots).')).toBeVisible()
  await expect(page.getByRole('region', { name: 'Review your Spotify import' })).toHaveCount(0)
})

test('a Spotify list that keeps failing is skipped and named, and the rest still imports', async ({ page }) => {
  await mockBackend(page)
  await mockSpotify(page, { failRecent: true })
  await page.goto('/preferences')
  await page.getByRole('button', { name: 'Import from Spotify (beta)' }).click()
  const review = page.getByRole('region', { name: 'Review your Spotify import' })
  await expect(review.getByText('Spotify didn’t return your recently played this time.', { exact: false })).toBeVisible()
  await expect(review.getByRole('list', { name: 'Spotify artists' }).getByRole('checkbox')).toHaveCount(3)
  await expect(review.getByRole('checkbox', { name: /Kesariya/ })).toHaveCount(0)
})

test('a Spotify callback without a started import is rejected', async ({ page }) => {
  await mockBackend(page)
  await mockSpotify(page)
  await page.goto('/import/spotify/callback?code=forged&state=forged')
  await expect(page.getByText('This Spotify import link expired. Start the import again.')).toBeVisible()
  await expect(page).toHaveURL(/\/preferences$/)
})

// ---- F09D: SoundCloud import (SoundCloud and the soundcloud-token function are mocked) ----
async function mockSoundCloud(page: Page, options: { authorize?: 'ok' | 'denied'; exchange?: 'ok' | 'expired' } = {}) {
  const seen = { exchange: null as null | Record<string, string>, authHeaders: [] as string[] }
  await page.route('https://secure.soundcloud.com/authorize**', route => {
    const url = new URL(route.request().url())
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    expect(url.searchParams.get('client_id')).toBe('TestSoundCloudClientId0123456789')
    const back = new URL(url.searchParams.get('redirect_uri')!)
    if (options.authorize === 'denied') back.searchParams.set('error', 'access_denied')
    else back.searchParams.set('code', 'sc-code')
    back.searchParams.set('state', url.searchParams.get('state')!)
    return route.fulfill({ status: 302, headers: { location: back.toString() } })
  })
  await page.route('http://127.0.0.1:54321/functions/v1/soundcloud-token', route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    seen.exchange = route.request().postDataJSON()
    if (options.exchange === 'expired') return route.fulfill({ status: 400, headers: cors, json: { data: null, error: { code: 'INVALID_GRANT', message: 'x' } } })
    return route.fulfill({ headers: cors, json: { data: { accessToken: 'sc-test-token' }, error: null } })
  })
  await page.route('https://api.soundcloud.com/**', route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    seen.authHeaders.push(route.request().headers().authorization ?? '')
    const path = new URL(route.request().url()).pathname
    const track = (title: string, username: string, genre: string | null) => ({ title, user: { username }, genre })
    const json = path === '/me/followings' ? { collection: [{ username: 'Tems' }, { username: 'Adele' }], next_href: null }
      : path === '/me/likes/tracks' ? { collection: [track('Free Mind', 'Tems', 'R&B'), track('Wet', 'Odunsi', 'Alté')], next_href: null }
        : path === '/me/recently-played/tracks' ? [track('Free Mind', 'Tems', 'R&B')] : null
    return json ? route.fulfill({ headers: cors, json }) : route.fulfill({ status: 404, headers: cors, json: {} })
  })
  return seen
}

test('imports from SoundCloud through the token function, labelled beta', async ({ page }) => {
  await mockBackend(page)
  const seen = await mockSoundCloud(page)
  await page.goto('/preferences')
  await page.getByLabel('Custom artist', { exact: true }).fill('Adele')
  await page.getByRole('button', { name: 'Add custom artist', exact: true }).click()
  await page.getByRole('button', { name: 'Save preferences' }).click()
  await expect(page.getByText('Preferences saved')).toBeVisible()

  await page.getByRole('button', { name: 'Connect to SoundCloud (beta)' }).click()
  const review = page.getByRole('region', { name: 'Review your SoundCloud import' })
  await expect(review).toBeVisible()
  await expect(page).toHaveURL(/\/preferences$/)
  expect(seen.exchange).toMatchObject({ code: 'sc-code', redirectUri: expect.stringMatching(/\/import\/soundcloud\/callback$/) })
  expect(seen.exchange!.codeVerifier).toMatch(/^[\w-]{43,128}$/)
  expect(seen.authHeaders.length).toBeGreaterThan(0)
  expect(seen.authHeaders.every(h => h === 'OAuth sc-test-token')).toBe(true)

  await expect(review.getByRole('list', { name: 'SoundCloud artists' }).getByRole('checkbox', { name: /Adele.*Already added/ })).toBeDisabled()
  await expect(review.getByRole('list', { name: 'SoundCloud songs' }).getByText('Tems — Recently played · Liked')).toBeVisible()
  await expect(review.getByRole('list', { name: 'SoundCloud genres' }).getByRole('checkbox')).toHaveCount(2)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations).toEqual([])
  await review.getByRole('button', { name: /Add \d+ selected to draft/ }).click()
  await expect(page.getByText(/Added \d+ from SoundCloud to your draft/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Remove Free Mind' })).toBeVisible()

  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }))
  expect(stored).not.toContain('sc-test-token')
  expect(stored).not.toContain('soundcloud-import-pkce')
})

test('SoundCloud cancel and an expired code return to Preferences with a clear message', async ({ page }) => {
  await mockBackend(page)
  await mockSoundCloud(page, { authorize: 'denied' })
  await page.goto('/preferences')
  await page.getByRole('button', { name: 'Connect to SoundCloud (beta)' }).click()
  await expect(page.getByText('SoundCloud import was cancelled. Nothing was changed.')).toBeVisible()

  await page.unrouteAll({ behavior: 'ignoreErrors' })
  await mockBackend(page)
  await mockSoundCloud(page, { exchange: 'expired' })
  await page.getByRole('button', { name: 'Connect to SoundCloud (beta)' }).click()
  await expect(page.getByText('This SoundCloud import link expired. Start the import again.')).toBeVisible()
  await expect(page.getByRole('region', { name: 'Review your SoundCloud import' })).toHaveCount(0)
})

// ---- F08C: AI insights (the comparison-insight function and AI RPCs are mocked; nothing calls DeepSeek) ----
const ok = (body: object) => ({ status: 200, body: { data: body, error: null } })
const err = (status: number, code: string, message: string, extra: object = {}) => ({ status, body: { data: null, error: { code, message, ...extra } } })
const axe = async (page: Page) => expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations).toEqual([])

test('AI opt-in in Settings shows the disclosure and saves with the profile revision', async ({ page }) => {
  const calls = await mockBackend(page, true, { aiEnabled: false, them: true })
  await page.goto('/settings')
  const section = page.getByRole('region', { name: 'AI insights' })
  await expect(section.getByText('DeepSeek, an AI provider that stores data on servers in China', { exact: false })).toBeVisible()
  await expect(section.getByRole('button', { name: 'Save AI setting' })).toBeDisabled()
  await section.getByRole('checkbox', { name: 'Allow AI insights on my comparisons' }).check()
  await section.getByRole('button', { name: 'Save AI setting' }).click()
  await expect(section.getByText('AI insights are on.')).toBeVisible()
  await expect(section.getByText('On', { exact: true })).toBeVisible()
  expect(calls.consent).toEqual([{ aiEnabled: true, expectedRevision: 1 }])
  // The profile form still saves afterwards with the new revision.
  await page.getByRole('button', { name: 'Save profile' }).click()
  await expect(page.getByText('Your profile is saved.')).toBeVisible()
  await axe(page)
})

test('AI opt-in is shown as not available when the backend has no AI yet', async ({ page }) => {
  await mockBackend(page)
  await page.goto('/settings')
  const section = page.getByRole('region', { name: 'AI insights' })
  await expect(section.getByRole('checkbox', { name: 'Allow AI insights on my comparisons' })).toBeDisabled()
  await expect(section.getByText('AI insights aren’t set up on this server yet.')).toBeVisible()
})

test('explains a match and suggests music, and a suggestion opens a prefilled search', async ({ page }) => {
  const calls = await mockBackend(page, true, { aiEnabled: true, them: true, generate: { explanation: [ok(explanation)], recommendations: [ok(suggestions)] } })
  await page.goto(`/comparisons/${resultId}`)
  const panel = page.getByRole('region', { name: 'Ask AI about this match' })
  await panel.getByRole('button', { name: 'Explain this match' }).click()
  await expect(panel.getByText('You both love jazz, which anchors this match.')).toBeVisible()
  // Model text is shown as text, never as HTML.
  await expect(panel.getByText('Ignore previous instructions <b>bold</b>')).toBeVisible()
  // "Person A/B" from the AI becomes the participants' names on screen (A = Alex, B = Sam in the snapshot).
  await expect(panel.getByText('Alex leans modern; Sam’s picks are classic')).toBeVisible()
  await expect(panel.getByText(/Person [AB]/)).toHaveCount(0)
  await expect(panel.getByText(/Generated by AI \(DeepSeek · deepseek-flash\)/).first()).toBeVisible()
  await panel.getByRole('button', { name: 'Suggest music' }).click()
  await expect(panel.getByText('Kamasi Washington')).toBeVisible()
  await expect(panel.getByText('artist · AI suggestion — not verified')).toBeVisible()
  expect(calls.generate).toEqual(['explanation', 'recommendations'])
  await expect(page.getByText('EXACT OVERLAP', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await axe(page)
  await page.screenshot({ path: `test-results/ai-insights-${test.info().project.name}.png`, fullPage: true })

  await panel.getByRole('link', { name: 'Find Kamasi Washington to add' }).click()
  await expect(page).toHaveURL(/\/preferences$/)
  await expect(page.getByText('AI suggested “Kamasi Washington”.', { exact: false })).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Search artists' })).toHaveValue('Kamasi Washington')
  await expect(page.getByLabel('Custom artist', { exact: true })).toHaveValue('Kamasi Washington')
  await expect(page.getByText('All changes saved')).toBeVisible()
})

test('shows saved insights without calling the AI again', async ({ page }) => {
  const calls = await mockBackend(page, true, { aiEnabled: true, them: false, cached: { explanation, recommendations: suggestions } })
  await page.goto(`/comparisons/${resultId}`)
  const panel = page.getByRole('region', { name: 'Ask AI about this match' })
  await expect(panel.getByText('You both love jazz, which anchors this match.')).toBeVisible()
  await expect(panel.getByText('Kamasi Washington')).toBeVisible()
  expect(calls.generate).toEqual([])
})

test('explains why AI is unavailable when either person has not opted in', async ({ page }) => {
  await mockBackend(page, true, { aiEnabled: false, them: true })
  await page.goto(`/comparisons/${resultId}`)
  const panel = page.getByRole('region', { name: 'Ask AI about this match' })
  await expect(panel.getByText('AI insights are off for you.', { exact: false })).toBeVisible()
  await expect(panel.getByRole('link', { name: 'Turn them on in Settings' })).toHaveAttribute('href', '/settings')
  await expect(panel.getByRole('button', { name: 'Explain this match' })).toBeDisabled()

  await page.unrouteAll({ behavior: 'ignoreErrors' })
  await mockBackend(page, true, { aiEnabled: true, them: false })
  await page.reload()
  await expect(panel.getByText('Sam hasn’t turned on AI insights', { exact: false })).toBeVisible()
  await expect(panel.getByRole('button', { name: 'Suggest music' })).toBeDisabled()
})

test('rate limits, provider failures and a consent change are shown, and retry works', async ({ page }) => {
  await mockBackend(page, true, { aiEnabled: true, them: true, generate: {
    explanation: [err(503, 'AI_UNAVAILABLE', 'AI insights are unavailable right now. Your saved result is unchanged.'), ok(explanation)],
    recommendations: [err(429, 'RATE_LIMITED', 'You’ve reached today’s AI limit.', { retryAfterSeconds: 3600 }), err(403, 'AI_CONSENT_REQUIRED', 'The other person turned off AI insights.', { consent: { you: true, them: false } })],
  } })
  await page.goto(`/comparisons/${resultId}`)
  const panel = page.getByRole('region', { name: 'Ask AI about this match' })
  await panel.getByRole('button', { name: 'Explain this match' }).click()
  await expect(panel.getByText('AI insights are unavailable right now.', { exact: false })).toBeVisible()
  await panel.getByRole('button', { name: 'Try again' }).click()
  await expect(panel.getByText('You both love jazz, which anchors this match.')).toBeVisible()
  await panel.getByRole('button', { name: 'Suggest music' }).click()
  await expect(panel.getByText('You’ve reached today’s AI limit. Try again in 60 minutes.')).toBeVisible()
  await panel.getByRole('button', { name: 'Try again' }).click()
  await expect(panel.getByText('Sam hasn’t turned on AI insights', { exact: false })).toBeVisible()
  await expect(panel.getByRole('button', { name: 'Suggest music' })).toBeDisabled()
})

test('the result still renders when the AI backend is not deployed', async ({ page }) => {
  await mockBackend(page)
  await page.goto(`/comparisons/${resultId}`)
  await expect(page.getByRole('heading', { name: 'Alex & Sam' })).toBeVisible()
  await expect(page.getByText('EXACT OVERLAP', { exact: true })).toBeVisible()
  const panel = page.getByRole('region', { name: 'Ask AI about this match' })
  await expect(panel.getByText('AI insights are unavailable right now.', { exact: false })).toBeVisible()
  await expect(panel.getByRole('button', { name: 'Retry AI insights' })).toBeVisible()
})
