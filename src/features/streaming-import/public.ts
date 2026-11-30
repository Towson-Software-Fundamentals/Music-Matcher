// F09 streaming import. F09A: Spotify client and mapping. F09B: Spotify button, callback and review. F09D: SoundCloud.
export {
  SPOTIFY_SCOPES, IMPORT_ERROR_MESSAGES, startAuthorization, completeAuthorization, fetchListening, type TimeRange,
} from './spotify'
export { fetchSoundCloudListening, startSoundCloudAuthorization, completeSoundCloudAuthorization, SOUNDCLOUD_ERROR_MESSAGES } from './soundcloud'
export type { ImportError, ImportProvider, Listening, ListeningSource } from './types'
export { PROVIDER_NAMES } from './types'
export { buildCandidates, remainingRoom, toPreferenceInputs, type ImportCandidate, type ImportCandidates, type ImportSource } from './mapping'
export {
  CALLBACK_PATH, SOUNDCLOUD_CALLBACK_PATH, ImportReview, SoundCloudCallback, SoundCloudImportButton, SpotifyCallback, SpotifyImportButton,
  importErrorMessage, readImportState, type ImportResult, type StreamingImportState,
} from './screens'

/** The Spotify import is offered only when a Spotify client ID is configured for this build. */
export const spotifyClientId = (): string | null => {
  const id = import.meta.env.VITE_SPOTIFY_CLIENT_ID
  return typeof id === 'string' && /^[0-9a-f]{32}$/i.test(id) ? id : null
}
export const isSpotifyImportEnabled = () => spotifyClientId() !== null

/** The SoundCloud import is offered only when a SoundCloud client ID is configured (the secret lives in the Edge Function). */
export const soundCloudClientId = (): string | null => {
  const id = import.meta.env.VITE_SOUNDCLOUD_CLIENT_ID
  return typeof id === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(id) ? id : null
}
