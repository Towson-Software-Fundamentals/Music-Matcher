import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { Loading } from '../../shared/ui'
import type { PreferenceInput } from '../../shared/contracts'
import { BETA_CONTACT, BETA_SEATS, completeAuthorization, fetchListening, IMPORT_ERROR_MESSAGES, startAuthorization } from './spotify'
import {
  completeSoundCloudAuthorization, fetchSoundCloudListening, SC_PKCE_STORAGE_KEY, SOUNDCLOUD_ERROR_MESSAGES, startSoundCloudAuthorization,
} from './soundcloud'
import { exchangeSoundCloudCode } from './api'
import { buildCandidates, MAX_PREFERENCES, toPreferenceInputs, type ImportCandidate, type ImportCandidates, type ImportSource } from './mapping'
import { PROVIDER_NAMES, type ImportError, type ImportProvider, type Listening, type ListeningSource } from './types'

/** F09B/F09D: import buttons, OAuth callback screens and the review list, for Spotify and SoundCloud. */

export const CALLBACK_PATH = '/import/spotify/callback'
export const SOUNDCLOUD_CALLBACK_PATH = '/import/soundcloud/callback'
const CALLBACK_PATHS: Record<ImportProvider, string> = { spotify: CALLBACK_PATH, soundcloud: SOUNDCLOUD_CALLBACK_PATH }
const PKCE_KEYS: Record<ImportProvider, string> = { spotify: 'spotify-import-pkce', soundcloud: SC_PKCE_STORAGE_KEY }
const redirectUri = (provider: ImportProvider) => `${window.location.origin}${CALLBACK_PATHS[provider]}`

/** What a callback hands to Preferences through router state (never the URL). Holds listening data, never a token. */
export type ImportResult = { provider: ImportProvider } & ({ listening: Listening } | { error: ImportError })
export type StreamingImportState = { streamingImport: ImportResult }

export function readImportState(state: unknown): ImportResult | null {
  if (!state || typeof state !== 'object' || !('streamingImport' in state)) return null
  const value = (state as StreamingImportState).streamingImport
  return value && typeof value === 'object' && (value.provider === 'spotify' || value.provider === 'soundcloud') ? value : null
}
export const importErrorMessage = (code: ImportError, provider: ImportProvider = 'spotify') => {
  const messages = provider === 'soundcloud' ? SOUNDCLOUD_ERROR_MESSAGES : IMPORT_ERROR_MESSAGES
  return messages[code] ?? messages.PROVIDER_UNAVAILABLE
}

type ButtonProps = { clientId: string; disabled: boolean; disabledReason?: string }

function ImportButton({ provider, title, badge, label, description, note, disabled, disabledReason, start }: Omit<ButtonProps, 'clientId'> & {
  provider: ImportProvider; title: string; badge: string; label: string; description: string; note?: ReactNode; start: () => Promise<string>
}) {
  const [starting, setStarting] = useState(false)
  async function go() {
    setStarting(true)
    window.location.assign(await start())
  }
  return <div className={`streaming-import ${provider}-import`}>
    <div className="section-title"><h2>{title}</h2><span className="count">{badge}</span></div>
    <p>{description}</p>
    {note && <p className="import-note">{note}</p>}
    <button type="button" disabled={disabled || starting} onClick={() => void go()}>{starting ? `Opening ${PROVIDER_NAMES[provider]}…` : label}</button>
    {disabled && disabledReason && <small>{disabledReason}</small>}
  </div>
}

export function SpotifyImportButton({ clientId, ...props }: ButtonProps) {
  return <ImportButton {...props} provider="spotify" title="Import from Spotify" badge="Beta" label="Import from Spotify (beta)"
    description="We read your top and followed artists, recent, liked and top songs from Spotify once. We don’t store your Spotify login or listening history. Only the items you choose are added, and only after you click Save."
    note={<>Spotify limits this beta to {BETA_SEATS} approved accounts. To join, email <a href={`mailto:${BETA_CONTACT}?subject=${encodeURIComponent('Spotify import beta')}`}>{BETA_CONTACT}</a> with the email address on your Spotify account.</>}
    start={() => startAuthorization({ clientId, redirectUri: redirectUri('spotify'), storage: window.sessionStorage })} />
}

export function SoundCloudImportButton({ clientId, ...props }: ButtonProps) {
  return <ImportButton {...props} provider="soundcloud" title="Connect to SoundCloud" badge="Beta" label="Connect to SoundCloud (beta)"
    description="We read the accounts you follow, your liked tracks and recent plays from SoundCloud once. We don’t store your SoundCloud login or listening history. Only the items you choose are added, and only after you click Save."
    start={() => startSoundCloudAuthorization({ clientId, redirectUri: redirectUri('soundcloud'), storage: window.sessionStorage })} />
}

async function runSpotify(clientId: string, params: URLSearchParams): Promise<ImportResult> {
  const auth = await completeAuthorization({ params, clientId, redirectUri: redirectUri('spotify'), storage: window.sessionStorage, fetch: window.fetch.bind(window) })
  if (!auth.ok) return { provider: 'spotify', error: auth.error }
  const listening = await fetchListening({ accessToken: auth.data.accessToken, timeRange: auth.data.timeRange, fetch: window.fetch.bind(window) })
    .catch(() => ({ ok: false as const, error: 'PROVIDER_UNAVAILABLE' as const }))
  return listening.ok ? { provider: 'spotify', listening: listening.data } : { provider: 'spotify', error: listening.error }
}

async function runSoundCloud(params: URLSearchParams): Promise<ImportResult> {
  const auth = await completeSoundCloudAuthorization({ params, redirectUri: redirectUri('soundcloud'), storage: window.sessionStorage, exchange: exchangeSoundCloudCode })
  if (!auth.ok) return { provider: 'soundcloud', error: auth.error }
  const listening = await fetchSoundCloudListening({ accessToken: auth.data.accessToken, fetch: window.fetch.bind(window) })
    .catch(() => ({ ok: false as const, error: 'PROVIDER_UNAVAILABLE' as const }))
  return listening.ok ? { provider: 'soundcloud', listening: listening.data } : { provider: 'soundcloud', error: listening.error }
}

// The exchange runs once per callback, even when React StrictMode mounts the screen twice.
const callbackRuns: Partial<Record<ImportProvider, Promise<ImportResult>>> = {}

function ImportCallback({ provider, clientId }: { provider: ImportProvider; clientId: string | null }) {
  const navigate = useNavigate()
  useEffect(() => {
    let active = true
    const done = (result: ImportResult) => navigate('/preferences', { replace: true, state: { streamingImport: result } satisfies StreamingImportState })
    if (!clientId) {
      window.sessionStorage.removeItem(PKCE_KEYS[provider])
      done({ provider, error: 'PROVIDER_UNAVAILABLE' })
      return
    }
    if (!callbackRuns[provider]) {
      const params = new URLSearchParams(window.location.search)
      // Take the code out of the address bar and history straight away.
      window.history.replaceState(window.history.state, '', CALLBACK_PATHS[provider])
      callbackRuns[provider] = provider === 'spotify' ? runSpotify(clientId, params) : runSoundCloud(params)
    }
    void callbackRuns[provider]!.then(result => {
      if (!active) return
      delete callbackRuns[provider]
      done(result)
    })
    return () => { active = false }
  }, [provider, clientId, navigate])
  return <Loading />
}

export const SpotifyCallback = ({ clientId }: { clientId: string | null }) => <ImportCallback provider="spotify" clientId={clientId} />
export const SoundCloudCallback = ({ clientId }: { clientId: string | null }) => <ImportCallback provider="soundcloud" clientId={clientId} />

const SECTIONS: { key: keyof ImportCandidates; label: string }[] = [
  { key: 'artists', label: 'Artists' }, { key: 'songs', label: 'Songs' }, { key: 'genres', label: 'Genres' },
]
const SOURCE_LABELS: Record<ImportSource, string> = { top: 'Top', followed: 'Followed', recent: 'Recently played', liked: 'Liked' }
const PREVIEW = 20
const MISSING_LABELS: Record<ListeningSource, string> = {
  topArtists: 'top artists', topTracks: 'top songs', followedArtists: 'followed artists', recentTracks: 'recently played', likedTracks: 'liked songs',
}

export function ImportReview({ provider = 'spotify', listening, existing, onAdd, onCancel }: {
  provider?: ImportProvider
  listening: Listening
  existing: { type: PreferenceInput['type']; displayValue: string }[]
  onAdd: (inputs: PreferenceInput[]) => void
  onCancel: () => void
}) {
  const name = PROVIDER_NAMES[provider]
  // Candidates are built once, against the draft as it was when the review opened.
  const [candidates, setCandidates] = useState(() => buildCandidates(listening, existing, provider))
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
    <div className="section-title"><div><span className="eyebrow">DATA FROM {name.toUpperCase()}</span><h2 id="import-review-title">Review your {name} import</h2></div>
      <span className="count" aria-live="polite">{selected} selected · {existingCount + selected} of {MAX_PREFERENCES} used</span></div>
    <p>Untick anything you don’t want. Selected items go into your draft as custom entries; nothing is saved until you click Save.</p>
    {provider === 'soundcloud' && <p className="muted">On SoundCloud, artists are the accounts you follow, and genres are the tags uploaders gave your tracks.</p>}
    {!!listening.incomplete?.length && <div className="feedback info" role="status">{name} didn’t return your {listening.incomplete.map(k => MISSING_LABELS[k]).join(', ')} this time. Everything else is below; import again later to add the rest.</div>}
    {SECTIONS.filter(s => candidates[s.key].length > 0).map(({ key, label }) => {
      const list = candidates[key]
      const shown = expanded[key] ? list : list.slice(0, PREVIEW)
      return <div key={key} className="import-section">
        <div className="section-title"><h3 className="list-label">{label} ({list.length})</h3>
          <div className="actions"><button type="button" className="compact subtle" onClick={() => setAll(key, true)}>Select all {label.toLowerCase()}</button><button type="button" className="compact subtle" onClick={() => setAll(key, false)}>Clear {label.toLowerCase()}</button></div></div>
        <ul className="import-list" aria-label={`${name} ${label.toLowerCase()}`}>{shown.map(c => row(key, c))}</ul>
        {list.length > PREVIEW && <button type="button" className="compact" onClick={() => setExpanded(e => ({ ...e, [key]: !e[key] }))}>{expanded[key] ? `Show fewer ${label.toLowerCase()}` : `Show all ${list.length} ${label.toLowerCase()}`}</button>}
      </div>
    })}
    {room === 0 && <small>You’ve reached the {MAX_PREFERENCES}-item limit. Untick something to choose another.</small>}
    <div className="actions import-actions"><button type="button" onClick={onCancel}>Cancel import</button>
      <button type="button" className="primary" disabled={selected === 0} onClick={() => onAdd(toPreferenceInputs(candidates))}>Add {selected} selected to draft</button></div>
  </section>
}
