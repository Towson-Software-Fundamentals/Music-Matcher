import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Lightbulb, Plus, Sparkles } from 'lucide-react'
import type { AiConsent, ApiError, ComparisonInsight, InsightKind } from '../../shared/contracts'
import { Feedback } from '../../shared/ui'
import { generateInsight, getInsight } from './api'

/** F08C: AI explanation and suggestions for a saved result. The score and lists above never depend on it. */

/** Router state Preferences reads to open the catalog search prefilled with a suggestion. */
export type SuggestionState = { suggestion: { type: 'artist' | 'genre' | 'song'; name: string } }

type Slot = { insight: ComparisonInsight | null; busy: boolean; error: ApiError | null }
const KINDS: { kind: InsightKind; action: string; title: string }[] = [
  { kind: 'explanation', action: 'Explain this match', title: 'Why you match' },
  { kind: 'recommendations', action: 'Suggest music', title: 'Music you might both enjoy' },
]
const empty: Slot = { insight: null, busy: false, error: null }

function errorText(error: ApiError) {
  if (error.code === 'RATE_LIMITED') return `${error.message}${error.retryAfterSeconds ? ` Try again in ${formatWait(error.retryAfterSeconds)}.` : ''}`
  return error.message
}
function formatWait(seconds: number) {
  if (seconds < 90) return `${seconds} seconds`
  const minutes = Math.round(seconds / 60)
  return minutes < 90 ? `${minutes} minutes` : `${Math.round(minutes / 60)} hours`
}

/** The AI only ever sees "Person A" and "Person B" (the result's first and second participant); names are put back on screen. */
export type Names = { a: string; b: string }
export function withNames(text: string, names: Names) {
  return text.replace(/\bPerson ([AB])\b/g, (_, which: string) => which === 'A' ? names.a : names.b)
}

export function AiInsightsPanel({ matchId, otherName, names }: { matchId: string; otherName: string; names: Names }) {
  const [slots, setSlots] = useState<Record<InsightKind, Slot>>({ explanation: empty, recommendations: empty })
  const [consent, setConsent] = useState<AiConsent | null>(null)
  const [loadError, setLoadError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let active = true
    setLoadError('')
    void Promise.all(KINDS.map(({ kind }) => getInsight(matchId, kind))).then(results => {
      if (!active) return
      const failed = results.find(r => r.error)
      if (failed?.error) { setLoadError(failed.error.message); return }
      setConsent(results[0].data!.consent)
      setSlots({
        explanation: { ...empty, insight: results[0].data!.insight },
        recommendations: { ...empty, insight: results[1].data!.insight },
      })
    })
    return () => { active = false }
  }, [matchId, attempt])

  async function generate(kind: InsightKind) {
    setSlots(s => ({ ...s, [kind]: { ...s[kind], busy: true, error: null } }))
    const result = await generateInsight(matchId, kind)
    if (result.error?.consent) setConsent(result.error.consent)
    setSlots(s => ({ ...s, [kind]: result.error ? { ...s[kind], busy: false, error: result.error } : { insight: result.data, busy: false, error: null } }))
  }

  const heading = <div className="section-title"><div><span className="eyebrow"><Sparkles size={13} aria-hidden="true" /> AI INSIGHTS · BETA</span><h2 id="ai-insights-title">Ask AI about this match</h2></div></div>
  if (loadError) return <section className="panel ai-panel" aria-labelledby="ai-insights-title">{heading}
    <Feedback kind="info">{loadError}</Feedback><button type="button" onClick={() => setAttempt(n => n + 1)}>Retry AI insights</button></section>
  if (!consent) return <section className="panel ai-panel" aria-labelledby="ai-insights-title" aria-busy="true">{heading}<p role="status">Checking AI insights…</p></section>

  const ready = consent.you && consent.them
  return <section className="panel ai-panel stack" aria-labelledby="ai-insights-title">{heading}
    {!consent.you && <Feedback kind="info">AI insights are off for you. <Link to="/settings">Turn them on in Settings</Link> to ask for an explanation or suggestions.</Feedback>}
    {consent.you && !consent.them && <Feedback kind="info">{otherName} hasn’t turned on AI insights, so new ones can’t be generated for this result.</Feedback>}
    <div className="ai-grid">{KINDS.map(({ kind, action, title }) => {
      const slot = slots[kind]
      return <div className="ai-card" key={kind} aria-busy={slot.busy}>
        <h3>{kind === 'explanation' ? <Lightbulb size={17} aria-hidden="true" /> : <Sparkles size={17} aria-hidden="true" />}{title}</h3>
        {slot.insight ? <InsightBody insight={slot.insight} names={names} /> : <>
          {slot.error && <Feedback kind={slot.error.code === 'AI_CONSENT_REQUIRED' ? 'info' : 'error'}>{errorText(slot.error)}</Feedback>}
          <button type="button" className="primary" disabled={!ready || slot.busy} onClick={() => void generate(kind)}>
            {slot.busy ? 'Asking AI…' : slot.error && slot.error.code !== 'AI_CONSENT_REQUIRED' ? 'Try again' : action}</button>
          {slot.busy && <p className="muted" role="status">This usually takes a few seconds.</p>}
        </>}
      </div>
    })}</div>
    <small className="muted">AI text is generated from this saved result only and can be wrong. It doesn’t change the score. The AI never sees names; they’re added on your screen.</small>
  </section>
}

function InsightBody({ insight, names }: { insight: ComparisonInsight; names: Names }) {
  const t = (text: string) => withNames(text, names)
  const label = <small className="ai-label">Generated by AI (DeepSeek · {insight.model}) on {new Date(insight.createdAt).toLocaleString()}</small>
  if (insight.kind === 'explanation') return <div className="ai-body">
    <p>{t(insight.content.summary)}</p>
    {insight.content.highlights.length > 0 && <ul>{insight.content.highlights.map(h => <li key={h}>{t(h)}</li>)}</ul>}
    {label}
  </div>
  return <div className="ai-body">
    <ul className="ai-suggestions">{insight.content.items.map(item => <li key={`${item.type}:${item.name}`}>
      <div><strong>{item.name}</strong> <small>{item.type} · AI suggestion — not verified</small><p>{t(item.reason)}</p></div>
      <Link className="button compact" to="/preferences" state={{ suggestion: { type: item.type, name: item.name } } satisfies SuggestionState}
        aria-label={`Find ${item.name} to add`}><Plus size={14} aria-hidden="true" />Add</Link>
    </li>)}</ul>
    {label}
  </div>
}
