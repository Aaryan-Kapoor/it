// The lists set aside for a press, over the client the site has and a made-up connection: what that
// client gives for a question that is asked again before the backend has said anything is its own,
// and a stand-in for the client, which the other tests of the lists have, does not give it.
import { ConvexProvider, ConvexReactClient, useQuery } from 'convex/react'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test } from 'vitest'
import { api } from './lib'
import { listsBack, listsWait, useKept, useListsNow } from './quietly'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms))
/** A moment of the backend's, as its messages say it: eight bytes, the lowest first. */
const stamp = (n: number) => btoa(String.fromCharCode(...Array.from({ length: 8 }, (_, i) => (i === 0 ? n : 0))))

/** The backend at the other end of the connection, which says something only when a test has it do so. */
class Connection {
  static last: Connection
  onopen?: (e: object) => void
  onmessage?: (e: { data: string }) => void
  onclose?: (e: object) => void
  readyState = 1
  /** What is asked now, by the number the client gave it, and all that was asked and taken back, in its order. */
  asked = new Map<number, string>()
  out: string[] = []
  /** How many times the client has changed what it asks. */
  changes = 0
  private at = { querySet: 0, identity: 0, ts: stamp(0) }
  private clock = 0
  constructor() {
    Connection.last = this
    setTimeout(() => this.onopen?.({}))
  }
  send(data: string) {
    const m = JSON.parse(data) as { type: string; newVersion: number; modifications: { type: string; queryId: number; udfPath: string }[] }
    if (m.type !== 'ModifyQuerySet') return
    this.changes = m.newVersion
    for (const { type, queryId, udfPath } of m.modifications) {
      this.out.push(type === 'Add' ? `asks ${udfPath}` : `lets go of ${this.asked.get(queryId)}`)
      if (type === 'Add') this.asked.set(queryId, udfPath)
      else this.asked.delete(queryId)
    }
  }
  close() {
    setTimeout(() => this.onclose?.({ code: 1000, reason: '' }))
  }
  /** Answers with `values`, by function, having heard of the client's changes up to `heard`, and lets go of the questions `gone`. */
  say(values: Record<string, unknown>, gone: number[] = [], heard = this.changes) {
    const next = { querySet: heard, identity: 0, ts: stamp(++this.clock) }
    const answers = [...this.asked].filter(([, path]) => path in values)
    const modifications = [
      ...gone.map((queryId) => ({ type: 'QueryRemoved', queryId })),
      ...answers.map(([queryId, path]) => ({ type: 'QueryUpdated', queryId, value: values[path], logLines: [], journal: null })),
    ]
    this.onmessage?.({ data: JSON.stringify({ type: 'Transition', startVersion: this.at, endVersion: next, modifications }) })
    this.at = next
  }
}

test.each([
  ['before the backend has said anything since', false],
  ['after it has', true],
])('the list asked for again as the person goes elsewhere %s is known to be old until its new answer has come', async (_when, heard) => {
  history.replaceState(null, '', '/p/plan')
  const client = new ConvexReactClient('http://127.0.0.1:1', { webSocketConstructor: Connection as never, unsavedChangesWarning: false, logger: false })
  let drawn = ''
  const View = () => {
    const list = useKept(api.artifacts.list, {}, true) as unknown as string[] | undefined
    const other = useQuery(api.machines.list, {}) as unknown as string | undefined
    drawn = `${list?.join() ?? 'nothing'}, ${other ?? 'nothing'}, ${useListsNow() ? 'now' : 'old'}`
    return null
  }
  const root = createRoot(document.createElement('div'))
  const then = (fn: () => void) =>
    act(async () => {
      fn()
      await tick()
    })
  try {
    await then(() => root.render(createElement(ConvexProvider, { client } as Parameters<typeof ConvexProvider>[0], createElement(View))))
    for (let i = 0; i < 200 && Connection.last?.asked.size !== 2; i++) await then(() => {})
    const backend = Connection.last
    await then(() => backend.say({ 'artifacts:list': ['Plan'], 'machines:list': 'one' }))
    expect(drawn).toBe('Plan, one, now')
    const first = [...backend.asked].find(([, path]) => path === 'artifacts:list')![0]
    let told = () => {}
    await then(() => {
      told = listsWait()
    })
    const setAside = backend.changes
    if (heard) await then(() => backend.say({}, [first]))
    await then(listsBack)
    // Something else is said before the backend has looked at the question asked anew
    await then(() => backend.say({ 'machines:list': 'two' }, heard ? [] : [first], setAside))
    expect(drawn).toBe('Plan, two, old')
    // So another press does not set the list aside again before it has come
    const sent = backend.out.length
    let toldAgain = () => {}
    await then(() => {
      toldAgain = listsWait()
    })
    expect(backend.out.slice(sent)).toEqual([])
    await then(() => backend.say({ 'artifacts:list': ['Plan', 'Chess'] }))
    expect(drawn).toBe('Plan,Chess, two, now')
    told()
    toldAgain()
  } finally {
    await act(async () => root.unmount())
    void client.close()
  }
})
