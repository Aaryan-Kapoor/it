// What is changed here of a display or a machine while the same is changed elsewhere: what each
// change says it was made over, that It was given it in the order it was made, and what the person
// is told where It let go of it.
import { TAKES } from '@it/protocol'
import { getFunctionName } from 'convex/server'
import { ConvexError } from 'convex/values'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { giveName, orLetGo, switchedSaid, useLock } from './asked'
import { learnTakes, switchMade } from './lib'

interface Asked {
  fn: string
  args: Record<string, unknown>
  yes: (answer?: unknown) => Promise<void>
  no: (why: Record<string, string | boolean>) => Promise<void>
}
const asked: Asked[] = []
/** The stand-in backend: what it is asked waits until the test answers it. */
const ask = (fn: string, args: Record<string, unknown>) =>
  new Promise((resolve, reject) => {
    asked.push({
      fn,
      args,
      yes: (answer = null) => act(async () => resolve(answer)),
      no: (why) => act(async () => reject(new ConvexError({ code: 'conflict', message: 'No.', ...why }))),
    })
  })
vi.mock('convex/react', () => ({
  useConvex: () => ({ action: (fn: unknown, args: never) => ask(getFunctionName(fn as never), args) }),
  useMutation: (fn: unknown) => (args: never) => ask(getFunctionName(fn as never), args),
}))
const said: string[] = []
vi.mock('./notifications', () => ({ say: (words: string) => void said.push(words), orWaits: (p: Promise<unknown>) => p }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let lock: ReturnType<typeof useLock>
const drawn = async (display: { id: string; name?: string }) => {
  const Row = () => {
    lock = useLock(display)
    return null
  }
  root = createRoot(document.createElement('div'))
  await act(async () => root.render(createElement(Row)))
}
beforeEach(() => {
  asked.length = said.length = 0
  learnTakes([TAKES.changeOver])
})
afterEach(async () => {
  await act(async () => root?.unmount())
  learnTakes([])
})

test('an unlock and a lock say the page they are made over, and where the display was locked or unlocked elsewhere since, that is said and nothing is refused', async () => {
  await drawn({ id: 'd1', name: 'Hall' })
  const off = lock('plan', null)
  expect(asked[0]).toMatchObject({ fn: 'displays:unlock', args: { displayId: 'd1', over: 'plan' } })
  await asked[0]!.no({ meanwhile: true, locked: true })
  expect(await off).toBeNull()
  const on = lock('plan', 'board')
  expect(asked[1]).toMatchObject({ fn: 'displays:lock', args: { displayId: 'd1', artifactId: 'board', over: 'plan' } })
  await asked[1]!.no({ meanwhile: true, locked: false })
  expect(await on).toBeNull()
  expect(said).toEqual([
    '“Hall” was locked to another page on another screen meanwhile, and stays locked to it.',
    '“Hall” was unlocked on another screen meanwhile, and stays unlocked.',
  ])
  // Any other refusal is for the place it was pressed in
  const refused = lock(null, 'board').catch((err) => err.data.message)
  await asked[2]!.no({ message: 'That page has nothing published yet.' })
  expect([await refused, said.length]).toEqual(['That page has nothing published yet.', 2])
})

test('one asked for while an earlier one waits goes once that is answered, made over what came of it', async () => {
  await drawn({ id: 'd2' })
  const first = lock('plan', 'board')
  // Pressed again before It has answered, where the display is still said to be locked to the plan
  const second = lock('plan', null)
  expect(asked.map((a) => a.fn)).toEqual(['displays:lock'])
  await asked[0]!.yes({ revoked: true })
  expect(asked[1]).toMatchObject({ fn: 'displays:unlock', args: { over: 'board' } })
  await asked[1]!.yes()
  expect([await first, await second, said]).toEqual([{ revoked: true }, null, []])
  // One that was refused for something else changed nothing: the next is made over what stood before it
  const third = lock('plan', 'draft').catch(() => 'refused')
  const fourth = lock('plan', 'board')
  await asked[2]!.no({})
  expect(asked[3]!.args).toEqual({ displayId: 'd2', artifactId: 'board', over: 'plan' })
  // And one let go of leaves the next to be let go of too, on the display itself said of this display
  const fifth = lock('plan', null)
  await asked[3]!.no({ meanwhile: true, locked: true })
  expect(asked[4]!.args).toEqual({ displayId: 'd2', over: 'board' })
  await asked[4]!.no({ meanwhile: true, locked: true })
  expect([await third, await fourth, await fifth]).toEqual(['refused', null, null])
  expect(new Set(said)).toEqual(new Set(['This display was locked to another page on another screen meanwhile, and stays locked to it.']))
})

test('a name says the one it is given over, and one given elsewhere since is kept, and that is said with both', async () => {
  const rename = (over: { over?: string }) => ask('displays:rename', { name: ' Hall, typed first ', ...over })
  const given = giveName('display', { id: 'd3', name: 'Hall' }, ' Hall, typed first ', rename)
  expect(asked[0]!.args).toEqual({ name: ' Hall, typed first ', over: 'Hall' })
  await asked[0]!.no({ meanwhile: true })
  await given
  expect(said).toEqual(['“Hall” was named on another screen meanwhile, and keeps that name and not “Hall, typed first”.'])
  // A name another display has is refused where it was typed
  const taken = giveName('machine', { id: 'm1', name: 'Laptop' }, 'Studio', rename).catch((err) => err.data.message)
  await asked[1]!.no({ nameTaken: true })
  expect([await taken, said.length]).toEqual(['Another machine is already called Studio. Pick another name.', 1])
})

test('a switch let go of says how it stands', async () => {
  const pressed = orLetGo(ask('machines:wake', {}), () => switchedSaid('Auto-wake for Codex on “Studio”', false))
  await asked[0]!.no({ meanwhile: true })
  expect([await pressed, said]).toEqual([null, ['Auto-wake for Codex on “Studio” was turned off elsewhere meanwhile, and stays off.']])
})

test('nothing of it is sent to an It that does not name it', async () => {
  learnTakes([])
  await drawn({ id: 'd4' })
  void lock('plan', null)
  void giveName('machine', { id: 'm2', name: 'Laptop' }, 'Studio', (over) => ask('machines:rename', over))
  expect([...asked.map((a) => a.args), switchMade()]).toEqual([{ displayId: 'd4' }, {}, {}])
})
