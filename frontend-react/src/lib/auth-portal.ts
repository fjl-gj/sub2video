export type AuthPortal = 'client' | 'admin'

export function portalForPath(pathname: string): AuthPortal {
  return /^\/admin(?:\/|$)/.test(pathname) ? 'admin' : 'client'
}

// A document keeps one portal for its lifetime. Crossing portals reloads it.
export const authPortal = portalForPath(window.location.pathname)
