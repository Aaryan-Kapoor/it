// A page made by an OpenCode that had not loaded It's add-on names no conversation. It is noted
// on this machine, and the OpenCode conversation that next names it is given it.
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { TAKES } from '@it/protocol'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { type Answer, agentApp, StandIn } from './test-it'

const opencode = { IT_HARNESS: 'opencode', IT_SESSION: 'ses_0123456789abcdef' }
const other = { IT_HARNESS: 'opencode', IT_SESSION: 'ses_other' }
let it: StandIn
beforeEach(async () => {
  it = await StandIn.start()
  const made: string[] = []
  it.answers['publish:begin'] = ({ slug }) => ({
    value: { artifactId: `page-${made.push(slug)}`, slug, version: 1, upload: { url: `${it.url}/upload/`, grant: 'a-grant' } },
  })
  it.answers['publish:finish'] = ({ artifactId }) => ({ value: { slug: made[artifactId.split('-')[1] - 1], version: 1, url: `${it.url}/p/x` } })
})
afterEach(() => it.stop())

const file = () => path.join(it.folder, 'opencode-unclaimed.json')
const notes = (): Record<string, { page: string }> => (existsSync(file()) ? JSON.parse(readFileSync(file(), 'utf8')) : {})
const note = (page: string) => writeFileSync(file(), JSON.stringify({ ping: { at: 1, page } }))
const taken = () => it.of('artifacts:take')
const took = (answer: Answer) => {
  it.answers['artifacts:take'] = () => answer
}
/** A conversation names the page. */
const names = (env: Record<string, string>) => it.it(['wait', '--id', 'ping', '--timeout', '1'], env).ended
const TAKE = { artifactId: 'page-1', session: { harness: 'opencode', id: opencode.IT_SESSION }, agent: 'opencode', unowned: true }

describe.skipIf(process.platform === 'win32')('a page made in an OpenCode that has not loaded the add-on', () => {
  /** As that OpenCode runs a command, which names no conversation. */
  const make = async (slug: string) => {
    const ran = await it.it(['create', 'Ping', '--id', slug, '--html', '<p>hi</p>'], {}, undefined, agentApp(it.home, 'opencode')).ended
    expect([ran.code, JSON.parse(ran.out).id]).toEqual([0, slug])
    return ran.err
  }

  test('is noted by It’s own record of it, and given to the conversation that next names it, once', async () => {
    await make('ping')
    expect(notes()).toEqual({ ping: { at: expect.any(Number), page: 'page-1' } })
    took({ value: { took: true } })
    await names(opencode)
    expect(taken()).toEqual([TAKE])
    expect(notes()).toEqual({})
    await names(other)
    expect(taken()).toHaveLength(1)
  })

  test('keeps its note beside those that others are writing at the same time, and only the ones noted last are kept', async () => {
    writeFileSync(file(), JSON.stringify(Object.fromEntries(Array.from({ length: 48 }, (_, i) => [`page-${i}`, { at: i + 1, page: `record-${i}` }]))))
    await Promise.all(Array.from({ length: 6 }, (_, i) => make(`new-${i}`)))
    const kept = Object.keys(notes())
    expect(kept).toHaveLength(50)
    for (let i = 0; i < 6; i++) expect(kept).toContain(`new-${i}`)
    expect(kept).not.toContain('page-3')
    expect(kept).toContain('page-4')
  }, 30_000)

  test('is noted however long others take that are at it before, and where it cannot be, that is said', async () => {
    // This process has the lock, as one has whose disk is slow
    const lock = `${file()}.lock`
    const held = () => writeFileSync(lock, JSON.stringify({ pid: process.pid, holder: 'a'.repeat(16) }))
    held()
    setTimeout(() => rmSync(lock, { force: true }), 5000)
    expect(await make('ping')).toBe('')
    expect(notes()).toHaveProperty('ping.page', 'page-1')
    held()
    expect(JSON.parse(await make('pong')).note).toContain('`it update pong … --take`')
    expect(notes()).not.toHaveProperty('pong')
  }, 60_000)
})

describe('a page noted so', () => {
  test('goes from the notes where a conversation has it meanwhile, or where it was deleted', async () => {
    for (const answer of [{ value: { took: false } }, { refuse: { code: 'not_found', message: 'No such page.' } }]) {
      note('page-1')
      took(answer)
      await names(opencode)
      expect(notes()).toEqual({})
    }
    expect(taken()).toEqual([TAKE, TAKE])
  })

  test('is given to no conversation of another app, and to no command without a conversation', async () => {
    note('page-1')
    for (const env of [{ CLAUDE_CODE_SESSION_ID: 'c1' }, {}]) await names(env as Record<string, string>)
    expect(taken()).toEqual([])
    expect(notes()).toHaveProperty('ping')
  })

  test('stays noted where It gives no answer or is too old to give it, and the agent is told which', async () => {
    note('page-1')
    const update = async () => {
      const ran = await it.it(['update', 'ping', '--html', '<p>again</p>'], opencode).ended
      expect(notes()).toHaveProperty('ping')
      return JSON.parse(ran.out).arrives
    }
    // As an It refuses a call that failed, or that it does not know, keeping why to itself
    took({ error: '[Request ID: 0123456789abcdef] Server Error' })
    const unanswered = await update()
    expect(unanswered.byItself).toBe(false)
    expect(unanswered.next).toContain('belongs to no conversation, and It gave no answer just now')
    it.takes = Object.values(TAKES).filter((form) => form !== TAKES.takeUnowned)
    const older = await update()
    expect(older.byItself).toBe(false)
    expect(older.next).toContain('It needs updating on the computer this machine joined')
    expect(older.next).not.toContain('gave no answer')
  })

  test('is not taken from the notes where a page was made again under the same id meanwhile', async () => {
    note('page-1')
    it.answers['artifacts:take'] = () => {
      note('page-2')
      return { value: { took: true } }
    }
    await names(opencode)
    expect(notes()).toHaveProperty('ping.page', 'page-2')
  })

  test('is no note where it is not as It writes one', async () => {
    for (const said of [{ ping: { at: 1 } }, { ping: 'yes' }]) {
      writeFileSync(file(), JSON.stringify(said))
      await names(opencode)
    }
    expect(taken()).toEqual([])
  })
})
