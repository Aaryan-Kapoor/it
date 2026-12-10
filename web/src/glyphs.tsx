// The site's small line pictures, drawn in one hand: a 24 unit grid, a stroke of 1.75, round ends
// and joins. Each is drawn in the colour of the text around it, and none is fetched.
import type { ReactNode } from 'react'

const dot = (cx: number, cy: number, r = 0.6) => <circle cx={cx} cy={cy} r={r} fill="currentColor" stroke="none" />

const LINES = {
  search: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="m20 20-4.4-4.4" />
    </>
  ),
  bell: (
    <>
      <path d="M6 10a6 6 0 0 1 12 0c0 3.4 1 5.2 1.8 6.2.4.5 0 1.3-.6 1.3H4.8c-.6 0-1-.8-.6-1.3C5 15.2 6 13.4 6 10Z" />
      <path d="M10 20.5a2.2 2.2 0 0 0 4 0" />
    </>
  ),
  more: (
    <>
      {dot(5.5, 12, 1.15)}
      {dot(12, 12, 1.15)}
      {dot(18.5, 12, 1.15)}
    </>
  ),
  clip: <path d="m20.5 11.5-8.3 8.3a5.3 5.3 0 0 1-7.5-7.5l8.3-8.3a3.5 3.5 0 0 1 5 5l-8.3 8.3a1.8 1.8 0 0 1-2.5-2.5l7.6-7.6" />,
  folder: <path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h3.6l2 2.2h7.4A2.5 2.5 0 0 1 21 9.7v7.8a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5Z" />,
  laptop: (
    <>
      <rect x="4" y="5" width="16" height="11" rx="2" />
      <path d="M2.5 19.5h19" />
    </>
  ),
  display: (
    <>
      <rect x="3" y="4.5" width="18" height="12" rx="2" />
      <path d="M12 16.5V20M8.5 20h7" />
    </>
  ),
  grid: (
    <>
      <rect x="4" y="4" width="6.5" height="6.5" rx="1.5" />
      <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5" />
      <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5" />
      <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5" />
    </>
  ),
  page: (
    <>
      <path d="M7.5 3.5h6.2L18.5 8v10.5a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2Z" />
      <path d="M13.5 3.8V8h4.6" />
    </>
  ),
  home: (
    <>
      <path d="M4 10.8 12 4l8 6.8v7.7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2Z" />
      <path d="M9.8 20.5v-5.7h4.4v5.7" />
    </>
  ),
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  right: <path d="m9 6 6 6-6 6" />,
  before: <path d="m15 6-6 6 6 6" />,
  left: <path d="M19 12H5M11 6l-6 6 6 6" />,
  down: <path d="m6 9 6 6 6-6" />,
  up: <path d="M12 19V5M6 11l6-6 6 6" />,
  ret: <path d="M19.5 5.5v5a4 4 0 0 1-4 4h-11M8.5 10.5l-4 4 4 4" />,
  x: <path d="M18 6 6 18M6 6l12 12" />,
  plus: <path d="M12 5v14M5 12h14" />,
  pin: (
    <>
      <path d="M12 17v5" />
      <path d="M9 3h6l-1 6 3 3v2H7v-2l3-3z" />
    </>
  ),
  alert: (
    <>
      <path d="M10.3 4.9 2.9 17.6a2 2 0 0 0 1.7 3h14.8a2 2 0 0 0 1.7-3L13.7 4.9a2 2 0 0 0-3.4 0Z" />
      <path d="M12 9.5v4.3" />
      {dot(12, 17)}
    </>
  ),
  ask: (
    <>
      <path d="M12 3 4.5 6v5.5c0 4.6 3.2 8 7.5 9.5 4.3-1.5 7.5-4.9 7.5-9.5V6Z" />
      <path d="m9 12 2.2 2.2L15.2 10" />
    </>
  ),
  bolt: <path d="M13 3 5 13.5h6L10 21l8-10.5h-6Z" />,
  bypass: (
    <>
      <path d="M8.6 4.4 12 3l7.5 3v5.5c0 1.5-.3 2.8-.9 4M16.2 18.5A12.5 12.5 0 0 1 12 21c-4.3-1.5-7.5-4.9-7.5-9.5V7.3" />
      <path d="m3.5 3.5 17 17" />
    </>
  ),
  plan: (
    <>
      <path d="M9 6.5h11M9 12h11M9 17.5h7" />
      {dot(4.5, 6.5, 0.8)}
      {dot(4.5, 12, 0.8)}
      {dot(4.5, 17.5, 0.8)}
    </>
  ),
  pencil: (
    <>
      <path d="M4 20h4L19.5 8.5a2.8 2.8 0 0 0-4-4L4 16Z" />
      <path d="m13.5 6.5 4 4" />
    </>
  ),
  archive: (
    <>
      <rect x="3" y="4" width="18" height="5" rx="1.5" />
      <path d="M5 9v9a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9M10 13h4" />
    </>
  ),
  sliders: (
    <>
      <path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1" />
      <circle cx="15" cy="6" r="2" />
      <circle cx="9" cy="12" r="2" />
      <circle cx="17" cy="18" r="2" />
    </>
  ),
  guide: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M9.6 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1.1.9-1.1 1.6v.3" />
      {dot(12, 16.8)}
    </>
  ),
  pair: (
    <>
      <rect x="7" y="3" width="10" height="18" rx="2.5" />
      <path d="M11 17.5h2" />
    </>
  ),
  out: (
    <>
      <path d="M14 4.5h3.5a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H14" />
      <path d="M10 8l-4 4 4 4M6 12h9" />
    </>
  ),
  drop: <path d="M12 4v11M7 10l5 5 5-5M5 20h14" />,
  star: <path d="m12 4 2.4 5 5.4.6-4 3.7 1.1 5.4L12 16l-4.9 2.7 1.1-5.4-4-3.7 5.4-.6z" />,
  expand: <path d="M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5" />,
  shrink: <path d="M4 9h5V4M20 9h-5V4M4 15h5v5M20 15h-5v5" />,
  file: (
    <>
      <path d="M7 3h7l5 5v13H7z" />
      <path d="M14 3v5h5" />
    </>
  ),
} satisfies Record<string, ReactNode>

export type GlyphName = keyof typeof LINES

/** One line picture, `size` pixels square. It goes beside words, so it says nothing aloud. */
export function Glyph({ name, size = 16, className = '' }: { name: GlyphName; size?: number; className?: string }) {
  return (
    <svg
      className={`glyph ${className}`}
      viewBox="0 0 24 24"
      width={size}
      height={size}
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.75"
    >
      {LINES[name]}
    </svg>
  )
}
