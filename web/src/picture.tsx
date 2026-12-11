// A card's picture of its page: a still one, which It keeps and every display is given. Nothing
// of the page runs in the card. The picture is drawn on a canvas that belongs to the page, which
// the card is handed as it is drawn, already drawn on (`studio.ts`). Where there is no picture
// of the page at all, the card shows the page itself, live, until it has drawn one, and what the
// page sends from there is refused. Pointing at a card starts nothing of its page: some pages
// begin something, or send something, as they are opened, and only opening them may do that.
import { useConvex } from 'convex/react'
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import type { Id } from './lib'
import { type Draws, Preview } from './preview'
import { studio, useWantsLive } from './studio'

export function Picture({ artifactId, title, cover }: { artifactId: Id<'artifacts'>; title: string; cover: ReactNode }) {
  const pictures = studio(useConvex())
  const box = useRef<HTMLSpanElement>(null)
  // Handed its canvas before the card is first drawn on the screen
  useLayoutEffect(() => {
    if (!box.current) return
    return pictures.attach(box.current, artifactId)
  }, [pictures, artifactId])
  const cold = useWantsLive(pictures, artifactId)
  // Under a page opened from the grid, nothing on a card is shown live
  const hidden = useSyncExternalStore(pictures.watch, pictures.isHidden)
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
    <span className="card-shot" ref={box}>
      {cover}
      {!hidden && cold && <Preview artifactId={artifactId} title={title} cover={null} draws={draws} />}
    </span>
  )
}
