// A card's picture of its page: a still one, which It keeps and every display is given. Nothing
// of the page runs in the card. The picture is drawn on a canvas that belongs to the page, which
// the card is handed as it is drawn, already drawn on (`studio.ts`). Where there is no picture
// of the page as it stands, the card shows the page itself, live, until it has drawn one. Under
// a mouse that rests on the card, the card shows its page live for as long as the mouse stays.
import { useConvex } from 'convex/react'
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { Id } from './lib'
import { type Draws, Preview } from './preview'
import { studio, useWantsLive } from './studio'

/** How long a mouse rests on a card before the card shows its page live. */
const REST_MS = 350

export function Picture({ artifactId, title, cover }: { artifactId: Id<'artifacts'>; title: string; cover: ReactNode }) {
  const pictures = studio(useConvex())
  const box = useRef<HTMLSpanElement>(null)
  const [hovered, setHovered] = useState(false)
  const resting = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  // Handed its canvas before the card is first drawn on the screen
  useLayoutEffect(() => {
    if (!box.current) return
    return pictures.attach(box.current, artifactId)
  }, [pictures, artifactId])
  useEffect(() => () => clearTimeout(resting.current), [])
  const cold = useWantsLive(pictures, artifactId)
  // Under a page opened from the grid, nothing on a card is shown live
  const hidden = useSyncExternalStore(pictures.watch, pictures.isHidden)
  useEffect(() => {
    if (hidden) setHovered(false)
  }, [hidden])
  useEffect(() => {
    if (cold) pictures.holdLive(artifactId)
  }, [cold, pictures, artifactId])
  const draws = useMemo<Draws>(
    () => ({
      drawn: (mountId, version, revision, picture) => pictures.drawnLive(artifactId, mountId, version, revision, picture),
      failed: () => pictures.liveFailed(artifactId),
    }),
    [pictures, artifactId],
  )
  return (
    <span
      className="card-shot"
      ref={box}
      onPointerEnter={(e) => {
        if (e.pointerType !== 'mouse') return
        clearTimeout(resting.current)
        resting.current = setTimeout(() => setHovered(true), REST_MS)
      }}
      onPointerLeave={() => {
        clearTimeout(resting.current)
        setHovered(false)
      }}
    >
      {cover}
      {!hidden && (cold || hovered) && <Preview artifactId={artifactId} title={title} cover={null} draws={cold ? draws : undefined} />}
    </span>
  )
}
