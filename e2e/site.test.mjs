// What is kept of a browser's console in a run (e2e/site.mjs), and what is looked for in it
// first. On a healthy run nothing a page or the site writes there holds a credential, so
// nothing else would show if the looking were done only after the credential had been taken out.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

const dir = mkdtempSync(path.join(os.tmpdir(), 'it-site-test-'))
// Each of these is put together here, so that this file does not itself hold what the checks look for
const showing = `http://localhost:20001/s/${'s'.repeat(43)}/v/1/index.html`
const session = ['eyJ', '.eyJ', '.'].map((start, i) => start + 'abc'[i].repeat(24)).join('')
const noted = 'c0ffee'.repeat(8)
let site
let lib

beforeAll(async () => {
  // What this test notes is noted where no later check of a real run reads it
  process.env.IT_E2E_INVENTORY = path.join(dir, 'holds.jsonl')
  writeFileSync(process.env.IT_E2E_INVENTORY, '')
  lib = await import('./lib.mjs')
  site = await import('./site.mjs')
})
afterAll(() => {
  delete process.env.IT_E2E_INVENTORY
  rmSync(dir, { recursive: true, force: true })
})

describe('what a text holds that nothing written down may hold', () => {
  test('is nothing, for a text that holds nothing of the kind', () => {
    expect(site.heldIn('Failed to load resource: the server responded with a status of 404 (Not Found)')).toEqual([])
    expect(site.heldIn('[CONVEX Q(artifacts:get)] [Request ID: 2b3060ea99cea18f] Server Error')).toEqual([])
  })

  test('is each kind of credential in it, by its shape or because the run noted it, and never the credential', () => {
    lib.noteSecret('a connector’s token', noted)
    const held = site.heldIn(`at ${showing} with ${session} and ${noted}`)
    expect(held).toHaveLength(3)
    expect(held).toEqual(expect.arrayContaining([expect.stringMatching(/showing/), expect.stringMatching(/token/)]))
    // A credential the run noted is named by its kind alone, without the number that tells it from the others it noted
    expect(held).toContain('a connector’s token')
    for (const secret of ['s'.repeat(43), session, noted]) expect(JSON.stringify(held)).not.toContain(secret)
  })

  test('takes no words in brackets that the text itself had for a credential', () => {
    expect(site.heldIn('[CONVEX M(displays:register)] [Request ID: 2379f5b6acc30e69] Server Error')).toEqual([])
  })
})

describe('one thing a browser’s console was given', () => {
  test('that a page or the site wrote, and that names the address a page is shown at, is a leak, and what is kept of it does not hold the address', () => {
    const line = site.consoleLine({ type: 'log', text: showing, own: false })
    expect(line.leaked).toEqual([expect.stringMatching(/showing/)])
    expect(line.kept).toMatch(/^log: /)
    expect(line.kept).not.toContain('s'.repeat(43))
  })

  test('that the browser said by itself, naming a frame by the address its page is shown at, is no leak, and what is kept of it does not hold the address either', () => {
    const text = `Unsafe attempt to initiate navigation for frame with URL 'http://localhost:20000/p/plan' from frame with URL '${showing}'.`
    const line = site.consoleLine({ type: 'error', text, own: true })
    expect(line.leaked).toEqual([])
    expect(line.kept).toBe(
      "error: Unsafe attempt to initiate navigation for frame with URL 'http://localhost:20000/p/plan' from frame with URL 'http://localhost:20001/s/[a showing’s address]/v/1/index.html'.",
    )
  })

  test('that the browser said by itself and that holds any other credential is a leak all the same', () => {
    const line = site.consoleLine({ type: 'error', text: `Failed to load ${showing}?token=${session}`, own: true })
    expect(line.leaked).toEqual([expect.stringMatching(/token/)])
    for (const secret of ['s'.repeat(43), session]) expect(line.kept).not.toContain(secret)
  })

  test('that holds nothing of the kind is kept as it was written', () => {
    expect(site.consoleLine({ type: 'warning', text: 'a page said something of its own', own: false })).toEqual({
      kept: 'warning: a page said something of its own',
      leaked: [],
    })
  })
})

describe('what a run foresees of its browsers', () => {
  const REFUSED = 'Failed to load resource: the server responded with a status of 401 (Unauthorized)'
  const REDEEM = 'http://localhost:20000/session/redeem'
  /** A browser as `launch` gives one, as far as its problems go, and something it says by itself now. */
  const browser = () => ({ problems: [] })
  const says = (words, more = {}) => ({ at: Date.now(), says: words, own: true, of: '', ...more })

  test('what a browser says by itself is its own error unless it was foreseen of that browser, at that time, in those words, about that address', () => {
    const { foresee, heldToAccount } = site.expectations()
    const [one, two] = [browser(), browser()]
    const before = says(REFUSED, { of: REDEEM, at: Date.now() - 60_000 })
    const over = foresee(one, { says: site.refusedWith(401), of: site.exactly(REDEEM), because: 'a wrong code was typed' })
    one.problems.push(says(REFUSED, { of: REDEEM }))
    expect(heldToAccount([one, two])).toEqual({ own: [], neverSaid: [] })
    // The same words about another address, in another browser, with another status, before it was foreseen, and long after it was over
    one.problems.push(says(REFUSED, { of: 'http://localhost:20000/assets/site.js' }))
    two.problems.push(says(REFUSED, { of: REDEEM }))
    one.problems.push(says(REFUSED.replace('401 (Unauthorized)', '404 (Not Found)'), { of: REDEEM }))
    one.problems.push(before)
    over()
    one.problems.push(says(REFUSED, { of: REDEEM, at: Date.now() + 3001 }))
    const { own, neverSaid } = heldToAccount([one, two])
    // Each thing once: the one said before it was foreseen and the one said long after are the same words about the same address
    expect(own).toEqual([
      `browser 1 said: ${REFUSED} (asked of http://localhost:20000/assets/site.js)`,
      `browser 1 said: ${REFUSED.replace('401 (Unauthorized)', '404 (Not Found)')} (asked of ${REDEEM})`,
      `browser 1 said: ${REFUSED} (asked of ${REDEEM}), 2 times`,
      `browser 2 said: ${REFUSED} (asked of ${REDEEM})`,
    ])
    expect(neverSaid).toEqual([])
  })

  test('what is said a moment after what provoked it was over is foreseen still, and what is said long after is not', () => {
    const { foresee, heldToAccount } = site.expectations()
    const one = browser()
    foresee(one, { says: site.refusedWith(401), of: site.exactly(REDEEM), times: 2, because: 'two wrong codes were typed' })()
    one.problems.push(says(REFUSED, { of: REDEEM, at: Date.now() + 1000 }), says(REFUSED, { of: REDEEM, at: Date.now() + 3500 }))
    expect(heldToAccount([one])).toEqual({ own: [`browser 1 said: ${REFUSED} (asked of ${REDEEM})`], neverSaid: [] })
  })

  test('that something was sent as a connection closed is foreseen while the service is closed, and is an error at any other time', () => {
    const { during, heldToAccount } = site.expectations()
    const one = browser()
    const SENT = 'WebSocket is already in CLOSING or CLOSED state.'
    one.problems.push(says(SENT, { at: Date.now() - 60_000 }))
    during(one, [{ says: site.SENT_AS_IT_CLOSED, may: true, times: 3, because: 'the service was stopped' }])()
    one.problems.push(says(SENT), says(SENT, { at: Date.now() + 60_000 }))
    expect(heldToAccount([one])).toEqual({ own: [`browser 1 said: ${SENT}, 2 times`], neverSaid: [] })
  })

  describe('something sent as the backend closed the connection by itself', () => {
    const SENT = 'WebSocket is already in CLOSING or CLOSED state.'
    /** What a script wrote with `console.log`, kept as `launch` keeps it. */
    const wrote = (text) => site.saidLine('log', site.consoleLine({ type: 'log', text, own: false }))
    const CLOSED = 'WebSocket closed with code 1013: OptimisticConcurrencyControlFailure'
    /** A browser in which a tab said so `sent` times, with what the client wrote before and since it was foreseen, and whether the tab came back. */
    const tried = async ({ before = [], since = [], sent = 1, back = true }) => {
      const { during, heldToAccount } = site.expectations()
      const tab = {}
      const one = { ...browser(), said: before.map(wrote) }
      const over = during(one, [site.sentAsBackendClosed(one, 'many tabs reported themselves at once')])
      for (let n = 0; n < sent; n++) one.problems.push({ ...says(SENT), tab })
      one.said.push(...since.map(wrote))
      const notBack = await over.backAgain(async () => back, { ms: 5, every: 1, steady: 0 })
      return { notBack, own: heldToAccount([one]).own }
    }

    test('is foreseen for a closing the client wrote of, in a tab that came back', async () => {
      expect(await tried({ since: [CLOSED] })).toEqual({ notBack: 0, own: [] })
      expect(await tried({ since: [CLOSED, CLOSED], sent: 6 })).toEqual({ notBack: 0, own: [] })
    })

    test('is an error of its own with no such closing, with one from before, and with one of another kind', async () => {
      const own = [`browser 1 said: ${SENT}`]
      expect((await tried({})).own).toEqual(own)
      expect((await tried({ before: [CLOSED] })).own).toEqual(own)
      expect((await tried({ since: ['WebSocket closed with code 1006'] })).own).toEqual(own)
    })

    test('is an error of its own said oftener than the closings account for, and in a tab that did not come back', async () => {
      expect((await tried({ since: [CLOSED], sent: 4 })).own).toEqual([`browser 1 said: ${SENT}`])
      expect(await tried({ since: [CLOSED], back: false })).toEqual({
        notBack: 1,
        own: [`browser 1 said: ${SENT}, and the tab was not seen to come back from it`],
      })
    })
  })

  describe('a page asked for as the backend closed the connection by itself', () => {
    const SITE = 'http://localhost:20000'
    const of = `${SITE}/assets/site.js`
    const lost = (call) => `[CONVEX A(${call})] Connection lost while action was in flight`
    const LOST = lost('mounts:openPage')
    const anError = (words) => `browser 1 had a script write or throw: ${words} (asked of ${of})`
    /** A browser in which a script wrote each of `errors` while so many closings were written of, before and since it was foreseen, and whether its tab came back. */
    const tried = async ({ before = 0, since = 1, errors = [LOST], back = true, own = false, from = of }) => {
      const { during, heldToAccount } = site.expectations()
      const closings = (n) => Array.from({ length: n }, () => site.saidLine('log', { kept: 'log: WebSocket closed with code 1013: Busy' }))
      const one = { ...browser(), said: closings(before) }
      const over = during(one, [site.openingLostAsBackendClosed(one, SITE, 'many tabs opened a page at once')])
      const tab = {}
      for (const words of errors) one.problems.push({ ...says(words), own, of: from, tab })
      one.said.push(...closings(since))
      await over.backAgain(async () => back, { ms: 5, every: 1, steady: 0 })
      return heldToAccount([one]).own
    }

    test('is foreseen as often as the client wrote of a closing, in a tab that came back', async () => {
      expect(await tried({})).toEqual([])
      expect(await tried({ since: 2, errors: [LOST, LOST] })).toEqual([])
    })

    test('is an error with no closing, with one from before alone, and said oftener than the closings', async () => {
      expect(await tried({ since: 0 })).toEqual([anError(LOST)])
      expect(await tried({ before: 1, since: 0 })).toEqual([anError(LOST)])
      expect(await tried({ errors: [LOST, LOST] })).toEqual([anError(LOST)])
    })

    test('is an error in a tab that did not come back', async () => {
      expect(await tried({ back: false })).toEqual([`${anError(LOST)}, and the tab was not seen to come back from it`])
    })

    test('is an error of any other call, with other words, from another address, and said by the browser itself', async () => {
      const others = [lost('files:prepare'), lost('mounts:openPages'), '[CONVEX A(mounts:openPage)] Server Error', `${LOST} again`]
      expect(await tried({ since: 9, errors: others })).toEqual(others.map(anError))
      expect(await tried({ from: 'http://localhost:20001/assets/site.js' })).toHaveLength(1)
      expect(await tried({ own: true })).toEqual([`browser 1 said: ${LOST} (asked of ${of})`])
    })
  })

  test('an error a script wrote or threw is an error of the browser’s own whatever was foreseen', () => {
    const { foresee, heldToAccount } = site.expectations()
    const one = browser()
    foresee(one, { says: /./, may: true, because: 'anything at all' })
    one.problems.push({ ...says('ConvexError: something was refused'), own: false })
    expect(heldToAccount([one]).own).toEqual(['browser 1 had a script write or throw: ConvexError: something was refused'])
  })

  describe('words a script of the site writes', () => {
    const SITE = 'http://localhost:20000/assets/index.js'
    const ID = '0f603d262c1f6614'
    const timedOut = `Error: [CONVEX Q(notifications:list)] [Request ID: ${ID}] Server Error Called by client`
    /** What the backend's own record says of the run of that query under that request id. */
    const ranOutOfTime = { ran: 'notifications:list', requestId: ID, error: 'Function execution timed out (maximum duration: 1s)' }
    /** A tab of the browser, by which it is told apart from its other tabs. */
    const TAB = { tab: 1 }
    /** The words as a script in that tab wrote them, and the excuse a run makes for them while the backend is busy. */
    const written = (words, more = {}) => ({ ...says(words, { of: SITE, ...more }), own: false, tab: TAB, ...more })
    const busy = (times, failed = [ranOutOfTime]) =>
      site.notificationsRanOutOfTime('http://localhost:20000', { times, because: 'the backend was busy', failed })
    /** Every tab that said what was foreseen is seen back at once, and at the first look. */
    const back = (over) => over.backAgain(async () => true, { every: 1, steady: 0 })
    // The clock stands still here, so that a moment is before or after another by what the
    // test gives it alone, and never by how long the machine took between two statements
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] })
    })
    afterEach(() => {
      vi.useRealTimers()
    })

    test('are excused where they are foreseen as a script’s, the backend ran out of time on that very call, and the tab came back, no oftener than was foreseen, and how often is told', async () => {
      const { during, heldToAccount } = site.expectations()
      const one = browser()
      const over = during(one, [busy(2)])
      one.problems.push(written(timedOut), written(timedOut), written(timedOut))
      expect(await back(over)).toBe(0)
      over()
      expect(heldToAccount([one]).own).toEqual([`browser 1 had a script write or throw: ${timedOut} (asked of ${SITE})`])
      expect(over.times()).toEqual([{ because: 'the backend was busy', said: 2 }])
    })

    // Each of these is said while most of what was foreseen is still unsaid, and in a tab that
    // came back, so that it is not for want of allowance or of coming back that it is an error of the browser's own
    test.each([
      ['the browser saying the same words by itself', () => says(timedOut, { of: SITE }), 'said'],
      ['other words of a script’s', () => written(timedOut.replace('notifications:list', 'pages:list')), 'had a script write or throw'],
      ['the same words about another address', () => written(timedOut, { of: 'http://localhost:20001/app.js' }), 'had a script write or throw'],
      ['the same words before they were foreseen', () => written(timedOut, { at: Date.now() - 60_000 }), 'had a script write or throw'],
      ['the same words a millisecond after they stopped being foreseen', () => written(timedOut, { at: Date.now() + 3001 }), 'had a script write or throw'],
      ['the same words in another browser', () => written(timedOut), 'had a script write or throw', 2],
    ])('do not excuse %s', async (_what, problem, how, inBrowser = 1) => {
      const { during, heldToAccount } = site.expectations()
      const [one, two] = [browser(), browser()]
      const over = during(one, [busy(5)])
      one.problems.push(written(timedOut))
      const other = problem()
      ;[one, two][inBrowser - 1].problems.push(other)
      await back(over)
      over()
      expect(heldToAccount([one, two]).own).toEqual([`browser ${inBrowser} ${how}: ${other.says} (asked of ${other.of})`])
      expect(over.times()).toEqual([{ because: 'the backend was busy', said: 1 }])
    })

    // The client's words say only that the server failed. What makes it the chance this excuse
    // is for is the backend's own record that it ran out of time on that very call
    test.each([
      ['the backend’s record holds nothing', []],
      ['the backend failed another call for want of time', [{ ...ranOutOfTime, requestId: 'aaaaaaaaaaaaaaaa' }]],
      ['the backend failed that call for another reason', [{ ...ranOutOfTime, error: 'Uncaught Error: something broke' }]],
      ['the backend ran out of time on another function under that id', [{ ...ranOutOfTime, ran: 'pages:list' }]],
    ])('are not excused where %s', async (_what, failed) => {
      const { during, heldToAccount } = site.expectations()
      const one = browser()
      const over = during(one, [busy(5, failed)])
      one.problems.push(written(timedOut))
      await back(over)
      over()
      expect(heldToAccount([one]).own).toEqual([`browser 1 had a script write or throw: ${timedOut} (asked of ${SITE})`])
      expect(over.times()).toEqual([{ because: 'the backend was busy', said: 0 }])
    })

    test('are not excused where they name no request, whatever the backend ran out of time on', async () => {
      const { during, heldToAccount } = site.expectations()
      const one = browser()
      const over = during(one, [busy(5)])
      const unnamed = timedOut.replace(` [Request ID: ${ID}]`, '')
      one.problems.push(written(`${unnamed} ${ID}`))
      await back(over)
      over()
      expect(heldToAccount([one]).own).toHaveLength(1)
    })

    test('are not excused in a tab that is not seen to come back from them, and the run is told how many tabs did not', async () => {
      const { during, heldToAccount } = site.expectations()
      const one = browser()
      const over = during(one, [busy(5)])
      one.problems.push(written(timedOut))
      expect(await over.backAgain(async () => false, { ms: 20, every: 1, steady: 0 })).toBe(1)
      over()
      expect(heldToAccount([one]).own).toEqual([
        `browser 1 had a script write or throw: ${timedOut} (asked of ${SITE}), and the tab was not seen to come back from it`,
      ])
    })

    test('are not excused in a tab that was never looked at, or that says them again after it was seen back', async () => {
      const { during, heldToAccount } = site.expectations()
      const one = browser()
      const over = during(one, [busy(5)])
      one.problems.push(written(timedOut))
      await back(over)
      one.problems.push(written(timedOut, { at: Date.now() + 1 }), written(timedOut, { tab: { tab: 2 } }))
      over()
      expect(heldToAccount([one]).own).toEqual([
        `browser 1 had a script write or throw: ${timedOut} (asked of ${SITE}), and the tab was not seen to come back from it, 2 times`,
      ])
      expect(over.times()).toEqual([{ because: 'the backend was busy', said: 1 }])
    })

    test('a tab is seen back only where it looks so twice, the second time after a while', async () => {
      const { during } = site.expectations()
      const one = browser()
      const over = during(one, [busy(5)])
      one.problems.push(written(timedOut))
      // Back at one look and gone at the next, as a tab is between the error and the screen that says so
      const looks = [true, false, false, false]
      expect(await over.backAgain(async () => looks.shift() ?? false, { ms: 20, every: 1, steady: 1 })).toBe(1)
    })

    // The run reads the backend's record all the while, and on a slow machine the record of a
    // timeout can come in after the tab that wrote of it was looked at. Which tabs are watched is
    // chosen by what the browser said alone, and the record is held to only when the run is done
    test('are excused where the backend’s record of them was read only after the tab was seen back', async () => {
      const { during, heldToAccount } = site.expectations()
      const one = browser()
      const failed = []
      const over = during(one, [busy(5, failed)])
      one.problems.push(written(timedOut))
      const looked = []
      const seen = async (tab) => {
        looked.push(tab)
        return true
      }
      expect(await over.backAgain(seen, { every: 1, steady: 0 })).toBe(0)
      expect(looked).toContain(TAB)
      failed.push(ranOutOfTime)
      over()
      expect(heldToAccount([one]).own).toEqual([])
      expect(over.times()).toEqual([{ because: 'the backend was busy', said: 1 }])
    })

    test('are watched for in a tab that says them while other tabs are being watched', async () => {
      const { during, heldToAccount } = site.expectations()
      const one = browser()
      const over = during(one, [busy(5)])
      one.problems.push(written(timedOut))
      const TWO = { tab: 2 }
      const looked = []
      const seen = async (tab) => {
        // The second tab writes the same while the first is being looked at
        if (tab === TAB && looked.length === 0) one.problems.push(written(timedOut, { tab: TWO }))
        looked.push(tab)
        return true
      }
      expect(await over.backAgain(seen, { every: 1, steady: 0 })).toBe(0)
      expect(looked).toContain(TWO)
      over()
      expect(heldToAccount([one]).own).toEqual([])
      expect(over.times()).toEqual([{ because: 'the backend was busy', said: 2 }])
    })

    test('are excused still at the last millisecond the stretch is foreseen for', async () => {
      const { during, heldToAccount } = site.expectations()
      const one = browser()
      const over = during(one, [busy(5)])
      one.problems.push(written(timedOut, { at: Date.now() + 3000 }))
      over()
      // The tab is looked at once the stretch is over, a moment late as a browser may speak, which the clock standing still gives here
      vi.setSystemTime(Date.now() + 3000)
      await back(over)
      expect(heldToAccount([one]).own).toEqual([])
      expect(over.times()).toEqual([{ because: 'the backend was busy', said: 1 }])
    })
  })

  test('an error a script wrote is excused only where it was foreseen as written, in those words, and only as often as it was provoked', () => {
    const { foresee, heldToAccount } = site.expectations()
    const one = browser()
    const LOST = '[CONVEX A(pictures:still)] Connection lost while action was in flight'
    let provoked = 0
    foresee(one, {
      says: /^\[CONVEX A\(pictures:still\)\] Connection lost/,
      written: true,
      may: true,
      times: () => provoked,
      because: 'a connection was made silent',
    })
    one.problems.push({ ...says(LOST), own: false })
    // Provoked by nothing the run saw: not excused
    expect(heldToAccount([one]).own).toEqual([`browser 1 had a script write or throw: ${LOST}`])
    provoked = 1
    expect(heldToAccount([one]).own).toEqual([])
    // Said again, more often than provoked; other words a script wrote; and the same words said by the browser itself
    one.problems.push({ ...says(LOST), own: false })
    one.problems.push({ ...says('[CONVEX A(files:prepare)] Connection lost while action was in flight'), own: false })
    one.problems.push(says(LOST))
    expect(heldToAccount([one]).own).toEqual([
      `browser 1 had a script write or throw: ${LOST}`,
      'browser 1 had a script write or throw: [CONVEX A(files:prepare)] Connection lost while action was in flight',
      `browser 1 said: ${LOST}`,
    ])
  })

  test('what was foreseen for sure and never said is told of by what was to provoke it, and what a browser only may say is not', () => {
    const { foresee, heldToAccount } = site.expectations()
    const one = browser()
    foresee(one, { says: site.notLetRead('http://localhost:20000/session/token'), because: 'a page asked the site for the session' })()
    foresee(one, { says: site.noConnectionTo('http://localhost:20000'), may: true, because: 'the door was closed and opened' })()
    expect(heldToAccount([one])).toEqual({ own: [], neverSaid: ['a page asked the site for the session'] })
  })

  test('where two things foreseen fit, the browser is taken to speak of the one foreseen last, so that neither goes unsaid for the other', () => {
    const { foresee, heldToAccount } = site.expectations()
    const one = browser()
    const framed = 'Framing \'http://localhost:20001/\' violates the following Content Security Policy directive: "frame-ancestors http://localhost:20000".'
    const framing = site.againstPolicy("Framing 'http://localhost:20001/'", 'frame-ancestors http://localhost:20000')
    const first = foresee(one, { says: framing, because: 'another site framed a page' })
    one.problems.push(says(framed))
    first()
    // The second is provoked while the first is foreseen a moment longer
    const second = foresee(one, { says: framing, because: 'another site framed the page again' })
    one.problems.push(says(framed))
    second()
    expect(heldToAccount([one])).toEqual({ own: [], neverSaid: [] })
  })

  test('a thing is foreseen once unless it is told how often, and whatever is said oftener than that is the browser’s own error', () => {
    const { foresee, heldToAccount } = site.expectations()
    const TOKEN = 'http://localhost:20000/session/token'
    const [one, two] = [browser(), browser()]
    foresee(one, { says: site.refusedWith(401), of: site.exactly(TOKEN), because: 'a browser that is not paired asked for a token' })
    // How often may be a number, or what gives the number when the run is done: how many requests were seen to be made, say
    let asked = 0
    foresee(two, { says: site.refusedWith(429), of: site.exactly(TOKEN), times: () => asked, because: 'many tabs asked for tokens at once' })
    for (let n = 0; n < 20; n++) one.problems.push(says(REFUSED, { of: TOKEN }))
    for (let n = 0; n < 5; n++) two.problems.push(says(REFUSED.replace('401 (Unauthorized)', '429 (Too Many Requests)'), { of: TOKEN }))
    asked = 3
    expect(heldToAccount([one, two])).toEqual({
      own: [
        `browser 1 said: ${REFUSED} (asked of ${TOKEN}), 19 times`,
        `browser 2 said: ${REFUSED.replace('401 (Unauthorized)', '429 (Too Many Requests)')} (asked of ${TOKEN}), 2 times`,
      ],
      neverSaid: [],
    })
  })

  test('incidental token refusals may be absent, but other failures and excess refusals still fail', () => {
    const TOKEN = 'http://localhost:20000/session/token'
    for (const count of [0, 1, 4]) {
      const { foresee, heldToAccount } = site.expectations()
      const one = browser()
      const end = foresee(one, { says: site.refusedWith(429), of: site.exactly(TOKEN), times: 4, may: true, because: 'tabs may exhaust the token allowance' })
      for (let n = 0; n < count; n++) one.problems.push(says(REFUSED.replace('401 (Unauthorized)', '429 (Too Many Requests)'), { of: TOKEN }))
      end()
      expect(heldToAccount([one])).toEqual({ own: [], neverSaid: [] })
      one.problems.push(says(REFUSED, { of: TOKEN }))
      expect(heldToAccount([one]).own).toHaveLength(1)
    }
    const { foresee, heldToAccount } = site.expectations()
    const one = browser()
    foresee(one, { says: site.refusedWith(429), of: site.exactly(TOKEN), times: 1, may: true, because: 'one token request was sent' })
    for (let n = 0; n < 2; n++) one.problems.push(says(REFUSED.replace('401 (Unauthorized)', '429 (Too Many Requests)'), { of: TOKEN }))
    expect(heldToAccount([one]).own).toHaveLength(1)
  })

  test('a file that was asked for on purpose is foreseen by its own address and its own showing, and no other file of that showing or of another passes for it', () => {
    const { foresee, heldToAccount } = site.expectations()
    const one = browser()
    const NOT_THERE = 'Failed to load resource: the server responded with a status of 404 (Not Found)'
    const at = (token, file) => `http://localhost:20001/s/${token}/v/${file}`
    const [shown, another] = ['s'.repeat(43), 't'.repeat(43)]
    // As a browser's report is kept: the address without the showing's own part, and the showing by an id that is no secret
    const reported = (token, file) =>
      says(NOT_THERE, { of: `http://localhost:20001/s/[a showing’s address]/v/${file}`, showing: site.showingOf(at(token, file)) })
    foresee(one, {
      says: site.refusedWith(404),
      of: site.exactly('http://localhost:20001/s/[a showing’s address]/v/2/index.html'),
      showing: site.showingOf(at(shown, '2/index.html')),
      because: 'a page asked for a file of another version',
    })
    one.problems.push(reported(shown, '2/index.html'), reported(shown, '1/required.css'), reported(another, '2/index.html'))
    expect(heldToAccount([one]).own).toEqual([
      `browser 1 said: ${NOT_THERE} (asked of http://localhost:20001/s/[a showing’s address]/v/1/required.css)`,
      `browser 1 said: ${NOT_THERE} (asked of http://localhost:20001/s/[a showing’s address]/v/2/index.html)`,
    ])
    // The id tells two showings apart, says nothing of either, and is nothing for an address that is no showing’s
    expect(site.showingOf(at(shown, '1/a.js'))).toMatch(/^[0-9a-f]{8}$/)
    expect(site.showingOf(at(shown, '1/a.js'))).toBe(site.showingOf(at(shown, '2/b.js')))
    expect(site.showingOf(at(shown, '1/a.js'))).not.toBe(site.showingOf(at(another, '1/a.js')))
    expect(site.showingOf('http://localhost:20000/p/plan')).toBeUndefined()
  })

  test('nothing is foreseen of every browser at once, and what is done while something is foreseen gives back what it did', async () => {
    const { foresee, provoking, heldToAccount } = site.expectations()
    const two = browser()
    expect(() => foresee(null, { says: site.refusedWith(401), because: 'a browser that is not paired asked for a token' })).toThrow(/of one browser/)
    const did = await provoking(
      two,
      [{ says: site.mayNotLeave('http://localhost:20000/p/plan'), because: 'a page tried to take its tab elsewhere' }],
      async () => {
        two.problems.push(
          says("Unsafe attempt to initiate navigation for frame with URL 'http://localhost:20000/p/plan' from frame with URL 'http://localhost:20001/'."),
        )
        return 'done'
      },
    )
    expect(did).toBe('done')
    expect(heldToAccount([two])).toEqual({ own: [], neverSaid: [] })
  })

  test('whoever waits for a browser to have spoken is told once it has said everything foreseen of it for sure, and is told that it has not when the time is up', async () => {
    const { during } = site.expectations()
    const one = browser()
    const over = during(one, [
      { says: site.refusedWith(401), of: site.exactly(REDEEM), because: 'a wrong code was typed' },
      { says: site.noConnectionTo('http://localhost:20000'), may: true, because: 'the door may have been closed' },
    ])
    // Nothing yet, then the same words about another address, which are not what was foreseen
    expect(await over.said(60)).toBe(false)
    one.problems.push(says(REFUSED, { of: 'http://localhost:20000/assets/site.js' }), { ...says(REFUSED, { of: REDEEM }), own: false })
    expect(await over.said(60)).toBe(false)
    // It speaks while it is waited for, and what it only may say is not waited for
    setTimeout(() => one.problems.push(says(REFUSED, { of: REDEEM })), 40)
    expect(await over.said(5000)).toBe(true)
    over()
  })

  test('each kind of thing a browser says is known by its own words: which request, which connection, which tab, which rule', () => {
    expect(site.notMade('ERR_FAILED').test('Failed to load resource: net::ERR_FAILED')).toBe(true)
    expect(site.notMade('ERR_FAILED').test('Failed to load resource: net::ERR_CONNECTION_REFUSED')).toBe(false)
    expect(
      site
        .notLetRead('http://localhost:20000/api/query')
        .test("Access to fetch at 'http://localhost:20000/api/query' from origin 'null' has been blocked by CORS policy: …"),
    ).toBe(true)
    expect(
      site
        .notLetRead('http://localhost:20000/api/query')
        .test("Access to fetch at 'http://localhost:20000/api/mutation' from origin 'null' has been blocked by CORS policy: …"),
    ).toBe(false)
    expect(site.noConnectionTo('http://localhost:20000').test("WebSocket connection to 'ws://localhost:20000/api/1.46.0/sync' failed: …")).toBe(true)
    expect(site.noConnectionTo('http://localhost:20000').test("WebSocket connection to 'ws://localhost:20001/api/1.46.0/sync' failed: …")).toBe(false)
    expect(
      site
        .againstPolicy('Executing inline script', "script-src 'self'")
        .test("Executing inline script violates the following Content Security Policy directive 'script-src 'self''. …"),
    ).toBe(true)
    expect(
      site
        .againstPolicy('Executing inline script', "script-src 'self'")
        .test("Loading the script 'http://x/' violates the following Content Security Policy directive: \"script-src 'self'\". …"),
    ).toBe(false)
    const fromText =
      "Evaluating a string as JavaScript violates the following Content Security Policy directive because 'unsafe-eval' is not an allowed source of script: \"script-src 'self'\". …"
    expect(site.againstPolicy('Evaluating a string as JavaScript', "script-src 'self'").test(fromText)).toBe(true)
    // The whole directive, and no other that only begins as it does
    const framedByTwo = 'Framing \'http://x/\' violates the following Content Security Policy directive: "frame-ancestors http://localhost:20000 http://y". …'
    expect(site.againstPolicy("Framing 'http://x/'", 'frame-ancestors http://localhost:20000').test(framedByTwo)).toBe(false)
    const refused = (asked) => `Fetch API cannot load ${asked}. Refused to connect because it violates the document's Content Security Policy.`
    expect(site.notAsked('http://x/answer').test(refused('http://x/answer'))).toBe(true)
    expect(site.notAsked('http://x/answer').test(refused('http://x/other'))).toBe(false)
    // A dot in an address is a dot, and no other letter
    expect(site.exactly('http://127.0.0.1:20000/session/token').test('http://127x0y0z1:20000/session/token')).toBe(false)
  })
})

describe('what a browser may name a session for', () => {
  const SITE = 'http://localhost:20000'
  const [FIRST, SECOND] = ['jd7first0000000000000000000000001', 'jd7second000000000000000000000002']
  const [tabOne, tabTwo] = [{ tab: 1 }, { tab: 2 }]
  let clock = 1000
  /** Something a tab sent the site about its session, a moment after the last, and what came of it. */
  const sent = (tab, path, status, { named = null, sets = [], clears = [] } = {}) => {
    clock += 10
    return {
      tab,
      origin: SITE,
      path,
      sent: clock,
      answered: clock + 5,
      status,
      named,
      cookies: [
        ...sets.map((session) => ({ name: site.cookieOf(session), set: true })),
        ...clears.map((session) => ({ name: site.cookieOf(session), set: false })),
      ],
    }
  }
  const paired = (tab, session) => sent(tab, '/session/redeem', 200, { sets: [session] })
  const token = (tab, status, more) => sent(tab, '/session/token', status, more)
  const names = (tab, session, status, more) => sent(tab, '/session/end', status, { named: session, ...more })
  const from = (exchanges) => ({ from: exchanges[0].sent, until: Number.POSITIVE_INFINITY })

  test('signing out names the session twice in the tab that was asked, to end it and to have its cookie cleared again, and once in the other tab: none of it is wrong, and two of the three are refusals', () => {
    const before = [paired(tabOne, FIRST), token(tabOne, 200), token(tabTwo, 200)]
    const signingOut = [
      names(tabTwo, FIRST, 200, { clears: [FIRST] }),
      token(tabTwo, 401),
      names(tabTwo, FIRST, 401, { clears: [FIRST] }),
      token(tabOne, 401),
      names(tabOne, FIRST, 401, { clears: [FIRST] }),
    ]
    const held = site.namingsHeld([...before, ...signingOut], [from(signingOut)])
    expect(held.wrong).toEqual([])
    expect([held.refused(SITE, 401), held.refused(SITE, 409), held.refused('http://localhost:20002', 401)]).toEqual([2, 0, 0])
    expect(held.held).toEqual([site.cookieOf(FIRST)])
  })

  test('a browser that is paired again names the session that is over once in each tab that finds it paired, and is told that it holds another', () => {
    const before = [paired(tabOne, FIRST), token(tabOne, 200)]
    const signingOut = [names(tabOne, FIRST, 200, { clears: [FIRST] }), token(tabOne, 401), names(tabOne, FIRST, 401)]
    const until = clock + 10
    const pairedAgain = [paired(tabOne, SECOND), token(tabOne, 200), names(tabOne, FIRST, 409), token(tabTwo, 200), names(tabTwo, FIRST, 409)]
    const held = site.namingsHeld([...before, ...signingOut, ...pairedAgain], [{ from: signingOut[0].sent, until }])
    expect(held.wrong).toEqual([])
    expect([held.refused(SITE, 401), held.refused(SITE, 409)]).toEqual([1, 2])
  })

  test('a session the run knows to be over, while the answer that says so is kept from the browser, is held to what one that is over is held to', () => {
    // Signed out in the first tab, whose answer is kept back: no answer the browser has had clears the cookie
    const before = [paired(tabOne, FIRST), token(tabOne, 200), token(tabTwo, 200)]
    const signsOut = names(tabOne, FIRST, 200)
    const knownOver = { session: FIRST, from: signsOut.sent + 1 }
    // Paired again in the second tab, and then the first, answered about its token, names the session it held to have its cookie cleared
    const pairedAgain = [paired(tabTwo, SECOND), token(tabTwo, 200)]
    const until = clock + 1
    const late = [token(tabOne, 200), names(tabOne, FIRST, 409)]
    const exchanges = [...before, signsOut, ...pairedAgain, ...late]
    const whiles = [{ from: signsOut.sent, until }]
    // Not told, the check takes the session for the browser's own still, and the naming for an ending nothing called for
    expect(site.namingsHeld(exchanges, whiles).wrong).toEqual(['the session the browser holds was named while nothing had ended its pairing (jd7fir…)'])
    const held = site.namingsHeld(exchanges, whiles, [knownOver])
    expect(held.wrong).toEqual([])
    expect(held.refused(SITE, 409)).toBe(1)
    // And it is still held to that: named once more than the tab's askings account for, or answered as if there were nothing at all, it is wrong
    expect(site.namingsHeld([...exchanges, names(tabOne, FIRST, 409)], whiles, [knownOver]).wrong).toEqual([
      'a session that is over was named oftener than the tab’s askings account for (jd7fir…)',
    ])
    expect(site.namingsHeld([...before, signsOut, ...pairedAgain, token(tabOne, 200), names(tabOne, FIRST, 401)], whiles, [knownOver]).wrong).toEqual([
      'naming a session that is over was answered 401 (jd7fir…)',
    ])
  })

  test('what is wrong is said: the session a paired browser holds named with nothing having ended its pairing, a session that is over named oftener than the tab’s askings account for or told that there is nothing to end while the browser is paired, a session the browser never held, and any other answer', () => {
    const wrongOf = (exchanges, whiles = []) => site.namingsHeld(exchanges, whiles).wrong
    // Its own, named while the run takes it to be paired
    expect(wrongOf([paired(tabOne, FIRST), token(tabOne, 200), names(tabOne, FIRST, 200, { clears: [FIRST] })])).toEqual([
      'the session the browser holds was named while nothing had ended its pairing (jd7fir…)',
    ])
    // And where such a naming stood is said with it: in which tab, how long after a while, and what was seen of its cookie
    const again = [paired(tabOne, FIRST), token(tabOne, 200), names(tabOne, FIRST, 200), token(tabTwo, 401, { clears: [FIRST] })]
    const late = names(tabTwo, FIRST, 409)
    // The answer that cleared the cookie is taken to have come a moment after the naming it led to, and one before it could not be read
    Object.assign(again[3], { answered: late.sent + 3 })
    Object.assign(again[1], { unread: true })
    const stood = site.namingsHeld([...again, late], [{ from: again[2].sent, until: late.sent - 7 }])
    expect(stood.wrong).toEqual(['the session the browser holds was named while nothing had ended its pairing (jd7fir…)'])
    expect(stood.about).toEqual([
      'tab 2 of 2, 7 ms after such a while ended, its cookie was not seen cleared before, and was seen cleared 3 ms after, 1 answers before it could not be read for their cookies',
    ])
    const over = [paired(tabOne, FIRST), token(tabOne, 200), names(tabOne, FIRST, 200, { clears: [FIRST] }), token(tabOne, 401), names(tabOne, FIRST, 401)]
    const whilst = [{ from: over[2].sent, until: over.at(-1).answered }]
    expect(wrongOf([...over, names(tabOne, FIRST, 401)], [{ from: over[2].sent, until: Number.POSITIVE_INFINITY }])).toEqual([
      'a session that is over was named oftener than the tab’s askings account for (jd7fir…)',
    ])
    expect(wrongOf([...over, paired(tabOne, SECOND), token(tabOne, 200), names(tabOne, FIRST, 401)], whilst)).toEqual([
      'naming a session that is over was answered 401 (jd7fir…)',
    ])
    // One it never held, none at all, and an answer that is no answer to a naming
    expect(wrongOf([paired(tabOne, FIRST), token(tabOne, 200), names(tabOne, SECOND, 409), names(tabOne, null, 400)])).toEqual([
      'a session the browser never held was named (jd7sec…)',
      'a session the browser never held was named (none at all)',
    ])
    const troubled = [paired(tabOne, FIRST), token(tabOne, 200), names(tabOne, FIRST, 500)]
    expect(wrongOf(troubled, [from(troubled.slice(2))])).toEqual(['naming the session the browser holds was answered 500 (jd7fir…)'])
  })

  test('a naming that was never answered is held to what it named, and counts as no refusal', () => {
    const before = [paired(tabOne, FIRST), token(tabOne, 200)]
    const unanswered = { ...names(tabOne, FIRST, null), answered: null }
    const held = site.namingsHeld([...before, unanswered], [{ from: unanswered.sent, until: Number.POSITIVE_INFINITY }])
    expect(held.wrong).toEqual([])
    expect(held.refused(SITE, 401)).toBe(0)
  })
})

// Whether a tab shows the view that belongs to it, ready to use, which is what a tab whose query
// failed has to come back to. The predicate runs in the browser, so it is run here as a browser
// runs it, from its source, in small documents built as the site builds each screen
describe('whether a tab shows the view that belongs to it', () => {
  let JSDOM
  beforeAll(async () => {
    ;({ JSDOM } = await import('jsdom'))
  })
  const SPLASH = '<main class="splash" role="status"><span class="mark"><svg></svg></span></main>'
  const CONNECTING = '<main class="splash" role="status"><span class="mark"><svg></svg></span><span class="muted">Connecting…</span></main>'
  const WENT_WRONG =
    '<main class="splash" role="alert"><span class="mark"><svg></svg></span><p class="muted">Something went wrong.</p><button type="button">Start again</button></main>'
  /** The site with its bar, as an owner's browser and a screen both have it once registered, around one view. */
  const SITE = (view) =>
    `<div class="shell" data-view="site"><div class="site"><header class="bar grid-header"><div class="grid-brand"></div><nav><a>Pages</a></nav></header>${view}</div></div>`
  const GRID = '<main class="grid-view"><a class="cover" href="/p/plan">Plan</a></main>'
  /** A page shown in a tab of its own, with what its mount holds. */
  const PAGE = (mount) =>
    `<div class="shell" data-view="page"><div class="page-container"><main class="page-view"><header class="page-bar page-nav"><h1 class="page-title">Plan</h1></header><div class="mount">${mount}<div class="embeds"></div></div></main></div></div>`
  const FRAME = (shown) => `<iframe title="Plan" src="about:blank" sandbox="allow-scripts" data-shown="${shown}"></iframe>`
  const OPENING = `${FRAME(false)}<div class="mount-note" role="status">Opening…</div>`
  const FAILED =
    '<div class="mount-note" role="alert"><p class="mount-why">The page could not be reached.</p><p class="muted">It will try again by itself.</p><button type="button">Try again now</button></div>'
  /** What the predicate answers in a tab at that address, showing that. */
  const shows = (at, root) => {
    const dom = new JSDOM(`<!doctype html><html><body><div id="root">${root}</div></body></html>`, {
      url: `http://localhost:20000${at}`,
      runScripts: 'outside-only',
    })
    try {
      return dom.window.eval(`(${site.showsItsView.toString()})()`)
    } finally {
      dom.window.close()
    }
  }

  test.each([
    ['the owner’s site, or a screen’s, with its bar and its pages', '/', SITE(GRID)],
    ['a part of the site other than the pages', '/displays', SITE('<main class="list-view"><ul></ul></main>')],
    ['a page whose frame the site has called shown', '/p/plan', PAGE(FRAME(true))],
  ])('is so for %s', (_what, at, root) => {
    expect(shows(at, root)).toBe(true)
  })

  test.each([
    ['nothing drawn yet', '/', ''],
    ['the splash, while the site asks whether the browser is paired', '/', SPLASH],
    ['“Connecting…”, while the browser signs in or registers as a display', '/', CONNECTING],
    ['“Connecting…” in a tab that is to show a page', '/p/plan', CONNECTING],
    ['the whole site saying that something went wrong', '/', WENT_WRONG],
    ['the site with its bar and its view still loading', '/', SITE('<main class="grid-view" role="status"></main>')],
    ['the site with its bar and its view saying that something went wrong', '/', SITE('<main class="empty" role="alert"><h2>That did not work</h2></main>')],
    [
      'a page whose own view is still loading',
      '/p/plan',
      '<div class="shell" data-view="page"><div class="page-container"><main class="page-view" role="status"></main></div></div>',
    ],
    ['a page whose frame is still opening', '/p/plan', PAGE(OPENING)],
    ['a page whose frame is there and not yet called shown', '/p/plan', PAGE(FRAME(false))],
    ['a page whose mount says that it could not be shown', '/p/plan', PAGE(FAILED)],
    ['a page shown in a frame beside a note that it could not be', '/p/plan', PAGE(`${FRAME(true)}${FAILED}`)],
    ['the site’s bar where a page is to be shown', '/p/plan', SITE(GRID)],
    ['a page shown where the site is to be', '/', PAGE(FRAME(true))],
  ])('is not so for %s', (_what, at, root) => {
    expect(shows(at, root)).toBe(false)
  })
})
