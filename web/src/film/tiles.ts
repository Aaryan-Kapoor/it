// The things It can be, each as a small picture on the home, drawn by the launch film's own code
// (film.js). Each stands still on the moment its exchange is over, so that none is ever an empty
// card. One at a time plays, in turn, from a little after its card has opened, and the one under
// the pointer plays at once. Only the one that plays is drawn again frame by frame, and none
// plays while the home is hidden or out of view, or for someone who asked for less motion.
import type { FilmCard } from './film'

type Scaled = CanvasRenderingContext2D & { _k: number }

export interface Tiles {
  /** Plays this tile now, as while it is pointed at. */
  play(key: string): void
  /** Lets the turns go on from where they were. */
  release(): void
  stop(): void
}

/** How far into a card a tile starts to play: past the empty card, into its exchange. */
const FROM = 0.18

/**
 * Draws the film's things in `boxes`, each named by its card's key (`data-film`). `playing` is
 * told which key is playing, or null. Resolves once the film's fonts are in. Rejects where the
 * film cannot be drawn at all, and the boxes keep the look the stylesheet gives them.
 */
export async function drawTiles(
  boxes: HTMLElement[],
  { every = 3400, still = false, playing }: { every?: number; still?: boolean; playing?: (key: string | null) => void } = {},
): Promise<Tiles> {
  const { film } = await import('./film.js')
  await film.ready()
  const byKey = new Map(film.cards.map((c) => [c.key, c]))
  const tiles = boxes.flatMap((el) => {
    const card = byKey.get(el.dataset.film ?? '')
    if (!card) return []
    const canvas = document.createElement('canvas')
    canvas.setAttribute('aria-hidden', 'true')
    el.prepend(canvas)
    const plain = canvas.getContext('2d')
    if (!plain) return []
    return [{ el, card, canvas, g: film.scaled(plain) as Scaled, t: card.end }]
  })
  type Tile = (typeof tiles)[number]

  const draw = (tile: Tile) => {
    const { card, g, canvas } = tile
    const w = canvas.width
    const h = canvas.height
    if (!w || !h) return
    g.setTransform(1, 0, 0, 1, 0, 0)
    g.globalAlpha = 1
    g.fillStyle = card.field
    g.fillRect(0, 0, w, h)
    const s = Math.min(w / (card.vw - 70), h / card.vh) * 1.04
    g.setTransform(s, 0, 0, s, w / 2 - s * card.cx, h / 2 - s * card.cy)
    g._k = s
    card.draw(g, tile.t)
  }
  const fit = (tile: Tile) => {
    const r = tile.el.getBoundingClientRect()
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    const w = Math.round(r.width * dpr)
    const h = Math.round(r.height * dpr)
    if (w === tile.canvas.width && h === tile.canvas.height) return
    tile.canvas.width = w
    tile.canvas.height = h
    draw(tile)
  }
  const sizes = new ResizeObserver(() => tiles.forEach(fit))
  for (const t of tiles) {
    sizes.observe(t.el)
    fit(t)
  }

  let stopped = false
  let current: Tile | null = null
  let pointed = false
  let shown = true
  const seen = new IntersectionObserver((entries) => {
    shown =
      entries.some((e) => e.isIntersecting) || tiles.some((t) => t.el.getBoundingClientRect().bottom > 0 && t.el.getBoundingClientRect().top < innerHeight)
  })
  for (const t of tiles) seen.observe(t.el)
  const rest = (tile: Tile) => {
    tile.t = tile.card.end
    tile.el.classList.remove('is-playing')
    draw(tile)
  }
  const begin = (tile: Tile) => {
    if (current && current !== tile) rest(current)
    current = tile
    tile.t = tile.card.a + (tile.card.end - tile.card.a) * FROM
    tile.el.classList.add('is-playing')
    playing?.(tile.card.key)
  }
  let last = performance.now()
  let frame = 0
  const tick = (now: number) => {
    if (stopped) return
    const dt = Math.min(80, now - last) / 1000
    last = now
    if (current && !document.hidden && shown) {
      const c: FilmCard = current.card
      if (current.t < c.end) {
        current.t = Math.min(c.end, current.t + dt * c.rate)
        draw(current)
      }
    }
    frame = requestAnimationFrame(tick)
  }
  let turn: ReturnType<typeof setInterval> | undefined
  let at = 0
  if (!still && tiles.length) {
    frame = requestAnimationFrame(tick)
    const next = () => {
      if (pointed || document.hidden || !shown) return
      begin(tiles[at++ % tiles.length]!)
    }
    next()
    turn = setInterval(next, every)
  }
  return {
    play(key) {
      if (still) return
      const tile = tiles.find((t) => t.card.key === key)
      if (!tile) return
      pointed = true
      if (current !== tile) begin(tile)
    },
    release() {
      pointed = false
    },
    stop() {
      stopped = true
      cancelAnimationFrame(frame)
      clearInterval(turn)
      sizes.disconnect()
      seen.disconnect()
      for (const t of tiles) t.canvas.remove()
    },
  }
}
