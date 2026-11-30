import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Loading } from '../../shared/ui'
import type { PreferenceInput } from '../../shared/contracts'
import {
  completeAuthorization, fetchListening, IMPORT_ERROR_MESSAGES, startAuthorization,
  type ImportError, type Listening, type ListeningSource,
} from './spotify'
import { buildCandidates, MAX_PREFERENCES, toPreferenceInputs, type ImportCandidate, type ImportCandidates, type ImportSource } from './mapping'

/** F09B: Spotify import button, OAuth callback screen and review list. */

export const CALLBACK_PATH = '/import/spotify/callback'
const redirectUri = () => `${window.location.origin}${CALLBACK_PATH}`

/** What the callback hands to Preferences through router state (never the URL). Holds listening data, never the token. */
export type SpotifyImportState = { spotifyImport: { listening: Listening } | { error: ImportError } }

export function readImportState(state: unknown): SpotifyImportState['spotifyImport'] | null {
  if (!state || typeof state !== 'object' || !('spotifyImport' in state)) return null
  const value = (state as SpotifyImportState).spotifyImport
  return value && typeof value === 'object' ? value : null
}
export const importErrorMessage = (code: ImportError) => IMPORT_ERROR_MESSAGES[code] ?? IMPORT_ERROR_MESSAGES.PROVIDER_UNAVAILABLE

export function SpotifyImportButton({ clientId, disabled, disabledReason }: { clientId: string; disabled: boolean; disabledReason?: string }) {
  const [starting, setStarting] = useState(false)
  async function start() {
    setStarting(true)
    const url = await startAuthorization({ clientId, redirectUri: redirectUri(), storage: window.sessionStorage })
    window.location.assign(url)
  }
  return <div className="spotify-import">
    <div className="section-title"><h2>Import from Spotify</h2><span className="count">Beta</span></div>
    <p>We read your top and followed artists, recent, liked and top songs from Spotify once. We don’t store your Spotify login or listening history. Only the items you choose are added, and only after you click Save.</p>
    <button type="button" disabled={disabled || starting} onClick={() => void start()}>{starting ? 'Opening Spotify…' : 'Import from Spotify (beta)'}</button>
    {disabled && disabledReason && <small>{disabledReason}</small>}
  </div>
}

// The exchange runs once per callback, even when React StrictMode mounts the screen twice.
let callbackRun: Promise<SpotifyImportState['spotifyImport']> | null = null

async function runCallback(clientId: string): Promise<SpotifyImportState['spotifyImport']> {
  const params = new URLSearchParams(window.location.search)
  // Take the code out of the address bar and history straight away.
  window.history.replaceState(window.history.state, '', CALLBACK_PATH)
  const auth = await completeAuthorization({ params, clientId, redirectUri: redirectUri(), storage: window.sessionStorage, fetch: window.fetch.bind(window) })
  if (!auth.ok) return { error: auth.error }
  const listening = await fetchListening({ accessToken: auth.data.accessToken, timeRange: auth.data.timeRange, fetch: window.fetch.bind(window) })
    .catch(() => ({ ok: false as const, error: 'PROVIDER_UNAVAILABLE' as const }))
  return listening.ok ? { listening: listening.data } : { error: listening.error }
}

export function SpotifyCallback({ clientId }: { clientId: string | null }) {
  const navigate = useNavigate()
  useEffect(() => {
    let active = true
    if (!clientId) {
      window.sessionStorage.removeItem('spotify-import-pkce')
      navigate('/preferences', { replace: true, state: { spotifyImport: { error: 'PROVIDER_UNAVAILABLE' } } satisfies SpotifyImportState })
      return
    }
    callbackRun ??= runCallback(clientId)
    void callbackRun.then(result => {
      if (!active) return
      callbackRun = null
      navigate('/preferences', { replace: true, state: { spotifyImport: result } satisfies SpotifyImportState })
    })
    return () => { active = false }
  }, [clientId, navigate])
  return <Loading />
}

const SECTIONS: { key: keyof ImportCandidates; label: string }[] = [
  { key: 'artists', label: 'Artists' }, { key: 'songs', label: 'Songs' }, { key: 'genres', label: 'Genres' },
]
const SOURCE_LABELS: Record<ImportSource, string> = { top: 'Top', followed: 'Followed', recent: 'Recently played', liked: 'Liked' }
const PREVIEW = 20
const MISSING_LABELS: Record<ListeningSource, string> = {
  topArtists: 'top artists', topTracks: 'top songs', followedArtists: 'followed artists', recentTracks: 'recently played', likedTracks: 'liked songs',
}

export function ImportReview({ listening, existing, onAdd, onCancel }: {
  listening: Listening
  existing: { type: PreferenceInput['type']; displayValue: string }[]
  onAdd: (inputs: PreferenceInput[]) => void
  onCancel: () => void
}) {
  // Candidates are built once, against the draft as it was when the review opened.
  const [candidates, setCandidates] = useState(() => buildCandidates(listening, existing))
  const [expanded, setExpanded] = useState<Partial<Record<keyof ImportCandidates, boolean>>>({})
  const [existingCount] = useState(existing.length)
  const selected = useMemo(() => SECTIONS.flatMap(s => candidates[s.key]).filter(c => c.selected && !c.alreadyAdded).length, [candidates])
  const room = Math.max(0, MAX_PREFERENCES - existingCount - selected)
  function toggle(section: keyof ImportCandidates, key: string) {
    setCandidates(current => ({ ...current, [section]: current[section].map(c => c.key === key ? { ...c, selected: !c.selected } : c) }))
  }
  function setAll(section: keyof ImportCandidates, value: boolean) {
    setCandidates(current => {
      let free = Math.max(0, MAX_PREFERENCES - existingCount - SECTIONS.flatMap(s => current[s.key]).filter(c => c.selected && !c.alreadyAdded).length)
      return { ...current, [section]: current[section].map(c => {
        if (c.alreadyAdded || c.selected === value) return c
        if (value) { if (free === 0) return c; free-- }
        return { ...c, selected: value }
      }) }
    })
  }
  const row = (section: keyof ImportCandidates, c: ImportCandidate) => {
    const meta = [c.subtitle, c.sources.map(s => SOURCE_LABELS[s]).join(' · ')].filter(Boolean).join(' — ')
    return <li key={c.key}>
      <label className="checkbox">
        <input type="checkbox" checked={c.alreadyAdded || c.selected} disabled={c.alreadyAdded || (!c.selected && room === 0)}
          onChange={() => toggle(section, c.key)} />
        <span>{c.name}{c.alreadyAdded && <small className="inline"> · Already added</small>}{meta && <small>{meta}</small>}</span>
      </label>
    </li>
  }
  return <section className="panel stack import-review" aria-labelledby="import-review-title">
    <div className="section-title"><div><span className="eyebrow">DATA FROM SPOTIFY</span><h2 id="import-review-title">Review your Spotify import</h2></div>
      <span className="count" aria-live="polite">{selected} selected · {existingCount + selected} of {MAX_PREFERENCES} used</span></div>
    <p>Untick anything you don’t want. Selected items go into your draft as custom entries; nothing is saved until you click Save.</p>
    {!!listening.incomplete?.length && <div className="feedback info" role="status">Spotify didn’t return your {listening.incomplete.map(k => MISSING_LABELS[k]).join(', ')} this time. Everything else is below; import again later to add the rest.</div>}
    {SECTIONS.filter(s => candidates[s.key].length > 0).map(({ key, label }) => {
      const list = candidates[key]
      const shown = expanded[key] ? list : list.slice(0, PREVIEW)
      return <div key={key} className="import-section">
        <div className="section-title"><h3 className="list-label">{label} ({list.length})</h3>
          <div className="actions"><button type="button" className="compact subtle" onClick={() => setAll(key, true)}>Select all {label.toLowerCase()}</button><button type="button" className="compact subtle" onClick={() => setAll(key, false)}>Clear {label.toLowerCase()}</button></div></div>
        <ul className="import-list" aria-label={`Spotify ${label.toLowerCase()}`}>{shown.map(c => row(key, c))}</ul>
        {list.length > PREVIEW && <button type="button" className="compact" onClick={() => setExpanded(e => ({ ...e, [key]: !e[key] }))}>{expanded[key] ? `Show fewer ${label.toLowerCase()}` : `Show all ${list.length} ${label.toLowerCase()}`}</button>}
      </div>
    })}
    {room === 0 && <small>You’ve reached the {MAX_PREFERENCES}-item limit. Untick something to choose another.</small>}
    <div className="actions import-actions"><button type="button" onClick={onCancel}>Cancel import</button>
      <button type="button" className="primary" disabled={selected === 0} onClick={() => onAdd(toPreferenceInputs(candidates))}>Add {selected} selected to draft</button></div>
  </section>
}
