import { normalize, type PreferenceInput, type PreferenceType } from '../../shared/contracts'
import type { ImportArtist, ImportProvider, ImportTrack, Listening } from './types'

/** F09A: pure mapping from streaming listening data (Spotify, SoundCloud) to selectable preference candidates. */

export type ImportSource = 'top' | 'followed' | 'recent' | 'liked'
export type ImportCandidate = {
  key: string
  type: PreferenceType
  name: string
  subtitle: string | null
  rank: number
  sources: ImportSource[]
  alreadyAdded: boolean
  selected: boolean
  provider: ImportProvider
}
export type ImportCandidates = { artists: ImportCandidate[]; songs: ImportCandidate[]; genres: ImportCandidate[] }

export const MAX_PREFERENCES = 100
export const MAX_GENRES = 10
export const DEFAULT_TICKS: Record<PreferenceType, number> = { artist: 15, song: 15, genre: 5 }

const clean = (value: string) => value.trim().replace(/\s+/g, ' ')
const usable = (value: string) => value.length > 0 && value.length <= 200
const keyOf = (type: PreferenceType, name: string) => `${type}:${normalize(name)}`

function collect<T>(type: PreferenceType, groups: { source: ImportSource; items: T[] }[],
  nameOf: (item: T) => string, subtitleOf: (item: T) => string | null, existing: Set<string>, provider: ImportProvider) {
  const byKey = new Map<string, ImportCandidate>()
  for (const { source, items } of groups) {
    for (const item of items) {
      const name = clean(nameOf(item))
      if (!usable(name)) continue
      const key = keyOf(type, name)
      const found = byKey.get(key)
      if (found) { if (!found.sources.includes(source)) found.sources.push(source); continue }
      byKey.set(key, {
        key, type, name, subtitle: subtitleOf(item), rank: byKey.size + 1, sources: [source],
        alreadyAdded: existing.has(key), selected: false, provider,
      })
    }
  }
  return [...byKey.values()]
}

const trackSubtitle = (track: ImportTrack) => {
  const names = track.artists.map(a => clean(a.name)).filter(Boolean)
  return names.length ? names.join(', ').slice(0, 200) : null
}

/**
 * Top genres by how many imported artists (or, for SoundCloud, tracks) carry them; ties are alphabetical.
 * An artist or track that appears in more than one list counts once.
 */
export function deriveGenres(artists: ImportArtist[], tracks: ImportTrack[] = []): string[] {
  const counts = new Map<string, { name: string; count: number }>()
  const seen = new Set<string>()
  const tagged = [
    ...artists.map(a => ({ key: `artist:${normalize(a.name)}`, genres: a.genres ?? [] })),
    ...tracks.map(t => ({ key: `track:${normalize(t.name)}:${normalize(t.artists[0]?.name ?? '')}`, genres: t.genres ?? [] })),
  ]
  for (const item of tagged) {
    if (seen.has(item.key)) continue
    seen.add(item.key)
    for (const genre of new Set(item.genres.map(clean).filter(usable))) {
      const key = normalize(genre)
      const entry = counts.get(key) ?? { name: genre, count: 0 }
      entry.count++
      counts.set(key, entry)
    }
  }
  return [...counts.values()]
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, MAX_GENRES).map(entry => entry.name)
}

/**
 * Build review candidates. `existing` is the current draft (type + any display value); matches are marked
 * already added. Default ticks are taken in turns across types, up to DEFAULT_TICKS each and never beyond
 * the room left under the 100-preference limit.
 */
export function buildCandidates(listening: Listening, existing: { type: PreferenceType; displayValue: string }[], provider: ImportProvider = 'spotify'): ImportCandidates {
  const have = new Set(existing.map(e => keyOf(e.type, clean(e.displayValue))))
  const artists = collect('artist', [
    { source: 'top', items: listening.topArtists }, { source: 'followed', items: listening.followedArtists },
  ], a => a.name, () => null, have, provider)
  const songs = collect('song', [
    { source: 'top', items: listening.topTracks }, { source: 'recent', items: listening.recentTracks },
    { source: 'liked', items: listening.likedTracks },
  ], t => t.name, trackSubtitle, have, provider)
  const genres = collect('genre', [{
    source: 'top', items: deriveGenres([...listening.topArtists, ...listening.followedArtists],
      [...listening.topTracks, ...listening.recentTracks, ...listening.likedTracks]),
  }], g => g, () => null, have, provider).map(g => ({ ...g, sources: [] }))

  let room = Math.max(0, MAX_PREFERENCES - existing.length)
  const queues = ([['artist', artists], ['song', songs], ['genre', genres]] as const)
    .map(([type, list]) => ({ quota: DEFAULT_TICKS[type], items: list.filter(c => !c.alreadyAdded) }))
  while (room > 0 && queues.some(q => q.quota > 0 && q.items.length)) {
    for (const queue of queues) {
      if (room === 0) break
      if (queue.quota === 0 || !queue.items.length) continue
      queue.items.shift()!.selected = true
      queue.quota--; room--
    }
  }
  return { artists, songs, genres }
}

/** How many more can be ticked without passing the 100-preference limit. */
export function remainingRoom(candidates: ImportCandidates, existingCount: number): number {
  const selected = [...candidates.artists, ...candidates.songs, ...candidates.genres].filter(c => c.selected).length
  return Math.max(0, MAX_PREFERENCES - existingCount - selected)
}

/** Selected candidates as ordinary custom preferences for the draft (nothing is saved until the user clicks Save). */
export function toPreferenceInputs(candidates: ImportCandidates): PreferenceInput[] {
  return [...candidates.artists, ...candidates.songs, ...candidates.genres]
    .filter(c => c.selected && !c.alreadyAdded)
    .map(c => ({ type: c.type, source: 'custom', displayValue: c.name }))
}
