import { useCallback, useEffect, useState } from 'react'

// Only authentication fields are ignored. Versions, transforms and response
// header overrides remain part of the resource identity.
const authenticationParameters = new Set([
  'x-amz-algorithm',
  'x-amz-credential',
  'x-amz-date',
  'x-amz-expires',
  'x-amz-signedheaders',
  'x-amz-signature',
  'x-amz-security-token',
  'x-amz-content-sha256',
  'x-amz-region-set',
  'q-sign-algorithm',
  'q-ak',
  'q-sign-time',
  'q-key-time',
  'q-header-list',
  'q-url-param-list',
  'q-signature',
  'x-cos-security-token',
])

function parseSource(source: string) {
  try {
    return new URL(source, typeof window === 'undefined' ? 'https://relative-media.invalid' : window.location.origin)
  } catch {
    return null
  }
}

// This value is for comparison only. Always fetch the original complete URL.
export function mediaResourceIdentity(source?: string) {
  if (!source) return ''
  const url = parseSource(source)
  if (!url) return source
  const parameters = new URLSearchParams()
  for (const [name, value] of url.searchParams) {
    if (!authenticationParameters.has(name.toLowerCase())) parameters.append(name, value)
  }
  url.search = parameters.toString()
  return url.href
}

export function mediaSourceExpiresAt(source?: string): number | null {
  if (!source) return null
  const url = parseSource(source)
  if (!url) return null
  const parameters = new Map([...url.searchParams].map(([name, value]) => [name.toLowerCase(), value]))
  const date = parameters.get('x-amz-date')
  const duration = parameters.get('x-amz-expires')
  if (date && duration && /^\d{8}T\d{6}Z$/.test(date) && /^\d+$/.test(duration)) {
    const timestamp = Date.parse(`${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}T${date.slice(9, 11)}:${date.slice(11, 13)}:${date.slice(13, 15)}Z`)
    const expires = timestamp + Number(duration) * 1000
    return Number.isSafeInteger(expires) ? expires : null
  }
  const times = parameters.get('q-sign-time')
  if (times && /^\d+;\d+$/.test(times)) {
    const expires = Number(times.split(';')[1]) * 1000
    return Number.isSafeInteger(expires) ? expires : null
  }
  return null
}

const refreshBeforeExpiry = 30000
type MediaSource = { identity: string; source?: string; failed: boolean }

export function useStableMediaSource(url: string | undefined, scope = '') {
  const identity = JSON.stringify([scope, mediaResourceIdentity(url)])
  const [selected, setSelected] = useState<MediaSource>(() => ({ identity, source: url, failed: false }))
  const expires = mediaSourceExpiresAt(selected.source)
  const replace = selected.identity !== identity ||
    url !== selected.source && (selected.failed || expires !== null && expires <= Date.now() + refreshBeforeExpiry)
  const current = replace ? { identity, source: url, failed: false } : selected
  // A changed task or actual media resource must never show the previous one
  // for a frame while waiting for an effect to run.
  if (replace) setSelected(current)

  useEffect(() => {
    if (!url || url === current.source) return
    const expires = mediaSourceExpiresAt(current.source)
    if (expires === null) return
    const timer = window.setTimeout(() => {
      setSelected(previous => previous.identity === identity && previous.source === current.source
        ? { identity, source: url, failed: false }
        : previous)
    }, Math.min(Math.max(0, expires - Date.now() - refreshBeforeExpiry), 2147483647))
    return () => window.clearTimeout(timer)
  }, [identity, url, current.source])

  const onError = useCallback(() => {
    setSelected(previous => {
      if (previous.identity !== identity || previous.source !== current.source) return previous
      return url && url !== previous.source
        ? { identity, source: url, failed: false }
        : { ...previous, failed: true }
    })
  }, [identity, url, current.source])

  return { source: current.source, failed: current.failed, onError }
}
