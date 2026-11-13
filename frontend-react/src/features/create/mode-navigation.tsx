import { Link } from '@tanstack/react-router'
import { Image, Clapperboard } from 'lucide-react'
import { Button } from '@/components/ui/button'
import './mode-navigation.css'

export function CreationModeNavigation({ image = false, projectId }: { image?: boolean; projectId?: string }) {
  return <nav className="creation-mode-navigation" aria-label="创作类型">
    <Button asChild size="sm" variant={image ? 'secondary' : 'ghost'}><Link to="/app/create/image" search={projectId ? { project: projectId } : undefined} aria-current={image ? 'page' : undefined}><Image aria-hidden="true" />AI-Image</Link></Button>
    <Button asChild size="sm" variant={image ? 'ghost' : 'secondary'}><Link to="/app/create" search={projectId ? { project: projectId } : undefined} aria-current={!image ? 'page' : undefined}><Clapperboard aria-hidden="true" />AI-Video</Link></Button>
  </nav>
}
