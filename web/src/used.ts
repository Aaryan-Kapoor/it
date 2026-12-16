// The site's own controls, counted as they are used, for the counts of how It is used: one word of
// a fixed few for each (SITE_FEATURES), and nothing of what was typed, which page, workspace or
// call it was, or anything on a page. Only the site's own controls say it, never a page's content.
//
// A use is said at once, or not at all. It is said only where the backend names `displays.used`
// and has told this display, with itself, that counts are being sent and under which generation.
// Nothing is kept to be said later: a use made while counts are off, while It cannot be reached,
// or before the display has been told, is not said, and each use carries the generation it was
// made under, which the backend checks, so none is ever counted after counts were turned off.
//
// Each word is said once in a while from one browser, its tabs together, and no oftener: a thing
// shown once a day, and a control pressed once in ten minutes. So the counts stay coarse, a tab
// opened again and again counts no more, and drawing a thing twice, as React does to test it,
// counts it once. How long the first page opened in a tab took is said once for the tab, as a band.
import { SITE_FEATURES, type SiteFeature, TAKES } from '@it/protocol'
import type { ConvexReactClient } from 'convex/react'
import { useEffect } from 'react'
import { api, backendTakes, displayKey } from './lib'

/** Where this browser keeps when it last said each word. */
const KEPT = 'it.used'
/** Things shown, which are said once a day, and controls pressed, once in ten minutes. */
const SHOWN: ReadonlySet<SiteFeature> = new Set(['pill_hint', 'upgrade_banner'])
const SHOWN_MS = 86_400_000
const PRESSED_MS = 600_000

type Sender = Pick<ConvexReactClient, 'mutation' | 'connectionState'>
let client: Sender | null = null
/** The generation counts are sent under, as the backend last told this display, or null while they are not. */
let generation: number | null = null
/** When each word was said, where this browser keeps nothing. */
const said = new Map<SiteFeature, number>()

const store = (): Storage | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}
/** When each word was last said from this browser, as far as it keeps. Anything else in what it keeps is not read. */
function lastSaid(): Partial<Record<SiteFeature, number>> {
  const out: Partial<Record<SiteFeature, number>> = Object.fromEntries(said)
  try {
    const kept = JSON.parse(store()?.getItem(KEPT) ?? '{}') as unknown
    if (kept && typeof kept === 'object' && !Array.isArray(kept))
      for (const f of SITE_FEATURES) {
        const at = (kept as Record<string, unknown>)[f]
        if (typeof at === 'number' && Number.isFinite(at)) out[f] = Math.max(out[f] ?? 0, at)
      }
  } catch {}
  return out
}
function noteSaid(feature: SiteFeature, at: number): void {
  said.set(feature, at)
  try {
    const s = store()
    if (!s) return
    const kept = lastSaid()
    kept[feature] = at
    s.setItem(KEPT, JSON.stringify(kept))
  } catch {}
}

/** Says it, if it is to be said now, and says whether it was. `since`: the generation it was begun under, where it took time. */
function say(feature: SiteFeature, windowed: boolean, since?: number): boolean {
  try {
    if (!client || generation === null || !SITE_FEATURES.includes(feature) || !backendTakes(TAKES.siteUsed)) return false
    // Begun before counts were turned off, or off and on again: not said
    if (since !== undefined && since !== generation) return false
    // Not held for later: a use made while It cannot be reached is not said
    if (!client.connectionState().isWebSocketConnected) return false
    const now = Date.now()
    if (windowed) {
      const last = lastSaid()[feature]
      // A clock set back leaves a time ahead of now, which is taken as long ago
      if (last !== undefined && last <= now && now - last < (SHOWN.has(feature) ? SHOWN_MS : PRESSED_MS)) return false
      noteSaid(feature, now)
    }
    void client.mutation(api.displays.used, { key: displayKey(), feature, generation }).catch(() => {})
    return true
  } catch {
    return false
  }
}

/** Says that one of the site's own controls was used, where that is to be said now. Nothing waits for it, and nothing it meets is thrown. */
export function used(feature: SiteFeature): void {
  say(feature, true)
}

/** Capture eligibility when the site first requests the page, even if its details are still loading. */
export function pageTiming() {
  if (!client || generation === null || !backendTakes(TAKES.siteUsed) || document.visibilityState !== 'visible') return null
  return { from: performance.now(), since: generation }
}

/** Where this tab keeps that it said how long its first page took, which a reload of the tab keeps too. */
const PAGE_KEPT = 'it.used.page'
let pageSaid = false
const tabStore = (): Storage | null => {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage
  } catch {
    return null
  }
}

/** The band a page's opening falls in. Never the time itself. */
export const pageBand = (ms: number): SiteFeature =>
  ms < 250 ? 'page_under_250ms' : ms < 1000 ? 'page_250ms_to_1s' : ms < 3000 ? 'page_1s_to_3s' : 'page_over_3s'

/**
 * Says how long the first page opened in this tab took, from the site asking for it until its
 * script said hello and was given its channel, as a band, once for the tab. `since` is the
 * generation the opening was begun under (`pageTiming`): one begun before counts were turned off
 * or off and on is not said. A page that could not be said for leaves the next one to be.
 */
export function pageOpened(ms: number, since: number): void {
  try {
    if (pageSaid || tabStore()?.getItem(PAGE_KEPT) || !Number.isFinite(ms) || ms < 0) return
    if (!say(pageBand(ms), false, since)) return
    pageSaid = true
    tabStore()?.setItem(PAGE_KEPT, '1')
  } catch {}
}

/** Says, as a thing is drawn, that it was shown; once a day at most, however often it is drawn. */
export function useShown(feature: SiteFeature, shown = true): void {
  useEffect(() => {
    if (shown) used(feature)
  }, [feature, shown])
}

/**
 * Lets the site say what was used, from this display, under what the backend last told it of the
 * counts: `counting` from `displays.mine`, which an older backend does not give.
 */
export function useUsedSender(convex: Sender, counting: number | null | undefined): void {
  // Told as soon as it changes, before anything drawn with it can say a use
  client = convex
  generation = typeof counting === 'number' ? counting : null
  useEffect(
    () => () => {
      if (client === convex) {
        client = null
        generation = null
      }
    },
    [convex],
  )
}

/** For tests: forgets what this module was told and said. */
export function resetUsed(): void {
  client = null
  generation = null
  said.clear()
  pageSaid = false
}
