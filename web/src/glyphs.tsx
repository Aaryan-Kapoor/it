// The site's small line pictures, drawn in one hand: a 24 unit grid, a stroke of 1.75, round ends
// and joins. Each is drawn in the colour of the text around it, and none is fetched.
import type { ReactNode } from 'react'

const LINES = {
  search: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="m20 20-4.4-4.4" />
    </>
  ),
  clip: <path d="m20.5 11.5-8.3 8.3a5.3 5.3 0 0 1-7.5-7.5l8.3-8.3a3.5 3.5 0 0 1 5 5l-8.3 8.3a1.8 1.8 0 0 1-2.5-2.5l7.6-7.6" />,
  display: (
    <>
      <rect x="3" y="4.5" width="18" height="12" rx="2" />
      <path d="M12 16.5V20M8.5 20h7" />
    </>
  ),
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  right: <path d="m9 6 6 6-6 6" />,
  before: <path d="m15 6-6 6 6 6" />,
  down: <path d="m6 9 6 6 6-6" />,
  up: <path d="M12 19V5M6 11l6-6 6 6" />,
  x: <path d="M18 6 6 18M6 6l12 12" />,
  plus: <path d="M12 5v14M5 12h14" />,
  pin: (
    <>
      <path d="M12 17v5" />
      <path d="M9 3h6l-1 6 3 3v2H7v-2l3-3z" />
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
  lock: (
    <>
      <rect x="6" y="11" width="12" height="9" rx="2" />
      <path d="M9 11V8a3 3 0 0 1 6 0v3" />
    </>
  ),
  unlock: (
    <>
      <rect x="5" y="11" width="14" height="9" rx="2" />
      <path d="M8 11V8a4 4 0 0 1 7.5-2" />
    </>
  ),
  pen: (
    <>
      <path d="M14 5l5 5-10 10H4v-5z" />
      <path d="M12 7l5 5" />
    </>
  ),
  prompt: <path d="m5 7 5 5-5 5M12.5 17H19" />,
  refuse: (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="m6.5 6.5 11 11" />
    </>
  ),
  server: (
    <>
      <rect x="4" y="5" width="16" height="6" rx="1.5" />
      <rect x="4" y="13" width="16" height="6" rx="1.5" />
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
