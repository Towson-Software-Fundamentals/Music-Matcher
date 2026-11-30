import { useState } from 'react'
import { Sparkles } from 'lucide-react'
import type { OwnProfile } from '../../shared/contracts'
import { Feedback } from '../../shared/ui'
import { setAiConsent } from './api'

export const AI_DISCLOSURE = 'When you and the other person both turn this on, either of you can ask for an AI explanation of a saved result or music suggestions. Only the saved music in that result is sent (artists, songs and genres, with names replaced by “Person A” and “Person B”) to DeepSeek, an AI provider that stores data on servers in China and may use it to improve its models. Your email, handle and display name are never sent. Turning this off stops new AI insights; ones already generated stay on the result.'

/** F08C: per-user AI opt-in, saved on its own so it never blocks the profile form. */
export function AiSettings({ profile, onSaved }: { profile: OwnProfile; onSaved: (profile: OwnProfile) => void }) {
  const ready = profile.aiEnabled !== undefined
  const [enabled, setEnabled] = useState(profile.aiEnabled ?? false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const changed = ready && enabled !== profile.aiEnabled
  async function save() {
    setBusy(true); setError(''); setMessage('')
    const result = await setAiConsent(enabled, profile.revision)
    setBusy(false)
    if (result.error) { setError(result.error.message); return }
    onSaved(result.data)
    setMessage(result.data.aiEnabled ? 'AI insights are on.' : 'AI insights are off. Existing insights stay on their results.')
  }
  return <section className="panel stack" aria-labelledby="ai-settings-title">
    <div className="section-title"><h2 id="ai-settings-title"><Sparkles size={18} aria-hidden="true" /> AI insights</h2><span className="count">{ready ? (profile.aiEnabled ? 'On' : 'Off') : 'Not available'}</span></div>
    <Feedback>{error}</Feedback><Feedback kind="success">{message}</Feedback>
    <div className="consent"><label className="checkbox"><input type="checkbox" checked={enabled} disabled={!ready || busy} onChange={e => setEnabled(e.target.checked)} />Allow AI insights on my comparisons</label><p>{AI_DISCLOSURE}</p></div>
    {!ready && <small>AI insights aren’t set up on this server yet.</small>}
    <div className="actions"><button type="button" className="primary" disabled={!changed || busy} onClick={() => void save()}>{busy ? 'Saving…' : 'Save AI setting'}</button></div>
  </section>
}
