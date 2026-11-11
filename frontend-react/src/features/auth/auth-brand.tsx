import { useCallback, useEffect, useRef, useState } from 'react'
import { Clapperboard } from 'lucide-react'
import { authPortal } from '@/lib/auth-portal'

type DataConnection = {
  saveData?: boolean
  addEventListener?: (type: string, listener: () => void) => void
  removeEventListener?: (type: string, listener: () => void) => void
}

const poster = '/brand/auth/creator-studio-poster.jpg'
const film = '/brand/auth/creator-studio-loop.mp4'

export function AuthBrand() {
  const video = useRef<HTMLVideoElement>(null)
  const wideScreen = useRef(false)
  const automaticPlayback = useRef(false)
  const wantsPlayback = useRef(false)
  const mediaFailed = useRef(false)
  const [desktop, setDesktop] = useState(false)
  const [requested, setRequested] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [frameReady, setFrameReady] = useState(false)
  const [failed, setFailed] = useState(false)
  const [posterFailed, setPosterFailed] = useState(false)

  const requestPlayback = useCallback(() => {
    if (!wideScreen.current || mediaFailed.current || document.hidden) return
    wantsPlayback.current = true
    setRequested(true)
    setAttempt(value => value + 1)
  }, [])

  useEffect(() => {
    const screen = window.matchMedia('(min-width: 1024px)')
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    const connection = (navigator as Navigator & { connection?: DataConnection }).connection

    function stopPlayback() {
      wantsPlayback.current = false
      video.current?.pause()
      setFrameReady(false)
    }

    function syncPolicy() {
      wideScreen.current = screen.matches
      automaticPlayback.current = screen.matches && !motion.matches && !connection?.saveData
      setDesktop(screen.matches)
      if (!screen.matches) {
        stopPlayback()
        setRequested(false)
      } else if (!automaticPlayback.current) {
        stopPlayback()
        setRequested(false)
      } else if (document.hidden) {
        stopPlayback()
      } else {
        requestPlayback()
      }
    }

    function visibilityChanged() {
      if (document.hidden) stopPlayback()
      else if (automaticPlayback.current) requestPlayback()
    }

    screen.addEventListener('change', syncPolicy)
    motion.addEventListener('change', syncPolicy)
    connection?.addEventListener?.('change', syncPolicy)
    document.addEventListener('visibilitychange', visibilityChanged)
    syncPolicy()
    return () => {
      wantsPlayback.current = false
      screen.removeEventListener('change', syncPolicy)
      motion.removeEventListener('change', syncPolicy)
      connection?.removeEventListener?.('change', syncPolicy)
      document.removeEventListener('visibilitychange', visibilityChanged)
    }
  }, [requestPlayback])

  useEffect(() => {
    const element = video.current
    if (!desktop || !requested || failed || !element || !wantsPlayback.current || document.hidden) return
    let active = true
    void element.play().catch(() => {
      if (!active) return
      wantsPlayback.current = false
      setFrameReady(false)
    })
    return () => {
      active = false
      element.pause()
    }
  }, [attempt, desktop, failed, requested])

  function failMedia() {
    mediaFailed.current = true
    wantsPlayback.current = false
    setFailed(true)
    setRequested(false)
    setFrameReady(false)
  }

  return (
    <aside className="auth-brand" aria-label="创作影像展示">
      <a href={authPortal === 'admin' ? '/admin/login' : '/auth/login'} className="auth-brand-logo">
        <Clapperboard aria-hidden="true" /><span>Sub2Video</span>
      </a>
      {desktop && <div className="auth-showcase">
        <div className="auth-showcase-film">
          {!posterFailed && <img className="auth-film-poster" src={poster} alt="" aria-hidden="true" decoding="async" onError={() => setPosterFailed(true)} />}
          {requested && !failed && <video
            ref={video}
            className="auth-film"
            data-ready={frameReady}
            src={film}
            poster={poster}
            muted
            loop
            playsInline
            preload="none"
            aria-hidden="true"
            tabIndex={-1}
            onPlaying={() => {
              if (!wantsPlayback.current || !wideScreen.current || document.hidden) {
                video.current?.pause()
                return
              }
              setFrameReady(true)
            }}
            onError={failMedia}
          />}
        </div>
      </div>}
    </aside>
  )
}
