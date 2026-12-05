/// <reference types="vite/client" />
// Workspaces: an agent the person starts from the site. Who may start, type to, stop, name and
// archive one; how its start and what is typed to it travel by the actions' own delivery, before
// and after It knows the conversation; what the inbox offers the connector; how its status is
// worked out; and that erasing, export and the cleaning take workspaces along. The content service
// is stood in for by a stub that answers everything.
import {
  ALIVE,
  ANSWER,
  askFault,
  briefClick,
  type Click,
  describeClick,
  describeStart,
  isWorkspaceId,
  LIMITS,
  RETENTION,
  START,
  START_PROMPT_EDGE,
  screenShape,
  startPayloadOf,
  type WorkspaceFacts,
  workspaceStatus,
} from '@it/protocol'
import { ConvexError } from 'convex/values'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import schema from './schema'

const modules = import.meta.glob('./**/*.ts')
/** Every backend a test made, so that what one of them has under way is waited for before the next test. */
const made: ReturnType<typeof convexTest>[] = []
const SITE = 'https://backend.test'
const DAY = 86_400_000
const DISPLAY = 'owner-display-key-0001'
const UUID = '0d9d3f4e-1b7a-4c55-9e1f-3a2b6c7d8e9f'

beforeEach(() => {
  process.env.CONVEX_SITE_URL = SITE
  process.env.IT_PORT = '39000'
  vi.useFakeTimers()
  vi.setSystemTime(Date.UTC(2026, 11, 1, 12))
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const op = String(url).split('/control/')[1] ?? ''
      if (op === 'delete') return new Response(JSON.stringify({ removed: 1, more: false }))
      if (op === 'revoke') return new Response(JSON.stringify({ epoch: 1 }))
      return new Response(JSON.stringify({ ok: true }))
    }),
  )
})
afterEach(async () => {
  for (const t of made.splice(0)) await t.finishInProgressScheduledFunctions().catch(() => {})
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function refusal(e: unknown): string {
  let data: unknown = e instanceof ConvexError ? e.data : undefined
  for (let i = 0; i < 3 && typeof data === 'string'; i++) data = JSON.parse(data)
  if (data && typeof data === 'object' && 'code' in data) return String((data as { code: unknown }).code)
  return /"code":"([a-z_]+)"/.exec(String((e as Error)?.message ?? e))?.[1] ?? `threw: ${String(e).slice(0, 160)}`
}
const code = (p: Promise<unknown>) =>
  p.then(
    () => 'ok',
    (e) => refusal(e),
  )

const KEY = { kty: 'EC' as const, crv: 'P-256' as const, x: 'x', y: 'y' }
const CONNECTED = [
  { id: 'claude-code', addon: 'connected' },
  { id: 'codex', addon: 'connected' },
  { id: 'pi', addon: 'connected' },
]

/** A person with a browser of their own and a screen, a machine whose connector is running and can start three apps, and another machine. */
async function fixture() {
  const t = convexTest(schema, modules)
  made.push(t)
  const ids = await t.run(async (ctx) => {
    const now = Date.now()
    const user = await ctx.db.insert('users', { subject: 'owner', createdAt: now })
    const session = await ctx.db.insert('sessions', { userId: user, secretHash: 'owner-only', role: 'owner', createdAt: now, lastSeenAt: now, cookieAt: now })
    const screen = await ctx.db.insert('sessions', { userId: user, secretHash: 'screen-only', role: 'screen', createdAt: now, lastSeenAt: now, cookieAt: now })
    const machine = {
      userId: user,
      publicKey: KEY,
      revoked: false,
      createdAt: now,
      lastSeenAt: now,
      connectorVersion: '0.2.0',
      system: 'linux',
      wanted: ['claude-code', 'codex', 'pi'],
      harnesses: CONNECTED,
      starts: ['claude-code', 'codex', 'pi', 't3:codex'],
    }
    const laptop = await ctx.db.insert('machines', { ...machine, name: 'laptop' })
    const studio = await ctx.db.insert('machines', { ...machine, name: 'studio' })
    return { user, session, screen, laptop, studio }
  })
  const owner = t.withIdentity({ issuer: SITE, subject: ids.user, kind: 'browser', sid: ids.session })
  const screen = t.withIdentity({ issuer: SITE, subject: ids.user, kind: 'browser', sid: ids.screen })
  const laptop = t.withIdentity({ issuer: SITE, subject: ids.laptop, kind: 'machine' })
  const studio = t.withIdentity({ issuer: SITE, subject: ids.studio, kind: 'machine' })
  await owner.mutation(api.displays.register, { key: DISPLAY, userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/144.0' })
  let n = 0
  /** Starts an agent from the owner's browser, on the laptop unless said otherwise. */
  const start = (over: Record<string, unknown> = {}, as = owner) =>
    as.mutation(api.workspaces.start, {
      machineId: ids.laptop,
      harness: 'claude-code',
      folder: '/home/ana/projects/garden',
      prompt: 'Plan the vegetable garden for spring.\nThree beds, mostly tomatoes.',
      displayKey: DISPLAY,
      clientId: `start-${++n}-0000`,
      ...over,
    })
  /** What a connector that starts workspaces is offered, with nothing open and no queue read. */
  const inbox = async (as = laptop, after = '') => as.query(api.delivery.inboxPage, { listening: [], queues: [], after: [], workspaces: { after } })
  /** The person types to a workspace, as the site sends it. */
  const message = async (key: string, text: string, id: string, as = owner) => {
    const { until } = await as.mutation(api.actions.replayGrant, {})
    return as.mutation(api.workspaces.message, { key, text, displayKey: DISPLAY, clientActionId: id, replayUntil: until })
  }
  const workspace = (key: string) => t.run(async (ctx) => (await ctx.db.query('workspaces').collect()).find((w) => w.key === key)!)
  return { t, ids, owner, screen, laptop, studio, start, inbox, message, workspace }
}
type F = Awaited<ReturnType<typeof fixture>>

/** The connector taking a start from its inbox and beginning it, as `run`. Claude Code's conversation is bound first, its id being It's to choose. */
async function begin(f: F, key: string, run = 'run-1', conversation?: string) {
  const click = (await f.inbox()).clicks.find((c) => c.name === START && c.workspace === key)!
  expect(await f.laptop.mutation(api.delivery.claim, { ids: [click.id as Id<'actions'>] })).toEqual([click.id])
  if (conversation) await f.laptop.mutation(api.workspaces.bind, { key, harness: startPayloadOf(click.payload)!.harness, conversation })
  const began = await f.laptop.mutation(api.workspaces.began, { key, run })
  await f.laptop.mutation(api.delivery.handedOff, { id: click.id as Id<'actions'>, route: 'start' })
  return { click, began }
}

const facts = (over: Partial<WorkspaceFacts> = {}): WorkspaceFacts => ({
  start: 'handed_off',
  startStopped: false,
  bound: true,
  via: null,
  run: null,
  turn: null,
  ended: null,
  stoppedAt: null,
  machine: { seenAt: 1_000_000, off: false, revoked: false },
  ...over,
})

describe('what the protocol says of a workspace', () => {
  const now = 1_000_000 + 1000
  test('its status is worked out in one place from its start, its run, its turn and how it ended', () => {
    const status = (over: Partial<WorkspaceFacts>) => workspaceStatus(facts(over), now)
    expect(status({ start: 'pending', bound: false }).status).toBe('waiting')
    expect(status({ start: 'leased', bound: false }).status).toBe('starting')
    expect(status({ bound: false, run: { since: 10, stopping: false } }).status).toBe('starting')
    expect(status({ run: { since: 10, stopping: false } }).status).toBe('working')
    expect(status({ turn: { since: 10, endedAt: null } }).status).toBe('working')
    expect(status({ turn: { since: 10, endedAt: 20 } }).status).toBe('idle')
    // A machine that has gone quiet says nothing of a turn it said was running
    expect(workspaceStatus(facts({ turn: { since: 10, endedAt: null } }), 1_000_000 + ALIVE.onlineMs + 1).status).toBe('idle')
    expect(status({ machine: { seenAt: 1_000_000, off: true, revoked: false }, run: { since: 10, stopping: false } }).status).toBe('idle')
    expect(status({ machine: { seenAt: null, off: false, revoked: true } })).toEqual({ status: 'failed', failure: 'machine_gone', stopping: false })
    expect(status({ ended: { at: 50, outcome: 'failed', failure: 'folder_gone' } })).toEqual({
      status: 'failed',
      failure: 'folder_gone',
      stopping: false,
    })
    expect(status({ bound: false, ended: { at: 50, outcome: 'ok', failure: null } }).failure).toBe('never_joined')
    // T3 Code runs the agent in its thread after the start's run has ended
    expect(status({ bound: false, via: 't3', ended: { at: 50, outcome: 'ok', failure: null } }).status).toBe('starting')
    // A turn begun after a failure is the agent at work again
    expect(status({ ended: { at: 50, outcome: 'failed', failure: 'exited' }, turn: { since: 60, endedAt: 70 } }).status).toBe('idle')
  })

  test('a stop holds until something is set going after it', () => {
    const status = (over: Partial<WorkspaceFacts>) => workspaceStatus(facts(over), now)
    expect(status({ start: 'handed_off', startStopped: true, bound: false }).status).toBe('stopped')
    expect(status({ stoppedAt: 100, turn: { since: 50, endedAt: null } }).status).toBe('stopped')
    expect(status({ stoppedAt: 100, run: { since: 50, stopping: true } })).toEqual({ status: 'stopped', failure: null, stopping: true })
    expect(status({ stoppedAt: 100, ended: { at: 120, outcome: 'failed', failure: 'exited' } }).status).toBe('stopped')
    expect(status({ stoppedAt: 100, turn: { since: 150, endedAt: null } }).status).toBe('working')
    expect(status({ stoppedAt: 100, turn: { since: 150, endedAt: 160 } }).status).toBe('idle')
  })

  test('a start carries what the machine needs, and nothing else is taken for one', () => {
    const start = { workspace: 'wabcdefghijklmnop23', harness: 'codex', folder: '/srv/app', mode: 'full-access', prompt: 'Fix the build' }
    expect(startPayloadOf(JSON.stringify(start))).toEqual(start)
    expect(startPayloadOf({ ...start, via: 't3' })).toEqual({ ...start, via: 't3' })
    expect(startPayloadOf({ ...start, harness: 'pi', via: 't3' })).toBeNull()
    expect(startPayloadOf({ ...start, mode: 'conversation' })).toBeNull()
    expect(startPayloadOf({ ...start, workspace: 'not-an-id' })).toBeNull()
    expect(startPayloadOf('{')).toBeNull()
    expect(isWorkspaceId('wabcdefghijklmnop23')).toBe(true)
    expect(isWorkspaceId('Wabcdefghijklmnop23')).toBe(false)
  })

  test('a started agent is told where it is and how to answer, and then the prompt, set apart', () => {
    const text = describeStart({
      prompt: 'Plan the garden',
      workspace: 'wabcdefghijklmnop23',
      folder: '/home/ana/garden',
      app: 'claude-code',
      mode: 'acceptEdits',
    })
    expect(text).toContain('Claude Code is running in Accept edits mode in "/home/ana/garden"')
    expect(text).toContain('it create')
    expect(text).toContain('it doing')
    expect(text).toContain('it say')
    expect(text).toContain('data-it-agent')
    expect(text).toContain('One answer has one place')
    expect(text.endsWith(`${START_PROMPT_EDGE}\nPlan the garden\n${START_PROMPT_EDGE}`)).toBe(true)
    // Read as a click, as `it wait` would print one, a start says the same
    const click: Click = {
      id: 'a1',
      artifact: '.wabcdefghijklmnop23',
      title: '',
      name: START,
      payload: { workspace: 'wabcdefghijklmnop23', harness: 'pi', folder: '/x', prompt: 'Go' },
      at: 1,
      workspace: 'wabcdefghijklmnop23',
    }
    expect(describeClick(click)).toContain('Pi is running in "/x"')
    expect(describeClick(click, 0)).toContain('it action a1')
  })

  test('what the person typed to a workspace is told to its agent as theirs, and not as above a page', () => {
    const typed: Click = {
      id: 'a2',
      artifact: '.wabcdefghijklmnop23',
      title: '',
      name: 'it:message',
      payload: { text: 'Make it blue' },
      at: 1,
      workspace: 'wabc',
    }
    const said = describeClick(typed)
    expect(said).toContain('typed this to you in It, in the workspace')
    expect(said).toContain('"Make it blue"')
    expect(said).not.toContain('.wabcdefghijklmnop23')
  })
})

describe('starting an agent', () => {
  test('makes a workspace with its start, which is one start however often it is sent', async () => {
    const f = await fixture()
    const { key } = await f.start({ clientId: 'the-same-start-1' })
    expect(isWorkspaceId(key)).toBe(true)
    expect(await f.start({ clientId: 'the-same-start-1' })).toEqual({ key })
    const rows = await f.t.run(async (ctx) => ({
      workspaces: await ctx.db.query('workspaces').collect(),
      actions: await ctx.db.query('actions').collect(),
      messages: await ctx.db.query('workspaceMessages').collect(),
    }))
    expect(rows.workspaces).toHaveLength(1)
    expect(rows.actions).toHaveLength(1)
    const [x] = rows.actions
    expect(x).toMatchObject({
      name: START,
      machineId: f.ids.laptop,
      harness: 'it:unbound',
      sessionId: key,
      delivery: 'pending',
      workspaceId: rows.workspaces[0]!._id,
    })
    expect(startPayloadOf(x!.payload)).toEqual({
      workspace: key,
      harness: 'claude-code',
      folder: '/home/ana/projects/garden',
      prompt: 'Plan the vegetable garden for spring.\nThree beds, mostly tomatoes.',
    })
    expect(rows.messages.map((m) => [m.who, m.text])).toEqual([['person', 'Plan the vegetable garden for spring.\nThree beds, mostly tomatoes.']])
    const got = await f.owner.query(api.workspaces.get, { key })
    expect(got).toMatchObject({ title: 'Plan the vegetable garden for spring.', harness: 'claude-code', folder: 'garden', status: 'waiting', bound: false })
    // The folder is the first the machine offers from now on
    const [laptop] = (await f.owner.query(api.machines.list, {})).filter((m) => m.name === 'laptop')
    expect(laptop!.folders[0]).toMatchObject({ path: '/home/ana/projects/garden', name: 'garden' })
  })

  test('a workspace’s own record is no page: no list shows it, and nothing that finds a page finds it', async () => {
    const f = await fixture()
    const { key } = await f.start()
    const ws = await f.workspace(key)
    expect(await f.owner.query(api.artifacts.list, {})).toEqual([])
    expect(await code(f.owner.query(api.artifacts.get, { artifactId: ws.page }))).toBe('not_found')
    expect(await code(f.laptop.query(api.artifacts.get, { slug: `.${key}` }))).toBe('not_found')
    expect(await code(f.owner.mutation(api.artifacts.remove, { artifactId: ws.page }))).toBe('not_found')
    const { until } = await f.screen.mutation(api.actions.replayGrant, {})
    const envelope = { v: 1, clientActionId: 'from-a-screen-01', name: 'approve', payload: '{}', contentVersion: 0 }
    expect(await code(f.screen.mutation(api.actions.submit, { artifactId: ws.page, displayKey: DISPLAY, envelope, replayUntil: until }))).toBe('not_found')
    expect(await code(f.laptop.mutation(api.artifacts.take, { slug: `.${key}`, session: { harness: 'codex', id: 'other' } }))).toBe('not_found')
  })

  test('a page may not send a start', async () => {
    const f = await fixture()
    const page = await f.t.run((ctx) =>
      ctx.db.insert('artifacts', {
        userId: f.ids.user,
        slug: 'plain',
        title: 'Plain',
        currentVersion: 1,
        lastVersion: 1,
        bytes: 1,
        createdAt: 1,
        updatedAt: 1,
      }),
    )
    const { until } = await f.owner.mutation(api.actions.replayGrant, {})
    const envelope = { v: 1, clientActionId: 'a-forged-start-1', name: START, payload: '{}', contentVersion: 1 }
    expect(await code(f.owner.mutation(api.actions.submit, { artifactId: page, displayKey: DISPLAY, envelope, replayUntil: until }))).toBe('invalid')
  })

  test('only the owner’s own browser may start one', async () => {
    const f = await fixture()
    expect(await code(f.start({}, f.screen))).toBe('forbidden')
    expect(
      await code(
        f.laptop.mutation(api.workspaces.start, {
          machineId: f.ids.laptop,
          harness: 'pi',
          folder: '/x',
          prompt: 'p',
          displayKey: DISPLAY,
          clientId: 'from-a-machine',
        }),
      ),
    ).toBe('forbidden')
  })

  test('refuses a machine that is off, an app it has not connected or cannot start, and what is past its limits', async () => {
    const f = await fixture()
    const set = (fields: Record<string, unknown>) => f.t.run((ctx) => ctx.db.patch(f.ids.laptop, fields))
    expect(await code(f.start({ harness: 'opencode' }))).toBe('invalid')
    expect(await code(f.start({ harness: 'pi', via: 't3' }))).toBe('invalid')
    expect(await code(f.start({ harness: 'nonsense' }))).toBe('invalid')
    // OpenClaw keeps its conversations in its gateway, and has no command to start one by
    await set({
      wanted: ['claude-code', 'codex', 'pi', 'openclaw'],
      harnesses: [...CONNECTED, { id: 'openclaw', addon: 'connected' }],
      starts: ['claude-code', 'codex', 'pi', 't3:codex', 'openclaw'],
    })
    expect(await code(f.start({ harness: 'openclaw' }))).toBe('invalid')
    // Connected there, and the connector says it can start it: Pi has no modes, Codex has its own
    expect(await code(f.start({ harness: 'pi', mode: 'auto' }))).toBe('invalid')
    expect(await code(f.start({ harness: 'codex', mode: 'auto' }))).toBe('invalid')
    expect(await code(f.start({ harness: 'claude-code', mode: 'conversation' }))).toBe('invalid')
    expect(await code(f.start({ harness: 'codex', mode: 'read-only' }))).toBe('ok')
    expect(await code(f.start({ harness: 'codex', via: 't3' }))).toBe('ok')
    expect(await code(f.start({ harness: 'claude-code', via: 't3' }))).toBe('invalid')
    expect(await code(f.start({ prompt: '   ' }))).toBe('invalid')
    expect(await code(f.start({ prompt: 'x'.repeat(LIMITS.startPrompt + 1) }))).toBe('limit')
    // Many characters that each take three bytes are more than any action may carry
    expect(await code(f.start({ prompt: '界'.repeat(LIMITS.startPrompt) }))).toBe('limit')
    expect(await code(f.start({ folder: `/${'a'.repeat(LIMITS.folderPath)}` }))).toBe('invalid')
    expect(await code(f.start({ folder: '/one\n/two' }))).toBe('invalid')
    await set({ wanted: ['codex', 'pi'] })
    expect(await code(f.start({ harness: 'claude-code' }))).toBe('invalid')
    await set({ wanted: ['claude-code', 'codex', 'pi'], starts: ['codex'] })
    expect(await code(f.start({ harness: 'claude-code' }))).toBe('invalid')
    await set({ starts: undefined })
    expect(await code(f.start({ harness: 'codex' }))).toBe('invalid')
    await set({ starts: ['claude-code'], offAt: Date.now() })
    expect(await code(f.start())).toBe('unavailable')
    await set({ offAt: undefined, lastSeenAt: Date.now() - ALIVE.onlineMs - 1 })
    expect(await code(f.start())).toBe('unavailable')
    await set({ lastSeenAt: Date.now(), connectorVersion: undefined })
    expect(await code(f.start())).toBe('unavailable')
    await set({ connectorVersion: '0.2.0', revoked: true })
    expect(await code(f.start())).toBe('not_found')
  })

  test('is held to a pace, and to so many workspaces, the oldest archived making room', async () => {
    const f = await fixture()
    const results = []
    for (let i = 0; i < 11; i++) results.push(await code(f.start({ harness: 'pi' })))
    expect(results.slice(0, 10).every((r) => r === 'ok')).toBe(true)
    expect(results[10]).toBe('rate_limited')
    // The refused start had the limit's line written down, which the stand-in backend leaves as a timer with nothing to run
    const at = Date.now()
    vi.clearAllTimers()
    vi.setSystemTime(at + 60 * 60_000)
    await f.t.run(async (ctx) => ctx.db.patch(f.ids.laptop, { lastSeenAt: Date.now() }))
    // As many as there may be, made at once
    const made = await f.t.run(async (ctx) => {
      const page = (await ctx.db.query('artifacts').first())!._id
      const all = []
      for (let i = (await ctx.db.query('workspaces').collect()).length; i < LIMITS.workspaces; i++)
        all.push(
          await ctx.db.insert('workspaces', {
            userId: f.ids.user,
            key: `wfilled${String(i).padStart(12, '0')}`,
            machineId: f.ids.laptop,
            harness: 'pi',
            folder: '/x',
            title: 'Filler',
            page,
            clientId: `filler-${i}`,
            createdAt: i,
            updatedAt: i,
          }),
        )
      return all
    })
    expect(await code(f.start({ harness: 'pi' }))).toBe('limit')
    const archived = made[3]!
    await f.t.run((ctx) => ctx.db.patch(archived, { archivedAt: 5 }))
    expect(await code(f.start({ harness: 'pi' }))).toBe('ok')
    expect(await f.t.run((ctx) => ctx.db.get(archived))).toBeNull()
  })
})

describe('what the connector is offered', () => {
  test('a start goes to its machine’s connector alone, and only to one that asks for workspaces', async () => {
    const f = await fixture()
    const { key } = await f.start()
    const offered = await f.inbox()
    expect(offered.clicks).toHaveLength(1)
    const [click] = offered.clicks
    expect(click).toMatchObject({ name: START, workspace: key, session: null, artifact: `.${key}` })
    expect(startPayloadOf(click!.payload)).toMatchObject({ workspace: key, harness: 'claude-code', folder: '/home/ana/projects/garden' })
    expect(offered.workspaces).toEqual({ after: '' })
    // Not to another machine, nor to a connector that does not ask, whatever it reads
    expect((await f.inbox(f.studio)).clicks).toEqual([])
    await f.t.run((ctx) => ctx.db.patch(f.ids.laptop, { wakes: [{ harness: 'claude-code', since: Date.now() - 1000 }] }))
    expect((await f.laptop.query(api.delivery.inboxPage, { listening: [], queues: ['claude-code'], after: [] })).clicks).toEqual([])
    expect(await f.laptop.query(api.delivery.inbox, { listening: [], queues: ['claude-code'] })).toEqual([])
    // Nor to a conversation that asks for what waits for it, which no start is
    expect(await f.laptop.query(api.delivery.allWaiting, { for: { harness: 'claude-code', id: key } })).toEqual([])
    expect(await f.laptop.query(api.delivery.waitingFor, { session: { harness: 'claude-code', id: key } })).toEqual([])
  })

  test('a Claude Code conversation is bound before its app starts, and what is typed reaches it there', async () => {
    const f = await fixture()
    const { key } = await f.start()
    // Typed before It knows the conversation: it waits for that, and is not offered
    await f.message(key, 'Use raised beds', 'typed-before-bind')
    expect((await f.inbox()).clicks.map((c) => c.name)).toEqual([START])
    const { began } = await begin(f, key, 'run-1', UUID)
    expect(began).toEqual({ stopped: false, mode: 'auto', conversation: UUID })
    expect((await f.owner.query(api.workspaces.get, { key })).status).toBe('working')
    await f.t.finishAllScheduledFunctions(vi.runAllTimers)
    // Addressed to the conversation now, which the connector is offered whether or not it is open
    const offered = await f.inbox()
    expect(offered.clicks.map((c) => [c.name, c.workspace, c.session])).toEqual([['it:message', key, { harness: 'claude-code', id: UUID }]])
    // And to the conversation, open and listening, as any click on its pages
    const listening = await f.laptop.query(api.delivery.inboxPage, { listening: [{ harness: 'claude-code', id: UUID }], queues: [], after: [] })
    expect(listening.clicks.map((c) => c.name)).toEqual(['it:message'])
    // The machine's run is under the conversation, and its turn is the workspace's
    const me = await f.laptop.query(api.machines.me, {})
    expect(me.runs).toMatchObject([{ harness: 'claude-code', sessionId: UUID, run: 'run-1' }])
    await f.laptop.mutation(api.turns.say, { for: { harness: 'claude-code', id: UUID }, running: true })
    expect((await f.owner.query(api.workspaces.get, { key })).turn).toMatchObject({ endedAt: null })
  })

  test('an app whose conversation is known only once it runs is bound by its agent, and what waited goes there then', async () => {
    const f = await fixture()
    const { key } = await f.start({ harness: 'codex', mode: 'full-access' })
    const { began } = await begin(f, key, 'run-c')
    expect(began).toEqual({ stopped: false, mode: 'full-access', conversation: null })
    expect((await f.laptop.query(api.machines.me, {})).runs).toMatchObject([{ harness: 'codex', sessionId: key, run: 'run-c' }])
    expect((await f.owner.query(api.workspaces.get, { key })).status).toBe('starting')
    await f.message(key, 'Before it joined', 'typed-while-unbound')
    expect((await f.inbox()).clicks).toEqual([])
    expect(await f.laptop.mutation(api.workspaces.bind, { key, harness: 'codex', conversation: 'thread-77' })).toEqual({ bound: true, already: false })
    await f.t.finishAllScheduledFunctions(vi.runAllTimers)
    expect((await f.laptop.query(api.machines.me, {})).runs).toMatchObject([{ harness: 'codex', sessionId: 'thread-77', run: 'run-c' }])
    expect((await f.inbox()).clicks.map((c) => [c.name, c.session])).toEqual([['it:message', { harness: 'codex', id: 'thread-77' }]])
    // Every command of its agent says so again, which changes nothing and costs nothing
    for (let i = 0; i < 80; i++) expect((await f.laptop.mutation(api.workspaces.bind, { key, harness: 'codex', conversation: 'thread-77' })).already).toBe(true)
    expect((await f.owner.query(api.workspaces.get, { key })).status).toBe('working')
    expect(await f.laptop.mutation(api.workspaces.ended, { key, run: 'run-c', outcome: 'ok' })).toEqual({ stopped: false })
    expect((await f.owner.query(api.workspaces.get, { key })).status).toBe('idle')
  })

  test('a thread of T3 Code is bound by the connector once it has read the conversation from the thread, after the start’s run has ended', async () => {
    const f = await fixture()
    const { key } = await f.start({ harness: 'codex', via: 't3' })
    const { click } = await begin(f, key, 'run-t3')
    expect(startPayloadOf(click.payload)).toMatchObject({ via: 't3', harness: 'codex' })
    await f.laptop.mutation(api.workspaces.ended, { key, run: 'run-t3', outcome: 'ok' })
    // T3 Code runs the agent in its thread now, and It does not know the conversation yet
    expect((await f.owner.query(api.workspaces.get, { key })).status).toBe('starting')
    expect(await f.laptop.mutation(api.workspaces.bind, { key, harness: 'codex', conversation: 'thread-from-t3' })).toEqual({ bound: true, already: false })
    expect((await f.owner.query(api.workspaces.get, { key })).status).toBe('idle')
    // And the agent's own command, run in that conversation, says the same again
    expect((await f.laptop.mutation(api.workspaces.bind, { key, harness: 'codex', conversation: 'thread-from-t3' })).already).toBe(true)
  })

  test('a start that failed in T3 Code says why, by its code', async () => {
    const f = await fixture()
    const { key } = await f.start({ harness: 'codex', via: 't3' })
    await begin(f, key, 'run-t3')
    await f.laptop.mutation(api.workspaces.ended, { key, run: 'run-t3', outcome: 'failed', failure: 't3_no_project' })
    expect(await f.owner.query(api.workspaces.get, { key })).toMatchObject({ status: 'failed', failure: 't3_no_project' })
  })

  test('a binding is refused from another conversation, another machine, another app, and for a conversation that is another workspace', async () => {
    const f = await fixture()
    const one = (await f.start({ harness: 'codex' })).key
    const two = (await f.start({ harness: 'codex' })).key
    expect(await code(f.studio.mutation(api.workspaces.bind, { key: one, harness: 'codex', conversation: 'thread-1' }))).toBe('conflict')
    expect(await code(f.laptop.mutation(api.workspaces.bind, { key: one, harness: 'pi', conversation: 'thread-1' }))).toBe('conflict')
    expect(await code(f.laptop.mutation(api.workspaces.bind, { key: 'wnosuchworkspace00', harness: 'codex', conversation: 'thread-1' }))).toBe('not_found')
    expect(await code(f.laptop.mutation(api.workspaces.bind, { key: one, harness: 'codex', conversation: 'two words' }))).toBe('invalid')
    expect(await code(f.laptop.mutation(api.workspaces.bind, { key: one, harness: 'codex', conversation: 'thread-1' }))).toBe('ok')
    expect(await code(f.laptop.mutation(api.workspaces.bind, { key: one, harness: 'codex', conversation: 'thread-2' }))).toBe('conflict')
    expect(await code(f.laptop.mutation(api.workspaces.bind, { key: two, harness: 'codex', conversation: 'thread-1' }))).toBe('conflict')
    expect((await f.workspace(one)).conversation).toBe('thread-1')
    expect((await f.workspace(two)).conversation).toBeUndefined()
  })

  test('a conversation a workspace runs in is reopened for what is typed to it, Auto-wake or not, in the mode it was started in', async () => {
    const f = await fixture()
    const { key } = await f.start({ harness: 'codex', mode: 'ask' })
    await begin(f, key, 'run-1', 'thread-9')
    await f.laptop.mutation(api.workspaces.ended, { key, run: 'run-1', outcome: 'ok' })
    const { actionId } = await f.message(key, 'And the paths too', 'typed-after-it-ended')
    expect(
      await f.laptop.mutation(api.machines.runBegan, { for: { harness: 'codex', id: 'thread-9' }, run: 'run-2', ids: [actionId], modes: ['codex'] }),
    ).toEqual({
      stopped: false,
      mode: 'ask',
    })
    // Any other conversation is reopened only where Auto-wake is on
    expect(
      await f.laptop.mutation(api.machines.runBegan, { for: { harness: 'codex', id: 'someone-else' }, run: 'run-3', ids: [], modes: ['codex'] }),
    ).toMatchObject({
      off: true,
    })
  })

  test('the workspaces read at one asking go on at the next, each start by itself', async () => {
    const f = await fixture()
    const keys = []
    for (let i = 0; i < 10; i++) keys.push((await f.start({ harness: 'pi' })).key)
    const first = await f.inbox()
    expect(first.clicks).toHaveLength(8)
    const second = await f.inbox(f.laptop, first.workspaces!.after)
    expect(second.clicks).toHaveLength(2)
    expect(new Set([...first.clicks, ...second.clicks].map((c) => c.workspace))).toEqual(new Set(keys))
    expect(second.workspaces).toEqual({ after: '' })
  })
})

describe('the pages of a workspace', () => {
  test('a page its conversation opens is the one it shows, and every page of its conversation says whose it is', async () => {
    const f = await fixture()
    const { key } = await f.start({ harness: 'codex' })
    await begin(f, key, 'run-1', 'thread-5')
    const page = await f.t.run((ctx) =>
      ctx.db.insert('artifacts', {
        userId: f.ids.user,
        slug: 'garden-plan',
        title: 'Garden plan',
        currentVersion: 1,
        lastVersion: 1,
        bytes: 1,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        machineId: f.ids.laptop,
        session: { harness: 'codex', id: 'thread-5' },
      }),
    )
    expect((await f.owner.query(api.workspaces.get, { key })).face).toBeNull()
    await f.laptop.mutation(api.displays.show, { slug: 'garden-plan', session: { harness: 'codex', id: 'thread-5' } })
    const got = await f.owner.query(api.workspaces.get, { key })
    expect(got.face).toEqual({ slug: 'garden-plan', title: 'Garden plan', version: 1 })
    expect(got.pages.map((p) => p.slug)).toEqual(['garden-plan'])
    expect((await f.owner.query(api.artifacts.list, {})).map((a) => [a.slug, a.workspace])).toEqual([['garden-plan', key]])
    expect((await f.owner.query(api.artifacts.get, { slug: 'garden-plan' })).workspace).toBe(key)
    // What is typed with a page there still goes to the conversation, by the workspace's own record
    await f.message(key, 'Bigger beds', 'typed-with-a-page')
    expect((await f.inbox()).clicks.map((c) => [c.name, c.workspace])).toEqual([['it:message', key]])
    // A page that is gone is shown no more
    await f.owner.mutation(api.artifacts.remove, { artifactId: page })
    expect((await f.owner.query(api.workspaces.get, { key })).face).toBeNull()
  })
})

describe('stopping a workspace', () => {
  test('before its machine began it, the start is dropped and never begins', async () => {
    const f = await fixture()
    const { key } = await f.start()
    expect(await f.owner.mutation(api.workspaces.stop, { key })).toEqual({ stopping: true })
    expect((await f.owner.query(api.workspaces.get, { key })).status).toBe('stopped')
    expect((await f.inbox()).clicks).toEqual([])
    // A connector that had taken it already is told not to begin it
    expect(await f.laptop.mutation(api.workspaces.began, { key, run: 'late' })).toMatchObject({ stopped: true })
  })

  test('a start taken by its machine and not yet begun is told not to begin', async () => {
    const f = await fixture()
    const { key } = await f.start()
    const click = (await f.inbox()).clicks[0]!
    await f.laptop.mutation(api.delivery.claim, { ids: [click.id as Id<'actions'>] })
    await f.owner.mutation(api.workspaces.stop, { key })
    expect(await f.laptop.mutation(api.workspaces.began, { key, run: 'r' })).toMatchObject({ stopped: true })
  })

  test('while it works, its run is told to end, and the run’s ending says it was stopped', async () => {
    const f = await fixture()
    const { key } = await f.start()
    await begin(f, key, 'run-1', UUID)
    expect(await f.owner.mutation(api.workspaces.stop, { key })).toEqual({ stopping: true })
    expect((await f.laptop.query(api.machines.me, {})).runs).toMatchObject([{ sessionId: UUID, run: 'run-1', stop: true }])
    expect((await f.owner.query(api.workspaces.get, { key })).stopping).toBe(true)
    expect(await f.laptop.mutation(api.workspaces.ended, { key, run: 'run-1', outcome: 'failed', failure: 'exited' })).toEqual({ stopped: true })
    expect((await f.owner.query(api.workspaces.get, { key })).status).toBe('stopped')
    // What is typed afterwards sets it going again
    vi.advanceTimersByTime(1000)
    await f.message(key, 'Carry on after all', 'typed-after-stop')
    expect((await f.inbox()).clicks.map((c) => c.name)).toEqual(['it:message'])
    vi.advanceTimersByTime(1000)
    await f.laptop.mutation(api.turns.say, { for: { harness: 'claude-code', id: UUID }, running: true })
    expect((await f.owner.query(api.workspaces.get, { key })).status).toBe('working')
  })

  test('before its conversation is known, the run noted under its id is told to end, and what was typed goes with it', async () => {
    const f = await fixture()
    const { key } = await f.start({ harness: 'pi' })
    await begin(f, key, 'run-p')
    await f.message(key, 'Typed while it started', 'typed-before-stop')
    expect(await f.owner.mutation(api.workspaces.stop, { key })).toEqual({ stopping: true })
    expect((await f.laptop.query(api.machines.me, {})).runs).toMatchObject([{ harness: 'pi', sessionId: key, stop: true }])
    const ws = await f.workspace(key)
    const left = await f.t.run(async (ctx) => (await ctx.db.query('actions').collect()).filter((x) => x.artifactId === ws.page && x.delivery !== 'handed_off'))
    expect(left).toEqual([])
    expect(await f.laptop.mutation(api.workspaces.ended, { key, run: 'run-p', outcome: 'stopped' })).toEqual({ stopped: true })
  })

  test('after it ended, with nothing waiting, there is nothing to stop', async () => {
    const f = await fixture()
    const { key } = await f.start({ harness: 'pi' })
    await begin(f, key, 'run-p', 'pi-conv')
    await f.laptop.mutation(api.workspaces.ended, { key, run: 'run-p', outcome: 'ok' })
    expect(await f.owner.mutation(api.workspaces.stop, { key })).toEqual({ stopping: false })
    expect((await f.owner.query(api.workspaces.get, { key })).status).toBe('idle')
  })

  test('a start that came to nothing before its run began is ended once, and never offered again', async () => {
    const f = await fixture()
    const { key } = await f.start({ harness: 'pi', folder: '/nowhere' })
    const click = (await f.inbox()).clicks[0]!
    await f.laptop.mutation(api.delivery.claim, { ids: [click.id as Id<'actions'>] })
    expect(await f.laptop.mutation(api.workspaces.ended, { key, run: 'never-ran', outcome: 'failed', failure: 'folder_gone' })).toEqual({ stopped: false })
    expect(await f.owner.query(api.workspaces.get, { key })).toMatchObject({ status: 'failed', failure: 'folder_gone' })
    vi.advanceTimersByTime(60_000)
    await f.t.mutation(internal.delivery.reap, {})
    expect((await f.inbox()).clicks).toEqual([])
    // Said again, it changes nothing
    await f.laptop.mutation(api.workspaces.ended, { key, run: 'never-ran', outcome: 'ok' })
    expect((await f.owner.query(api.workspaces.get, { key })).failure).toBe('folder_gone')
    const [start] = await f.t.run((ctx) => ctx.db.query('actions').collect())
    expect(start).toMatchObject({ delivery: 'handed_off', route: 'start', outcome: 'failed' })
    expect(await f.t.run(async (ctx) => (await ctx.db.query('tallies').first())?.waiting)).toBe(0)
  })

  test('an ending told late, of an earlier run, leaves the workspace as it is', async () => {
    const f = await fixture()
    const { key } = await f.start({ harness: 'pi' })
    await begin(f, key, 'run-1', 'pi-conv')
    await f.laptop.mutation(api.workspaces.began, { key, run: 'run-2' })
    await f.laptop.mutation(api.workspaces.ended, { key, run: 'run-1', outcome: 'failed', failure: 'exited' })
    expect((await f.owner.query(api.workspaces.get, { key })).status).toBe('working')
    await f.laptop.mutation(api.workspaces.ended, { key, run: 'run-2', outcome: 'failed', failure: 'made up' })
    expect(await f.owner.query(api.workspaces.get, { key })).toMatchObject({ status: 'failed', failure: 'unknown' })
  })
})

describe('who may do what to a workspace', () => {
  test('a screen may list and look, and may not type, stop, name or archive', async () => {
    const f = await fixture()
    const { key } = await f.start()
    expect((await f.screen.query(api.workspaces.list, {})).map((w) => w.key)).toEqual([key])
    expect((await f.screen.query(api.workspaces.get, { key })).messages).toHaveLength(1)
    expect(await code(f.message(key, 'From the TV', 'typed-on-a-screen', f.screen))).toBe('forbidden')
    expect(await code(f.screen.mutation(api.workspaces.stop, { key }))).toBe('forbidden')
    expect(await code(f.screen.mutation(api.workspaces.rename, { key, title: 'Mine now' }))).toBe('forbidden')
    expect(await code(f.screen.mutation(api.workspaces.archive, { key }))).toBe('forbidden')
    expect(await code(f.screen.mutation(api.workspaces.unarchive, { key }))).toBe('forbidden')
    // Nor may a machine look, or do the person's part
    expect(await code(f.laptop.query(api.workspaces.list, {}))).toBe('forbidden')
    expect(await code(f.laptop.mutation(api.workspaces.stop, { key }))).toBe('forbidden')
  })

  test('another machine’s agent cannot speak for a workspace, nor begin or end its run', async () => {
    const f = await fixture()
    const { key } = await f.start({ harness: 'pi' })
    expect(await code(f.studio.mutation(api.workspaces.say, { key, text: 'hello' }))).toBe('not_found')
    expect(await code(f.studio.mutation(api.workspaces.began, { key, run: 'r' }))).toBe('not_found')
    expect(await code(f.studio.mutation(api.workspaces.ended, { key, run: 'r', outcome: 'ok' }))).toBe('not_found')
    expect(await code(f.owner.mutation(api.workspaces.say, { key, text: 'hello' }))).toBe('forbidden')
  })
})

describe('what its agent says', () => {
  test('its words, what it is doing and the name it gives, by its conversation or by the workspace’s id', async () => {
    const f = await fixture()
    const { key } = await f.start({ harness: 'codex' })
    await begin(f, key, 'run-1', 'thread-3')
    const as = { conversation: { harness: 'codex', id: 'thread-3' } }
    expect(await f.laptop.mutation(api.workspaces.doing, { ...as, text: 'Measuring  the beds' })).toEqual({ doing: true })
    expect(await f.laptop.mutation(api.workspaces.say, { ...as, text: 'Three beds fit.' })).toEqual({ said: true })
    expect(await f.laptop.mutation(api.workspaces.title, { key, title: 'Spring garden' })).toEqual({ titled: true })
    const got = await f.owner.query(api.workspaces.get, { key })
    expect(got).toMatchObject({ title: 'Spring garden', doing: { text: 'Measuring the beds' }, said: { text: 'Three beds fit.' } })
    expect(got.messages.map((m) => m.who)).toEqual(['person', 'agent'])
    expect(await f.laptop.mutation(api.workspaces.doing, { ...as, text: '' })).toEqual({ doing: false })
    expect((await f.owner.query(api.workspaces.get, { key })).doing).toBeNull()
    // A name the person gave stays
    await f.owner.mutation(api.workspaces.rename, { key, title: 'Our garden' })
    expect(await f.laptop.mutation(api.workspaces.title, { ...as, title: 'Something else' })).toEqual({ titled: false })
    expect((await f.owner.query(api.workspaces.get, { key })).title).toBe('Our garden')
    // A conversation that is no workspace has none to speak for
    expect(await code(f.laptop.mutation(api.workspaces.say, { conversation: { harness: 'codex', id: 'elsewhere' }, text: 'hi' }))).toBe('not_found')
    expect(await code(f.laptop.mutation(api.workspaces.say, { conversation: { harness: 'codex', id: 'elsewhere' }, key, text: 'hi' }))).toBe('not_found')
    expect(await code(f.laptop.mutation(api.workspaces.say, { ...as, text: 'x'.repeat(LIMITS.workspaceSaid + 1) }))).toBe('limit')
    expect(await code(f.laptop.mutation(api.workspaces.doing, { ...as, text: 'x'.repeat(LIMITS.workspaceDoing + 1) }))).toBe('limit')
  })

  test('it is asking once it has answered since the person last typed, and is at work no longer', async () => {
    const f = await fixture()
    const { key } = await f.start({ harness: 'pi' })
    await begin(f, key, 'run-1', 'pi-1')
    await f.laptop.mutation(api.workspaces.ended, { key, run: 'run-1', outcome: 'ok' })
    expect((await f.owner.query(api.workspaces.list, {}))[0]!.asking).toBe(false)
    vi.advanceTimersByTime(1000)
    await f.laptop.mutation(api.workspaces.say, { key, text: 'Which side gets the sun?' })
    expect((await f.owner.query(api.workspaces.list, {}))[0]!.asking).toBe(true)
    vi.advanceTimersByTime(1000)
    await f.message(key, 'The south side', 'answered-1')
    expect((await f.owner.query(api.workspaces.list, {}))[0]!.asking).toBe(false)
  })

  test('only the newest messages are kept', async () => {
    const f = await fixture()
    const { key } = await f.start({ harness: 'pi' })
    await begin(f, key, 'run-1', 'pi-1')
    for (let i = 0; i < LIMITS.workspaceMessages + 5; i++) {
      vi.advanceTimersByTime(1000)
      await f.laptop.mutation(api.workspaces.say, { key, text: `line ${i}` })
    }
    const got = await f.owner.query(api.workspaces.get, { key })
    expect(got.messages).toHaveLength(LIMITS.workspaceMessages)
    expect(got.messages.at(-1)!.text).toBe(`line ${LIMITS.workspaceMessages + 4}`)
    expect(await f.t.run(async (ctx) => (await ctx.db.query('workspaceMessages').collect()).length)).toBe(LIMITS.workspaceMessages)
  })
})

describe('the person’s other doings with a workspace', () => {
  test('naming, archiving and bringing back', async () => {
    const f = await fixture()
    const { key } = await f.start()
    await f.owner.mutation(api.workspaces.rename, { key, title: '  Spring   plan ' })
    expect((await f.owner.query(api.workspaces.get, { key })).title).toBe('Spring plan')
    expect(await code(f.owner.mutation(api.workspaces.rename, { key, title: ' ' }))).toBe('invalid')
    await f.owner.mutation(api.workspaces.archive, { key })
    expect(await f.owner.query(api.workspaces.list, {})).toEqual([])
    expect((await f.owner.query(api.workspaces.get, { key })).archivedAt).not.toBeNull()
    await f.owner.mutation(api.workspaces.unarchive, { key })
    expect((await f.owner.query(api.workspaces.list, {})).map((w) => w.key)).toEqual([key])
  })

  test('a machine says which starts it can make and where its conversations ran', async () => {
    const f = await fixture()
    await f.laptop.mutation(api.machines.report, {
      connectorVersion: '0.2.0',
      harnesses: CONNECTED,
      starts: ['claude-code', 't3:codex', 't3:pi', 'openclaw', 'nonsense'],
    })
    expect((await f.laptop.query(api.machines.me, {})).starts).toEqual(['claude-code', 't3:codex'])
    // A report that does not say leaves it as it was
    await f.laptop.mutation(api.machines.report, { connectorVersion: '0.2.0', harnesses: CONNECTED })
    expect((await f.laptop.query(api.machines.me, {})).starts).toEqual(['claude-code', 't3:codex'])
    expect(
      await f.laptop.mutation(api.workspaces.folders, {
        folders: [
          { path: '/home/ana/garden', at: 2 },
          { path: '/home/ana/garden', at: 1 },
          { path: 'C:\\Users\\ana\\taxes\\', at: 1 },
          { path: 'one\ntwo', at: 1 },
        ],
      }),
    ).toEqual({ kept: 2 })
    expect((await f.laptop.query(api.machines.me, {})).folders.map((x) => x.name)).toEqual(['garden', 'taxes'])
  })
})

describe('what is kept, and what goes', () => {
  test('erasing everything takes every workspace, its messages, its words and its own record', async () => {
    const f = await fixture()
    const { key } = await f.start()
    await begin(f, key, 'run-1', UUID)
    await f.laptop.mutation(api.workspaces.say, { key, text: 'Hello' })
    await f.owner.mutation(api.account.requestDeletion, { confirm: 'erase everything', user: f.ids.user })
    await f.t.finishAllScheduledFunctions(vi.runAllTimers)
    const left = await f.t.run(async (ctx) => ({
      workspaces: (await ctx.db.query('workspaces').collect()).length,
      now: (await ctx.db.query('workspaceNow').collect()).length,
      messages: (await ctx.db.query('workspaceMessages').collect()).length,
      artifacts: (await ctx.db.query('artifacts').collect()).length,
      actions: (await ctx.db.query('actions').collect()).length,
    }))
    expect(left).toEqual({ workspaces: 0, now: 0, messages: 0, artifacts: 0, actions: 0 })
  })

  test('an export has every workspace and its messages, and no workspace’s own record among the pages', async () => {
    const f = await fixture()
    const { key } = await f.start()
    await begin(f, key, 'run-1', UUID)
    await f.laptop.mutation(api.workspaces.say, { key, text: 'Three beds fit.' })
    const started = await f.owner.mutation(api.account.exportStart, {})
    expect(started.pages).toEqual([])
    expect(started.workspaces).toEqual([key])
    expect(await f.owner.query(api.account.exportWorkspace, { owner: started.owner, key })).toMatchObject({
      key,
      harness: 'claude-code',
      folder: '/home/ana/projects/garden',
      machine: 'laptop',
    })
    const { messages, next } = await f.owner.query(api.account.exportWorkspaceMessages, { owner: started.owner, key, cursor: null })
    expect(messages.map((m) => [m.who, m.text])).toEqual([
      ['person', 'Plan the vegetable garden for spring.\nThree beds, mostly tomatoes.'],
      ['agent', 'Three beds fit.'],
    ])
    expect(next).toBeNull()
    expect(await code(f.screen.query(api.account.exportWorkspaceMessages, { owner: started.owner, key, cursor: null }))).toBe('forbidden')
  })

  test('its start goes a week after it was handed over, as every action does, and the workspace stands as it was', async () => {
    const f = await fixture()
    const { key } = await f.start({ harness: 'pi' })
    await begin(f, key, 'run-1', 'pi-1')
    await f.laptop.mutation(api.workspaces.ended, { key, run: 'run-1', outcome: 'ok' })
    vi.advanceTimersByTime((RETENTION.handledActionDays + 1) * DAY)
    await f.t.mutation(internal.retention.sweepActions, {})
    expect(await f.t.run(async (ctx) => (await ctx.db.query('actions').collect()).length)).toBe(0)
    await f.t.run((ctx) => ctx.db.patch(f.ids.laptop, { lastSeenAt: Date.now() }))
    expect(await f.owner.query(api.workspaces.get, { key })).toMatchObject({ status: 'idle', facts: { start: null } })
  })

  test('a workspace whose machine is removed says so', async () => {
    const f = await fixture()
    const { key } = await f.start()
    await f.owner.mutation(api.machines.revoke, { machineId: f.ids.laptop })
    await f.t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(await f.owner.query(api.workspaces.get, { key })).toMatchObject({ status: 'failed', failure: 'machine_gone', machineGone: true })
  })
})

/** A question an agent asks before it moves files, with two answers. */
const QUESTION = {
  question: 'May I move 312 files older than a year to the Trash?',
  detail: 'They come to 4.1 GB.',
  code: 'mv ~/Downloads/old/* ~/.Trash/',
  options: [
    { value: 'move', label: 'Move them', primary: true },
    { value: 'keep', label: 'Keep them' },
  ],
}

/** A workspace in Codex, begun and bound to its conversation, whose run has ended: its agent is between turns. */
async function idle(f: F, conversation = 'thread-3') {
  const { key } = await f.start({ harness: 'codex' })
  await begin(f, key, 'run-1', conversation)
  await f.laptop.mutation(api.workspaces.ended, { key, run: 'run-1', outcome: 'ok' })
  await f.t.finishAllScheduledFunctions(vi.runAllTimers)
  return key
}
/** The person answers a workspace's question, as the site sends it. */
const answer = (f: F, key: string, ask: string, choice: string, id: string, as = f.owner) =>
  as.mutation(api.workspaces.answer, { key, ask, choice, displayKey: DISPLAY, clientActionId: id })

describe('what its agent asks', () => {
  test('a question is open in its workspace for every browser to see, and the person’s answer reaches its agent as an action of its own', async () => {
    const f = await fixture()
    const key = await idle(f)
    const as = { conversation: { harness: 'codex', id: 'thread-3' } }
    vi.advanceTimersByTime(1000)
    const { ask, replaced } = await f.laptop.mutation(api.workspaces.ask, { ...as, ...QUESTION })
    expect(replaced).toBe(false)
    const [listed] = await f.screen.query(api.workspaces.list, {})
    expect(listed).toMatchObject({
      asking: true,
      waitsOn: 'ask',
      ask: { id: ask, question: QUESTION.question, detail: QUESTION.detail, code: QUESTION.code, options: QUESTION.options, at: Date.now() },
    })
    vi.advanceTimersByTime(1000)
    const { actionId } = await answer(f, key, ask, 'keep', 'answer-0001')
    const got = await f.owner.query(api.workspaces.get, { key })
    expect(got).toMatchObject({ ask: null, waitsOn: null, asking: false })
    expect(got.messages.at(-1)).toMatchObject({
      who: 'person',
      text: 'Keep them',
      actionId,
      answers: { ask, question: QUESTION.question, value: 'keep' },
      fate: 'waiting',
    })
    // It goes to the workspace's conversation as anything typed to it does, under its own name
    const [click] = (await f.inbox()).clicks
    expect(click).toMatchObject({ id: actionId, name: ANSWER, workspace: key, session: { harness: 'codex', id: 'thread-3' } })
    const told = describeClick({ ...click!, payload: JSON.parse(click!.payload), artifact: click!.artifact, title: '' } as Click)
    expect(told).toContain(JSON.stringify(QUESTION.question))
    expect(told).toContain('"Keep them" (value "keep")')
    expect(briefClick({ ...click!, payload: JSON.parse(click!.payload) } as Click)).toBe(
      `[It] answered your question in It: Keep them (keep) [action ${actionId}]`,
    )
    expect(briefClick({ ...click!, payload: JSON.parse(click!.payload) } as Click, false)).not.toContain('Keep them')
    // Sent again, as after a lost reply, it is the same answer; under another id it is a question no longer open
    expect(await answer(f, key, ask, 'keep', 'answer-0001')).toEqual({ actionId })
    expect(await code(answer(f, key, ask, 'move', 'answer-0002'))).toBe('conflict')
    expect(await f.t.run(async (ctx) => (await ctx.db.query('actions').collect()).filter((x) => x.name === ANSWER).length)).toBe(1)
  })

  test('one question is open at a time: a new one closes the one before, which can be answered no more', async () => {
    const f = await fixture()
    const key = await idle(f)
    const first = await f.laptop.mutation(api.workspaces.ask, { key, ...QUESTION })
    const second = await f.laptop.mutation(api.workspaces.ask, { key, question: 'Which folder?', options: [{ value: 'a', label: 'Downloads' }] })
    expect(second.replaced).toBe(true)
    expect((await f.owner.query(api.workspaces.get, { key })).ask).toMatchObject({ id: second.ask, question: 'Which folder?', detail: null, code: null })
    expect(await code(answer(f, key, first.ask, 'move', 'answer-first'))).toBe('conflict')
    expect(await code(answer(f, key, second.ask, 'move', 'answer-wrong'))).toBe('invalid')
    expect(await code(answer(f, key, second.ask, 'a', 'answer-right'))).toBe('ok')
  })

  test('its agent takes its question back, and an answer to it is refused afterwards', async () => {
    const f = await fixture()
    const key = await idle(f)
    const { ask } = await f.laptop.mutation(api.workspaces.ask, { key, ...QUESTION })
    expect(await f.laptop.mutation(api.workspaces.unask, { key, ask: 'qnotthisone00000' })).toEqual({ withdrawn: false })
    expect(await f.laptop.mutation(api.workspaces.unask, { conversation: { harness: 'codex', id: 'thread-3' } })).toEqual({ withdrawn: true })
    expect(await f.laptop.mutation(api.workspaces.unask, { key })).toEqual({ withdrawn: false })
    expect((await f.owner.query(api.workspaces.get, { key })).ask).toBeNull()
    expect(await code(answer(f, key, ask, 'move', 'answer-late-01'))).toBe('conflict')
  })

  test('what the person types while a question is open stands in place of its answers, and its agent is told which question', async () => {
    const f = await fixture()
    const key = await idle(f)
    await f.laptop.mutation(api.workspaces.ask, { key, ...QUESTION })
    const { actionId } = await f.message(key, 'Only the ones from 2023', 'typed-instead-01')
    expect((await f.owner.query(api.workspaces.get, { key })).ask).toBeNull()
    const click = (await f.inbox()).clicks.find((c) => c.id === actionId)!
    expect(JSON.parse(click.payload)).toEqual({ text: 'Only the ones from 2023', asked: QUESTION.question })
    const told = describeClick({ ...click, payload: JSON.parse(click.payload) } as Click)
    expect(told).toContain('"Only the ones from 2023"')
    expect(told).toContain(`your question ${JSON.stringify(QUESTION.question)} was open in It, in place of choosing one of its answers`)
    // Typed with no question open, it says nothing of one
    const plain = await f.message(key, 'And thanks', 'typed-plainly-01')
    const second = (await f.inbox()).clicks.find((c) => c.id === plain.actionId)!
    expect(describeClick({ ...second, payload: JSON.parse(second.payload) } as Click)).not.toContain('question')
  })

  test('stopping the workspace closes its question', async () => {
    const f = await fixture()
    const { key } = await f.start({ harness: 'codex' })
    await begin(f, key, 'run-1', 'thread-4')
    await f.laptop.mutation(api.workspaces.ask, { key, ...QUESTION })
    expect((await f.owner.query(api.workspaces.list, {}))[0]).toMatchObject({ status: 'working', waitsOn: 'ask' })
    await f.owner.mutation(api.workspaces.stop, { key })
    expect((await f.owner.query(api.workspaces.get, { key })).ask).toBeNull()
  })

  test('only the owner’s own browser answers, only the workspace’s own machine asks, and no page may send an answer', async () => {
    const f = await fixture()
    const key = await idle(f)
    const { ask } = await f.laptop.mutation(api.workspaces.ask, { key, ...QUESTION })
    expect(await code(answer(f, key, ask, 'move', 'answer-screen', f.screen))).toBe('forbidden')
    expect(await code(answer(f, key, ask, 'move', 'answer-machine', f.laptop))).toBe('forbidden')
    expect(await code(f.studio.mutation(api.workspaces.ask, { key, ...QUESTION }))).toBe('not_found')
    expect(await code(f.studio.mutation(api.workspaces.unask, { key }))).toBe('not_found')
    expect(await code(f.owner.mutation(api.workspaces.ask, { key, ...QUESTION }))).toBe('forbidden')
    expect(await code(f.laptop.mutation(api.workspaces.ask, { conversation: { harness: 'codex', id: 'not-a-workspace' }, ...QUESTION }))).toBe('not_found')
    expect(await code(answer(f, 'wnosuchworkspace00', ask, 'move', 'answer-nowhere'))).toBe('not_found')
    // A page that sends an action of the answer's name is refused, and so is a notification's button of it
    const page = await f.t.run((ctx) =>
      ctx.db.insert('artifacts', {
        userId: f.ids.user,
        slug: 'plain',
        title: 'Plain',
        currentVersion: 1,
        lastVersion: 1,
        bytes: 1,
        createdAt: 1,
        updatedAt: 1,
      }),
    )
    const { until } = await f.owner.mutation(api.actions.replayGrant, {})
    const envelope = { v: 1, clientActionId: 'a-forged-answer', name: ANSWER, payload: '{}', contentVersion: 1 }
    expect(await code(f.owner.mutation(api.actions.submit, { artifactId: page, displayKey: DISPLAY, envelope, replayUntil: until }))).toBe('invalid')
    expect(await code(f.laptop.mutation(api.notifications.send, { text: 'Pick', slug: 'plain', buttons: [{ label: 'Yes', action: ANSWER }] }))).toBe('invalid')
    expect(await code(f.laptop.mutation(api.notifications.send, { text: 'Pick', slug: 'plain', buttons: [{ label: 'Yes', action: START }] }))).toBe('invalid')
    // The question is still open for the owner to answer
    expect(await code(answer(f, key, ask, 'move', 'answer-owner-1'))).toBe('ok')
  })

  test('a question is held to its limits, which the command can ask about first', async () => {
    const f = await fixture()
    const key = await idle(f)
    const ask = (over: Record<string, unknown>) => code(f.laptop.mutation(api.workspaces.ask, { key, ...QUESTION, ...over }))
    const one = [{ value: 'ok', label: 'OK' }]
    expect(await ask({ question: '  ' })).toBe('invalid')
    expect(await ask({ question: 'x'.repeat(LIMITS.askQuestion + 1) })).toBe('invalid')
    expect(await ask({ question: 'Two\nlines?' })).toBe('invalid')
    expect(await ask({ detail: 'x'.repeat(LIMITS.askDetail + 1) })).toBe('invalid')
    expect(await ask({ code: 'x'.repeat(LIMITS.askCode + 1) })).toBe('invalid')
    expect(await ask({ options: [] })).toBe('invalid')
    expect(await ask({ options: ['a', 'b', 'c', 'd', 'e'].map((v) => ({ value: v, label: v })) })).toBe('limit')
    expect(await ask({ options: [one[0], one[0]] })).toBe('invalid')
    expect(await ask({ options: [{ value: 'has space', label: 'OK' }] })).toBe('invalid')
    expect(await ask({ options: [{ value: 'ok', label: 'x'.repeat(LIMITS.askLabel + 1) }] })).toBe('invalid')
    expect(await ask({ options: [{ value: 'ok', label: 'O\nK' }] })).toBe('invalid')
    expect(
      await ask({
        options: [
          { value: 'a', label: 'A', primary: true },
          { value: 'b', label: 'B', primary: true },
        ],
      }),
    ).toBe('invalid')
    expect(await ask({ options: one, detail: undefined, code: undefined })).toBe('ok')
    expect(askFault({ question: 'Fine?', options: one })).toBeNull()
    expect(askFault({ question: 'Fine?', options: [] })).toContain('1 to 4 answers')
  })

  test('its agent is held to a pace of asking', async () => {
    const f = await fixture()
    const key = await idle(f)
    const results = []
    for (let i = 0; i < 11; i++) results.push(await code(f.laptop.mutation(api.workspaces.ask, { key, ...QUESTION })))
    expect(results.slice(0, 10).every((r) => r === 'ok')).toBe(true)
    expect(results[10]).toBe('rate_limited')
    vi.clearAllTimers()
  })
})

describe('what a workspace waits on', () => {
  test('its agent’s words where it has no page, its page where it has one, and nothing while something done on the page waits for the agent', async () => {
    const f = await fixture()
    const key = await idle(f, 'thread-8')
    const waits = async () => (await f.owner.query(api.workspaces.list, {}))[0]!.waitsOn
    expect(await waits()).toBeNull()
    vi.advanceTimersByTime(1000)
    await f.laptop.mutation(api.workspaces.say, { key, text: 'Which side gets the sun?' })
    expect(await waits()).toBe('words')
    // With a page it shows, which its agent changed since the person last typed
    const page = await f.t.run((ctx) =>
      ctx.db.insert('artifacts', {
        userId: f.ids.user,
        slug: 'three-looks',
        title: 'Three looks',
        currentVersion: 1,
        lastVersion: 1,
        bytes: 1,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        machineId: f.ids.laptop,
        session: { harness: 'codex', id: 'thread-8' },
      }),
    )
    await f.laptop.mutation(api.displays.show, { slug: 'three-looks', session: { harness: 'codex', id: 'thread-8' } })
    expect(await waits()).toBe('page')
    // Something done on the page waits for the agent: it is the agent's turn, not the person's
    await f.t.run((ctx) => ctx.db.patch(page, { waiting: 1 }))
    expect(await waits()).toBeNull()
    await f.t.run((ctx) => ctx.db.patch(page, { waiting: 0 }))
    vi.advanceTimersByTime(1000)
    await f.message(key, 'The left one', 'typed-the-left-1')
    expect(await waits()).toBeNull()
    // The agent writing the page's state is an answer on the page
    vi.advanceTimersByTime(1000)
    await f.t.run((ctx) => ctx.db.insert('revisions', { artifactId: page, revision: 2, agentAt: Date.now() }))
    expect(await waits()).toBe('page')
  })
})

describe('the lines its agent gave of what it is doing', () => {
  test('the last five are kept, a line said again as it stands is kept once, and the home is given the newest two', async () => {
    const f = await fixture()
    const key = await idle(f)
    for (const line of ['Reading', 'Reading', 'Sorting', 'Measuring', 'Drawing', 'Pricing', 'Writing']) {
      vi.advanceTimersByTime(1000)
      await f.laptop.mutation(api.workspaces.doing, { key, text: line })
    }
    const got = await f.owner.query(api.workspaces.get, { key })
    expect(got.doings.map((d) => d.text)).toEqual(['Sorting', 'Measuring', 'Drawing', 'Pricing', 'Writing'])
    expect(got.doings.at(-1)).toEqual(got.doing)
    expect((await f.owner.query(api.workspaces.list, {}))[0]!.doings.map((d) => d.text)).toEqual(['Pricing', 'Writing'])
    // Taken away, the line goes, and the lines before it stay
    await f.laptop.mutation(api.workspaces.doing, { key, text: '' })
    const after = await f.owner.query(api.workspaces.get, { key })
    expect(after.doing).toBeNull()
    expect(after.doings).toHaveLength(5)
  })
})

describe('pinning a workspace', () => {
  test('the owner pins and unpins it, and nobody else may', async () => {
    const f = await fixture()
    const { key } = await f.start()
    const before = (await f.owner.query(api.workspaces.list, {}))[0]!
    expect(before.pinned).toBe(false)
    expect(await f.owner.mutation(api.workspaces.pin, { key })).toBeNull()
    const pinned = (await f.screen.query(api.workspaces.list, {}))[0]!
    expect(pinned.pinned).toBe(true)
    expect(pinned.updatedAt).toBe(before.updatedAt)
    expect(await code(f.screen.mutation(api.workspaces.unpin, { key }))).toBe('forbidden')
    expect(await code(f.screen.mutation(api.workspaces.pin, { key }))).toBe('forbidden')
    expect(await code(f.laptop.mutation(api.workspaces.unpin, { key }))).toBe('forbidden')
    expect(await code(f.owner.mutation(api.workspaces.pin, { key: 'wnosuchworkspace00' }))).toBe('not_found')
    await f.owner.mutation(api.workspaces.unpin, { key })
    expect((await f.owner.query(api.workspaces.get, { key })).pinned).toBe(false)
  })
})

describe('the steps of a start, and where each message has got to', () => {
  test('each step of a start is given with when it first happened, and how its run ended with the app’s code', async () => {
    const f = await fixture()
    const t0 = Date.now()
    const { key } = await f.start({ harness: 'codex' })
    expect((await f.owner.query(api.workspaces.get, { key })).milestones).toEqual({
      asked: t0,
      claimed: null,
      began: null,
      bound: null,
      heard: null,
      ended: null,
    })
    vi.advanceTimersByTime(200)
    const click = (await f.inbox()).clicks[0]!
    await f.laptop.mutation(api.delivery.claim, { ids: [click.id as Id<'actions'>] })
    vi.advanceTimersByTime(300)
    await f.laptop.mutation(api.workspaces.began, { key, run: 'run-1' })
    await f.laptop.mutation(api.delivery.handedOff, { id: click.id as Id<'actions'>, route: 'start' })
    vi.advanceTimersByTime(1000)
    await f.laptop.mutation(api.workspaces.bind, { key, harness: 'codex', conversation: 'thread-m' })
    vi.advanceTimersByTime(500)
    await f.laptop.mutation(api.workspaces.doing, { key, text: 'Reading the folder' })
    vi.advanceTimersByTime(500)
    await f.laptop.mutation(api.workspaces.say, { key, text: 'Done.' })
    vi.advanceTimersByTime(1000)
    await f.laptop.mutation(api.workspaces.ended, { key, run: 'run-1', outcome: 'failed', failure: 'exited', code: 1 })
    const got = await f.owner.query(api.workspaces.get, { key })
    expect(got.milestones).toEqual({
      asked: t0,
      claimed: t0 + 200,
      began: t0 + 500,
      bound: t0 + 1500,
      heard: t0 + 2000,
      ended: { at: t0 + 3500, outcome: 'failed', failure: 'exited', code: 1 },
    })
    expect(got.conversation).toBe('thread-m')
    // The home is given them too, with the whole folder and the mode, for its cards
    expect((await f.owner.query(api.workspaces.list, {})).find((w) => w.key === key)).toMatchObject({
      milestones: got.milestones,
      folderPath: '/home/ana/projects/garden',
      mode: null,
    })
    // A code that is no whole number is not kept
    const other = (await f.start({ harness: 'pi' })).key
    await begin(f, other, 'run-2')
    await f.laptop.mutation(api.workspaces.ended, { key: other, run: 'run-2', outcome: 'failed', failure: 'exited', code: 1.5 })
    expect((await f.owner.query(api.workspaces.get, { key: other })).milestones.ended).toMatchObject({ code: null })
  })

  test('each of the person’s messages says whether it waits, is held until the agent can listen, is with the machine, was handed over, or was dropped by a stop', async () => {
    const f = await fixture()
    const { key } = await f.start({ harness: 'codex' })
    const fates = async () => (await f.owner.query(api.workspaces.get, { key })).messages.map((m) => [m.who, m.fate])
    expect(await fates()).toEqual([['person', 'waiting']])
    await f.message(key, 'Before it joined', 'typed-held-0001')
    expect(await fates()).toEqual([
      ['person', 'waiting'],
      ['person', 'held'],
    ])
    await begin(f, key, 'run-1')
    await f.laptop.mutation(api.workspaces.bind, { key, harness: 'codex', conversation: 'thread-f' })
    await f.t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(await fates()).toEqual([
      ['person', 'handed'],
      ['person', 'waiting'],
    ])
    const typed = (await f.inbox()).clicks[0]!
    await f.laptop.mutation(api.delivery.claim, { ids: [typed.id as Id<'actions'>] })
    expect((await fates())[1]).toEqual(['person', 'claimed'])
    vi.advanceTimersByTime(100)
    await f.laptop.mutation(api.delivery.handedOff, { id: typed.id as Id<'actions'>, route: 'addon' })
    const got = await f.owner.query(api.workspaces.get, { key })
    expect(got.messages[1]).toMatchObject({ fate: 'handed', handedAt: Date.now() })
    // The agent's own words have none
    await f.laptop.mutation(api.workspaces.say, { key, text: 'On it.' })
    expect((await fates())[2]).toEqual(['agent', null])
    vi.advanceTimersByTime(1000)
    await f.message(key, 'Stop that', 'typed-stopped-01')
    await f.owner.mutation(api.workspaces.stop, { key })
    expect((await fates()).at(-1)).toEqual(['person', 'dropped'])
    // One whose record has gone says nothing
    vi.advanceTimersByTime((RETENTION.handledActionDays + 1) * DAY)
    await f.t.mutation(internal.retention.sweepActions, {})
    expect((await fates())[1]).toEqual(['person', null])
  })
})

describe('what is kept of the questions, the lines and the pins', () => {
  test('an export carries the pin, the lines, the open question and the answers, and erasing everything takes them', async () => {
    const f = await fixture()
    const key = await idle(f)
    await f.owner.mutation(api.workspaces.pin, { key })
    await f.laptop.mutation(api.workspaces.doing, { key, text: 'Sorting' })
    const { ask } = await f.laptop.mutation(api.workspaces.ask, { key, ...QUESTION })
    await answer(f, key, ask, 'move', 'answer-export-1')
    await f.laptop.mutation(api.workspaces.ask, { key, question: 'And the rest?', options: [{ value: 'yes', label: 'Yes' }] })
    const started = await f.owner.mutation(api.account.exportStart, {})
    expect(await f.owner.query(api.account.exportWorkspace, { owner: started.owner, key })).toMatchObject({
      pinned: true,
      doings: [{ text: 'Sorting' }],
      ask: { question: 'And the rest?', options: [{ value: 'yes', label: 'Yes' }] },
    })
    const { messages } = await f.owner.query(api.account.exportWorkspaceMessages, { owner: started.owner, key, cursor: null })
    expect(messages.at(-1)).toMatchObject({ who: 'person', text: 'Move them', answers: { question: QUESTION.question, value: 'move' } })
    await f.owner.mutation(api.account.requestDeletion, { confirm: 'erase everything', user: f.ids.user })
    await f.t.finishAllScheduledFunctions(vi.runAllTimers)
    const left = await f.t.run(async (ctx) => ({
      workspaces: (await ctx.db.query('workspaces').collect()).length,
      now: (await ctx.db.query('workspaceNow').collect()).length,
      messages: (await ctx.db.query('workspaceMessages').collect()).length,
    }))
    expect(left).toEqual({ workspaces: 0, now: 0, messages: 0 })
  })
})

describe('the screens a workspace can be sent to', () => {
  const SCREEN = 'screen-display-key-0001'
  /** The screen registers as a display of its own, and a page of the workspace's conversation is its face. */
  async function room(f: F) {
    await f.screen.mutation(api.displays.register, { key: SCREEN, userAgent: 'Mozilla/5.0 (SMART-TV; Linux; Tizen 6.0) Chrome/120' })
    const key = await idle(f, 'thread-tv')
    const page = await f.t.run((ctx) =>
      ctx.db.insert('artifacts', {
        userId: f.ids.user,
        slug: 'q4-numbers',
        title: 'Q4 numbers',
        currentVersion: 2,
        lastVersion: 2,
        bytes: 1,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        machineId: f.ids.laptop,
        session: { harness: 'codex', id: 'thread-tv' },
      }),
    )
    const tv = (await f.owner.query(api.displays.screens, { key: DISPLAY })).find((d) => !d.here)!
    return { key, page, tv: tv.id as Id<'displays'> }
  }

  test('each display says what it is drawn as, whether it is this one, whether it is awake, and the page it shows with that page’s workspace', async () => {
    const f = await fixture()
    const { key, page, tv } = await room(f)
    const before = await f.owner.query(api.displays.screens, { key: DISPLAY })
    expect(before).toHaveLength(2)
    // Registered a moment ago, this browser counts as awake by that until it says more
    expect(before.find((d) => d.here)).toMatchObject({
      kind: null,
      viewport: null,
      paired: true,
      shows: null,
      lockedTo: null,
      awakeUntil: Date.now() + 150_000,
    })
    expect(before.filter((d) => d.here)).toHaveLength(1)
    // The screen's tab says it is open on the page, in a window of a television's shape
    const { mountId } = await f.screen.mutation(api.mounts.create, { artifactId: page, displayKey: SCREEN })
    const sessionOf = await f.t.run(async (ctx) => (await ctx.db.get(tv))!.sessionId)
    await f.screen.mutation(api.displays.report, {
      key: SCREEN,
      epoch: 0,
      tab: 'tv-tab-0000000000000001',
      sequence: 1,
      phase: 'loading',
      visible: true,
      mountId,
      observedAt: Date.now(),
      viewport: { width: 1920, height: 1080 },
      expectedSession: sessionOf,
    })
    const screen = (await f.owner.query(api.displays.screens, { key: DISPLAY })).find((d) => d.id === tv)!
    expect(screen).toMatchObject({
      here: false,
      kind: 'tv',
      viewport: { width: 1920, height: 1080 },
      awakeUntil: Date.now() + 150_000,
      shows: { slug: 'q4-numbers', title: 'Q4 numbers', version: 2, workspace: key },
    })
    // A size that is no size is refused
    expect(
      await code(
        f.screen.mutation(api.displays.report, {
          key: SCREEN,
          epoch: 0,
          tab: 'tv-tab-0000000000000001',
          sequence: 2,
          phase: 'none',
          visible: true,
          observedAt: Date.now(),
          viewport: { width: 0, height: 1080 },
          expectedSession: sessionOf,
        }),
      ),
    ).toBe('invalid')
    // Only the owner's browser is told this
    expect(await code(f.screen.query(api.displays.screens, {}))).toBe('forbidden')
    expect(await code(f.laptop.query(api.displays.screens, {}))).toBe('forbidden')
    expect([screenShape({ width: 390, height: 844 }), screenShape({ width: 820, height: 1180 }), screenShape({ width: 1920, height: 960 })]).toEqual([
      'phone',
      'tablet',
      'computer',
    ])
  })

  test('the owner’s browser sends a workspace’s face to a screen by its slug, and the screen is told to open it as the workspace’s', async () => {
    const f = await fixture()
    const { key, tv } = await room(f)
    expect(await f.owner.mutation(api.displays.showOn, { displayId: tv, slug: 'q4-numbers' })).toEqual({ shown: true })
    expect((await f.screen.query(api.displays.mine, { key: SCREEN }))!.showing).toEqual({ slug: 'q4-numbers', at: Date.now(), workspace: key })
    expect((await f.owner.query(api.displays.screens, {})).find((d) => d.id === tv)!.asked).toMatchObject({ slug: 'q4-numbers', workspace: key })
    // Nobody's conversation took the page by it, and the workspace still has no face
    expect((await f.owner.query(api.workspaces.get, { key })).face).toBeNull()
    // Not from a screen, nor from a machine, nor of a page that is no page
    expect(await code(f.screen.mutation(api.displays.showOn, { displayId: tv, slug: 'q4-numbers' }))).toBe('forbidden')
    expect(await code(f.laptop.mutation(api.displays.showOn, { displayId: tv, slug: 'q4-numbers' }))).toBe('forbidden')
    expect(await code(f.owner.mutation(api.displays.showOn, { displayId: tv, slug: `.${key}` }))).toBe('not_found')
    expect(await code(f.owner.mutation(api.displays.showOn, { displayId: tv, slug: 'nothing-here' }))).toBe('not_found')
    // A screen locked to another page keeps to it
    const other = await f.t.run((ctx) =>
      ctx.db.insert('artifacts', {
        userId: f.ids.user,
        slug: 'dinners',
        title: 'Dinners',
        currentVersion: 1,
        lastVersion: 1,
        bytes: 1,
        createdAt: 1,
        updatedAt: 1,
      }),
    )
    await f.t.run((ctx) => ctx.db.patch(tv, { lockedTo: { artifactId: other, at: Date.now() } }))
    expect(await code(f.owner.mutation(api.displays.showOn, { displayId: tv, slug: 'q4-numbers' }))).toBe('conflict')
    expect(await code(f.owner.mutation(api.displays.showOn, { displayId: tv, slug: 'dinners' }))).toBe('ok')
    // A screen whose pairing ended shows nothing
    await f.t.run(async (ctx) => ctx.db.patch((await ctx.db.get(tv))!.sessionId, { endedAt: Date.now() }))
    expect(await code(f.owner.mutation(api.displays.showOn, { displayId: tv, slug: 'dinners' }))).toBe('unavailable')
  })
})
