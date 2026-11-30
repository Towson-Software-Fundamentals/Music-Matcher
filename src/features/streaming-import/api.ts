import { z } from 'zod'
import { supabase } from '../../shared/client'
import type { CodeExchange } from './soundcloud'

/** F09D: swap a SoundCloud code for an access token through the soundcloud-token Edge Function (it holds the secret). */
const okSchema = z.object({ data: z.object({ accessToken: z.string().min(1) }) })
const errorSchema = z.object({ error: z.object({ code: z.string() }) })

export const exchangeSoundCloudCode: CodeExchange = async request => {
  if (!supabase) return { ok: false, error: 'PROVIDER_UNAVAILABLE' }
  const { data, error } = await supabase.functions.invoke('soundcloud-token', { body: request })
  if (!error) {
    const parsed = okSchema.safeParse(data)
    return parsed.success ? { ok: true, data: parsed.data.data } : { ok: false, error: 'PROVIDER_UNAVAILABLE' }
  }
  const body: unknown = 'context' in error && error.context instanceof Response ? await error.context.json().catch(() => null) : null
  const code = errorSchema.safeParse(body).data?.error.code
  // An expired, reused or mismatched code: start again.
  return { ok: false, error: code === 'INVALID_GRANT' ? 'STATE_MISMATCH' : 'PROVIDER_UNAVAILABLE' }
}
