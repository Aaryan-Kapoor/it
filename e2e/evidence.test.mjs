// What a failed run leaves for whoever reads it: the words on the screens, clean enough to be
// printed where anyone can read them, and the checks a run that stopped never made.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { cleaned, neverMade, onScreen } from './evidence.mjs'
import { leaks, PRIVATE_MARK } from './logs.mjs'
import { consoleLog, launch, sentAsBackendClosed } from './site.mjs'

const dir = mkdtempSync(path.join(os.tmpdir(), 'it-evidence-test-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
const NAME = `Test wall ${PRIVATE_MARK}abcde`
const CODE = 'abcdefghij'.repeat(2)
const spaced = CODE.replace(/(.{4})(?=.)/g, '$1 ')

describe('what the screens showed as a check failed', () => {
  let browser
  beforeAll(async () => {
    browser = await chromium.launch()
  })
  afterAll(() => browser?.close())

  test('is told of every tab, with the words of the page in its frame, and holds no name, no code and nothing a person sent', async () => {
    const context = await browser.newContext()
    // As the site shows a page: in a frame of another origin, which the site itself cannot read
    await context.route('http://site.test/**', (route) =>
      route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<p>${NAME} asks to use the camera on this screen</p><button>Allow</button><p>${spaced}</p><p>it login --url http://a.test --code ${CODE}</p>
          <iframe sandbox="allow-scripts" src="http://page.test/"></iframe><iframe style="display:none" src="http://page.test/"></iframe>`,
      }),
    )
    await context.route('http://page.test/**', (route) =>
      route.fulfill({ contentType: 'text/html', body: `<p id="out">camera live</p><p>Deploying 3 of 7 ${PRIVATE_MARK}status</p>` }),
    )
    const tab = await context.newPage()
    await tab.goto(`http://site.test/p/plan?x=1#${CODE}`)
    await context.newPage()
    const lines = await onScreen([browser], { names: [NAME] })
    expect(lines).toEqual([
      'browser 1, http://site.test/p/plan: [a name] asks to use the camera on this screen | Allow | [a code] | it login --url http://a.test [a code that joins a machine, in its command]',
      '    a frame in it: camera live | [what a page or a person sent]',
      '    a frame in it, not shown: camera live | [what a page or a person sent]',
      'browser 1, about:blank: (nothing)',
    ])
    const file = path.join(dir, 'screens.log')
    writeFileSync(file, lines.join('\n'))
    expect((await leaks([file])).found).toEqual([])
    await context.close()
  })

  test('says of a tab that went on to another address while it was read what it shows there', async () => {
    const context = await browser.newContext()
    const tab = await context.newPage()
    await tab.setContent('<p>paired</p>')
    // The first reading ends as one does whose tab has just begun to load something else
    const evaluate = tab.mainFrame().evaluate.bind(tab.mainFrame())
    let asked = 0
    tab.mainFrame().evaluate = (...how) =>
      asked++ ? evaluate(...how) : Promise.reject(new Error('frame.evaluate: Execution context was destroyed, most likely because of a navigation'))
    expect(await onScreen([browser])).toEqual(['browser 1, about:blank: (it had just gone on to this) paired'])
    await context.close()
  })

  test('says of a tab that does not answer that it does not, and waits no longer for it', async () => {
    const context = await browser.newContext()
    const tab = await context.newPage()
    tab
      .evaluate(() => {
        for (const end = Date.now() + 4000; Date.now() < end; );
      })
      .catch(() => {})
    const from = Date.now()
    expect(await onScreen([browser], { ms: 500 })).toEqual(['browser 1, about:blank: (it did not answer)'])
    expect(Date.now() - from).toBeLessThan(3000)
    await context.close()
  })
})

test('a code is taken out however the site spaces it, and a name nobody told of takes its whole line with it', () => {
  expect(cleaned(`The code is ${spaced}, once\nType ${spaced} here\nMy plan ${PRIVATE_MARK}x is open\nMic live`)).toBe(
    'The code is [a code], once | [a code] | [what a page or a person sent] | Mic live',
  )
})

test('what a page threw is kept with what it wrote to its console, each with when', async () => {
  const { browser, page, said } = await launch({ kind: 'chromium' })
  try {
    await page.setContent('<script>console.log("written"); setTimeout(() => { throw new Error("thrown") })</script>')
    await expect.poll(() => said.length).toBe(2)
    const kept = consoleLog(said).split('\n')
    expect(kept[0]).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z log: written$/)
    expect(kept[1]).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z pageerror: thrown$/)
  } finally {
    await browser.close()
  }
})

test('a closing by the backend is found in what a real browser wrote, as the run keeps it', async () => {
  const one = await launch({ kind: 'chromium' })
  try {
    const foreseen = sentAsBackendClosed(one, 'the backend was asked too much at once')
    expect(foreseen.times()).toBe(0)
    await one.page.evaluate(() => console.log('WebSocket closed with code 1013: OptimisticConcurrencyControlFailure'))
    await expect.poll(() => foreseen.times()).toBe(3)
  } finally {
    await one.browser.close()
  }
})

describe('which checks a run that stopped never made', () => {
  const source = `
  section('First')
  check('one', true)
  section('Second')
  check(
    'it\\'s two',
    true,
  )
  check('three', true)
  check('four', true)
  section('Third')
  check(\`five\`, true)
  check(some ? 'six' : 'seven', true)
`
  test('are the rest of the part it stopped in, by name, and every later part, with how many it has', () => {
    expect(neverMade(source, ['one', 'it’s two', "it's two"], 'Second')).toEqual({ here: ['three', 'four'], later: [{ title: 'Third', checks: 2 }] })
    expect(neverMade(source, ['one', "it's two", 'three', 'four', 'five', 'six'], 'Third')).toEqual({ here: [], later: [] })
  })

  test('are not those of a function this run was not to call, which another run makes', () => {
    const split = `
async function pages() {
  section('Showing')
  check('one', true)
  if (more) {
    check('two', true)
  }
}

async function pairing() {
  section('A screen')
  check('three', true)
}

async function writtenDown() {
  section('What was written down')
  check('four', true)
}

async function pairingWrittenDown() {
  check('five', true)
}
`
    const last = (checks) => ({ title: 'What was written down', checks })
    expect(neverMade(split, ['one'], 'Showing', ['pairing'])).toEqual({ here: ['two'], later: [last(1)] })
    expect(neverMade(split, ['one'], 'Showing')).toEqual({ here: ['two'], later: [{ title: 'A screen', checks: 1 }, last(2)] })
  })

  test('are found in the run as it is written: every part and every check', () => {
    const run = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'run.mjs'), 'utf8')
    const { here, later } = neverMade(run, [], 'This machine, and one that joins')
    expect(later).toHaveLength(run.match(/^ *section\(/gm).length - 1)
    expect(here.length).toBeGreaterThan(0)
    for (const { title, checks } of later) expect(checks, title).toBeGreaterThan(0)
  })

  test('are, in a run of one part alone, its own and what every run makes, and nothing of the other parts', () => {
    const run = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'run.mjs'), 'utf8')
    const parts = /^const PARTS = \{ (.*) \}$/m.exec(run)[1].split(', ')
    const begins = 'This machine, and one that joins'
    const titles = (without) => neverMade(run, [], begins, without).later.map(({ title }) => title)
    const shared = titles(parts)
    expect(shared).toEqual(['Publishing', 'A browser that is not paired', 'What was written down'])
    const own = parts.map((part) => titles(parts.filter((other) => other !== part)).filter((title) => !shared.includes(title)))
    for (const [n, part] of parts.entries()) expect(own[n].length, part).toBeGreaterThan(0)
    // Each title is in one part alone, and all of them together are the whole run's
    expect([...own.flat(), ...shared].sort()).toEqual(titles([]).sort())
    // And the run leaves out the parts it was not asked for
    expect(run).toContain('Object.keys(PARTS).filter((part) => !makes(part))')
  })
})
