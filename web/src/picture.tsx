// A card's picture of its page: a still one, which It keeps and every display is given. Nothing
// of the page runs in the card. The picture is drawn on a canvas that belongs to the page, which
// the card is handed as it is drawn, already drawn on (`studio.ts`). A page that has no picture,
// as one never opened, shows its cover: no page is run that the person has not opened.
import { useConvex } from 'convex/react'
import { type ReactNode, useLayoutEffect, useRef } from 'react'
import type { Id } from './lib'
import { studio } from './studio'

export function Picture({ artifactId, cover }: { artifactId: Id<'artifacts'>; title?: string; cover: ReactNode }) {
  const pictures = studio(useConvex())
  const box = useRef<HTMLSpanElement>(null)
  // Handed its canvas before the card is first drawn on the screen
  useLayoutEffect(() => {
    if (!box.current) return
    return pictures.attach(box.current, artifactId)
  }, [pictures, artifactId])
  return (
    <span className="card-shot" ref={box}>
      {cover}
    </span>
  )
}
