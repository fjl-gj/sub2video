import { useEffect } from 'react'
import { useNavigate } from '@tanstack/react-router'

export function Redirect({
  to,
  search,
  replace = true,
}: {
  to: string
  search?: { redirect?: string }
  replace?: boolean
}) {
  const navigate = useNavigate()
  const destination = search?.redirect
  useEffect(() => {
    void navigate({
      to,
      search: destination ? { redirect: destination } : undefined,
      replace,
    })
  }, [navigate, to, destination, replace])
  return (
    <p role="status" className="p-6 text-sm text-muted-foreground">
      正在跳转…
    </p>
  )
}
