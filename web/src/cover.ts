// A card's cover, which it shows until there is a picture of its page, and where there will be
// none, as of a page whose scripts draw it where It does not run on Linux: the page's name, large,
// on a colour of the page's own, with its agent app's mark. The colour is made from the page's id,
// so that a page has the same one on every screen and from one day to the next, and two pages of
// one name are told apart by it. It is one of a few, each a tint of a light screen or a shade of
// a dark one, with ink of the same hue, all of which read well together. Nothing here draws.

/** The hues a cover is given, in OKLCH degrees, round the wheel: rose, apricot, wheat, green, teal, sky, iris and orchid, each far enough from the next to be told from it. */
export const COVER_HUES = [18, 58, 88, 150, 195, 238, 282, 325] as const

/**
 * The lightness and the chroma, in OKLCH, of a cover's ground and of its ink, on a screen set to
 * light and to dark: a pale tint with deep ink, and a deep shade with pale ink, each of the same
 * hue. Every hue at these is well within what a screen shows, and its ink reads on its ground
 * well past WCAG's AA (cover.test.ts measures it).
 */
export const COVER_TONES = {
  light: { ground: [0.93, 0.031], ink: [0.37, 0.062] },
  dark: { ground: [0.3, 0.05], ink: [0.93, 0.03] },
} as const

const oklch = ([l, c]: readonly [number, number], h: number) => `oklch(${l} ${c} ${h})`

/** The hue of a page's cover, from its id: the same page has the same one on every screen, and two neighbours seldom share one. */
export function coverHue(id: string): number {
  let h = 2166136261
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619)
  return COVER_HUES[(h >>> 0) % COVER_HUES.length]!
}

/**
 * The hues of pages that share a name, so that their covers are told apart: of the pages given,
 * those whose name another of them has too, each with a hue none of the others of its name has
 * where there are hues enough, in the order of their ids. The first keeps its own, and the others
 * take the next free one after their own, so that a page keeps its hue for as long as the pages of
 * its name are the same ones. A page whose name is its own is not in the answer, and has its own.
 */
export function coverHues(pages: readonly { id: string; title: string }[]): Map<string, number> {
  const byName = new Map<string, string[]>()
  for (const p of pages) {
    const name = p.title.trim().toLocaleLowerCase()
    const ids = byName.get(name)
    if (!ids) byName.set(name, [p.id])
    else if (!ids.includes(p.id)) ids.push(p.id)
  }
  const out = new Map<string, number>()
  for (const ids of byName.values()) {
    if (ids.length < 2) continue
    const taken = new Set<number>()
    for (const id of [...ids].sort()) {
      const own = COVER_HUES.indexOf(coverHue(id) as (typeof COVER_HUES)[number])
      let at = own
      for (let step = 0; step < COVER_HUES.length && taken.has(COVER_HUES[at]!); step++) at = (own + step + 1) % COVER_HUES.length
      const h = COVER_HUES[at]!
      taken.add(h)
      if (taken.size === COVER_HUES.length) taken.clear()
      out.set(id, h)
    }
  }
  return out
}

/** A cover's colours, as the custom properties its style is given: its ground and its ink on a light screen and on a dark one, in its own hue or the one it is given. */
export function coverColours(
  id: string,
  hue = coverHue(id),
): Record<'--cover-ground-light' | '--cover-ink-light' | '--cover-ground-dark' | '--cover-ink-dark', string> {
  const h = hue
  return {
    '--cover-ground-light': oklch(COVER_TONES.light.ground, h),
    '--cover-ink-light': oklch(COVER_TONES.light.ink, h),
    '--cover-ground-dark': oklch(COVER_TONES.dark.ground, h),
    '--cover-ink-dark': oklch(COVER_TONES.dark.ink, h),
  }
}

/** Letters that take the room of two of a Latin face's: the wide forms of Chinese, Japanese and Korean, and pictures such as emoji. */
const WIDE = /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦\u{1f300}-\u{1faff}\u{20000}-\u{3fffd}]/u

/**
 * How large a cover sets a name, by how much room it takes: a short one very large, and a long one
 * smaller, so that every name fits in three lines or so of the cover and none is a word of two
 * letters lost in the middle of it. The room is counted in a Latin letter's width, a wide letter
 * as two. Its size itself is the stylesheet's, as a share of the cover's width.
 */
export function coverSize(title: string): 'xl' | 'l' | 'm' | 's' | 'xs' {
  let room = 0
  for (const ch of title.trim()) room += WIDE.test(ch) ? 1.9 : 1
  return room <= 9 ? 'xl' : room <= 18 ? 'l' : room <= 32 ? 'm' : room <= 64 ? 's' : 'xs'
}

/**
 * Whether a name is in a script whose letters reach far above and below the line, as Arabic,
 * Devanagari and Thai do: it is set with more room between its lines, so that none of them is cut.
 */
export const coverTall = (title: string): boolean =>
  /[\u0600-\u06ff\u0750-\u077f\u08a0-\u08ff\u0900-\u0dff\u0e00-\u0eff\u0f00-\u0fff\u1000-\u109f\u1780-\u17ff\ufb50-\ufdff\ufe70-\ufeff]/.test(title)
