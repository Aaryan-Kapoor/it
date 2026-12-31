import { BUILDS } from './carried.generated'

export interface AddonRuntime {
  state: 'active' | 'inactive' | 'unverified' | 'incompatible'
  version?: string
  idle?: boolean
  /**
   * The app runs an earlier build of the add-on than the one this It carries. It speaks the
   * same delivery API and still takes clicks: restarting the app loads the build installed.
   */
  outdated?: boolean
  detail: string
}

interface Loaded {
  at: number
  runtime: AddonRuntime
  idle: boolean
  /** When it was first heard from, by the clock `at` goes by, and when it says it began, by the clock of the day. */
  first: number
  since?: number
  /** When a run of It's own that it was heard in ended. It is gone with that run, unless it is heard from again. */
  over?: number
}

/**
 * This is the local add-on contract, separate from the machine and page protocols. An add-on of
 * another build that speaks it is given clicks and listened for as any other: what decides
 * whether the running code can work with this connector is this number and the delivery
 * capabilities the add-on reports, and never the build. So this goes up whenever the connector
 * comes to rely on something that an add-on of an earlier build does not do.
 */
export const ADDON_API = 1
// Add-ons report every second. Thirty seconds allows for delayed polling, while letting a
// closed app stop holding back Auto-wake even when it could not report that it was closing.
const RECENT_MS = 30_000
/**
 * How long an add-on that was heard in a run of It's own has, once that run is over, to be heard
 * from again: one that is still there, as in a window a person opened meanwhile, reports every
 * second. One that is not has ended with the run, and holds back nothing.
 */
export const GONE_MS = 3_000
/** What it said as the run was ending may be read a moment after the end, and is no sign that it is still there. */
const LAST_WORD_MS = 500

/** What a person is told of an app that refused to load It's add-on: OpenCode alone says so, in its log (see `opencode-refused.ts`). */
const REFUSED: Record<string, string> = {
  opencode:
    'OpenCode refused to load It’s add-on, as its log says, so what is done on a page does not reach an open OpenCode conversation by itself, and Auto-wake does not reopen one that may be open. Update It and OpenCode, then restart OpenCode. Until then clicks wait, and `it wait` in the conversation takes them.',
}

/**
 * What a person is told of an app whose add-on is loaded and says the app refuses every message
 * it could hand over, because the person has not allowed it. Hermes alone has such a setting:
 * where it runs its agent in a gateway, which from Hermes 0.23.1 is also where the plain
 * `hermes` terminal's agent runs, it takes a plugin's message only once this is set.
 */
const NOT_ALLOWED: Record<string, string> = {
  hermes:
    'Hermes has loaded It’s add-on and refuses what it hands over, because that has not been allowed, so what is done on a page does not reach a Hermes conversation by itself. Run `hermes config set plugins.entries.it-bridge.allow_gateway_injection true` once to allow it. Until then clicks wait, and `it wait` in the conversation takes them.',
}

export class AddonRuntimes {
  private loaded = new Map<string, Loaded>()
  private overflowUntil = new Map<string, number>()
  /**
   * When an app last refused to load It's add-on, and the latest time an add-on of the app says
   * it began, both by this machine's clock in milliseconds. Only an add-on that began after a
   * refusal shows that the refusal is over: one that was running before it goes on as it was,
   * since an app that fails to load a plugin again keeps the copy it had, and says nothing of
   * the copy it refused. When it was first heard from says nothing of that, since a connector
   * started since hears from it for the first time all the same.
   */
  private refusedAt = new Map<string, number>()
  private startedAt = new Map<string, number>()

  /**
   * The app refused to load It's add-on at this time, or has not since its add-on was put
   * there (undefined). A refusal holds until an add-on of the app that began after it is heard from: until
   * then nothing of It runs in the app, and the app may be open without it, so the add-on is
   * not called connected and Auto-wake does not reopen beside it. Said back: whether this
   * changes what is said of the app.
   */
  refused(harness: string, at: number | undefined): boolean {
    const was = this.refusal(harness)
    if (at === undefined) this.refusedAt.delete(harness)
    else this.refusedAt.set(harness, at)
    return this.refusal(harness) !== was
  }

  /** When the app last refused the add-on, as it was told, whether or not an add-on loaded since has ended that. */
  refusedSince(harness: string): number | undefined {
    return this.refusedAt.get(harness)
  }

  /** The refusal that holds now: one no add-on of the app has been heard from since. */
  private refusal(harness: string): number | undefined {
    const at = this.refusedAt.get(harness)
    return at !== undefined && REFUSED[harness] && !((this.startedAt.get(harness) ?? -1) > at) ? at : undefined
  }

  hear(harness: string, instance: unknown, value: unknown, now = performance.now()): AddonRuntime | undefined {
    if (!BUILDS[harness] || typeof instance !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(instance)) return undefined
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
    const v = value as { version?: unknown; api?: unknown; delivery?: unknown; idle?: unknown; missing?: unknown; since?: unknown }
    if (typeof v.version !== 'string' || !/^[a-zA-Z0-9._-]{1,40}$/.test(v.version)) return undefined
    const names: Record<string, string> = {
      session: 'identify a conversation',
      submit: 'submit a message',
      clock: 'look for clicks',
      dispatch: 'send a message',
      settings: 'read its settings',
    }
    const missing = Array.isArray(v.missing)
      ? v.missing
          .filter((m): m is string => typeof m === 'string' && Object.hasOwn(names, m))
          .map((m) => names[m])
          .join(', ')
      : ''
    // The app has everything the add-on needs and refuses what it hands over, until the person
    // allows it. Where it lacks something else as well, allowing it would not be enough, so the
    // person is told what is missing, as for any app that cannot deliver.
    const notAllowed = Array.isArray(v.missing) && v.missing.length === 1 && v.missing[0] === 'consent' && Object.hasOwn(NOT_ALLOWED, harness)
    // Only what the running code cannot do with this connector keeps clicks from it: another
    // delivery API, or an app that lacks what the add-on needs to hand a click over. An add-on of
    // an earlier build that speaks this API works as one of this build does, and is said to be
    // earlier so that the person knows a restart of the app loads the build It installed.
    const outdated = v.version !== BUILDS[harness]
    const runtime: AddonRuntime =
      v.api !== ADDON_API
        ? {
            state: 'incompatible',
            version: v.version,
            detail: 'The add-on that the agent app has loaded does not work with It on its machine. Update It there, then restart the app.',
          }
        : v.delivery !== true
          ? {
              state: 'incompatible',
              version: v.version,
              detail: notAllowed
                ? NOT_ALLOWED[harness]!
                : `The agent app does not let It’s add-on ${missing || 'do what it has to'}. Update the app and It, then restart the app. Until then clicks wait.`,
            }
          : {
              state: 'active',
              idle: v.idle === true,
              version: v.version,
              ...(outdated ? { outdated: true } : {}),
              detail: [
                outdated
                  ? 'The app is running an earlier build of It’s add-on than the one installed, and it still takes clicks. Restart the app to load the build It installed.'
                  : v.idle === true
                    ? 'The add-on is loaded and works with this It.'
                    : '',
                v.idle === true
                  ? 'Each conversation must still listen for its own clicks.'
                  : 'This app does not always tell the add-on which saved conversation is open. Open the conversation and send a message in it to start listening. Auto-wake waits while this app is open.',
              ]
                .filter(Boolean)
                .join(' '),
            }
    // When the add-on says it began, believed only where that is not in the future of this
    // machine's clock. An add-on that does not say, as one of an earlier build does, cannot end
    // a refusal: heard from for the first time by a connector started since, it may well have
    // been running from before.
    const said = typeof v.since === 'number' && Number.isFinite(v.since) && v.since > 0 && v.since <= Date.now() + 60_000 ? v.since : undefined
    const before = this.loaded.get(`${harness}:${instance}`)
    this.loaded.set(`${harness}:${instance}`, {
      at: now,
      runtime,
      idle: v.idle === true,
      first: before?.first ?? now,
      ...(said !== undefined ? { since: said } : {}),
      ...(before && this.lastWord(before, now) ? { over: before.over! } : {}),
    })
    if (said !== undefined && said > (this.startedAt.get(harness) ?? -1)) this.startedAt.set(harness, said)
    for (const [key, entry] of this.loaded) if (now - entry.at >= RECENT_MS) this.loaded.delete(key)
    // Keep room for 100 simultaneous app instances, but bound memory and the work of reading
    // their status if a faulty add-on keeps reporting a new instance id. Evicted instances
    // must still hold back Auto-wake until their reports expire.
    while (this.loaded.size > 100) {
      const [key, entry] = this.loaded.entries().next().value!
      const app = key.slice(0, key.indexOf(':'))
      // Eviction loses a process's identity, never its recent reason not to reopen beside it.
      if (!entry.idle || entry.runtime.state === 'incompatible') this.overflowUntil.set(app, Math.max(this.overflowUntil.get(app) ?? 0, this.until(entry)))
      this.loaded.delete(key)
    }
    return runtime
  }

  /** Whether what is heard from an add-on now was said before the run it ended with was over. */
  private lastWord(entry: Loaded, now: number): boolean {
    return entry.over !== undefined && now - entry.over < LAST_WORD_MS
  }
  /** Until when an add-on holds back reopening, where it has a reason to: it is taken to be there until then. */
  private until(entry: Loaded): number {
    return entry.over === undefined ? entry.at + RECENT_MS : entry.over + GONE_MS
  }

  /**
   * A run of It's own, begun at `began`, is over, and nothing of it is left. This add-on was heard
   * from in its conversation: where it was first heard from, and says it began, only after the run
   * did, it was the run's own, and is gone unless it speaks again. Answers whether it may have been.
   */
  over(harness: string, instance: string, began: { at: number; wall: number }, now = performance.now()): boolean {
    const entry = this.loaded.get(`${harness}:${instance}`)
    if (!entry || entry.first < began.at || (entry.since !== undefined && entry.since < began.wall)) return false
    entry.over = now
    return true
  }
  /** A run of It's own that this add-on said it was is over: it is gone with it, unless it speaks again, as in a service of the app's that the run left. */
  ended(harness: string, instance: string, now = performance.now()): void {
    const entry = this.loaded.get(`${harness}:${instance}`)
    if (entry) entry.over = now
  }
  /** Whether this add-on ended with a run of It's a moment ago, so that what is heard from it now is only its last word. */
  gone(harness: string, instance: unknown, now = performance.now()): boolean {
    const entry = this.loaded.get(`${harness}:${instance}`)
    return entry !== undefined && this.lastWord(entry, now)
  }

  status(harness: string, now = performance.now()): AddonRuntime {
    const entries = [...this.loaded].filter(([key, v]) => key.startsWith(`${harness}:`) && now - v.at < RECENT_MS).map(([, v]) => v.runtime)
    // One working process cannot conceal another process with stale or incompatible code.
    return (
      (this.refusal(harness) !== undefined ? { state: 'incompatible' as const, detail: REFUSED[harness]! } : undefined) ??
      entries.find((r) => r.state === 'incompatible') ??
      ((this.overflowUntil.get(harness) ?? 0) > now
        ? {
            state: 'unverified',
            idle: false,
            detail: 'More windows of the agent app are open than It can follow. Auto-wake waits until there are fewer.',
          }
        : undefined) ??
      // And one that is current cannot conceal another that runs an earlier build and wants the app restarted
      entries.find((r) => r.outdated) ??
      entries[0] ?? {
        state: 'inactive',
        detail: 'Installed. The add-on has not been heard from lately. The app may be closed or waiting for its first turn.',
      }
    )
  }

  blocksWake(harness: string, now = performance.now()): boolean {
    return (
      this.refusal(harness) !== undefined ||
      (this.overflowUntil.get(harness) ?? 0) > now ||
      [...this.loaded].some(([key, v]) => key.startsWith(`${harness}:`) && now < this.until(v) && (!v.idle || v.runtime.state === 'incompatible'))
    )
  }

  /** Why Auto-wake does not reopen a conversation of this app, where that is the app's refusal of the add-on. */
  wakeHeld(harness: string): string | undefined {
    return this.refusal(harness) !== undefined
      ? `${harness === 'opencode' ? 'OpenCode' : 'the app'} refused to load It’s add-on, so It did not start a second copy of a conversation that may be open in it: update It and OpenCode, then restart OpenCode, and what you did reaches it`
      : undefined
  }
}
