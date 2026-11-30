/** F09: shapes shared by every streaming import (Spotify, SoundCloud). */

export type ImportProvider = 'spotify' | 'soundcloud'
export type ImportError = 'CANCELLED' | 'STATE_MISMATCH' | 'NOT_ALLOWLISTED' | 'PROVIDER_UNAVAILABLE' | 'NO_DATA'
export type Outcome<T> = { ok: true; data: T } | { ok: false; error: ImportError }
export type KeyValueStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

export type ImportArtist = { name: string; genres?: string[] }
/** `genres` is only set by providers that tag tracks rather than artists (SoundCloud). */
export type ImportTrack = { name: string; artists: { name: string }[]; genres?: string[] }

export type ListeningSource = 'topArtists' | 'topTracks' | 'followedArtists' | 'recentTracks' | 'likedTracks'
export type Listening = {
  topArtists: ImportArtist[]; followedArtists: ImportArtist[]
  topTracks: ImportTrack[]; recentTracks: ImportTrack[]; likedTracks: ImportTrack[]
  /** Lists the provider didn't return (after one retry). The import still goes ahead with the rest. */
  incomplete?: ListeningSource[]
}

export const PROVIDER_NAMES: Record<ImportProvider, string> = { spotify: 'Spotify', soundcloud: 'SoundCloud' }
