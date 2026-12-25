// `it mcp`: the protocol itself against commands that are stood in for, and then the built
// program over its real standard input and output.
import { type ChildProcess, spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { PassThrough, Writable } from 'node:stream'
import { afterEach, describe, expect, it } from 'vitest'
import { OPTIONS, optionsFor, parse } from './src/args'
import {
  conversationEnv,
  GUIDE_FOR_TOOLS,
  MCP_MODERN,
  MCP_REVISIONS,
  PRINTED_MOST,
  plainEnv,
  published,
  type Ran,
  RUNNING_MOST,
  type Run,
  result,
  runner,
  STATE_MOST,
  serveMcp,
  sessionFrom,
  sessionNamed,
  TOOLS,
  WAIT_MOST,
} from './src/mcp'

type Json = Record<string, any>

/** A client on a pair of streams: sends a message, and waits for the one that answers it. */
function client(run: Run) {
  const input = new PassThrough()
  const output = new PassThrough()
  const heard: Json[] = []
  const batches: Json[][] = []
  const waiting: (() => void)[] = []
  createInterface({ input: output }).on('line', (line) => {
    const message = JSON.parse(line) as Json | Json[]
    if (Array.isArray(message)) batches.push(message)
    else heard.push(message)
    for (const each of waiting.splice(0)) each()
  })
  let ended = false
  const named: string[] = []
  const server = serveMcp({ input, output, run, version: '9.9.9', client: (name) => named.push(name), done: () => (ended = true) })
  let next = 0
  const until = (found: (message: Json) => boolean) =>
    new Promise<Json>((resolve) => {
      const look = () => {
        const one = heard.find(found)
        if (one) return resolve(one)
        waiting.push(look)
      }
      look()
    })
  return {
    heard,
    batches,
    named,
    server,
    input,
    output,
    ended: () => ended,
    notify: (method: string, params: Json = {}) => input.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`),
    raw: (line: string) => input.write(`${line}\n`),
    until,
    ask: (method: string, params: Json = {}) => {
      const id = ++next
      input.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
      return until((m) => m.id === id)
    },
    close: () => input.end(),
  }
}

/** Commands that are stood in for: each run is recorded, and answered as the test says. */
function commands(answer: (words: string[]) => Ran | Promise<Ran> = () => ({ code: 0, stdout: '{"ok":true}\n', stderr: '' })) {
  const ran: { words: string[]; stdin?: string; plain?: boolean }[] = []
  const run: Run = async (words, opts) => {
    ran.push({ words, ...(opts?.stdin !== undefined ? { stdin: opts.stdin } : {}), ...(opts?.plain ? { plain: true } : {}) })
    return answer(words)
  }
  return { ran, run }
}

/** What a request of the revision with no handshake carries beside what it asks. */
const modern = (revision: string = MCP_MODERN[0], more: Json = {}) => ({
  _meta: { 'io.modelcontextprotocol/protocolVersion': revision, 'io.modelcontextprotocol/clientInfo': { name: 'Dot Runner', version: '1' }, ...more },
})

/** Each tool with what it is given, the words its command gets, and what is piped to it. */
const CALLS: [string, Json, string[], string?][] = [
  ['it_guide', {}, ['skill']],
  ['it_guide', { topic: 'page' }, ['help', 'page']],
  ['it_status', {}, ['status']],
  [
    'it_create',
    { title: 'Deploy plan', id: 'plan', html: '<p>hello</p>', state: { step: 1 }, open: true, onId: 'd1' },
    ['create', '--id=plan', '--state={"step":1}', '--open', '--on-id=d1', '--', 'Deploy plan'],
    '<p>hello</p>',
  ],
  [
    'it_create',
    { title: 'T', id: 'plan', html: '<p></p>', take: true, everywhere: true },
    ['create', '--id=plan', '--open', '--everywhere', '--take', '--', 'T'],
    '<p></p>',
  ],
  ['it_update', { id: 'plan', html: '<b>2</b>', title: 'Two', take: true }, ['update', '--title=Two', '--take', '--', 'plan'], '<b>2</b>'],
  ['it_state', { id: 'plan' }, ['state', '--', 'plan']],
  ['it_patch', { id: 'plan', patch: { a: null }, ifRevision: 3 }, ['patch', '--if-revision=3', '--', 'plan'], '{"a":null}'],
  ['it_patch', { id: 'plan', patch: { a: 1 }, replace: true }, ['patch', '--replace', '--', 'plan'], '{"a":1}'],
  ['it_say', { id: 'plan', text: 'On it.' }, ['say', '--', 'plan', 'On it.']],
  ['it_say', { id: 'plan' }, ['say', '--', 'plan']],
  ['it_say', { id: 'plan', text: '' }, ['say', '--', 'plan']],
  ['it_open', { id: 'plan', on: 'Kitchen' }, ['open', '--on=Kitchen', '--', 'plan']],
  ['it_open', { id: 'plan', take: true }, ['open', '--', 'plan']],
  ['it_patch', { id: 'plan', patch: { a: 1 }, ack: 'a1' }, ['patch', '--ack=a1', '--', 'plan'], '{"a":1}'],
  ['it_displays', {}, ['displays']],
  ['it_look', {}, ['look']],
  ['it_look', { on: 'Kitchen' }, ['look', '--on=Kitchen']],
  ['it_view', { do: 'zoom', target: '--sales', by: 2, onId: 'd1' }, ['view', '--on-id=d1', '--by=2', '--', 'zoom', '--sales']],
  ['it_view', { do: 'zoom', area: { x: -5, y: 0, width: 10, height: 20 }, id: 'plan' }, ['view', '--id=plan', '--area=-5,0,10,20', '--', 'zoom']],
  ['it_view', { do: 'scroll', to: 'down' }, ['view', '--', 'scroll', 'down']],
  ['it_view', { do: 'home' }, ['view', '--', 'home']],
  ['it_notify', { text: 'Ready', id: 'plan', on: 'Kitchen' }, ['notify', '--id=plan', '--on=Kitchen', '--', 'Ready']],
  ['it_list', {}, ['list']],
  ['it_list', { find: 'workout plan', most: 5 }, ['list']],
  ['it_read', { id: 'plan' }, ['read', '--', 'plan']],
  ['it_source', { id: 'plan' }, ['read-source', '--', 'plan']],
  ['it_wait', { id: 'plan', timeout: 5 }, ['wait', '--id=plan', '--timeout=5']],
  ['it_wait', {}, ['wait', '--timeout=25']],
  ['it_actions', {}, ['actions']],
  ['it_actions', { id: 'plan', after: 0 }, ['actions', '--id=plan', '--after=0']],
  ['it_action', { action: 'a1' }, ['action', 'a1']],
  ['it_ack', { action: 'a1', failed: true }, ['ack', '--failed', '--', 'a1']],
]

describe('what publishing a page says', () => {
  const ran = { code: 0, stdout: JSON.stringify({ id: 'plan', url: 'http://x', arrives: { byItself: false, next: 'run `it wait`' } }), stderr: '' }
  const arrives = (covered: 'page' | 'all' | undefined, can: boolean) => JSON.parse(published(ran, covered, can, 'plan').stdout).arrives
  it('tells this agent how what is done on it arrives here, and leaves a failure as it is', () => {
    // Another chat may be the one that subscribed to every page: it is told how to hear this one itself
    expect(arrives('all', true)).toEqual({
      byItself: true,
      next: expect.stringMatching(/If that was you, end your turn.*If it was not, subscribe now to `it.action` with `page` "plan"/),
    })
    expect(arrives('page', true)).toEqual({
      byItself: true,
      next: expect.stringMatching(/^What the person does on this page wakes the chat that subscribed to it/),
    })
    expect(arrives(undefined, true)).toEqual({ byItself: false, next: expect.stringMatching(/subscribe now to `it.action`.*`it_wait`/) })
    expect(arrives(undefined, false).next).toMatch(/^Call `it_wait`/)
    expect(JSON.parse(published(ran, 'all', true).stdout)).toMatchObject({ id: 'plan', url: 'http://x' })
    for (const other of [
      { code: 1, stdout: ran.stdout, stderr: '' },
      { code: 0, stdout: 'not json', stderr: '' },
      { code: 0, stdout: '{"id":"plan"}', stderr: '' },
    ])
      expect(published(other, 'all', true)).toEqual(other)
  })
})

describe('a list of pages', () => {
  const pages = Array.from({ length: 60 }, (_, n) => ({
    id: `page-${n}`,
    title: `Page ${n}`,
    agent: 'codex',
    updatedAt: 1000 - n,
    pending: 0,
    order: [n],
    session: { harness: 'codex', id: 'x' },
  }))
  pages[50] = { ...pages[50]!, id: 'workout', title: 'My Workout plan', agent: 'dot', pending: 2 }
  const list = async (args: Json) => {
    const c = client(async () => ({ code: 0, stdout: JSON.stringify(pages), stderr: '' }))
    const { result } = await c.ask('tools/call', { name: 'it_list', arguments: args })
    expect(JSON.parse(result.content[0].text)).toEqual(result.structuredContent)
    return result.structuredContent
  }
  it('has the newest few, with what tells one from another and how many there are, and those a person names by some words', async () => {
    const all = await list({})
    expect([all.pages.length, all.found, all.of]).toEqual([40, 60, 60])
    expect(all.pages[0]).toEqual({ id: 'page-0', title: 'Page 0', agent: 'codex', updatedAt: 1000 })
    expect(await list({ find: 'plan  WORKOUT' })).toEqual({
      pages: [{ id: 'workout', title: 'My Workout plan', agent: 'dot', updatedAt: 950, pending: 2 }],
      found: 1,
      of: 60,
    })
    expect((await list({ find: 'page', most: 3 })).pages.map((p: Json) => p.id)).toEqual(['page-0', 'page-1', 'page-2'])
    expect(await list({ find: 'nothing' })).toEqual({ pages: [], found: 0, of: 60 })
  })
})

describe('the MCP server', () => {
  it('answers a client that begins with the revision it asked for, or the newest it has', async () => {
    const c = client(commands().run)
    const known = await c.ask('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'Claude Desktop', version: '1' } })
    expect(known.result.protocolVersion).toBe('2025-03-26')
    expect(known.result.serverInfo).toEqual({ name: 'it', title: 'It', version: '9.9.9' })
    // Tools and nothing else: no resource is served, and no subscription
    expect(known.result.capabilities).toEqual({ tools: { listChanged: false } })
    expect(known.result.resultType).toBeUndefined()
    expect(known.result.instructions.length).toBeLessThanOrEqual(512)
    expect(c.named).toEqual(['Claude Desktop'])
    expect((await c.ask('initialize', { protocolVersion: '2025-11-25' })).result.protocolVersion).toBe('2025-11-25')
    expect((await c.ask('initialize', { protocolVersion: '1999-01-01' })).result.protocolVersion).toBe(MCP_REVISIONS[0])
    expect((await c.ask('ping')).result).toEqual({})
    expect((await c.ask('resources/subscribe', { uri: 'it://page/plan/actions' })).error.code).toBe(-32601)
  })

  it('answers a client that has no handshake and says its revision in each request', async () => {
    const { ran, run } = commands()
    const c = client(run)
    // Asked before anything else, with or without the revision
    const found = (await c.ask('server/discover', modern())).result
    expect(found).toMatchObject({
      resultType: 'complete',
      supportedVersions: [...MCP_MODERN, ...MCP_REVISIONS],
      capabilities: { tools: {} },
      ttlMs: 3_600_000,
      cacheScope: 'public',
      _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'it', title: 'It', version: '9.9.9' } },
    })
    expect((await c.ask('server/discover')).result.resultType).toBe('complete')
    const listed = (await c.ask('tools/list', modern())).result
    expect([listed.resultType, listed.tools.length, listed.ttlMs, listed.cacheScope]).toEqual(['complete', TOOLS.length, 3_600_000, 'public'])
    const called = (await c.ask('tools/call', { name: 'it_state', arguments: { id: 'plan' }, ...modern() })).result
    expect(called.resultType).toBe('complete')
    expect(called.structuredContent).toEqual({ ok: true })
    expect(ran.map((r) => r.words)).toEqual([['state', '--', 'plan']])
    expect(c.named[0]).toBe('Dot Runner')
    // A revision it does not have is refused with the ones it has, as that revision says, and nothing runs
    const refused = await c.ask('tools/call', { name: 'it_state', arguments: { id: 'plan' }, ...modern('2030-01-01') })
    expect(refused.error).toEqual({
      code: -32022,
      message: 'Unsupported protocol version',
      data: { supported: [...MCP_MODERN, ...MCP_REVISIONS], requested: '2030-01-01' },
    })
    expect(ran).toHaveLength(1)
  })

  it('lists a tool for each command an agent uses, each with a schema that takes nothing unnamed and says truly what it changes', async () => {
    const c = client(commands().run)
    const { tools } = (await c.ask('tools/list')).result
    expect(tools.map((t: Json) => t.name)).toEqual([
      'it_guide',
      'it_status',
      'it_create',
      'it_update',
      'it_state',
      'it_patch',
      'it_say',
      'it_open',
      'it_displays',
      'it_look',
      'it_view',
      'it_notify',
      'it_list',
      'it_read',
      'it_source',
      'it_wait',
      'it_actions',
      'it_action',
      'it_ack',
    ])
    for (const tool of tools) {
      expect([tool.name, tool.inputSchema.type, tool.inputSchema.additionalProperties]).toEqual([tool.name, 'object', false])
      // A list of what is needed is left out where nothing is
      if ('required' in tool.inputSchema) expect(tool.inputSchema.required.length).toBeGreaterThan(0)
      expect(tool.description.length).toBeGreaterThan(20)
      expect(/^[a-z_]{1,64}$/.test(tool.name)).toBe(true)
    }
    const hints = (name: string) => tools.find((t: Json) => t.name === name).annotations
    expect(tools.filter((t: Json) => t.annotations.readOnlyHint).map((t: Json) => t.name)).toEqual(TOOLS.filter((t) => t.reads).map((t) => t.name))
    expect(TOOLS.filter((t) => !t.reads).map((t) => t.name)).toEqual([
      'it_create',
      'it_update',
      'it_patch',
      'it_say',
      'it_open',
      'it_view',
      'it_notify',
      'it_wait',
      'it_ack',
    ])
    // A page's state has no earlier versions, so changing it is the one thing here that puts something out of reach
    expect(tools.filter((t: Json) => t.annotations.destructiveHint).map((t: Json) => t.name)).toEqual(['it_patch'])
    expect([hints('it_ack').idempotentHint, hints('it_wait').idempotentHint, hints('it_create').idempotentHint]).toEqual([true, false, false])
  })

  it('gives each tool its command, with what may be long piped in', async () => {
    const { ran, run } = commands()
    const c = client(run)
    for (const [name, args] of CALLS) expect([name, (await c.ask('tools/call', { name, arguments: args })).result.isError]).toEqual([name, undefined])
    expect(ran.map((r) => r.words)).toEqual(CALLS.map(([, , words]) => words))
    expect(ran.map((r) => r.stdin)).toEqual(CALLS.map(([, , , stdin]) => stdin))
    // Showing a page leaves it whose it was, by running as no conversation's, unless the agent was asked to take it
    expect(ran.filter((r) => r.plain).map((r) => r.words)).toEqual([['open', '--on=Kitchen', '--', 'plan']])
  })

  it('gives each command words that the command itself reads as they were meant, whatever a value begins with', () => {
    for (const [name, , words] of CALLS) {
      const read = parse(words.slice(1))
      // Every switch is one the command takes
      expect(() => optionsFor(words[0], read)).not.toThrow()
      expect([name, Object.keys(read.flags).every((flag) => OPTIONS[words[0]!]!.includes(flag))]).toEqual([name, true])
    }
    const tool = (name: string) => TOOLS.find((t) => t.name === name)!
    // What stands by itself comes after `--`, and a value is written with its name: neither is read as a switch
    const said = parse(tool('it_say').words({ id: 'plan', text: '--json' }).words.slice(1))
    expect([said._, said.flags]).toEqual([['plan', '--json'], {}])
    const listed = parse(tool('it_say').words({ id: 'plan', text: '- a list item' }).words.slice(1))
    expect(listed._).toEqual(['plan', '- a list item'])
    const made = parse(tool('it_create').words({ title: '--take', id: '--all', html: '<p></p>', on: '--everywhere' }).words.slice(1))
    expect([made._, made.flags]).toEqual([['--take'], { id: '--all', open: true, on: '--everywhere' }])
    const shown = parse(tool('it_open').words({ id: '--everywhere' }).words.slice(1))
    expect([shown._, shown.flags]).toEqual([['--everywhere'], {}])
  })

  it('refuses, before any command runs, what is not what a tool takes, a starting state too long for a command line, and a wait longer than a client keeps a call', async () => {
    const { ran, run } = commands()
    const c = client(run)
    const refused: [string, Json][] = [
      ['it_create', { title: 'T', id: 'plan', html: '' }],
      ['it_create', { title: 'T', id: 'plan', html: '<p></p>', file: '/etc/passwd' }],
      ['it_create', { title: 'T', id: 'plan', html: '<p></p>', state: 'x' }],
      ['it_create', { title: 'T', id: 'plan', html: '<p></p>', state: { big: 'x'.repeat(STATE_MOST) } }],
      ['it_create', { title: '', id: 'plan', html: '<p></p>' }],
      ['it_open', { id: 'plan', on: 'A', everywhere: true }],
      ['it_patch', { id: 'plan', patch: [1] }],
      ['it_patch', { id: 'plan', patch: {}, ifRevision: -1 }],
      ['it_wait', { timeout: WAIT_MOST + 1 }],
      ['it_actions', { after: 3 }],
      ['it_action', { action: '--all' }],
      ['it_say', { id: 'a\0b' }],
      ['it_state', {}],
    ]
    for (const [name, args] of refused) {
      const answer = await c.ask('tools/call', { name, arguments: args })
      expect([name, args, answer.result?.isError]).toEqual([name, args, true])
      expect(JSON.parse(answer.result.content[0].text).error.code).toBe('invalid')
    }
    expect(ran).toEqual([])
    expect((await c.ask('tools/call', { name: 'it_serve', arguments: {} })).error.code).toBe(-32602)
  })

  it('hands a failed command back as an error with what the command said, and never as a failure of the protocol', async () => {
    const said = '{"note":"a note"}\n{"error":{"code":"conflict","message":"That id is another conversation\'s page."}}\n'
    const c = client(commands(() => ({ code: 1, stdout: '', stderr: said })).run)
    const answer = await c.ask('tools/call', { name: 'it_create', arguments: { title: 'T', id: 'plan', html: '<p></p>' } })
    expect(answer.error).toBeUndefined()
    expect(answer.result.isError).toBe(true)
    expect(answer.result.structuredContent.error.code).toBe('conflict')
  })

  it('stops a call the client gives up and does not answer it, and hands an action that call had taken by then to the next one that waits', async () => {
    const gave: Ran[] = [
      { code: 1, stdout: '', stderr: '' },
      { code: 0, stdout: '{"timedOut":true}\n', stderr: '' },
      { code: 0, stdout: '{"id":"a1","page":"plan","name":"approve"}\n', stderr: '' },
    ]
    let stopped = 0
    let started = 0
    const run: Run = (_words, opts) =>
      new Promise((resolve) => {
        const mine = gave[started++]!
        opts?.signal?.addEventListener('abort', () => {
          stopped++
          resolve(mine)
        })
      })
    const c = client(run)
    const giveUp = async (id: string, args: Json) => {
      c.raw(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'it_wait', arguments: args } }))
      c.notify('notifications/cancelled', { requestId: id })
      expect((await c.ask('ping')).result).toEqual({})
      await new Promise((r) => setTimeout(r, 20))
      expect(c.heard.find((m) => m.id === id)).toBeUndefined()
    }
    // Stopped before it took anything: nothing is kept
    await giveUp('w1', {})
    // Stopped as its time ran out: that is no action
    await giveUp('w2', {})
    // Stopped as it printed an action: the action is the agent's by then, and would be given to nobody
    await giveUp('w3', { id: 'plan' })
    expect([started, stopped]).toEqual([3, 3])
    // A wait on another page is not given it, and runs
    c.raw(JSON.stringify({ jsonrpc: '2.0', id: 'w4', method: 'tools/call', params: { name: 'it_wait', arguments: { id: 'other' } } }))
    await new Promise((r) => setTimeout(r, 20))
    expect(started).toBe(4)
    // The next wait on that page, or on any, is given it at once and runs nothing
    const next = await c.ask('tools/call', { name: 'it_wait', arguments: { id: 'plan' } })
    expect(next.result.structuredContent).toEqual({ id: 'a1', page: 'plan', name: 'approve' })
    expect(started).toBe(4)
    c.server.stop()
  })

  it('answers several messages sent as one line with one line, as the earlier revisions allow', async () => {
    const c = client(commands().run)
    c.raw(
      JSON.stringify([
        { jsonrpc: '2.0', id: 'b1', method: 'ping' },
        { jsonrpc: '2.0', method: 'notifications/initialized' },
        { jsonrpc: '2.0', id: 'b2', method: 'tools/call', params: { name: 'it_list', arguments: {} } },
      ]),
    )
    c.raw('[]')
    expect((await c.until((m) => m.error?.code === -32600)).id).toBeNull()
    await new Promise((r) => setTimeout(r, 20))
    expect(c.batches).toHaveLength(1)
    expect(c.batches[0]!.map((m) => m.id).sort()).toEqual(['b1', 'b2'])
    expect(c.batches[0]!.find((m) => m.id === 'b2')!.result.structuredContent).toEqual({ ok: true })
  })

  it('runs only so many commands at once, and one call under an id at a time', async () => {
    const release: (() => void)[] = []
    const run: Run = () => new Promise((resolve) => release.push(() => resolve({ code: 0, stdout: '{}\n', stderr: '' })))
    const c = client(run)
    const call = (id: string) => c.raw(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'it_list', arguments: {} } }))
    for (let n = 0; n < RUNNING_MOST; n++) call(`r${n}`)
    await new Promise((r) => setTimeout(r, 20))
    expect(release).toHaveLength(RUNNING_MOST)
    call('r0')
    expect((await c.until((m) => m.id === 'r0')).error.code).toBe(-32600)
    const over = await c.ask('tools/call', { name: 'it_list', arguments: {} })
    expect(JSON.parse(over.result.content[0].text).error.code).toBe('busy')
    expect(release).toHaveLength(RUNNING_MOST)
    for (const each of release) each()
    expect((await c.until((m) => m.id === 'r1')).result.isError).toBeUndefined()
  })

  it('answers a line that is no message, and a method it does not have, as the protocol says', async () => {
    const c = client(commands().run)
    c.raw('not json')
    expect((await c.until((m) => m.error?.code === -32700)).id).toBeNull()
    expect((await c.ask('sampling/createMessage')).error.code).toBe(-32601)
    // A notification is never answered
    c.notify('notifications/initialized')
    expect((await c.ask('ping')).result).toEqual({})
    expect(c.heard.filter((m) => m.id === undefined && !m.method)).toEqual([])
  })

  it('stops when the client is gone, whether its input ends or nothing can be written to it', async () => {
    let stopped = 0
    const hung: Run = (_words, opts) =>
      new Promise((resolve) =>
        opts?.signal?.addEventListener('abort', () => {
          stopped++
          resolve({ code: 1, stdout: '', stderr: '' })
        }),
      )
    const ending = client(hung)
    ending.raw(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'it_wait', arguments: {} } }))
    await new Promise((r) => setTimeout(r, 20))
    ending.close()
    await new Promise((r) => setTimeout(r, 20))
    expect([ending.ended(), stopped]).toEqual([true, 1])
    // A client that closed its end: the write fails, and that is the end and no fault
    const input = new PassThrough()
    const output = new Writable({ write: (_chunk, _encoding, done) => done() })
    let ended = false
    serveMcp({ input, output, run: hung, version: '9.9.9', done: () => (ended = true) })
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'it_wait', arguments: {} } })}\n`)
    await new Promise((r) => setTimeout(r, 20))
    output.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }))
    await new Promise((r) => setTimeout(r, 20))
    expect([ended, stopped, input.destroyed]).toEqual([true, 2, true])
  })

  it('reads what a command printed as JSON where it is JSON, hands on the notes beside it, and hands back nothing of what was too long to keep whole', () => {
    expect(result({ code: 0, stdout: '[1,2]\n', stderr: '' }).structuredContent).toEqual({ items: [1, 2] })
    expect(result({ code: 0, stdout: '# It\n', stderr: '' })).toEqual({ content: [{ type: 'text', text: '# It' }] })
    expect(result({ code: 0, stdout: '', stderr: '' })).toEqual({ content: [{ type: 'text', text: 'Done.' }] })
    expect(result({ code: 3, stdout: '', stderr: '' })).toEqual({ content: [{ type: 'text', text: 'The command failed with code 3.' }], isError: true })
    // What a command that worked wrote beside its result is for the agent too
    expect(result({ code: 0, stdout: '[]\n', stderr: 'Older actions wait on this page.\n' }).content).toEqual([
      { type: 'text', text: '[]' },
      { type: 'text', text: 'Older actions wait on this page.' },
    ])
    const long = result({ code: 0, stdout: '{"state":"x', stderr: '', cut: true })
    expect([long.isError, long.structuredContent, JSON.parse((long.content as Json[])[0]!.text).error.code]).toEqual([true, undefined, 'too_large'])
    // The guide is the skill with what is different for an agent with tools first, and without the lines that name it to an agent app
    const guide = TOOLS.find((t) => t.name === 'it_guide')!
    const given = (result({ code: 0, stdout: '---\nname: it\ndescription: x\n---\n\n# It\n', stderr: '' }, guide.says).content as Json[])[0]!.text
    expect(given).toBe(`${GUIDE_FOR_TOOLS}# It`)
    for (const tool of TOOLS) if (!['it_guide', 'it_source'].includes(tool.name)) expect(GUIDE_FOR_TOOLS).toContain(`\`${tool.name}\``)
  })

  it("marks its commands as its own conversation's and takes off every other app's mark, and names the conversation after the client where the person named none", () => {
    const from = {
      PATH: '/bin',
      CODEX_THREAD_ID: 'c',
      CLAUDE_CODE_SESSION_ID: 's',
      PI_SESSION_ID: 'p',
      IT_PI_SESSION: 'p',
      IT_HARNESS: 'claude-code',
      IT_SESSION: 's',
      IT_HOME: '/h',
    }
    expect(conversationEnv('desk', from)).toEqual({ PATH: '/bin', IT_HOME: '/h', IT_HARNESS: 'mcp', IT_SESSION: 'desk' })
    expect(plainEnv(from)).toEqual({ PATH: '/bin', IT_HOME: '/h' })
    expect(['desk', 'dot.work-1', 'a_b'].map(sessionNamed)).toEqual([true, true, true])
    expect(['', '-x', 'a b', 'a/b', 'x'.repeat(101)].map(sessionNamed)).toEqual([false, false, false, false, false])
    expect(['claude-code', 'Claude Desktop', 'Cursor (vscode)', ' --x ', '!!!', 'x'.repeat(200)].map(sessionFrom)).toEqual([
      'claude-code',
      'claude-desktop',
      'cursor-vscode',
      'x',
      undefined,
      'x'.repeat(64),
    ])
  })
})

describe('the commands the MCP server runs', () => {
  // A program that says what it was started with, in place of `it`
  const says = `let piped='';process.stdin.on('data',(d)=>piped+=d).on('end',()=>{const big=process.argv.includes('big');console.error('a note');process.stdout.write(big?'x'.repeat(${PRINTED_MOST}+10):JSON.stringify({words:process.argv.slice(1),harness:process.env.IT_HARNESS??null,session:process.env.IT_SESSION??null,codex:process.env.CODEX_THREAD_ID??null,piped:piped.length}))});if(process.argv.includes('hang'))setInterval(()=>{},1000)`
  const program = [process.execPath, '-e', says]
  const from = { ...process.env, CODEX_THREAD_ID: 'thread', IT_HARNESS: 'codex', IT_SESSION: 'thread' }

  it("are started with the words as they are, in the conversation that is the server's as each one starts, with what is piped to them whole", async () => {
    let session = 'first'
    const { run } = runner(() => session, program, from)
    const first = await run(['say', '--', 'plan', '$(id) "quoted" ; rm'], { stdin: 'x'.repeat(300_000) })
    expect(first.code).toBe(0)
    expect(JSON.parse(first.stdout)).toEqual({
      words: ['say', '--', 'plan', '$(id) "quoted" ; rm'],
      harness: 'mcp',
      session: 'first',
      codex: null,
      piped: 300_000,
    })
    expect(first.stderr.trim()).toBe('a note')
    session = 'second'
    expect(JSON.parse((await run(['list'], { stdin: '' })).stdout).session).toBe('second')
    // Run as no conversation's
    expect(JSON.parse((await run(['open'], { stdin: '', plain: true })).stdout)).toMatchObject({ harness: null, session: null, codex: null })
  })

  it('are stopped when the call is given up or takes too long, and say so where they print more than is kept or cannot be started', async () => {
    const { run } = runner(() => 's', program, from)
    const stopping = new AbortController()
    const waited = run(['hang'], { signal: stopping.signal })
    setTimeout(() => stopping.abort(), 100)
    expect((await waited).code).not.toBe(0)
    expect((await run(['hang'], { ms: 100 })).code).not.toBe(0)
    const big = await run(['big'], { stdin: '' })
    expect([big.cut, result(big).isError]).toEqual([true, true])
    const none = await runner(() => 's', ['/no/such/program'], from).run(['list'])
    expect([none.code !== 0, result(none).isError]).toEqual([true, true])
    // A word the system will not take on a command line is refused as the tool's error, and nothing is thrown
    const long = await run(['x'.repeat(3_000_000)])
    expect([long.code !== 0, result(long).isError]).toEqual([true, true])
  })
})

describe('the built program as an MCP server', () => {
  const cli = path.resolve('packages/cli/dist/it.mjs')
  let child: ChildProcess | undefined
  let folder: string | undefined
  afterEach(() => {
    child?.kill()
    if (folder) rmSync(folder, { recursive: true, force: true })
  })

  it('speaks the protocol on its standard output and nothing else, and ends when its input does', async () => {
    folder = mkdtempSync(path.join(os.tmpdir(), 'it-mcp-'))
    // A folder of its own with no It in it: every tool that asks It anything is refused by the command itself
    child = spawn(process.execPath, [cli, 'mcp', '--session', 'test'], {
      env: { ...process.env, IT_HOME: folder, IT_TELEMETRY_ENABLED: 'false' },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    const heard: Json[] = []
    const lines: string[] = []
    const waiting: (() => void)[] = []
    createInterface({ input: child.stdout! }).on('line', (line) => {
      lines.push(line)
      heard.push(JSON.parse(line))
      for (const each of waiting.splice(0)) each()
    })
    const ask = (id: number, method: string, params: Json = {}) => {
      child!.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
      return new Promise<Json>((resolve) => {
        const look = () => {
          const one = heard.find((m) => m.id === id)
          if (one) return resolve(one)
          waiting.push(look)
        }
        look()
      })
    }
    const begun = await ask(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } })
    expect(begun.result.protocolVersion).toBe('2025-06-18')
    child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`)
    expect((await ask(2, 'tools/list')).result.tools).toHaveLength(TOOLS.length)
    // The guide is the skill the program carries, printed by the command the tool runs
    const guide = await ask(3, 'tools/call', { name: 'it_guide', arguments: {} })
    expect(guide.result.isError).toBeUndefined()
    expect(guide.result.content[0].text).toContain('It.action')
    // It begins with what is different for an agent with tools, and the skill's own first lines, which name it to an agent app, are left out
    expect(guide.result.content[0].text.startsWith(GUIDE_FOR_TOOLS)).toBe(true)
    expect(guide.result.content[0].text).not.toMatch(/^---$/m)
    expect((await ask(5, 'tools/call', { name: 'it_guide', arguments: { topic: 'waiting' } })).result.isError).toBeUndefined()
    // Every tool's words are words the command itself takes: with no It to ask, each is refused for that, and none for how it was written
    let id = 100
    for (const [name, args] of CALLS) {
      if (name === 'it_guide') continue
      const answer = await ask(++id, 'tools/call', { name, arguments: name === 'it_wait' ? { ...args, timeout: 1 } : args })
      const code = answer.result.structuredContent?.error?.code
      expect([name, args, answer.result.isError === true && code === 'invalid']).toEqual([name, args, false])
    }
    // A client with no handshake is answered by the same program
    expect((await ask(6, 'server/discover', modern())).result.supportedVersions[0]).toBe(MCP_MODERN[0])
    // Where there is no It to ask, the command says so and the tool hands that back
    const state = await ask(4, 'tools/call', { name: 'it_state', arguments: { id: 'plan' } })
    expect(state.result.isError).toBe(true)
    expect(state.result.content[0].text).toContain('"error"')
    const ended = new Promise<number | null>((resolve) => child!.on('close', resolve))
    child.stdin!.end()
    expect(await ended).toBe(0)
    expect(lines).toHaveLength(6 + CALLS.filter(([name]) => name !== 'it_guide').length)
  }, 60_000)

  it.skipIf(process.platform === 'win32')(
    'ends, and leaves no command of its running, when the agent app ends it with a signal',
    async () => {
      folder = mkdtempSync(path.join(os.tmpdir(), 'it-mcp-'))
      child = spawn(process.execPath, [cli, 'mcp'], {
        env: { ...process.env, IT_HOME: folder, IT_TELEMETRY_ENABLED: 'false' },
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      const first = new Promise<string>((resolve) => createInterface({ input: child!.stdout! }).once('line', resolve))
      child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })}\n`)
      expect(JSON.parse(await first).result).toEqual({})
      const ended = new Promise<[number | null, string | null]>((resolve) => child!.on('close', (code, signal) => resolve([code, signal])))
      child.kill('SIGTERM')
      // It ends by itself, having stopped what it had started, and is not ended by the signal
      expect(await ended).toEqual([0, null])
    },
    60_000,
  )
})
