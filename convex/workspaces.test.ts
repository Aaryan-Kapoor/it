/// <reference types="vite/client" />
// Workspaces: an agent the person starts from the site. Who may start, type to, stop, name and
// archive one; how its start and what is typed to it travel by the actions' own delivery, before
// and after It knows the conversation; what the inbox offers the connector; how its status is
// worked out; and that erasing, export and the cleaning take workspaces along. The content service
// is stood in for by a stub that answers everything.
import {
  ALIVE,
  againId,
  briefClick,
  type Click,
  describeClick,
  describeStart,
  isWorkspaceId,
  LEASE_MS,
  LIMITS,
  modelNamed,
  RETENTION,
  START,
  START_PROMPT_EDGE,
  STARTS_AT_ONCE,
  screenShape,
  startChoiceOffered,
  startModelsBefore,
  startModelsOf,
  startPayloadOf,
  type WorkspaceFacts,
  workspaceStatus,
} from '@it/protocol'
import { ConvexError } from 'convex/values'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import { keepOffers } from './lib/offers'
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

  test('a machine that has gone quiet in the middle of a turn or a run leaves it not known, and never finished', () => {
    const quiet = 1_000_000 + ALIVE.onlineMs + 1
    expect(workspaceStatus(facts({ turn: { since: 10, endedAt: null } }), quiet).status).toBe('unreachable')
    expect(workspaceStatus(facts({ run: { since: 10, stopping: false } }), quiet).status).toBe('unreachable')
    // One that said it was stopping is not heard from either
    expect(workspaceStatus(facts({ machine: { seenAt: 1_000_000, off: true, revoked: false }, run: { since: 10, stopping: false } }), now).status).toBe(
      'unreachable',
    )
    // A stop asked meanwhile is kept for it, and it is still not known until the machine is back to be told
    expect(workspaceStatus(facts({ stoppedAt: 50, run: { since: 10, stopping: true } }), quiet)).toEqual({
      status: 'unreachable',
      failure: null,
      stopping: true,
    })
    // A turn that had ended before it went quiet had ended
    expect(workspaceStatus(facts({ turn: { since: 10, endedAt: 20 } }), quiet).status).toBe('idle')
  })

  test('a conversation its machine could not reopen has failed so, until something of it runs again', () => {
    const status = (over: Partial<WorkspaceFacts>) => workspaceStatus(facts(over), now)
    const woke = { at: 100, why: 'Codex exited with 1' }
    expect(status({ turn: { since: 10, endedAt: 20 }, woke })).toEqual({ status: 'failed', failure: 'not_woken', stopping: false })
    expect(status({ turn: { since: 150, endedAt: null }, woke }).status).toBe('working')
    expect(status({ turn: { since: 150, endedAt: 160 }, woke }).status).toBe('idle')
    // A stop before it is no answer to it, and one after it is
    expect(status({ stoppedAt: 50, turn: { since: 10, endedAt: 20 }, woke }).failure).toBe('not_woken')
    expect(status({ stoppedAt: 120, turn: { since: 10, endedAt: 20 }, woke }).status).toBe('stopped')
    // Backends from before say nothing of it
    expect(status({ turn: { since: 10, endedAt: 20 } }).status).toBe('idle')
  })

  test('a turn cut off when It stopped on its machine says so until something of it runs again, except in a thread of T3 Code', () => {
    const status = (over: Partial<WorkspaceFacts>) => workspaceStatus(facts(over), now)
    const cut = { since: 10, endedAt: 50, cut: true }
    expect(status({ turn: cut }).status).toBe('cut')
    // Its start's run, ended with It, is no failure, and an agent cut off before it spoke never had the chance to
    expect(status({ turn: cut, ended: { at: 55, outcome: 'ok', failure: null }, heard: false }).status).toBe('cut')
    expect(status({ turn: { since: 60, endedAt: null } }).status).toBe('working')
    expect(status({ turn: cut, via: 't3' }).status).toBe('idle')
  })

  test('an agent that ended without ever using It never joined, in an app whose conversation It names before it begins too', () => {
    const status = (over: Partial<WorkspaceFacts>) => workspaceStatus(facts(over), now)
    const ended = { at: 50, outcome: 'ok' as const, failure: null }
    expect(status({ ended, heard: false }).failure).toBe('never_joined')
    expect(status({ ended, heard: true }).status).toBe('idle')
    // Backends from before do not say, and one bound is taken to have been heard from
    expect(status({ ended }).status).toBe('idle')
    // What the person sent it later, and its turn at it, is past the start
    expect(status({ ended, heard: false, turn: { since: 60, endedAt: 70 } }).status).toBe('idle')
  })

  test('a removed machine keeps the reason a start had failed for, and says it was removed of the rest', () => {
    const status = (over: Partial<WorkspaceFacts>) => workspaceStatus(facts(over), now)
    const gone = { seenAt: null, off: false, revoked: true }
    expect(status({ machine: gone, ended: { at: 50, outcome: 'failed', failure: 'exited' } }).failure).toBe('exited')
    expect(status({ machine: gone, ended: { at: 50, outcome: 'ok', failure: null } }).failure).toBe('machine_gone')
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

  test('a start carries a model and an effort only for an app that chooses them, and only as one word', () => {
    const start = { workspace: 'wabcdefghijklmnop23', harness: 'codex', folder: '/srv/app', prompt: 'Fix the build' }
    expect(startPayloadOf({ ...start, model: 'gpt-6.2-sol', effort: 'high' })).toEqual({ ...start, model: 'gpt-6.2-sol', effort: 'high' })
    expect(startPayloadOf({ ...start, harness: 'claude-code', via: 't3', model: 'claude-opus-5-5' })).toMatchObject({ model: 'claude-opus-5-5' })
    expect(startPayloadOf({ ...start, harness: 'opencode', model: 'openrouter/~openai/gpt-latest:free', effort: 'high' })).not.toBeNull()
    expect(startPayloadOf({ ...start, harness: 'claude-code', model: 'opus[1m]' })).toMatchObject({ model: 'opus[1m]' })
    // Hermes Agent cannot be asked which it has, so a start of it names none
    expect(startPayloadOf({ ...start, harness: 'hermes', model: 'some-model' })).toBeNull()
    expect(startPayloadOf({ ...start, model: '--yolo' })).toBeNull()
    expect(startPayloadOf({ ...start, effort: 'high max' })).toBeNull()
    expect(startPayloadOf({ ...start, model: 7 })).toBeNull()
  })

  test('what a machine offers is kept only for the apps that choose, and a choice is taken only where it is offered', () => {
    const offers = startModelsOf({
      codex: {
        models: [
          { id: 'gpt-6.2-sol', label: ' GPT-6.2-Sol ', efforts: ['low', 'high', 'ultra'] },
          { id: 'gpt-6-luna', label: 'GPT-6-Luna', efforts: ['low', 'high'] },
          { id: 'gpt-6-luna', label: 'Again' },
          { id: '--bad', label: 'Bad' },
        ],
        efforts: ['low', 'high', 'ultra', 'two words'],
      },
      'claude-code': { models: [{ id: 'opus', label: '', full: 'claude-opus-5-6', from: '' }], efforts: [], why: 'something else', more: -1 },
      't3:codex': { models: [], efforts: [] },
      't3:claude-code': { models: [], efforts: [], why: 'late' },
      pi: { models: [{ id: 'local/x', label: 'X', full: 'local/x', from: ' my\nown ' }], efforts: [], more: 3 },
      't3:pi': { models: [{ id: 'x', label: 'X' }], efforts: [] },
      hermes: { models: [{ id: 'x', label: 'X' }], efforts: [] },
      opencode: 'nonsense',
    })
    expect(Object.keys(offers)).toEqual(['claude-code', 'codex', 'pi', 't3:claude-code'])
    expect(offers).toEqual({
      codex: {
        models: [
          { id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol', efforts: ['low', 'high', 'ultra'] },
          { id: 'gpt-6-luna', label: 'GPT-6-Luna', efforts: ['low', 'high'] },
        ],
        efforts: ['low', 'high', 'ultra'],
        // The one whose name could be read as a switch
        more: 1,
      },
      'claude-code': { models: [{ id: 'opus', label: 'opus', full: 'claude-opus-5-6' }], efforts: [] },
      pi: { models: [{ id: 'local/x', label: 'X', from: 'my own' }], efforts: [], more: 3 },
      't3:claude-code': { models: [], efforts: [], why: 'late' },
    })
    // An It from before takes only what it knows, and refuses the rest with the whole call
    const { more: _, ...codex } = offers.codex!
    expect(startModelsBefore(offers)).toEqual({ codex, 'claude-code': { models: [{ id: 'opus', label: 'opus' }], efforts: [] } })
    // As many as it keeps, and none whose name it would refuse with the whole call
    const some = Array.from({ length: 45 }, (_, i) => ({ id: i % 5 ? `m${i}` : `m${i}[1m]`, label: `M${i}` }))
    const told = (models: typeof some) => startModelsBefore(startModelsOf({ codex: { models, efforts: [] } })).codex!.models.map((m) => m.id)
    expect([told(some).length, told(some).some((id) => /[^A-Za-z0-9._:/-]/.test(id))]).toEqual([36, false])
    expect(told([...some, ...some.map((m, i) => ({ ...m, id: `n${i}` }))])).toHaveLength(40)
    expect(startModelsOf(null)).toEqual({})
    // Names that no start could give the app are counted, and are not passed over in silence
    expect(startModelsOf({ pi: { models: [{ id: 'local/my model (q4)', label: 'Mine' }], efforts: [] } })).toEqual({ pi: { models: [], efforts: [], more: 1 } })
    expect(startChoiceOffered(offers, 'codex')).toBe(true)
    expect(startChoiceOffered(offers, 'codex', 'gpt-6.2-sol', 'ultra')).toBe(true)
    expect(startChoiceOffered(offers, 'codex', undefined, 'ultra')).toBe(true)
    expect(startChoiceOffered(offers, 'codex', 'gpt-6-luna', 'ultra')).toBe(false)
    expect(startChoiceOffered(offers, 'codex', 'gpt-7')).toBe(false)
    expect(startChoiceOffered(offers, 'claude-code', 'opus', 'high')).toBe(false)
    expect(startChoiceOffered(offers, 't3:codex', 'gpt-6.2-sol')).toBe(false)
    expect(startChoiceOffered(undefined, 'codex', 'gpt-6.2-sol')).toBe(false)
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
      // None was asked for, and none chosen for Claude Code on the machine: its default, settled now
      mode: 'auto',
      prompt: 'Plan the vegetable garden for spring.\nThree beds, mostly tomatoes.',
    })
    expect(rows.messages.map((m) => [m.who, m.text])).toEqual([['person', 'Plan the vegetable garden for spring.\nThree beds, mostly tomatoes.']])
    const got = await f.owner.query(api.workspaces.get, { key })
    expect(got).toMatchObject({ title: 'Plan the vegetable garden for spring.', harness: 'claude-code', folder: 'garden', status: 'waiting', bound: false })
    // With the system of its machine, by which a screen, which is given no machines, is shown a command for its terminal
    expect(got.machine).toEqual({ id: f.ids.laptop, name: 'laptop', system: 'linux' })
    // The folder is the first the machine offers from now on
    const [laptop] = (await f.owner.query(api.machines.list, {})).filter((m) => m.name === 'laptop')
    expect(laptop!.folders[0]).toMatchObject({ path: '/home/ana/projects/garden', name: 'garden' })
    // Another start in it leaves the machine's record alone, which every report of the machine writes too
    const record = () => f.t.run((ctx) => ctx.db.get(f.ids.laptop))
    const before = await record()
    vi.advanceTimersByTime(5000)
    await f.start()
    expect(await record()).toEqual(before)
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

  test('a name kept from before stands for the model it named, whatever that is called now', () => {
    const claude = {
      models: [
        { id: 'opus[1m]', label: 'Opus 5.6 (1M context)', full: 'claude-opus-5-6[1m]' },
        { id: 'sonnet', label: 'Sonnet 5.6', full: 'claude-sonnet-5-6' },
        { id: 'claude-opus-5-5', label: 'Opus 5.5' },
      ],
    }
    const named = (offer: typeof claude, name: string | null) => modelNamed(offer, name)?.id ?? null
    expect(
      ['sonnet', 'claude-sonnet-5-6', 'opus', 'claude-opus-5-6', 'claude-opus-5-5', 'haiku', 'claude-opus-4', '', null].map((n) => named(claude, n)),
    ).toEqual(['sonnet', 'sonnet', 'opus[1m]', 'opus[1m]', 'claude-opus-5-5', null, null, null, null])
    // T3 Code has no short names: a family is the first of it there, and no other word is looked for in a label
    const t3 = {
      models: [
        { id: 'claude-opus-5-6', label: 'Claude Opus 5.6' },
        { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
      ],
    } as typeof claude
    expect(['opus', 'opus[1m]', 'claude-opus-5-5[1m]', 'sonnet', 'Claude'].map((n) => named(t3, n))).toEqual([
      'claude-opus-5-6',
      null,
      'claude-opus-5-5',
      null,
      null,
    ])
    expect(modelNamed(null, 'opus')).toBeNull()
  })

  test('what a machine offers is kept apart from its record, and asked for by itself, by its owner alone, for as long as the machine is one of theirs', async () => {
    const f = await fixture()
    const many = Array.from({ length: 360 }, (_, i) => ({ id: `openrouter/m${i}`, label: `Model ${i}`, efforts: ['low', 'high'], from: 'openrouter' }))
    const pi = { models: [{ id: 'local/llama', label: 'Llama' }], efforts: [] }
    const claude = { models: [{ id: 'opus', label: 'Opus 5.6', full: 'claude-opus-5-6' }], efforts: ['high'] }
    const said = { 'claude-code': claude, opencode: { models: many, efforts: ['low', 'high'] }, pi }
    expect(await f.laptop.mutation(api.workspaces.models, { startModels: said, asked: true })).toEqual({ kept: 3 })
    const offers = async () => new Map((await f.owner.query(api.machines.models, {})).map((m) => [m.id, m.startModels]))
    expect((await offers()).get(f.ids.laptop)).toEqual(said)
    expect((await offers()).get(f.ids.studio)).toEqual({})
    // The machine's own record, written with every report, has none of the long lists: only what a tab from before reads there
    const older = { 'claude-code': { models: [{ id: 'opus', label: 'Opus 5.6' }], efforts: ['high'] } }
    expect((await f.owner.query(api.machines.list, {})).find((m) => m.id === f.ids.laptop)!.startModels).toEqual(older)
    expect(await code(f.laptop.query(api.machines.models, {}))).not.toBe('ok')

    // An app that did not answer keeps the models it named before, with why there are no newer ones: one that has none, has none
    const none = { models: [], efforts: [] }
    await f.laptop.mutation(api.workspaces.models, {
      asked: true,
      startModels: { 'claude-code': { ...none, why: 'late' }, opencode: { ...none, why: 'none' }, pi: { ...pi, why: 'failed' } },
    })
    expect((await offers()).get(f.ids.laptop)).toEqual({
      'claude-code': { ...claude, why: 'late' },
      opencode: { ...none, why: 'none' },
      pi: { ...pi, why: 'failed' },
    })
    // Which can still be started with
    expect(await code(f.start({ harness: 'claude-code', model: 'opus', effort: 'high' }))).toBe('ok')
    expect(await code(f.start({ harness: 'claude-code', model: 'fable' }))).toBe('invalid')

    const kept = () => f.t.run(async (ctx) => (await ctx.db.query('machineModels').collect()).map((r) => r.machineId))
    expect(await kept()).toEqual([f.ids.laptop])
    await f.owner.mutation(api.machines.revoke, { machineId: f.ids.laptop })
    expect(await kept()).toEqual([])
  })

  test('what a machine offers is told apart from the machines and from when they were heard from, and nothing is written for a list that says the same', async () => {
    const f = await fixture()
    const claude = { models: [{ id: 'opus', label: 'Opus 5.6', full: 'claude-opus-5-6', efforts: ['low'] }], efforts: ['low'] }
    const pi = (label: string) => ({ models: [{ id: 'local/llama', label }], efforts: [] })
    const say = (startModels: Record<string, unknown>) => f.laptop.mutation(api.workspaces.models, { startModels: startModels as never, asked: true })
    const told = async () => JSON.stringify([await f.owner.query(api.machines.list, { heard: false }), await f.owner.query(api.machines.heard, {})])
    await say({ 'claude-code': claude, pi: pi('Llama 3') })
    const before = await told()
    // A new list of an app that a tab from before was never told of: the machines stay as they are, and are not sent again
    await say({ 'claude-code': claude, pi: pi('Llama 4') })
    const models = async () => JSON.stringify(await f.owner.query(api.machines.models, {}))
    expect([await told(), (await models()).includes('Llama 4')]).toEqual([before, true])
    // And that a machine is there says nothing new of its models
    const now = await models()
    await f.laptop.mutation(api.machines.report, { connectorVersion: '99.0.0', harnesses: [] })
    expect(await models()).toBe(now)

    // The database gives the fields of an object back in an order of its own, in which the same list reads otherwise
    const turned = (x: unknown): unknown =>
      Array.isArray(x)
        ? x.map(turned)
        : x && typeof x === 'object'
          ? Object.fromEntries(
              Object.entries(x)
                .sort(([a], [b]) => (a < b ? 1 : -1))
                .map(([k, v]) => [k, turned(v)]),
            )
          : x
    const said = { 'claude-code': claude, pi: pi('Llama 4') }
    const writes = await f.t.run(async (ctx) => {
      const row = (await ctx.db.query('machineModels').collect())[0]!
      await ctx.db.replace(row._id, { userId: row.userId, machineId: row.machineId, asked: true, startModels: turned(row.startModels) as never })
      const machine = (await ctx.db.get(f.ids.laptop))!
      await ctx.db.patch(machine._id, { startModels: turned(machine.startModels) as never })
      const wrote: string[] = []
      const db = new Proxy(ctx.db, {
        get: (at, what) => {
          const does = Reflect.get(at, what)
          if (what === 'patch' || what === 'insert' || what === 'replace') wrote.push(String(what))
          return typeof does === 'function' ? does.bind(at) : does
        },
      })
      await keepOffers({ ...ctx, db } as never, (await ctx.db.get(f.ids.laptop))!, said, true)
      const same = [...wrote]
      await keepOffers({ ...ctx, db } as never, (await ctx.db.get(f.ids.laptop))!, { ...said, pi: pi('Llama 5') }, true)
      return [same, wrote]
    })
    expect(writes).toEqual([[], ['patch']])
  })

  test('a machine that has said nothing since this It was put in offers what its record says, and none of those names is ever said to be an app’s own', async () => {
    const f = await fixture()
    // As a connector from before says it: Claude Code's names were a list of It's own, and T3 Code's the same where it did not answer
    const before = { 'claude-code': { models: [{ id: 'opus', label: 'Opus' }], efforts: ['high'] } }
    await f.t.run((ctx) => ctx.db.patch(f.ids.laptop, { startModels: before }))
    const offered = async () => (await f.owner.query(api.machines.models, {})).find((m) => m.id === f.ids.laptop)!.startModels
    expect(await offered()).toEqual(before)
    expect(await code(f.start({ harness: 'claude-code', model: 'opus', effort: 'high' }))).toBe('ok')
    // Its new connector asks Claude Code, which does not answer
    const late = { 'claude-code': { models: [], efforts: [], why: 'late' } }
    await f.laptop.mutation(api.workspaces.models, { startModels: late, asked: true })
    expect(await offered()).toEqual(late)
    // Nor where a connector from before said them to this It
    await f.laptop.mutation(api.workspaces.models, { startModels: before })
    expect(await offered()).toEqual(before)
    await f.laptop.mutation(api.workspaces.models, { startModels: late, asked: true })
    expect(await offered()).toEqual(late)
    // The very same names are an app's own once it has given them, and stay where it does not answer after that
    await f.laptop.mutation(api.workspaces.models, { startModels: before })
    await f.laptop.mutation(api.workspaces.models, { startModels: before, asked: true })
    await f.laptop.mutation(api.workspaces.models, { startModels: late, asked: true })
    expect(await offered()).toEqual({ 'claude-code': { ...before['claude-code'], why: 'late' } })
  })

  test('OpenCode takes an effort only with the model it is a variant of', async () => {
    const f = await fixture()
    const opencode = { models: [{ id: 'openrouter/a', label: 'A', efforts: ['high'] }], efforts: ['high'] }
    await f.laptop.mutation(api.workspaces.models, { startModels: { opencode } })
    expect(startChoiceOffered({ opencode }, 'opencode', 'openrouter/a', 'high')).toBe(true)
    expect(startChoiceOffered({ opencode }, 'opencode', undefined, 'high')).toBe(false)
    expect(startChoiceOffered({ pi: opencode }, 'pi', undefined, 'high')).toBe(true)
  })

  test('a start may choose a model and an effort its machine offers for that way of starting, and nothing else', async () => {
    const f = await fixture()
    const said = await f.laptop.mutation(api.workspaces.models, {
      startModels: {
        codex: {
          models: [
            { id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol', efforts: ['low', 'high'] },
            { id: 'gpt-6-luna', label: 'GPT-6-Luna' },
          ],
          efforts: ['low', 'high', 'max'],
        },
        'claude-code': { models: [{ id: 'opus', label: 'Opus' }], efforts: ['high'] },
        hermes: { models: [{ id: 'x', label: 'X' }], efforts: [] },
      },
    })
    expect(said).toEqual({ kept: 2 })
    // The site reads it with the machine, beside what it can start
    const mine = (await f.owner.query(api.machines.list, {})).find((m) => m.id === f.ids.laptop)!
    expect(Object.keys(mine.startModels)).toEqual(['claude-code', 'codex'])
    expect((await f.owner.query(api.machines.list, {})).find((m) => m.id === f.ids.studio)!.startModels).toEqual({})
    const { key } = await f.start({ harness: 'codex', model: 'gpt-6.2-sol', effort: 'high' })
    expect(await f.workspace(key)).toMatchObject({ model: 'gpt-6.2-sol', effort: 'high' })
    const click = (await f.inbox()).clicks.find((c) => c.name === START && c.workspace === key)!
    expect(startPayloadOf(click.payload)).toMatchObject({ harness: 'codex', model: 'gpt-6.2-sol', effort: 'high' })
    // Neither chosen: the start carries neither, and the app runs with its own default
    const plain = await f.start({ harness: 'codex' })
    const plainClick = (await f.inbox()).clicks.find((c) => c.name === START && c.workspace === plain.key)!
    expect(startPayloadOf(plainClick.payload)).not.toHaveProperty('model')
    expect(startPayloadOf(plainClick.payload)).not.toHaveProperty('effort')
    // A model, or an effort, that machine does not offer for that way of starting is refused
    for (const over of [
      { harness: 'codex', model: 'gpt-7' },
      { harness: 'codex', model: 'gpt-6.2-sol', effort: 'max' },
      { harness: 'codex', effort: 'ultra' },
      { harness: 'claude-code', model: 'sonnet' },
      { harness: 'codex', via: 't3', model: 'gpt-6.2-sol' },
      { harness: 'hermes', model: 'x' },
      { harness: 'codex', model: '--yolo' },
    ])
      expect(await code(f.start(over)), JSON.stringify(over)).toBe('invalid')
    expect(await code(f.start({ harness: 'codex', machineId: f.ids.studio, model: 'gpt-6.2-sol' }))).toBe('invalid')
    // A model with no efforts of its own takes any its way of starting offers
    expect(await code(f.start({ harness: 'codex', model: 'gpt-6-luna', effort: 'max' }))).toBe('ok')
    // Only a machine says what it offers
    expect(await code(f.owner.mutation(api.workspaces.models, { startModels: {} }))).not.toBe('ok')
  })

  test('a start with no mode runs in the one chosen for that app on its machine, settled at the start, and is reopened in that one', async () => {
    const f = await fixture()
    await f.t.run((ctx) => ctx.db.patch(f.ids.laptop, { wakeModes: [{ harness: 'codex', mode: 'read-only' }] }))
    const { key } = await f.start({ harness: 'codex' })
    expect((await f.workspace(key)).mode).toBe('read-only')
    const click = (await f.inbox()).clicks.find((c) => c.name === START)!
    expect(startPayloadOf(click.payload)!.mode).toBe('read-only')
    const { began } = await begin(f, key, 'run-1', 'thread-ro')
    expect(began).toMatchObject({ mode: 'read-only' })
    await f.laptop.mutation(api.workspaces.ended, { key, run: 'run-1', outcome: 'ok' })
    // The person chooses another mode for Codex on the machine later: the workspace keeps its own
    await f.t.run((ctx) => ctx.db.patch(f.ids.laptop, { wakeModes: [{ harness: 'codex', mode: 'full-access' }] }))
    const { actionId } = await f.message(key, 'Go on', 'typed-read-only')
    expect(
      await f.laptop.mutation(api.machines.runBegan, { for: { harness: 'codex', id: 'thread-ro' }, run: 'run-2', ids: [actionId], modes: ['codex'] }),
    ).toEqual({
      stopped: false,
      mode: 'read-only',
    })
    // A mode asked for is the one it runs in, whatever the machine's
    expect((await f.workspace((await f.start({ harness: 'codex', mode: 'ask' })).key)).mode).toBe('ask')
    // And the conversation's own, chosen there, is no mode a new conversation has: the app's default
    await f.t.run((ctx) => ctx.db.patch(f.ids.laptop, { wakeModes: [{ harness: 'claude-code', mode: 'conversation' }] }))
    expect((await f.workspace((await f.start({ harness: 'claude-code' })).key)).mode).toBe('auto')
    // An app with no modes has none
    expect((await f.workspace((await f.start({ harness: 'pi' })).key)).mode).toBeUndefined()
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
    expect((await f.owner.query(api.artifacts.list, {})).map((a) => [a.slug, a.workspace, a.face ?? false])).toEqual([['garden-plan', key, true]])
    expect((await f.owner.query(api.artifacts.get, { slug: 'garden-plan' })).workspace).toBe(key)
    // Another page of its conversation says whose it is too, and is not the one it shows
    await f.t.run((ctx) =>
      ctx.db.insert('artifacts', {
        userId: f.ids.user,
        slug: 'garden-shopping',
        title: 'Garden shopping',
        currentVersion: 1,
        lastVersion: 1,
        bytes: 1,
        createdAt: Date.now() - 1000,
        updatedAt: Date.now() - 1000,
        machineId: f.ids.laptop,
        session: { harness: 'codex', id: 'thread-5' },
      }),
    )
    const listed = new Map((await f.owner.query(api.artifacts.list, {})).map((a) => [a.slug, [a.workspace, a.face ?? false]]))
    expect(listed.get('garden-plan')).toEqual([key, true])
    expect(listed.get('garden-shopping')).toEqual([key, false])
    // The one it shows goes by the workspace's name on the site, which is said beside its own title
    await f.owner.mutation(api.workspaces.rename, { key, title: 'Our garden' })
    const named = new Map((await f.owner.query(api.artifacts.list, {})).map((a) => [a.slug, [a.title, a.shownAs ?? null]]))
    expect(named.get('garden-plan')).toEqual(['Garden plan', 'Our garden'])
    expect(named.get('garden-shopping')).toEqual(['Garden shopping', null])
    // What is typed with a page there still goes to the conversation, by the workspace's own record
    await f.message(key, 'Bigger beds', 'typed-with-a-page')
    expect((await f.inbox()).clicks.map((c) => [c.name, c.workspace])).toEqual([['it:message', key]])
    // A page that is gone is shown no more
    await f.owner.mutation(api.artifacts.remove, { artifactId: page })
    expect((await f.owner.query(api.workspaces.get, { key })).face).toBeNull()
  })

  test('when the page it shows is deleted, it shows the one its conversation opened before, and goes back to its words only with none left', async () => {
    const f = await fixture()
    const { key } = await f.start({ harness: 'codex' })
    await begin(f, key, 'run-1', 'thread-6')
    const page = (slug: string) =>
      f.t.run((ctx) =>
        ctx.db.insert('artifacts', {
          userId: f.ids.user,
          slug,
          title: slug,
          currentVersion: 1,
          lastVersion: 1,
          bytes: 1,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          machineId: f.ids.laptop,
          session: { harness: 'codex', id: 'thread-6' },
        }),
      )
    const plan = await page('the-plan')
    const preview = await page('preview')
    for (const slug of ['the-plan', 'preview']) {
      vi.advanceTimersByTime(1000)
      await f.laptop.mutation(api.displays.show, { slug, session: { harness: 'codex', id: 'thread-6' } })
    }
    expect((await f.owner.query(api.workspaces.get, { key })).face?.slug).toBe('preview')
    await f.laptop.mutation(api.artifacts.remove, { artifactId: preview })
    expect((await f.owner.query(api.workspaces.get, { key })).face?.slug).toBe('the-plan')
    // And it is the workspace's page on Pages, and no card of its own
    expect((await f.owner.query(api.artifacts.list, {})).map((a) => [a.slug, a.face ?? false])).toEqual([['the-plan', true]])
    await f.laptop.mutation(api.artifacts.remove, { artifactId: plan })
    expect((await f.owner.query(api.workspaces.get, { key })).face).toBeNull()
  })
})

describe('what the person does on a workspace’s pages', () => {
  /** A page the conversation made, with one version, on the laptop. */
  const pageOf = (f: F, slug: string, conversation: string, harness = 'codex') =>
    f.t.run((ctx) =>
      ctx.db.insert('artifacts', {
        userId: f.ids.user,
        slug,
        title: 'Garden plan',
        currentVersion: 1,
        lastVersion: 1,
        bytes: 1,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        machineId: f.ids.laptop,
        session: { harness, id: conversation },
      }),
    )
  /** A click on a page, as the site sends it: `attended` where it saw a sign that someone had just used the page. */
  const press = async (f: F, artifactId: Id<'artifacts'>, clientActionId: string, attended: boolean) => {
    const { until } = await f.owner.mutation(api.actions.replayGrant, {})
    return f.owner.mutation(api.actions.submit, {
      artifactId,
      displayKey: DISPLAY,
      replayUntil: until,
      envelope: { v: 1, clientActionId, name: 'pick-bed', payload: '{"bed":2}', contentVersion: 1, attended },
    })
  }
  /** A workspace in Codex, bound to `thread-5`, whose start's run has ended, with a page of its conversation's. */
  async function working(over: Record<string, unknown> = {}) {
    const f = await fixture()
    const { key } = await f.start({ harness: 'codex', mode: 'ask', ...over })
    await begin(f, key, 'run-1', 'thread-5')
    await f.laptop.mutation(api.workspaces.ended, { key, run: 'run-1', outcome: 'ok' })
    await f.t.finishAllScheduledFunctions(vi.runAllTimers)
    const page = await pageOf(f, 'garden-plan', 'thread-5')
    return { f, key, page }
  }
  const reopen = (f: F, ids: string[], conversation = 'thread-5', run = 'run-2') =>
    f.laptop.mutation(api.machines.runBegan, { for: { harness: 'codex', id: conversation }, run, ids, modes: ['codex'] })

  test('a person’s click there is offered with what is typed to the workspace, and reopens its conversation without Auto-wake, in the mode it was started in', async () => {
    const { f, key, page } = await working()
    const { actionId } = await press(f, page, 'pressed-on-page-1', true)
    const offered = await f.inbox()
    expect(offered.clicks.map((c) => [c.id, c.name, c.session, c.inWorkspace, c.workspace])).toEqual([
      [actionId, 'pick-bed', { harness: 'codex', id: 'thread-5' }, key, undefined],
    ])
    expect(await reopen(f, [actionId])).toEqual({ stopped: false, mode: 'ask' })
    // Wherever else it is offered, it says the same: here, to its conversation that is open
    const listening = await f.laptop.query(api.delivery.inboxPage, { listening: [{ harness: 'codex', id: 'thread-5' }], queues: [], after: [] })
    expect(listening.clicks.map((c) => c.inWorkspace)).toEqual([key])
    // And another machine is offered none of it
    expect((await f.inbox(f.studio)).clicks).toEqual([])
  })

  test('what a page of it sent with no sign of anyone at it waits for Auto-wake, as on any page, and is never told to reopen it', async () => {
    const { f, page } = await working()
    const { actionId } = await press(f, page, 'sent-by-itself-1', false)
    expect((await f.inbox()).clicks).toEqual([])
    const listening = await f.laptop.query(api.delivery.inboxPage, { listening: [{ harness: 'codex', id: 'thread-5' }], queues: [], after: [] })
    expect(listening.clicks.map((c) => [c.id, c.inWorkspace])).toEqual([[actionId, undefined]])
    // A machine that reopened for it alone is told that reopening is off
    expect(await reopen(f, [actionId])).toMatchObject({ off: true })
    // With a person's click beside it, it goes with that one
    const { actionId: theirs } = await press(f, page, 'pressed-on-page-2', true)
    expect(await reopen(f, [actionId, theirs])).toEqual({ stopped: false, mode: 'ask' })
    // Where Auto-wake is on for the app, it reopens it by itself, within Auto-wake's own limits
    await f.t.run((ctx) => ctx.db.patch(f.ids.laptop, { wakes: [{ harness: 'codex', since: Date.now() - 1000 }] }))
    expect(await reopen(f, [actionId], 'thread-5', 'run-3')).toEqual({ stopped: false, mode: 'ask' })
  })

  test('a page another conversation has taken is that conversation’s, and what waits on it is offered under no workspace', async () => {
    const { f, key, page } = await working()
    const { actionId: before } = await press(f, page, 'pressed-before-take', true)
    expect((await f.inbox()).clicks.map((c) => c.inWorkspace)).toEqual([key])
    await f.laptop.mutation(api.artifacts.take, { slug: 'garden-plan', session: { harness: 'codex', id: 'thread-other' } })
    await f.t.finishAllScheduledFunctions(vi.runAllTimers)
    vi.advanceTimersByTime(10)
    const { actionId: after } = await press(f, page, 'pressed-after-take', true)
    expect((await f.inbox()).clicks).toEqual([])
    const there = await f.laptop.query(api.delivery.inboxPage, { listening: [{ harness: 'codex', id: 'thread-other' }], queues: [], after: [] })
    expect(there.clicks.map((c) => [c.id, c.inWorkspace])).toEqual([
      [before, undefined],
      [after, undefined],
    ])
    expect(await reopen(f, [after], 'thread-other')).toMatchObject({ off: true })
    // Taken back by the workspace's conversation, it is the workspace's again, with what waits on it
    await f.laptop.mutation(api.artifacts.take, { slug: 'garden-plan', session: { harness: 'codex', id: 'thread-5' } })
    await f.t.finishAllScheduledFunctions(vi.runAllTimers)
    expect((await f.inbox()).clicks.map((c) => [c.id, c.inWorkspace])).toEqual([
      [before, key],
      [after, key],
    ])
  })

  test('a click leased when its page went to the workspace’s conversation is offered under the workspace once it is given back or its lease runs out', async () => {
    const { f, key } = await working()
    const notes = await pageOf(f, 'notes', 'thread-other')
    const { actionId: given } = await press(f, notes, 'pressed-on-notes-1', true)
    vi.advanceTimersByTime(10)
    const { actionId: lapsed } = await press(f, notes, 'pressed-on-notes-2', true)
    // Another conversation's page: nothing to do with the workspace, and the machine takes both
    expect(await f.laptop.mutation(api.delivery.claim, { ids: [given, lapsed] })).toEqual([given, lapsed])
    // While they are out, the page goes to the workspace's conversation, and what is waiting on it goes there; these are not waiting
    await f.laptop.mutation(api.artifacts.take, { slug: 'notes', session: { harness: 'codex', id: 'thread-5' } })
    await f.t.finishAllScheduledFunctions(vi.runAllTimers)
    // One is given back, and the other's lease runs out
    await f.laptop.mutation(api.delivery.release, { id: given })
    expect((await f.inbox()).clicks.map((c) => [c.id, c.session, c.inWorkspace])).toEqual([[given, { harness: 'codex', id: 'thread-5' }, key]])
    vi.advanceTimersByTime(LEASE_MS + 1000)
    await f.t.mutation(internal.delivery.reap, {})
    expect((await f.inbox()).clicks.map((c) => [c.id, c.inWorkspace])).toEqual([
      [given, key],
      [lapsed, key],
    ])
    expect(await reopen(f, [lapsed])).toEqual({ stopped: false, mode: 'ask' })
  })

  test('only the owner’s own browser types to a workspace’s agent above its page, and a screen’s presses there are the page’s as before', async () => {
    const { f, key, page } = await working()
    /** Words typed in the box above a page, as the site sends them, from the owner's browser or the screen's. */
    const type = async (artifactId: Id<'artifacts'>, text: string, id: string, as = f.owner) => {
      const { until } = await as.mutation(api.actions.replayGrant, {})
      return as.mutation(api.actions.message, { artifactId, displayKey: DISPLAY, clientActionId: id, text, replayUntil: until })
    }
    expect(await code(type(page, 'From the television', 'typed-by-screen-1', f.screen))).toBe('forbidden')
    const { actionId: theirs } = await type(page, 'From the owner', 'typed-by-owner-1')
    expect((await f.inbox()).clicks.map((c) => [c.id, c.name, c.inWorkspace])).toEqual([[theirs, 'it:message', key]])
    // A press on the page from the screen is what was done on the page, and reopens it as any press does
    vi.advanceTimersByTime(10)
    const { until } = await f.screen.mutation(api.actions.replayGrant, {})
    const { actionId: pressed } = await f.screen.mutation(api.actions.submit, {
      artifactId: page,
      displayKey: DISPLAY,
      replayUntil: until,
      envelope: { v: 1, clientActionId: 'pressed-by-screen-1', name: 'pick-bed', payload: '{"bed":2}', contentVersion: 1, attended: true },
    })
    expect((await f.inbox()).clicks.map((c) => [c.id, c.inWorkspace])).toEqual([
      [theirs, key],
      [pressed, key],
    ])
    // On a page of a conversation that is no workspace's, a screen types as it always has
    const notes = await pageOf(f, 'notes', 'thread-other')
    const { actionId: plain } = await type(notes, 'From the television', 'typed-by-screen-2', f.screen)
    const there = await f.laptop.query(api.delivery.inboxPage, { listening: [{ harness: 'codex', id: 'thread-other' }], queues: [], after: [] })
    expect(there.clicks.map((c) => [c.id, c.inWorkspace])).toEqual([[plain, undefined]])
  })

  test('what a screen typed above a page before its conversation was a workspace’s is never the person’s words to the workspace', async () => {
    const f = await fixture()
    const { key } = await f.start({ harness: 'codex', via: 't3' })
    await begin(f, key, 'run-t3')
    await f.laptop.mutation(api.workspaces.ended, { key, run: 'run-t3', outcome: 'ok' })
    const page = await pageOf(f, 'garden-plan', 'thread-from-t3')
    const { until } = await f.screen.mutation(api.actions.replayGrant, {})
    const typed = { artifactId: page, displayKey: DISPLAY, text: 'From the television', replayUntil: until }
    const { actionId } = await f.screen.mutation(api.actions.message, { ...typed, clientActionId: 'typed-by-screen-before' })
    await f.laptop.mutation(api.workspaces.bind, { key, harness: 'codex', conversation: 'thread-from-t3' })
    await f.t.finishAllScheduledFunctions(vi.runAllTimers)
    // Not offered under the workspace, and not reopened for without Auto-wake
    expect((await f.inbox()).clicks).toEqual([])
    expect(await reopen(f, [actionId], 'thread-from-t3')).toMatchObject({ off: true })
    // And from now on the screen may not type there
    expect(await code(f.screen.mutation(api.actions.message, { ...typed, clientActionId: 'typed-by-screen-after' }))).toBe('forbidden')
  })

  test('a workspace’s conversation carries on as another of its machine, and never into one another workspace runs in', async () => {
    const { f, key, page } = await working()
    const other = await f.start({ harness: 'claude-code' })
    await begin(f, other.key, 'run-o', UUID)
    // Onto the other workspace's conversation: refused, and nothing moves
    expect(await code(f.laptop.mutation(api.artifacts.carryOn, { from: { harness: 'codex', id: 'thread-5' }, to: { harness: 'claude-code', id: UUID } }))).toBe(
      'conflict',
    )
    expect(await f.workspace(key)).toMatchObject({ harness: 'codex', conversation: 'thread-5' })
    expect(await f.workspace(other.key)).toMatchObject({ harness: 'claude-code', conversation: UUID })
    expect(await f.t.run(async (ctx) => (await ctx.db.get(page))!.session)).toEqual({ harness: 'codex', id: 'thread-5' })
    // A workspace's own record that It has not bound is bound only by binding, with its checks
    const unbound = await f.start({ harness: 'codex' })
    expect(
      await code(f.laptop.mutation(api.artifacts.carryOn, { from: { harness: 'it:unbound', id: unbound.key }, to: { harness: 'codex', id: 'thread-9' } })),
    ).toBe('invalid')
    expect((await f.workspace(unbound.key)).conversation).toBeUndefined()
    // As T3 Code switches a thread to another agent app: the workspace and its pages go to the conversation it carries on as
    expect(
      await f.laptop.mutation(api.artifacts.carryOn, { from: { harness: 'codex', id: 'thread-5' }, to: { harness: 'claude-code', id: 'claude-after-switch' } }),
    ).toEqual({ moved: 2 })
    expect(await f.workspace(key)).toMatchObject({ harness: 'claude-code', conversation: 'claude-after-switch' })
    expect(await f.t.run(async (ctx) => (await ctx.db.get(page))!.session)).toEqual({ harness: 'claude-code', id: 'claude-after-switch' })
  })

  test('a page the conversation made before It knew it is the workspace’s once it is bound', async () => {
    const f = await fixture()
    const { key } = await f.start({ harness: 'codex', via: 't3' })
    await begin(f, key, 'run-t3')
    await f.laptop.mutation(api.workspaces.ended, { key, run: 'run-t3', outcome: 'ok' })
    const page = await pageOf(f, 'garden-plan', 'thread-from-t3')
    const { actionId } = await press(f, page, 'pressed-before-bind', true)
    expect((await f.inbox()).clicks).toEqual([])
    await f.laptop.mutation(api.workspaces.bind, { key, harness: 'codex', conversation: 'thread-from-t3' })
    await f.t.finishAllScheduledFunctions(vi.runAllTimers)
    expect((await f.inbox()).clicks.map((c) => [c.id, c.inWorkspace])).toEqual([[actionId, key]])
  })

  test('a workspace that is archived, stopped or failed is reopened for a click on its page as for what is typed to it', async () => {
    // Archived: put away from Pages, and nothing about its agent changes
    const archived = await working()
    await archived.f.owner.mutation(api.workspaces.archive, { key: archived.key })
    const a = await press(archived.f, archived.page, 'pressed-when-archived', true)
    expect((await archived.f.inbox()).clicks.map((c) => [c.id, c.inWorkspace])).toEqual([[a.actionId, archived.key]])
    expect(await reopen(archived.f, [a.actionId])).toEqual({ stopped: false, mode: 'ask' })

    // Stopped: what was done before the stop goes with it, and what is done after sets it going again
    const stopped = await working()
    const early = await press(stopped.f, stopped.page, 'pressed-before-stop', true)
    vi.advanceTimersByTime(1000)
    expect(await stopped.f.owner.mutation(api.workspaces.stop, { key: stopped.key })).toEqual({ stopping: true })
    await stopped.f.t.finishAllScheduledFunctions(vi.runAllTimers)
    vi.advanceTimersByTime(1000)
    const late = await press(stopped.f, stopped.page, 'pressed-after-stop', true)
    expect((await stopped.f.inbox()).clicks.map((c) => c.id)).toEqual([late.actionId])
    expect(await reopen(stopped.f, [early.actionId])).toEqual({ stopped: true })
    expect(await reopen(stopped.f, [late.actionId])).toEqual({ stopped: false, mode: 'ask' })

    // Failed after its agent joined: typing to it reopens it, and so does a click on its page
    const failed = await fixture()
    const { key } = await failed.start({ harness: 'codex' })
    await begin(failed, key, 'run-1', 'thread-6')
    await failed.laptop.mutation(api.workspaces.ended, { key, run: 'run-1', outcome: 'failed', failure: 'timed_out' })
    expect((await failed.owner.query(api.workspaces.get, { key })).status).toBe('failed')
    const page = await pageOf(failed, 'failed-plan', 'thread-6')
    const pressed = await press(failed, page, 'pressed-when-failed', true)
    expect((await failed.inbox()).clicks.map((c) => [c.id, c.inWorkspace])).toEqual([[pressed.actionId, key]])
    expect(await reopen(failed, [pressed.actionId], 'thread-6')).toMatchObject({ stopped: false })
  })

  test('a machine where It does not reopen conversations reopens it for neither a click nor what is typed', async () => {
    const { f, key, page } = await working()
    await f.t.run((ctx) => ctx.db.patch(f.ids.laptop, { system: 'win32', reopens: false }))
    const pressed = await press(f, page, 'pressed-on-windows', true)
    vi.advanceTimersByTime(10)
    const typed = await f.message(key, 'And on Windows', 'typed-on-windows')
    // Offered all the same, for its conversation's add-on and for `it wait`, as what is typed is
    expect((await f.inbox()).clicks.map((c) => c.id)).toEqual([pressed.actionId, typed.actionId])
    expect(await reopen(f, [pressed.actionId])).toMatchObject({ off: true })
    expect(await reopen(f, [typed.actionId])).toMatchObject({ off: true })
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

  test('that says which run and turn it was pressed for stops those, and the start’s own work whatever was said of it by then, and nothing that began since', async () => {
    const f = await fixture()
    const { key } = await f.start({ harness: 'codex' })
    const seen = async () => {
      const { run, turn } = await f.owner.query(api.workspaces.get, { key })
      return { expectedRun: run?.identity ?? null, expectedTurn: turn?.endedAt === null ? turn.since : null }
    }
    /** Pressed at a moment, a second and more before It has it. */
    const stop = async (what: Awaited<ReturnType<typeof seen>>, madeAt = Date.now()) => {
      vi.advanceTimersByTime(1500)
      return (await f.owner.mutation(api.workspaces.stop, { key, ...what, madeAt, madeWithin: 10 })).stopping
    }
    const of = { harness: 'codex', id: 'thread-7' }
    const waiting = async () => (await f.inbox()).clicks.map((c) => c.id)
    // Pressed as the start waited for its machine, and arrived once its run had begun: the person meant that very work
    const early = await seen()
    await begin(f, key, 'run-1', of.id)
    const first = await seen()
    const pressedFirst = Date.now()
    expect(await stop(early)).toBe(true)
    expect((await f.laptop.query(api.machines.me, {})).runs).toMatchObject([{ run: 'run-1', stop: true }])
    await f.laptop.mutation(api.workspaces.ended, { key, run: 'run-1', outcome: 'stopped' })
    // What is typed since sets it going again: a stop of the run before is for nothing that runs or waits now
    vi.advanceTimersByTime(1000)
    const { actionId } = await f.message(key, 'Carry on after all', 'typed-after-stop-1')
    expect([await stop(first, pressedFirst), await waiting()]).toEqual([false, [actionId]])
    await f.laptop.mutation(api.machines.runBegan, { for: of, run: 'run-2', ids: [actionId], modes: ['codex'] })
    expect([await stop(first, pressedFirst), await stop(early, pressedFirst)]).toEqual([false, false])
    expect((await f.laptop.query(api.machines.me, {})).runs).toMatchObject([{ run: 'run-2' }])
    expect((await f.owner.query(api.workspaces.get, { key })).stopping).toBe(false)
    expect(await stop(await seen())).toBe(true)
    await f.laptop.mutation(api.machines.runEnded, { for: of, run: 'run-2', ok: true })
    // The same of a turn in the person's own window of the app, which is no run of It's
    await f.laptop.mutation(api.turns.say, { for: of, running: true })
    const turn = await seen()
    expect(turn).toEqual({ expectedRun: null, expectedTurn: Date.now() })
    await f.laptop.mutation(api.turns.say, { for: of, running: false })
    vi.advanceTimersByTime(1000)
    await f.laptop.mutation(api.turns.say, { for: of, running: true })
    expect([await stop(turn), await stop(await seen())]).toEqual([false, true])
  })

  test('that waited in a browser keeps what was typed after it was pressed, there or on another screen, and takes what was typed before it, whenever each arrives', async () => {
    const f = await fixture()
    const { key } = await f.start({ harness: 'codex' })
    await begin(f, key, 'run-1', 'thread-8')
    const { run } = await f.owner.query(api.workspaces.get, { key })
    const type = async (text: string, id: string, at = Date.now()) => {
      const { until } = await f.owner.mutation(api.actions.replayGrant, {})
      return f.owner.mutation(api.workspaces.message, { key, text, clientActionId: id, displayKey: DISPLAY, replayUntil: until, madeAt: at, madeWithin: 5 })
    }
    vi.advanceTimersByTime(1000)
    const early = await type('Typed before it, and waiting', 'typed-early')
    vi.advanceTimersByTime(1000)
    // The browser loses It: something is typed there, Stop is pressed, and something else is typed
    const heldBefore = Date.now()
    vi.advanceTimersByTime(1000)
    const pressed = Date.now()
    vi.advanceTimersByTime(1000)
    const heldAfter = Date.now()
    vi.advanceTimersByTime(5000)
    const elsewhere = await type('Typed on the phone meanwhile', 'typed-on-the-phone')
    vi.advanceTimersByTime(5000)
    // It is back: one of the browser's messages comes before the stop, and one after it
    const first = await type('Typed there before Stop', 'typed-there-before', heldBefore)
    expect(await f.owner.mutation(api.workspaces.stop, { key, expectedRun: run!.identity, expectedTurn: null, madeAt: pressed, madeWithin: 5 })).toEqual({
      stopping: true,
    })
    const second = await type('Do this instead', 'typed-there-after', heldAfter)
    const third = await type('Typed there before Stop as well', 'typed-there-before-2', heldBefore + 1)
    await f.t.finishAllScheduledFunctions(vi.runAllTimers)
    const fates = new Map((await f.owner.query(api.workspaces.get, { key })).messages.map((m) => [m.actionId, m.fate]))
    expect([early, first, third, elsewhere, second].map((m) => fates.get(m.actionId) === 'dropped')).toEqual([true, true, true, false, false])
    expect((await f.laptop.query(api.machines.me, {})).runs).toMatchObject([{ run: 'run-1', stop: true }])
    // What is counted as waiting is what is left of it
    expect((await f.inbox()).clicks.map((c) => c.id)).toEqual([second.actionId, elsewhere.actionId])
    expect(await f.t.run(async (ctx) => (await ctx.db.query('tallies').first())?.waiting)).toBe(2)
  })

  test('that waited in a browser takes what was typed before it and came first, also where nothing runs, and before its conversation is known', async () => {
    const f = await fixture()
    const type = async (key: string, id: string, at: number) => {
      const { until } = await f.owner.mutation(api.actions.replayGrant, {})
      return f.owner.mutation(api.workspaces.message, {
        key,
        text: 'Typed',
        clientActionId: id,
        displayKey: DISPLAY,
        replayUntil: until,
        madeAt: at,
        madeWithin: 5,
      })
    }
    const fates = async (key: string) => (await f.owner.query(api.workspaces.get, { key })).messages.slice(1).map((m) => m.fate)
    const late = async (key: string, id: string) => {
      const typed = Date.now()
      vi.advanceTimersByTime(1000)
      const pressed = Date.now()
      vi.advanceTimersByTime(10_000)
      await type(key, id, typed)
      const { run } = await f.owner.query(api.workspaces.get, { key })
      const { stopping } = await f.owner.mutation(api.workspaces.stop, {
        key,
        expectedRun: run?.identity ?? null,
        expectedTurn: null,
        madeAt: pressed,
        madeWithin: 5,
      })
      return [stopping, await fates(key)]
    }
    const starting = await f.start({ harness: 'pi' })
    await begin(f, starting.key, 'run-p')
    expect(await late(starting.key, 'typed-as-it-started')).toEqual([true, ['dropped']])
    const idle = await f.start({ harness: 'codex' })
    await begin(f, idle.key, 'run-1', 'thread-9')
    await f.laptop.mutation(api.workspaces.ended, { key: idle.key, run: 'run-1', outcome: 'ok' })
    expect(await late(idle.key, 'typed-while-idle')).toEqual([true, ['dropped']])
  })

  test('that waited in a browser takes what was typed there before it, also of an agent whose conversation It does not know yet', async () => {
    const f = await fixture()
    const { key } = await f.start({ harness: 'codex' })
    await begin(f, key, 'run-1')
    const { run } = await f.owner.query(api.workspaces.get, { key })
    const type = async (text: string, id: string, at: number) => {
      const { until } = await f.owner.mutation(api.actions.replayGrant, {})
      return f.owner.mutation(api.workspaces.message, { key, text, clientActionId: id, displayKey: DISPLAY, replayUntil: until, madeAt: at, madeWithin: 5 })
    }
    // The browser loses It: something is typed there, Stop is pressed, and something else is typed
    const heldBefore = Date.now()
    vi.advanceTimersByTime(1000)
    const pressed = Date.now()
    vi.advanceTimersByTime(1000)
    const heldAfter = Date.now()
    vi.advanceTimersByTime(5000)
    // It is back, and both messages come before the stop does
    const before = await type('Typed before Stop', 'typed-unbound-before', heldBefore)
    const after = await type('Typed after Stop', 'typed-unbound-after', heldAfter)
    await f.owner.mutation(api.workspaces.stop, { key, expectedRun: run!.identity, expectedTurn: null, madeAt: pressed, madeWithin: 5 })
    await f.t.finishAllScheduledFunctions(vi.runAllTimers)
    const fates = new Map((await f.owner.query(api.workspaces.get, { key })).messages.map((m) => [m.actionId, m.fate]))
    expect([before, after].map((m) => fates.get(m.actionId))).toEqual(['dropped', 'held'])
    expect(await f.t.run(async (ctx) => (await ctx.db.query('tallies').first())?.waiting)).toBe(1)
  })

  test('that waited in a browser takes what was typed there before it, where the agent was between turns and that came first', async () => {
    const f = await fixture()
    const { key } = await f.start({ harness: 'codex' })
    await begin(f, key, 'run-1', 'thread-9')
    await f.laptop.mutation(api.workspaces.ended, { key, run: 'run-1', outcome: 'ok' })
    vi.advanceTimersByTime(1000)
    // The browser loses It: something is typed there, and then Stop is pressed
    const typed = Date.now()
    vi.advanceTimersByTime(1000)
    const pressed = Date.now()
    vi.advanceTimersByTime(5000)
    const { until } = await f.owner.mutation(api.actions.replayGrant, {})
    await f.owner.mutation(api.workspaces.message, {
      key,
      text: 'Typed before Stop',
      clientActionId: 'typed-idle-before',
      displayKey: DISPLAY,
      replayUntil: until,
      madeAt: typed,
      madeWithin: 5,
    })
    const stop = { key, expectedRun: null, expectedTurn: null, madeAt: pressed, madeWithin: 5 }
    expect(await f.owner.mutation(api.workspaces.stop, stop)).toEqual({ stopping: true })
    expect((await f.inbox()).clicks).toEqual([])
    // What was typed after it was pressed is nothing for it to stop
    vi.advanceTimersByTime(1000)
    const { actionId } = await f.message(key, 'Do this instead', 'typed-idle-after')
    expect(await f.owner.mutation(api.workspaces.stop, stop)).toEqual({ stopping: false })
    expect((await f.inbox()).clicks.map((c) => c.id)).toEqual([actionId])
  })

  test('of a thread of T3 Code pressed as it started stops its first turn, and none that the person set going by typing since', async () => {
    const f = await fixture()
    const { key } = await f.start({ harness: 'codex', via: 't3' })
    const of = { harness: 'codex', id: 'thread-t3' }
    await begin(f, key, 'run-t3')
    await f.laptop.mutation(api.workspaces.ended, { key, run: 'run-t3', outcome: 'ok' })
    await f.laptop.mutation(api.workspaces.bind, { key, harness: 'codex', conversation: of.id })
    const stop = () => f.owner.mutation(api.workspaces.stop, { key, expectedRun: null, expectedTurn: null })
    vi.advanceTimersByTime(1000)
    await f.laptop.mutation(api.turns.say, { for: of, running: true })
    vi.advanceTimersByTime(1000)
    expect(await stop()).toEqual({ stopping: true })
    await f.laptop.mutation(api.turns.say, { for: of, running: false })
    vi.advanceTimersByTime(1000)
    await f.message(key, 'Carry on after all', 'typed-after-t3-stop')
    await f.laptop.mutation(api.turns.say, { for: of, running: true })
    expect(await stop()).toEqual({ stopping: false })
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

  test('a thread of T3 Code is stopped through the stops its machine is told of, by the workspace’s id until It knows the conversation, and once for each stop', async () => {
    /**
     * What the connector puts to T3 Code of the stops `machines.me` gives, as it reads them: by the
     * conversation, a stop asked later than the last it heard of that conversation, and none before
     * it has heard once which stops there are.
     */
    const connector = () => {
      const seen = new Map<string, number>()
      let heard = false
      return (stops: { harness: string; sessionId: string; at: number }[]) => {
        const put: string[] = []
        for (const s of stops) {
          const key = `${s.harness}:${s.sessionId}`
          const before = seen.get(key)
          seen.set(key, s.at)
          if (heard && (before === undefined || before < s.at)) put.push(key)
        }
        heard = true
        return put
      }
    }
    const f = await fixture()
    const heard = connector()
    const stops = async () => (await f.laptop.query(api.machines.me, {})).stops
    expect(await stops()).toEqual([])
    expect(heard(await stops())).toEqual([])
    const { key } = await f.start({ harness: 'codex', via: 't3' })
    await begin(f, key, 'run-t3')
    // T3 Code launched the thread, which It holds no run of, and It does not know the conversation yet
    await f.laptop.mutation(api.workspaces.ended, { key, run: 'run-t3', outcome: 'ok' })
    expect((await f.laptop.query(api.machines.me, {})).runs).toEqual([])
    vi.advanceTimersByTime(1000)
    expect(await f.owner.mutation(api.workspaces.stop, { key })).toEqual({ stopping: true })
    const first = await stops()
    expect(first).toEqual([{ harness: 'codex', sessionId: key, at: Date.now() }])
    expect(heard(first)).toEqual([`codex:${key}`])
    expect(heard(await stops())).toEqual([])
    // Bound since, the stop it put already is not put again under the conversation
    await f.laptop.mutation(api.workspaces.bind, { key, harness: 'codex', conversation: 'thread-from-t3' })
    await f.t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(heard(await stops())).toEqual([])
    // The person types to it, and stops it again: that stop is the conversation's
    vi.advanceTimersByTime(1000)
    await f.message(key, 'Carry on after all', 'typed-after-t3-stop')
    vi.advanceTimersByTime(1000)
    expect(await f.owner.mutation(api.workspaces.stop, { key })).toEqual({ stopping: true })
    expect(heard(await stops())).toEqual(['codex:thread-from-t3'])
    // And a third time, with nothing typed between: It cannot tell whether the thread is at work, so it is asked again
    vi.advanceTimersByTime(1000)
    expect(await f.owner.mutation(api.workspaces.stop, { key })).toEqual({ stopping: true })
    expect(heard(await stops())).toEqual(['codex:thread-from-t3'])
    // A machine is told only its own stops: the other machine hears none of them
    expect((await f.studio.query(api.machines.me, {})).stops).toEqual([])
  })

  test('a thread T3 Code never launched is not stopped, as there is nothing to stop', async () => {
    const f = await fixture()
    const { key } = await f.start({ harness: 'codex', via: 't3' })
    await begin(f, key, 'run-t3')
    await f.laptop.mutation(api.workspaces.ended, { key, run: 'run-t3', outcome: 'failed', failure: 't3_refused' })
    expect(await f.owner.query(api.workspaces.get, { key })).toMatchObject({ status: 'failed', failure: 't3_refused' })
    expect(await f.owner.mutation(api.workspaces.stop, { key })).toEqual({ stopping: false })
    expect((await f.laptop.query(api.machines.me, {})).stops).toEqual([])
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

  test('a run in less than the mode chosen is said with the workspace, before its conversation is known and after, until its next run begins', async () => {
    const f = await fixture()
    const { key } = await f.start({ harness: 'codex', mode: 'full-access' })
    await begin(f, key, 'run-1')
    const ran = async () => {
      const { mode, note } = await f.owner.query(api.workspaces.get, { key })
      return { mode, note }
    }
    const noted = (id: string, run: string, more = {}, as = f.laptop) =>
      as.mutation(api.machines.runNoted, { for: { harness: 'codex', id }, run, why: 'refused', mode: 'full-access', instead: 'ask', ...more })
    expect(await ran()).toEqual({ mode: 'full-access', note: null })
    // By its own machine, of its own run, and nobody else
    expect(await noted(key, 'run-1', {}, f.studio)).toEqual({ noted: false })
    expect(await noted(key, 'run-0')).toEqual({ noted: false })
    expect(await ran()).toEqual({ mode: 'full-access', note: null })
    expect(await noted(key, 'run-1')).toEqual({ noted: true })
    // The mode chosen stays the one its conversation is reopened in, and the one it is started again in
    expect(await ran()).toEqual({ mode: 'full-access', note: 'refused:full-access:ask:start' })
    expect((await f.owner.query(api.workspaces.list, {}))[0]).toMatchObject({ mode: 'full-access', note: 'refused:full-access:ask:start' })
    // Over, it is still what its agent ran in
    await f.laptop.mutation(api.workspaces.bind, { key, harness: 'codex', conversation: 'thread-1' })
    await f.laptop.mutation(api.workspaces.ended, { key, run: 'run-1', outcome: 'ok' })
    expect((await ran()).note).toBe('refused:full-access:ask:start')
    // Reopened, it is asked for the mode chosen, and says anew where it ran in less
    const thread = { harness: 'codex', id: 'thread-1' }
    expect(await f.laptop.mutation(api.machines.runBegan, { for: thread, run: 'run-2', modes: ['codex'] })).toMatchObject({ mode: 'full-access' })
    expect((await ran()).note).toBeNull()
    await noted('thread-1', 'run-2')
    expect((await ran()).note).toBe('refused:full-access:ask')
    await f.laptop.mutation(api.workspaces.began, { key, run: 'run-3' })
    expect((await ran()).note).toBeNull()
  })

  test('a conversation reopened in more than it was last in is said with the workspace only where that is still less than the mode chosen', async () => {
    const f = await fixture()
    const { key } = await f.start({ mode: 'bypassPermissions' })
    await begin(f, key, 'run-1', UUID)
    await f.laptop.mutation(api.workspaces.ended, { key, run: 'run-1', outcome: 'ok' })
    const reopened = async (run: string, instead: string) => {
      const its = { harness: 'claude-code', id: UUID }
      await f.laptop.mutation(api.machines.runBegan, { for: its, run, modes: ['claude-code'] })
      expect(await f.laptop.mutation(api.machines.runNoted, { for: its, run, why: 'raised', mode: 'default', instead })).toEqual({ noted: true })
      // The run itself keeps what its machine said
      expect((await f.t.run((ctx) => ctx.db.get(f.ids.laptop)))?.runs?.find((r) => r.run === run)?.note).toBe(`raised:default:${instead}`)
      return (await f.owner.query(api.workspaces.get, { key })).note
    }
    // Last in Manual in the person's own window, and reopened as chosen: nothing differs from the mode the workspace names
    expect(await reopened('run-2', 'bypassPermissions')).toBeNull()
    // As root it is reopened in Auto, which is more than Manual and less than what was chosen
    expect(await reopened('run-3', 'auto')).toBe('refused:bypassPermissions:auto')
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

  /** A workspace in Codex on the laptop whose conversation opened a page, which is the one it shows, and made another it has not opened. */
  const withPages = async () => {
    const f = await fixture()
    const { key } = await f.start({ harness: 'codex' })
    await begin(f, key, 'run-1', 'thread-say')
    const session = { harness: 'codex', id: 'thread-say' }
    for (const slug of ['garden-plan', 'garden-shopping'])
      await f.t.run((ctx) =>
        ctx.db.insert('artifacts', {
          userId: f.ids.user,
          slug,
          title: slug,
          currentVersion: 1,
          lastVersion: 1,
          bytes: 1,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          machineId: f.ids.laptop,
          session,
        }),
      )
    await f.laptop.mutation(api.displays.show, { slug: 'garden-plan', session })
    const inWorkspace = async () => {
      const got = await f.owner.query(api.workspaces.get, { key })
      return { said: got.said?.text ?? null, messages: got.messages.filter((m) => m.who === 'agent').map((m) => m.text) }
    }
    const overPage = async (slug: string, as = f.owner) => (await as.query(api.artifacts.get, { slug })).said?.text ?? null
    return { ...f, key, inWorkspace, overPage }
  }

  test('what it says above the page the workspace shows is said in the workspace too, and a screen that shows the page goes on having it above the page', async () => {
    const f = await withPages()
    expect(await f.laptop.mutation(api.artifacts.say, { slug: 'garden-plan', text: ' The beans moved to the south bed. ' })).toEqual({ said: true })
    expect(await f.inWorkspace()).toEqual({ said: 'The beans moved to the south bed.', messages: ['The beans moved to the south bed.'] })
    expect(await f.overPage('garden-plan', f.screen)).toBe('The beans moved to the south bed.')
    // Taken away again, it is the latest in neither, and stays among the messages, as words said to the workspace do
    expect(await f.laptop.mutation(api.artifacts.say, { slug: 'garden-plan', text: '' })).toEqual({ said: false })
    expect(await f.inWorkspace()).toEqual({ said: null, messages: ['The beans moved to the south bed.'] })
    expect(await f.overPage('garden-plan', f.screen)).toBeNull()
  })

  test('a page told more lines in a moment than a conversation is kept of has the last of them as its agent’s latest words, and refuses none', async () => {
    const f = await withPages()
    for (let n = 1; n <= 80; n++) expect(await f.laptop.mutation(api.artifacts.say, { slug: 'garden-plan', text: `Row ${n} of 80` })).toEqual({ said: true })
    const { said, messages } = await f.inWorkspace()
    expect([said, messages.length, messages.at(-1)]).toEqual(['Row 80 of 80', 60, 'Row 60 of 80'])
  })

  test('taking away what it said above its page leaves what it has said to the workspace since', async () => {
    const f = await withPages()
    await f.laptop.mutation(api.artifacts.say, { slug: 'garden-plan', text: 'The beans moved.' })
    vi.advanceTimersByTime(1000)
    await f.laptop.mutation(api.workspaces.say, { key: f.key, text: 'And the peas with them.' })
    expect(await f.overPage('garden-plan')).toBe('The beans moved.')
    await f.laptop.mutation(api.artifacts.say, { slug: 'garden-plan', text: '' })
    expect((await f.inWorkspace()).said).toBe('And the peas with them.')
  })

  test('what is said above another of its pages stays with that page, and another machine’s agent speaks above the page alone', async () => {
    const f = await withPages()
    await f.laptop.mutation(api.artifacts.say, { slug: 'garden-shopping', text: 'Six bags of compost.' })
    expect(await f.overPage('garden-shopping')).toBe('Six bags of compost.')
    expect(await f.studio.mutation(api.artifacts.say, { slug: 'garden-plan', text: 'From the other machine.' })).toEqual({ said: true })
    expect(await f.overPage('garden-plan')).toBe('From the other machine.')
    expect(await f.inWorkspace()).toEqual({ said: null, messages: [] })
  })

  test('it waits on the person’s words once it has answered since the person last typed, and is at work no longer', async () => {
    const f = await fixture()
    const { key } = await f.start({ harness: 'pi' })
    await begin(f, key, 'run-1', 'pi-1')
    await f.laptop.mutation(api.workspaces.ended, { key, run: 'run-1', outcome: 'ok' })
    expect((await f.owner.query(api.workspaces.list, {}))[0]!.waitsOn).toBeNull()
    vi.advanceTimersByTime(1000)
    await f.laptop.mutation(api.workspaces.say, { key, text: 'Which side gets the sun?' })
    expect((await f.owner.query(api.workspaces.list, {}))[0]!.waitsOn).toBe('words')
    vi.advanceTimersByTime(1000)
    await f.message(key, 'The south side', 'answered-1')
    expect((await f.owner.query(api.workspaces.list, {}))[0]!.waitsOn).toBeNull()
    // Nothing is said of it in another word
    expect((await f.owner.query(api.workspaces.list, {}))[0]).not.toHaveProperty('asking')
    expect(await f.owner.query(api.workspaces.get, { key })).not.toHaveProperty('asking')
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

describe('a workspace and its conversation, each read by itself', () => {
  /** The whole as the site puts it together from the two, beside the whole as `get` gives it. */
  const both = async (f: F, key: string, as = f.owner) => {
    const [whole, standing, messages] = await Promise.all([
      as.query(api.workspaces.get, { key }),
      as.query(api.workspaces.standing, { key }),
      as.query(api.workspaces.messages, { key }),
    ])
    // Each names the newest message, by which the site sees that the two belong together
    const { newest, ...rest } = standing
    expect(newest).toBe(messages.at(-1)?.id ?? null)
    return { whole, together: { ...rest, messages }, standing }
  }

  test('are together what it is read as whole, all the way from its start to its being archived', async () => {
    const f = await fixture()
    const { key } = await f.start({ harness: 'codex' })
    const same = async (as = f.owner) => {
      const { whole, together, standing } = await both(f, key, as)
      expect(together).toEqual(whole)
      expect(standing).not.toHaveProperty('messages')
      return whole
    }
    expect((await same()).messages).toHaveLength(1)
    await f.message(key, 'Before it joined', 'typed-apart-0001')
    expect((await same()).messages.map((m) => m.fate)).toEqual(['waiting', 'held'])
    await begin(f, key, 'run-1')
    await f.laptop.mutation(api.workspaces.bind, { key, harness: 'codex', conversation: 'thread-a' })
    await f.t.finishAllScheduledFunctions(vi.runAllTimers)
    await f.laptop.mutation(api.workspaces.doing, { key, text: 'Measuring the beds' })
    await f.laptop.mutation(api.workspaces.say, { key, text: 'Three beds fit.' })
    expect(await same()).toMatchObject({ doing: { text: 'Measuring the beds' }, said: { text: 'Three beds fit.' }, messages: [{}, {}, { who: 'agent' }] })
    const typed = (await f.inbox()).clicks[0]!
    await f.laptop.mutation(api.delivery.claim, { ids: [typed.id as Id<'actions'>] })
    await f.laptop.mutation(api.delivery.handedOff, { id: typed.id as Id<'actions'>, route: 'addon' })
    expect((await same()).messages[1]).toMatchObject({ fate: 'handed' })
    // A paired screen looks on
    await same(f.screen)
    await f.laptop.mutation(api.workspaces.ended, { key, run: 'run-1', outcome: 'failed', failure: 'exited', code: 2 })
    expect(await same()).toMatchObject({ status: 'failed' })
    await f.owner.mutation(api.workspaces.archive, { key })
    expect((await same()).archivedAt).not.toBeNull()
  })

  test('are refused to whoever is refused the whole: another person, a browser that is signed out, a machine, and anyone once it is gone', async () => {
    const f = await fixture()
    const { key } = await f.start()
    const other = await f.t.run(async (ctx) => {
      const user = await ctx.db.insert('users', { subject: 'someone else', createdAt: Date.now() })
      const session = await ctx.db.insert('sessions', {
        userId: user,
        secretHash: 'else',
        role: 'owner',
        createdAt: Date.now(),
        lastSeenAt: Date.now(),
        cookieAt: Date.now(),
      })
      return { user, session }
    })
    const stranger = f.t.withIdentity({ issuer: SITE, subject: other.user, kind: 'browser', sid: other.session })
    const asked = async (as: { query: typeof f.owner.query }) => [
      await code(as.query(api.workspaces.get, { key })),
      await code(as.query(api.workspaces.standing, { key })),
      await code(as.query(api.workspaces.messages, { key })),
    ]
    expect(await asked(f.owner)).toEqual(['ok', 'ok', 'ok'])
    expect(await asked(stranger)).toEqual(['not_found', 'not_found', 'not_found'])
    expect(await asked(f.laptop)).toEqual(['forbidden', 'forbidden', 'forbidden'])
    expect(await asked(f.t)).toEqual(['unauthenticated', 'unauthenticated', 'unauthenticated'])
    await f.t.run((ctx) => ctx.db.delete(f.ids.screen))
    expect(await asked(f.screen)).toEqual(['unauthenticated', 'unauthenticated', 'unauthenticated'])
    await f.t.run(async (ctx) => {
      for (const w of await ctx.db.query('workspaces').collect()) await ctx.db.delete(w._id)
    })
    expect(await asked(f.owner)).toEqual(['not_found', 'not_found', 'not_found'])
  })

  test('say that its machine is there for as long as the machine says so, each half minute and with nothing new to say, read either way', async () => {
    const f = await fixture()
    const { key } = await f.start({ harness: 'pi' })
    const { key: other } = await f.start({ harness: 'pi' })
    await begin(f, key, 'run-1', 'pi-1')
    const said = { connectorVersion: '0.2.0', harnesses: CONNECTED, system: 'linux', starts: ['claude-code', 'codex', 'pi', 't3:codex'] }
    await f.laptop.mutation(api.machines.report, said)
    // For longer than it takes for a machine that is quiet to be called off
    for (let quiet = 0; quiet <= 2 * ALIVE.onlineMs; quiet += ALIVE.everyMs) {
      vi.advanceTimersByTime(ALIVE.everyMs)
      await f.laptop.mutation(api.machines.report, said)
    }
    const { whole, standing } = await both(f, key)
    for (const got of [whole, standing])
      expect(got).toMatchObject({ status: 'working', machineSeenAt: Date.now(), facts: { machine: { seenAt: Date.now(), off: false } } })
    // And so it is of a start that waits for it
    expect((await both(f, other)).standing.facts.machine.seenAt).toBe(Date.now())
  })

  test('a step of its agent, or its machine being heard from, changes nothing the conversation is read from, so the conversation is not sent again', async () => {
    const f = await fixture()
    const { key } = await f.start({ harness: 'pi' })
    await begin(f, key, 'run-1', 'pi-1')
    await f.laptop.mutation(api.workspaces.say, { key, text: 'I am on it.' })
    // The backend runs a query again only where a record it read, or the place of one, is written
    const read = () =>
      f.t.run(async (ctx) => ({
        users: await ctx.db.query('users').collect(),
        sessions: await ctx.db.query('sessions').collect(),
        workspaces: await ctx.db.query('workspaces').collect(),
        messages: await ctx.db.query('workspaceMessages').collect(),
        actions: await ctx.db.query('actions').collect(),
      }))
    const before = await read()
    for (const text of ['Measuring the beds', 'Reading about tomatoes', '']) {
      vi.advanceTimersByTime(1000)
      await f.laptop.mutation(api.workspaces.doing, { key, text })
    }
    await f.t.run((ctx) => ctx.db.patch(f.ids.laptop, { lastSeenAt: Date.now() }))
    expect(await read()).toEqual(before)
    expect((await f.owner.query(api.workspaces.standing, { key })).doings.map((d) => d.text)).toEqual(['Measuring the beds', 'Reading about tomatoes'])
  })
})

describe('the person’s other doings with a workspace', () => {
  test('naming, archiving and bringing back', async () => {
    const f = await fixture()
    const { key } = await f.start()
    const { updatedAt } = await f.owner.query(api.workspaces.get, { key })
    vi.advanceTimersByTime(60_000)
    await f.owner.mutation(api.workspaces.rename, { key, title: '  Spring   plan ' })
    expect(await f.owner.query(api.workspaces.get, { key })).toMatchObject({ title: 'Spring plan', updatedAt })
    expect(await code(f.owner.mutation(api.workspaces.rename, { key, title: ' ' }))).toBe('invalid')
    // One that waited for It is not put over the name the person gave on another screen meanwhile, and is over the one it was given over
    const over = (title: string, was: string) => f.owner.mutation(api.workspaces.rename, { key, title, over: was })
    await expect(over('Rivers', 'What the agent called it')).rejects.toThrow(
      'It was named “Spring plan” on another screen meanwhile, and keeps that name and not “Rivers”.',
    )
    await over('Rivers', 'Spring  plan')
    await over('Rivers', 'Spring plan')
    expect((await f.owner.query(api.workspaces.get, { key })).title).toBe('Rivers')
    await f.owner.mutation(api.workspaces.archive, { key })
    expect(await f.owner.query(api.workspaces.list, {})).toEqual([])
    expect((await f.owner.query(api.workspaces.get, { key })).archivedAt).not.toBeNull()
    await f.owner.mutation(api.workspaces.unarchive, { key })
    // None of it is news of its agent: it is as old as it was, as one that was pinned is
    expect((await f.owner.query(api.workspaces.list, {})).map((w) => [w.key, w.updatedAt])).toEqual([[key, updatedAt]])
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

  test('a workspace whose machine goes quiet in the middle of its run is not known to be at work, nor finished, nor waiting for the person', async () => {
    const f = await fixture()
    const { key } = await f.start({ harness: 'codex' })
    await begin(f, key, 'run-1', 'thread-q')
    await f.laptop.mutation(api.workspaces.say, { key, text: 'Reading the logs' })
    vi.advanceTimersByTime(ALIVE.onlineMs + 1000)
    expect((await f.owner.query(api.workspaces.list, {}))[0]).toMatchObject({ status: 'unreachable', waitsOn: null })
    // It can be asked to stop all the same, for when its machine is back
    expect(await f.owner.mutation(api.workspaces.stop, { key })).toEqual({ stopping: true })
    expect((await f.owner.query(api.workspaces.list, {}))[0]).toMatchObject({ status: 'unreachable', stopping: true })
  })

  test('its machine’s sign of life changes the list only while its start waits for the machine or its agent is at work', async () => {
    const f = await fixture()
    const { key } = await f.start({ harness: 'codex' })
    const listed = () => f.owner.query(api.workspaces.list, {})
    /** Whether the list is another once the machine has said again that it is there, and whether it then says when. */
    const told = async () => {
      const before = await listed()
      vi.advanceTimersByTime(ALIVE.everyMs)
      await f.t.run((ctx) => ctx.db.patch(f.ids.laptop, { lastSeenAt: Date.now() }))
      const after = await listed()
      return [after[0]!.status, JSON.stringify(after) !== JSON.stringify(before), after[0]!.facts.machine.seenAt === Date.now()]
    }
    expect(await told()).toEqual(['waiting', true, true])
    await begin(f, key, 'run-1', 'thread-r')
    await f.laptop.mutation(api.workspaces.say, { key, text: 'Reading the logs' })
    expect(await told()).toEqual(['working', true, true])
    await f.laptop.mutation(api.workspaces.ended, { key, run: 'run-1', outcome: 'ok' })
    expect(await told()).toEqual(['idle', false, false])
    // A turn begun in the app's own window has it at work again
    await f.laptop.mutation(api.turns.say, { for: { harness: 'codex', id: 'thread-r' }, running: true })
    expect(await told()).toEqual(['working', true, true])
  })

  test('a workspace whose turn was going when It stopped on its machine says it was cut off, until it runs again', async () => {
    const f = await fixture()
    const key = await idle(f, 'thread-c')
    await f.laptop.mutation(api.workspaces.say, { key, text: 'Migrating table 1 of 40' })
    const session = { harness: 'codex', id: 'thread-c' }
    vi.advanceTimersByTime(1000)
    await f.laptop.mutation(api.turns.say, { for: session, running: true })
    expect((await f.owner.query(api.workspaces.get, { key })).status).toBe('working')
    // It's connector starts again, and knows of none of its turns
    vi.advanceTimersByTime(60_000)
    await f.laptop.mutation(api.turns.say, {})
    await f.t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(await f.owner.query(api.workspaces.get, { key })).toMatchObject({ status: 'cut', waitsOn: null, turn: null })
    // A later start of it keeps the word, and a turn that ended before it was no turn cut off
    await f.laptop.mutation(api.turns.say, {})
    expect((await f.owner.query(api.workspaces.get, { key })).status).toBe('cut')
    vi.advanceTimersByTime(1000)
    await f.laptop.mutation(api.turns.say, { for: session, running: true })
    expect((await f.owner.query(api.workspaces.get, { key })).status).toBe('working')
    await f.laptop.mutation(api.turns.say, { for: session, running: false })
    expect((await f.owner.query(api.workspaces.get, { key })).status).toBe('idle')
    await f.laptop.mutation(api.turns.say, {})
    expect((await f.owner.query(api.workspaces.get, { key })).status).toBe('idle')
  })

  test('one whose app tells nothing of its turns says that it was cut off too, by its machine’s own word, until it runs again or its agent speaks', async () => {
    const f = await fixture()
    const status = async (key: string) => (await f.owner.query(api.workspaces.get, { key })).status
    const { key } = await f.start({ harness: 'pi' })
    await begin(f, key, 'run-1', 'pi-1')
    await f.laptop.mutation(api.workspaces.say, { key, text: 'Checking train times' })
    vi.advanceTimersByTime(1000)
    const session = { harness: 'pi', id: 'pi-1' }
    await f.laptop.mutation(api.turns.say, { for: session, cut: true })
    await f.laptop.mutation(api.workspaces.ended, { key, run: 'run-1', outcome: 'ok' })
    expect(await f.owner.query(api.workspaces.get, { key })).toMatchObject({ status: 'cut', waitsOn: null })
    // The connector that starts next knows of no turn, and takes nothing back
    await f.laptop.mutation(api.turns.say, {})
    expect(await status(key)).toBe('cut')
    // Reopened, and that run ends well
    vi.advanceTimersByTime(1000)
    await f.laptop.mutation(api.machines.runBegan, { for: session, run: 'run-2' })
    expect(await status(key)).toBe('working')
    await f.laptop.mutation(api.machines.runEnded, { for: session, run: 'run-2', ok: true })
    expect(await status(key)).toBe('idle')
    // Cut off again, named by its workspace, and carried on in the app's own window
    await f.laptop.mutation(api.turns.say, { for: { harness: 'pi', id: key }, cut: true })
    expect(await status(key)).toBe('cut')
    vi.advanceTimersByTime(1000)
    await f.laptop.mutation(api.workspaces.say, { key, text: 'The 9:14 is the cheapest' })
    expect(await status(key)).toBe('idle')
    // One that the person stopped while its machine was away was stopped, and is not said to have been cut off
    await f.laptop.mutation(api.machines.runBegan, { for: session, run: 'run-3' })
    vi.advanceTimersByTime(1000)
    await f.owner.mutation(api.workspaces.stop, { key })
    vi.advanceTimersByTime(1000)
    await f.laptop.mutation(api.turns.say, { for: session, cut: true })
    await f.laptop.mutation(api.machines.runEnded, { for: session, run: 'run-3', ok: true })
    expect(await status(key)).toBe('stopped')
    // A turn that is known to have ended was not cut off
    vi.advanceTimersByTime(1000)
    await f.laptop.mutation(api.turns.say, { for: session })
    await f.laptop.mutation(api.turns.say, { for: session, running: true })
    await f.laptop.mutation(api.turns.say, { for: session, running: false })
    await f.laptop.mutation(api.turns.say, { for: session, cut: true })
    expect(await status(key)).toBe('idle')
  })

  test('a workspace whose machine could not reopen its conversation has failed so, with the machine’s words, until it runs again', async () => {
    const f = await fixture()
    const key = await idle(f, 'thread-w')
    const session = { harness: 'codex', id: 'thread-w' }
    vi.advanceTimersByTime(1000)
    await f.laptop.mutation(api.machines.wakeFailed, { for: session, why: 'Codex exited with 1' })
    expect(await f.owner.query(api.workspaces.get, { key })).toMatchObject({
      status: 'failed',
      failure: 'not_woken',
      facts: { woke: { why: 'Codex exited with 1' } },
    })
    vi.advanceTimersByTime(1000)
    await f.laptop.mutation(api.turns.say, { for: session, running: true })
    expect((await f.owner.query(api.workspaces.get, { key })).status).toBe('working')
  })

  test('a Claude Code start whose agent ended without using It never joined, as one in Codex does', async () => {
    const f = await fixture()
    const { key } = await f.start({ harness: 'claude-code' })
    const click = (await f.inbox()).clicks.find((c) => c.name === START && c.workspace === key)!
    await f.laptop.mutation(api.delivery.claim, { ids: [click.id as Id<'actions'>] })
    // It names the conversation before the app begins, which says nothing of the agent
    await f.laptop.mutation(api.workspaces.bind, { key, harness: 'claude-code', conversation: UUID })
    vi.advanceTimersByTime(500)
    await f.laptop.mutation(api.workspaces.began, { key, run: 'run-1' })
    await f.laptop.mutation(api.delivery.handedOff, { id: click.id as Id<'actions'>, route: 'start' })
    vi.advanceTimersByTime(1000)
    await f.laptop.mutation(api.workspaces.ended, { key, run: 'run-1', outcome: 'ok', code: 0 })
    expect(await f.owner.query(api.workspaces.get, { key })).toMatchObject({ status: 'failed', failure: 'never_joined', facts: { heard: false } })
    // One whose agent said anything through It joined
    await f.laptop.mutation(api.workspaces.say, { key, text: 'Done' })
    expect((await f.owner.query(api.workspaces.get, { key })).status).toBe('idle')
  })

  test('a folder its machine would not start in is offered no more among the ones it ran in', async () => {
    const f = await fixture()
    const { key } = await f.start({ harness: 'codex', folder: 'C:' })
    const folders = () => f.t.run(async (ctx) => ((await ctx.db.get(f.ids.laptop))!.folders ?? []).map((x) => x.path))
    expect(await folders()).toContain('C:')
    await begin(f, key, 'run-1')
    await f.laptop.mutation(api.workspaces.ended, { key, run: 'run-1', outcome: 'failed', failure: 'invalid' })
    expect(await folders()).not.toContain('C:')
  })

  test('a start that waits while its machine runs as many starts as it runs at once says how many', async () => {
    const f = await fixture()
    for (let i = 0; i < STARTS_AT_ONCE; i++) {
      const { key } = await f.start({ harness: 'codex' })
      await begin(f, key, `run-${i}`)
    }
    const { key } = await f.start({ harness: 'codex' })
    expect(await f.owner.query(api.workspaces.get, { key })).toMatchObject({ status: 'waiting', facts: { ahead: STARTS_AT_ONCE } })
  })

  test('as one of its machine’s runs ends, only the start made first of those that wait is about to begin', async () => {
    const f = await fixture()
    const runs: string[] = []
    for (let i = 0; i < STARTS_AT_ONCE; i++) {
      const { key } = await f.start({ harness: 'codex' })
      await begin(f, key, `run-${i}`)
      runs.push(key)
    }
    const waiting: string[] = []
    for (let i = 0; i < 3; i++) {
      vi.advanceTimersByTime(1000)
      waiting.push((await f.start({ harness: 'codex' })).key)
      // Typed before it begins, which is no start
      await f.message(waiting[i]!, 'And be quick', `typed-early-${i}`)
    }
    const ahead = async () => Promise.all(waiting.map(async (key) => (await f.owner.query(api.workspaces.get, { key })).facts.ahead))
    expect(await ahead()).toEqual([3, 3, 3])
    await f.laptop.mutation(api.workspaces.ended, { key: runs[0]!, run: 'run-0', outcome: 'ok' })
    expect(await ahead()).toEqual([2, 3, 3])
    // And with two places free, two of them are
    await f.laptop.mutation(api.workspaces.ended, { key: runs[1]!, run: 'run-1', outcome: 'ok' })
    expect(await ahead()).toEqual([1, 2, 3])
    await begin(f, waiting[0]!, 'run-3')
    expect((await ahead()).slice(1)).toEqual([2, 3])
  })

  test('a workspace whose machine is removed says so', async () => {
    const f = await fixture()
    const { key } = await f.start()
    await f.owner.mutation(api.machines.revoke, { machineId: f.ids.laptop })
    await f.t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(await f.owner.query(api.workspaces.get, { key })).toMatchObject({ status: 'failed', failure: 'machine_gone', machineGone: true })
  })
})

/** A workspace in Codex, begun and bound to its conversation, whose run has ended: its agent is between turns. */
async function idle(f: F, conversation = 'thread-3') {
  const { key } = await f.start({ harness: 'codex' })
  await begin(f, key, 'run-1', conversation)
  await f.laptop.mutation(api.workspaces.ended, { key, run: 'run-1', outcome: 'ok' })
  await f.t.finishAllScheduledFunctions(vi.runAllTimers)
  return key
}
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
    // That says enough, and the page's state, which changes far oftener, is not looked at: with two records of its revision, looking for the one is refused
    const two = await f.t.run((ctx) => Promise.all([1, 2].map((revision) => ctx.db.insert('revisions', { artifactId: page, revision }))))
    expect(await waits()).toBe('page')
    await f.t.run(async (ctx) => {
      for (const id of two) await ctx.db.delete(id)
    })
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
  test('the last five are kept, a line said again as it stands is kept once, and the list is given the newest two', async () => {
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
    // The list is given them too, with the whole folder and the mode, for the cards on Pages
    expect((await f.owner.query(api.workspaces.list, {})).find((w) => w.key === key)).toMatchObject({
      milestones: got.milestones,
      folderPath: '/home/ana/projects/garden',
      // Settled at the start, where none was asked for: Codex's default
      mode: 'approve-for-me',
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

describe('what is kept of the calls, the lines and the pins', () => {
  test('an export carries the pin, the lines, the open call and what answered one, and erasing everything takes them', async () => {
    const f = await fixture()
    const key = await idle(f)
    await f.owner.mutation(api.workspaces.pin, { key })
    await f.laptop.mutation(api.workspaces.doing, { key, text: 'Sorting' })
    const first = await f.laptop.action(api.attention.call, { key, sentence: 'May I move 312 files to the Trash?', html: { size: 40, sha256: 'a'.repeat(64) } })
    await f.laptop.action(api.attention.finish, { call: first.call })
    await f.owner.mutation(api.attention.answer, {
      call: first.call,
      displayKey: DISPLAY,
      envelope: { v: 1, clientActionId: 'answer-export-1', name: 'move', payload: '{}', attended: true },
    })
    await f.laptop.action(api.attention.call, { key, sentence: 'And the rest?' })
    const started = await f.owner.mutation(api.account.exportStart, {})
    expect(await f.owner.query(api.account.exportWorkspace, { owner: started.owner, key })).toMatchObject({
      pinned: true,
      doings: [{ text: 'Sorting' }],
      call: { sentence: 'And the rest?' },
    })
    const { messages } = await f.owner.query(api.account.exportWorkspaceMessages, { owner: started.owner, key, cursor: null })
    expect(messages.at(-1)).toMatchObject({ who: 'person', text: 'move', answers: { call: 'May I move 312 files to the Trash?' } })
    await f.owner.mutation(api.account.requestDeletion, { confirm: 'erase everything', user: f.ids.user })
    await f.t.finishAllScheduledFunctions(vi.runAllTimers)
    const left = await f.t.run(async (ctx) => ({
      workspaces: (await ctx.db.query('workspaces').collect()).length,
      now: (await ctx.db.query('workspaceNow').collect()).length,
      messages: (await ctx.db.query('workspaceMessages').collect()).length,
      calls: (await ctx.db.query('calls').collect()).length,
    }))
    expect(left).toEqual({ workspaces: 0, now: 0, messages: 0, calls: 0 })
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

  test('the page a pinned workspace shows comes first for a picture only while the workspace still shows it on the grid', async () => {
    const f = await fixture()
    const { key, page } = await room(f)
    await f.laptop.mutation(api.displays.show, { slug: 'q4-numbers', session: { harness: 'codex', id: 'thread-tv' } })
    await f.t.run(async (ctx) => {
      const { _id, _creationTime, ...copy } = (await ctx.db.get(page))!
      for (let i = 1; i <= 20; i++) await ctx.db.insert('artifacts', { ...copy, slug: `newer-${i}`, updatedAt: copy.updatedAt + i })
    })
    const wanted = async () => (await f.t.query(internal.pictures._offlineWanted, { most: 4 })).wanted.map((w) => w.artifactId)
    expect(await wanted()).not.toContain(page)
    await f.owner.mutation(api.workspaces.pin, { key })
    expect((await wanted())[0]).toBe(page)
    await f.owner.mutation(api.workspaces.archive, { key })
    expect(await wanted()).not.toContain(page)
  })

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

  test('the page a workspace shows goes by the workspace’s name wherever a display says what it shows, was asked to show or is locked to, and another page by its title', async () => {
    const f = await fixture()
    const { key, page, tv } = await room(f)
    await f.owner.mutation(api.workspaces.rename, { key, title: 'The year’s numbers' })
    await f.owner.mutation(api.displays.showOn, { displayId: tv, slug: 'q4-numbers' })
    await f.t.run((ctx) => ctx.db.patch(tv, { lockedTo: { artifactId: page, at: Date.now() } }))
    const said = async () => {
      const row = (await f.owner.query(api.displays.screens, {})).find((d) => d.id === tv)!
      const listed = (await f.owner.query(api.displays.list, {})).find((d) => d.id === tv)!
      const mine = (await f.screen.query(api.displays.mine, { key: SCREEN }))!
      return [row.asked!.title, row.lockedTo!.title, listed.lockedTo!.title, mine.lockedTo!.title]
    }
    // Not the page the workspace shows yet: it goes by its own title
    expect(await said()).toEqual(Array(4).fill('Q4 numbers'))
    await f.t.run(async (ctx) => {
      const ws = (await ctx.db.query('workspaces').collect()).find((w) => w.key === key)!
      await ctx.db.patch(ws._id, { face: page })
    })
    expect(await said()).toEqual(Array(4).fill('The year’s numbers'))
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

describe('the archived workspaces', () => {
  test('are counted with no list, and read a page at a time, the one archived most lately first, by any paired browser', async () => {
    const f = await fixture()
    const keys: string[] = []
    for (let i = 0; i < 5; i++) keys.push((await f.start()).key)
    // Archived one after another, the third and first at the same moment
    for (const k of [keys[0]!, keys[2]!]) await f.owner.mutation(api.workspaces.archive, { key: k })
    vi.advanceTimersByTime(1000)
    await f.owner.mutation(api.workspaces.archive, { key: keys[3]! })
    vi.advanceTimersByTime(1000)
    await f.owner.mutation(api.workspaces.archive, { key: keys[4]! })
    expect(await f.owner.query(api.workspaces.archived, { numItems: 0 })).toEqual({ count: 4, workspaces: [], next: null })
    const first = await f.screen.query(api.workspaces.archived, { numItems: 3 })
    expect(first.count).toBe(4)
    const sameMoment = [keys[0]!, keys[2]!].sort().reverse()
    expect(first.workspaces.map((w) => w.key)).toEqual([keys[4], keys[3], sameMoment[0]])
    expect(first.workspaces[0]).toMatchObject({ title: 'Plan the vegetable garden for spring.', archivedAt: Date.now(), status: 'waiting' })
    expect(first.next).not.toBeNull()
    // One brought back meanwhile shifts what is left, and nothing is given twice
    await f.owner.mutation(api.workspaces.unarchive, { key: keys[3]! })
    const rest = await f.owner.query(api.workspaces.archived, { cursor: first.next, numItems: 3 })
    expect(rest).toMatchObject({ count: 3, next: null })
    expect(rest.workspaces.map((w) => w.key)).toEqual([sameMoment[1]])
    // The list of what is not archived is as it was
    expect((await f.owner.query(api.workspaces.list, {})).map((w) => w.key).sort()).toEqual([keys[1], keys[3]].sort())
    // Twenty unless it says, and never more than fifty; and a cursor that is none is refused
    expect((await f.owner.query(api.workspaces.archived, {})).workspaces).toHaveLength(3)
    expect(await code(f.owner.query(api.workspaces.archived, { numItems: 51 }))).toBe('invalid')
    expect(await code(f.owner.query(api.workspaces.archived, { cursor: 'nothing' }))).toBe('invalid')
    expect(await code(f.laptop.query(api.workspaces.archived, {}))).toBe('forbidden')
  })
})

describe('what the person asked, for starting it again', () => {
  test('is the whole prompt, read from the start while it is kept and from the first message after, by the owner’s browser alone', async () => {
    const f = await fixture()
    const long = `Lay out the garden.\n${'Beds of tomatoes and beans. '.repeat(560)}`.slice(0, LIMITS.startPrompt).trim()
    await f.laptop.mutation(api.workspaces.models, { startModels: { codex: { models: [{ id: 'large', label: 'Large' }], efforts: ['low', 'high'] } } })
    const { key } = await f.start({ harness: 'codex', prompt: long, model: 'large', effort: 'high' })
    // With the model and the effort that were chosen for it
    const chosen = { files: [], model: 'large', effort: 'high' }
    expect(await f.owner.query(api.workspaces.prompt, { key })).toEqual({ prompt: long, ...chosen })
    // The list does not carry it
    expect(JSON.stringify(await f.owner.query(api.workspaces.list, {}))).not.toContain('Beds of tomatoes and beans. Beds')
    await begin(f, key, 'run-1', 'pi-1')
    await f.laptop.mutation(api.workspaces.ended, { key, run: 'run-1', outcome: 'failed', failure: 'exited', code: 1 })
    vi.advanceTimersByTime((RETENTION.handledActionDays + 1) * DAY)
    await f.t.mutation(internal.retention.sweepActions, {})
    expect(await f.t.run(async (ctx) => (await ctx.db.query('actions').collect()).length)).toBe(0)
    expect(await f.owner.query(api.workspaces.prompt, { key })).toEqual({ prompt: long, ...chosen })
    // With neither kept, It says it has it no more
    await f.t.run(async (ctx) => {
      for (const m of await ctx.db.query('workspaceMessages').collect()) await ctx.db.delete(m._id)
    })
    expect(await f.owner.query(api.workspaces.prompt, { key })).toEqual({ prompt: null, ...chosen })
    expect(await code(f.screen.query(api.workspaces.prompt, { key }))).toBe('forbidden')
    expect(await code(f.laptop.query(api.workspaces.prompt, { key }))).toBe('forbidden')
    expect(await code(f.owner.query(api.workspaces.prompt, { key: 'wnosuchworkspace0000' }))).toBe('not_found')
  })
})

describe('starting again what failed', () => {
  /** A start whose agent stopped with an error before it said anything. */
  async function failed(f: F, key: string, run: string) {
    await begin(f, key, run)
    await f.laptop.mutation(api.workspaces.ended, { key, run, outcome: 'failed', failure: 'exited', code: 1 })
  }
  const all = (f: F) => f.t.run(async (ctx) => (await ctx.db.query('workspaces').collect()).map((w) => w.key).sort())
  const said = async (f: F, key: string, as = f.owner) => (await as.query(api.workspaces.get, { key })).again

  test('makes one start however often it is asked and from however many browsers, at once or by one that was cut off, and the one that failed leads to it', async () => {
    const f = await fixture()
    const { key } = await f.start()
    await failed(f, key, 'run-1')
    expect(await said(f, key)).toBeNull()
    // The laptop and the phone at the same moment
    const [a, b] = await Promise.all([f.start({ clientId: againId(key) }), f.start({ clientId: againId(key) })])
    expect(b).toEqual(a)
    // And a third browser that was cut off as it was pressed there, long after, with the machine off by then
    vi.advanceTimersByTime(DAY)
    expect(await f.start({ clientId: againId(key) })).toEqual(a)
    expect(await all(f)).toEqual([key, a.key].sort())
    // Any browser that still shows the one that failed is told what it was started again as, a screen too
    expect([await said(f, key), await said(f, key, f.screen)]).toEqual([a.key, a.key])
    expect(await said(f, a.key)).toBeNull()
  })

  test('is another start where something was added to what is asked, and one that was asked as it was goes to that and makes no second', async () => {
    const f = await fixture()
    const { key } = await f.start()
    await failed(f, key, 'run-1')
    const more = await f.start({ prompt: 'Plan the vegetable garden.\n\nNo tomatoes.', clientId: againId(key, 'a1b2c3d4') })
    expect(await f.start({ prompt: 'Plan the vegetable garden.\n\nNo tomatoes.', clientId: againId(key, 'a1b2c3d4') })).toEqual(more)
    // Pressed before that by a browser that was cut off, with nothing added: the work is under way, and nothing the person wrote is lost
    expect(await f.start({ clientId: againId(key) })).toEqual(more)
    // Where that browser had words of its own to add, they are not dropped without a word
    vi.advanceTimersByTime(1000)
    const other = await f.start({ prompt: 'Plan the vegetable garden.\n\nWith a pond.', clientId: againId(key, 'e5f6a7b8') })
    expect(other.key).not.toBe(more.key)
    expect(await said(f, key)).toBe(other.key)
  })

  test('that fails too is tried again as a start of its own, and the first leads to the last of them', async () => {
    const f = await fixture()
    const { key } = await f.start()
    await failed(f, key, 'run-1')
    const second = (await f.start({ clientId: againId(key) })).key
    await failed(f, second, 'run-2')
    // Pressed on the first once more, it leads to the second, where it can be tried again
    expect((await f.start({ clientId: againId(key) })).key).toBe(second)
    const third = (await f.start({ clientId: againId(second) })).key
    expect(new Set([key, second, third]).size).toBe(3)
    expect([await said(f, key), await said(f, second), await said(f, third)]).toEqual([third, third, null])
    expect((await f.start({ clientId: againId(key) })).key).toBe(third)
  })

  test('that was refused left nothing behind, and is made under the same id once it can be', async () => {
    const f = await fixture()
    const { key } = await f.start()
    await failed(f, key, 'run-1')
    await f.t.run((ctx) => ctx.db.patch(f.ids.laptop, { paused: 'protocol' }))
    expect(await code(f.start({ clientId: againId(key) }))).toBe('unavailable')
    expect(await said(f, key)).toBeNull()
    await f.t.run((ctx) => ctx.db.patch(f.ids.laptop, { paused: undefined }))
    const { key: made } = await f.start({ clientId: againId(key) })
    expect(await said(f, key)).toBe(made)
  })

  test('is made anew where the start that followed it has been removed since', async () => {
    const f = await fixture()
    const { key } = await f.start()
    await failed(f, key, 'run-1')
    const { key: gone } = await f.start({ clientId: againId(key) })
    await f.t.run(async (ctx) => ctx.db.delete((await ctx.db.query('workspaces').collect()).find((w) => w.key === gone)!._id))
    expect(await said(f, key)).toBeNull()
    expect((await f.start({ clientId: againId(key) })).key).not.toBe(gone)
  })
})

describe('the screen a workspace is to appear on', () => {
  const SCREEN = 'screen-display-key-0002'
  /** The screen registers as a display of its own. */
  async function tvOf(f: F) {
    await f.screen.mutation(api.displays.register, { key: SCREEN, userAgent: 'Mozilla/5.0 (SMART-TV; Linux; Tizen 6.0) Chrome/120' })
    return (await f.owner.query(api.displays.screens, { key: DISPLAY })).find((d) => !d.here)!.id as Id<'displays'>
  }
  /** A page of a conversation on the laptop. */
  const pageOf = (f: F, slug: string, conversation: string) =>
    f.t.run((ctx) =>
      ctx.db.insert('artifacts', {
        userId: f.ids.user,
        slug,
        title: slug,
        currentVersion: 1,
        lastVersion: 1,
        bytes: 1,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        machineId: f.ids.laptop,
        session: { harness: 'codex', id: conversation },
      }),
    )
  /** The agent opens a page, with nothing said of where, which brings it up on the display the person uses. */
  const open = (f: F, slug: string, conversation: string) => f.laptop.mutation(api.displays.show, { slug, session: { harness: 'codex', id: conversation } })
  const showingOn = async (f: F) => (await f.screen.query(api.displays.mine, { key: SCREEN }))!.showing

  test('is asked to show the workspace’s first page when its agent opens it, and then let go of', async () => {
    const f = await fixture()
    const tv = await tvOf(f)
    const { key } = await f.start({ harness: 'codex', showOn: tv })
    expect((await f.owner.query(api.workspaces.get, { key })).showOn).toBe(tv)
    await begin(f, key, 'run-1', 'thread-tv')
    expect(await showingOn(f)).toBeNull()
    await pageOf(f, 'garden-plan', 'thread-tv')
    vi.advanceTimersByTime(10)
    await open(f, 'garden-plan', 'thread-tv')
    expect(await showingOn(f)).toEqual({ slug: 'garden-plan', at: Date.now(), workspace: key })
    expect((await f.owner.query(api.workspaces.get, { key })).showOn).toBeNull()
    // Once: the next page it opens goes where the agent sends it, and the screen is not asked again
    await pageOf(f, 'seed-list', 'thread-tv')
    vi.advanceTimersByTime(10)
    await open(f, 'seed-list', 'thread-tv')
    expect((await showingOn(f))!.slug).toBe('garden-plan')
  })

  test('is asked to show the page a thread of T3 Code opened before It knew its conversation, once it is bound, and that page is the workspace’s face', async () => {
    const f = await fixture()
    const tv = await tvOf(f)
    const { key } = await f.start({ harness: 'codex', via: 't3', showOn: tv })
    await begin(f, key, 'run-t3')
    await f.laptop.mutation(api.workspaces.ended, { key, run: 'run-t3', outcome: 'ok' })
    // T3 Code runs the agent, which opens two pages before the connector has bound the workspace
    await pageOf(f, 'garden-plan', 'thread-from-t3')
    await pageOf(f, 'seed-list', 'thread-from-t3')
    vi.advanceTimersByTime(10)
    await open(f, 'garden-plan', 'thread-from-t3')
    vi.advanceTimersByTime(10)
    await open(f, 'seed-list', 'thread-from-t3')
    expect((await f.owner.query(api.workspaces.get, { key })).face).toBeNull()
    expect(await showingOn(f)).toBeNull()
    // Bound: the page it opened last is the face, and the screen chosen is asked to show it, once
    vi.advanceTimersByTime(10)
    await f.laptop.mutation(api.workspaces.bind, { key, harness: 'codex', conversation: 'thread-from-t3' })
    const got = await f.owner.query(api.workspaces.get, { key })
    expect(got.face).toMatchObject({ slug: 'seed-list' })
    expect(got.showOn).toBeNull()
    expect(await showingOn(f)).toEqual({ slug: 'seed-list', at: Date.now(), workspace: key })
    // Said again by the agent's own command, the binding changes nothing and asks the screen nothing more
    vi.advanceTimersByTime(10)
    await f.laptop.mutation(api.workspaces.bind, { key, harness: 'codex', conversation: 'thread-from-t3' })
    expect((await showingOn(f))!.at).toBe(Date.now() - 10)
  })

  test('bound with no page opened yet, takes the first page it opens from then on', async () => {
    const f = await fixture()
    const tv = await tvOf(f)
    const { key } = await f.start({ harness: 'codex', via: 't3', showOn: tv })
    await begin(f, key, 'run-t3')
    await f.laptop.mutation(api.workspaces.ended, { key, run: 'run-t3', outcome: 'ok' })
    // Published, and not opened: no face
    await pageOf(f, 'garden-plan', 'thread-from-t3')
    await f.laptop.mutation(api.workspaces.bind, { key, harness: 'codex', conversation: 'thread-from-t3' })
    expect((await f.owner.query(api.workspaces.get, { key })).face).toBeNull()
    expect((await f.owner.query(api.workspaces.get, { key })).showOn).toBe(tv)
    vi.advanceTimersByTime(10)
    await open(f, 'garden-plan', 'thread-from-t3')
    expect((await f.owner.query(api.workspaces.get, { key })).face).toMatchObject({ slug: 'garden-plan' })
    expect((await showingOn(f))!.slug).toBe('garden-plan')
  })

  test('shows nothing where by then it is locked to another page, its pairing has ended, or the workspace was put away, and is let go of all the same', async () => {
    const f = await fixture()
    const tv = await tvOf(f)
    const other = await pageOf(f, 'dinners', 'thread-elsewhere')
    const cases: [string, () => Promise<unknown>][] = [
      ['locked', () => f.t.run((ctx) => ctx.db.patch(tv, { lockedTo: { artifactId: other, at: Date.now() } }))],
      ['archived', () => f.owner.mutation(api.workspaces.archive, { key: keys.at(-1)! })],
      ['unpaired', () => f.t.run(async (ctx) => ctx.db.patch((await ctx.db.get(tv))!.sessionId, { endedAt: Date.now() }))],
    ]
    const keys: string[] = []
    for (const [name, then] of cases) {
      const { key } = await f.start({ harness: 'codex', showOn: tv })
      keys.push(key)
      await begin(f, key, `run-${name}`, `thread-${name}`)
      await pageOf(f, `page-${name}`, `thread-${name}`)
      await then()
      await open(f, `page-${name}`, `thread-${name}`)
      expect(await f.t.run(async (ctx) => (await ctx.db.get(tv))!.showing ?? null)).toBeNull()
      expect(await f.t.run(async (ctx) => (await ctx.db.query('workspaces').collect()).find((w) => w.key === key)!.showOn ?? null)).toBeNull()
      await f.t.run((ctx) => ctx.db.patch(tv, { lockedTo: undefined }))
    }
  })

  test('is refused at the start where it could not show it, and is the owner’s alone to choose', async () => {
    const f = await fixture()
    const tv = await tvOf(f)
    const other = await pageOf(f, 'dinners', 'thread-elsewhere')
    await f.t.run((ctx) => ctx.db.patch(tv, { lockedTo: { artifactId: other, at: Date.now() } }))
    expect(await code(f.start({ showOn: tv }))).toBe('conflict')
    await f.t.run((ctx) => ctx.db.patch(tv, { lockedTo: undefined }))
    // A display that is someone else's is no display to this person, as one that is gone is
    const theirs = await f.t.run(async (ctx) => {
      const user = await ctx.db.insert('users', { subject: 'someone-else', createdAt: Date.now() })
      const d = (await ctx.db.get(tv))!
      const { _id, _creationTime, ...rest } = d
      return ctx.db.insert('displays', { ...rest, userId: user, key: 'their-display-key-0001' })
    })
    expect(await code(f.start({ showOn: theirs }))).toBe('not_found')
    await f.t.run(async (ctx) => ctx.db.patch((await ctx.db.get(tv))!.sessionId, { endedAt: Date.now() }))
    expect(await code(f.start({ showOn: tv }))).toBe('unavailable')
    expect(await f.t.run(async (ctx) => (await ctx.db.query('workspaces').collect()).length)).toBe(0)
  })

  test('can be chosen again before the workspace has a page, or taken back, and with a page shows it at once', async () => {
    const f = await fixture()
    const tv = await tvOf(f)
    const { key } = await f.start({ harness: 'codex' })
    expect(await f.owner.mutation(api.workspaces.showOn, { key, displayId: tv })).toEqual({ shown: false, waiting: true })
    expect((await f.owner.query(api.workspaces.get, { key })).showOn).toBe(tv)
    expect(await f.owner.mutation(api.workspaces.showOn, { key, displayId: null })).toEqual({ shown: false, waiting: false })
    expect((await f.owner.query(api.workspaces.get, { key })).showOn).toBeNull()
    await begin(f, key, 'run-1', 'thread-later')
    await pageOf(f, 'garden-plan', 'thread-later')
    await open(f, 'garden-plan', 'thread-later')
    expect(await showingOn(f)).toBeNull()
    vi.advanceTimersByTime(10)
    expect(await f.owner.mutation(api.workspaces.showOn, { key, displayId: tv })).toEqual({ shown: true, waiting: false })
    expect(await showingOn(f)).toEqual({ slug: 'garden-plan', at: Date.now(), workspace: key })
    expect(await code(f.screen.mutation(api.workspaces.showOn, { key, displayId: tv }))).toBe('forbidden')
    expect(await code(f.laptop.mutation(api.workspaces.showOn, { key, displayId: tv }))).toBe('forbidden')
  })
})

describe('files sent with a start and with what is typed to a workspace', () => {
  const PHOTO = { name: 'bed-sketch.jpg', type: 'image/jpeg', size: 402_311, sha256: 'a'.repeat(64) }
  const SHEET = { name: 'seeds.csv', type: 'text/csv', size: 120, sha256: 'b'.repeat(64) }
  /** Stands in for the content service: whether it holds the files that are asked about, and what it was asked. */
  let content: { calls: { op: string; body: any }[]; holds: boolean }
  beforeEach(() => {
    content = { calls: [], holds: false }
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        const op = String(url).split('/control/')[1] ?? ''
        content.calls.push({ op, body: init?.body ? JSON.parse(String(init.body)) : null })
        if (op === 'verify') return new Response(JSON.stringify({ ok: content.holds, missing: content.holds ? [] : ['1', '2'] }))
        if (op === 'delete') return new Response(JSON.stringify({ removed: 1, more: false }))
        if (op === 'revoke') return new Response(JSON.stringify({ epoch: 1 }))
        return new Response(JSON.stringify({ ok: true }))
      }),
    )
  })
  const asClick = (c: { payload: string } & Record<string, unknown>) => ({ ...c, payload: JSON.parse(c.payload) }) as unknown as Click
  const counts = (f: F) =>
    f.t.run(async (ctx) => ({
      workspaces: (await ctx.db.query('workspaces').collect()).length,
      artifacts: (await ctx.db.query('artifacts').collect()).length,
      attachments: (await ctx.db.query('attachments').collect()).length,
      fileBytes: (await ctx.db.query('tallies').collect())[0]?.fileBytes ?? 0,
    }))
  /** Everything the site does to start a workspace with files: the start, the files taken and uploaded, and the start again with them. */
  async function startWith(f: F, files = [PHOTO, SHEET], clientId = 'start-files-0001', over: Record<string, unknown> = {}) {
    const held = await f.start({ clientId, files, ...over })
    expect(held.attachment).toBeDefined()
    const taken = await f.owner.action(api.files.prepare, { workspace: held.key, clientActionId: clientId, files })
    content.holds = true
    expect(await f.owner.action(api.files.prepare, { workspace: held.key, clientActionId: clientId, files })).toEqual({ id: held.attachment, stored: true })
    content.holds = false
    const started = await f.start({ clientId, files, attachment: held.attachment, ...over })
    return { key: held.key, attachment: held.attachment!, taken, started }
  }

  test('a start carries them to its agent as a page’s action does, and is made only once they have all arrived', async () => {
    const f = await fixture()
    const clientId = 'start-files-0001'
    const held = await f.start({ clientId, files: [PHOTO, SHEET], harness: 'codex' })
    const key = held.key
    // Asked again, as after a lost answer, it is the same start, still waiting for its files
    expect(await f.start({ clientId, files: [PHOTO, SHEET], harness: 'codex' })).toEqual(held)
    // Nobody sees it, sends it anything or begins it until its files are here
    expect(await f.owner.query(api.workspaces.list, {})).toEqual([])
    expect(await code(f.owner.query(api.workspaces.get, { key }))).toBe('not_found')
    expect(await code(f.message(key, 'Hello', 'typed-too-soon'))).toBe('not_found')
    expect((await f.inbox()).clicks).toEqual([])
    expect(await code(f.laptop.mutation(api.workspaces.bind, { key, harness: 'codex', conversation: 'thread-1' }))).toBe('not_found')
    expect((await f.owner.mutation(api.account.exportStart, {})).workspaces).toEqual([])
    // Its files are taken as a page's click's are: declared into a folder of their own on the workspace's own record, under the start's id
    const taken = await f.owner.action(api.files.prepare, { workspace: key, clientActionId: clientId, files: [PHOTO, SHEET] })
    const page = await f.t.run(async (ctx) => (await ctx.db.query('workspaces').collect())[0]!.page)
    expect(taken).toMatchObject({ id: held.attachment, stored: false, missing: [1, 2] })
    expect(content.calls.filter((c) => c.op === 'stage').at(-1)!.body.prefix).toBe(`u/${f.ids.user}/${page}/f${held.attachment}/`)
    // Not before they have all arrived
    expect(await code(f.start({ clientId, files: [PHOTO, SHEET], harness: 'codex', attachment: held.attachment }))).toBe('unavailable')
    // Nor with files that are not these
    const other = await f.t.run((ctx) =>
      ctx.db.insert('attachments', {
        userId: f.ids.user,
        artifactId: page,
        clientActionId: 'another-click-01',
        files: [],
        bytes: 0,
        stored: true,
        createdAt: 1,
      }),
    )
    expect(await code(f.start({ clientId, harness: 'codex', attachment: other }))).toBe('invalid')
    expect(await code(f.start({ clientId: 'start-never-held', harness: 'codex', attachment: held.attachment }))).toBe('invalid')
    content.holds = true
    expect(await f.owner.action(api.files.prepare, { workspace: key, clientActionId: clientId, files: [PHOTO, SHEET] })).toEqual({
      id: held.attachment,
      stored: true,
    })
    expect(await f.start({ clientId, harness: 'codex', attachment: held.attachment })).toEqual({ key })
    // And then it is as any start, and the same start however often it is sent
    expect(await f.start({ clientId, harness: 'codex', attachment: held.attachment })).toEqual({ key })
    expect(await f.start({ clientId, harness: 'codex' })).toEqual({ key })
    expect((await f.owner.query(api.workspaces.list, {})).map((w) => [w.key, w.status])).toEqual([[key, 'waiting']])
    const files = [
      { name: 'bed-sketch.jpg', type: 'image/jpeg', bytes: PHOTO.size },
      { name: 'seeds.csv', type: 'text/csv', bytes: SHEET.size },
    ]
    const click = (await f.inbox()).clicks.find((c) => c.name === START)!
    expect(click).toMatchObject({ workspace: key, files })
    // Its agent is told of them in the words a page's action has, with the command that saves one
    const told = describeClick(asClick(click))
    expect(told).toContain(`They sent 2 files with what they asked: 1. "bed-sketch.jpg" (image/jpeg, 393 KB); 2. "seeds.csv" (text/csv, 120 bytes).`)
    expect(told).toContain(`\`it save ${click.id} <file> --number <n>\` writes one of them to a file you can open.`)
    expect(told.endsWith(`${START_PROMPT_EDGE}\nPlan the vegetable garden for spring.\nThree beds, mostly tomatoes.\n${START_PROMPT_EDGE}`)).toBe(true)
    expect(briefClick(asClick(click))).toBe(`[It] started from It, with 2 files: read what the user asked with \`it action ${click.id}\` [action ${click.id}]`)
    // And saves one by the start's id, as a machine of the person's
    expect(await f.laptop.action(api.files.read, { id: click.id, number: 2 })).toMatchObject({ number: 2, name: 'seeds.csv', bytes: SHEET.size })
    // The person's message says what they sent, and so does what they asked, for starting it again
    const got = await f.owner.query(api.workspaces.get, { key })
    expect(got.messages[0]).toMatchObject({ who: 'person', files: files.map((x) => ({ name: x.name, type: x.type, size: x.bytes })) })
    expect((await f.owner.query(api.workspaces.prompt, { key })).files.map((x) => x.name)).toEqual(['bed-sketch.jpg', 'seeds.csv'])
  })

  test('what is typed to a workspace carries them, with or without words, and its agent is told of them', async () => {
    const f = await fixture()
    const key = await idle(f, 'thread-files')
    const send = async (clientActionId: string, files = [PHOTO, SHEET], text = 'Here is the sketch.') => {
      const { until } = await f.owner.mutation(api.actions.replayGrant, {})
      const first = await f.owner.action(api.files.prepare, { workspace: key, clientActionId, files, replayUntil: until })
      content.holds = true
      await f.owner.action(api.files.prepare, { workspace: key, clientActionId, files, replayUntil: until })
      content.holds = false
      return f.owner.mutation(api.workspaces.message, { key, text, displayKey: DISPLAY, clientActionId, replayUntil: until, attachment: first.id })
    }
    await send('typed-with-files-1')
    await send('typed-files-alone-1', [PHOTO], '')
    const clicks = (await f.inbox()).clicks.filter((c) => c.name === 'it:message')
    expect(clicks.map((c) => c.files?.length)).toEqual([2, 1])
    const [withWords, alone] = clicks.map(asClick) as [Click, Click]
    expect(describeClick(withWords)).toContain(
      `"Here is the sketch." They sent 2 files with it: 1. "bed-sketch.jpg" (image/jpeg, 393 KB); 2. "seeds.csv" (text/csv, 120 bytes). \`it save ${withWords.id} <file> --number <n>\` writes one of them to a file you can open.`,
    )
    expect(describeClick(alone)).toContain(
      `The user sent you a file in It, in the workspace this conversation is, with nothing typed: "bed-sketch.jpg" (image/jpeg, 393 KB). \`it save ${alone.id} <file>\` writes it to a file you can open.`,
    )
    expect(describeClick(alone, 0)).toContain(`with nothing typed (run \`it action ${alone.id}\` to read what it is).`)
    expect(briefClick(withWords)).toContain(`(2 files with it: \`it action ${withWords.id}\` says what they are)`)
    expect(briefClick(alone)).toBe(`[It] sent you a file in It: read what it is with \`it action ${alone.id}\` [action ${alone.id}]`)
    expect(await f.laptop.action(api.files.read, { id: alone.id, number: 1 })).toMatchObject({ name: 'bed-sketch.jpg' })
    const messages = (await f.owner.query(api.workspaces.get, { key })).messages.filter((m) => m.who === 'person').slice(1)
    expect(messages.map((m) => [m.text, m.files?.length])).toEqual([
      ['Here is the sketch.', 2],
      ['', 1],
    ])
    // Sent again, as after a lost answer, it is the same message
    const { until } = await f.owner.mutation(api.actions.replayGrant, {})
    const again = await f.owner.action(api.files.prepare, { workspace: key, clientActionId: 'typed-with-files-1', files: [PHOTO, SHEET], replayUntil: until })
    expect(again.stored).toBe(true)
    // Asked about with no deadline and no files, by a browser that has lost them, it is confirmed, and one that It has not is not taken
    const ask = (clientActionId: string) => f.owner.mutation(api.workspaces.message, { key, text: '', displayKey: DISPLAY, clientActionId })
    expect(await ask('typed-files-alone-1')).toEqual({ actionId: alone.id })
    expect(await code(ask('typed-never-came-1'))).toBe('conflict')
    expect((await f.inbox()).clicks.filter((c) => c.name === 'it:message')).toHaveLength(2)
    // Nothing typed and nothing sent is nothing to send; files not all here, or another click's, are not taken
    expect(
      await code(f.owner.mutation(api.workspaces.message, { key, text: ' ', displayKey: DISPLAY, clientActionId: 'typed-nothing-01', replayUntil: until })),
    ).toBe('invalid')
    const half = await f.owner.action(api.files.prepare, { workspace: key, clientActionId: 'typed-half-sent', files: [PHOTO], replayUntil: until })
    const message = (clientActionId: string, attachment: Id<'attachments'>) =>
      f.owner.mutation(api.workspaces.message, { key, text: 'x', displayKey: DISPLAY, clientActionId, replayUntil: until, attachment })
    expect(await code(message('typed-half-sent', half.id))).toBe('unavailable')
    expect(await code(message('typed-other-click', half.id))).toBe('invalid')
  })

  test('only the owner’s own browser sends files to a workspace, and only to one of their own', async () => {
    const f = await fixture()
    const key = await idle(f, 'thread-who')
    const { until } = await f.owner.mutation(api.actions.replayGrant, {})
    const ask = { workspace: key, clientActionId: 'typed-from-screen', files: [PHOTO], replayUntil: until }
    expect(await code(f.screen.action(api.files.prepare, ask))).toBe('forbidden')
    expect(await code(f.laptop.action(api.files.prepare, ask))).toBe('forbidden')
    expect(await code(f.owner.action(api.files.prepare, { ...ask, workspace: 'wnosuchworkspace0000' }))).toBe('not_found')
    // A page is named, or a workspace, and not both
    const page = await f.t.run(async (ctx) => (await ctx.db.query('workspaces').collect())[0]!.page)
    expect(await code(f.owner.action(api.files.prepare, { ...ask, artifactId: page }))).toBe('invalid')
    expect(await code(f.owner.action(api.files.prepare, { clientActionId: 'neither-one-01', files: [PHOTO], replayUntil: until }))).toBe('invalid')
    // A workspace's own record is no page to send a page's files to
    expect(await code(f.owner.action(api.files.prepare, { artifactId: page, clientActionId: 'as-a-page-01', files: [PHOTO], replayUntil: until }))).toBe(
      'not_found',
    )
  })

  test('are held to what one action may carry and to what It keeps, and a start refused for them makes nothing', async () => {
    const f = await fixture()
    const eleven = Array.from({ length: LIMITS.actionFiles + 1 }, (_, i) => ({ ...SHEET, name: `seeds-${i}.csv` }))
    expect(await code(f.start({ files: eleven }))).toBe('limit')
    expect(await code(f.start({ files: [{ ...PHOTO, size: LIMITS.actionFileBytes + 1 }] }))).toBe('limit')
    const most = Math.floor(LIMITS.actionFilesBytes / 2)
    expect(
      await code(
        f.start({
          files: [
            { ...PHOTO, size: most },
            { ...SHEET, size: most },
            { ...SHEET, sha256: 'c'.repeat(64), size: most },
          ],
        }),
      ),
    ).toBe('limit')
    expect(await code(f.start({ files: [{ ...PHOTO, sha256: 'not-a-checksum' }] }))).toBe('invalid')
    // What It already holds of files sent from pages counts
    await f.t.run((ctx) => ctx.db.insert('tallies', { userId: f.ids.user, waiting: 0, stagingCount: 0, stagingBytes: 0, fileBytes: 1024 ** 4 }))
    expect(await code(f.start({ files: [PHOTO] }))).toBe('limit')
    expect(await counts(f)).toMatchObject({ workspaces: 0, artifacts: 0, attachments: 0 })
    // And so are the files of what is typed
    await f.t.run(async (ctx) => {
      for (const t of await ctx.db.query('tallies').collect()) await ctx.db.delete(t._id)
    })
    const key = await idle(f, 'thread-limits')
    const { until } = await f.owner.mutation(api.actions.replayGrant, {})
    expect(await code(f.owner.action(api.files.prepare, { workspace: key, clientActionId: 'typed-too-many', files: eleven, replayUntil: until }))).toBe('limit')
  })

  test('a start whose files never all arrive goes with them, unseen, after the days any click’s files are kept', async () => {
    const f = await fixture()
    const held = await f.start({ clientId: 'start-never-sent', files: [PHOTO, SHEET] })
    await f.owner.action(api.files.prepare, { workspace: held.key, clientActionId: 'start-never-sent', files: [PHOTO, SHEET] })
    expect(await counts(f)).toEqual({ workspaces: 1, artifacts: 1, attachments: 1, fileBytes: PHOTO.size + SHEET.size })
    const page = await f.t.run(async (ctx) => (await ctx.db.query('workspaces').collect())[0]!.page)
    // Nothing else may be sent to it meanwhile, files among them
    const { until } = await f.owner.mutation(api.actions.replayGrant, {})
    expect(await code(f.owner.action(api.files.prepare, { workspace: held.key, clientActionId: 'typed-while-held', files: [PHOTO], replayUntil: until }))).toBe(
      'not_found',
    )
    vi.advanceTimersByTime((RETENTION.unattachedFileDays - 1) * DAY)
    await f.t.mutation(internal.files.sweepUnattached, {})
    expect((await counts(f)).workspaces).toBe(1)
    vi.advanceTimersByTime(2 * DAY)
    await f.t.mutation(internal.files.sweepUnattached, {})
    await f.t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(await counts(f)).toEqual({ workspaces: 0, artifacts: 0, attachments: 0, fileBytes: 0 })
    expect(content.calls.filter((c) => c.op === 'delete').map((c) => c.body.prefix)).toContain(`u/${f.ids.user}/${page}/f${held.attachment}/`)
    // The site sending the start with them now is told they are not with this start
    expect(await code(f.start({ clientId: 'start-never-sent', attachment: held.attachment }))).toBe('invalid')
    // Where its files are gone and it is not yet, its files are not taken afresh, and it is not made
    await f.t.run((ctx) => ctx.db.patch(f.ids.laptop, { lastSeenAt: Date.now() }))
    const again = await f.start({ clientId: 'start-files-gone', files: [PHOTO] })
    await f.t.run((ctx) => ctx.db.delete(again.attachment!))
    expect(
      await code(f.owner.action(api.files.prepare, { workspace: again.key, clientActionId: 'start-files-gone', files: [PHOTO], replayUntil: until })),
    ).toBe('conflict')
    expect(await code(f.start({ clientId: 'start-files-gone', attachment: again.attachment }))).toBe('conflict')
    expect((await counts(f)).attachments).toBe(0)
  })

  test('go with their action a week after it was handed over, with the workspace, and with everything when everything is erased', async () => {
    const f = await fixture()
    // A start's files go with its action, as any action's do
    const { key, attachment } = await startWith(f, [PHOTO, SHEET], 'start-files-0001', { harness: 'pi' })
    const page = await f.t.run(async (ctx) => (await ctx.db.query('workspaces').collect()).find((w) => w.key === key)!.page)
    await begin(f, key, 'run-1', 'pi-1')
    await f.laptop.mutation(api.workspaces.ended, { key, run: 'run-1', outcome: 'ok' })
    vi.advanceTimersByTime((RETENTION.handledActionDays + 1) * DAY)
    await f.t.mutation(internal.retention.sweepActions, {})
    await f.t.finishAllScheduledFunctions(vi.runAllTimers)
    expect((await counts(f)).attachments).toBe(0)
    expect(content.calls.filter((c) => c.op === 'delete').map((c) => c.body.prefix)).toContain(`u/${f.ids.user}/${page}/f${attachment}/`)
    await f.t.run((ctx) => ctx.db.patch(f.ids.laptop, { lastSeenAt: Date.now() }))
    // A workspace that goes to make room takes its files' folder with it
    const second = await startWith(f, [PHOTO], 'start-files-0002')
    const secondPage = await f.t.run(async (ctx) => (await ctx.db.query('workspaces').collect()).find((w) => w.key === second.key)!.page)
    await f.owner.mutation(api.workspaces.archive, { key: second.key })
    await f.t.run(async (ctx) => {
      const ws = (await ctx.db.query('workspaces').collect()).find((w) => w.key === second.key)!
      for (let i = 0; i < LIMITS.workspaces - 2; i++)
        await ctx.db.insert('workspaces', {
          ...ws,
          _id: undefined,
          _creationTime: undefined,
          key: `wfill${i}`,
          clientId: `fill-${i}-00000`,
          archivedAt: undefined,
        } as never)
    })
    await f.t.run((ctx) => ctx.db.patch(f.ids.laptop, { lastSeenAt: Date.now() }))
    await f.start()
    await f.t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(await f.t.run(async (ctx) => (await ctx.db.query('workspaces').collect()).some((w) => w.key === second.key))).toBe(false)
    expect((await counts(f)).attachments).toBe(0)
    expect(content.calls.filter((c) => c.op === 'delete').map((c) => c.body.prefix)).toContain(`u/${f.ids.user}/${secondPage}/`)
    // Erasing everything takes the files of every start and of every message, and their bytes with all of the person's
    await f.t.run(async (ctx) => {
      await ctx.db.patch(f.ids.laptop, { lastSeenAt: Date.now() })
      for (const w of await ctx.db.query('workspaces').collect()) if (w.key.startsWith('wfill')) await ctx.db.delete(w._id)
    })
    const third = await startWith(f, [PHOTO], 'start-files-0003')
    expect((await counts(f)).attachments).toBe(1)
    await f.owner.mutation(api.account.requestDeletion, { confirm: 'erase everything', user: f.ids.user })
    await f.t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(await f.t.run(async (ctx) => (await ctx.db.query('attachments').collect()).length)).toBe(0)
    expect(content.calls.filter((c) => c.op === 'delete').map((c) => c.body.prefix)).toContain(`u/${f.ids.user}/`)
    expect(third.key).toMatch(/^w/)
  })
})

describe('what a workspace counts for the counts of how It is used', () => {
  /** The service says that counts are being sent. */
  const counting = (f: F, usage = true) => f.t.mutation(internal.network.report, { on: false, wanted: false, addresses: [], usage })
  const notes = async (f: F) => (await f.t.run((ctx) => ctx.db.query('counted').collect())).map((n) => ({ name: n.name, ...JSON.parse(n.properties) }))
  const named = async (f: F, name: string) => (await notes(f)).filter((n) => n.name === name)

  test('nothing is noted while counts are not being sent, whatever is started, typed, stopped or ended', async () => {
    const f = await fixture()
    await counting(f, false)
    const { key } = await f.start()
    await begin(f, key, 'run-1', UUID)
    await f.message(key, 'And the herbs', 'typed-quiet-1')
    await f.owner.mutation(api.workspaces.stop, { key })
    await f.laptop.mutation(api.workspaces.ended, { key, run: 'run-1', outcome: 'ok' })
    expect(await notes(f)).toEqual([])
  })

  test('a start is counted once it is accepted, once however often it is sent, and begins once however often it is taken up', async () => {
    const f = await fixture()
    await counting(f)
    const { key } = await f.start({ clientId: 'start-again-0000' })
    expect((await f.start({ clientId: 'start-again-0000' })).key).toBe(key)
    expect(await named(f, 'workspace.started')).toEqual([{ name: 'workspace.started', agent: 'claude-code' }])
    // Nothing begins until its machine takes it up, a while later
    expect(await named(f, 'workspace.began')).toEqual([])
    vi.advanceTimersByTime(12_000)
    await begin(f, key, 'run-1', UUID)
    // Taken up again under another run, as after the connector started again: not counted twice
    await f.laptop.mutation(api.workspaces.began, { key, run: 'run-2' })
    expect(await named(f, 'workspace.began')).toEqual([{ name: 'workspace.began', agent: 'claude-code', after: '10 to 60 seconds' }])
  })

  test('a start that was stopped before its machine took it up never begins, and its stop is counted', async () => {
    const f = await fixture()
    await counting(f)
    const { key } = await f.start({ harness: 'codex' })
    await f.owner.mutation(api.workspaces.stop, { key })
    expect(await f.laptop.mutation(api.workspaces.began, { key, run: 'late' })).toMatchObject({ stopped: true })
    expect(await named(f, 'workspace.began')).toEqual([])
    expect(await named(f, 'workspace.stop_requested')).toEqual([{ name: 'workspace.stop_requested', agent: 'codex' }])
  })

  test('a run ends once, counted by the latest run’s report alone, and a stopped run ends as stopped whatever its app said', async () => {
    const f = await fixture()
    await counting(f)
    const { key } = await f.start()
    await begin(f, key, 'run-1', UUID)
    await f.laptop.mutation(api.workspaces.began, { key, run: 'run-2' })
    // A report of the run before it is not the start's, and is not counted
    await f.laptop.mutation(api.workspaces.ended, { key, run: 'run-1', outcome: 'ok' })
    expect(await named(f, 'workspace.ended')).toEqual([])
    await f.owner.mutation(api.workspaces.stop, { key })
    await f.laptop.mutation(api.workspaces.ended, { key, run: 'run-2', outcome: 'failed', failure: 'exited' })
    // Told again, as by a connector that did not hear It answer
    await f.laptop.mutation(api.workspaces.ended, { key, run: 'run-2', outcome: 'failed', failure: 'exited' })
    expect(await named(f, 'workspace.ended')).toEqual([{ name: 'workspace.ended', agent: 'claude-code', result: 'stopped', why: 'none' }])
  })

  test('a failure is counted by its code, one It does not know as unknown, and never as it was given', async () => {
    const f = await fixture()
    await counting(f)
    const { key: one } = await f.start({ harness: 'pi' })
    await begin(f, one, 'run-p')
    await f.laptop.mutation(api.workspaces.ended, { key: one, run: 'run-p', outcome: 'failed', failure: 'folder_gone' })
    const { key: two } = await f.start({ harness: 'pi' })
    await begin(f, two, 'run-q')
    await f.laptop.mutation(api.workspaces.ended, { key: two, run: 'run-q', outcome: 'failed', failure: '/home/ana/secret-project is gone' })
    const { key: three } = await f.start({ harness: 'pi' })
    await begin(f, three, 'run-r')
    await f.laptop.mutation(api.workspaces.ended, { key: three, run: 'run-r', outcome: 'ok' })
    expect((await named(f, 'workspace.ended')).map((n) => `${n.result} ${n.why}`)).toEqual(['failed folder_gone', 'failed unknown', 'ok none'])
    expect(JSON.stringify(await notes(f))).not.toContain('secret-project')
  })

  test('a thread T3 Code launched is counted as launched, and never as a run that ended well', async () => {
    const f = await fixture()
    await counting(f)
    const { key } = await f.start({ harness: 'codex', via: 't3' })
    await begin(f, key, 'run-t3')
    await f.laptop.mutation(api.workspaces.ended, { key, run: 'run-t3', outcome: 'ok' })
    const { key: refused } = await f.start({ harness: 'codex', via: 't3' })
    await begin(f, refused, 'run-t3b')
    await f.laptop.mutation(api.workspaces.ended, { key: refused, run: 'run-t3b', outcome: 'failed', failure: 't3_refused' })
    expect((await named(f, 'workspace.ended')).map((n) => `${n.agent} ${n.result} ${n.why}`)).toEqual(['codex launched none', 'codex failed t3_refused'])
  })

  test('what is typed to a workspace is counted once for each message, and a stop once until something is typed or runs again', async () => {
    const f = await fixture()
    await counting(f)
    const { key } = await f.start()
    await begin(f, key, 'run-1', UUID)
    await f.message(key, 'And the herbs', 'typed-once-0001')
    // The same message sent again, as after a lost answer
    await f.message(key, 'And the herbs', 'typed-once-0001')
    expect(await named(f, 'workspace.message')).toEqual([{ name: 'workspace.message', agent: 'claude-code' }])
    vi.advanceTimersByTime(1000)
    expect(await f.owner.mutation(api.workspaces.stop, { key })).toEqual({ stopping: true })
    // Pressed again while the run is ending: the same stop
    vi.advanceTimersByTime(1000)
    expect(await f.owner.mutation(api.workspaces.stop, { key })).toEqual({ stopping: true })
    expect(await named(f, 'workspace.stop_requested')).toHaveLength(1)
    // Typed to again, and stopped again: a stop of its own
    vi.advanceTimersByTime(1000)
    await f.message(key, 'Carry on after all', 'typed-once-0002')
    vi.advanceTimersByTime(1000)
    expect(await f.owner.mutation(api.workspaces.stop, { key })).toEqual({ stopping: true })
    expect(await named(f, 'workspace.stop_requested')).toHaveLength(2)
    expect(await named(f, 'workspace.message')).toHaveLength(2)
  })

  test('nothing of what was asked, typed, chosen or named is in any note, and every note is of the fixed words', async () => {
    const f = await fixture()
    await counting(f)
    const { key } = await f.start({ prompt: 'PRIVATE-PROMPT-MARK', folder: '/home/ana/PRIVATE-FOLDER' })
    await begin(f, key, 'run-1', UUID)
    await f.message(key, 'PRIVATE-MESSAGE-MARK', 'typed-private-01')
    await f.owner.mutation(api.workspaces.stop, { key })
    await f.laptop.mutation(api.workspaces.ended, { key, run: 'run-1', outcome: 'stopped' })
    const all = await notes(f)
    expect(all.map((n) => n.name).sort()).toEqual(['workspace.began', 'workspace.ended', 'workspace.message', 'workspace.started', 'workspace.stop_requested'])
    const text = JSON.stringify(all)
    for (const mark of ['PRIVATE', key, UUID, 'run-1', '/home', String(f.ids.laptop)]) expect(text).not.toContain(mark)
    for (const n of all)
      for (const [k, v] of Object.entries(n)) if (k !== 'name') expect(typeof v === 'boolean' || /^[a-z0-9_ -]+$/i.test(String(v)), `${k}=${v}`).toBe(true)
  })
})
