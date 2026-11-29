import { useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { ArrowRight, Users } from 'lucide-react'
import { lookupComparisonProfile, useProfile } from '../profiles/public'
import type { ComparisonProfile } from '../../shared/contracts'
import { Feedback, PageHeading } from '../../shared/ui'
import { createComparison } from './api'
import { Directory } from './directory'

export function Compare() {
  const { profile } = useProfile()
  const [handle, setHandle] = useState('')
  const [target, setTarget] = useState<ComparisonProfile | null>(null)
  const [requestId, setRequestId] = useState(() => crypto.randomUUID())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [refresh, setRefresh] = useState(0)
  const confirm = useRef<HTMLElement>(null)
  const navigate = useNavigate()

  function choose(next: ComparisonProfile) {
    setTarget(next); setRequestId(crypto.randomUUID()); setError('')
    // On narrow screens the confirmation sits below the directory; bring it into view.
    requestAnimationFrame(() => confirm.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' }))
  }
  async function lookup(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError(''); setTarget(null)
    const result = await lookupComparisonProfile(handle)
    setBusy(false)
    if (result.error) { setError(result.error.message); return }
    choose(result.data)
  }
  async function compare() {
    if (!target) return
    setBusy(true); setError('')
    const result = await createComparison({ targetProfileId: target.id, requestId })
    setBusy(false)
    if (result.error) {
      setError(result.error.message)
      // Their sharing or favorites changed after they were picked: refresh availability.
      if (result.error.code === 'PROFILE_UNAVAILABLE' || result.error.code === 'INSUFFICIENT_PREFERENCES') { setTarget(null); setRefresh(n => n + 1) }
      return
    }
    navigate(`/comparisons/${result.data.id}`)
  }
  return <div className="compare-page"><PageHeading eyebrow="BETTER TOGETHER" title="Find your common ground.">Pick anyone from the directory, or enter an exact handle.</PageHeading>
    {!profile?.comparisonEnabled && <Feedback kind="info">Enable comparison sharing in <Link to="/settings">Settings</Link> before creating a comparison.</Feedback>}
    <div className="compare-grid">
      <Directory selectedId={target?.id ?? null} refresh={refresh} onSelect={choose} />
      <section className="panel stack compare-side" ref={confirm} aria-labelledby="compare-title">
        <div className="illustration-icon"><Users size={38} /></div>
        <h2 id="compare-title" className="sr-only">Selected listener</h2>
        <Feedback>{error}</Feedback>
        {target ? <>
          <div className="target"><span className="avatar">{target.displayName[0]?.toUpperCase()}</span><div><h2>{target.displayName}</h2><p>@{target.handle}</p></div></div>
          <button className="primary" disabled={busy || !profile?.comparisonEnabled} onClick={() => void compare()}>{busy ? 'Finding your overlap…' : 'Compare our music'}<ArrowRight size={18} /></button>
          <button className="subtle compact" disabled={busy} onClick={() => { setTarget(null); setError('') }}>Choose someone else</button>
        </> : <p className="muted">Choose a listener from the directory to see your overlap.</p>}
        <div className="divider">OR BY HANDLE</div>
        <form onSubmit={lookup} className="stack"><label>Their exact handle<input required pattern="[A-Za-z0-9_]{3,30}" placeholder="e.g. demo_rock" value={handle} onChange={e => { setHandle(e.target.value); setError('') }} /></label><button disabled={busy}>Find profile</button></form>
        <small>Both profiles need favorites and sharing enabled. The score measures exact preference overlap—not relationship compatibility.</small>
      </section>
    </div>
  </div>
}
