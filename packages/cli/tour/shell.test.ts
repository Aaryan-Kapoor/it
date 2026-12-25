// The shell of the tour's first page: its frame, the going from one part to the next, the
// agent's dock and what it says at each stage, and how the page is put together from its parts.
// Each part's own tests are beside it, in parts/<name>.test.ts.
import { readFileSync } from 'node:fs'
import { briefClick, LIMITS } from '@it/protocol'
import { describe, expect, test } from 'vitest'
import { GUIDE, tourPage } from '../src/tour'
import { opened, type Page, pointer, SLOW, STEPS } from './start-page'

// The module that puts the page together is plain JavaScript, with no types of its own
const { assembled, partOf } = (await import('../tour-parts.mjs' as string)) as {
  assembled: (shell: string, names: unknown, read: (name: string) => string) => string
  partOf: (name: string, read: (name: string) => string) => { style: string; section: string; script: string }
}

/** The armchair of the room put down on the coffee table, which is the page's first way to ask the agent something. */
const moved = (page: Page) => {
  const chair = page.$('#room-chair')
  const at = /translate\(([-\d.]+)px, ([-\d.]+)px\)/.exec(chair.style.transform)!.slice(1).map(Number)
  pointer(page, chair, 'pointerdown', at[0]! + 39, at[1]! + 39)
  pointer(page, chair, 'pointermove', 430 + 39, 230 + 39)
  pointer(page, chair, 'pointerup', 430 + 39, 230 + 39)
  return page.sentOf('moved').at(-1)!
}
/** The page with the ending's ideas set already, as the agent sets them at the start: without them, coming to the ending asks for them. */
const withIdeas = (w: any) => (w.It.state.end = { ideas: [{ name: 'A board', line: 'Drag things on it.', kind: 'board' }] })
/** How the five stages of the dock stand for a part, as the classes they are drawn with. */
const stages = (page: Page, step = 'room') => Object.fromEntries(Object.entries(page.read(step).stages).map(([k, v]) => [k, v.cls]))

describe('the frame of the tour’s first page', () => {
  test('is seven parts in their order with a count of them, and Next, Back and Skip go between them by themselves and send nothing', async () => {
    const page = await opened()
    expect(STEPS).toEqual(['room', 'board', 'studio', 'chess', 'cube', 'drums', 'end'])
    expect(page.w.Shell.names()).toEqual(STEPS)
    expect(page.shown()).toBe('room')
    expect(page.$('#count span').textContent).toBe('1 of 7')
    expect(page.$('#back').hidden).toBe(true)
    for (let i = 1; i < STEPS.length; i++) {
      page.$('#next').click()
      expect([page.shown(), page.$('#count span').textContent]).toEqual([STEPS[i], `${i + 1} of 7`])
      expect(page.w.document.querySelectorAll('#count i.on')).toHaveLength(i + 1)
    }
    // The ending has nowhere to go on to, and nothing to skip
    expect([page.$('#next').hidden, page.$('#skip').hidden, page.$('#back').hidden]).toEqual([true, true, false])
    page.$('#back').click()
    expect(page.shown()).toBe('drums')
    page.to('end')
    page.$('#end-again').click()
    expect(page.shown()).toBe('room')
    // A person may stop at any point and still reach the ending
    page.to('cube')
    page.$('#skip').click()
    expect(page.shown()).toBe('end')
    // However long it is left, nothing goes to the agent that the person did not do: coming to the ending asked for its ideas, once
    await page.advance(5 * 60_000)
    expect(page.sent.map((sent) => sent.name)).toEqual(['ideas'])
    expect(page.errors).toEqual([])
    page.close()
  })

  test('left at a part and opened again, it is at that part, and shown again by the agent, which is another version of the page, it begins at the first', async () => {
    const kept = new Map<string, any>()
    /** The page opened as It opens it: what it kept is there once its state arrives. */
    const at = async (version: number, over: Record<string, unknown> = {}) => {
      const page = await opened({}, (w) => {
        withIdeas(w)
        Object.assign(w.It, {
          version,
          store: { get: () => undefined, set: async (k: string, v: any) => void kept.set(k, JSON.parse(JSON.stringify(v))) },
          ...over,
        })
      })
      const arrives = () => {
        if (page.w.It.store) page.w.It.store.get = (k: string) => kept.get(k)
        return page.set({})
      }
      return { page, arrives }
    }
    const first = await at(3)
    await first.arrives()
    expect([first.page.shown(), kept.size]).toEqual(['room', 0])
    first.page.to('chess')
    first.page.close()
    // Opened again from its card, or loaded again
    const again = await at(3)
    expect(again.page.shown()).toBe('room')
    await again.arrives()
    expect([again.page.shown(), again.page.$('#count span').textContent]).toEqual(['chess', '4 of 7'])
    // What comes later moves nothing: where the person is by then is theirs
    again.page.$('#back').click()
    await again.arrives()
    expect(again.page.shown()).toBe('studio')
    again.page.close()
    // Someone who goes on before it has arrived is left where they went
    const quick = await at(3)
    quick.page.to('board')
    await quick.arrives()
    expect(quick.page.shown()).toBe('board')
    quick.page.to('chess')
    quick.page.close()
    const anew = await at(4)
    await anew.arrives()
    expect(anew.page.shown()).toBe('room')
    anew.page.close()
    // Where nothing can be kept, or what is kept is no part of the page, it is as it was
    kept.set('place', { version: 4, part: 'toString' })
    for (const over of [{}, { store: undefined }]) {
      const none = await at(4, over)
      await none.arrives()
      none.page.$('#next').click()
      expect([none.page.shown(), none.page.errors]).toEqual(['board', []])
      none.page.close()
    }
  })

  test('has no mark of It’s and no column of words: a title and one line for the part that is shown, and nothing that scrolls', async () => {
    const page = await opened({}, withIdeas)
    expect(page.$('.mark')).toBeNull()
    expect(page.$('.lede')).toBeNull()
    expect(page.w.document.querySelectorAll('h1')).toHaveLength(1)
    for (const step of STEPS) {
      page.w.Shell.go(step)
      const section = page.section(step)
      expect(page.$('#title').textContent).toBe(section.getAttribute('data-title'))
      // The line names the agent app where the part's own words leave a place for it
      expect(page.$('#line').textContent).toBe(section.getAttribute('data-line').replace(/\{agent\}/g, 'Claude Code'))
      expect(page.$('#line').textContent).not.toContain('{agent}')
      // One part is shown at a time, over the whole of the stage
      expect(STEPS.filter((s) => !page.section(s).hidden)).toEqual([step])
    }
    const css = page.w.document.querySelector('style').textContent as string
    expect(css).toMatch(/html, body \{ height: 100%; overflow: hidden; \}/)
    expect(css).toMatch(/\.part \{ position: absolute; inset: 0;/)
    page.close()
  })

  test.each([
    ['an app It knows', 'Claude Code'],
    ['no app It knows', null],
  ])('names the agent rightly wherever a sentence names it, with %s', async (_, agent) => {
    const page = await opened({}, withIdeas, agent)
    const [start, within] = agent ? [agent, agent] : ['Your agent', 'your agent']
    const lines: Record<string, string> = {}
    for (const step of STEPS) {
      page.w.Shell.go(step)
      lines[step] = page.$('#line').textContent
      // Every sentence of the frame and of the dock, as it is shown on this part: the agent's name begins a sentence only where it is said as it begins one
      const words = [lines[step], page.$('#dock-line').textContent, page.$('#dock-state').textContent].join(' ')
      if (!agent) expect(words, step).not.toMatch(/[a-z,:] Your agent/)
      expect(words, step).not.toContain('{agent}')
    }
    expect(lines.board).toBe(`Write your answer on the board, and press Check it. ${start} marks it in green.`)
    expect(lines.chess).toBe(`You play White. Tap a piece and where it goes, and ${within} answers on the board.`)
    expect(lines.cube).toBe(`It is nearly solved. Drag a row to turn it, or ask ${within} how.`)
    expect(lines.drums).toBe(`Tap a few pads, and ${within} plays between your hits. Then ask it for more.`)
    expect(lines.studio).toBe(`Drag on the colour wheel, and ${within} designs this page. Then tap a piece to fix it.`)
    expect(lines.end).toBe(`${start} can build any of these for you now. Press one, or say what you want.`)
    // What the parts write of the agent by themselves
    expect(page.$('#chess-black-name').textContent).toBe(start)
    expect(page.$('#cube-ask').textContent).toBe(`Ask ${within} how`)
    expect(page.$('#drums-to').firstChild.textContent).toBe(`ask ${within}`)
    // And the dock, while what the person did waits on the agent, as a sentence goes on
    page.w.Shell.go('room')
    const sent = moved(page)
    await sent.accept()
    expect(page.$('#dock-state').textContent).toMatch(new RegExp(`^It has it\\. Waiting for ${within}`))
    expect(page.errors).toEqual([])
    page.close()
  })

  test('where the conversation that put it up could not hear it and the site says nothing of that, says so in amber with the line to type, until the first answer', async () => {
    const quiet = await opened()
    await quiet.advance(10_000)
    expect(quiet.$('#asleep').hidden).toBe(true)
    expect(quiet.state('room')).toBe('Claude Code hears what you do here')
    quiet.close()
    const page = await opened({ asleep: true })
    // Not before the site has said anything, so that it never flashes up
    expect(page.$('#asleep').hidden).toBe(true)
    await page.progress([])
    expect(page.$('#asleep').hidden).toBe(false)
    expect(page.$('#asleep').textContent).toContain('/reload-plugins')
    expect(page.$('#asleep').textContent).toContain('What you do here is kept')
    // The dock does not say that the agent hears a page it cannot hear
    expect(page.state('room')).toBe('Claude Code cannot hear this page yet')
    // What the person does is sent all the same, for It to keep
    const asked = moved(page)
    await asked.accept()
    expect(page.$('#asleep').hidden).toBe(false)
    await page.set({ room: { request: asked.data.request, armchair: asked.data.free[0], say: 'There.' } })
    expect(page.$('#asleep').hidden).toBe(true)
    page.to('board')
    expect(page.state('board')).toBe('Claude Code hears what you do here')
    page.close()
  })

  test('says it no more once It says that something done here reached the conversation, before any answer has come', async () => {
    const page = await opened({ asleep: true })
    const asked = moved(page)
    await asked.accept()
    // Taken by It and waiting: the conversation may still not hear
    await page.progress([{ id: asked.id, handed: false, turn: null }])
    expect(page.$('#asleep').hidden).toBe(false)
    // Handed to the conversation, as only one that has loaded the add-on is: it hears, and the amber goes
    await page.progress([{ id: asked.id, handed: true, turn: null }])
    expect(page.$('#asleep').hidden).toBe(true)
    expect(page.state('room')).not.toContain('cannot hear')
    page.close()
  })

  test('does not say it to a person whose agent was listening before the page opened, though it could not hear when it put the page up, while what they do is handed over as it is to a conversation that hears', async () => {
    const page = await opened({ asleep: true })
    // However long the site takes to say anything
    await page.advance(10_000)
    expect(page.$('#asleep').hidden).toBe(true)
    // The person typed /reload-plugins before opening the page: the site says It does not know of the conversation as one that has not loaded the add-on
    await page.progress([], false)
    await page.advance(10_000)
    expect(page.$('#asleep').hidden).toBe(true)
    expect(page.state('room')).toBe('Claude Code hears what you do here')
    // And what they do is handed over at once, as it is to a conversation that hears
    const asked = moved(page)
    await asked.accept()
    await page.progress([{ id: asked.id, handed: true, turn: 'running' }], false)
    await page.advance(60_000)
    expect(page.$('#asleep').hidden).toBe(true)
    page.close()
  })

  test('says it while It knows the conversation has not loaded the add-on, and no more as soon as the person has typed /reload-plugins, before anything is done', async () => {
    const page = await opened({ asleep: true })
    await page.progress([], true)
    // At once, without waiting for anything
    expect(page.$('#asleep').hidden).toBe(false)
    expect(page.$('#asleep').textContent).toContain('/reload-plugins')
    expect(page.state('room')).toBe('Claude Code cannot hear this page yet')
    // What the person does is kept, and the conversation still does not hear it
    const asked = moved(page)
    await asked.accept()
    await page.progress([{ id: asked.id, handed: false, turn: null }], true)
    expect(page.$('#asleep').hidden).toBe(false)
    // The person types /reload-plugins: the add-on is heard from, and It says so before what was kept is handed over
    await page.progress([{ id: asked.id, handed: false, turn: null }], false)
    expect(page.$('#asleep').hidden).toBe(true)
    page.close()
    // The same where what was done had waited long enough for the page to say it by itself: the site's word that the add-on has loaded since is believed
    const late = await opened({ asleep: true })
    await late.progress([], true)
    const kept = moved(late)
    await kept.accept()
    await late.progress([{ id: kept.id, handed: false, turn: null }], true)
    await late.advance(20_000)
    expect(late.$('#asleep').hidden).toBe(false)
    await late.progress([{ id: kept.id, handed: false, turn: null }], false)
    expect(late.$('#asleep').hidden).toBe(true)
    await late.advance(20_000)
    expect(late.$('#asleep').hidden).toBe(true)
    // Nor does anything done after that bring it back, however long it waits to be handed over
    const again = moved(late)
    expect(late.sentOf('moved')).toHaveLength(2)
    await again.accept()
    await late.advance(20_000)
    expect(late.$('#asleep').hidden).toBe(true)
    late.close()
    // The same on a page nothing was done on yet
    const idle = await opened({ asleep: true })
    await idle.progress([], true)
    expect(idle.$('#asleep').hidden).toBe(false)
    await idle.progress([], false)
    expect(idle.$('#asleep').hidden).toBe(true)
    expect(idle.state('room')).toBe('Claude Code hears what you do here')
    idle.close()
  })

  test('where It cannot know yet, says what to type once something done here has waited eight seconds without reaching a conversation that never loaded the add-on', async () => {
    // Put up by a conversation that had not loaded the add-on, so soon after It's service started that the site does not know it yet
    const page = await opened({ asleep: true })
    await page.progress([], false)
    expect(page.$('#asleep').hidden).toBe(true)
    const asked = moved(page)
    await asked.accept()
    await page.progress([{ id: asked.id, handed: false, turn: null }], false)
    await page.advance(7999)
    expect(page.$('#asleep').hidden).toBe(true)
    await page.advance(1)
    expect(page.$('#asleep').hidden).toBe(false)
    expect(page.$('#asleep').textContent).toContain('/reload-plugins')
    // Once the person has typed it, what was kept is handed over, and the amber goes
    await page.progress([{ id: asked.id, handed: true, turn: null }], false)
    expect(page.$('#asleep').hidden).toBe(true)
    page.close()
    // The eight seconds are counted from the click, however long It takes to say it has what was done
    const slow = await opened({ asleep: true })
    await slow.progress([], false)
    const unanswered = moved(slow)
    await slow.advance(8000)
    expect(slow.$('#asleep').hidden).toBe(false)
    await unanswered.accept()
    expect(slow.$('#asleep').hidden).toBe(false)
    slow.close()
    // What It did not take is not waiting for the conversation, and says nothing of it, whether It refuses at once or once the page has said it
    const refused = await opened({ asleep: true })
    await refused.progress([], false)
    const turnedAway = moved(refused)
    await turnedAway.refuse()
    await refused.advance(20_000)
    expect(refused.$('#asleep').hidden).toBe(true)
    const lateNo = moved(refused)
    await refused.advance(8000)
    expect(refused.$('#asleep').hidden).toBe(false)
    await lateNo.refuse()
    expect(refused.$('#asleep').hidden).toBe(true)
    refused.close()
    // What It refused in one part does not stop what waits in another from saying it
    const two = await opened({ asleep: true })
    await two.progress([], false)
    const waits = moved(two)
    await waits.accept()
    // Coming to the ending asks the agent for its ideas, which It refuses
    two.to('end')
    expect(two.sentOf('ideas')).toHaveLength(1)
    await two.sentOf('ideas')[0]!.refuse()
    await two.advance(8000)
    expect(two.$('#asleep').hidden).toBe(false)
    two.close()
    // Nor does anything said before the site has said anything
    const silent = await opened({ asleep: true })
    const unseen = moved(silent)
    await unseen.accept()
    await silent.advance(20_000)
    expect(silent.$('#asleep').hidden).toBe(true)
    silent.close()
    // A page whose conversation could hear it when it was put up, as Codex's or a Claude Code one that had loaded the add-on, or could not load it with /reload-plugins, as a Claude Code too old to, never says it, whatever the site says and however long a click waits
    const heard = await opened()
    await heard.progress([], true)
    expect(heard.$('#asleep').hidden).toBe(true)
    const unhanded = moved(heard)
    await unhanded.accept()
    await heard.advance(SLOW + 5000)
    expect(heard.$('#asleep').hidden).toBe(true)
    heard.close()
  })
})

describe('the agent’s dock', () => {
  test('names the agent app on every part, and before anything is done shows the five stages as what will happen, none of them reached', async () => {
    const page = await opened({}, withIdeas)
    expect(page.$('#dock-who').textContent).toBe('Claude Code')
    expect([...page.w.document.querySelectorAll('#track li b')].map((b: any) => b.textContent)).toEqual(['You', 'It', 'Claude Code', 'Working', 'Answer'])
    for (const step of STEPS) {
      page.w.Shell.go(step)
      expect(page.$('#dock').getAttribute('data-stage')).toBe('idle')
      expect(stages(page, step)).toEqual({ you: '', it: '', chat: '', work: '', page: '' })
      expect(page.$('#dock-state').textContent).toBe('Claude Code hears what you do here')
    }
    page.close()
  })

  test('says each stage only once it is known, with the time it was known at: done, taken by It, handed to the agent, the agent’s turn running, answered', async () => {
    const page = await opened()
    const move = moved(page)
    // The person did it, and It has not said that it took it
    expect(page.read('room').stage).toBe('sending')
    expect(stages(page)).toEqual({ you: 'done', it: 'next', chat: '', work: '', page: '' })
    expect(page.read('room').stages.you!.text).toBe('moved the chair')
    expect(page.$('#dock-line').textContent).toContain('on its way to It')
    await page.advance(300)
    await move.accept()
    // It took it: that much is known, and no more
    expect(page.read('room').stage).toBe('took')
    expect(stages(page)).toEqual({ you: 'done', it: 'done', chat: 'next', work: '', page: '' })
    expect(page.read('room').stages.it!.text).toBe('took it · 0.3 s')
    expect(page.state('room')).toBe('It has it. Waiting for Claude Code 1 s')
    await page.advance(2000)
    expect(page.state('room')).toBe('It has it. Waiting for Claude Code 2 s')
    // The site says of another action that it was handed on: that is nothing to this one
    await page.progress([{ id: 'action-99', handed: true, turn: 'running' }])
    expect(page.read('room').stage).toBe('took')
    // It was handed to the agent's conversation
    await page.progress([{ id: move.id, handed: true, turn: null }])
    expect(page.read('room').stage).toBe('reached')
    expect(stages(page)).toEqual({ you: 'done', it: 'done', chat: 'done', work: 'next', page: '' })
    expect(page.read('room').stages.chat!.text).toBe('got it · 2.3 s')
    expect(page.state('room')).toBe('Claude Code has it, in its own conversation 2 s')
    await page.advance(1000)
    // The agent's turn is running
    await page.progress([{ id: move.id, handed: true, turn: 'running' }])
    expect(page.read('room').stage).toBe('working')
    expect(stages(page)).toEqual({ you: 'done', it: 'done', chat: 'done', work: 'live', page: 'next' })
    expect(page.state('room')).toBe('Claude Code is working on it 3 s')
    expect(page.$('#dock-line').textContent).toBe('Claude Code’s turn is running there now. What it answers is drawn on this page.')
    await page.advance(3000)
    expect(page.read('room').stages.work!.text).toBe('for 3 s')
    // The agent answered, and what it wrote is its own words in the dock
    await page.set({ room: { request: move.data.request, armchair: move.data.free[0], lamp: true, say: 'Off the table, by the rug.' } })
    expect(page.read('room').stage).toBe('answered')
    expect(stages(page)).toEqual({ you: 'done', it: 'done', chat: 'done', work: 'done', page: 'done' })
    expect(page.read('room').stages.page!.text).toBe('in 6.3 s')
    expect(page.read('room').stages.work!.text).toBe('for 3.0 s')
    expect(page.state('room')).toBe('Claude Code answered in 6.3 s')
    expect([page.$('#dock-line').textContent, page.$('#dock-line').classList.contains('hint')]).toEqual(['Off the table, by the rug.', false])
    expect(page.$('#dock').getAttribute('data-stage')).toBe('answered')
    page.close()
  })

  test('a stage the page was never told of is not said to have been reached: it is waited for, and drawn as passed, with no time, once the answer has come', async () => {
    const page = await opened()
    const move = moved(page)
    await move.accept()
    await page.advance(5000)
    // Nothing says that it reached the agent, so the dock does not
    expect(stages(page)).toEqual({ you: 'done', it: 'done', chat: 'next', work: '', page: '' })
    expect(page.state('room')).toBe('It has it. Waiting for Claude Code 5 s')
    await page.set({ room: { request: move.data.request, armchair: move.data.free[0], say: 'There.' } })
    expect(stages(page)).toEqual({ you: 'done', it: 'done', chat: 'past', work: 'past', page: 'done' })
    expect([page.read('room').stages.chat!.text, page.read('room').stages.work!.text]).toEqual(['got it', 'worked on it'])
    expect(page.state('room')).toBe('Claude Code answered in 5.0 s')
    page.close()
  })

  test('a turn that is said to have stopped before any answer is not shown as going on', async () => {
    const page = await opened()
    const move = moved(page)
    await move.accept()
    await page.progress([{ id: move.id, handed: true, turn: 'running' }])
    expect(page.read('room').stage).toBe('working')
    await page.progress([{ id: move.id, handed: true, turn: 'ended' }])
    expect(page.read('room').stage).toBe('reached')
    expect(stages(page).work).toBe('next')
    expect(page.state('room')).toContain('Claude Code’s turn ended, and no answer has come here yet')
    // And one that is no longer known is said as it was before it was known
    await page.progress([{ id: move.id, handed: true, turn: 'running' }])
    await page.progress([{ id: move.id, handed: true, turn: null }])
    expect(page.state('room')).toContain('Claude Code has it, in its own conversation')
    page.close()
  })

  test('what the site said of an action before the page knew which action was its own is taken once it does', async () => {
    const page = await opened()
    const move = moved(page)
    await page.progress([{ id: move.id, handed: true, turn: 'running' }])
    expect(page.read('room').stage).toBe('sending')
    await move.accept()
    expect(page.read('room').stage).toBe('working')
    page.close()
  })

  test('after forty seconds without an answer the part is the person’s again, the dock says so, and a late answer is still shown with its time', async () => {
    const page = await opened()
    const move = moved(page)
    await move.accept()
    await page.progress([{ id: move.id, handed: true, turn: null }])
    await page.advance(SLOW)
    expect(page.read('room').stage).toBe('slow')
    expect(page.state('room')).toBe(
      'No answer after 40 s. Claude Code may be waiting for you in its own window. This is yours again, and a late answer is still shown.',
    )
    // What was reached stays reached, and the stage that never came is where it stopped
    expect(stages(page)).toEqual({ you: 'done', it: 'done', chat: 'done', work: 'off', page: '' })
    expect(page.$('#room-chair').classList.contains('still')).toBe(false)
    await page.advance(7000)
    await page.set({ room: { request: move.data.request, armchair: move.data.free[0], say: 'Late, and here.' } })
    expect(page.state('room')).toBe('Claude Code answered in 47.0 s')
    expect(page.said('room')).toBe('Late, and here.')
    page.close()
  })

  test('an action It refused is said as that, at the stage where it stopped', async () => {
    const page = await opened()
    const move = moved(page)
    await move.refuse()
    expect(page.read('room').stage).toBe('refused')
    expect(page.state('room')).toBe('It did not take that. Do it again.')
    expect(stages(page)).toEqual({ you: 'done', it: 'off', chat: '', work: '', page: '' })
    expect(page.read('room').stages.it!.text).toBe('did not take it')
    page.close()
  })

  test('keeps each part’s own journey, and shows the one of the part that is shown', async () => {
    const page = await opened()
    const move = moved(page)
    await move.accept()
    page.to('chess')
    // Chess has had nothing done on it: the dock shows that, and the room's wait goes on unseen
    expect(page.$('#dock').getAttribute('data-stage')).toBe('idle')
    expect(page.read('room').stage).toBe('took')
    await page.set({ room: { request: move.data.request, armchair: move.data.free[0], say: 'Done while you were away.' } })
    expect(page.$('#dock').getAttribute('data-stage')).toBe('idle')
    page.w.Shell.go('room')
    expect(page.$('#dock').getAttribute('data-stage')).toBe('answered')
    expect(page.$('#dock-line').textContent).toBe('Done while you were away.')
    page.close()
  })

  test('every action a part sends says which part it is from, first, with the request it waits on', async () => {
    const page = await opened()
    const move = moved(page)
    expect(Object.keys(move.data).slice(0, 2)).toEqual(['part', 'request'])
    expect(move.data.part).toBe('room')
    page.close()
  })

  test('a browser whose It says nothing of where an action has got to is shown the same page, with those stages unknown', async () => {
    const page = await opened({}, (w) => {
      delete w.It.onProgress
    })
    const move = moved(page)
    await move.accept()
    expect(page.read('room').stage).toBe('took')
    expect(page.errors).toEqual([])
    page.close()
  })
})

describe('the frame in other colours', () => {
  const WORN = ['--accent', '--on-accent', '--paper', '--card', '--line']
  const worn = (page: Page) => WORN.map((k) => page.w.document.documentElement.style.getPropertyValue(k) as string)
  const SOUND = { '--accent': '#b4530c', '--on-accent': '#ffffff', '--paper': '#f4ece0', '--card': '#fffaf2', '--line': '#e6d6c2' }

  test('a part may dress the frame in an accent and a tint of its own, and put the frame’s own colours back, and the agent’s green is never worn', async () => {
    const page = await opened()
    expect(worn(page).join('')).toBe('')
    expect(page.w.Shell.wear(SOUND)).toBe(true)
    expect(worn(page)).toEqual(Object.values(SOUND))
    // The person's buttons are in the accent, and what is the agent's stays in the agent's green
    expect(tourPage('start').html).toMatch(/\.btn \{[^}]*border: 1px solid var\(--accent\); background: var\(--accent\); color: var\(--on-accent\);/)
    expect(page.w.document.documentElement.style.getPropertyValue('--green')).toBe('')
    // The accent alone, where it can be read against the frame's own paper
    expect(page.w.Shell.wear({ '--accent': '#1d4ed8', '--on-accent': '#ffffff' })).toBe(true)
    expect(worn(page)).toEqual(['#1d4ed8', '#ffffff', '', '', ''])
    expect(page.w.Shell.wear(null)).toBe(false)
    expect(worn(page).join('')).toBe('')
    expect(page.errors).toEqual([])
    page.close()
  })

  test('nothing is worn where a name is not one of the five, a value is not a colour, what the frame writes could not be read, or the agent’s green would be lost', async () => {
    const page = await opened()
    for (const wrong of [
      { ...SOUND, '--ink': '#000000' },
      { ...SOUND, color: '#000000' },
      { ...SOUND, '--paper': 'url(https://example.com/x)' },
      { ...SOUND, '--accent': 'red' },
      { ...SOUND, '--green': '#b4530c' },
      { ...SOUND, '--card': '#fff' },
      { ...SOUND, '--line': 7 },
      // White on a pale accent, an accent that is lost on the paper, and a paper the frame's ink is lost on
      { ...SOUND, '--accent': '#f5d0a9' },
      { ...SOUND, '--accent': '#efe6d8', '--on-accent': '#1c1a16' },
      { ...SOUND, '--paper': '#2a2622' },
      { ...SOUND, '--card': '#55504a' },
      // A paper the frame's ink can be read on, and the agent's green cannot
      { ...SOUND, '--accent': '#2b1a0a', '--paper': '#aaaaaa' },
      {},
      'green',
      ['#b4530c'],
    ]) {
      // Whatever was worn before is taken off, so that a refusal leaves the frame in its own colours
      page.w.Shell.wear(SOUND)
      expect(page.w.Shell.wear(wrong), JSON.stringify(wrong)).toBe(false)
      expect(worn(page).join(''), JSON.stringify(wrong)).toBe('')
    }
    expect(page.errors).toEqual([])
    page.close()
  })
})

describe('how the first page is put together', () => {
  const shell = readFileSync(new URL('./pages/start.html', import.meta.url), 'utf8')
  const part = (name: string, more: { section?: string; script?: string; style?: string; extra?: string } = {}) =>
    `${more.style ?? '<style>\n  [data-part="x"] { color: red; }\n</style>'}\n${
      more.section ?? `<section class="part" data-part="${name}" data-title="A ${name}" data-line="Do it." hidden><p id="${name}-p">x</p></section>`
    }\n${more.script ?? `<script>\nShell.part("${name}", (my) => {});\n</script>`}\n${more.extra ?? ''}`
  const reads = (files: Record<string, string>) => (name: string) => {
    if (!Object.hasOwn(files, name)) throw new Error('no such file')
    return files[name]!
  }

  test('each part named in pages.json is set into the shell where the shell marks the place for its styles, its section and its script, in that order', () => {
    const html = assembled(shell, ['one', 'two'], reads({ one: part('one'), two: part('two') }))
    expect(html.indexOf('data-part="one"')).toBeLessThan(html.indexOf('data-part="two"'))
    expect(html.indexOf('Shell.part("one"')).toBeLessThan(html.indexOf('Shell.part("two"'))
    expect(html.indexOf('Shell.part("two"')).toBeLessThan(html.indexOf('Shell.start()'))
    for (const mark of ['/*parts.css*/', '<!--parts.html-->', '<!--parts.js-->']) expect(html).not.toContain(mark)
    // And the page that is published is put together so, from the parts that are there
    const made = tourPage('start').html
    for (const step of STEPS) expect(made).toContain(`Shell.part("${step}"`)
    expect(Object.keys(JSON.parse(tourPage('start').state))).toEqual(STEPS)
  })

  test('a part that is named and not there, or that does not name itself, stops the build', () => {
    const good = { one: part('one') }
    expect(() => assembled(shell, ['one', 'gone'], reads(good))).toThrow('pages.json names the part "gone", and tour/parts/gone.html is not there')
    expect(() => assembled(shell, ['one'], reads({ one: part('other') }))).toThrow('tour/parts/one.html does not name itself')
    expect(() => assembled(shell, ['one'], reads({ one: part('one', { script: '<script>\nShell.part("other", () => {});\n</script>' }) }))).toThrow(
      'does not hand itself to the shell',
    )
    expect(() =>
      assembled(shell, ['one'], reads({ one: part('one', { section: '<section class="part" data-part="one" data-title="A" hidden></section>' }) })),
    ).toThrow('says its data-line')
    expect(() =>
      assembled(shell, ['one'], reads({ one: part('one', { section: '<section class="part" data-part="one" data-title="A" data-line="B"></section>' }) })),
    ).toThrow('is hidden until the shell shows it')
    expect(() => assembled(shell, ['one'], reads({ one: part('one', { script: '' }) }))).toThrow('holds 0 <script> elements')
    expect(() => assembled(shell, ['one'], reads({ one: part('one', { extra: '<p>loose</p>' }) }))).toThrow(
      'holds something outside its style, its section and its script',
    )
    expect(() => assembled(shell, ['One'], reads(good))).toThrow('is no name for a part')
    expect(() => assembled(shell, ['one', 'one'], reads(good))).toThrow('names a part of the first page twice')
    expect(() => assembled(shell, [], reads(good))).toThrow('gives the first page no parts')
  })

  test('each id in a part begins with the part’s name, and no two elements have one id, since an element is found by its id from anywhere on the page', () => {
    const ids = (name: string, ...given: string[]) =>
      part(name, {
        section: `<section class="part" data-part="${name}" data-title="A" data-line="B" hidden>${given.map((id) => `<p id="${id}">x</p>`).join('')}</section>`,
      })
    expect(() => assembled(shell, ['one'], reads({ one: ids('one', 'same') }))).toThrow('tour/parts/one.html gives an element the id "same"')
    expect(() => assembled(shell, ['one'], reads({ one: ids('one', 'two-x') }))).toThrow('gives an element the id "two-x"')
    expect(() => assembled(shell, ['one', 'two'], reads({ one: ids('one', 'one-x', 'one-x'), two: ids('two', 'two-x') }))).toThrow(
      'two elements with the id "one-x"',
    )
    expect(() => assembled(shell, ['one', 'two'], reads({ one: ids('one', 'one-x'), two: ids('two', 'two-x') }))).not.toThrow()
  })

  test('a part is its styles, its one section and its one script', () => {
    const made = partOf('one', reads({ one: part('one') }))
    expect(made.section.startsWith('<section class="part" data-part="one"')).toBe(true)
    expect(made.script.startsWith('<script>')).toBe(true)
    expect(made.style).toBe('  [data-part="x"] { color: red; }')
  })
})

describe('the guide for the first page', () => {
  const part = GUIDE.slice(GUIDE.indexOf('\n## The first page'), GUIDE.indexOf('\n## If they ask to see more'))
  const page = tourPage('start').html
  /** The guide's section for one part of the page, by the name of an action the part sends. */
  const sectionFor = (action: string) => part.split(/^### /m).find((text) => text.split('\n')[0]!.includes(`\`${action}\``))!
  const examples = (text: string) =>
    [...text.matchAll(/^it tour answer <the action's id> '(\{.*\})'$/gm)].map((m) => JSON.parse(m[1]!) as Record<string, unknown>)

  test('has the agent read its instructions again with a bare `it tour`, which changes nothing, and never with `it tour show start`, which put a tour under way back to its start', () => {
    const rule = GUIDE.split('\n').find((line) => line.startsWith('9. '))!
    expect(rule).toContain('run `it tour` with nothing after it.** It prints them and changes nothing.')
    expect(rule).toContain('Never run `it tour show start` again once the tour is up to look something up')
  })

  test('shows the first page before anything else, and before the pairing link where no screen is paired', () => {
    expect([...GUIDE.matchAll(/^it tour show ([a-z]+)/gm)][0]![1]).toBe('start')
    expect(part).toContain('run `it site`, which opens this page in a browser on this computer where it can, and give them the link it prints')
    expect(part).toContain('`"asleep": true`')
  })

  test('names every action a part sends, in that part’s own section, and the page sends each it names', () => {
    const sends = [...page.matchAll(/(?:asker|my)\.send\("([a-z]+)"/g)].map((m) => m[1]!)
    expect([...new Set(sends)].sort()).toEqual(['beat', 'checked', 'design', 'finish', 'ideas', 'illegal', 'make', 'move', 'moved', 'point', 'turned'])
    for (const action of new Set(sends)) expect(sectionFor(action), action).toBeDefined()
    for (const heading of part.matchAll(/^### [^\n]*$/gm)) for (const named of heading[0].matchAll(/`([a-z]+)`/g)) expect(sends, named[1]).toContain(named[1])
  })

  test('answers each part with one plain `it tour answer` whose answer is single-quoted JSON, in a shape the part reads, never has the agent copy the request, and has it set the page’s state itself only for the ideas', () => {
    const shapes = {
      moved: ['armchair', 'lamp', 'say'],
      checked: ['read', 'right', 'answer', 'hint', 'say', 'blind'],
      move: ['move', 'note'],
      turned: ['moves', 'say'],
      beat: ['pattern', 'bpm', 'swing', 'note'],
    }
    for (const [action, fields] of Object.entries(shapes)) {
      const given = examples(sectionFor(action))
      expect(given.length, action).toBeGreaterThan(0)
      // Every field an example gives is one the part reads from its answer, and none is the request, which the command sets itself
      const reads = page.slice(page.indexOf(`Shell.part("${{ moved: 'room', checked: 'board', move: 'chess', turned: 'cube', beat: 'drums' }[action]}"`))
      for (const example of given)
        for (const key of Object.keys(example)) {
          expect(fields, `${action} ${key}`).toContain(key)
          expect(reads, `${action} reads ${key}`).toMatch(new RegExp(`\\.${key}\\b`))
        }
      expect(given.some((example) => 'request' in example || 'part' in example)).toBe(false)
    }
    // The one time the agent sets the state itself is the ideas, once, at the start
    const sets = [...part.matchAll(/^it (patch|set) tour-start\b.*$/gm)].map((m) => m[0])
    expect(sets).toHaveLength(1)
    expect(JSON.parse(/^it patch tour-start '(\{.*\})'$/.exec(sets[0]!)![1]!)).toHaveProperty('end.ideas')
    expect(part.indexOf("it patch tour-start '")).toBeLessThan(part.indexOf('### The room'))
    // Every answer is one plain `it` command, which Codex's rule lets out of its sandbox unasked: no here-document, no
    // substitution, no pipe and no variable, which made Codex ask the person to approve every answer in the rehearsals
    const commands = [...part.matchAll(/^it tour answer .*$/gm)].map((m) => m[0])
    expect(commands.length).toBeGreaterThan(10)
    for (const command of commands) expect(command).toMatch(/^it tour answer <the action's id>( --no-wait)? '\{[^'`$]*\}'$/)
    expect(part).not.toMatch(/<<'EOF'|\$\(cat/)
    // And the guide says once how words with an apostrophe are written so, and what not to wrap it in
    expect(part).toContain('write every apostrophe in your words as ’, as in `That’s it`')
    expect(part).toContain('Never wrap it in `$(…)`, a here-document, a pipe or a variable')
    // And in PowerShell the very same command, whose letters outside ASCII arrive whole: never a pipe, which
    // PowerShell 5.1 sends in ASCII, and never `--%` or a character Codex refuses, so that a reopened Codex runs it
    expect(part).toContain('In PowerShell, which is where Codex runs commands on Windows, write the very same command.')
    expect(part).toContain('`\\u2014`')
    expect(part).not.toMatch(/^it(\.exe)? --%/m)
    expect(part).toContain('Never pipe the JSON into It there')
    expect(part).not.toMatch(/\| it tour answer/)
    // And so are the later pages' commands that carry JSON, which the menu's section sends there
    expect(GUIDE).toContain("In PowerShell, write the words of every command below as the first page's section says for PowerShell.")
    expect(part).not.toMatch(/^it (wait|ack|action|save) /m)
    expect(part).toContain('you never copy `part` or `request` into your answer')
    // Every example is small beside what a state may hold
    for (const example of examples(part)) expect(new TextEncoder().encode(JSON.stringify(example)).length).toBeLessThan(LIMITS.stateBytes / 100)
  })

  test('has the agent read what an action carried with `it action` where it cannot see that, as in the one short line Claude Code and Codex are given, and still neither acknowledge nor wait on this page', () => {
    // The short line the guide gives is the very one an agent app is handed for a click that starts a turn
    const line = briefClick({ id: '<id>', artifact: 'tour-start', title: 'Getting started', name: 'moved', payload: { in_the_way: 'sofa' }, at: 0 })
    expect(line).toBe('[It] "Getting started" (tour-start): moved, with details [action <id>]')
    expect(part).toContain(
      `Where you cannot see that, as where the action arrived as one short line such as \`${line}\`, run \`it action <id>\`, which prints it, and then answer.`,
    )
    // Nowhere does the guide forbid the one command that shows what an action carried, or tell the agent to run nothing to find it
    expect(GUIDE).not.toMatch(/never run[^.]*`it action`/)
    expect(GUIDE).not.toContain('so run nothing to find out more')
    expect(part).toContain('on this page you never run `it ack` or `it wait`')
  })

  test('tells the agent to be quick, and what to do after each answer by what the command printed', () => {
    expect(GUIDE).toContain('a good answer now is worth more than a perfect one later')
    expect(part).toContain('Be quick. Do not deliberate')
    expect(part).toContain('`{"timedOut": true}`: nothing has happened yet. Run `it tour next`')
    expect(part).toContain('where `arrives.byItself` is `true`, end your turn, and anywhere else run `it tour next`')
    // The first rule, which every page of the tour goes by, sends the first page's waiting to those two commands
    const rule = GUIDE.split('\n').find((line) => line.startsWith('1. **Never block.**'))!
    expect(rule).toContain('On the first page that waiting is done for you by `it tour answer` and `it tour next`')
  })

  test('tells the agent that nothing in the tour touches the person’s things, and that the one file the tour makes is It’s to write and to delete', () => {
    expect(GUIDE).toContain("2. **Nothing in the tour touches the person's things.**")
    expect(GUIDE).toContain("Where a part's section asks you to look at something of theirs, you only read it.")
    const board = sectionFor('checked')
    expect(board).toContain('`saved` names a picture of the board, which It has already written for you in the folder you are in')
    expect(board).toContain('The command deletes the picture, so do not delete it yourself')
    expect(part).not.toContain('sheet.png')
  })

  test('has an agent that cannot view images say so with a flag, and neither mark the answer nor work it out from the lines', () => {
    const board = sectionFor('checked')
    expect(board).toContain('If you cannot view images, do not mark the answer, and do not work it out from `strokes` or from anything else: say so.')
    const blind = examples(board).find((example) => example.blind === true)!
    expect(Object.keys(blind)).toEqual(['blind', 'say'])
    // And the same where there is no picture to view
    expect(board).toContain('The same goes where `saved` is `null`')
  })
})
