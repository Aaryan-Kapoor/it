// What a display does when an agent asks it to move what it shows, with a stand-in for the page.
import type { PageAsk, PageSaw } from '@it/protocol'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { type AskPage, closerBy, doAsked, onStage, type Part, partFor, partStyle, readAsked } from './view'

const WINDOW = { width: 1000, height: 500 }
const SAW: PageSaw = { ...WINDOW, scroll: { x: 0, y: 0, width: 1000, height: 2000 }, things: [] }
let off = () => {}
afterEach(() => off())
/** Puts a page in front that finds one box, and says how it was asked and how it stands. */
function stage(answer: (ask: PageAsk) => Awaited<ReturnType<AskPage>>) {
  const at = { asks: [] as PageAsk[], part: null as Part | null, fresh: 0 }
  off = onStage({
    page: 'page1',
    ask: async (ask) => {
      at.asks.push(ask)
      return answer(ask)
    },
    part: () => at.part,
    bring: (part) => {
      at.part = part
    },
    afresh: () => {
      at.fresh++
    },
  })
  return at
}
const finds =
  (box: { x: number; y: number; width: number; height: number }) =>
  (ask: PageAsk): Awaited<ReturnType<AskPage>> => ({
    type: 'it:viewed',
    requestId: 'r',
    ok: true,
    saw: ask.do === 'look' ? SAW : { ...SAW, found: { name: 'Revenue', box } },
  })
const home = vi.fn()

describe('a part of the page brought closer', () => {
  test('fills the frame with the box and a little room, stays inside the frame, and is no zoom where the box is most of it', () => {
    expect(partFor({ x: 400, y: 200, width: 200, height: 100 }, WINDOW)).toEqual({ left: 0.39, top: 0.39, size: 0.22 })
    expect(partFor({ x: 0, y: 0, width: 200, height: 100 }, WINDOW)).toEqual({ left: 0, top: 0, size: 0.22 })
    expect(partFor({ x: 900, y: 450, width: 100, height: 50 }, WINDOW)).toEqual({ left: 0.875, top: 0.875, size: 0.125 })
    expect(partFor({ x: 0, y: 0, width: 950, height: 100 }, WINDOW)).toBeNull()
    expect(partStyle({ left: 0.39, top: 0.1, size: 0.25 })).toEqual({ '--view-scale': '4', '--view-left': '-39%', '--view-top': '-10%' })
  })
  test('closer and further keep the middle, and further than the whole page is the whole page', () => {
    expect(closerBy(null, 2)).toEqual({ left: 0.25, top: 0.25, size: 0.5 })
    expect(closerBy({ left: 0.25, top: 0.25, size: 0.5 }, 2)).toEqual({ left: 0.375, top: 0.375, size: 0.25 })
    expect(closerBy({ left: 0.25, top: 0.25, size: 0.5 }, 0.5)).toBeNull()
  })
})

describe('what a display does when it is asked', () => {
  test('zoom finds the thing, brings it closer and says where it stands', async () => {
    const at = stage(finds({ x: 400, y: 200, width: 200, height: 100 }))
    const said = await doAsked({ does: 'zoom', target: 'revenue' }, 'page1', home)
    expect(at.asks.at(-1)).toEqual({ do: 'find', target: 'revenue', whole: true })
    expect(at.part).toEqual({ left: 0.39, top: 0.39, size: 0.22 })
    expect(said).toMatchObject({
      ok: true,
      shows: 'page1',
      answer: { found: 'Revenue', zoom: { scale: 4.5455, area: { x: 390, y: 195, width: 220, height: 110 } } },
    })
    expect((await doAsked({ does: 'reset' }, null, home)).answer).toMatchObject({ zoom: { scale: 1 } })
    expect(at.part).toBeNull()
  })
  test('pointing at something outside the part that is closer moves the part to it', async () => {
    const at = stage(finds({ x: 800, y: 100, width: 50, height: 20 }))
    at.part = { left: 0, top: 0, size: 0.4 }
    await doAsked({ does: 'point', target: 'Approve' }, null, home)
    expect(at.part).toEqual({ left: 0.6, top: 0.02, size: 0.4 })
  })
  test('a thing that is not there leaves the display as it was', async () => {
    const at = stage((ask) => (ask.do === 'look' ? finds(WINDOW as never)(ask) : { type: 'it:viewed', requestId: 'r', ok: false, why: 'not_found' }))
    at.part = { left: 0, top: 0, size: 0.4 }
    expect(await doAsked({ does: 'zoom', target: 'nothing' }, null, home)).toEqual({ ok: false, answer: { why: 'not_found' }, shows: 'page1' })
    expect(at.part).toEqual({ left: 0, top: 0, size: 0.4 })
  })
  test('a page that was asked for and does not come is said not to answer, and one named is waited for', async () => {
    stage(finds({ x: 0, y: 0, width: 10, height: 10 }))
    expect(await doAsked({ does: 'look' }, 'another', home, 10)).toEqual({ ok: false, answer: { why: 'no_answer' }, shows: 'page1' })
    off()
    setTimeout(() => stage(finds({ x: 0, y: 0, width: 10, height: 10 })), 150)
    expect((await doAsked({ does: 'look' }, 'page1', home, 5000)).ok).toBe(true)
  })
  test('with no page in front a look says so, and home goes to the pages', async () => {
    expect(await doAsked({ does: 'look' }, null, home)).toEqual({ ok: true, answer: { showing: 'pages' } })
    expect(await doAsked({ does: 'zoom' }, null, home)).toEqual({ ok: false, answer: { why: 'no_page' } })
    await doAsked({ does: 'home' }, null, home)
    expect(home).toHaveBeenCalledOnce()
  })
  test('an asking of a later It that this site does not know is nothing', () => {
    expect(readAsked('{"does":"spin"}')).toBeNull()
    expect(readAsked('{"does":"scroll","to":"sideways"}')).toBeNull()
    expect(readAsked('not json')).toBeNull()
    expect(readAsked('{"does":"look"}')).toEqual({ does: 'look' })
  })
})
