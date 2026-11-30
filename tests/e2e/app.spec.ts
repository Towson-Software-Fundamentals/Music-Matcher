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
async function mockBackend(page: Page, signedIn = true) {
  let preferences: { revision: number; items: object[] } = { revision: 0, items: [] }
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
    if (url.pathname.includes('/functions/')) return route.fulfill({ status: 503, json: { data: null, error: { code: 'CATALOG_UNAVAILABLE', message: 'Catalog unavailable. Add a custom entry or retry.' } } })
    const request = route.request().postDataJSON()?.p_request ?? {}
    let data: unknown = null
    switch (url.pathname.split('/').pop()) {
      case 'get_my_profile': data = own; break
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
      case 'update_my_profile': data = { ...own, ...request, revision: own.revision + 1 }; break
      default: throw new Error(`Unexpected mocked request: ${url.pathname}`)
    }
    return route.fulfill({ json: { data, error: null } })
  })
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
  await expect(page.getByText('Save or cancel your edits first.')).toBeVisible()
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
  await expect(page.getByText('Spotify import is in limited beta, and your Spotify account isn’t enabled yet.')).toBeVisible()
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
