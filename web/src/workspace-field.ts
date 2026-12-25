// The two drawings of a workspace that are not text: the field of dots behind the conversation
// before the page exists, which answers each new line of the agent's with a ripple from its face,
// and the change, in which that field breaks into cells and the page shows through them.

/** How far apart the field's dots are, and so how large a cell of the change is. */
export const cellOf = (width: number): number => (width < 600 ? 26 : 40)

/** How fast a ripple runs out from the agent's face, in pixels a second, and how long it lasts. */
const RIPPLE_SPEED = 620
const RIPPLE_S = 2.6
/** How often, while the agent works, a faint ripple says it is alive. */
export const ALIVE_EVERY_MS = 3200

/** The ink and the green the canvases draw with, read from the stylesheet so that both schemes are honoured. */
function inks(el: Element): { fg: string; ok: string; panel: string } {
  const css = getComputedStyle(el)
  return {
    fg: css.getPropertyValue('--fg').trim() || '#fff',
    ok: css.getPropertyValue('--ok').trim() || '#34d399',
    panel: css.getPropertyValue('--interactive').trim() || '#121212',
  }
}

/** Sizes a canvas to the box it is laid out in, at the screen's density but never above twice it. */
function fit(canvas: HTMLCanvasElement): { g: CanvasRenderingContext2D; w: number; h: number } | null {
  const g = canvas.getContext('2d')
  if (!g) return null
  const w = canvas.clientWidth
  const h = canvas.clientHeight
  const dpr = Math.min(2, window.devicePixelRatio || 1)
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr)
    canvas.height = Math.round(h * dpr)
  }
  g.setTransform(dpr, 0, 0, dpr, 0, 0)
  return { g, w, h }
}

/**
 * The field: a dot at the middle of every cell, brighter and larger near the agent's face, and a
 * ripple that runs out from the face each time `ripple` is called, the dots it passes turning
 * green at the brightest. Quiet after a failure: then nothing moves. It is drawn on every frame
 * only while a ripple runs, and is otherwise left as it stands: drawn once, and again when its
 * size, its colours or the face's place changes, as it always is with less motion asked for.
 */
export class Field {
  private ripples: { at: number; k: number }[] = []
  private frame = 0
  private alive: ReturnType<typeof setInterval> | undefined
  private colours: ReturnType<typeof inks>
  private readonly scheme = window.matchMedia?.('(prefers-color-scheme: light)')
  private readonly onScheme = () => {
    this.colours = inks(this.canvas)
    this.draw(performance.now())
  }

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly face: () => DOMRect | null,
    private quiet: boolean,
    working: boolean,
    private readonly still: boolean,
  ) {
    this.colours = inks(canvas)
    this.scheme?.addEventListener?.('change', this.onScheme)
    // The first ripple, as the conversation begins
    if (!still && !quiet) this.ripples.push({ at: performance.now() - 650, k: 1 })
    this.stands(quiet, working)
    this.loop()
  }

  /** A new line from the agent: a ripple at full strength. */
  ripple(k = 1): void {
    if (this.quiet || this.still) return
    this.ripples.push({ at: performance.now(), k })
    while (this.ripples.length > 8) this.ripples.shift()
    this.loop()
  }

  /** How its agent stands: the field is quiet, as after a failure, and a faint ripple every few seconds says that it is alive while it works. */
  stands(quiet: boolean, working: boolean): void {
    this.quiet = quiet
    clearInterval(this.alive)
    this.alive = undefined
    if (working && !quiet && !this.still) this.alive = setInterval(() => this.ripple(0.35), ALIVE_EVERY_MS)
    this.redraw()
  }

  /** Draws it again now, as when its box changed or the agent's face moved. */
  redraw(): void {
    this.draw(performance.now())
  }

  stop(): void {
    cancelAnimationFrame(this.frame)
    clearInterval(this.alive)
    this.scheme?.removeEventListener?.('change', this.onScheme)
  }

  /** Draws from the next frame on, until no ripple is left, whose last drawing is the field at rest. */
  private loop(): void {
    if (this.frame) return
    const tick = (now: number) => {
      this.frame = 0
      this.draw(now)
      if (this.ripples.length) this.loop()
    }
    this.frame = requestAnimationFrame(tick)
  }

  private draw(now: number): void {
    this.ripples = this.ripples.filter((r) => (now - r.at) / 1000 <= RIPPLE_S)
    const fitted = fit(this.canvas)
    if (!fitted) return
    const { g, w, h } = fitted
    const cell = cellOf(w)
    const box = this.face()
    const at = this.canvas.getBoundingClientRect()
    const ox = box ? box.left + box.width / 2 - at.left : w / 2
    const oy = box ? box.top + box.height / 2 - at.top : h / 3
    const { fg, ok } = this.colours
    g.clearRect(0, 0, w, h)
    for (let y = cell / 2; y < h; y += cell)
      for (let x = cell / 2; x < w; x += cell) {
        const d = Math.hypot(x - ox, y - oy)
        let k = 0
        for (const r of this.ripples) {
          const age = (now - r.at) / 1000
          const front = age * RIPPLE_SPEED
          k += r.k * Math.exp(-(((d - front) / 70) ** 2)) * (1 - age / RIPPLE_S)
        }
        const glow = this.quiet ? 0 : 0.5 * Math.exp(-d / 220)
        g.globalAlpha = Math.min(1, 0.13 + 0.55 * k + glow * 0.5)
        g.fillStyle = k > 0.25 && !this.quiet ? ok : fg
        g.beginPath()
        g.arc(x, y, 1.1 + 1.8 * k + glow * 1.2, 0, Math.PI * 2)
        g.fill()
      }
    g.globalAlpha = 1
  }
}

/** The change's length, from the conversation to the page with the seat in its corner. */
export const CHANGE_MS = 1500
/** The moment of the change at which the wave that shows the page begins, which waits for the page to be ready. */
export const WAVE_AT = 0.5
/** The moment at which the seat appears in its corner. */
export const SEAT_AT = 0.86
/** How long the wave waits for a page that is slow to be ready, before it shows whatever is there. */
export const WAIT_FOR_PAGE_MS = 2000

const ease = (x: number) => (x < 0.5 ? 2 * x * x : 1 - (-2 * x + 2) ** 2 / 2)
const back = (x: number) => 1 + 2.2 * (x - 1) ** 3 + 1.2 * (x - 1) ** 2
const clamp = (x: number) => Math.max(0, Math.min(1, x))

/**
 * One moment of the change, `t` from 0 to 1, drawn on its canvas: from the agent's face outward
 * each cell becomes a tile (0 to 0.42), then a wave runs out from the middle of the window in
 * which each tile swells, flushes green, and lets the page show through its cell (0.5 to 1).
 * Answers the clip path that shows the page through the cells the wave has passed, or null once
 * the whole page shows.
 */
export function drawChange(canvas: HTMLCanvasElement, t: number, from: { x: number; y: number }): string | null {
  const fitted = fit(canvas)
  if (!fitted) return null
  const { g, w, h } = fitted
  const { fg, ok, panel } = inks(canvas)
  const cell = cellOf(w)
  const cols = Math.ceil(w / cell)
  const rows = Math.ceil(h / cell)
  const centre = { x: w / 2, y: h / 2 }
  const far = (p: { x: number; y: number }) =>
    Math.max(
      ...[
        [0, 0],
        [w, 0],
        [0, h],
        [w, h],
      ].map(([x, y]) => Math.hypot(x! - p.x, y! - p.y)),
    )
  const fromFar = far(from)
  const centreFar = far(centre)
  let path = ''
  g.clearRect(0, 0, w, h)
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c
      // The same small jitter for a cell every time, so that a moment drawn twice looks the same
      const jitter = (((Math.sin(i * 12.9898) * 43758.5453) % 1) + 1) % 1
      const x = (c + 0.5) * cell
      const y = (r + 0.5) * cell
      const a = clamp((t - (Math.hypot(x - from.x, y - from.y) / fromFar) * 0.24 - jitter * 0.03) / 0.16)
      const b = clamp((t - WAVE_AT - (Math.hypot(x - centre.x, y - centre.y) / centreFar) * 0.3 - jitter * 0.04) / 0.24)
      if (b >= 0.5) path += `M${c * cell} ${r * cell}h${cell}v${cell}h${-cell}Z`
      if (a <= 0 || b >= 1) continue
      let size: number
      let base = true
      let green = 0
      if (b <= 0) size = cell * 0.86 * (a < 1 ? back(a) : 1)
      else if (b < 0.5) {
        size = cell * 0.86 + (cell * 0.14 + 1) * ease(b / 0.5)
        green = 0.55 * Math.sin(Math.PI * b)
      } else {
        size = (cell + 1) * (1 - ease((b - 0.5) / 0.5))
        base = false
        green = 0.5 * (1 - (b - 0.5) / 0.5)
      }
      g.beginPath()
      g.roundRect(x - size / 2, y - size / 2, size, size, size >= cell ? 0 : size * 0.24)
      if (base) {
        g.globalAlpha = 1
        g.fillStyle = panel
        g.fill()
        g.globalAlpha = 0.07
        g.fillStyle = fg
        g.fill()
      }
      if (green > 0) {
        g.globalAlpha = green
        g.fillStyle = ok
        g.fill()
      }
    }
  g.globalAlpha = 1
  return t >= 1 ? null : `path("${path || 'M0 0Z'}")`
}

/**
 * Runs the change: calls `frame` with each moment and the clip path for the page, holds the wave
 * until `ready()` says the page is ready or `WAIT_FOR_PAGE_MS` has gone by, and calls `done` at
 * the end. Answers a function that ends it early.
 */
export function runChange(
  canvas: HTMLCanvasElement,
  from: () => { x: number; y: number },
  ready: () => boolean,
  frame: (t: number, clip: string | null) => void,
  done: () => void,
): () => void {
  let raf = 0
  let begun = performance.now()
  let held: number | null = null
  const tick = (now: number) => {
    let t = (now - begun) / CHANGE_MS
    // The wave waits for the page, so that no empty frame is ever shown through the cells
    if (t >= WAVE_AT && !ready()) {
      held ??= now
      if (now - held < WAIT_FOR_PAGE_MS) {
        begun = now - WAVE_AT * CHANGE_MS
        t = WAVE_AT
      }
    }
    const clip = drawChange(canvas, Math.min(1, t), from())
    frame(Math.min(1, t), clip)
    if (t >= 1) {
      done()
      return
    }
    raf = requestAnimationFrame(tick)
  }
  raf = requestAnimationFrame(tick)
  return () => cancelAnimationFrame(raf)
}
