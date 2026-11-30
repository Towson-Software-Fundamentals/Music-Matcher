const LOCAL_ORIGINS = [
  'http://127.0.0.1:5180',
  'http://localhost:5180',
]

// Keep the previous Workers hostname working while the custom domain is primary.
const WORKER_ORIGIN = 'https://music-matcher.nerva-corporation.workers.dev'

/** Return an exact allowed request origin; never reflect arbitrary browser origins. */
export function catalogCorsOrigin(
  requestOrigin: string | null,
  appOrigin?: string,
  appOrigins?: string,
): string | undefined {
  if (!requestOrigin) return undefined
  const configured = [appOrigin ?? '', ...(appOrigins ?? '').split(',')]
    .map(origin => origin.trim())
    .filter(Boolean)
  const allowed = new Set([...configured, ...LOCAL_ORIGINS, WORKER_ORIGIN])
  return allowed.has(requestOrigin) ? requestOrigin : undefined
}
