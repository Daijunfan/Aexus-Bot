import { memo, useEffect, useState, type CSSProperties } from 'react'
import type { AnimeAvatar } from '../../../shared/office'
import '../styles/anime-companion.css'

const fullSheets = import.meta.glob<string>('../assets/pets/{fate,titan,hunter}/*.webp', { eager: true, query: '?url', import: 'default' })
const headLoops = import.meta.glob<string>('../assets/pets/portraits/head-motion/*.webp', { eager: true, query: '?url', import: 'default' })
const firstFrame = { idle: 0, work: 2, greet: 4, sleep: 6 }
export type CompanionPose = keyof typeof firstFrame

export const AnimeCompanion = memo(function AnimeCompanion({ id, pose = 'idle', cropped = false }: {
  id: AnimeAvatar
  pose?: CompanionPose
  cropped?: boolean
}) {
  const folder = '../assets/pets/' + id.split('-')[0]
  const headArt = cropped || id.endsWith('-chibi')
  const url = headArt ? headLoops['../assets/pets/portraits/head-motion/' + id + '.webp'] : fullSheets[folder + '/' + id + '.webp']
  const [decoded, setDecoded] = useState('')
  useEffect(() => {
    if (!url) return
    let active = true
    const image = new Image()
    image.src = url
    void image.decode().then(() => { if (active) setDecoded(url) }).catch(() => {})
    return () => { active = false }
  }, [url])
  const start = firstFrame[pose]
  const style = {
    backgroundImage: 'url("' + url + '")',
    '--companion-frame-a': headArt ? (pose === 'sleep' ? '100%' : '0%') : start / 7 * 100 + '%',
    '--companion-frame-b': headArt ? '100%' : (start + 1) / 7 * 100 + '%',
  } as CSSProperties

  return <span className={`anime-companion${headArt ? ' is-cropped' : ''}`} aria-hidden="true"
    data-companion={id} data-companion-pose={pose} data-ready={Boolean(url && decoded === url) || undefined}>
    {url && decoded === url && <span className="anime-companion-frame" style={style} />}
  </span>
})
