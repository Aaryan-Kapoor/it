// What stands beside the rest of the site and is left out while the backend fails to answer it, as
// the bell is: it is asked for again, also where what holds it was out of sight meanwhile. And the
// lists every view stands on, which stay as they were last answered while it fails.
import { Activity, type ActivityProps, act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, expect, test, vi } from 'vitest'
import { api } from './lib'
import { keepAsking, Quietly, useKept, useOld, useUnanswered } from './quietly'

/** What the stand-in backend says of a question asked of it anew: an answer, or an error. */
let says: unknown
/** What a question that is asked has, which it keeps for as long as anybody asks it, a failure too, as the client keeps it. */
let has: { said: unknown } | null = null
const askers = new Set<object>()
const letGo = (who: object) => {
  askers.delete(who)
  if (!askers.size) has = null
}
vi.mock('convex/react', async () => {
  const { useEffect, useState } = await import('react')
  return {
    useQuery: (_fn: unknown, args: unknown) => {
      const [who] = useState(() => ({}))
      const asks = args !== 'skip'
      useEffect(() => {
        if (!asks) return
        askers.add(who)
        return () => letGo(who)
      }, [asks, who])
      if (!asks) return undefined
      has ??= { said: says }
      if (has.said instanceof Error) throw has.said
      return has.said
    },
  }
})
beforeEach(() => {
  has = null
  askers.clear()
})

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

test('what failed for a moment is there again half a minute on, and at once where a page was opened over it and closed again meanwhile', async () => {
  vi.useFakeTimers()
  let fails = true
  const Bell = () => {
    if (fails) throw new Error('trouble of the backend’s')
    return createElement('b', null, 'Bell')
  }
  const host = document.createElement('div')
  const root = createRoot(host, { onCaughtError: () => {} })
  /** The bar with the bell in it, in sight or, while a page is open over it, not. */
  const bar = (mode: 'visible' | 'hidden') =>
    act(async () => root.render(createElement(Activity, { mode } as ActivityProps, createElement(Quietly, null, createElement(Bell)))))
  try {
    await bar('visible')
    expect(host.textContent).toBe('')
    fails = false
    await act(async () => void vi.advanceTimersByTime(30_000))
    expect(host.textContent).toBe('Bell')
    fails = true
    await bar('visible')
    expect(host.textContent).toBe('')
    await bar('hidden')
    fails = false
    await act(async () => void vi.advanceTimersByTime(60_000))
    await bar('visible')
    expect(host.textContent).toBe('Bell')
  } finally {
    await act(async () => root.unmount())
    vi.useRealTimers()
  }
})

const Listed = ({ without = false, label }: { without?: boolean; label: string }) =>
  createElement('p', null, `${label}: ${(useKept(api.artifacts.list, {}, without) as string[] | undefined)?.join() ?? 'nothing yet'}`)
const Old = () => createElement('i', null, `${useOld() ? 'old' : ''}${useUnanswered(api.artifacts.list, {}) ? 'unanswered' : ''}`)
/** What the client says of a question that the backend was too slow to answer. */
const slow = () => new Error('[CONVEX Q(artifacts:list)] Function execution timed out (maximum duration: 1s)')

test('a list that the backend fails to answer stays as it was last answered wherever it is shown, is let go of by all that ask it at once, and is asked anew a little later', async () => {
  vi.useFakeTimers()
  says = ['Plan']
  const host = document.createElement('div')
  const root = createRoot(host)
  // One place more goes on asking for it, though it draws nothing
  const aside = {}
  const convex = { watchQuery: () => ({ onUpdate: () => askers.add(aside) && (() => letGo(aside)) }) }
  const stop = keepAsking(convex as never, api.artifacts.list, {})
  const draw = () =>
    act(async () =>
      root.render([createElement(Listed, { key: 1, label: 'Bar' }), createElement(Listed, { key: 2, label: 'Grid' }), createElement(Old, { key: 3 })]),
    )
  const later = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
  try {
    await draw()
    expect(host.textContent).toBe('Bar: PlanGrid: Plan')
    says = slow()
    has = { said: says }
    await draw()
    expect(host.textContent).toBe('Bar: PlanGrid: Plan')
    // Nobody asks for it now, so that the failure is not what is given to whoever asks next
    expect([askers.size, has]).toEqual([0, null])
    // It fails again, and after a moment what is shown may be old
    await later(5100)
    expect(host.textContent).toBe('Bar: PlanGrid: Planold')
    says = ['Plan', 'Menu']
    await later(15_100)
    expect(host.textContent).toBe('Bar: Plan,MenuGrid: Plan,Menu')
    expect(askers.size).toBe(3)
  } finally {
    stop()
    await act(async () => root.unmount())
    vi.useRealTimers()
  }
})

test('one that was never answered is thrown to whoever cannot do without it, and is nothing yet to what can, until it is answered; a refusal for good is told as it is', async () => {
  vi.useFakeTimers()
  says = slow()
  const host = document.createElement('div')
  const root = createRoot(host)
  const draw = (without: boolean) => act(async () => root.render([createElement(Listed, { key: 1, without, label: 'Bar' }), createElement(Old, { key: 2 })]))
  try {
    await draw(true)
    expect(host.textContent).toBe('Bar: nothing yetunanswered')
    says = ['Plan']
    await act(async () => void (await vi.advanceTimersByTimeAsync(5100)))
    expect(host.textContent).toBe('Bar: Plan')
    const { ConvexError } = await import('convex/values')
    says = new ConvexError({ code: 'unauthenticated', message: 'This browser is not paired.' })
    has = { said: says }
    await expect(draw(true)).rejects.toBe(says)
  } finally {
    await act(async () => root.unmount())
    vi.useRealTimers()
  }
  has = null
  says = slow()
  const other = createRoot(document.createElement('div'))
  await expect(act(async () => other.render(createElement(Listed, { label: 'Bar' })))).rejects.toBe(says)
})
