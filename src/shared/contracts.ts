import { z } from 'zod'

export const kindSchema = z.enum(['artist', 'genre', 'song'])
export type PreferenceType = z.infer<typeof kindSchema>
export const errorSchema = z.object({
  code: z.enum(['UNAUTHENTICATED', 'FORBIDDEN', 'VALIDATION_FAILED', 'PROFILE_NOT_READY',
    'PROFILE_UNAVAILABLE', 'HANDLE_TAKEN', 'SAME_PROFILE', 'INSUFFICIENT_PREFERENCES',
    'STALE_WRITE', 'NOT_FOUND', 'RATE_LIMITED', 'CATALOG_UNAVAILABLE', 'NETWORK_ERROR', 'INTERNAL_ERROR',
    'AI_CONSENT_REQUIRED', 'AI_UNAVAILABLE']),
  message: z.string(),
  issues: z.array(z.object({ path: z.string(), code: z.string(), message: z.string() })).optional(),
  retryAfterSeconds: z.number().optional(),
  consent: z.object({ you: z.boolean(), them: z.boolean() }).optional(),
})
export type ApiError = z.infer<typeof errorSchema>
export type ApiResult<T> = { data: T; error: null } | { data: null; error: ApiError }
export const failure = (code: ApiError['code'], message: string): ApiResult<never> =>
  ({ data: null, error: { code, message } })
export const success = <T,>(data: T): ApiResult<T> => ({ data, error: null })
export const valueSchema = z.object({
  type: kindSchema, displayValue: z.string(), normalizedValue: z.string(),
})
export const catalogSchema = z.object({
  id: z.uuid(), type: kindSchema, displayValue: z.string(), subtitle: z.string().nullable(),
  provider: z.literal('musicbrainz'), externalId: z.string(), sourceUrl: z.url(), attribution: z.string(),
})
export type CatalogItem = z.infer<typeof catalogSchema>
export const profileSchema = z.object({
  id: z.uuid(), displayName: z.string(), handle: z.string(),
  comparisonEnabled: z.boolean(), revision: z.number().int(),
  // F08: present once the AI migration is applied; absent means AI isn't set up on this backend.
  aiEnabled: z.boolean().optional(),
})
export type OwnProfile = z.infer<typeof profileSchema>
export const targetSchema = profileSchema.pick({ id: true, displayName: true, handle: true })
export type ComparisonProfile = z.infer<typeof targetSchema>
export const preferenceSetSchema = z.object({
  revision: z.number().int(),
  items: z.array(valueSchema.extend({ id: z.uuid(), catalogItem: catalogSchema.nullable() })),
})
export type PreferenceSet = z.infer<typeof preferenceSetSchema>
export type PreferenceInput =
  | { type: PreferenceType; source: 'custom'; displayValue: string }
  | { type: PreferenceType; source: 'catalog'; catalogItemId: string }
const participant = z.object({
  profileId: z.uuid(), displayName: z.string(), handle: z.string(),
  preferenceRevision: z.number().int(), preferences: z.array(valueSchema),
})
export const algorithmVersionSchema = z.enum(['jaccard-text-v1', 'weighted-overlap-v2'])
const typeScoreSchema = z.object({
  weight: z.number(), shared: z.number().int(), countA: z.number().int(), countB: z.number().int(),
  score: z.number().min(0).max(1).nullable(),
})
export const comparisonSchema = z.object({
  id: z.uuid(), createdAt: z.iso.datetime({ offset: true }), algorithmVersion: algorithmVersionSchema,
  participantA: participant, participantB: participant, score: z.number().min(0).max(1),
  intersectionCount: z.number().int(), unionCount: z.number().int(),
  shared: z.array(z.object({
    type: kindSchema, normalizedValue: z.string(), displayValueA: z.string(), displayValueB: z.string(),
  })), onlyA: z.array(valueSchema), onlyB: z.array(valueSchema),
  // weighted-overlap-v2 only: per-type overlap behind the weighted score (null = a type one person has none of).
  typeScores: z.record(kindSchema, typeScoreSchema).optional(),
})
export type ComparisonSnapshot = z.infer<typeof comparisonSchema>
export const cursorSchema = z.object({ createdAt: z.iso.datetime({ offset: true }), id: z.uuid() })
export type HistoryCursor = z.infer<typeof cursorSchema>
export const historySchema = z.object({
  items: z.array(z.object({
    id: z.uuid(), createdAt: z.iso.datetime({ offset: true }), score: z.number().min(0).max(1),
    algorithmVersion: algorithmVersionSchema,
    otherParticipant: z.object({ displayName: z.string(), handle: z.string() }),
  })), nextCursor: cursorSchema.nullable(),
})

export function normalize(value: string) {
  return value.trim().replace(/\s+/gu, ' ').toLowerCase()
}

export function validatePreferences(items: PreferenceInput[]): string | null {
  if (items.length > 100) return 'Choose at most 100 preferences.'
  const keys = new Set<string>()
  for (const item of items) {
    if (item.source === 'custom') {
      const value = normalize(item.displayValue)
      if (!value || [...item.displayValue.trim()].length > 200) return 'Enter 1–200 characters per preference.'
      const key = `${item.type}:${value}`
      if (keys.has(key)) return `Duplicate preference: ${item.displayValue.trim()}.`
      keys.add(key)
    }
  }
  return null
}

// F02C all-user directory: minimal identity plus whether a comparison can be started right now.
export const directoryCursorSchema = z.object({ name: z.string(), id: z.uuid() })
export type DirectoryCursor = z.infer<typeof directoryCursorSchema>
export const directoryEntrySchema = z.object({
  id: z.uuid(), displayName: z.string(), handle: z.string(), isYou: z.boolean(), available: z.boolean(),
}).strict()
export type DirectoryEntry = z.infer<typeof directoryEntrySchema>
export const directoryPageSchema = z.object({ items: z.array(directoryEntrySchema), nextCursor: directoryCursorSchema.nullable() })

// F08 AI comparison insights. Content is validated server-side; the client re-checks the shape and limits.
export const insightKindSchema = z.enum(['explanation', 'recommendations'])
export type InsightKind = z.infer<typeof insightKindSchema>
export const explanationSchema = z.object({ summary: z.string().min(1).max(600), highlights: z.array(z.string().max(120)).max(4) })
export const recommendationSchema = z.object({ type: kindSchema, name: z.string().min(1).max(120), reason: z.string().max(200) })
export type Recommendation = z.infer<typeof recommendationSchema>
const insightBase = { matchId: z.uuid(), promptVersion: z.string(), model: z.string(), createdAt: z.iso.datetime({ offset: true }) }
export const insightSchema = z.discriminatedUnion('kind', [
  z.object({ ...insightBase, kind: z.literal('explanation'), content: explanationSchema }),
  z.object({ ...insightBase, kind: z.literal('recommendations'), content: z.object({ items: z.array(recommendationSchema).min(1).max(5) }) }),
])
export type ComparisonInsight = z.infer<typeof insightSchema>
export const consentSchema = z.object({ you: z.boolean(), them: z.boolean() })
export type AiConsent = z.infer<typeof consentSchema>
export const insightStateSchema = z.object({ insight: insightSchema.nullable(), consent: consentSchema })
export type InsightState = z.infer<typeof insightStateSchema>
