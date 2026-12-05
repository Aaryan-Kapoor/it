// What a picture of a page shows until the page itself is live in it, and where it never will be:
// the page's name set as a page would set it, on a tint of its own, so that a home of many
// pictures never shows blank boxes.
import type { CSSProperties } from 'react'

/** A hue for a page, from its id: the same page has the same one on every display. */
export function hueOf(id: string): number {
  let h = 2166136261
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619)
  return (h >>> 0) % 360
}

export function Rest({ title, seed }: { title: string; seed: string }) {
  return (
    <span className="h-rest" style={{ '--h': hueOf(seed) } as CSSProperties}>
      <span className="h-rest-doc">
        <b>{title}</b>
        <i />
        <i />
        <i />
      </span>
    </span>
  )
}
