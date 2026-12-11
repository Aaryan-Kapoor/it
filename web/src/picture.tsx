// A card's picture of its page: a still one, which It keeps and every display is given. Nothing
// of the page runs in the card. Where no picture has been made of the page as it stands, the
// card shows its cover until one has (`studio.ts`). Under a mouse that rests on it, the card
// shows the page itself, live, for as long as the mouse stays: one page, and only then.
import { useConvex } from 'convex/react'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import type { Id } from './lib'
import { Preview } from './preview'
import { studio } from './studio'

/** How long a mouse rests on a card before the card shows its page live. */
const REST_MS = 350

export function Picture({ artifactId, version, title, cover }: { artifactId: Id<'artifacts'>; version: number; title: string; cover: ReactNode }) {
  const pictures = studio(useConvex())
  const box = useRef<HTMLSpanElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const [live, setLive] = useState(false)
  const resting = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => {
    if (!box.current || !canvas.current) return
    return pictures.join(box.current, canvas.current, artifactId, version)
  }, [pictures, artifactId, version])
  useEffect(() => () => clearTimeout(resting.current), [])
  return (
    <span
      className="card-shot"
      ref={box}
      onPointerEnter={(e) => {
        if (e.pointerType !== 'mouse') return
        clearTimeout(resting.current)
        resting.current = setTimeout(() => setLive(true), REST_MS)
      }}
      onPointerLeave={() => {
        clearTimeout(resting.current)
        setLive(false)
      }}
    >
      {cover}
      {/* Drawn on by the grid's own code, and seen once it has been */}
      <canvas className="card-picture" ref={canvas} width={0} height={0} />
      {live && <Preview artifactId={artifactId} title={title} cover={null} />}
    </span>
  )
}
