// The site's own controls and the tour's first page, pressed in a real browser as a person presses
// them: search, sort, pin, filter, the finder and delete on Pages, a display renamed, closed to
// agents and locked to a page, and the first page of the tour from the armchair to its end. The
// unit tests of these have no layout, so a button that is drawn under something else, or that
// takes no press, passes them all. What came of a press is asked of the `it` command wherever it
// can say. It needs the stack running (node e2e/stack.mjs), and nothing that another script did.
//
//   node e2e/controls.mjs
import path from 'node:path'
import { it, needsStack, noteFound, PRIVATE_MARK, sleep } from './lib.mjs'
import { printCleanly, verdict } from './logs.mjs'
import { APP, open } from './site.mjs'

printCleanly()
const { home } = needsStack('The check of the site’s controls')
const results = []
const check = (name, ok, detail = '') => {
  results.push(Boolean(ok))
  console.log(verdict(name, ok, detail, 600))
}
/** Waits for something to come true, and gives it back, or nothing when it has not within the time. */
async function until(fn, ms = 15_000, every = 100) {
  for (const end = Date.now() + ms; ; await sleep(every)) {
    const v = await Promise.resolve()
      .then(fn)
      .catch(() => undefined)
    if (v) return v
    if (Date.now() > end) return undefined
  }
}

// Every page and the display are named for this run, so that whatever else the stack holds is never taken for them
const tag = Date.now().toString(36)
const PAGES = ['alder', 'birch', 'cedar'].map((name) => ({ name, id: `${name}-${tag}`, title: `${name} ${PRIVATE_MARK}${tag}` }))
const [alder, birch, cedar] = PAGES
const DISPLAY = `Controls ${PRIVATE_MARK}${tag}`
const plan = path.join(import.meta.dirname, 'fixtures', 'plan')
// The tour's pages are a conversation's own, so this run gives it as one
const agent = { extraEnv: { IT_HARNESS: 'pi', IT_SESSION: `controls-${tag}` } }
const listed = async () => (await it(home, ['list'])).map((p) => p.id)
/** What an agent is told that asks for a page on this browser's display: that it is shown there, or the code it is refused with. */
const askedOnto = (page) =>
  it(home, ['open', page.id, '--on', DISPLAY]).then(
    (said) => (said.shownOn?.includes(DISPLAY) ? 'shown' : JSON.stringify(said)),
    (err) => err.code ?? err.message,
  )

/** One part of the script. What stops one, as a press that cannot be made does, is a check that failed, and the next part is made all the same. */
const part = async (what, doing) => {
  try {
    await doing()
  } catch (err) {
    check(`${what} (${err.message.split('\n')[0]})`, false, err.stack)
  }
}

let browser
let touring = false
try {
  for (const page of PAGES) await it(home, ['create', page.title, '--id', page.id, '--dir', plan])
  browser = await open()
  const { page } = browser
  // A press that cannot be made is a failure of its own, and is not waited for longer than this
  page.setDefaultTimeout(10_000)

  await part('the controls of Pages are pressed to the last', async () => {
    await page.goto(APP)
    const card = (one) => page.locator('.page-card', { has: page.locator(`[data-key$="${one.id}"], a[href="/p/${one.id}"]`) })
    /**
     * Presses one of a card's buttons, which are there while the pointer is on the card. The place of a card that
     * went elsewhere is kept until the pointer moves, and the others close up then, from under the pointer: so it
     * is moved to the card, and to where the card is once they have.
     */
    const pressOn = async (one, what) => {
      await card(one).hover()
      await page.locator('.grid-gap').waitFor({ state: 'detached' })
      await card(one).hover()
      await card(one)
        .getByRole('button', { name: `${what} ${one.title}`, exact: true })
        .click()
    }
    /** This run's cards, by name, in the order they lie in on the screen: across, and then down. */
    const cards = () =>
      page.locator('.page-card').evaluateAll(
        (all, pages) =>
          all
            .map((el) => ({ box: el.getBoundingClientRect(), href: el.querySelector('a.card-preview')?.getAttribute('href') }))
            .sort((a, b) => a.box.top - b.box.top || a.box.left - b.box.left)
            .map(({ href }) => pages.find((p) => href === `/p/${p.id}`)?.name ?? 'another')
            .join(),
        PAGES,
      )
    const cardsAre = async (names) => ((await until(async () => (await cards()) === names)) ? names : cards())
    await card(cedar).waitFor()

    const sort = page.getByRole('combobox', { name: 'Sort pages' })
    const search = page.getByRole('searchbox', { name: 'Search pages' })
    await search.fill(birch.title)
    const found = await cardsAre('birch')
    // What all three are named with, so that the rest is read of these three alone
    await search.fill(tag)
    // Choosing from a list does not by itself show that the list can be pressed
    await sort.click({ trial: true })
    await sort.selectOption({ label: 'Z–A' })
    const backwards = await cardsAre('cedar,birch,alder')
    await sort.selectOption({ label: 'A–Z' })
    const forwards = await cardsAre('alder,birch,cedar')
    check(
      'the search leaves the pages it was asked for, and the pages are sorted by name either way',
      found === 'birch' && backwards === 'cedar,birch,alder' && forwards === 'alder,birch,cedar',
      JSON.stringify({ found, backwards, forwards }),
    )

    await pressOn(cedar, 'Pin')
    const pinnedFirst = await cardsAre('cedar,alder,birch')
    const byState = page.getByRole('group', { name: 'Filter by state' })
    await byState.getByRole('button', { name: 'Pinned', exact: true }).click()
    const pinned = await cardsAre('cedar')
    await page.getByRole('group', { name: 'Filter by agent app' }).getByRole('button', { name: 'All', exact: true }).click()
    await cardsAre('cedar,alder,birch')
    await pressOn(cedar, 'Unpin')
    const unpinned = await cardsAre('alder,birch,cedar')
    check(
      'a page pinned from its card comes first, is what the filter for pinned pages leaves, and goes back to its place once it is unpinned',
      pinnedFirst === 'cedar,alder,birch' && pinned === 'cedar' && unpinned === 'alder,birch,cedar',
      JSON.stringify({ pinnedFirst, pinned, unpinned }),
    )

    await pressOn(alder, 'Delete')
    const question = page.locator('.modal-panel.asking')
    await question.getByRole('button', { name: 'Cancel', exact: true }).click()
    await question.waitFor({ state: 'detached' })
    const keptByCancel = (await listed()).includes(alder.id)
    await pressOn(alder, 'Delete')
    const asked = await question.locator('.modal-title').innerText()
    await question.getByRole('button', { name: 'Delete', exact: true }).click()
    const deleted = await until(async () => !(await listed()).includes(alder.id))
    const left = await cardsAre('birch,cedar')
    check(
      'a page is deleted from its card once the site has asked and been told so, and is kept where the person cancels',
      keptByCancel && asked === `Delete “${alder.title}”?` && deleted && left === 'birch,cedar',
      JSON.stringify({ keptByCancel, deleted, left }),
    )

    await page.keyboard.press('Control+K')
    await page.getByRole('combobox', { name: 'Find a page' }).fill(birch.title)
    await until(async () => (await page.locator('.finder-result').count()) === 1)
    await page.keyboard.press('Enter')
    await page.locator('.mount iframe[data-shown="true"]').waitFor()
    check('the finder opens on its key and goes to the page that was typed', new URL(page.url()).pathname === `/p/${birch.id}`, new URL(page.url()).pathname)
  })

  await part('the tour’s first page is gone through to its end', async () => {
    touring = true
    await it(home, ['tour', 'show', 'start'], agent)
    await page.goto(`${APP}/p/tour-start`)
    await page.locator('.mount iframe[data-shown="true"]').waitFor()
    const tour = page.frameLocator('.mount iframe')
    /** Where the armchair stands on the plan, in the plan's own centimetres. */
    const stands = () =>
      tour.locator('#room-chair').evaluate((el) => {
        const { e, f } = new DOMMatrix(el.style.transform)
        return [e, f]
      })
    const apart = (a, b) => [Math.round(b[0] - a[0]), Math.round(b[1] - a[1])]
    const began = await stands()
    const box = await tour.locator('#room-chair .lift').boundingBox()
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 50, y - 50, { steps: 5 })
    await page.mouse.up()
    const dropped = await stands()
    const moved = await it(home, ['tour', 'next', '--timeout', '15'], agent)
    if (!moved.id) throw new Error('the agent was told of no move within fifteen seconds of the armchair being dragged')
    // The last of the places the page offers, which is some way from where the armchair was put
    const say = 'It stands clear of the door here.'
    const place = moved.data?.free?.at(-1)
    await it(home, ['tour', 'answer', String(moved.id), JSON.stringify({ armchair: place, lamp: true, say }), '--no-wait'], agent)
    const said = await until(async () => (await tour.locator('#dock-line').innerText()) === say)
    const asked = apart(moved.data?.armchair ?? [], place ?? [])
    const carried = await until(async () => apart(dropped, await stands()).every((cm, n) => Math.abs(cm - asked[n]) <= 1))
    check(
      'the armchair on the tour’s first page is dragged, the agent is told where to, and its answer is said on the page and puts the armchair in the place it chose',
      dropped[0] > began[0] + 20 && moved.action === 'moved' && Math.hypot(...asked) > 10 && said && carried,
      JSON.stringify({ began, dropped, action: moved.action, asked, said, carried, now: await stands() }),
    )

    const PARTS = 'room,board,studio,chess,cube,drums,end'
    const walked = []
    const outside = []
    for (let n = 0; n < PARTS.split(',').length; n++) {
      // The part that is shown, and each button of the page that a person could not reach there
      const now = await tour.locator('body').evaluate(() => ({
        part: document.querySelector('#stage > .part:not([hidden])')?.dataset.part,
        outside: [...document.querySelectorAll('button')]
          .filter((el) => el.checkVisibility())
          .map((el) => ({ says: el.innerText.trim() || el.getAttribute('aria-label') || el.id, r: el.getBoundingClientRect() }))
          .filter(({ r }) => r.width > 0 && (r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1))
          .map(({ says }) => says),
      }))
      walked.push(now.part)
      outside.push(...now.outside.map((says) => `${now.part}: ${says}`))
      if (now.part === 'end') break
      await tour.locator('#next').click()
    }
    check(
      'Next goes through every part of it to the end, with no button outside the window',
      walked.join() === PARTS && outside.length === 0,
      JSON.stringify({ walked, outside }),
    )
  })

  await part('the controls of a display are pressed to the last', async () => {
    await page.goto(`${APP}/displays`)
    const here = page.locator('.row--display', { hasText: 'This display' })
    await here.getByRole('button', { name: /^Rename / }).click()
    await page.getByRole('textbox', { name: 'Display name' }).fill(DISPLAY)
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    const renamed = await until(async () => (await it(home, ['displays'])).some((d) => d.name === DISPLAY))
    check('a display is renamed on Displays, and an agent is given the new name', renamed)

    const agentsSwitch = page.getByRole('switch', { name: `Open to agents, ${DISPLAY}` })
    await agentsSwitch.click()
    await page.locator('.row--display', { hasText: DISPLAY }).getByText('Closed to agents').waitFor()
    const whileClosed = await askedOnto(birch)
    await agentsSwitch.click()
    await page.locator('.row--display', { hasText: DISPLAY }).getByText('Closed to agents').waitFor({ state: 'detached' })
    const onceOpen = await askedOnto(birch)
    check(
      'a display closed to agents on Displays takes no page from one, and takes it once it is open to them again',
      whileClosed === 'agents_off' && onceOpen === 'shown',
      JSON.stringify({ whileClosed, onceOpen }),
    )

    await page.goto(`${APP}/p/${birch.id}`)
    await page.getByRole('button', { name: 'Lock this display to this page', exact: true }).click()
    const mark = page.locator('.lock-mark')
    await mark.waitFor()
    const whileLocked = await askedOnto(cedar)
    await mark.click()
    await mark.waitFor({ state: 'detached' })
    const onceUnlocked = await askedOnto(cedar)
    const wentThere = await until(() => new URL(page.url()).pathname === `/p/${cedar.id}`)
    check(
      'a display locked to its page from the bar above it takes no other page from an agent, and goes to one once it is unlocked there',
      whileLocked === 'locked' && onceUnlocked === 'shown' && wentThere,
      JSON.stringify({ whileLocked, onceUnlocked, at: new URL(page.url()).pathname }),
    )
  })

  const wrote = browser.problems.filter((p) => !p.own).map((p) => p.says)
  check('no script of the site’s or of a page’s wrote or threw an error meanwhile', wrote.length === 0, wrote.join('; '))
} catch (err) {
  check(`the run finished (${err.message})`, false, err.stack)
} finally {
  await browser?.browser.close().catch(() => {})
  if (browser) noteFound('the console of the browser that pressed the site’s controls', browser.leaked)
  if (touring) await it(home, ['tour', 'clear'], agent).catch(() => {})
  for (const page of PAGES) await it(home, ['delete', page.id]).catch(() => {})
}
check('nothing the browser was given to write down was a credential', !browser?.leaked.length, browser?.leaked.join(', '))
console.log(`\n${results.filter(Boolean).length} of ${results.length} passed`)
process.exit(results.every(Boolean) ? 0 : 1)
