import { describe, expect, it } from 'vitest'
import { catalogCorsOrigin } from '../supabase/functions/catalog-search/cors'

describe('catalog CORS origins', () => {
  it('allows the configured production origin and the legacy Workers URL', () => {
    expect(catalogCorsOrigin('https://matchmymusic.app', 'https://matchmymusic.app'))
      .toBe('https://matchmymusic.app')
    expect(catalogCorsOrigin('https://music-matcher.nerva-corporation.workers.dev', 'https://matchmymusic.app'))
      .toBe('https://music-matcher.nerva-corporation.workers.dev')
  })

  it('allows both documented local development origins', () => {
    expect(catalogCorsOrigin('http://127.0.0.1:5180', 'https://matchmymusic.app'))
      .toBe('http://127.0.0.1:5180')
    expect(catalogCorsOrigin('http://localhost:5180', 'https://matchmymusic.app'))
      .toBe('http://localhost:5180')
  })

  it('accepts additional exact origins from the comma-separated setting', () => {
    expect(catalogCorsOrigin('https://preview.example.test', undefined, 'https://other.test, https://preview.example.test'))
      .toBe('https://preview.example.test')
  })

  it('does not reflect unknown or missing origins', () => {
    expect(catalogCorsOrigin('https://unapproved.example.test', 'https://matchmymusic.app')).toBeUndefined()
    expect(catalogCorsOrigin(null, 'https://matchmymusic.app')).toBeUndefined()
  })
})
