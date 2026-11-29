import { useEffect, useState } from 'react'
import { ArrowRight, Search } from 'lucide-react'
import { listPlatformProfiles } from '../profiles/public'
import type { DirectoryCursor, DirectoryEntry } from '../../shared/contracts'
import { Feedback } from '../../shared/ui'

const PAGE_SIZE = 24

/** F05C: browse every profile and pick one to compare with. Eligibility is rechecked when the comparison is created. */
export function Directory({ selectedId, refresh, onSelect }: {
  selectedId: string | null; refresh: number; onSelect: (entry: DirectoryEntry) => void
}) {
  const [query, setQuery] = useState('')
  const [items, setItems] = useState<DirectoryEntry[]>([])
  const [cursor, setCursor] = useState<DirectoryCursor | null>(null)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let active = true
    setBusy(true); setError('')
    const timer = setTimeout(() => {
      const search = query.trim()
      void listPlatformProfiles({ limit: PAGE_SIZE, ...(search ? { query: search } : {}) }).then(result => {
        if (!active) return
        setBusy(false)
        if (result.error) { setError(result.error.message); setItems([]); setCursor(null); return }
        setItems(result.data.items); setCursor(result.data.nextCursor)
      })
    }, query ? 300 : 0)
    return () => { active = false; clearTimeout(timer) }
  }, [query, attempt, refresh])

  async function more() {
    if (!cursor) return
    setBusy(true); setError('')
    const search = query.trim()
    const result = await listPlatformProfiles({ limit: PAGE_SIZE, after: cursor, ...(search ? { query: search } : {}) })
    setBusy(false)
    if (result.error) { setError(result.error.message); return }
    setItems(current => [...current, ...result.data.items]); setCursor(result.data.nextCursor)
  }

  return <section className="panel directory" aria-labelledby="directory-title">
    <div className="section-title"><div><span className="eyebrow">ALL LISTENERS</span><h2 id="directory-title">Browse the directory</h2></div></div>
    <label className="search-label"><Search size={18} /><span className="sr-only">Search listeners by name or handle</span>
      <input type="search" maxLength={80} placeholder="Search by name or handle…" value={query} onChange={e => setQuery(e.target.value)} /></label>
    <Feedback>{error}</Feedback>
    {error && <button onClick={() => setAttempt(n => n + 1)}>Retry directory</button>}
    {busy && !items.length && !error && <p role="status" className="muted">Loading listeners…</p>}
    {!busy && !error && !items.length && <p className="muted">{query.trim() ? 'No listeners match that search.' : 'No listeners yet.'}</p>}
    <ul className="directory-list" aria-label="Listeners">
      {items.map(entry => <li key={entry.id}>
        <span className="avatar" aria-hidden="true">{entry.displayName[0]?.toUpperCase()}</span>
        <span className="history-name"><strong>{entry.displayName}</strong><small>@{entry.handle}</small></span>
        {entry.isYou ? <span className="count">You</span>
          : entry.available
            ? <button className={selectedId === entry.id ? 'compact primary' : 'compact'} aria-pressed={selectedId === entry.id}
                aria-label={`Compare with ${entry.displayName} (@${entry.handle})`} onClick={() => onSelect(entry)}>
                {selectedId === entry.id ? 'Selected' : 'Compare'} <ArrowRight size={15} aria-hidden="true" /></button>
            : <span className="count" title="Sharing is off or no favorites saved yet">Unavailable</span>}
      </li>)}
    </ul>
    {cursor && <button disabled={busy} onClick={() => void more()}>{busy ? 'Loading…' : 'Load more listeners'}</button>}
    <small>Everyone signed in can see display names and handles here. “Unavailable” means sharing is off or no favorites are saved yet.</small>
  </section>
}
