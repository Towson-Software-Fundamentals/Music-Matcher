import { z } from 'zod'
import type { KeyValueStore } from './types'

/** F09: PKCE helpers (RFC 7636) shared by the provider sign-ins. */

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
export const createState = () => base64url(crypto.getRandomValues(new Uint8Array(24)))

export const pendingBase = { verifier: z.string().min(43).max(128), state: z.string().min(16) }

/**
 * Read and always clear the one-time values saved before the redirect, then check the callback against them.
 * Returns the saved values and the code, or the error to show.
 */
export function takeCallback<T extends { state: string }>(params: URLSearchParams, storage: KeyValueStore, key: string, schema: z.ZodType<T>):
  { ok: true; pending: T; code: string } | { ok: false; error: 'CANCELLED' | 'STATE_MISMATCH' } {
  const raw = storage.getItem(key)
  storage.removeItem(key)
  if (params.get('error')) return { ok: false, error: 'CANCELLED' }
  let pending: T
  try {
    const parsed = schema.safeParse(raw ? JSON.parse(raw) : null)
    if (!parsed.success) return { ok: false, error: 'STATE_MISMATCH' }
    pending = parsed.data
  } catch {
    return { ok: false, error: 'STATE_MISMATCH' }
  }
  const code = params.get('code')
  if (!code || params.get('state') !== pending.state) return { ok: false, error: 'STATE_MISMATCH' }
  return { ok: true, pending, code }
}
