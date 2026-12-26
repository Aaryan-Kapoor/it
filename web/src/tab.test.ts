// What a tab keeps through a reload of it: the words typed and not sent, and the starts the
// person stayed on Pages after. A reload is the site's modules made anew over the same store.
import { beforeEach, expect, test, vi } from 'vitest'

beforeEach(() => {
  vi.resetModules()
  sessionStorage.clear()
  localStorage.clear()
})
const site = async (user: string | null = 'user-1', session: string | null = 'session-1') => {
  vi.resetModules()
  const lib = await import('./lib')
  const tab = await import('./tab')
  const { draftOf, changeDraft } = await import('./attach')
  const { stayedOn, noteStayed } = await import('./composer-data')
  if (user) lib.keepFor(user)
  tab.tabBelongsTo(user, session)
  const type = (key: string, text: string, files: { id: string; file: File }[] = []) => changeDraft(key, () => ({ text, files, failed: null }))
  return { ...lib, ...tab, words: (key: string) => draftOf(key).text, files: (key: string) => draftOf(key).files.length, type, stayedOn, noteStayed }
}
const reload = () => window.dispatchEvent(new Event('pagehide'))

test('words not sent, and that the person stayed on Pages, are there again after a reload, and a file is not', async () => {
  const before = await site()
  before.type('page user-1 page-1', 'Make it b', [{ id: 'f1', file: new File(['x'], 'x.txt') }])
  before.noteStayed('w1')
  reload()
  const after = await site()
  expect([after.words('page user-1 page-1'), after.files('page user-1 page-1'), after.stayedOn('w1'), after.stayedOn('w2')]).toEqual([
    'Make it b',
    0,
    true,
    false,
  ])
  // What was sent since is not brought back by the next reload
  after.type('page user-1 page-1', '')
  reload()
  expect((await site()).words('page user-1 page-1')).toBe('')
})

test('a file that a reload let go of is named beside the words it went with, until something is added, or the words are sent, and is kept in name alone', async () => {
  const file = (name: string) => ({ id: name, file: new File(['its own words'], name) })
  const before = await site()
  before.type('it:new', 'Read this', [file('plan.txt'), file('notes.md')])
  // A file alone, with no word beside it, and one that could not be sent beside what was typed since
  before.type('w1', '', [file('photo.png')])
  before.type('w2', 'Since')
  ;(await import('./attach')).giveBack('w2', 'And this', [file('list.csv')])
  reload()
  expect(JSON.stringify({ ...sessionStorage })).not.toContain('its own words')
  // A second reload keeps saying it
  await site()
  reload()
  await site()
  const { changeDraft, draftOf, lostSaid } = await import('./attach')
  const said = (key: string) => lostSaid(draftOf(key).lost)
  expect([said('it:new'), said('w1'), said('w2'), said('w3')]).toEqual([
    'plan.txt and notes.md were let go of as this tab was reloaded. Attach them again to send them.',
    'photo.png was let go of as this tab was reloaded. Attach it again to send it.',
    'list.csv was let go of as this tab was reloaded. Attach it again to send it.',
    null,
  ])
  // Typing on leaves it there; a file that is added, and words that are sent, end it
  changeDraft('it:new', (d) => ({ ...d, text: 'Read this now' }))
  expect(said('it:new')).not.toBeNull()
  changeDraft('it:new', (d) => ({ ...d, text: '' }))
  changeDraft('w1', (d) => ({ ...d, files: [file('photo.png')] }))
  expect([said('it:new'), said('w1'), draftOf('w1').files.length]).toEqual([null, null, 1])
})

test('the choices a start is held to while it is written are there again after a reload with its words, and not without them', async () => {
  await site()
  const held = { choices: { machine: 'm1', folder: { m1: '/srv/site' } }, machine: 'studio', show: 'd-tv' }
  const { changeDraft } = await import('./attach')
  changeDraft('it:new', (d) => ({ ...d, text: 'Tidy up the photos', held }))
  changeDraft('it:other', (d) => ({ ...d, files: [{ id: 'f1', file: new File(['x'], 'x.txt') }], held }))
  reload()
  await site()
  const { draftOf } = await import('./attach')
  expect(draftOf('it:new').held).toEqual(held)
  // Of a file alone nothing is left to start but its name
  expect(draftOf('it:other')).toMatchObject({ files: [], lost: ['x.txt'] })
  expect(draftOf('it:other').held).toBeUndefined()
})

test('text that became a file as it was pasted is there again after a reload with the words beside it, and so is what could not be sent, and one too long to keep takes no typed words with it', async () => {
  const { createElement: h, act } = await import('react')
  const { createRoot } = await import('react-dom/client')
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  /** Pastes this into a box that holds a draft, as a browser gives it. */
  const paste = async (key: string, text: string) => {
    const { useAttach, useDraft } = await import('./attach')
    function Box() {
      const [draft, change] = useDraft(key)
      const att = useAttach(() => {}, [draft.files, (fn) => change((d) => ({ ...d, files: fn(d.files) }))])
      return h('textarea', { onPaste: att.onPaste })
    }
    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    await act(async () => root.render(h(Box)))
    const e = Object.assign(new Event('paste', { bubbles: true, cancelable: true }), { clipboardData: { files: [], getData: () => text } })
    await act(async () => void host.querySelector('textarea')!.dispatchEvent(e))
    await act(async () => root.unmount())
    host.remove()
  }
  const log = 'Error: no such file\n'.repeat(100)
  const before = await site()
  before.type('w1', 'Why does this fail?')
  await paste('w1', log)
  // Pasted with nothing typed beside it
  await paste('w2', log)
  const { giveBack, draftOf } = await import('./attach')
  giveBack('w1', 'And this?', draftOf('w2').files)
  before.type('w3', 'Too long a log')
  await paste('w3', 'x'.repeat(600_000))
  reload()
  await site()
  const after = await import('./attach')
  const as = async (files: { file: File }[]) =>
    Promise.all(files.map(async ({ file }) => [after.isPasted(file), file.name.startsWith('Pasted text'), await file.text()]))
  const one = after.draftOf('w1')
  expect([one.text, await as(one.files), one.failed?.text, await as(one.failed!.files)]).toEqual([
    'Why does this fail?',
    [[true, true, log]],
    'And this?',
    [[true, true, log]],
  ])
  expect(await as(after.draftOf('w2').files)).toEqual([[true, true, log]])
  expect(after.draftOf('w3')).toMatchObject({ text: 'Too long a log', files: [], lost: ['Pasted text 3.txt'] })
  expect(new Set([...one.files, ...one.failed!.files, ...after.draftOf('w2').files].map((p) => p.id)).size).toBe(3)
})

test('what was sent from the box above a page is there again after a reload, with a draft or with none, and goes with the pairing', async () => {
  const sent = [{ id: 'typed-1', text: 'Make it bigger', at: 1, actionId: 'a1' }]
  await site()
  const { changeDraft } = await import('./attach')
  changeDraft('page user-1 page-1', (d) => ({ ...d, sent }))
  changeDraft('page user-1 page-2', (d) => ({ ...d, text: 'And a dr', sent }))
  reload()
  await site()
  const { draftOf } = await import('./attach')
  expect([draftOf('page user-1 page-1').sent, draftOf('page user-1 page-2')]).toMatchObject([sent, { text: 'And a dr', sent }])
  reload()
  await site('user-1', 'session-2')
  const other = await import('./attach')
  expect(other.draftOf('page user-1 page-1').sent).toBeUndefined()
  expect(JSON.stringify({ ...sessionStorage })).not.toContain('Make it bigger')
})

test.each([
  ['another pairing', 'user-1', 'session-2'],
  ['another person', 'user-2', 'session-3'],
  ['nobody', null, null],
])('nothing of it is there for %s, nor left in the browser', async (_, user, session) => {
  const before = await site()
  before.type('it:new', 'My own words')
  before.noteStayed('w1')
  reload()
  expect(JSON.stringify({ ...sessionStorage })).toContain('My own words')
  const after = await site(user, session)
  expect([after.words('it:new'), after.stayedOn('w1')]).toEqual(['', false])
  expect(JSON.stringify({ ...sessionStorage })).not.toContain('My own words')
})

test('signing out in the tab lets go of it, in the tab’s memory too', async () => {
  const tab = await site()
  tab.type('it:new', 'My own words')
  tab.noteStayed('w1')
  tab.tabBelongsTo(null, null)
  reload()
  expect([tab.words('it:new'), tab.stayedOn('w1'), Object.keys(sessionStorage)]).toEqual(['', false, []])
})

test('erasing everything lets go of it, and nothing typed after is kept', async () => {
  const tab = await site()
  tab.type('it:new', 'My own words')
  tab.noteStayed('w1')
  reload()
  tab.forgetAll('user-1')
  expect([tab.words('it:new'), tab.stayedOn('w1'), Object.keys(sessionStorage)]).toEqual(['', false, []])
  tab.type('it:new', 'Late words')
  reload()
  expect(Object.keys(sessionStorage)).toEqual([])
})
