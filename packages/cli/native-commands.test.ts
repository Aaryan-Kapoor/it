// What the commands of the native program do where something is in their way: an It with more to run
// than it can get to, a door that takes no file, a sandbox that shuts the command in.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { token } from './src/lib'
import { StandIn } from './test-it'

let it: StandIn
beforeEach(async () => {
  it = await StandIn.start()
})
afterEach(() => it.stop())

describe('an It with more to run, or to write down, than it could get to in time', () => {
  const BUSY = ['requests', 'commits'].map((what) => ({ error: `Too many concurrent ${what} in a short period of time.` }))
  test('is asked again for what it did not begin', async () => {
    it.answers['state:patch'] = (_, n) => BUSY[n - 1] ?? { value: { revision: 2 } }
    const ran = await it.it(['patch', 'board', '{"a":1}']).ended
    expect([ran.code, ran.err]).toEqual([0, ''])
    expect(it.of('state:patch')).toHaveLength(3)
  })

  test('is not asked again for what is several steps, some of which may have been done, and the command says that it is busy', async () => {
    it.answers['publish:begin'] = () => BUSY[0]
    const ran = await it.it(['create', 'Plan', '--id', 'plan', '--html', '<p>hi</p>']).ended
    expect(ran.error).toMatchObject({ code: 'unavailable', message: 'It is busy just now. Try again in a moment.' })
    expect(it.of('publish:begin')).toHaveLength(1)
  })
})

test('of several files, the first that the door will not take is said at once, whatever it still says of the others', async () => {
  const page = path.join(it.home, 'page')
  mkdirSync(page)
  for (const name of ['a.txt', 'b.txt', 'index.html']) writeFileSync(path.join(page, name), name)
  it.answers['publish:begin'] = () => ({ value: { artifactId: 'a1', slug: 'plan', version: 1, upload: { url: `${it.url}/upload/`, grant: 'g' } } })
  it.upload = (to) => (to.endsWith('b.txt') ? 507 : 'never')
  const began = performance.now()
  const ran = await it.it(['create', 'Plan', '--id', 'plan', '--dir', page]).ended
  expect(ran.code).toBe(1)
  expect(ran.error.message).toContain('the disk It keeps its files on has too little room left')
  expect(performance.now() - began).toBeLessThan(10_000)
  expect(it.of('publish:finish')).toEqual([])
})

test('a list of a page’s actions says what keeps the command from It: a sandbox with a network of its own, or It not running', async () => {
  // It is on this machine, at ports where nothing answers
  writeFileSync(path.join(it.folder, 'service.json'), JSON.stringify({ port: 600 }))
  const list = async () => (await it.it(['actions', '--id', 'board']).ended).error
  // The connector's socket is a file, which such a sandbox has as well, and what is behind it answers
  expect(await list()).toMatchObject({ code: 'blocked', hint: expect.stringContaining('Do not start It again') })
  it.disconnect()
  expect(await list()).toMatchObject({ code: 'offline', hint: expect.stringContaining('it status') })
})

test('JSON deeper than anything It holds ends no command, wherever it comes from: a file, an agent app, or It’s own folder', async () => {
  const deep = `{"session_id":${'['.repeat(1_000_000)}`
  const file = path.join(it.home, 'deep.json')
  writeFileSync(file, deep)
  const patched = await it.it(['patch', 'board', '--file', file]).ended
  expect([patched.code, patched.error?.code]).toEqual([2, 'invalid'])
  expect(it.of('state:patch')).toEqual([])
  // As deep as it goes, by the program as it is given out, on the stack it has
  const held = '{"a":'.repeat(1_990) + 1 + '}'.repeat(1_990)
  writeFileSync(file, held)
  it.answers['state:patch'] = () => ({ value: { revision: 2 } })
  expect((await it.it(['patch', 'board', '--file', file]).ended).code).toBe(0)
  expect(it.of('state:patch')).toHaveLength(1)
  // A hook says nothing of what is wrong, ever
  const hook = it.it(['hook', 'codex'], {}, ['pipe', 'pipe', 'pipe'])
  hook.child.stdin!.end(deep)
  const hooked = await hook.ended
  expect([hooked.code, hooked.out, hooked.err]).toEqual([0, '', ''])
  writeFileSync(path.join(it.folder, 'service.json'), deep)
  const asked = await it.it(['state', 'board']).ended
  expect([asked.code, typeof asked.error?.code]).toEqual([1, 'string'])
})

test('a token is kept for each address It is asked at, so that a command and the connector that were told of different ones leave each other’s', async () => {
  const was = { home: process.env.IT_HOME, url: process.env.IT_URL }
  it.answers['state:patch'] = () => ({ value: { revision: 2 } })
  const [one, other] = [it.url, it.url.replace('127.0.0.1', 'localhost')]
  Object.assign(process.env, { IT_HOME: it.folder, IT_URL: other })
  const kept = () => JSON.parse(readFileSync(path.join(it.folder, 'token.json'), 'utf8'))
  try {
    const own = await token()
    for (let n = 0; n < 3; n++) {
      expect((await it.it(['patch', 'board', '{"a":1}'], { IT_URL: one }).ended).code).toBe(0)
      expect(await token()).toBe(own)
    }
    expect(it.tokens).toBe(2)
    // The latest stands where an earlier It looks for the one there was
    expect([kept().site, kept().others.map((k: { site: string }) => k.site)]).toEqual([one, [other]])
    // A new one asked for takes the place of its own address's alone, and one that has run out is not kept on
    expect(await token(true)).not.toBe(own)
    expect([kept().site, kept().others.map((k: { site: string }) => k.site)]).toEqual([other, [one]])
    writeFileSync(path.join(it.folder, 'token.json'), JSON.stringify({ ...kept(), others: [{ ...kept().others[0], exp: 1 }, null, 'x'] }))
    expect((await it.it(['patch', 'board', '{"a":1}'], { IT_URL: one }).ended).code).toBe(0)
    expect(it.tokens).toBe(4)
    // However many addresses there were, four are the most it holds, the one asked for last among them
    const many = Array.from({ length: 9 }, (_, n) => ({ ...kept(), others: undefined, site: `http://${n}.example` }))
    writeFileSync(path.join(it.folder, 'token.json'), JSON.stringify({ ...many[0], others: many.slice(1) }))
    await token()
    expect([kept().site, kept().others.length]).toEqual([other, 3])
    // And revoked, the machine keeps none, whichever side is told of it
    it.noToken = { status: 401, body: { reason: 'revoked' } }
    const full = readFileSync(path.join(it.folder, 'token.json'))
    await expect(token(true)).rejects.toMatchObject({ code: 'unauthenticated' })
    expect(existsSync(path.join(it.folder, 'token.json'))).toBe(false)
    writeFileSync(path.join(it.folder, 'token.json'), full)
    expect((await it.it(['patch', 'board', '{"a":1}'], { IT_URL: one }).ended).error).toMatchObject({ code: 'unauthenticated' })
    expect(existsSync(path.join(it.folder, 'token.json'))).toBe(false)
  } finally {
    for (const [name, value] of [
      ['IT_HOME', was.home],
      ['IT_URL', was.url],
    ] as const)
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
  }
})
