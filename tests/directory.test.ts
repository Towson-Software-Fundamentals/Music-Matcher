/* eslint-disable @typescript-eslint/no-explicit-any -- RPC results are untyped JSON in these SQL tests */
import { PGlite } from '@electric-sql/pglite'
import { readFileSync, readdirSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const db = new PGlite()
const user = (n: number) => `60000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const ME = 1, NO_PREFS = 2, SHARING_OFF = 3, NO_PROFILE = 99

async function as(n: number | null) {
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [n === null ? '' : user(n)])
}
async function rpc(name: string, request?: object | null): Promise<{ data: any; error: any }> {
  const { rows } = await db.query<{ result: any }>(`select public.${name}($1::jsonb) result`,
    [request === undefined ? '{}' : request === null ? null : JSON.stringify(request)])
  return rows[0].result
}
async function makeProfile(n: number, displayName: string, opts: { prefs?: boolean; sharing?: boolean } = {}) {
  await db.query('insert into auth.users(id) values($1)', [user(n)])
  await as(n)
  await rpc('ensure_my_profile', { displayName, handle: `user_${n}`, comparisonEnabled: opts.sharing ?? true })
  if (opts.prefs ?? true) {
    await rpc('save_my_preferences', { expectedRevision: 0, items: [{ type: 'genre', source: 'custom', displayValue: `genre ${n}` }] })
  }
}
async function allPages(limit: number, query?: string) {
  const seen: any[] = []
  let after: any
  for (let page = 0; page < 100; page++) {
    const result = await rpc('list_platform_profiles', { limit, ...(query ? { query } : {}), ...(after ? { after } : {}) })
    expect(result.error).toBeNull()
    seen.push(...result.data.items)
    after = result.data.nextCursor
    if (!after) return seen
  }
  throw new Error('pagination did not finish')
}

beforeAll(async () => {
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
    $$;
    grant usage on schema auth to authenticated,anon;
    grant execute on function auth.uid() to authenticated,anon;
  `)
  for (const migration of readdirSync('supabase/migrations').sort()) {
    await db.exec(readFileSync(`supabase/migrations/${migration}`, 'utf8'))
  }
  await makeProfile(ME, 'Me Myself')
  await makeProfile(NO_PREFS, 'Empty Shelf', { prefs: false })
  await makeProfile(SHARING_OFF, 'Private Person', { sharing: false })
  // Ten profiles with the same display name, in mixed case, to test tie-breaking across pages.
  for (let n = 10; n < 20; n++) await makeProfile(n, n % 2 ? 'Sam' : 'sam')
  for (let n = 20; n < 27; n++) await makeProfile(n, `Listener ${n}`)
  await db.query('insert into auth.users(id) values($1)', [user(NO_PROFILE)])
}, 30000)
afterAll(() => db.close())

describe('list_platform_profiles (F02C directory)', () => {
  it('rejects anonymous callers and users without a profile', async () => {
    await as(null)
    expect((await rpc('list_platform_profiles', {})).error.code).toBe('UNAUTHENTICATED')
    await as(NO_PROFILE)
    expect((await rpc('list_platform_profiles', {})).error.code).toBe('PROFILE_NOT_READY')
  })

  it('returns only minimal identity fields and marks availability', async () => {
    await as(ME)
    const items = await allPages(50)
    for (const item of items) expect(Object.keys(item).sort()).toEqual(['available', 'displayName', 'handle', 'id', 'isYou'])
    const by = (handle: string) => items.find(i => i.handle === handle)
    expect(by(`user_${ME}`)).toMatchObject({ isYou: true, available: false })
    expect(by(`user_${NO_PREFS}`)).toMatchObject({ isYou: false, available: false })
    expect(by(`user_${SHARING_OFF}`)).toMatchObject({ isYou: false, available: false }) // still listed
    expect(by('user_20')).toMatchObject({ isYou: false, available: true })
    expect(JSON.stringify(items)).not.toMatch(/email|owner|genre/i)
  })

  it('reaches every profile exactly once across pages, including tied names', async () => {
    await as(ME)
    const total = 3 + 10 + 7
    for (const limit of [1, 3, 7, 24]) {
      const items = await allPages(limit)
      expect(items).toHaveLength(total)
      expect(new Set(items.map(i => i.id)).size).toBe(total)
    }
    const names = (await allPages(50)).map(i => i.displayName.toLowerCase())
    expect(names).toEqual([...names].sort())
  })

  it('filters by name or handle, case-insensitively, and pages the filtered list', async () => {
    await as(ME)
    expect((await allPages(4, 'SAM')).map(i => i.displayName.toLowerCase())).toEqual(Array(10).fill('sam'))
    expect((await allPages(50, 'user_2')).map(i => i.handle).sort()).toEqual(
      [`user_${NO_PREFS}`, 'user_20', 'user_21', 'user_22', 'user_23', 'user_24', 'user_25', 'user_26'].sort())
    expect(await allPages(50, '%')).toEqual([]) // no LIKE wildcards
  })

  it('reflects sharing changes immediately', async () => {
    await as(20)
    const profile = (await db.query<{ r: any }>('select public.get_my_profile() r')).rows[0].r.data
    await rpc('update_my_profile', { displayName: profile.displayName, handle: profile.handle, comparisonEnabled: false, expectedRevision: profile.revision })
    await as(ME)
    expect((await allPages(50)).find(i => i.handle === 'user_20').available).toBe(false)
    expect((await rpc('create_comparison', {
      targetProfileId: (await allPages(50)).find(i => i.handle === 'user_20').id, requestId: crypto.randomUUID(),
    })).error.code).toBe('PROFILE_UNAVAILABLE')
  })

  it('lets a directory pick start a saved comparison', async () => {
    await as(ME)
    const target = (await allPages(50)).find(i => i.handle === 'user_21')
    const created = await rpc('create_comparison', { targetProfileId: target.id, requestId: crypto.randomUUID() })
    expect(created.error).toBeNull()
    expect((await rpc('get_comparison', { id: created.data.id })).error).toBeNull()
  })

  it('validates the request', async () => {
    await as(ME)
    for (const bad of [{ limit: 0 }, { limit: 51 }, { limit: '5' }, { extra: 1 }, { query: 5 }, { query: 'x'.repeat(81) },
      { after: { name: 'a' } }, { after: { name: 'a', id: 'nope' } }, { after: 'x' }]) {
      expect((await rpc('list_platform_profiles', bad)).error?.code, JSON.stringify(bad)).toBe('VALIDATION_FAILED')
    }
    expect((await rpc('list_platform_profiles', null)).error?.code).toBe('VALIDATION_FAILED')
  })
})
