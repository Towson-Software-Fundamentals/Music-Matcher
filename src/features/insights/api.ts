import { decode, rpc, supabase } from '../../shared/client'
import {
  failure, insightSchema, insightStateSchema, profileSchema,
  type ApiResult, type ComparisonInsight, type InsightKind,
} from '../../shared/contracts'

/** F08C: AI insight adapter. Reads go through RPCs; generation goes through the comparison-insight Edge Function. */
const unavailable = () => failure('AI_UNAVAILABLE', 'AI insights are unavailable right now. Your saved result is unchanged.')

export async function setAiConsent(aiEnabled: boolean, expectedRevision: number) {
  const result = await rpc('set_my_ai_consent', profileSchema, { aiEnabled, expectedRevision })
  // Before the AI migration exists on the backend, the RPC is missing: say so plainly.
  return result.error?.code === 'INTERNAL_ERROR' ? failure('AI_UNAVAILABLE', 'AI insights aren’t set up on this server yet.') : result
}

export async function getInsight(matchId: string, kind: InsightKind) {
  const result = await rpc('get_comparison_insight', insightStateSchema, { matchId, kind })
  return result.error?.code === 'INTERNAL_ERROR' || result.error?.code === 'FORBIDDEN' ? unavailable() : result
}

export async function generateInsight(matchId: string, kind: InsightKind): Promise<ApiResult<ComparisonInsight>> {
  if (!supabase) return failure('INTERNAL_ERROR', 'Supabase is not configured.')
  try {
    const { data, error } = await supabase.functions.invoke('comparison-insight', { body: { matchId, kind } })
    if (!error) return decode(insightSchema, data)
    if ('context' in error && error.context instanceof Response) {
      const body: unknown = await error.context.json().catch(() => null)
      const decoded = decode(insightSchema, body)
      return decoded.error?.code === 'INTERNAL_ERROR' ? unavailable() : decoded
    }
    console.error('AI insight transport failed', { name: error.name })
    return unavailable()
  } catch {
    return unavailable()
  }
}
