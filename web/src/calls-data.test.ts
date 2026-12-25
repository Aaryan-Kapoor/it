// The calls that are open, as the pill counts them: the order of the queue, what Later does to
// it, which call comes next, where the arrows stop, how tall the window is, which small pages it
// frames at once, and what the bar of an opened page says of the others.
import { CALL_FRAME } from '@it/protocol'
import { beforeEach, describe, expect, test } from 'vitest'
import {
  FRAMED_AT_ONCE,
  framedOf,
  hrefOf,
  keepLater,
  LATER_KEPT,
  laterKept,
  mostRoom,
  needSaid,
  nextUp,
  type OpenCall,
  othersNeed,
  putOff,
  queued,
  roomFor,
  stepped,
  tallestOf,
} from './calls-data'

const call = (id: string, at: number, over: Partial<OpenCall> = {}): OpenCall => ({
  id,
  at,
  sentence: `The sentence of ${id}.`,
  framed: true,
  name: `Page ${id}`,
  page: { slug: id, title: `Page ${id}` },
  workspace: null,
  ...over,
})
const ids = (calls: readonly OpenCall[]) => calls.map((c) => c.id)

beforeEach(() => localStorage.clear())

describe('the order of the queue', () => {
  test('the call that has waited longest is first, whatever order they are given in', () => {
    expect(ids(queued([call('b', 200), call('c', 300), call('a', 100)], []))).toEqual(['a', 'b', 'c'])
  })

  test('two that came in the same moment keep one order', () => {
    expect(ids(queued([call('z', 100), call('y', 100)], []))).toEqual(['y', 'z'])
    expect(ids(queued([call('y', 100), call('z', 100)], []))).toEqual(['y', 'z'])
  })

  test('the ones put off with Later go last, in the order they were put off', () => {
    const open = [call('a', 100), call('b', 200), call('c', 300), call('d', 400)]
    expect(ids(queued(open, ['c', 'a']))).toEqual(['b', 'd', 'c', 'a'])
  })

  test('putting one off puts it behind the ones put off before it, and forgets the ones that are open no more', () => {
    const open = [call('a', 100), call('b', 200)]
    expect(putOff([], 'a', open)).toEqual(['a'])
    expect(putOff(['a'], 'b', open)).toEqual(['a', 'b'])
    // Put off again, it goes to the back again
    expect(putOff(['a', 'b'], 'a', open)).toEqual(['b', 'a'])
    expect(putOff(['gone', 'a'], 'b', open)).toEqual(['a', 'b'])
  })

  test('what was put off is kept in this browser, and a browser that kept something else is taken to have put nothing off', () => {
    expect(laterKept()).toEqual([])
    keepLater(['a', 'b'])
    expect(JSON.parse(localStorage.getItem(LATER_KEPT)!)).toEqual(['a', 'b'])
    expect(laterKept()).toEqual(['a', 'b'])
    keepLater([])
    expect(localStorage.getItem(LATER_KEPT)).toBeNull()
    localStorage.setItem(LATER_KEPT, '{"not":"a list"}')
    expect(laterKept()).toEqual([])
    localStorage.setItem(LATER_KEPT, 'not json')
    expect(laterKept()).toEqual([])
  })
})

describe('which call comes next', () => {
  const open = [call('a', 100), call('b', 200), call('c', 300)]

  const [a, b, c] = open as [OpenCall, OpenCall, OpenCall]

  test('it is the one after the call that went, in the queue still or not, and from the end the first', () => {
    expect(nextUp(queued(open, []), [], a)?.id).toBe('b')
    expect(nextUp(queued(open, []), [], b)?.id).toBe('c')
    expect(nextUp(queued([a, c], []), [], b)?.id).toBe('c')
    expect(nextUp(queued(open, []), [], c)?.id).toBe('a')
  })

  test('it is never one that was put off, and after one of those it is the first', () => {
    expect(nextUp(queued(open, ['a']), ['a'], b)?.id).toBe('c')
    expect(nextUp(queued(open, ['c']), ['c'], b)?.id).toBe('a')
    expect(nextUp(queued(open, ['b']), ['b'], b)?.id).toBe('a')
  })

  test('there is none once every other call was put off', () => {
    expect(nextUp(queued(open, ['a', 'b']), ['a', 'b'], c)).toBeNull()
    expect(nextUp(queued(open, ['a', 'b', 'c']), ['a', 'b', 'c'], c)).toBeNull()
    expect(nextUp([], [], a)).toBeNull()
  })

  test('the arrows go one step, and stop at either end', () => {
    const queue = queued(open, [])
    expect(stepped(queue, 'a', 1)?.id).toBe('b')
    expect(stepped(queue, 'b', -1)?.id).toBe('a')
    expect(stepped(queue, 'a', -1)).toBeNull()
    expect(stepped(queue, 'c', 1)).toBeNull()
    expect(stepped(queue, 'gone', 1)).toBeNull()
  })
})

describe('how tall the window is', () => {
  test('a small page is given at most 62% of the view, less where the view is short, and never more than a call’s frame may be', () => {
    expect(mostRoom(900)).toBe(558)
    expect(mostRoom(844)).toBe(523)
    // A short view leaves room for the bar above and the window’s own head
    expect(mostRoom(400)).toBe(210)
    expect(mostRoom(200)).toBe(CALL_FRAME.minHeight)
    expect(mostRoom(2000)).toBe(CALL_FRAME.maxHeight)
  })

  test('it is as tall as its tallest call', () => {
    expect(tallestOf([120, 313, 240])).toBe(313)
    expect(roomFor(tallestOf([120, 313, 240]), 900)).toBe(313)
  })

  test('it never shrinks while it is open, though its tallest call has gone', () => {
    const held = tallestOf([120, 313, 240])
    expect(tallestOf([120, 240], held)).toBe(313)
    expect(tallestOf([], held)).toBe(313)
    expect(tallestOf([400], held)).toBe(400)
  })

  test('a call taller than the view has room for is held to that room', () => {
    expect(roomFor(tallestOf([600]), 900)).toBe(558)
    expect(roomFor(tallestOf([600]), 720)).toBe(446)
  })

  test('before any call has said how tall it is, it is as short as a call’s frame may be, and what is no height is not counted', () => {
    expect(tallestOf([])).toBe(CALL_FRAME.minHeight)
    expect(tallestOf([Number.NaN, Number.POSITIVE_INFINITY, -4])).toBe(CALL_FRAME.minHeight)
    expect(roomFor(0, 900)).toBe(CALL_FRAME.minHeight)
  })
})

describe('the small pages the window frames at once', () => {
  const many = Array.from({ length: 12 }, (_, i) => call(`c${i}`, i))

  test('the first of the queue, up to so many, each once', () => {
    expect(framedOf(many, 'c0', [])).toEqual(ids(many).slice(0, FRAMED_AT_ONCE))
    expect(framedOf(many.slice(0, 3), 'c0', [])).toEqual(['c0', 'c1', 'c2'])
  })

  test('a call that is its sentence alone is not framed', () => {
    const queue = [call('a', 1), call('s', 2, { framed: false }), call('b', 3)]
    expect(framedOf(queue, 's', [])).toEqual(['a', 'b'])
  })

  test('one framed already keeps its place when the queue changes, since a frame that is moved is loaded again', () => {
    const queue = [call('a', 1), call('b', 2), call('c', 3)]
    const before = framedOf(queue, 'a', [])
    // Put off, the first goes last in the queue, and stays where it was framed
    expect(framedOf(queued(queue, ['a']), 'b', before)).toEqual(['a', 'b', 'c'])
    // A new call is framed after the ones there
    expect(framedOf([...queue, call('d', 4)], 'a', before)).toEqual(['a', 'b', 'c', 'd'])
  })

  test('a call beyond the first is framed when it comes into view, in place of the one framed longest ago, and one that ended is framed no more', () => {
    const before = framedOf(many, 'c0', [])
    expect(framedOf(many, 'c10', before)).toEqual([...before.slice(1), 'c10'])
    expect(framedOf(many.slice(1), 'c1', before)).toEqual([...before.slice(1), 'c8'])
  })

  test('going through calls one after another frames no more than so many at any time, the one in view among them, and moves none of the rest', () => {
    const queue = Array.from({ length: 200 }, (_, i) => call(`c${i}`, i))
    let framed: string[] = []
    for (const at of [...ids(queue), ...ids(queue).reverse()]) {
      const next = framedOf(queue, at, framed)
      expect(next.length).toBeLessThanOrEqual(FRAMED_AT_ONCE)
      expect(next).toContain(at)
      // Those kept are in the order they were framed in, so that none of their frames is moved and loaded again
      const kept = next.filter((id) => framed.includes(id))
      expect(kept).toEqual(framed.filter((id) => kept.includes(id)))
      framed = next
    }
  })

  test('the call that was just answered is kept in its frame while Sent is said, beside the one in view', () => {
    const queue = Array.from({ length: 20 }, (_, i) => call(`c${i}`, i))
    const before = framedOf(queue, 'c0', [])
    // c0 was answered and is no longer open, and c12 comes into view
    const next = framedOf(queue.slice(1), 'c12', before, 'c0')
    expect(next).toHaveLength(FRAMED_AT_ONCE)
    expect(next).toContain('c0')
    expect(next).toContain('c12')
  })

  test('the one that was answered stays framed while the head says Sent, though it is open no more', () => {
    const queue = [call('a', 1), call('b', 2)]
    expect(framedOf([queue[1]!], 'a', ['a', 'b'], 'a')).toEqual(['a', 'b'])
    expect(framedOf([queue[1]!], 'b', ['a', 'b'])).toEqual(['b'])
  })
})

describe('what is said of the calls', () => {
  test('the count says how many need the person', () => {
    expect(needSaid(1)).toBe('1 needs you')
    expect(needSaid(2)).toBe('2 need you')
    expect(needSaid(12)).toBe('12 need you')
  })

  test('a call is opened at its workspace where it is one’s, and else at its page', () => {
    expect(hrefOf(call('a', 1))).toBe('/p/a')
    expect(hrefOf(call('a', 1, { workspace: 'wkey' }))).toBe('/w/wkey')
    expect(hrefOf(call('a', 1, { workspace: 'wkey', page: null }))).toBe('/w/wkey')
  })

  test('the bar of a page with no call says how many pages need the person, and leads to the one that has waited longest', () => {
    const open = [call('b', 200), call('a', 100)]
    const said = othersNeed(open, (c) => c.page?.slug === 'here')
    expect(said).toMatchObject({ said: '2 need you', n: 2 })
    expect(said!.first.id).toBe('a')
    expect(othersNeed([call('a', 100)], (c) => c.page?.slug === 'here')!.said).toBe('1 needs you')
  })

  test('the bar of a page that has a call itself says how many more do, and does not count its own', () => {
    const open = [call('here', 50), call('a', 100), call('b', 200)]
    const mine = (c: OpenCall) => c.page?.slug === 'here'
    expect(othersNeed(open, mine)).toMatchObject({ said: '2 more need you', n: 2 })
    expect(othersNeed(open.slice(0, 2), mine)).toMatchObject({ said: '1 more needs you', n: 1 })
  })

  test('a workspace’s view counts the call of a page its conversation made and it does not show among the others, and leads to that page itself', () => {
    const open = [call('face', 300, { workspace: 'wkey' }), call('older', 100)]
    const said = othersNeed(open, (c) => c.workspace === 'wkey')
    expect(said).toMatchObject({ said: '1 more needs you', n: 1 })
    expect(hrefOf(said!.first)).toBe('/p/older')
  })

  test('it says nothing where no other page needs the person', () => {
    expect(othersNeed([], () => false)).toBeNull()
    expect(othersNeed([call('here', 50)], (c) => c.page?.slug === 'here')).toBeNull()
  })

  test('it leads past the ones that were put off', () => {
    const open = [call('a', 100), call('b', 200)]
    expect(othersNeed(open, () => false, ['a'])!.first.id).toBe('b')
  })
})
