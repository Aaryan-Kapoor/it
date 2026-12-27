// Which agent's conversation a command runs in, and whether what the person does
// arrives there by itself, by which way, and what the agent is to do. The program is asked as the full one asks it, with the
// marks each agent app sets, and a stand-in answers for the connector.
import { spawn } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { FIRST_WORDS } from '@it/protocol'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest'
import type { Stands } from './src/conversation'
import { HELP } from './src/help'
import { textOf } from './src/lib'
import { itForAgent } from './src/to-agent'
import { GUIDE } from './src/tour'
import { agentApp } from './test-it'
import { native } from './test-native'
import { CLAUDE, CODEX, OLD_CLAUDE, OPENCODE, PI } from './test-words'

type Route = { connected: boolean; chosen: boolean; listening: boolean; thread: string; runtime: string }
const TOKEN = 'a'.repeat(48)
const W = 'wabcdefghijklmnop'
const ID = '11111111-2222-4333-8444-555555555555'
/** What each app sets for the commands its agent runs, before It's add-on runs there and after. */
const claude = { CLAUDE_CODE_SESSION_ID: ID, CLAUDE_CODE_EXECPATH: '/home/someone/.local/share/claude/versions/2.1.321' }
const loaded = { ...claude, IT_HARNESS: 'claude-code', IT_SESSION: ID }
const codex = { CODEX_THREAD_ID: 'thread-1' }
const pi = { PI_SESSION_ID: 'pi-1' }
const opencode = { IT_HARNESS: 'opencode', IT_SESSION: 'ses_1' }

let home: string
let folder: string
/** What the connector says of the way there, or null where it cannot be asked. */
let route: Route | null
const way = (more: Partial<Route> = {}): Route => ({ connected: true, chosen: true, listening: false, thread: 'none', runtime: 'inactive', ...more })
const connector = http.createServer((req, res) => {
  const said = JSON.stringify(route ?? {})
  const status = route ? 200 : 404
  const seal = createHmac('sha256', TOKEN).update(`${req.headers['x-it-nonce']}\n${status}\n${said}`).digest('hex')
  req.resume().on('end', () => res.writeHead(status, { 'content-type': 'application/json', 'x-it-mac': seal }).end(said))
})
beforeAll(() => new Promise<void>((resolve) => connector.listen(0, '127.0.0.1', resolve)))
afterAll(() => void connector.close())
beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), 'it-conversation-'))
  folder = path.join(home, '.it')
  mkdirSync(folder)
  writeFileSync(path.join(folder, 'connector.json'), JSON.stringify({ port: (connector.address() as AddressInfo).port, token: TOKEN, pid: process.pid }))
  route = way()
})
afterEach(() => rmSync(home, { recursive: true, force: true }))

/** What it prints, run with these marks alone: as it stands, or by an OpenCode, whose program is one that Node runs. */
async function said(env: Record<string, string>, words: string[] = [], by: string[] = []): Promise<Stands> {
  const system = process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot! } : { PATH: '/usr/bin:/bin' }
  // It is the full program that asks, and above that the app is looked for
  const full = by.length ? agentApp(home, 'it-full') : []
  const [file, ...rest] = [...by, ...full, native, ...words]
  const child = spawn(file!, rest, {
    argv0: by.length ? undefined : FIRST_WORDS.stands,
    cwd: home,
    env: { ...system, HOME: home, USERPROFILE: home, IT_HOME: folder, DO_NOT_TRACK: '1', CALLED: FIRST_WORDS.stands, ...env },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  return JSON.parse(await textOf(child.stdout))
}
const stands = (env: Record<string, string>, page?: string, by?: string[]) => said(env, ['--arrives', ...(page ? [page] : [])], by)
const arrives = async (env: Record<string, string>, page?: string, by?: string[]) => (await stands(env, page, by)).arrives!
const it = () => {
  const was = process.env.IT_HOME
  process.env.IT_HOME = folder
  try {
    return itForAgent()
  } finally {
    if (was === undefined) delete process.env.IT_HOME
    else process.env.IT_HOME = was
  }
}
/** T3 Code is on this machine. */
const t3 = () => mkdirSync(path.join(home, '.t3', 'userdata'), { recursive: true })
const TELL_ONCE = (words: string) =>
  `Unless you have told the person already in this conversation, tell them this in your next message, word for word: “${words}”`

describe('which conversation a command runs in', () => {
  test('is the one its app names, with whether It’s add-on runs in it where the app lets that be told', async () => {
    expect(await said({})).toEqual({})
    expect(await said(claude)).toEqual({ harness: 'claude-code', id: ID, addon: false })
    expect(await said(loaded)).toEqual({ harness: 'claude-code', id: ID, addon: true })
    // Its own word for the conversation is believed over what the add-on last noted, and another app's pair says nothing of it
    expect(await said({ ...loaded, IT_SESSION: 'before' })).toEqual({ harness: 'claude-code', id: ID, addon: true })
    expect(await said(codex)).toEqual({ harness: 'codex', id: 'thread-1' })
    expect(await said(opencode)).toEqual({ harness: 'opencode', id: 'ses_1' })
    expect(await said({ HERMES_SESSION_ID: '20261006_005959_a9a014' })).toEqual({ harness: 'hermes', id: '20261006_005959_a9a014' })
    // A Pi without the add-on started from one with it inherits the outer one's name for its own conversation
    expect(await said(pi)).toEqual({ harness: 'pi', id: 'pi-1', addon: false })
    expect(await said({ ...pi, IT_PI_SESSION: 'pi-0' })).toMatchObject({ addon: false })
    expect(await said({ ...pi, IT_PI_SESSION: 'pi-1' })).toMatchObject({ addon: true })
  })

  test.skipIf(process.platform === 'win32')(
    'is of an OpenCode that has not loaded the add-on where that is the app nearest above it, and named nowhere else',
    async () => {
      const by = byOpenCode()
      expect(await said({}, [], by)).toEqual({ harness: 'opencode' })
      expect(await said(opencode, [], by)).toEqual({ harness: 'opencode', id: 'ses_1' })
      // From inside another app that OpenCode started, it is not OpenCode's
      expect(await said({}, [], [...by, ...agentApp(home, 'codex')])).toEqual({})
    },
  )
})

const byOpenCode = () => agentApp(home, 'opencode')

test('no help and no skill names what is between the two programs alone', () => {
  const skill = new URL('../../addons/skill/', import.meta.url)
  const read = readdirSync(skill, { recursive: true, encoding: 'utf8' }).filter((name) => name.endsWith('.md'))
  for (const text of [HELP, GUIDE, ...read.map((name) => readFileSync(new URL(name.replaceAll('\\', '/'), skill), 'utf8'))])
    expect(text).not.toMatch(/it conversation|--arrives|--tour\b|keep-run|end-run|with-it/)
})

describe('the workspace a command’s conversation was started for', () => {
  const started = (app: string, id?: string) => ({ IT_WORKSPACE: W, IT_WORKSPACE_FOR: app, ...(id ? { IT_WORKSPACE_SESSION: id } : {}) })
  test('is said in the conversation It started, for each app', async () => {
    for (const [app, marks] of [
      ['claude-code', loaded],
      ['codex', codex],
      ['pi', pi],
      ['opencode', opencode],
      ['hermes', { HERMES_SESSION_ID: 'h-1' }],
    ] as const)
      expect((await said({ ...marks, ...started(app, app === 'claude-code' ? ID : undefined) })).workspace, app).toBe(W)
  })

  test('is not taken by a conversation of another app, or another of the same one, started from inside it, which inherits what It gave', async () => {
    for (const env of [
      { ...started('claude-code', ID), ...claude, ...opencode },
      { ...started('claude-code', ID), CLAUDE_CODE_SESSION_ID: '3f6c2f0e-1a2b-4c3d-9e8f-000000000009' },
      // Which of the two ran the command cannot be told
      { ...started('codex'), ...codex, ...claude },
      started('codex'),
      { IT_WORKSPACE: W, ...codex },
    ])
      expect(await said(env)).not.toHaveProperty('workspace')
  })

  test('is nothing where its id is not of the shape It gives one', async () => {
    for (const id of ['', 'w123', 'wABCDEFGHIJKLMNOPQ', `w${'a'.repeat(33)}`, 'w1234567890123456\n'])
      expect(await said({ ...started('codex'), ...codex, IT_WORKSPACE: id }), id).not.toHaveProperty('workspace')
    for (const id of ['w1234567890abcdef', `w${'0'.repeat(32)}`]) expect((await said({ ...started('codex'), ...codex, IT_WORKSPACE: id })).workspace).toBe(id)
  })
})

describe('whether what the person does arrives by itself', () => {
  test('it does through the add-on where it is listening, and the agent is told to end its turn and not to wait', async () => {
    route = way({ listening: true, runtime: 'active' })
    for (const env of [loaded, codex]) {
      const one = await arrives(env, 'plan')
      expect(one).toMatchObject({ byItself: true, via: 'addon' })
      expect(one.next).toMatch(/^End your turn\. What the person does on this page/)
      expect(one.next).toContain(`Do not run \`${it()} wait\``)
    }
    expect((await arrives(loaded)).next).toContain('What the person does on your pages')
  })

  test('it does through a thread of T3 Code that holds the conversation, though the add-on is not running there or is turned off', async () => {
    for (const more of [{}, { connected: false }]) {
      route = way({ ...more, thread: 'held' })
      const one = await arrives(claude, 'plan')
      expect(one).toMatchObject({ byItself: true, via: 't3' })
      expect(one.next).toContain('through its thread of T3 Code')
      expect(one.next).not.toContain('/reload-plugins')
    }
  })

  test('in a conversation It started from a workspace it does by It reopening it, where no add-on or thread takes it first', async () => {
    const started = { ...codex, IT_WORKSPACE: W, IT_WORKSPACE_FOR: 'codex' }
    const one = await arrives(started, 'plan')
    expect(one).toMatchObject({ byItself: true, via: 'reopen' })
    expect(one.next).toMatch(/^End your turn\./)
    // What the person does on the page reopens it too, and what the page sends by itself waits for Auto-wake
    expect(one.next).toContain('with what they do on this page')
    expect(one.next).toContain('What the page sends by itself, with nobody at it, reaches you that way only where Auto-wake is on for Codex')
    expect(one.next).toContain(`Do not run \`${it()} wait\``)
    for (const [more, via] of [
      [{ listening: true, runtime: 'active' }, 'addon'],
      [{ thread: 'held' }, 't3'],
      // Nothing reaches an app that is not connected, or whose add-on cannot take clicks from this It
      [{ connected: false }, undefined],
      [{ runtime: 'incompatible' }, undefined],
    ] as const) {
      route = way(more)
      expect((await arrives(started, 'plan')).via).toBe(via)
    }
  })

  test('it does not where the app is not connected here, whatever else is so, or where its add-on cannot take clicks from this It', async () => {
    for (const more of [{}, { thread: 'held' }, { listening: true }]) {
      route = way({ connected: false, chosen: false, ...more })
      const one = await arrives(claude)
      expect(one.byItself).toBe(false)
      expect(one.next).toContain('It’s add-on for Claude Code is not connected on this machine')
      expect(one.next).not.toContain('/reload-plugins')
      expect(one.next).toContain(`\`${it()} wait --timeout 100\``)
    }
    route = way({ runtime: 'incompatible' })
    const one = await arrives(loaded)
    expect(one.byItself).toBe(false)
    expect(one.next).toContain(`\`${it()} status\``)
  })

  test('it cannot be told, and the agent is told to wait, wherever that is so', async () => {
    for (const [env, more] of [
      // The connector could not be asked
      [loaded, null],
      // T3 Code has not said whether a thread holds it
      [claude, { thread: 'unknown' }],
      // Hermes lets its add-on speak in some places only
      [{ HERMES_SESSION_ID: '20261108_120000_abcd' }, { listening: true }],
      // The add-on runs in this conversation and has not been heard from, or cannot be known to
      [loaded, {}],
      [codex, {}],
    ] as const) {
      route = more && way(more)
      const one = await arrives(env, 'plan')
      expect(one.byItself).toBe('unknown')
      expect(one).not.toHaveProperty('via')
      expect(one.next).toContain(`\`${it()} wait --id plan --timeout 100\``)
    }
    // Heard from under its id while not running here: another copy of the conversation has the add-on
    route = way({ listening: true })
    for (const env of [claude, pi]) expect((await arrives(env)).next).toContain('in another copy of it')
    expect(await stands({})).toEqual({})
  })

  test.runIf(process.platform === 'win32')('on Windows no command that is given names a bare it', async () => {
    for (const [env, more] of [
      [claude, null],
      [loaded, {}],
      [loaded, { runtime: 'incompatible' }],
      [loaded, { listening: true }],
    ] as const) {
      route = more && way(more)
      expect((await arrives(env, 'plan')).next).not.toMatch(/`it /)
    }
  })
})

describe('what is left for the person to do in the conversation', () => {
  const OLD = { ...claude, CLAUDE_CODE_EXECPATH: 'C:\\Users\\someone\\.local\\share\\claude\\versions\\2.1.286\\claude.exe' }
  test('in a Claude Code that has not loaded the add-on: to load it, or where it is too old for that, to start a new conversation', async () => {
    for (const [env, words] of [
      [claude, CLAUDE.alone],
      [{ ...claude, CLAUDE_CODE_EXECPATH: '/usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js' }, CLAUDE.alone],
      // The oldest that loads an add-on into an open conversation, and the one before it
      [{ ...claude, CLAUDE_CODE_EXECPATH: '/versions/2.1.287' }, CLAUDE.alone],
      [OLD, OLD_CLAUDE.alone],
    ] as const) {
      const one = await stands(env, 'plan')
      expect(one).toMatchObject({ tell: words, arrives: { byItself: false } })
      expect(one.arrives!.next).toContain(TELL_ONCE(words))
      expect(one.arrives!.next).toContain(`\`${it()} wait --id plan --timeout 100\``)
      expect(one).not.toHaveProperty('restarts')
      // It can load it as it goes on, which one that is too old cannot
      expect(one.asleep).toBe(words === CLAUDE.alone ? true : undefined)
    }
    expect(await stands(loaded)).not.toHaveProperty('tell')
  })

  test('in a thread of T3 Code what is so there, and both cases where It cannot tell whether a thread holds it', async () => {
    const each = async (env: Record<string, string>) => {
      const all: Record<string, string | undefined> = {}
      for (const [name, more] of [
        ['held', { thread: 'held' }],
        ['none', {}],
        ['unknown', { thread: 'unknown' }],
        ['unasked', null],
      ] as const) {
        route = more && way(more)
        all[name] = (await stands(env)).tell
      }
      return all
    }
    // T3 Code is not on this machine: no thread can hold it, whatever the connector could say
    expect(await each(claude)).toEqual({ held: CLAUDE.thread, none: CLAUDE.alone, unknown: CLAUDE.alone, unasked: CLAUDE.alone })
    expect(await each(codex)).toEqual({ held: CODEX.thread, none: CODEX.alone, unknown: CODEX.alone, unasked: CODEX.alone })
    t3()
    expect(await each(claude)).toEqual({ held: CLAUDE.thread, none: CLAUDE.alone, unknown: CLAUDE.either, unasked: CLAUDE.either })
    expect(await each(OLD)).toEqual({ held: OLD_CLAUDE.thread, none: OLD_CLAUDE.alone, unknown: OLD_CLAUDE.either, unasked: OLD_CLAUDE.either })
    expect(await each(codex)).toEqual({ held: CODEX.thread, none: CODEX.alone, unknown: CODEX.either, unasked: CODEX.either })
    // Pi has no thread of T3 Code
    expect(await each(pi)).toEqual({ held: PI, none: PI, unknown: PI, unasked: PI })
  })

  test('it is asleep only where typing the words is all there is between it and what the person does', async () => {
    for (const [more, asleep] of [
      [{}, true],
      [{ thread: 'held' }, undefined],
      [{ thread: 'unknown' }, undefined],
      [{ connected: false }, undefined],
      [{ listening: true }, undefined],
      [{ runtime: 'incompatible' }, undefined],
      [null, undefined],
    ] as const) {
      route = more && way(more)
      expect((await stands(claude)).asleep).toBe(asleep)
    }
    route = way()
    for (const env of [loaded, codex, pi]) expect(await stands(env)).not.toHaveProperty('asleep')
  })

  test('in a Codex that has yet to run It’s hooks: to start it again, said with each page, unless a thread of T3 Code holds it or Codex is not connected', async () => {
    for (const listening of [false, true]) {
      route = way({ listening })
      const one = await stands(codex, 'plan')
      expect(one).toMatchObject({ tell: CODEX.alone, restarts: true })
      expect(one.arrives!.next).toContain(TELL_ONCE(CODEX.alone))
    }
    t3()
    route = way({ thread: 'unknown' })
    const either = await stands(codex)
    expect(either).not.toHaveProperty('restarts')
    expect(either.arrives!.next).toContain(TELL_ONCE(CODEX.either))
    for (const more of [{ thread: 'held' }, { connected: false }]) {
      route = way(more)
      expect((await arrives(codex)).next).not.toContain('Codex again')
    }
    // Its hooks have run
    mkdirSync(path.join(folder, 'addons'))
    writeFileSync(path.join(folder, 'addons', 'codex.hooks-seen'), '')
    route = way()
    const ran = await stands(codex)
    expect(ran).not.toHaveProperty('tell')
    expect(ran.arrives!.next).not.toContain('Codex again')
  })

  test('in a Pi that has not loaded the add-on: to load it, where Pi is connected and the add-on can take clicks', async () => {
    const one = await arrives(pi, 'plan')
    expect(one.byItself).toBe(false)
    expect(one.next).toContain(TELL_ONCE(PI))
    expect(one.next).toContain(`\`${it()} wait --id plan --timeout 100\``)
    for (const [env, more] of [
      [{ ...pi, IT_PI_SESSION: 'pi-1' }, {}],
      [pi, { connected: false }],
      [pi, { runtime: 'incompatible' }],
      [pi, null],
    ] as const) {
      route = more && way(more)
      expect((await arrives(env)).next).not.toContain(PI)
    }
  })

  test.skipIf(process.platform === 'win32')('in an OpenCode that has not loaded it: to start OpenCode again, where that would help', async () => {
    const by = byOpenCode()
    for (const runtime of ['inactive', 'unverified']) {
      route = way({ runtime })
      const one = await arrives({}, 'ping', by)
      expect(one.byItself).toBe(false)
      expect(one.next).toContain(TELL_ONCE(OPENCODE))
      expect(one.next).toContain(`\`${it()} update ping\` or \`${it()} wait --id ping\``)
    }
    for (const [more, byItself, words] of [
      [{ connected: false }, false, 'It’s add-on for OpenCode is not connected on this machine'],
      [{ runtime: 'incompatible' }, false, `\`${it()} status\``],
      // One that has loaded the add-on is heard from, which may be this one; or the connector could not be asked
      [{ runtime: 'active' }, 'unknown', 'It cannot tell which conversation'],
      [null, 'unknown', 'It cannot tell which conversation'],
    ] as const) {
      route = more && way(more)
      const one = await arrives({}, 'ping', by)
      expect(one.byItself).toBe(byItself)
      expect(one.next).toContain(words)
      expect(one.next).not.toContain(OPENCODE)
    }
  })

  test('nothing in Hermes or a loaded OpenCode, which do not let It tell whether the add-on is there', async () => {
    for (const env of [{ HERMES_SESSION_ID: 'h' }, opencode]) expect(await stands(env)).not.toHaveProperty('tell')
  })

  test('the words are short and in the agent’s voice, as an agent passes them on as they stand', () => {
    for (const [lines, most] of [
      [[CLAUDE.alone, CLAUDE.thread, OLD_CLAUDE.alone, OLD_CLAUDE.thread, CODEX.thread, PI, OPENCODE], 160],
      [[CODEX.alone, CLAUDE.either, OLD_CLAUDE.either], 280],
    ] as const)
      for (const line of lines) {
        expect(line.length).toBeLessThan(most)
        expect(line).not.toMatch(/\bagent\b|\bIt’s add-on is not running\b/)
      }
  })
})

describe('what the docs say of a Codex that was open while It was set up', () => {
  const doc = (name: string) => readFileSync(new URL(`../../docs/${name}`, import.meta.url), 'utf8')
  test('troubleshooting has a section for a Codex that asks before every `it` command, which says to start it again, and why', () => {
    const text = doc('troubleshooting.md')
    const at = text.indexOf('## Codex asks before every `it` command\n')
    expect(at).toBeGreaterThan(-1)
    const section = text.slice(at, text.indexOf('\n## ', at + 1))
    // What ends the asking, in the words setup gives, and what brings the conversation back
    expect(section).toContain('Quit Codex and start it again')
    expect(section).toContain('"Trust all and continue"')
    expect(CODEX.alone).toContain('“Trust all and continue”')
    expect(section).toContain('`codex resume --last`')
    expect(CODEX.alone).toContain('`codex resume --last`')
    // Why: Codex reads the rule and asks about the hooks only as it starts
    expect(section).toMatch(/only as it starts/)
    // What goes on asking afterwards, so that nobody takes it for the same fault
    expect(section).toContain('`it save`')
    // A thread of T3 Code has nothing to approve, as setup says there
    expect(section).toContain('In a thread of T3 Code there is nothing to approve')
    expect(section).toContain('(add-ons.md#codex)')
  })

  test('the Codex section of the add-ons page says the same of the conversation that installed It', () => {
    const text = doc('add-ons.md')
    const said = text.split('\n').find((line) => line.startsWith('**A Codex that was open while It was set up.**'))
    expect(said).toContain('asks you to approve every `it` command')
    expect(said).toContain("runs none of It's hooks")
    expect(said).toContain('Quit Codex and start it again')
    expect(said).toContain('`codex resume --last`')
    expect(said).toContain('leave the tour until Codex is back')
    expect(text).toContain('In T3 Code, Codex never asks, and nothing needs approving there')
  })
})
