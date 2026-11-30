// F09 streaming import (Spotify beta). F09A: client and mapping. F09B: button, callback route and review list.
export {
  SPOTIFY_SCOPES, IMPORT_ERROR_MESSAGES, startAuthorization, completeAuthorization, fetchListening,
  type ImportError, type Listening, type ListeningSource, type TimeRange,
} from './spotify'
export { buildCandidates, remainingRoom, toPreferenceInputs, type ImportCandidate, type ImportCandidates, type ImportSource } from './mapping'
export { CALLBACK_PATH, ImportReview, SpotifyCallback, SpotifyImportButton, importErrorMessage, readImportState, type SpotifyImportState } from './screens'

/** The import is offered only when a Spotify client ID is configured for this build. */
export const spotifyClientId = (): string | null => {
  const id = import.meta.env.VITE_SPOTIFY_CLIENT_ID
  return typeof id === 'string' && /^[0-9a-f]{32}$/i.test(id) ? id : null
}
export const isSpotifyImportEnabled = () => spotifyClientId() !== null
