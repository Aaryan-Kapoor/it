/// <reference types="vite/client" />
// Attention: an agent calling for the person, for a page or for its workspace. Who may make a
// call, be shown it and answer it; that one is open for a page at a time; how its small page is
// declared, uploaded and checked before the call opens; that its answer is an action of its page,
// marked as the call's, and ends it; what a stop, a hand-over and the cleanup do with it; and
// what an export and an erasing take; and, for every function that acts on a workspace, what a
// paired screen may do there. The content service is stood in for by a stub that records what the
// backend asked of it.
import { ATTENTION, attentionFault, briefClick, type Click, describeClick, LIMITS, MESSAGE, START } from '@it/protocol'
import { ConvexError } from 'convex/values'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import { UNSENT_MS } from './attention'
import schema from './schema'

const modules = import.meta.glob('./**/*.ts')
const made: ReturnType<typeof convexTest>[] = []
const SITE = 'https://backend.test'
const DISPLAY = 'owner-display-key-0001'
const SCREEN = 'screen-display-key-0001'
const HTML = { size: 412, sha256: 'c'.repeat(64) }
const SENTENCE = 'May I move 312 files older than a year to the Trash?'

/** Stands in for the content service. */
let content: { calls: { op: string; body: any; token: string }[]; holds: boolean; down: boolean; full?: boolean }
beforeEach(() => {
  process.env.CONVEX_SITE_URL = SITE
  process.env.IT_PORT = '39000'
  vi.useFakeTimers()
  vi.setSystemTime(Date.UTC(2026, 11, 1, 12))
  content = { calls: [], holds: true, down: false }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const op = String(url).split('/control/')[1] ?? ''
      content.calls.push({ op, body: JSON.parse(String(init.body)), token: String((init.headers as Record<string, string>).authorization).slice(7) })
      if (content.down) return new Response(null, { status: 503 })
      if (op === 'stage' && content.full) return new Response(JSON.stringify({ keepFree: 3 * 1024 ** 3 }), { status: 507 })
      if (op === 'verify') return new Response(JSON.stringify({ ok: content.holds, missing: content.holds ? [] : [ATTENTION.file] }))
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

const claimsOf = (token: string) => JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString()) as Record<string, any>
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

/**
 * A person with a browser of their own and a screen, each with a display; two machines; a
 * workspace in Codex on the laptop, bound to its conversation; and two pages of the laptop's, one
 * of the workspace's conversation and one of another.
 */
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
      wanted: ['codex'],
      harnesses: [{ id: 'codex', addon: 'connected' }],
      starts: ['codex'],
    }
    const laptop = await ctx.db.insert('machines', { ...machine, name: 'laptop' })
    const studio = await ctx.db.insert('machines', { ...machine, name: 'studio' })
    const page = { userId: user, currentVersion: 2, lastVersion: 2, bytes: 1, createdAt: now, updatedAt: now, machineId: laptop }
    const plan = await ctx.db.insert('artifacts', { ...page, slug: 'plan', title: 'The plan', session: { harness: 'codex', id: 'thread-3' } })
    const bills = await ctx.db.insert('artifacts', { ...page, slug: 'bills', title: 'Bills', session: { harness: 'codex', id: 'thread-9' } })
    return { user, session, screen, laptop, studio, plan, bills }
  })
  const owner = t.withIdentity({ issuer: SITE, subject: ids.user, kind: 'browser', sid: ids.session })
  const screen = t.withIdentity({ issuer: SITE, subject: ids.user, kind: 'browser', sid: ids.screen })
  const laptop = t.withIdentity({ issuer: SITE, subject: ids.laptop, kind: 'machine' })
  const studio = t.withIdentity({ issuer: SITE, subject: ids.studio, kind: 'machine' })
  await owner.mutation(api.displays.register, { key: DISPLAY, userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/144.0' })
  await screen.mutation(api.displays.register, { key: SCREEN, userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/144.0' })
  const { key } = await owner.mutation(api.workspaces.start, {
    machineId: ids.laptop,
    harness: 'codex',
    folder: '/home/ana/files',
    prompt: 'Tidy my downloads',
    displayKey: DISPLAY,
    clientId: 'start-1-0000',
  })
  // Its machine takes the start, binds the conversation, begins the run and says it ended: its agent is between turns
  const first = await laptop.query(api.delivery.inboxPage, { listening: [], queues: [], after: [], workspaces: { after: '' } })
  const start = first.clicks.find((c) => c.name === START && c.workspace === key)!
  await laptop.mutation(api.delivery.claim, { ids: [start.id as Id<'actions'>] })
  await laptop.mutation(api.workspaces.bind, { key, harness: 'codex', conversation: 'thread-3' })
  await laptop.mutation(api.workspaces.began, { key, run: 'run-1' })
  await laptop.mutation(api.delivery.handedOff, { id: start.id as Id<'actions'>, route: 'start' })
  await laptop.mutation(api.workspaces.ended, { key, run: 'run-1', outcome: 'ok' })
  await t.finishAllScheduledFunctions(vi.runAllTimers)
  const conversation = { harness: 'codex', id: 'thread-3' }
  /** A call with a small page, declared, uploaded and finished, as `it attention --html` does it. */
  const framed = async (who: Record<string, unknown>, sentence = SENTENCE, as = laptop) => {
    const begun = await as.action(api.attention.call, { ...who, sentence, html: HTML })
    return { ...begun, ...(await as.action(api.attention.finish, { call: begun.call })) }
  }
  /** What the small page of a call sends, as the site sends it for the page. */
  const answer = (call: string, name = 'move', id = 'answer-0001', as = owner, payload = '{"all":true}') =>
    as.mutation(api.attention.answer, {
      call,
      displayKey: as === owner ? DISPLAY : SCREEN,
      envelope: { v: 1, clientActionId: id, name, payload, attended: true },
    })
  const calls = () => t.run((ctx) => ctx.db.query('calls').collect())
  const inbox = async () => laptop.query(api.delivery.inboxPage, { listening: [], queues: [], after: [], workspaces: { after: '' } })
  const ownRecord = async () => (await t.run((ctx) => ctx.db.query('workspaces').collect()))[0]!.page
  return { t, ids, owner, screen, laptop, studio, key, conversation, framed, answer, calls, inbox, ownRecord }
}

describe('a call for a workspace', () => {
  test('that is its sentence alone is open at once, for the workspace and in the owner’s list, and ends when the owner opens its page', async () => {
    const f = await fixture()
    const made = await f.laptop.action(api.attention.call, { conversation: f.conversation, sentence: `  ${SENTENCE} ` })
    expect(made).toMatchObject({ open: true, replaced: false, workspace: f.key })
    expect(made.upload).toBeUndefined()
    // Nothing is asked of the content service for a call that carries no page
    expect(content.calls.filter((c) => c.op === 'stage')).toEqual([])
    const call = { id: made.call, sentence: SENTENCE, at: Date.now(), framed: false }
    expect(await f.owner.query(api.workspaces.get, { key: f.key })).toMatchObject({ call, waitsOn: 'call' })
    // A screen that shows the workspace is told of it too, and lists none
    expect((await f.screen.query(api.workspaces.get, { key: f.key })).call).toEqual(call)
    expect(await f.owner.query(api.attention.open, {})).toEqual([{ ...call, name: 'Tidy my downloads', page: null, workspace: f.key }])
    expect(await code(f.screen.query(api.attention.open, {}))).toBe('forbidden')
    // Only the owner's own browser ends it by opening its page
    expect(await code(f.screen.mutation(api.attention.seen, { call: made.call }))).toBe('forbidden')
    expect(await f.owner.mutation(api.attention.seen, { call: made.call })).toEqual({ ended: true })
    expect(await f.owner.mutation(api.attention.seen, { call: made.call })).toEqual({ ended: false })
    expect(await f.owner.query(api.workspaces.get, { key: f.key })).toMatchObject({ call: null })
    expect(await f.calls()).toEqual([])
  })

  test('that carries a small page is declared to the content service in a folder of its own, uploaded under a grant for that folder, and open only once it has arrived whole', async () => {
    const f = await fixture()
    const begun = await f.laptop.action(api.attention.call, { key: f.key, sentence: SENTENCE, html: HTML })
    expect(begun).toMatchObject({ open: false, workspace: f.key })
    const prefix = `u/${f.ids.user}/${await f.ownRecord()}/c${begun.call}/`
    expect(content.calls.filter((c) => c.op === 'stage').map((c) => c.body)).toEqual([{ prefix, files: [{ path: 'index.html', ...HTML }] }])
    const grant = claimsOf(begun.upload!.grant)
    expect([grant.aud, grant.sub, grant.p, begun.upload!.url]).toEqual(['it-upload', prefix, prefix, 'http://127.0.0.1:39000/upload/'])
    // Nobody is shown it, or told of it, until its page is there
    expect((await f.owner.query(api.workspaces.get, { key: f.key })).call).toBeNull()
    expect(await f.owner.query(api.attention.open, {})).toEqual([])
    expect(await code(f.owner.mutation(api.attention.show, { call: begun.call, displayKey: DISPLAY }))).toBe('conflict')
    expect(await code(f.answer(begun.call))).toBe('conflict')
    // Said to be uploaded when it is not: refused, and still not open
    content.holds = false
    expect(await code(f.laptop.action(api.attention.finish, { call: begun.call }))).toBe('conflict')
    expect((await f.calls())[0]).toMatchObject({ open: false })
    content.holds = true
    expect(await f.laptop.action(api.attention.finish, { call: begun.call })).toEqual({ call: begun.call, open: true, replaced: false })
    expect(content.calls.filter((c) => c.op === 'verify').at(-1)!.body).toEqual({ prefix, files: [{ path: 'index.html', ...HTML }] })
    expect((await f.owner.query(api.workspaces.get, { key: f.key })).call).toMatchObject({ id: begun.call, sentence: SENTENCE, framed: true })
    // Said again, it changes nothing
    expect(await f.laptop.action(api.attention.finish, { call: begun.call })).toEqual({ call: begun.call, open: true, replaced: false })
    // Another machine of the person's finishes none of this machine's
    expect(await code(f.studio.action(api.attention.finish, { call: begun.call }))).toBe('not_found')
  })

  test('is one at a time: another takes its place once it is open, and the first one’s small page is removed', async () => {
    const f = await fixture()
    const first = await f.framed({ key: f.key })
    // A second with a page leaves the first open until its own page has arrived
    const second = await f.laptop.action(api.attention.call, { key: f.key, sentence: 'Which folder?', html: HTML })
    expect((await f.owner.query(api.workspaces.get, { key: f.key })).call).toMatchObject({ id: first.call })
    expect(await f.laptop.action(api.attention.finish, { call: second.call })).toMatchObject({ open: true, replaced: true })
    expect((await f.owner.query(api.workspaces.get, { key: f.key })).call).toMatchObject({ id: second.call, sentence: 'Which folder?' })
    expect(await code(f.answer(first.call))).toBe('conflict')
    await f.t.finishAllScheduledFunctions(vi.runAllTimers)
    const own = await f.ownRecord()
    expect(content.calls.filter((c) => c.op === 'delete').map((c) => c.body.prefix)).toContain(`u/${f.ids.user}/${own}/c${first.call}/`)
    // And a call that is its sentence alone takes the place of that one at once
    const third = await f.laptop.action(api.attention.call, { key: f.key, sentence: 'Done, come and look' })
    expect(third).toMatchObject({ open: true, replaced: true })
    expect((await f.calls()).map((c) => c.key)).toEqual([third.call])
  })

  test('is taken back by its agent, and one whose small page never arrives is let go of after an hour', async () => {
    const f = await fixture()
    expect(await f.laptop.mutation(api.attention.off, { key: f.key })).toEqual({ withdrawn: false })
    const call = await f.framed({ conversation: f.conversation })
    expect(await f.laptop.mutation(api.attention.off, { conversation: f.conversation })).toEqual({ withdrawn: true })
    expect((await f.owner.query(api.workspaces.get, { key: f.key })).call).toBeNull()
    expect(await code(f.answer(call.call))).toBe('conflict')
    // Made, and never uploaded
    const unsent = await f.laptop.action(api.attention.call, { key: f.key, sentence: SENTENCE, html: HTML })
    vi.advanceTimersByTime(UNSENT_MS - 1000)
    expect(await f.t.mutation(internal.attention.sweep, {})).toBe(0)
    vi.advanceTimersByTime(2000)
    expect(await f.t.mutation(internal.attention.sweep, {})).toBe(1)
    expect(await f.calls()).toEqual([])
    expect(await code(f.laptop.action(api.attention.finish, { call: unsent.call }))).toBe('not_found')
  })

  test('is answered by what its small page sends: an action on the workspace’s own record, marked as the call’s, which reopens the conversation and ends the call', async () => {
    const f = await fixture()
    const call = await f.framed({ key: f.key })
    const { actionId } = await f.answer(call.call, 'move')
    expect((await f.owner.query(api.workspaces.get, { key: f.key })).call).toBeNull()
    expect(await f.calls()).toEqual([])
    const click = (await f.inbox()).clicks.find((c) => c.id === actionId)!
    expect(click).toMatchObject({ name: 'move', payload: '{"all":true}', workspace: f.key, call: { sentence: SENTENCE }, attended: true })
    expect(click.session).toEqual(f.conversation)
    const told = describeClick({ ...click, payload: JSON.parse(click.payload) } as Click)
    expect(
      told.startsWith('[It] The small page of your call in It, in the workspace this conversation is, sent this just after someone used it: move {"all":true}'),
    ).toBe(true)
    expect(told).toContain(`The call was ${JSON.stringify(SENTENCE)}, and it is closed now.`)
    expect(briefClick({ ...click, payload: JSON.parse(click.payload) } as Click)).toBe(
      `[It] answer to your call in It: move, with details [action ${actionId}]`,
    )
    // Where what a click carried is left out, so is the sentence
    expect(describeClick({ ...click, payload: JSON.parse(click.payload) } as Click, 0)).not.toContain('312 files')
    // It is kept among the workspace's messages as the person's, with the call it answered
    const { messages } = await f.owner.query(api.workspaces.get, { key: f.key })
    expect(messages.at(-1)).toMatchObject({ who: 'person', text: 'move', actionId, answers: { call: call.call, sentence: SENTENCE } })
    // The first answer ended it: a second, and the same one sent again, find it closed
    expect(await code(f.answer(call.call, 'keep', 'answer-0002'))).toBe('conflict')
    expect(await code(f.answer(call.call, 'move', 'answer-0001'))).toBe('conflict')
    expect(await f.t.run(async (ctx) => (await ctx.db.query('actions').collect()).filter((x) => x.call !== undefined).length)).toBe(1)
    // And its small page's bytes are removed
    await f.t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(content.calls.filter((c) => c.op === 'delete').map((c) => c.body.prefix)).toContain(`u/${f.ids.user}/${await f.ownRecord()}/c${call.call}/`)
  })

  test('answered by its small page with no sign of anyone at it, waits for Auto-wake as a page’s action does, and is not offered under the workspace', async () => {
    const f = await fixture()
    const call = await f.framed({ key: f.key })
    const { actionId } = await f.owner.mutation(api.attention.answer, {
      call: call.call,
      displayKey: DISPLAY,
      envelope: { v: 1, clientActionId: 'answer-by-itself', name: 'move', payload: '{}', attended: false },
    })
    // It is the call's answer all the same, and ends the call
    expect(await f.calls()).toEqual([])
    const kept = (await f.t.run((ctx) => ctx.db.get(actionId)))!
    expect(kept).toMatchObject({ attended: false, call: { id: call.call }, harness: 'codex', sessionId: 'thread-3' })
    // But nothing reopens the conversation for it whatever Auto-wake says: the machine is not offered it among the workspace's
    expect(kept.workspaceId).toBeUndefined()
    expect((await f.inbox()).clicks.map((c) => c.id)).not.toContain(actionId)
    // Its conversation open, or Auto-wake on for its app, it is offered there as a page's action is, said as the call's answer
    const listened = await f.laptop.query(api.delivery.inboxPage, { listening: [f.conversation], queues: [], after: [] })
    expect(listened.clicks.find((c) => c.id === actionId)).toMatchObject({ workspace: f.key, call: { sentence: SENTENCE }, attended: false })
    // A conversation carried on, or readdressed for any other reason, is offered it under no workspace still
    await f.t.mutation(internal.actions.readdress, { artifactId: await f.ownRecord() })
    expect((await f.t.run((ctx) => ctx.db.get(actionId)))!.workspaceId).toBeUndefined()
  })

  test('is made only by the workspace’s own machine, shown and answered only by the owner’s own browsers, and its small page sends under none of the site’s own names', async () => {
    const f = await fixture()
    expect(await code(f.studio.action(api.attention.call, { key: f.key, sentence: SENTENCE }))).toBe('not_found')
    expect(await code(f.owner.action(api.attention.call, { key: f.key, sentence: SENTENCE }))).toBe('forbidden')
    expect(await code(f.laptop.action(api.attention.call, { conversation: { harness: 'codex', id: 'not-a-workspace' }, sentence: SENTENCE }))).toBe('not_found')
    const call = await f.framed({ key: f.key })
    expect(await code(f.studio.mutation(api.attention.off, { key: f.key }))).toBe('not_found')
    // A screen is neither shown a workspace's own call nor answers it, and no machine answers one
    expect(await code(f.screen.mutation(api.attention.show, { call: call.call, displayKey: SCREEN }))).toBe('forbidden')
    expect(await code(f.answer(call.call, 'move', 'answer-screen', f.screen))).toBe('forbidden')
    expect(
      await code(
        f.laptop.mutation(api.attention.answer, {
          call: call.call,
          displayKey: DISPLAY,
          envelope: { v: 1, clientActionId: 'answer-machine', name: 'move', payload: '{}' },
        }),
      ),
    ).toBe('forbidden')
    expect(await code(f.answer(call.call, START, 'answer-start-1'))).toBe('invalid')
    expect(await code(f.answer(call.call, MESSAGE, 'answer-typed-1'))).toBe('invalid')
    expect(await code(f.answer(call.call, 'move', 'answer-not-json', f.owner, 'not json'))).toBe('invalid')
    expect(await code(f.answer('nosuchcall0000000000'))).toBe('conflict')
    // It is still open for the owner, whose showing of it is a mount of the call's folder
    const { mountId, version } = await f.owner.mutation(api.attention.show, { call: call.call, displayKey: DISPLAY })
    expect(version).toBe(0)
    const ticket = claimsOf((await f.owner.action(api.mounts.ticket, { mountId })).ticket)
    expect(ticket).toMatchObject({ aud: 'it-content', m: mountId, s: f.key, v: '0', p: `u/${f.ids.user}/${await f.ownRecord()}/c${call.call}/` })
    expect(await code(f.answer(call.call))).toBe('ok')
  })

  test('that was declared with a small page which has not arrived is taken back all the same, and its finishing then finds no call', async () => {
    const f = await fixture()
    const begun = await f.laptop.action(api.attention.call, { key: f.key, sentence: SENTENCE, html: HTML })
    expect(await f.laptop.mutation(api.attention.off, { key: f.key })).toEqual({ withdrawn: true })
    expect(await f.calls()).toEqual([])
    expect(await code(f.laptop.action(api.attention.finish, { call: begun.call }))).toBe('not_found')
    expect((await f.owner.query(api.workspaces.get, { key: f.key })).call).toBeNull()
    expect(await f.owner.query(api.attention.open, {})).toEqual([])
    // The bytes that may still arrive under its grant are removed, now and again later
    await f.t.finishAllScheduledFunctions(vi.runAllTimers)
    const prefix = `u/${f.ids.user}/${await f.ownRecord()}/c${begun.call}/`
    expect(content.calls.filter((c) => c.op === 'delete' && c.body.prefix === prefix).length).toBeGreaterThanOrEqual(2)
  })

  test('that was declared and has not arrived is ended by Stop with the others, and its finishing then finds no call', async () => {
    const f = await fixture()
    const own = await f.laptop.action(api.attention.call, { key: f.key, sentence: SENTENCE, html: HTML })
    const ofPage = await f.laptop.action(api.attention.call, { slug: 'plan', conversation: f.conversation, sentence: 'The plan is ready', html: HTML })
    const { until } = await f.owner.mutation(api.actions.replayGrant, {})
    await f.owner.mutation(api.workspaces.message, { key: f.key, text: 'Wait', displayKey: DISPLAY, clientActionId: 'typed-00000001', replayUntil: until })
    expect(await f.owner.mutation(api.workspaces.stop, { key: f.key })).toEqual({ stopping: true })
    expect(await f.calls()).toEqual([])
    expect(await code(f.laptop.action(api.attention.finish, { call: own.call }))).toBe('not_found')
    expect(await code(f.laptop.action(api.attention.finish, { call: ofPage.call }))).toBe('not_found')
    expect((await f.owner.query(api.workspaces.get, { key: f.key })).call).toBeNull()
    expect(await f.owner.query(api.attention.open, {})).toEqual([])
  })

  test('is ended by Stop, with the calls of its conversation’s pages', async () => {
    const f = await fixture()
    await f.framed({ key: f.key })
    await f.laptop.action(api.attention.call, { slug: 'plan', conversation: f.conversation, sentence: 'The plan is ready' })
    const other = await f.laptop.action(api.attention.call, { slug: 'bills', sentence: 'The bills are sorted' })
    // Something of the workspace's waits, so there is something to stop
    const { until } = await f.owner.mutation(api.actions.replayGrant, {})
    await f.owner.mutation(api.workspaces.message, { key: f.key, text: 'Wait', displayKey: DISPLAY, clientActionId: 'typed-00000001', replayUntil: until })
    // What is typed leaves the call open
    expect((await f.owner.query(api.workspaces.get, { key: f.key })).call).not.toBeNull()
    expect(await f.owner.mutation(api.workspaces.stop, { key: f.key })).toEqual({ stopping: true })
    // The workspace's own and its page's are gone, and another conversation's page keeps its own
    expect((await f.calls()).map((c) => c.key)).toEqual([other.call])
  })
})

describe('a call for a page', () => {
  test('is the page’s: named by the page’s id, shown with the page, listed with its name, and its answer is an action of that page from any paired browser', async () => {
    const f = await fixture()
    const call = await f.framed({ slug: 'bills', conversation: { harness: 'codex', id: 'thread-9' } }, 'Two bills need a decision')
    expect(call).toMatchObject({ id: 'bills', open: true })
    const said = { id: call.call, sentence: 'Two bills need a decision', at: Date.now(), framed: true }
    expect((await f.owner.query(api.artifacts.get, { slug: 'bills' })).call).toEqual(said)
    expect((await f.screen.query(api.artifacts.list, {})).find((p) => p.slug === 'bills')!.call).toEqual(said)
    expect(await f.owner.query(api.attention.open, {})).toEqual([{ ...said, name: 'Bills', page: { slug: 'bills', title: 'Bills' }, workspace: null }])
    // A screen may open any page, and so is shown this page's call, at the version the page is at
    const { mountId, version } = await f.screen.mutation(api.attention.show, { call: call.call, displayKey: SCREEN })
    expect(version).toBe(2)
    const ticket = claimsOf((await f.screen.action(api.mounts.ticket, { mountId })).ticket)
    expect(ticket).toMatchObject({ s: 'bills', v: '2', p: `u/${f.ids.user}/${f.ids.bills}/c${call.call}/` })
    // One ticket for a showing, as for a page's
    expect(await code(f.screen.action(api.mounts.ticket, { mountId }))).toBe('conflict')
    const { actionId } = await f.answer(call.call, 'pay', 'answer-0001', f.screen, '{"bill":2}')
    const kept = await f.t.run((ctx) => ctx.db.get(actionId))
    expect(kept).toMatchObject({
      artifactId: f.ids.bills,
      name: 'pay',
      contentVersion: 2,
      title: 'Bills',
      call: { id: call.call, sentence: 'Two bills need a decision' },
    })
    expect((await f.owner.query(api.artifacts.get, { slug: 'bills' })).call).toBeNull()
    // The bar over the page is told which call it was that what was done there answered
    expect(await f.owner.query(api.actions.forArtifact, { slug: 'bills' })).toMatchObject([{ id: actionId, answersCall: call.call }])
    // It reaches the page's conversation as that page's actions do, said as the call's answer
    const [click] = await f.laptop.query(api.delivery.allWaiting, {})
    const told = describeClick({ ...click!, payload: JSON.parse(click!.payload) } as Click)
    expect(told.startsWith('[It] The small page of your call for the page "Bills" (bills) sent this just after someone used it: pay {"bill":2}')).toBe(true)
    expect(briefClick({ ...click!, payload: JSON.parse(click!.payload) } as Click)).toBe(
      `[It] "Bills" (bills), answer to your call: pay, with details [action ${actionId}]`,
    )
    // A ticket asked for after the call ended opens nothing
    const late = await f.t.run(async (ctx) => {
      const [m] = await ctx.db.query('mounts').collect()
      return ctx.db.insert('mounts', { ...{ ...m!, _id: undefined, _creationTime: undefined }, mountId: 'f'.repeat(32), ticketGiven: false } as never)
    })
    expect(late).toBeTruthy()
    expect(await code(f.screen.action(api.mounts.ticket, { mountId: 'f'.repeat(32) }))).toBe('conflict')
  })

  test('of a workspace’s conversation is shown by the workspace, and its answer is offered under the workspace', async () => {
    const f = await fixture()
    await f.t.run(async (ctx) => {
      const [ws] = await ctx.db.query('workspaces').collect()
      await ctx.db.patch(ws!._id, { face: f.ids.plan })
    })
    const call = await f.framed({ slug: 'plan' }, 'The plan is ready')
    expect(await f.owner.query(api.workspaces.get, { key: f.key })).toMatchObject({ call: { id: call.call, framed: true }, waitsOn: 'call' })
    expect(await f.owner.query(api.attention.open, {})).toMatchObject([{ name: 'The plan', page: { slug: 'plan' }, workspace: f.key }])
    // The workspace's own call comes before its page's
    const own = await f.laptop.action(api.attention.call, { key: f.key, sentence: 'A word first' })
    expect((await f.owner.query(api.workspaces.get, { key: f.key })).call).toMatchObject({ id: own.call })
    const { actionId } = await f.answer(call.call, 'approve')
    const click = (await f.inbox()).clicks.find((c) => c.id === actionId)!
    expect(click).toMatchObject({ artifact: 'plan', inWorkspace: f.key, call: { sentence: 'The plan is ready' } })
  })

  test('of a page its workspace has moved on from leads to that page itself, where the workspace does not show it, and ends when the page is opened there', async () => {
    const f = await fixture()
    // The conversation made the plan first, and then a budget, which is the page its workspace shows
    await f.t.run(async (ctx) => {
      const plan = (await ctx.db.get(f.ids.plan))!
      const { _id, _creationTime, ...page } = plan
      const id = await ctx.db.insert('artifacts', { ...page, slug: 'budget', title: 'The budget' })
      const [ws] = await ctx.db.query('workspaces').collect()
      await ctx.db.patch(ws!._id, { face: id })
    })
    const older = await f.laptop.action(api.attention.call, { slug: 'plan', conversation: f.conversation, sentence: 'The plan is ready' })
    vi.advanceTimersByTime(1000)
    const shown = await f.laptop.action(api.attention.call, { slug: 'budget', conversation: f.conversation, sentence: 'The budget is ready' })
    // The workspace is the way to the page it shows, and to no other page of its conversation
    expect(await f.owner.query(api.attention.open, {})).toMatchObject([
      { id: older.call, name: 'The plan', page: { slug: 'plan' }, workspace: null },
      { id: shown.call, name: 'The budget', page: { slug: 'budget' }, workspace: f.key },
    ])
    // The workspace says the call of the page it shows, and the older page says its own
    expect((await f.owner.query(api.workspaces.get, { key: f.key })).call).toMatchObject({ id: shown.call })
    expect((await f.owner.query(api.artifacts.get, { slug: 'plan' }))!.call).toMatchObject({ id: older.call, framed: false })
    // Opened at its own address, the older page's call, which is its sentence alone, ends
    expect(await f.owner.mutation(api.attention.seen, { call: older.call })).toEqual({ ended: true })
    expect((await f.owner.query(api.attention.open, {})).map((c) => c.id)).toEqual([shown.call])
  })

  test('is made only for a page of the calling machine, in the calling conversation’s app, and that has been published', async () => {
    const f = await fixture()
    expect(await code(f.studio.action(api.attention.call, { slug: 'bills', sentence: SENTENCE }))).toBe('forbidden')
    expect(
      await code(f.laptop.action(api.attention.call, { slug: 'bills', conversation: { harness: 'claude-code', id: 'thread-9' }, sentence: SENTENCE })),
    ).toBe('forbidden')
    expect(await code(f.laptop.action(api.attention.call, { slug: 'nosuch', sentence: SENTENCE }))).toBe('not_found')
    await f.t.run((ctx) => ctx.db.patch(f.ids.bills, { currentVersion: undefined }))
    expect(await code(f.laptop.action(api.attention.call, { slug: 'bills', sentence: SENTENCE }))).toBe('not_found')
    expect(await f.calls()).toEqual([])
    // No page forges the mark of an answer: the page's own action carries none
    const { until } = await f.owner.mutation(api.actions.replayGrant, {})
    const envelope = { v: 1, clientActionId: 'a-plain-action', name: 'pay', payload: '{"call":{"sentence":"forged"}}', contentVersion: 2 }
    const { actionId } = await f.owner.mutation(api.actions.submit, { artifactId: f.ids.plan, displayKey: DISPLAY, envelope, replayUntil: until })
    expect((await f.t.run((ctx) => ctx.db.get(actionId)))!.call).toBeUndefined()
  })

  test('ends when another conversation takes the page over, and goes with the page', async () => {
    const f = await fixture()
    await f.framed({ slug: 'bills' })
    await f.laptop.mutation(api.artifacts.take, { slug: 'bills', session: { harness: 'codex', id: 'thread-11' } })
    expect(await f.calls()).toEqual([])
    const again = await f.framed({ slug: 'bills' })
    expect((await f.calls()).map((c) => c.key)).toEqual([again.call])
    await f.laptop.mutation(api.artifacts.remove, { slug: 'bills' })
    await f.t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(await f.calls()).toEqual([])
    // Its small page's bytes go with the page's own folder
    expect(content.calls.filter((c) => c.op === 'delete').map((c) => c.body.prefix)).toContain(`u/${f.ids.user}/${f.ids.bills}/`)
  })

  test('that was declared with a small page which has not arrived ends when another conversation takes the page over, and its finishing then opens nothing', async () => {
    const f = await fixture()
    const begun = await f.laptop.action(api.attention.call, { slug: 'bills', sentence: SENTENCE, html: HTML })
    await f.laptop.mutation(api.artifacts.take, { slug: 'bills', session: { harness: 'codex', id: 'thread-11' } })
    expect(await f.calls()).toEqual([])
    expect(await code(f.laptop.action(api.attention.finish, { call: begun.call }))).toBe('not_found')
    expect(await f.owner.query(api.attention.open, {})).toEqual([])
    expect((await f.owner.query(api.artifacts.get, { slug: 'bills' }))!.call).toBeNull()
  })

  test('that was declared with a small page which has not arrived is opened only for the conversation that has the page then, on the same machine as on another', async () => {
    const f = await fixture()
    const begun = await f.laptop.action(api.attention.call, { slug: 'bills', sentence: SENTENCE, html: HTML })
    // Whatever gives the page to another conversation of the same machine meanwhile, and ends no call itself
    await f.t.run((ctx) => ctx.db.patch(f.ids.bills, { session: { harness: 'codex', id: 'thread-11' } }))
    expect(await code(f.laptop.action(api.attention.finish, { call: begun.call }))).toBe('not_found')
    expect(await f.calls()).toEqual([])
    expect(await f.owner.query(api.attention.open, {})).toEqual([])
    expect((await f.owner.query(api.artifacts.get, { slug: 'bills' }))!.call).toBeNull()
    // Its bytes go, now and again later, since a grant to upload them may still be good
    await f.t.finishAllScheduledFunctions(vi.runAllTimers)
    const prefix = `u/${f.ids.user}/${f.ids.bills}/c${begun.call}/`
    expect(content.calls.filter((c) => c.op === 'delete' && c.body.prefix === prefix).length).toBeGreaterThanOrEqual(2)
    // A call made for the conversation that has the page now opens as any does
    expect(await f.framed({ slug: 'bills' })).toMatchObject({ open: true })
    // And a workspace's own call, whose own record goes wherever the workspace's conversation carries on, opens there
    const own = await f.laptop.action(api.attention.call, { key: f.key, sentence: SENTENCE, html: HTML })
    await f.laptop.mutation(api.artifacts.carryOn, { from: f.conversation, to: { harness: 'claude-code', id: 'thread-3b' } })
    expect(await f.laptop.action(api.attention.finish, { call: own.call })).toMatchObject({ open: true })
  })

  test('is not shown on a display locked to another page', async () => {
    const f = await fixture()
    const call = await f.framed({ slug: 'bills' })
    await f.t.run(async (ctx) => {
      const display = (await ctx.db.query('displays').collect()).find((d) => d.key === SCREEN)!
      await ctx.db.patch(display._id, { lockedTo: { artifactId: f.ids.plan, at: Date.now() } as never })
    })
    expect(await code(f.screen.mutation(api.attention.show, { call: call.call, displayKey: SCREEN }))).toBe('forbidden')
    expect(await code(f.owner.mutation(api.attention.show, { call: call.call, displayKey: DISPLAY }))).toBe('ok')
  })
})

describe('a call the person puts away', () => {
  /** What reaches the workspace's agent of what was typed to it, as its machine is offered it, in full and in short. */
  const told = async (f: Awaited<ReturnType<typeof fixture>>, id: string) => {
    const click = (await f.inbox()).clicks.find((c) => c.id === id)!
    const as = { ...click, payload: JSON.parse(click.payload) } as Click
    return { click, full: describeClick(as), brief: briefClick(as), hidden: describeClick(as, 0) }
  }
  const type = async (f: Awaited<ReturnType<typeof fixture>>, text: string, id: string) => {
    const { until } = await f.owner.mutation(api.actions.replayGrant, {})
    return (await f.owner.mutation(api.workspaces.message, { key: f.key, text, displayKey: DISPLAY, clientActionId: id, replayUntil: until })).actionId
  }

  test('ends for every browser, sends nothing to its agent then, which may be closed, and tells it with the next thing typed to it, once', async () => {
    const f = await fixture()
    const call = await f.framed({ key: f.key })
    const waitingBefore = await f.t.run(async (ctx) => (await ctx.db.query('actions').collect()).length)
    expect(await f.owner.mutation(api.attention.putAway, { call: call.call })).toEqual({ putAway: true })
    expect((await f.owner.query(api.workspaces.get, { key: f.key })).call).toBeNull()
    expect(await f.owner.query(api.attention.open, {})).toEqual([])
    expect(await f.calls()).toEqual([])
    // Nothing is recorded for its agent, so nothing reopens it or waits on the workspace's card
    expect(await f.t.run(async (ctx) => (await ctx.db.query('actions').collect()).length)).toBe(waitingBefore)
    expect((await f.inbox()).clicks).toEqual([])
    // Its small page is removed, as for a call taken back, and it cannot be answered or put away again
    await f.t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(content.calls.filter((c) => c.op === 'delete').map((c) => c.body.prefix)).toContain(`u/${f.ids.user}/${await f.ownRecord()}/c${call.call}/`)
    expect(await code(f.answer(call.call))).toBe('conflict')
    expect(await code(f.owner.mutation(api.attention.putAway, { call: call.call }))).toBe('conflict')
    // The next thing typed to it says so, and is no answer
    const first = await told(f, await type(f, 'Never mind, do the photos first', 'typed-after-01'))
    expect(first.click.call).toBeUndefined()
    expect(first.full).toContain(
      `Before this, they put away your call ${JSON.stringify(SENTENCE)} without answering it: it is closed, and nothing was chosen in it, so do not take this for its answer.`,
    )
    expect(first.hidden).not.toContain('312 files')
    expect(first.hidden).toContain('Before this, they put away your call without answering it')
    expect(first.brief).toBe(
      `[It] typed to you in It, after the user put your call away unanswered: Never mind, do the photos first [action ${first.click.id}]`,
    )
    // And the next after it does not
    const second = await told(f, await type(f, 'And the music', 'typed-after-02'))
    expect([second.full.includes('put away'), second.brief.includes('put your call away')]).toEqual([false, false])
  })

  test('its agent is told by `it attention --off`, where nothing was done for it since, and calling again is no news', async () => {
    const f = await fixture()
    const call = await f.framed({ key: f.key })
    await f.owner.mutation(api.attention.putAway, { call: call.call })
    expect(await f.laptop.mutation(api.attention.off, { key: f.key })).toEqual({ withdrawn: false, putAway: true })
    expect(await f.laptop.mutation(api.attention.off, { key: f.key })).toEqual({ withdrawn: false })
    // Put away, and called for again: what is typed then says nothing of the first
    const again = await f.laptop.action(api.attention.call, { key: f.key, sentence: 'Which folder?' })
    await f.owner.mutation(api.attention.putAway, { call: again.call })
    await f.laptop.action(api.attention.call, { key: f.key, sentence: 'Which folder, then?' })
    const { full } = await told(f, await type(f, 'The big one', 'typed-after-03'))
    expect(full).not.toContain('put away your call')
    expect(full).toContain('Your call "Which folder, then?" is still open')
  })

  test('of a page, from any paired browser, as it is answered; of a workspace, from the owner’s own alone; and one replaced meanwhile leaves the new one open', async () => {
    const f = await fixture()
    const own = await f.framed({ key: f.key })
    expect(await code(f.screen.mutation(api.attention.putAway, { call: own.call }))).toBe('forbidden')
    expect((await f.owner.query(api.workspaces.get, { key: f.key })).call).toMatchObject({ id: own.call })
    const bills = await f.laptop.action(api.attention.call, { slug: 'bills', conversation: { harness: 'codex', id: 'thread-9' }, sentence: 'Two bills' })
    expect(await f.screen.mutation(api.attention.putAway, { call: bills.call })).toEqual({ putAway: true })
    expect((await f.owner.query(api.artifacts.get, { slug: 'bills' })).call).toBeNull()
    // Another call takes the place of the one in view before the press lands: the press finds it gone, and the new one stays
    const second = await f.framed({ key: f.key }, 'Which folder?')
    expect(await code(f.owner.mutation(api.attention.putAway, { call: own.call }))).toBe('conflict')
    expect((await f.owner.query(api.workspaces.get, { key: f.key })).call).toMatchObject({ id: second.call })
    // Two browsers at once: the first puts it away, the second finds it gone; an answer after it too
    expect(await f.owner.mutation(api.attention.putAway, { call: second.call })).toEqual({ putAway: true })
    expect(await code(f.owner.mutation(api.attention.putAway, { call: second.call }))).toBe('conflict')
    expect(await code(f.answer(second.call))).toBe('conflict')
  })

  test('of a page is told with the next thing done or typed above that page, and with what is typed to the workspace that shows it', async () => {
    const f = await fixture()
    await f.t.run(async (ctx) => {
      const [ws] = await ctx.db.query('workspaces').collect()
      await ctx.db.patch(ws!._id, { face: f.ids.plan })
    })
    const call = await f.framed({ slug: 'plan' }, 'The plan is ready')
    await f.owner.mutation(api.attention.putAway, { call: call.call })
    const { full, brief } = await told(f, await type(f, 'Looks good', 'typed-after-04'))
    expect(full).toContain('Before this, they put away your call "The plan is ready" without answering it')
    expect(brief).toContain('after the user put your call away unanswered')
    // Bills' call is another conversation's, put away from above its page: told with what is done there
    const bills = await f.laptop.action(api.attention.call, { slug: 'bills', conversation: { harness: 'codex', id: 'thread-9' }, sentence: 'Two bills' })
    await f.owner.mutation(api.attention.putAway, { call: bills.call })
    const { until } = await f.owner.mutation(api.actions.replayGrant, {})
    const { actionId } = await f.owner.mutation(api.actions.message, {
      artifactId: f.ids.bills,
      displayKey: DISPLAY,
      clientActionId: 'typed-above-b1',
      text: 'Pay the first',
      replayUntil: until,
    })
    const [click] = (await f.laptop.query(api.delivery.allWaiting, {})).filter((c) => c.id === actionId)
    expect(briefClick({ ...click!, payload: JSON.parse(click!.payload) } as Click)).toBe(
      `[It] "Bills" (bills), typed above it, after the user put your call away unanswered: Pay the first [action ${actionId}]`,
    )
  })

  test('is never told with what the page sent by itself or its own script’s error', async () => {
    const f = await fixture()
    const call = await f.laptop.action(api.attention.call, { slug: 'bills', conversation: { harness: 'codex', id: 'thread-9' }, sentence: 'Two bills' })
    await f.owner.mutation(api.attention.putAway, { call: call.call })
    const page = await f.t.run((ctx) => ctx.db.get(f.ids.bills))
    expect(page!.callAway).toMatchObject({ sentence: 'Two bills' })
    const { actionId } = await f.owner.mutation(api.actions.submit, {
      artifactId: f.ids.bills,
      displayKey: DISPLAY,
      replayUntil: (await f.owner.mutation(api.actions.replayGrant, {})).until,
      envelope: { v: 1, clientActionId: 'tick-00000001', name: 'tick', payload: '{}', contentVersion: 2, attended: false },
    })
    expect((await f.t.run((ctx) => ctx.db.get(actionId as Id<'actions'>)))!.callPutAway).toBeUndefined()
    expect((await f.t.run((ctx) => ctx.db.get(f.ids.bills)))!.callAway).toMatchObject({ sentence: 'Two bills' })
  })
})

describe('what is typed while a call is open', () => {
  test('leaves it open, and tells the agent so, with how to take it back: the workspace’s own, or the page’s by its id, as it stands when it is delivered', async () => {
    const f = await fixture()
    const own = await f.laptop.action(api.attention.call, { key: f.key, sentence: SENTENCE })
    const { until } = await f.owner.mutation(api.actions.replayGrant, {})
    const { actionId } = await f.owner.mutation(api.workspaces.message, {
      key: f.key,
      text: 'Move them',
      displayKey: DISPLAY,
      clientActionId: 'typed-open-01',
      replayUntil: until,
    })
    expect((await f.owner.query(api.workspaces.get, { key: f.key })).call).toMatchObject({ id: own.call })
    const offered = (await f.inbox()).clicks.find((c) => c.id === actionId)!
    expect(offered.callOpen).toEqual({ sentence: SENTENCE })
    const as = { ...offered, payload: JSON.parse(offered.payload) } as Click
    expect(describeClick(as)).toContain(
      `Your call ${JSON.stringify(SENTENCE)} is still open, as what they type leaves it: if this answers it, take it back with \`it attention --off\`.`,
    )
    expect(describeClick(as, 0)).toContain('Your call is still open')
    expect(describeClick(as, 0)).not.toContain('312 files')
    expect(briefClick(as)).toBe(
      `[It] typed to you in It, with your call still open (\`it attention --off\` if this answers it): Move them [action ${actionId}]`,
    )
    // Taken back before it is delivered: nothing is said of it
    await f.laptop.mutation(api.attention.off, { key: f.key })
    expect((await f.inbox()).clicks.find((c) => c.id === actionId)!.callOpen).toBeUndefined()
    // The page the workspace shows has a call open: named by its id
    await f.t.run(async (ctx) => {
      const [ws] = await ctx.db.query('workspaces').collect()
      await ctx.db.patch(ws!._id, { face: f.ids.plan })
    })
    await f.laptop.action(api.attention.call, { slug: 'plan', conversation: f.conversation, sentence: 'The plan is ready' })
    expect((await f.inbox()).clicks.find((c) => c.id === actionId)!.callOpen).toEqual({ sentence: 'The plan is ready', id: 'plan' })
    // Done on a page, and not typed, it says nothing of a call
    const bills = await f.laptop.action(api.attention.call, { slug: 'bills', conversation: { harness: 'codex', id: 'thread-9' }, sentence: 'Two bills' })
    expect(bills.open).toBe(true)
    const pressed = await f.owner.mutation(api.actions.submit, {
      artifactId: f.ids.bills,
      displayKey: DISPLAY,
      replayUntil: (await f.owner.mutation(api.actions.replayGrant, {})).until,
      envelope: { v: 1, clientActionId: 'press-00000001', name: 'pay', payload: '{}', contentVersion: 2, attended: true },
    })
    const [click] = (await f.laptop.query(api.delivery.allWaiting, {})).filter((c) => c.id === pressed.actionId)
    expect(click!.callOpen).toBeUndefined()
  })
})

describe('every call that is open', () => {
  test('is listed for the owner and said on its page’s card, however many pages have one', async () => {
    const f = await fixture()
    const many = 260
    const slugs = await f.t.run(async (ctx) => {
      const out: string[] = []
      for (let n = 0; n < many; n++) {
        const now = Date.now()
        await ctx.db.insert('artifacts', {
          userId: f.ids.user,
          slug: `p${n}`,
          title: `Page ${n}`,
          currentVersion: 1,
          lastVersion: 1,
          bytes: 1,
          createdAt: now,
          updatedAt: now,
          machineId: f.ids.laptop,
          session: { harness: 'codex', id: 'thread-9' },
        })
        out.push(`p${n}`)
      }
      return out
    })
    for (const slug of slugs) {
      await f.laptop.action(api.attention.call, { slug, sentence: `Look at ${slug}` })
      vi.advanceTimersByTime(10)
    }
    // The one made last is listed with the rest, at the end, and its page's card says it
    const open = await f.owner.query(api.attention.open, {})
    expect(open).toHaveLength(many)
    expect(open.at(-1)).toMatchObject({ sentence: `Look at p${many - 1}` })
    const cards = await f.owner.query(api.artifacts.list, {})
    expect(cards.filter((c) => c.call !== null)).toHaveLength(many)
    expect(cards.find((c) => c.slug === `p${many - 1}`)!.call).toMatchObject({ sentence: `Look at p${many - 1}` })
  }, 60_000)
})

describe('what a call is held to', () => {
  test('one sentence on one line, a small page that is not empty and no larger than It keeps, and a pace', async () => {
    const f = await fixture()
    const call = (over: Record<string, unknown>) => code(f.laptop.action(api.attention.call, { key: f.key, sentence: SENTENCE, ...over }))
    expect(await call({ sentence: '   ' })).toBe('invalid')
    expect(await call({ sentence: 'x'.repeat(LIMITS.attentionSentence + 1) })).toBe('invalid')
    expect(await call({ sentence: 'Two\nlines' })).toBe('invalid')
    expect(await call({ html: { size: 0, sha256: HTML.sha256 } })).toBe('invalid')
    expect(await call({ html: { size: 10, sha256: 'not-a-checksum' } })).toBe('invalid')
    expect(await call({ html: { size: LIMITS.attentionBytes + 1, sha256: HTML.sha256 } })).toBe('limit')
    expect(await f.calls()).toEqual([])
    expect(await call({ html: { size: LIMITS.attentionBytes, sha256: HTML.sha256 } })).toBe('ok')
    expect(attentionFault(SENTENCE)).toBeNull()
    expect(attentionFault(SENTENCE, LIMITS.attentionBytes + 1)).toContain('at most 64 KB')
    const results = []
    for (let i = 0; i < 11; i++) results.push(await call({}))
    expect(results.slice(0, 9).every((r) => r === 'ok')).toBe(true)
    expect(results[10]).toBe('rate_limited')
    vi.clearAllTimers()
  })

  test('a disk with no room is said as that, and a content service that cannot be reached leaves no call behind', async () => {
    const f = await fixture()
    content.full = true
    expect(await code(f.laptop.action(api.attention.call, { key: f.key, sentence: SENTENCE, html: HTML }))).toBe('limit')
    content.full = false
    content.down = true
    expect(await code(f.laptop.action(api.attention.call, { key: f.key, sentence: SENTENCE, html: HTML }))).toBe('unavailable')
    expect(await f.calls()).toEqual([])
  })
})

describe('a call whose workspace or machine is put away', () => {
  test('ends when its workspace is archived, for the workspace and for the page it shows, and is not brought back with it', async () => {
    const f = await fixture()
    await f.t.run(async (ctx) => {
      const [ws] = await ctx.db.query('workspaces').collect()
      await ctx.db.patch(ws!._id, { face: f.ids.plan })
    })
    await f.laptop.action(api.attention.call, { key: f.key, sentence: 'A word first' })
    await f.framed({ slug: 'plan' }, 'The plan is ready')
    expect(await f.owner.query(api.attention.open, {})).toHaveLength(2)
    await f.owner.mutation(api.workspaces.archive, { key: f.key })
    expect(await f.calls()).toEqual([])
    expect(await f.owner.query(api.attention.open, {})).toEqual([])
    // What told the person of them is put away with them
    expect(await f.owner.query(api.notifications.list, { key: DISPLAY })).toEqual([])
    // While it is archived its agent is told the person put it away, and calls for neither
    expect(await code(f.laptop.action(api.attention.call, { key: f.key, sentence: 'Still there?' }))).toBe('conflict')
    expect(await code(f.laptop.action(api.attention.call, { slug: 'plan', sentence: 'Still there?' }))).toBe('conflict')
    // Brought back, it has none, and its agent may call again
    await f.owner.mutation(api.workspaces.unarchive, { key: f.key })
    expect(await f.owner.query(api.workspaces.get, { key: f.key })).toMatchObject({ call: null, waitsOn: null })
    expect(await f.laptop.action(api.attention.call, { key: f.key, sentence: 'Back again?' })).toMatchObject({ open: true })
  })

  test('that an It from before left open on an archived workspace, or on a removed machine, is counted nowhere', async () => {
    const f = await fixture()
    await f.laptop.action(api.attention.call, { key: f.key, sentence: 'A word first' })
    await f.laptop.action(api.attention.call, { slug: 'bills', sentence: 'The bills are sorted' })
    await f.t.run(async (ctx) => {
      const [ws] = await ctx.db.query('workspaces').collect()
      await ctx.db.patch(ws!._id, { archivedAt: Date.now() })
    })
    expect((await f.owner.query(api.attention.open, {})).map((c) => c.sentence)).toEqual(['The bills are sorted'])
    expect((await f.owner.query(api.workspaces.get, { key: f.key })).call).toBeNull()
    await f.t.run((ctx) => ctx.db.patch(f.ids.laptop, { revoked: true }))
    expect(await f.owner.query(api.attention.open, {})).toEqual([])
  })

  test('ends when its machine is removed, and stays where the same computer joined again in its place', async () => {
    const f = await fixture()
    await f.laptop.action(api.attention.call, { key: f.key, sentence: 'A word first' })
    await f.laptop.action(api.attention.call, { slug: 'bills', sentence: 'The bills are sorted' })
    await f.studio.action(api.attention.call, { slug: 'bills', sentence: 'Not mine' }).catch(() => {})
    await f.owner.mutation(api.machines.revoke, { machineId: f.ids.laptop })
    await f.t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(await f.calls()).toEqual([])
    expect(await f.owner.query(api.attention.open, {})).toEqual([])
    expect(await f.owner.query(api.workspaces.get, { key: f.key })).toMatchObject({ call: null, status: 'failed', failure: 'machine_gone' })
    // The same computer, joined again in its place, has its pages and its workspace, and their calls with them
    const g = await fixture()
    const kept = await g.laptop.action(api.attention.call, { key: g.key, sentence: 'A word first' })
    await g.t.run(async (ctx) => {
      const was = (await ctx.db.get(g.ids.laptop))!
      await ctx.db.insert('machines', { ...was, _id: undefined, _creationTime: undefined, name: 'laptop again', replaces: g.ids.laptop } as never)
    })
    await g.owner.mutation(api.machines.revoke, { machineId: g.ids.laptop })
    await g.t.finishAllScheduledFunctions(vi.runAllTimers)
    expect((await g.calls()).map((c) => c.key)).toEqual([kept.call])
  })

  test('stays when its agent’s run fails, and is said with the failure: it can still be answered', async () => {
    const f = await fixture()
    const made = await f.laptop.action(api.attention.call, { key: f.key, sentence: 'Which week suits you?' })
    await f.t.run(async (ctx) => {
      const [ws] = await ctx.db.query('workspaces').collect()
      await ctx.db.patch(ws!._id, { ended: { at: Date.now() + 1, outcome: 'failed', failure: 'exited', code: 1 } })
    })
    expect(await f.owner.query(api.workspaces.get, { key: f.key })).toMatchObject({ status: 'failed', call: { id: made.call }, waitsOn: 'call' })
    expect(await f.owner.query(api.attention.open, {})).toHaveLength(1)
  })

  test('made again as it stands is the call that is open: nothing is replaced, and the person is not told twice', async () => {
    const f = await fixture()
    const first = await f.framed({ key: f.key })
    const again = await f.laptop.action(api.attention.call, { key: f.key, sentence: SENTENCE, html: HTML })
    expect(again).toEqual({ call: first.call, open: true, replaced: false, workspace: f.key })
    expect((await f.calls()).map((c) => c.key)).toEqual([first.call])
    expect(await f.owner.query(api.notifications.list, { key: DISPLAY })).toHaveLength(1)
    // Its sentence alone, or another small page, is another call, which takes its place
    expect(await f.laptop.action(api.attention.call, { key: f.key, sentence: SENTENCE })).toMatchObject({ open: true, replaced: true })
  })
})

describe('a workspace that goes', () => {
  test('to make room for another takes its own call with it, and the folder its small page is kept in', async () => {
    const f = await fixture()
    await f.framed({ key: f.key })
    const own = await f.ownRecord()
    await f.owner.mutation(api.workspaces.archive, { key: f.key })
    // Archived, its call is put away already, its small page's folder with it
    await f.t.run(async (ctx) => {
      const [ws] = await ctx.db.query('workspaces').collect()
      for (let i = 0; i < LIMITS.workspaces - 1; i++)
        await ctx.db.insert('workspaces', {
          ...ws!,
          _id: undefined,
          _creationTime: undefined,
          key: `wfill${i}`,
          clientId: `fill-${i}-00000`,
          archivedAt: undefined,
        } as never)
      await ctx.db.patch(f.ids.laptop, { lastSeenAt: Date.now() })
    })
    await f.owner.mutation(api.workspaces.start, {
      machineId: f.ids.laptop,
      harness: 'codex',
      folder: '/home/ana/files',
      prompt: 'One more',
      displayKey: DISPLAY,
      clientId: 'start-2-0000',
    })
    await f.t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(await f.t.run(async (ctx) => (await ctx.db.query('workspaces').collect()).some((w) => w.key === f.key))).toBe(false)
    expect(await f.calls()).toEqual([])
    expect(content.calls.filter((c) => c.op === 'delete').some((c) => String(c.body.prefix).startsWith(`u/${f.ids.user}/${own}/`))).toBe(true)
  })
})

describe('what a call tells the person', () => {
  test('a notification that says its sentence goes to the display in use, leads to its page, and is put away when the call ends', async () => {
    const f = await fixture()
    const call = await f.laptop.action(api.attention.call, { slug: 'bills', sentence: 'The bills are sorted' })
    const tray = await f.owner.query(api.notifications.list, { key: DISPLAY })
    expect(tray).toMatchObject([{ text: 'The bills are sorted', slug: 'bills', buttons: [] }])
    expect(await f.owner.mutation(api.attention.seen, { call: call.call })).toEqual({ ended: true })
    expect(await f.owner.query(api.notifications.list, { key: DISPLAY })).toEqual([])
    vi.clearAllTimers()
  })

  test('a notification leads to the workspace that shows what it speaks of, in the tray and in a push, and else to its page', async () => {
    const f = await fixture()
    const opened = async () =>
      Object.fromEntries(
        await Promise.all(
          (await f.owner.query(api.notifications.list, { key: DISPLAY })).map(async (n) => [
            n.text,
            [n.workspace, (await f.t.query(internal.push._targets, { notificationId: n.id as Id<'notifications'>, now: Date.now() }))?.url],
          ]),
        ),
      )
    // The workspace shows the plan: its own call, a call for the plan and a word about it are opened there
    await f.t.run(async (ctx) => {
      const [ws] = await ctx.db.query('workspaces').collect()
      await ctx.db.patch(ws!._id, { face: f.ids.plan })
    })
    await f.laptop.action(api.attention.call, { key: f.key, sentence: 'Which week suits you?' })
    vi.advanceTimersByTime(1000)
    await f.laptop.mutation(api.notifications.send, { text: 'The plan is ready', slug: 'plan' })
    vi.advanceTimersByTime(1000)
    // A page that is no workspace's is opened as itself
    await f.laptop.action(api.attention.call, { slug: 'bills', sentence: 'The bills are sorted' })
    expect(await opened()).toEqual({
      'Which week suits you?': [f.key, `/w/${f.key}`],
      'The plan is ready': [f.key, `/w/${f.key}`],
      'The bills are sorted': [null, '/p/bills'],
    })
    // The workspace moves on to another page: its own call, which its seat shows, is still opened there, and the word about the plan at the plan
    await f.t.run(async (ctx) => {
      const plan = (await ctx.db.get(f.ids.plan))!
      const { _id, _creationTime, ...page } = plan
      const id = await ctx.db.insert('artifacts', { ...page, slug: 'budget', title: 'The budget' })
      const [ws] = await ctx.db.query('workspaces').collect()
      await ctx.db.patch(ws!._id, { face: id })
    })
    expect(await opened()).toMatchObject({ 'Which week suits you?': [f.key, `/w/${f.key}`], 'The plan is ready': [null, '/p/plan'] })
    vi.clearAllTimers()
  })

  test('a workspace’s own call leads to the workspace before it has a page and once it has, and each notification says what it is from, by the name its card has', async () => {
    const f = await fixture()
    const said = async () =>
      Object.fromEntries(
        await Promise.all(
          (await f.owner.query(api.notifications.list, { key: DISPLAY })).map(async (n) => {
            const push = await f.t.query(internal.push._targets, { notificationId: n.id as Id<'notifications'>, now: Date.now() })
            return [n.text, [n.slug, n.workspace, n.name, push?.url, push?.title]]
          }),
        ),
      )
    // Its agent asks before it has made a page
    await f.laptop.action(api.attention.call, { key: f.key, sentence: 'Which week suits you?' })
    await f.laptop.mutation(api.notifications.send, { text: 'The bills are in', slug: 'bills' })
    await f.laptop.mutation(api.notifications.send, { text: 'Something about no page' })
    const asked = [null, f.key, 'Tidy my downloads', `/w/${f.key}`, 'Tidy my downloads']
    expect(await said()).toEqual({
      'Which week suits you?': asked,
      'The bills are in': ['bills', null, 'Bills', '/p/bills', 'Bills'],
      'Something about no page': [null, null, null, '/', 'It'],
    })
    // The page is made afterwards, and the person renames the workspace: the question is still there, by the name the workspace has now
    await f.t.run(async (ctx) => {
      const [ws] = await ctx.db.query('workspaces').collect()
      await ctx.db.patch(ws!._id, { face: f.ids.plan })
    })
    await f.owner.mutation(api.workspaces.rename, { key: f.key, title: 'My downloads' })
    expect(await said()).toMatchObject({ 'Which week suits you?': [null, f.key, 'My downloads', `/w/${f.key}`, 'My downloads'] })
    vi.clearAllTimers()
  })

  test('a workspace’s own call is said with the page the workspace shows, by its sentence, where the page is opened as itself, and nowhere is more of it given', async () => {
    const f = await fixture()
    const { call } = await f.framed({ key: f.key }, 'Which week suits you?')
    const over = async (slug: string, as: typeof f.owner = f.screen) => (await as.query(api.artifacts.get, { slug })).workspaceCall
    // The workspace shows no page yet
    expect(await over('plan')).toBeNull()
    await f.t.run(async (ctx) => {
      const [ws] = await ctx.db.query('workspaces').collect()
      await ctx.db.patch(ws!._id, { face: f.ids.plan })
    })
    const card = (await f.screen.query(api.workspaces.list, {})).find((w) => w.key === f.key)!.call
    expect(card).toMatchObject({ id: call, sentence: 'Which week suits you?', framed: true })
    // On a screen, the card and the page it opens say the same
    expect(await over('plan')).toEqual(card)
    expect(await over('plan', f.owner)).toEqual(card)
    expect(await over('bills')).toBeNull()
    expect(await over('plan', f.laptop)).toBeNull()
    // It is answered, shown whole and put away from the owner's own browsers alone, as before
    expect(await code(f.screen.mutation(api.attention.show, { call, displayKey: SCREEN }))).toBe('forbidden')
    expect(await code(f.answer(call, 'move', 'answer-0001', f.screen))).toBe('forbidden')
    expect(await code(f.screen.mutation(api.attention.putAway, { call }))).toBe('forbidden')
    // The page's own call is there beside it
    await f.laptop.action(api.attention.call, { slug: 'plan', sentence: 'Is the plan right?' })
    expect(await f.screen.query(api.artifacts.get, { slug: 'plan' })).toMatchObject({ call: { sentence: 'Is the plan right?' }, workspaceCall: card })
    // Answered, it is said no more
    await f.answer(call)
    expect(await over('plan')).toBeNull()
    vi.clearAllTimers()
  })

  test('the page a workspace shows says how the workspace’s agent stands, as its card says it to every browser, and nothing of what it said or was asked', async () => {
    const f = await fixture()
    const stands = async (slug: string, as: typeof f.owner = f.screen) => (await as.query(api.artifacts.get, { slug })).workspaceStands
    expect(await stands('plan')).toBeNull()
    await f.t.run(async (ctx) => {
      const [ws] = await ctx.db.query('workspaces').collect()
      await ctx.db.patch(ws!._id, { face: f.ids.plan, ended: { at: Date.now(), outcome: 'failed', failure: 'exited', code: 1 } })
    })
    const card = (await f.screen.query(api.workspaces.list, {})).find((w) => w.key === f.key)!
    expect(card.status).toBe('failed')
    expect(await stands('plan')).toEqual({ harness: 'codex', via: null, facts: card.facts, milestones: card.milestones })
    // Another page is no workspace's, and a machine is not told
    expect([await stands('bills'), await stands('plan', f.laptop)]).toEqual([null, null])
    // The page is as new as the workspace, as that has it on its card
    const shownBy = async (as: typeof f.owner = f.screen) => (await as.query(api.artifacts.get, { slug: 'plan' })).shownBy
    expect(await shownBy()).toEqual({ updatedAt: card.updatedAt, archived: false })
    expect([(await f.screen.query(api.artifacts.get, { slug: 'bills' })).shownBy, await shownBy(f.laptop)]).toEqual([null, null])
    // An archived workspace has no card, and its page says nothing of how it stands, but that it was archived
    await f.owner.mutation(api.workspaces.archive, { key: f.key })
    expect(await stands('plan')).toBeNull()
    expect(await shownBy()).toMatchObject({ archived: true })
    vi.clearAllTimers()
  })

  test('a screen, and a display locked to the page a workspace shows, are told that the workspace’s call is in front of them there', async () => {
    const f = await fixture()
    await f.t.run(async (ctx) => {
      const [ws] = await ctx.db.query('workspaces').collect()
      await ctx.db.patch(ws!._id, { face: f.ids.plan })
    })
    const told = async (as: typeof f.owner, key: string) =>
      f.t
        .run(async (ctx) => {
          const display = (await ctx.db.query('displays').collect()).find((d) => d.key === key)!
          const n = (await ctx.db.query('notifications').collect()).find((x) => x.text === 'Which week suits you?')!
          await ctx.db.patch(n._id, { displayId: display._id })
        })
        .then(async () => (await as.query(api.notifications.list, { key })).map((n) => n.call))
    await f.laptop.action(api.attention.call, { key: f.key, sentence: 'Which week suits you?' })
    expect(await told(f.screen, SCREEN)).toEqual([{ slug: 'plan', workspace: f.key }])
    // The owner's own browser is shown it in the workspace, and under the page once it is locked to that
    expect(await told(f.owner, DISPLAY)).toEqual([{ slug: null, workspace: f.key }])
    await f.t.run(async (ctx) => {
      const display = (await ctx.db.query('displays').collect()).find((d) => d.key === DISPLAY)!
      await ctx.db.patch(display._id, { lockedTo: { artifactId: f.ids.plan, at: Date.now() } as never })
    })
    expect(await told(f.owner, DISPLAY)).toEqual([{ slug: 'plan', workspace: f.key }])
    vi.clearAllTimers()
  })

  test('a notification says where the call it told of is shown, so that the site does not tell it twice there', async () => {
    const f = await fixture()
    const where = async () => Object.fromEntries((await f.owner.query(api.notifications.list, { key: DISPLAY })).map((n) => [n.text, n.call]))
    await f.laptop.action(api.attention.call, { key: f.key, sentence: 'Which week suits you?' })
    await f.laptop.action(api.attention.call, { slug: 'plan', sentence: 'Is the plan right?' })
    await f.laptop.mutation(api.notifications.send, { text: 'The plan is ready', slug: 'plan' })
    expect(await where()).toEqual({
      'Which week suits you?': { slug: null, workspace: f.key },
      'Is the plan right?': { slug: 'plan', workspace: null },
      'The plan is ready': null,
    })
    // The workspace shows the plan: its own call comes first in its seat, and the plan's is there once it has none
    await f.t.run(async (ctx) => {
      const [ws] = await ctx.db.query('workspaces').collect()
      await ctx.db.patch(ws!._id, { face: f.ids.plan })
    })
    expect(await where()).toMatchObject({ 'Which week suits you?': { slug: null, workspace: f.key }, 'Is the plan right?': { slug: 'plan', workspace: null } })
    await f.laptop.mutation(api.attention.off, { key: f.key })
    expect(await where()).toEqual({ 'Is the plan right?': { slug: 'plan', workspace: f.key }, 'The plan is ready': null })
    vi.clearAllTimers()
  })

  test('calls on many pages, and `it notify`, are told the person from one allowance of notifications, and a call past it is open all the same, untold', async () => {
    const f = await fixture()
    const pages = 40
    await f.t.run(async (ctx) => {
      for (let n = 0; n < pages; n++) {
        const now = Date.now()
        await ctx.db.insert('artifacts', {
          userId: f.ids.user,
          slug: `p${n}`,
          title: `Page ${n}`,
          currentVersion: 1,
          lastVersion: 1,
          bytes: 1,
          createdAt: now,
          updatedAt: now,
          machineId: f.ids.laptop,
          session: { harness: 'codex', id: 'thread-9' },
        })
      }
    })
    // Each page's own allowance of calls is far from used: what tells the person is the one allowance they have
    for (let n = 0; n < pages; n++) await f.laptop.action(api.attention.call, { slug: `p${n}`, sentence: `Look at p${n}` })
    const told = await f.t.run((ctx) => ctx.db.query('notifications').collect())
    expect(told.length).toBeLessThan(pages)
    expect(told.length).toBeGreaterThan(0)
    expect(await f.owner.query(api.attention.open, {})).toHaveLength(pages)
    // And what is left of it after the calls is what `it notify` has
    expect(await code(f.laptop.mutation(api.notifications.send, { text: 'Done' }))).toBe('rate_limited')
    // Pushes are asked for only for what was told
    const pushes = await f.t.run(async (ctx) => (await ctx.db.system.query('_scheduled_functions').collect()).filter((j) => j.name.includes('push')))
    expect(pushes.length).toBe(2 * told.length)
    vi.clearAllTimers()
  })
})

describe('what is kept of a call', () => {
  test('an export says a page’s open call, and erasing everything takes every call', async () => {
    const f = await fixture()
    await f.framed({ slug: 'bills' }, 'Two bills need a decision')
    await f.laptop.action(api.attention.call, { key: f.key, sentence: 'A word first' })
    expect(await f.owner.query(api.account.exportPage, { artifactId: f.ids.bills as Id<'artifacts'> })).toMatchObject({
      call: { sentence: 'Two bills need a decision', html: HTML },
    })
    expect((await f.owner.query(api.account.exportPage, { artifactId: f.ids.plan as Id<'artifacts'> })).call).toBeNull()
    await f.owner.mutation(api.account.requestDeletion, { confirm: 'erase everything', user: f.ids.user })
    await f.t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(await f.calls()).toEqual([])
  })
})

describe('what an It from before calls left of a workspace’s questions', () => {
  /** A question as that It kept one that was open, and an answer the person chose to an earlier one, as it kept that among the messages. */
  const OPEN = {
    id: 'qopenopenopenopen',
    question: 'May I move 312 files to the Trash?',
    detail: 'They come to 4.1 GB.',
    code: 'mv ~/Downloads/old/* ~/.Trash/',
    options: [
      { value: 'move', label: 'Move them', primary: true },
      { value: 'keep', label: 'Keep them' },
    ],
    at: Date.UTC(2026, 10, 30),
  }
  async function left(f: Awaited<ReturnType<typeof fixture>>) {
    return f.t.run(async (ctx) => {
      const [ws] = await ctx.db.query('workspaces').collect()
      const now = await ctx.db
        .query('workspaceNow')
        .withIndex('by_workspace', (q) => q.eq('workspaceId', ws!._id))
        .unique()
      await ctx.db.patch(now!._id, { ask: OPEN })
      const answered = await ctx.db.insert('workspaceMessages', {
        userId: ws!.userId,
        workspaceId: ws!._id,
        who: 'person',
        text: 'In the Documents folder',
        at: Date.UTC(2026, 10, 29),
        answers: { ask: 'qearlierearlier0', question: 'Where do the invoices go?', value: 'documents' },
      })
      return { now: now!._id, answered }
    })
  }

  test('fits what is kept now: the question is open no longer, and the answer is read in the conversation and in the records as what was asked and what was answered', async () => {
    const f = await fixture()
    const ids = await left(f)
    // Nothing of the question is said to anyone, and the workspace does not wait on it
    const got = await f.owner.query(api.workspaces.get, { key: f.key })
    expect(got).toMatchObject({ call: null, waitsOn: null })
    expect(got).not.toHaveProperty('ask')
    expect((await f.owner.query(api.workspaces.list, {}))[0]).toMatchObject({ call: null, waitsOn: null })
    // Its agent is told nothing: nothing waits for its conversation
    expect((await f.inbox()).clicks).toEqual([])
    // The answer stays in the conversation, by the question's words and the answer's own
    expect(got.messages.find((m) => m.id === ids.answered)).toMatchObject({
      who: 'person',
      text: 'In the Documents folder',
      answers: { call: 'qearlierearlier0', sentence: 'Where do the invoices go?' },
    })
    const started = await f.owner.mutation(api.account.exportStart, {})
    const { messages } = await f.owner.query(api.account.exportWorkspaceMessages, { owner: started.owner, key: f.key, cursor: null })
    expect(messages.find((m) => m.text === 'In the Documents folder')).toMatchObject({ answers: { call: 'Where do the invoices go?' } })
    expect(await f.owner.query(api.account.exportWorkspace, { owner: started.owner, key: f.key })).toMatchObject({ call: null })
    // A call made meanwhile is the workspace's, whatever was left there
    const call = await f.laptop.action(api.attention.call, { key: f.key, sentence: 'A word first' })
    expect((await f.owner.query(api.workspaces.get, { key: f.key })).call).toMatchObject({ id: call.call })
  })

  test('is settled a batch at a time: the question is taken away, the answer is kept as the answer to a call is, and once none is left nothing is read or written', async () => {
    const f = await fixture()
    const ids = await left(f)
    // More answers than one batch takes
    await f.t.run(async (ctx) => {
      const m = (await ctx.db.get(ids.answered))!
      for (let i = 0; i < 120; i++)
        await ctx.db.insert('workspaceMessages', { ...{ ...m, _id: undefined, _creationTime: undefined }, text: `Answer ${i}`, at: m.at + i + 1 } as never)
    })
    await f.t.mutation(internal.workspaces.settleOld, {})
    await f.t.finishAllScheduledFunctions(vi.runAllTimers)
    const after = await f.t.run(async (ctx) => ({ now: await ctx.db.get(ids.now), messages: await ctx.db.query('workspaceMessages').collect() }))
    expect(after.now).not.toHaveProperty('ask')
    // What the agent last said and did beside it is as it was
    expect(after.now).toMatchObject({ workspaceId: expect.anything() })
    const old = after.messages.filter((m) => m.answers !== undefined)
    expect(old).toHaveLength(121)
    expect(old.every((m) => JSON.stringify(m.answers) === JSON.stringify({ call: 'qearlierearlier0', sentence: 'Where do the invoices go?' }))).toBe(true)
    expect(old.map((m) => m.text)).toContain('In the Documents folder')
    // Run again, it changes nothing: an answer to a call is none of what it looks for
    const call = await f.framed({ key: f.key })
    await f.answer(call.call, 'move')
    const before = JSON.stringify(await f.t.run((ctx) => ctx.db.query('workspaceMessages').collect()))
    await f.t.mutation(internal.workspaces.settleOld, {})
    expect(JSON.stringify(await f.t.run((ctx) => ctx.db.query('workspaceMessages').collect()))).toBe(before)
  })
})

describe('what a call counts for the counts of how It is used', () => {
  const counting = (f: Awaited<ReturnType<typeof fixture>>, usage = true) =>
    f.t.mutation(internal.network.report, { on: false, wanted: false, addresses: [], usage })
  const notes = async (f: Awaited<ReturnType<typeof fixture>>) =>
    (await f.t.run((ctx) => ctx.db.query('counted').collect())).map((n) => ({ name: n.name, ...JSON.parse(n.properties) }))
  const ofCalls = async (f: Awaited<ReturnType<typeof fixture>>) => (await notes(f)).filter((n) => n.name.startsWith('attention.'))

  test('nothing is noted while counts are not being sent', async () => {
    const f = await fixture()
    await counting(f, false)
    const made = await f.framed({ key: f.key })
    await f.answer(made.call)
    await f.laptop.action(api.attention.call, { slug: 'plan', sentence: SENTENCE })
    expect(await notes(f)).toEqual([])
  })

  test('a call is counted as it opens, with whether it can be answered; a small page that has not arrived opens nothing', async () => {
    const f = await fixture()
    await counting(f)
    const begun = await f.laptop.action(api.attention.call, { key: f.key, sentence: SENTENCE, html: HTML })
    expect(await ofCalls(f)).toEqual([])
    await f.laptop.action(api.attention.finish, { call: begun.call })
    // Said again, it opens nothing more
    await f.laptop.action(api.attention.finish, { call: begun.call })
    await f.laptop.action(api.attention.call, { slug: 'plan', sentence: SENTENCE })
    expect(await ofCalls(f)).toEqual([
      { name: 'attention.requested', source: 'workspace', visual: true },
      { name: 'attention.requested', source: 'page', visual: false },
    ])
  })

  test('only the first answer is counted, with how long after the call opened, and answer.sent is counted beside it', async () => {
    const f = await fixture()
    await counting(f)
    const made = await f.framed({ key: f.key })
    vi.advanceTimersByTime(90_000)
    await f.answer(made.call, 'move', 'answer-first-01')
    // Sent again, or a second answer, is refused: the call has ended
    expect(await code(f.answer(made.call, 'move', 'answer-first-01'))).toBe('conflict')
    expect(await code(f.answer(made.call, 'move', 'answer-later-02'))).toBe('conflict')
    const page = await f.framed({ slug: 'plan' })
    await f.answer(page.call, 'move', 'answer-page-0001', f.screen)
    const all = await notes(f)
    expect(all.filter((n) => n.name === 'attention.answered')).toEqual([
      { name: 'attention.answered', source: 'workspace', after: '1 to 10 minutes' },
      { name: 'attention.answered', source: 'page', after: 'under 1 second' },
    ])
    expect(all.filter((n) => n.name === 'answer.sent')).toHaveLength(2)
    // Nothing of the call is in any note: its sentence, its id, what was sent or the page it is for
    const text = JSON.stringify(all)
    for (const mark of [SENTENCE, made.call, page.call, 'move', 'plan', f.key]) expect(text).not.toContain(mark)
  })

  test('a call taken back, ended by Stop, or seen is not counted as answered', async () => {
    const f = await fixture()
    await counting(f)
    await f.framed({ key: f.key })
    await f.laptop.mutation(api.attention.off, { key: f.key })
    const seen = await f.laptop.action(api.attention.call, { key: f.key, sentence: SENTENCE })
    await f.owner.mutation(api.attention.seen, { call: seen.call })
    await f.framed({ slug: 'plan' })
    await f.owner.mutation(api.workspaces.stop, { key: f.key })
    expect((await ofCalls(f)).map((n) => n.name)).toEqual(['attention.requested', 'attention.requested', 'attention.requested'])
  })
})

describe('what a paired screen may do to a workspace', () => {
  type F = Awaited<ReturnType<typeof fixture>>
  type As = F['owner']
  /** What each browser's own display is called, and a grant to send what it saved. */
  const displayOf = (f: F, as: As) => (as === f.screen ? SCREEN : DISPLAY)
  const until = async (as: As) => (await as.mutation(api.actions.replayGrant, {})).until
  const pageId = (f: F, slug: 'plan' | 'bills') => (slug === 'plan' ? f.ids.plan : f.ids.bills)
  /** The workspace's conversation, `thread-3`, running because It reopened it, which is what Stop above its page stops. */
  const reopened = async (f: F) => {
    await f.laptop.mutation(api.machines.runBegan, { for: { harness: 'codex', id: 'thread-3' }, run: 'run-2', modes: ['codex'] })
    return (await f.owner.query(api.artifacts.get, { slug: 'plan' })).run!.identity
  }
  /**
   * Every public function that a screen's session may call and that acts on a workspace, its
   * agent, its call, its files or its pages, with what the docs promise a screen there
   * (what-it-protects.md, "Only your own browsers start an agent"): it may look, and press and
   * tap on a workspace's page as on any page, and nothing else. `plan` is a page of the
   * workspace's conversation, and `bills` one of another conversation's, which a screen uses as
   * it always has. Each refusal is the screen's alone: the owner's browser is let do the same.
   */
  const rows: { what: string; screen: 'ok' | 'forbidden'; act: (f: F, as: As) => Promise<unknown> }[] = [
    { what: 'list the workspaces', screen: 'ok', act: (_, as) => as.query(api.workspaces.list, {}) },
    { what: 'list the archived ones', screen: 'ok', act: (_, as) => as.query(api.workspaces.archived, {}) },
    { what: 'look at one', screen: 'ok', act: (f, as) => as.query(api.workspaces.get, { key: f.key }) },
    {
      what: 'press on its page',
      screen: 'ok',
      act: async (f, as) =>
        as.mutation(api.actions.submit, {
          artifactId: f.ids.plan,
          displayKey: displayOf(f, as),
          replayUntil: await until(as),
          envelope: { v: 1, clientActionId: 'pressed-on-plan-1', name: 'pick', payload: '{}', contentVersion: 2, attended: true },
        }),
    },
    {
      what: 'keep its page’s state',
      screen: 'ok',
      act: (f, as) => as.mutation(api.state.store, { artifactId: f.ids.plan, changes: [{ key: 'bed', value: '2' }] }),
    },
    {
      what: 'send files with a press on its page',
      screen: 'ok',
      act: async (f, as) =>
        as.action(api.files.prepare, {
          artifactId: f.ids.plan,
          clientActionId: 'pressed-with-a-file',
          files: [{ name: 'a.png', type: 'image/png', size: 10, sha256: 'd'.repeat(64) }],
          replayUntil: await until(as),
        }),
    },
    {
      what: 'be shown the call of its page',
      screen: 'ok',
      act: async (f, as) => as.mutation(api.attention.show, { call: (await f.framed({ slug: 'plan' })).call, displayKey: displayOf(f, as) }),
    },
    {
      what: 'answer the call of its page',
      screen: 'ok',
      act: async (f, as) => f.answer((await f.framed({ slug: 'plan' })).call, 'move', 'answer-plan-01', as),
    },
    { what: 'type above a page of another conversation', screen: 'ok', act: async (f, as) => typeAbove(f, as, 'bills') },
    {
      what: 'stop the agent of a page of another conversation',
      screen: 'ok',
      act: (f, as) => as.mutation(api.artifacts.stop, { artifactId: f.ids.bills, expectedRun: 'none' }),
    },
    {
      what: 'start one',
      screen: 'forbidden',
      act: (f, as) =>
        as.mutation(api.workspaces.start, {
          machineId: f.ids.laptop,
          harness: 'codex',
          folder: '/home/ana/files',
          prompt: 'And another',
          displayKey: displayOf(f, as),
          clientId: 'start-2-0000',
        }),
    },
    {
      what: 'type to its agent',
      screen: 'forbidden',
      act: async (f, as) =>
        as.mutation(api.workspaces.message, {
          key: f.key,
          text: 'From the TV',
          displayKey: displayOf(f, as),
          clientActionId: 'typed-0000001',
          replayUntil: await until(as),
        }),
    },
    {
      what: 'send files with what is typed to it',
      screen: 'forbidden',
      act: async (f, as) =>
        as.action(api.files.prepare, {
          workspace: f.key,
          clientActionId: 'typed-with-a-file',
          files: [{ name: 'a.png', type: 'image/png', size: 10, sha256: 'd'.repeat(64) }],
          replayUntil: await until(as),
        }),
    },
    { what: 'type above its page', screen: 'forbidden', act: async (f, as) => typeAbove(f, as, 'plan') },
    { what: 'stop it', screen: 'forbidden', act: (f, as) => as.mutation(api.workspaces.stop, { key: f.key }) },
    {
      what: 'stop its agent above its page',
      screen: 'forbidden',
      act: async (f, as) => as.mutation(api.artifacts.stop, { artifactId: f.ids.plan, expectedRun: await reopened(f) }),
    },
    {
      what: 'be shown its own call',
      screen: 'forbidden',
      act: async (f, as) => as.mutation(api.attention.show, { call: (await f.framed({ key: f.key })).call, displayKey: displayOf(f, as) }),
    },
    { what: 'answer its own call', screen: 'forbidden', act: async (f, as) => f.answer((await f.framed({ key: f.key })).call, 'move', 'answer-own-001', as) },
    {
      what: 'end its own call by opening it',
      screen: 'forbidden',
      act: async (f, as) => as.mutation(api.attention.seen, { call: (await f.laptop.action(api.attention.call, { key: f.key, sentence: SENTENCE })).call }),
    },
    { what: 'try again what its page set aside', screen: 'forbidden', act: (f, as) => as.mutation(api.actions.retry, { artifactId: f.ids.plan }) },
    { what: 'rename it', screen: 'forbidden', act: (f, as) => as.mutation(api.workspaces.rename, { key: f.key, title: 'Mine now' }) },
    { what: 'pin it', screen: 'forbidden', act: (f, as) => as.mutation(api.workspaces.pin, { key: f.key }) },
    { what: 'unpin it', screen: 'forbidden', act: (f, as) => as.mutation(api.workspaces.unpin, { key: f.key }) },
    { what: 'archive it', screen: 'forbidden', act: (f, as) => as.mutation(api.workspaces.archive, { key: f.key }) },
    { what: 'bring it back', screen: 'forbidden', act: (f, as) => as.mutation(api.workspaces.unarchive, { key: f.key }) },
    { what: 'choose the screen it goes to', screen: 'forbidden', act: (f, as) => as.mutation(api.workspaces.showOn, { key: f.key, displayId: null }) },
    {
      what: 'send its page to a screen',
      screen: 'forbidden',
      act: async (f, as) => {
        const shown = (await f.t.run((ctx) => ctx.db.query('displays').collect())).find((d) => d.sessionId === f.ids.screen)!
        return as.mutation(api.displays.showOn, { displayId: shown._id, slug: 'plan' })
      },
    },
  ]
  /** Words typed in the box above a page, as the site sends them. */
  async function typeAbove(f: F, as: As, slug: 'plan' | 'bills') {
    return as.mutation(api.actions.message, {
      artifactId: pageId(f, slug),
      displayKey: displayOf(f, as),
      clientActionId: `typed-above-${slug}`,
      text: 'From the television',
      replayUntil: await until(as),
    })
  }

  test.each(rows)('$what: $screen', async ({ screen, act }) => {
    const f = await fixture()
    expect(await code(act(f, f.screen))).toBe(screen)
    if (screen === 'forbidden') expect(await code(act(f, f.owner))).toBe('ok')
  })

  test('a screen’s Stop above a workspace’s page changes nothing: the agent works on, its call stays open, and what waits for it is kept', async () => {
    const f = await fixture()
    const own = await f.framed({ key: f.key })
    const { actionId } = await f.owner.mutation(api.workspaces.message, {
      key: f.key,
      text: 'And the photos too',
      displayKey: DISPLAY,
      clientActionId: 'typed-waits-01',
      replayUntil: await until(f.owner),
    })
    const run = await reopened(f)
    expect(await code(f.screen.mutation(api.artifacts.stop, { artifactId: f.ids.plan, expectedRun: run }))).toBe('forbidden')
    expect((await f.owner.query(api.artifacts.get, { slug: 'plan' })).run).toMatchObject({ identity: run, stopping: false })
    expect((await f.owner.query(api.workspaces.get, { key: f.key })).call).toMatchObject({ id: own.call })
    expect((await f.t.run((ctx) => ctx.db.get(actionId as Id<'actions'>)))!.delivery).not.toBe('handed_off')
    // The owner's own browser stops it there, as in the workspace
    expect(await f.owner.mutation(api.artifacts.stop, { artifactId: f.ids.plan, expectedRun: run })).toEqual({ stopping: true })
    expect((await f.owner.query(api.workspaces.get, { key: f.key })).call).toBeNull()
  })
})
