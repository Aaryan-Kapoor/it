// The files of the still pictures of pages, as one screen's grid holds them (stills.tsx). A file
// is asked for only while a card that shows it is on the screen or near it, a few at a time, and
// kept within a budget of bytes: past it, the files no card is showing go first. A file is never
// changed once kept, so one that is held is never asked for again while it is, and one that could
// not be had is not asked for again for a while.
//
// Everything held is the person's who is paired in this browser now. The grid that holds it is
// made afresh for each pairing, and lets go of everything when the pairing ends, when the display
// is locked, and when everything is erased (`clear`): what was asked for before that and arrives
// after it is passed over.

/** A picture a card may show, by the file that holds it. */
export interface Wanted {
  file: string
  type: string
}
/** Asks for files by their ids, and is answered with those that are still the person's. */
export type Fetch = (files: string[]) => Promise<{ file: string; bytes: ArrayBuffer }[]>

/** How many bytes of pictures one screen holds at most, past the ones its cards show. */
export const BUDGET_BYTES = 16 * 1024 * 1024
/**
 * How long a file that could not be had is not asked for again; and, for one a card near the
 * screen still shows, how long until it is asked for again by itself, twice as long each time it
 * is missed again, up to the most.
 */
export const RETRY_MS = 60_000
export const RETRY_MOST_MS = 8 * 60_000

export class StillFiles {
  /** The files held, oldest use first. */
  private readonly held = new Map<string, Blob>()
  private bytes = 0
  /** Asked for and not yet come, or waiting to be: by id. */
  private readonly asked = new Map<string, Wanted>()
  private waiting: string[] = []
  private readonly missed = new Map<string, { until: number; times: number }>()
  /** Files missed that a card near the screen still shows, each asked for again by itself in a while: the timer for its remaining wait. */
  private readonly again = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly hearers = new Map<string, Set<() => void>>()
  /** Counted up when everything is let go of: what was asked for before is passed over when it comes. */
  private generation = 0
  private running = false

  constructor(
    private readonly fetch: Fetch,
    private readonly atOnce: number,
    private readonly budget = BUDGET_BYTES,
    private readonly now: () => number = Date.now,
  ) {}

  /** The file, where it is held. */
  get(file: string): Blob | undefined {
    return this.held.get(file)
  }

  /** Hears when the file comes or goes. Returns how to stop. */
  subscribe(file: string, hear: () => void): () => void {
    const set = this.hearers.get(file) ?? new Set<() => void>()
    this.hearers.set(file, set)
    set.add(hear)
    return () => {
      set.delete(hear)
      if (set.size > 0) return
      // No card shows it now: nothing is asked for again by itself
      this.hearers.delete(file)
      this.stopAgain(file)
    }
  }

  /** A card on the screen or near it shows this file: it is asked for, where it is neither held nor on its way nor missed lately. */
  want(wanted: Wanted): void {
    const got = this.held.get(wanted.file)
    if (got) {
      // Used now: the last to go
      this.held.delete(wanted.file)
      this.held.set(wanted.file, got)
      return
    }
    if (this.asked.has(wanted.file)) return
    // Leaving the screen cancels the timer, but not the deadline. Restore the remaining wait on return.
    const missed = this.missed.get(wanted.file)
    if (missed) {
      const left = missed.until - this.now()
      if (left > 0) {
        this.askAgain(wanted, left)
        return
      }
      this.stopAgain(wanted.file)
    }
    this.asked.set(wanted.file, wanted)
    this.waiting.push(wanted.file)
    // Begun a moment later, so that the cards drawn together ask together
    queueMicrotask(() => void this.run())
  }

  /** No card near the screen shows this file any more: where it has not been asked for yet, it is not. */
  forgo(file: string): void {
    const at = this.waiting.indexOf(file)
    if (at < 0) return
    this.waiting.splice(at, 1)
    this.asked.delete(file)
  }

  /** Lets go of every file but these, which are the pictures of pages as they are now. */
  keepOnly(files: ReadonlySet<string>): void {
    for (const file of [...this.held.keys()]) if (!files.has(file)) this.drop(file)
    // What is on its way and no longer of a page as it is now is passed over when it comes
    this.waiting = this.waiting.filter((file) => files.has(file))
    for (const file of [...this.asked.keys()]) if (!files.has(file)) this.asked.delete(file)
    for (const file of [...this.missed.keys()]) if (!files.has(file)) this.missed.delete(file)
    for (const file of [...this.again.keys()]) if (!files.has(file)) this.stopAgain(file)
  }

  /** Lets go of everything, and of what is on its way. */
  clear(): void {
    this.generation += 1
    this.waiting = []
    this.asked.clear()
    this.missed.clear()
    for (const file of [...this.again.keys()]) this.stopAgain(file)
    for (const file of [...this.held.keys()]) this.drop(file)
  }

  private stopAgain(file: string): void {
    const waiting = this.again.get(file)
    if (!waiting) return
    clearTimeout(waiting)
    this.again.delete(file)
  }

  /** A file missed that a card still shows is asked for again in a while, by itself, where that card still shows it then. */
  private askAgain(wanted: Wanted, wait: number): void {
    if (!this.hearers.has(wanted.file) || this.again.has(wanted.file)) return
    const timer = setTimeout(() => {
      this.again.delete(wanted.file)
      if (!this.hearers.has(wanted.file) || this.held.has(wanted.file)) return
      this.want(wanted)
    }, wait)
    this.again.set(wanted.file, timer)
  }

  /** How many bytes are held, for tests. */
  get size(): number {
    return this.bytes
  }

  private drop(file: string): void {
    const blob = this.held.get(file)
    if (!blob) return
    this.held.delete(file)
    this.bytes -= blob.size
    this.tell(file)
  }

  private tell(file: string): void {
    for (const hear of [...(this.hearers.get(file) ?? [])]) hear()
  }

  private async run(): Promise<void> {
    if (this.running) return
    this.running = true
    try {
      while (this.waiting.length > 0) {
        const generation = this.generation
        const some = this.waiting.splice(0, this.atOnce)
        let got: { file: string; bytes: ArrayBuffer }[] | null = null
        try {
          got = await this.fetch(some)
        } catch {
          got = null
        }
        // Let go of since it was asked for: what came is no longer anyone's to hold
        if (generation !== this.generation) continue
        const came = new Map((got ?? []).map((f) => [f.file, f.bytes]))
        for (const file of some) {
          const wanted = this.asked.get(file)
          // No longer wanted, as a picture that is of its page no more
          if (!wanted) continue
          this.asked.delete(file)
          const bytes = came.get(file)
          if (!bytes) {
            const times = (this.missed.get(file)?.times ?? 0) + 1
            const wait = Math.min(RETRY_MS * 2 ** (times - 1), RETRY_MOST_MS)
            this.missed.set(file, { until: this.now() + wait, times })
            this.askAgain(wanted, wait)
            continue
          }
          this.missed.delete(file)
          const blob = new Blob([bytes], { type: wanted.type })
          this.held.set(file, blob)
          this.bytes += blob.size
          this.tell(file)
        }
        this.trim()
      }
    } finally {
      this.running = false
    }
  }

  /** Past the budget, the files no card is showing go, oldest use first. */
  private trim(): void {
    for (const file of [...this.held.keys()]) {
      if (this.bytes <= this.budget) return
      if (!this.hearers.has(file)) this.drop(file)
    }
  }
}
