import { createClient } from '@supabase/supabase-js'
import { createHandler } from './handler.ts'

const url = Deno.env.get('SUPABASE_URL')
const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
const admin = url && key ? createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }) : null

Deno.serve(createHandler({
  env: name => Deno.env.get(name),
  getUserId: async token => {
    if (!admin) return null
    const { data, error } = await admin.auth.getUser(token)
    return error || !data.user ? null : data.user.id
  },
  fetch: (input, init) => fetch(input, init),
}))
