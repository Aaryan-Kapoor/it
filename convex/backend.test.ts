/// <reference types="vite/client" />
// The backend's own tests: who may do what, and that what is stored is what was meant.
// They run against an in-memory copy of the backend; the service that runs it, with its content
// service, is stood in for by a stub that records what the backend asked of it.
import {
  ALIVE,
  APPROVE_AGAIN_MS,
  APPROVE_MS,
  APPROVED_SAID_MS,
  BackendClock,
  describeClick,
  LEASE_MS,
  LIMITS,
  PUBLICATION,
  QUOTA,
  STORAGE,
  STORE_KEY,
  TURN_ON_AGAIN_MS,
} from '@it/protocol'
import { type FunctionReturnType, getFunctionName } from 'convex/server'
import { ConvexError } from 'convex/values'
import { convexTest } from 'convex-test'
import { createLocalJWKSet, exportJWK, generateKeyPair, jwtVerify, SignJWT } from 'jose'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import { record as recordAction } from './actions'
import { list as listQuery, get as pageQuery, takePage } from './artifacts'
import { inboxPage as inboxPageQuery, inbox as inboxQuery, waitingPage as waitingPageQuery } from './delivery'
import { pageSlugOf } from './lib/workspace'
import schema from './schema'
import { TURNS_MOST } from './turns'

const modules = import.meta.glob('./**/*.ts')
const SITE = 'https://backend.test'
process.env.CONVEX_SITE_URL = SITE
// The door of the service that runs the backend. Nothing listens there: what the backend sends it is caught below.
process.env.IT_PORT = '39000'
/** What the door shows with a request about a session, as the service gives it to the backend. */
const DOOR_KEY = 'the-words-only-the-door-and-the-backend-hold'
process.env.IT_DOOR_KEY = DOOR_KEY
const DOOR = 'http://127.0.0.1:39000'

const KEY = { kty: 'EC' as const, crv: 'P-256' as const, x: 'x', y: 'y' }
const sha = 'a'.repeat(64)
const page = [{ path: 'index.html', size: 100, sha256: sha }]
const displayKey = (who: string) => `${who}-display-key-0001`

type T = ReturnType<typeof convexTest>
/**
 * A backend for one test. What it has under way when the test ends is waited for before the
 * next test begins: something a test scheduled and started, and did not wait for, would
 * otherwise finish in the middle of another test's backend.
 */
const begun: T[] = []
function backend(): T {
  const t = convexTest(schema, modules)
  begun.push(t)
  return t
}
/** Stands in for the content service. Records what the backend asked of it. */
let content: {
  calls: { url: string; op: string; body: any; token: string }[]
  verifyOk: boolean
  stageOk: boolean
  /** What the content service says it has already of a version that is declared, where it says anything. */
  have?: unknown
  /** Whether the disk has no room for what is declared. */
  full?: boolean
  failNext: number
  moreNext: number
  /** How many deletions it is next to answer as one that got nowhere: there is more, and nothing was removed. */
  stuckNext: number
  garbleNext: number
  /** What it answers when asked to move a showing on. Left out, it moves it, and no `<style>` differs. */
  advances?: (body: any) => unknown
}
/**
 * Stands in for the service where it sends notifications for the backend. It records what it
 * was asked to send, answers as the push service would (a subscription whose address says
 * "gone" is gone, and `answers` can say otherwise for an address), and can be down.
 */
let sender: {
  asked: { subscription: { endpoint: string; p256dh: string; auth: string }; payload: string; ttl: number; token: string; body: string }[]
  keyAsked: string[]
  answers: (endpoint: string) => number | undefined
  down: boolean
  whileSending?: (endpoint: string) => Promise<void>
}

beforeEach(() => {
  vi.useFakeTimers()
  content = { calls: [], verifyOk: true, stageOk: true, failNext: 0, moreNext: 0, stuckNext: 0, garbleNext: 0 }
  sender = { asked: [], keyAsked: [], answers: () => undefined, down: false }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      if (String(url).startsWith(`${DOOR}/internal/push`)) {
        const token = String((init.headers as Record<string, string>).authorization).slice(7)
        if (sender.down) return new Response(null, { status: 502 })
        if (String(url) === `${DOOR}/internal/push/key`) {
          sender.keyAsked.push(token)
          return new Response(JSON.stringify({ key: 'the-key-a-browser-subscribes-with' }))
        }
        const asked = JSON.parse(String(init.body))
        sender.asked.push({ ...asked, token, body: String(init.body) })
        await sender.whileSending?.(asked.subscription.endpoint)
        return new Response(
          JSON.stringify({ status: sender.answers(asked.subscription.endpoint) ?? (asked.subscription.endpoint.includes('gone') ? 410 : 201) }),
        )
      }
      const op = String(url).split('/control/')[1] ?? ''
      const body = JSON.parse(String(init.body))
      content.calls.push({ url: String(url), op, body, token: String((init.headers as Record<string, string>).authorization).slice(7) })
      if (content.failNext > 0 && (op === 'revoke' || op === 'delete')) {
        content.failNext--
        return new Response(null, { status: 503 })
      }
      if (op === 'stage' && !content.stageOk) return new Response(null, { status: 503 })
      if (op === 'stage' && content.full) return new Response(JSON.stringify({ keepFree: 2 * 1024 ** 3 }), { status: 507 })
      if (content.garbleNext > 0 && op === 'delete') {
        content.garbleNext--
        return new Response('{"removed": 10, "mo', { status: 200 })
      }
      if (op === 'advance') {
        const said = content.advances ? content.advances(body) : { moved: true, styles: [] }
        return said instanceof Response ? said : new Response(JSON.stringify(said))
      }
      if (op === 'verify') return new Response(JSON.stringify({ ok: content.verifyOk, missing: content.verifyOk ? [] : ['index.html'] }))
      if (op === 'delete' && content.stuckNext > 0) {
        content.stuckNext--
        return new Response(JSON.stringify({ removed: 0, more: true }))
      }
      if (op === 'delete' && content.moreNext > 0) {
        content.moreNext--
        return new Response(JSON.stringify({ removed: 1000, more: true }))
      }
      if (op === 'delete') return new Response(JSON.stringify({ removed: 1, more: false }))
      if (op === 'revoke') return new Response(JSON.stringify({ epoch: body.epoch }))
      return new Response(JSON.stringify({ ok: true, have: content.have }))
    }),
  )
})
afterEach(async () => {
  for (const t of begun.splice(0)) await t.finishInProgressScheduledFunctions().catch(() => {})
  vi.unstubAllGlobals()
  vi.useRealTimers()
  process.env.IT_PORT = '39000'
})

/**
 * A database that notes every record read through it, for a function run by hand on it: the
 * stand-in backend counts nothing, and the real one refuses a function that reads too much.
 */
function watched(real: any): { db: any; read: any[] } {
  const read: any[] = []
  const noted = (got: unknown) => {
    for (const row of Array.isArray(got) ? got : [got]) if (row && typeof row === 'object') read.push(row)
    return got
  }
  const watching = (query: any): any =>
    new Proxy(query, {
      get(target, name) {
        const value = target[name]
        if (typeof value !== 'function') return value
        return (...args: unknown[]) => {
          const out = value.apply(target, args)
          return ['take', 'first', 'unique', 'collect'].includes(String(name)) ? Promise.resolve(out).then(noted) : watching(out)
        }
      },
    })
  const db = new Proxy(real, {
    get(target: any, name) {
      if (name === 'get') return async (id: never) => noted(await target.get(id))
      if (name === 'query') return (table: never) => watching(target.query(table))
      const value = target[name]
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  return { db, read }
}

const subjectOf = (who: string) => `user_${who}`
/**
 * A person, and a browser of theirs that was paired as the owner's and has registered itself
 * as a display. The person's record is the one their first enrolment would make, and the
 * browser's session the one that redeeming a code would make: the tests of enrolling and of
 * pairing go through the functions and the routes themselves.
 */
async function person(t: T, who: string) {
  const user: string = await t.run(async (ctx) => {
    const there = (await ctx.db.query('users').collect()).find((u) => u.subject === subjectOf(who))
    return there?._id ?? (await ctx.db.insert('users', { subject: subjectOf(who), createdAt: Date.now() }))
  })
  return { user, ...(await paired(t, who, 'owner', displayKey(who))) }
}
let sessions = 0
/** Another browser paired for someone who is already there, as the owner's or as a screen: what it calls the backend as, and its session. */
async function browserOf(t: T, who: string, role: 'owner' | 'screen') {
  const { user, session }: { user: string; session: string } = await t.run(async (ctx) => {
    const u = (await ctx.db.query('users').collect()).find((x) => x.subject === subjectOf(who))!
    const now = Date.now()
    return {
      user: u._id,
      session: await ctx.db.insert('sessions', { userId: u._id, secretHash: `no-secret-${++sessions}`, role, createdAt: now, lastSeenAt: now, cookieAt: now }),
    }
  })
  // What the backend is told about a caller is what its own token for a session says (see the tests of pairing)
  const browser = t.withIdentity({ issuer: SITE, subject: user, kind: 'browser', sid: session, role })
  const mutation = browser.mutation
  // The browser saves the server's deadline before dispatching each new click.
  browser.mutation = (async (fn, args) => {
    if (['actions:submit', 'actions:message'].includes(getFunctionName(fn))) {
      const { until } = await mutation(api.actions.replayGrant, {})
      return mutation(fn, { ...args, replayUntil: until })
    }
    if (getFunctionName(fn) === 'notifications:answer') return mutation(fn, { ...args, expectedSession: session })
    if (getFunctionName(fn) === 'artifacts:stop') {
      const shown = await browser.query(api.artifacts.get, args as { artifactId: Id<'artifacts'> })
      return mutation(fn, { ...args, expectedRun: shown.run?.identity, expectedSession: session })
    }
    return mutation(fn, args)
  }) as typeof mutation
  return { browser, session }
}
/** The same, once it has registered itself as a display. */
async function paired(t: T, who: string, role: 'owner' | 'screen', key: string, userAgent = 'Mozilla/5.0 (X11; Linux x86_64) Chrome/144.0') {
  const b = await browserOf(t, who, role)
  return { ...b, display: await b.browser.mutation(api.displays.register, { key, userAgent }) }
}
let keys = 0
async function machineOf(t: T, who: string, name = 'laptop', replaces?: string) {
  // Each machine has a key of its own: the same key enrolled twice is the same machine
  const publicKey = { ...KEY, x: `x${++keys}` }
  const made = await t.mutation(internal.bridge.enroll, { subject: subjectOf(who), name, publicKey, ...(replaces ? { replaces } : {}) })
  if ('error' in made) throw new Error(made.error)
  // It has said which system it runs, as a connector does in the first report it makes
  await t.run((ctx) => ctx.db.patch(made.machineId, { system: 'linux' }))
  return { id: made.machineId, as: t.withIdentity({ issuer: SITE, subject: made.machineId, kind: 'machine' }) }
}
async function publish(machine: { as: ReturnType<T['withIdentity']> }, slug: string, extra: Record<string, unknown> = {}) {
  const begun = await machine.as.action(api.publish.begin, { slug, title: `Title of ${slug}`, files: page, ...extra })
  const done = await machine.as.action(api.publish.finish, { artifactId: begun.artifactId, version: begun.version })
  return { ...begun, ...done }
}
const settle = (t: T) => t.finishAllScheduledFunctions(vi.runAllTimers)
/** The machine's own timer, as it is before any test holds the clock: some of what the backend does takes real time, the making of a key above all. */
const realTimeout = setTimeout
/**
 * What a mutation schedules is scheduled only if the mutation is kept: the backend forgets it
 * when the mutation fails. The stand-in backend these tests run on starts a timer for it all the
 * same, and that timer has nothing to run and fails when it fires. So where a test means a
 * mutation to fail after it has scheduled something (a limit it reached is written down that
 * way), the timers it left are cleared, and with them only what the test has no more use for.
 */
const dropWhatAFailedCallScheduled = () => {
  // Clearing the timers also puts the stand-in clock back to where the test began, which no test means: the time is kept
  const now = Date.now()
  vi.clearAllTimers()
  vi.setSystemTime(now)
}
/** Lets what is due run, without moving the clock: what a limit allows comes back with time. */
const runWhatIsDue = async (t: T) => {
  await vi.advanceTimersByTimeAsync(0)
  await t.finishInProgressScheduledFunctions()
}
// A refusal's code, however deep it was raised: an action passes on a mutation's refusal with
// its data serialized, sometimes more than once
function refusalCode(e: unknown): string {
  let data: unknown = e instanceof ConvexError ? e.data : undefined
  for (let i = 0; i < 3 && typeof data === 'string'; i++) {
    try {
      data = JSON.parse(data)
    } catch {
      break
    }
  }
  if (data && typeof data === 'object' && 'code' in data) return String((data as { code: unknown }).code)
  const text = String((e as Error)?.message ?? e)
  return /"code":"([a-z_]+)"/.exec(text)?.[1] ?? /\\"code\\":\\"([a-z_]+)/.exec(text)?.[1] ?? `threw: ${text.slice(0, 100)}`
}
// Calls are made one at a time: a list of them is a list of things to do, not of things already begun
const code = async (p: Promise<unknown> | (() => Promise<unknown>)) =>
  (typeof p === 'function' ? p() : p).then(
    () => 'ok',
    (e) => refusalCode(e),
  )
/** Whether the backend takes a caller for anybody: it lists the person's pages for a browser or a machine it knows, and for nobody else. */
const alive = async (as: Pick<T, 'query'>) => (await code(as.query(api.artifacts.list, {}))) === 'ok'
const envelope = (id: string, over: Record<string, unknown> = {}) => ({
  v: 1,
  clientActionId: id,
  name: 'approve',
  payload: '{"n":1}',
  contentVersion: 1,
  ...over,
})
const SESSION = { harness: 'claude-code', id: 'sess-1' }
/** What a connector with that one conversation listening would be offered. */
const inbox = (m: { as: ReturnType<T['withIdentity']> }, listening = [SESSION], queues: string[] = []) => m.as.query(api.delivery.inbox, { listening, queues })
const stateOf = async (who: ReturnType<T['withIdentity']>, slug: string) => JSON.parse((await who.query(api.state.get, { slug })).json) as Record<string, any>
/** The first person's running totals. */
const totals = async (t: T) => {
  const [row] = await t.run((ctx) => ctx.db.query('tallies').collect())
  return { waiting: row?.waiting ?? 0, stagingCount: row?.stagingCount ?? 0, stagingBytes: row?.stagingBytes ?? 0 }
}
const PUSH = (name: string) => `https://fcm.googleapis.com/fcm/send/${name}`

/** What the site sends to the session routes: its own header, and the cookie the browser holds, if it holds one. */
const asSite = (cookie?: string): Record<string, string> => ({
  'content-type': 'application/json',
  'x-it-site': '1',
  'x-it-door': DOOR_KEY,
  ...(cookie ? { cookie } : {}),
})
const redeem = (t: T, code: string, headers = asSite()) => t.fetch('/session/redeem', { method: 'POST', body: JSON.stringify({ code }), headers })
const tokenFor = (t: T, cookie?: string) => t.fetch('/session/token', { method: 'POST', headers: asSite(cookie) })
/** A browser signing out: it names the session it holds, and sends the cookie it holds. */
const endOf = (t: T, held: { session: string; cookie?: string }) =>
  t.fetch('/session/end', { method: 'POST', body: JSON.stringify({ session: held.session }), headers: asSite(held.cookie) })
/** The cookie a reply sets first, as a browser would send it back: its name and its value. */
const cookieOf = (r: Response) => (r.headers.getSetCookie()[0] ?? '').split(';')[0]!
/** The name of the cookie a session is held in. */
const nameOf = (session: string) => `it_session_${session.replace(/[^A-Za-z0-9]/g, '_')}`
const claimsOf = (token: string) => JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString()) as Record<string, any>
/** The hash a code or a secret is kept as. */
const hashOf = async (text: string) => Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))).toString('hex')
/** A key a machine could enrol with: the public half, and the private half to prove it with. */
async function aKeyPair() {
  const pair = await generateKeyPair('ES256', { extractable: true })
  const jwk = await exportJWK(pair.publicKey)
  return { publicKey: { kty: 'EC' as const, crv: 'P-256' as const, x: jwk.x!, y: jwk.y! }, privateKey: pair.privateKey }
}
const aPublicKey = async () => (await aKeyPair()).publicKey
/** A backend as the service leaves it: the machine it runs on enrolled, which makes the one person. */
async function installed() {
  const t = backend()
  const made = await t.mutation(internal.bridge.enroll, { subject: 'owner', name: 'this machine', publicKey: KEY })
  if ('error' in made) throw new Error(made.error)
  return { t, machineId: made.machineId, machine: t.withIdentity({ issuer: SITE, subject: made.machineId, kind: 'machine' }) }
}
/** Pairs a browser with a code, as the site does: what the browser then holds, what it was told, and what it calls the backend as. */
async function pair(t: T, code: string) {
  const redeemed = await redeem(t, code)
  if (redeemed.status !== 200) throw new Error(`the code was refused: ${redeemed.status}`)
  const cookie = cookieOf(redeemed)
  const said = (await (await tokenFor(t, cookie)).json()) as { token: string; expiresIn: number; user: string; session: string; role: 'owner' | 'screen' }
  // Exactly what the token says, and nothing the test makes up
  const { iss, sub, kind, sid, role } = claimsOf(said.token)
  return { cookie, ...said, browser: t.withIdentity({ issuer: iss, subject: sub, kind, sid, role }) }
}

describe('who a caller is', () => {
  test('asked how it is, the backend answers anybody that it is well, and marks the answer as It’s own', async () => {
    const said = await backend().fetch('/health')
    expect([said.status, await said.json()]).toEqual([200, { ok: true, it: true }])
  })

  test('nobody who is neither a paired browser nor an enrolled machine can call anything', async () => {
    const t = backend()
    const calls: (() => Promise<unknown>)[] = [
      () => t.query(api.artifacts.list, {}),
      () => t.query(api.displays.list, {}),
      () => t.query(api.machines.list, {}),
      () => t.query(api.delivery.inbox, { listening: [] }),
      () => t.query(api.delivery.inboxPage, { listening: [], after: [] }),
      () => t.query(api.delivery.get, { id: 'x' }),
      () => t.query(api.state.get, { slug: 'x' }),
      () => t.query(api.notifications.list, { key: displayKey('a') }),
      () => t.query(api.account.exportNotifications, { owner: 'x', cursor: null }),
      () => t.mutation(api.sessions.inviteOwner, {}),
      () => t.mutation(api.sessions.inviteScreen, {}),
      () => t.mutation(api.sessions.inviteMachine, {}),
      () => t.mutation(api.displays.register, { key: displayKey('a'), userAgent: '' }),
      () => t.mutation(api.state.patch, { slug: 'x', patch: '{}' }),
      () => t.mutation(api.notifications.send, { text: 'hi' }),
      () => t.mutation(api.account.requestDeletion, { confirm: 'erase everything', user: 'x' }),
      () => t.mutation(api.account.exportStart, {}),
      () => t.action(api.publish.begin, { title: 'x', files: page }),
      () => t.action(api.mounts.ticket, { mountId: 'x' }),
      () => t.action(api.push.publicKey, {}),
    ]
    for (const c of calls) expect(await code(c)).toBe('unauthenticated')
  })

  test('a token from an issuer the backend does not know is nobody, and so is one of its own that names no machine and no session', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    expect(await alive(alice.browser)).toBe(true)
    const claims = { subject: alice.user, kind: 'browser', sid: alice.session, role: 'owner' }
    const stranger = t.withIdentity({ ...claims, issuer: 'https://evil.example' })
    expect(await code(stranger.query(api.artifacts.list, {}))).toBe('unauthenticated')
    for (const not of [{ kind: 'cli' }, { kind: undefined }, { sid: undefined }, { sid: 'no-such-session' }, { sid: alice.user }, { subject: 'somebody-else' }])
      expect(await code(t.withIdentity({ ...claims, issuer: SITE, ...not }).query(api.artifacts.list, {}))).toBe('unauthenticated')
    // The role is the session's own, whatever a token says: a screen is not made an owner by saying so
    const screen = await paired(t, 'alice', 'screen', 'alice-screen-key-001')
    const claiming = t.withIdentity({ issuer: SITE, subject: alice.user, kind: 'browser', sid: screen.session, role: 'owner' })
    expect(await code(claiming.query(api.machines.list, {}))).toBe('forbidden')
  })

  test('a revoked machine is nobody at once, whatever its token says', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    expect((await m.as.query(api.machines.me, {})).id).toBe(m.id)
    await alice.browser.mutation(api.machines.revoke, { machineId: m.id })
    expect(await code(m.as.query(api.machines.me, {}))).toBe('unauthenticated')
    expect(await code(m.as.action(api.publish.begin, { title: 'x', files: page }))).toBe('unauthenticated')
    expect(await t.query(internal.bridge.machine, { id: m.id })).toMatchObject({ revoked: true })
  })

  test('a person cannot do what only a machine may, and a machine cannot do what only a person may', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const p = await publish(m, 'plan')
    for (const c of [
      () => alice.browser.action(api.publish.begin, { title: 'x', files: page }),
      () => alice.browser.mutation(api.state.patch, { slug: 'plan', patch: '{}' }),
      () => alice.browser.query(api.delivery.inbox, { listening: [] }),
      () => alice.browser.query(api.delivery.inboxPage, { listening: [], after: [] }),
      () => alice.browser.query(api.delivery.get, { id: 'x' }),
      () => alice.browser.mutation(api.notifications.send, { text: 'hi' }),
      () => alice.browser.mutation(api.displays.show, { slug: 'plan' }),
    ])
      expect(await code(c)).toBe('forbidden')
    for (const c of [
      () => m.as.mutation(api.mounts.create, { artifactId: p.artifactId, displayKey: displayKey('alice') }),
      () => m.as.mutation(api.actions.submit, { artifactId: p.artifactId, displayKey: displayKey('alice'), envelope: envelope('click-0001') }),
      () => m.as.mutation(api.machines.revoke, { machineId: m.id }),
      () => m.as.mutation(api.account.requestDeletion, { confirm: 'erase everything', user: 'x' }),
      () => m.as.mutation(api.account.exportStart, {}),
      () => m.as.query(api.account.exportPage, { artifactId: p.artifactId }),
      () => m.as.query(api.machines.list, {}),
      () => m.as.mutation(api.state.storeSet, { artifactId: p.artifactId, key: 'k', value: '1' }),
      () => m.as.action(api.push.publicKey, {}),
    ])
      expect(await code(c)).toBe('forbidden')
  })
})

describe('pairing a browser', () => {
  const kept = (t: T) => t.run(async (ctx) => ({ invites: await ctx.db.query('invites').collect(), sessions: await ctx.db.query('sessions').collect() }))

  test('a code the machine asks for lets one browser in as the owner’s, with a cookie named for its session and a token that says which session it is', async () => {
    const { t, machine } = await installed()
    const invited = await machine.mutation(api.sessions.inviteOwner, {})
    expect(invited.code).toMatch(/^[a-z2-7]{20}$/)
    expect(invited.expiresAt - Date.now()).toBe(600_000)
    const redeemed = await redeem(t, invited.code)
    expect([redeemed.status, await redeemed.json(), redeemed.headers.get('cache-control')]).toEqual([200, { ok: true }, 'no-store'])
    expect(redeemed.headers.getSetCookie()).toEqual([
      expect.stringMatching(/^it_session_[A-Za-z0-9_]+=[A-Za-z0-9_-]{43}; HttpOnly; SameSite=Strict; Path=\/session; Max-Age=31536000$/),
    ])
    const cookie = cookieOf(redeemed)
    // The cookie's name says which session it is, and nothing of the secret it holds
    expect(cookie.split('=')[0]).toBe(nameOf((await kept(t)).sessions[0]!._id))
    // Neither the code nor the secret is kept anywhere: only a hash of each
    const records = JSON.stringify(await kept(t))
    expect([records.includes(invited.code), records.includes(cookie.split('=')[1]!)]).toEqual([false, false])
    const answered = await tokenFor(t, cookie)
    const said = (await answered.json()) as Record<string, string>
    expect([answered.status, answered.headers.get('cache-control'), Object.keys(said).sort()]).toEqual([
      200,
      'no-store',
      ['expiresIn', 'role', 'session', 'token', 'user'],
    ])
    const [user] = await t.run((ctx) => ctx.db.query('users').collect())
    expect(said).toMatchObject({ expiresIn: 300, role: 'owner', user: user!._id, session: (await kept(t)).sessions[0]!._id })
    // The token is the backend's own, for a browser and for nothing else, and good for five minutes
    const jwks = createLocalJWKSet(await (await t.fetch('/.well-known/jwks.json')).json())
    const { payload } = await jwtVerify(said.token!, jwks, { issuer: SITE, audience: 'it-browser' })
    expect(payload).toMatchObject({ sub: said.user, kind: 'browser', sid: said.session, role: 'owner' })
    expect(payload.exp! - payload.iat!).toBe(300)
    await expect(jwtVerify(said.token!, jwks, { issuer: SITE, audience: 'it-machine' })).rejects.toThrow()
    // With it the browser is the owner's, and may do what only the owner's may
    const { sub, kind, sid, role } = claimsOf(said.token!)
    const browser = t.withIdentity({ issuer: SITE, subject: sub, kind, sid, role })
    expect((await browser.query(api.machines.list, {})).map((m) => m.name)).toEqual(['this machine'])
    // The cookie is the same whatever a request says of how it came: the site is reached over plain http
    const again = await machine.mutation(api.sessions.inviteOwner, {})
    const overHttps = await redeem(t, again.code, { ...asSite(), 'x-forwarded-proto': 'https' })
    expect(overHttps.headers.get('set-cookie')).toMatch(/; Path=\/session; Max-Age=31536000$/)
  })

  test('a code is used once', async () => {
    const { t, machine } = await installed()
    const invited = await machine.mutation(api.sessions.inviteOwner, {})
    expect((await redeem(t, invited.code)).status).toBe(200)
    const again = await redeem(t, invited.code)
    expect([again.status, again.headers.get('set-cookie')]).toEqual([401, null])
    expect((await kept(t)).sessions.length).toBe(1)
  })

  test('a code is good for ten minutes and not a moment more, and its record goes at the next cleaning', async () => {
    const { t, machine } = await installed()
    const early = await machine.mutation(api.sessions.inviteOwner, {})
    await vi.advanceTimersByTimeAsync(599_000)
    const late = await machine.mutation(api.sessions.inviteOwner, {})
    expect((await pair(t, early.code)).role).toBe('owner')
    const unused = await machine.mutation(api.sessions.inviteOwner, {})
    void unused
    await vi.advanceTimersByTimeAsync(598_000)
    // Nine minutes and fifty-eight seconds old, and then ten minutes and a second
    expect((await redeem(t, late.code)).status).toBe(200)
    const last = await machine.mutation(api.sessions.inviteOwner, {})
    await vi.advanceTimersByTimeAsync(601_000)
    expect((await redeem(t, last.code)).status).toBe(401)
    expect((await kept(t)).sessions.length).toBe(2)
    await t.mutation(internal.retention.sweepRecords, {})
    expect((await kept(t)).invites).toEqual([])
  })

  test('a code stays good however many wrong codes are tried while it waits, and none of them is told to wait', async () => {
    const { t, machine } = await installed()
    const invited = await machine.mutation(api.sessions.inviteOwner, {})
    for (let i = 0; i < 25; i++) expect((await redeem(t, `not-the-code-${i}`)).status).toBe(401)
    expect([(await kept(t)).invites.map((i) => i.usedAt), (await kept(t)).sessions]).toEqual([[undefined], []])
    const redeemed = await redeem(t, invited.code)
    expect([redeemed.status, (await kept(t)).sessions.length]).toEqual([200, 1])
  })

  test('the session routes answer the site and nobody else, and take nothing that is not a code or a session’s secret', async () => {
    const { t, machine } = await installed()
    const invited = await machine.mutation(api.sessions.inviteOwner, {})
    // Without the site's own header nothing is done, and the code is not used
    const bare = await t.fetch('/session/redeem', { method: 'POST', body: JSON.stringify({ code: invited.code }) })
    expect([bare.status, bare.headers.get('set-cookie')]).toEqual([403, null])
    expect((await kept(t)).invites.map((i) => i.usedAt)).toEqual([undefined])
    // Nor is anything done with something that could not be a code
    for (const body of ['[]', '{}', 'not json', JSON.stringify({ code: 7 }), JSON.stringify({ code: 'x'.repeat(65) })])
      expect((await t.fetch('/session/redeem', { method: 'POST', body, headers: asSite() })).status).toBe(400)
    const { cookie } = await pair(t, invited.code)
    expect((await t.fetch('/session/token', { method: 'POST', headers: { cookie } })).status).toBe(403)
    expect((await t.fetch('/session/end', { method: 'POST', headers: { cookie } })).status).toBe(403)
    expect((await t.fetch('/session/token', { headers: asSite(cookie) })).status).toBe(404)
    // The session is as it was, and is found among whatever other cookies the browser sends
    expect((await tokenFor(t, `theme=dark; ${cookie}; other=1`)).status).toBe(200)
    // No cookie, something that is no secret, and a secret that is nobody's
    expect((await tokenFor(t)).status).toBe(401)
    expect((await tokenFor(t, `${cookie.split('=')[0]}=short`)).status).toBe(401)
    const nobodys = await tokenFor(t, `it_session_nobodys=${'A'.repeat(43)}`)
    // Refused, and no cookie is touched: it is no session this backend knows to be over
    expect([nobodys.status, nobodys.headers.getSetCookie()]).toEqual([401, []])
  })

  test('a browser that signs out is nobody at once: its token is refused on the next call, and its cookie earns no other', async () => {
    const { t, machine } = await installed()
    const laptop = await pair(t, (await machine.mutation(api.sessions.inviteOwner, {})).code)
    const other = await pair(t, (await machine.mutation(api.sessions.inviteOwner, {})).code)
    expect(await code(laptop.browser.query(api.artifacts.list, {}))).toBe('ok')
    const ended = await endOf(t, laptop)
    expect([ended.status, await ended.json(), ended.headers.getSetCookie()]).toEqual([
      200,
      { ok: true },
      [`${nameOf(laptop.session)}=; HttpOnly; SameSite=Strict; Path=/session; Max-Age=0`],
    ])
    // The token it was given has minutes left to run, and is refused all the same
    expect(claimsOf(laptop.token).exp * 1000).toBeGreaterThan(Date.now() + 200_000)
    expect(await code(laptop.browser.query(api.artifacts.list, {}))).toBe('unauthenticated')
    expect(await code(laptop.browser.mutation(api.displays.register, { key: displayKey('laptop'), userAgent: 'x' }))).toBe('unauthenticated')
    expect((await tokenFor(t, laptop.cookie)).status).toBe(401)
    // Signing out twice, or with no cookie to sign out with, finds nothing to end and says so
    expect((await endOf(t, laptop)).status).toBe(401)
    expect((await endOf(t, { session: laptop.session })).status).toBe(401)
    // And it was one browser that signed out, not the person
    expect(await code(other.browser.query(api.artifacts.list, {}))).toBe('ok')
    expect((await tokenFor(t, other.cookie)).status).toBe(200)
  })

  test('a browser that is paired again gives up the session it had, and one that tries a wrong code keeps it', async () => {
    const { t, machine } = await installed()
    const first = await pair(t, (await machine.mutation(api.sessions.inviteOwner, {})).code)
    // `it site` is run again, and the same browser, still holding its cookie, redeems the new code
    const next = await machine.mutation(api.sessions.inviteOwner, {})
    const again = await redeem(t, next.code, asSite(first.cookie))
    expect(again.status).toBe(200)
    expect(cookieOf(again)).not.toBe(first.cookie)
    expect(await alive(first.browser)).toBe(false)
    expect((await tokenFor(t, first.cookie)).status).toBe(401)
    expect((await tokenFor(t, cookieOf(again))).status).toBe(200)
    expect((await kept(t)).sessions.map((x) => x.endedAt !== undefined)).toEqual([true, false])
    // A code that is refused begins nothing, and ends nothing
    expect((await redeem(t, next.code, asSite(cookieOf(again)))).status).toBe(401)
    expect((await tokenFor(t, cookieOf(again))).status).toBe(200)
  })

  test('a cookie of the family that is no session’s does not hide the real one, wherever it comes in what the browser sends', async () => {
    const { t, machine } = await installed()
    const laptop = await pair(t, (await machine.mutation(api.sessions.inviteOwner, {})).code)
    // Cookies of the family that are no session's, sent beside the real one and ahead of it
    const bogus = (n: number) => `it_session_bogus${n}=${String(n).repeat(43).slice(0, 43)}`
    const planted = `${bogus(1)}; ${bogus(2)}; it_session_misshapen=not-shaped-like-one; ${laptop.cookie}; ${bogus(3)}`
    const answered = await tokenFor(t, planted)
    expect([answered.status, ((await answered.json()) as { session: string }).session]).toEqual([200, laptop.session])
    // A hundred and fifty of them ahead of the real one change nothing
    const many = Array.from({ length: 150 }, (_, i) => `it_session_bogus${i}=${String(i).padStart(43, 'x')}`).join('; ')
    expect((await tokenFor(t, `${many}; ${laptop.cookie}`)).status).toBe(200)
    // With only such values, the answer is what any browser that is not paired is given, and no session begins or ends
    const only = await tokenFor(t, `${bogus(1)}; ${bogus(2)}`)
    expect([only.status, await only.json()]).toEqual([401, { error: 'This browser is not paired.' }])
    expect((await endOf(t, { session: laptop.session, cookie: `${bogus(1)}; ${bogus(2)}` })).status).toBe(401)
    expect((await kept(t)).sessions.map((x) => x.endedAt)).toEqual([undefined])
    // Signing out ends the real one, whatever was sent ahead of it
    expect((await endOf(t, { session: laptop.session, cookie: planted })).status).toBe(200)
    expect(await alive(laptop.browser)).toBe(false)
    // And pairing again ends the session the browser really held, whatever else it sent
    const next = await pair(t, (await machine.mutation(api.sessions.inviteOwner, {})).code)
    const again = await redeem(t, (await machine.mutation(api.sessions.inviteOwner, {})).code, asSite(`${bogus(1)}; ${next.cookie}`))
    expect(again.status).toBe(200)
    expect(await alive(next.browser)).toBe(false)
    expect((await tokenFor(t, cookieOf(again))).status).toBe(200)
  })

  test('a session’s secret counts only in the cookie named for that session, and under any other name is nobody’s', async () => {
    const { t, machine } = await installed()
    const laptop = await pair(t, (await machine.mutation(api.sessions.inviteOwner, {})).code)
    const other = await pair(t, (await machine.mutation(api.sessions.inviteOwner, {})).code)
    const secret = laptop.cookie.split('=')[1]!
    // Under a name of the family that is no session's, under another session's name, and under the name no session's cookie has
    for (const name of ['it_session_another', nameOf(other.session), 'it_session', 'session'])
      expect([name, (await tokenFor(t, `${name}=${secret}`)).status]).toEqual([name, 401])
    expect((await endOf(t, { session: laptop.session, cookie: `it_session_another=${secret}` })).status).toBe(401)
    expect((await tokenFor(t, laptop.cookie)).status).toBe(200)
  })

  test('what is looked at of what a browser presents is bounded: only what is shaped like a session’s secret, and only so many', async () => {
    const { t, machine } = await installed()
    const laptop = await pair(t, (await machine.mutation(api.sessions.inviteOwner, {})).code)
    const hashed = vi.spyOn(crypto.subtle, 'digest')
    try {
      // Nothing that is not shaped like a secret is hashed or looked up, whatever name it comes under
      const misshapen = ['short', 'A'.repeat(42), 'A'.repeat(44), `${'A'.repeat(42)}!`].map((value, i) => `it_session_misshapen${i}=${value}`)
      expect((await tokenFor(t, misshapen.join('; '))).status).toBe(401)
      expect(hashed).toHaveBeenCalledTimes(0)
      // Of well-shaped ones, two hundred are looked at and no more: a session's own cookie behind them is not reached
      const filler = (n: number) => Array.from({ length: n }, (_, i) => `it_session_filler${i}=${String(i).padStart(43, 'x')}`).join('; ')
      expect((await tokenFor(t, `${filler(250)}; ${laptop.cookie}`)).status).toBe(401)
      expect(hashed).toHaveBeenCalledTimes(200)
      expect((await tokenFor(t, `${filler(199)}; ${laptop.cookie}`)).status).toBe(200)
    } finally {
      hashed.mockRestore()
    }
  })

  test('a session is noted as seen once an hour and no oftener, and a browser may ask for a token only so often', async () => {
    const { t, machine } = await installed()
    const laptop = await pair(t, (await machine.mutation(api.sessions.inviteOwner, {})).code)
    const other = await pair(t, (await machine.mutation(api.sessions.inviteOwner, {})).code)
    const seen = async () => (await kept(t)).sessions.find((x) => x._id === laptop.session)!.lastSeenAt
    const first = await seen()
    for (let i = 0; i < 11; i++) {
      await vi.advanceTimersByTimeAsync(300_000)
      await tokenFor(t, laptop.cookie)
      expect(await seen()).toBe(first)
    }
    await vi.advanceTimersByTimeAsync(300_000)
    await tokenFor(t, laptop.cookie)
    expect(await seen()).toBe(first + 3_600_000)
    // Thirty at once, and then it is told to wait
    await vi.advanceTimersByTimeAsync(60_000)
    const asked = []
    for (let i = 0; i < 40; i++) asked.push((await tokenFor(t, laptop.cookie)).status)
    expect([asked.filter((x) => x === 200).length, asked.slice(30).includes(200), asked.slice(30).includes(401)]).toEqual([30, false, false])
    const [name, secret] = laptop.cookie.split('=') as [string, string]
    expect(await code(t.mutation(internal.sessions._present, { presented: [{ name, hash: await hashOf(secret) }] }))).toBe('rate_limited')
    // One browser asking too often takes nothing from another
    expect((await tokenFor(t, other.cookie)).status).toBe(200)
  })

  test('a session that ended is kept a day, and one that nothing asked with for a year is ended and cleaned away', async () => {
    const { t, machine } = await installed()
    const laptop = await pair(t, (await machine.mutation(api.sessions.inviteOwner, {})).code)
    const other = await pair(t, (await machine.mutation(api.sessions.inviteOwner, {})).code)
    const there = async () => (await kept(t)).sessions.map((x) => x._id)
    await endOf(t, laptop)
    await vi.advanceTimersByTimeAsync(23 * 3_600_000)
    await t.mutation(internal.retention.sweepRecords, {})
    expect(await there()).toEqual([laptop.session, other.session])
    await vi.advanceTimersByTimeAsync(2 * 3_600_000)
    await t.mutation(internal.retention.sweepRecords, {})
    expect(await there()).toEqual([other.session])
    // A browser keeps its cookie for a year from when it was last given it, which this one was when it was paired
    await vi.advanceTimersByTimeAsync(364 * 86_400_000)
    await t.mutation(internal.retention.sweepRecords, {})
    expect(await there()).toEqual([other.session])
    await vi.advanceTimersByTimeAsync(2 * 86_400_000)
    await t.mutation(internal.retention.sweepRecords, {})
    expect(await there()).toEqual([])
    expect(await alive(other.browser)).toBe(false)
  })

  test('the owner’s browser asks for a screen’s code, and the browser that redeems it is a screen', async () => {
    const { t, machine } = await installed()
    const owner = await pair(t, (await machine.mutation(api.sessions.inviteOwner, {})).code)
    const invited = await owner.browser.mutation(api.sessions.inviteScreen, {})
    const screen = await pair(t, invited.code)
    expect([screen.role, claimsOf(screen.token).role, screen.user]).toEqual(['screen', 'screen', owner.user])
    expect(await code(screen.browser.query(api.artifacts.list, {}))).toBe('ok')
    expect(await code(screen.browser.query(api.machines.list, {}))).toBe('forbidden')
  })

  test('a screen’s code opened in the owner’s own browser is refused there and left for the screen it was made for', async () => {
    const { t, machine } = await installed()
    const owner = await pair(t, (await machine.mutation(api.sessions.inviteOwner, {})).code)
    const invited = await owner.browser.mutation(api.sessions.inviteScreen, {})
    const screensCode = async () => (await kept(t)).invites.filter((i) => i.role === 'screen').map((i) => i.usedAt !== undefined)
    // The owner opens the address where they are, to see it work
    const here = await redeem(t, invited.code, asSite(owner.cookie))
    expect([here.status, ((await here.json()) as { code: string }).code, here.headers.getSetCookie()]).toEqual([409, 'already_owner', []])
    // Found as the owner's among whatever other cookies of the family are sent, ahead of it
    const planted = await redeem(t, invited.code, asSite(`it_session_planted=${'1'.repeat(43)}; ${owner.cookie}`))
    expect(planted.status).toBe(409)
    // Their browser is the owner's as it was. The code is not used, and no session began
    expect(((await (await tokenFor(t, owner.cookie)).json()) as { role: string; session: string }).role).toBe('owner')
    expect(await code(owner.browser.query(api.machines.list, {}))).toBe('ok')
    expect([await screensCode(), (await kept(t)).sessions.length]).toEqual([[false], 1])
    // The screen it was made for redeems it
    const screen = await pair(t, invited.code)
    expect([screen.role, await screensCode()]).toEqual(['screen', [true]])
    // Used, it is refused in the owner's browser as it is anywhere
    expect((await redeem(t, invited.code, asSite(owner.cookie))).status).toBe(401)
    expect((await tokenFor(t, owner.cookie)).status).toBe(200)
    // A wrong code there is refused, as anywhere
    expect((await redeem(t, 'not-the-code', asSite(owner.cookie))).status).toBe(401)
  })

  test('a screen’s code is redeemed by a browser whose session as the owner’s is over, and by another screen’s browser, which stays a screen', async () => {
    const { t, machine } = await installed()
    const owner = await pair(t, (await machine.mutation(api.sessions.inviteOwner, {})).code)
    const stays = await pair(t, (await machine.mutation(api.sessions.inviteOwner, {})).code)
    const first = await stays.browser.mutation(api.sessions.inviteScreen, {})
    const second = await stays.browser.mutation(api.sessions.inviteScreen, {})
    // Signed out, the browser still sends the cookie it held: it is nobody's, and the code makes it a screen
    expect((await endOf(t, owner)).status).toBe(200)
    const signedOut = await redeem(t, first.code, asSite(owner.cookie))
    expect(signedOut.status).toBe(200)
    const screen = (await (await tokenFor(t, cookieOf(signedOut))).json()) as { role: string; session: string }
    expect(screen.role).toBe('screen')
    // A screen that redeems another screen's code holds the new session, and the one it had is over
    const again = await redeem(t, second.code, asSite(cookieOf(signedOut)))
    expect(again.status).toBe(200)
    expect(((await (await tokenFor(t, cookieOf(again))).json()) as { role: string }).role).toBe('screen')
    expect((await tokenFor(t, cookieOf(signedOut))).status).toBe(401)
  })

  test('an owner’s code redeemed by a screen’s browser makes that browser the owner’s', async () => {
    const { t, machine } = await installed()
    const owner = await pair(t, (await machine.mutation(api.sessions.inviteOwner, {})).code)
    const screen = await pair(t, (await owner.browser.mutation(api.sessions.inviteScreen, {})).code)
    const promoted = await redeem(t, (await machine.mutation(api.sessions.inviteOwner, {})).code, asSite(screen.cookie))
    expect(promoted.status).toBe(200)
    expect(((await (await tokenFor(t, cookieOf(promoted))).json()) as { role: string }).role).toBe('owner')
    // The session it had as a screen ended as the new one began
    expect(await alive(screen.browser)).toBe(false)
    expect(await code(owner.browser.query(api.machines.list, {}))).toBe('ok')
  })

  test('each kind of code is asked for only by who may, only so often, and is good only for what it was made for', async () => {
    const { t, machine } = await installed()
    const owner = await pair(t, (await machine.mutation(api.sessions.inviteOwner, {})).code)
    const screen = await pair(t, (await owner.browser.mutation(api.sessions.inviteScreen, {})).code)
    // The owner's code comes from the machine itself, and a screen's from the owner's browser
    expect(await code(owner.browser.mutation(api.sessions.inviteOwner, {}))).toBe('forbidden')
    expect(await code(machine.mutation(api.sessions.inviteScreen, {}))).toBe('forbidden')
    for (const ask of [api.sessions.inviteOwner, api.sessions.inviteScreen, api.sessions.inviteMachine])
      expect(await code(screen.browser.mutation(ask, {}))).toBe('forbidden')
    // A machine's code pairs no browser, and a browser's enrols no machine
    const forMachine = await owner.browser.mutation(api.sessions.inviteMachine, {})
    expect((await redeem(t, forMachine.code)).status).toBe(401)
    const forBrowser = await machine.mutation(api.sessions.inviteOwner, {})
    const enrolled = await t.fetch('/bridge/enroll', {
      method: 'POST',
      body: JSON.stringify({ code: forBrowser.code, publicKey: await aPublicKey(), name: 'x' }),
    })
    expect(enrolled.status).toBe(401)
    expect((await t.run((ctx) => ctx.db.query('machines').collect())).length).toBe(1)
    // Ten codes a minute for one person, whoever asks
    const asked = []
    for (let i = 0; i < 8; i++) asked.push(await code(machine.mutation(api.sessions.inviteMachine, {})))
    expect([asked.filter((x) => x === 'ok').length, asked.at(-1)]).toEqual([6, 'rate_limited'])
  })
})

describe('what a paired screen may do, and what it may not', () => {
  const key = 'alice-screen-key-001'
  async function household() {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const p = await publish(m, 'plan', { session: SESSION, state: '{"a":1}' })
    const screen = await paired(t, 'alice', 'screen', key, 'Mozilla/5.0 (iPad) Safari/605')
    return { t, alice, m, p, screen, s: screen.browser }
  }

  test('a screen shows pages and answers them, is a display that names itself, takes and answers notifications, and signs itself out', async () => {
    const { m, p, screen, s } = await household()
    expect(await alive(s)).toBe(true)
    expect((await s.query(api.artifacts.list, {})).map((a) => a.slug)).toEqual(['plan'])
    expect((await s.query(api.artifacts.get, { slug: 'plan' })).version).toBe(1)
    expect(await stateOf(s, 'plan')).toEqual({ a: 1 })
    const mount = await s.mutation(api.mounts.create, { artifactId: p.artifactId, displayKey: key })
    expect(claimsOf((await s.action(api.mounts.ticket, { mountId: mount.mountId })).ticket).d).toBe(screen.display.id)
    const { actionId } = await s.mutation(api.actions.submit, { artifactId: p.artifactId, displayKey: key, envelope: envelope('click-0001') })
    expect((await inbox(m)).map((c) => c.id)).toEqual([actionId])
    expect((await s.query(api.actions.forArtifact, { slug: 'plan' })).map((x) => x.id)).toEqual([actionId])
    await s.mutation(api.state.storeSet, { artifactId: p.artifactId, key: 'draft', value: '"kept"' })
    // It is a display, and says what it is called
    expect((await s.query(api.displays.mine, { key }))?.id).toBe(screen.display.id)
    expect((await s.mutation(api.displays.heartbeat, { key })).now).toBe(Date.now())
    expect(await s.query(api.displays.wasForgotten, { key })).toBe(false)
    await s.mutation(api.displays.rename, { displayId: screen.display.id, name: 'Kitchen' })
    // It is sent notifications, and answers them
    expect(await s.action(api.push.publicKey, {})).toBe('the-key-a-browser-subscribes-with')
    await s.mutation(api.push.subscribe, { key, endpoint: PUSH('kitchen'), p256dh: 'p', auth: 'a' })
    const note = await m.as.mutation(api.notifications.send, { text: 'Deploy?', slug: 'plan', display: 'kitchen', buttons: [{ label: 'Yes', action: 'yes' }] })
    expect((await s.query(api.notifications.list, { key })).map((n) => n.id)).toEqual([note.id])
    await s.mutation(api.notifications.seen, { key, ids: [note.id] })
    expect((await s.mutation(api.notifications.answer, { id: note.id, action: 'yes', displayKey: key })).actionId).toBeTruthy()
    await s.mutation(api.notifications.dismiss, { key, ids: [note.id] })
    await s.mutation(api.push.unsubscribe, { key })
    // And it signs itself out
    expect((await s.action(api.displays.signOutToken, { key })).display).toBe(screen.display.id)
    const { job } = await s.mutation(api.displays.signOut, { key })
    expect(await s.query(api.displays.signOutConfirmed, { job })).toBe(false)
  })

  test('a screen that registers where there are as many displays as there may be makes room only by letting go of a display of its own', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    await vi.advanceTimersByTimeAsync(7000)
    const screen = await paired(t, 'alice', 'screen', key)
    for (let i = 3; i <= QUOTA.displays; i++) {
      await vi.advanceTimersByTimeAsync(7000)
      await alice.browser.mutation(api.displays.register, { key: `alice-extra-key-${String(i).padStart(4, '0')}`, userAgent: 'x' })
    }
    // None of them has been open for ten minutes, and nobody named any or turned notifications on for it: each is one that would be let go
    await vi.advanceTimersByTimeAsync(11 * 60_000)
    const displays = async () => (await alice.browser.query(api.displays.list, {})).map((d) => d.id)
    const before = await displays()
    expect(before.length).toBe(QUOTA.displays)
    // A screen with no display of its own has none to let go, and is refused as it would be were every display in use
    const another = await browserOf(t, 'alice', 'screen')
    const refused = await another.browser.mutation(api.displays.register, { key: 'alice-screen-key-002', userAgent: 'x' }).then(
      () => null,
      (e) => e,
    )
    expect(refusalCode(refused)).toBe('limit')
    // And is told what can be done, which is the owner's to do
    expect(String(refused)).toContain(
      `It has ${QUOTA.displays} displays, the most it keeps. Ask the person whose It this is to forget a display they no longer use, under Displays, and then try again.`,
    )
    await settle(t)
    expect(await displays()).toEqual(before)
    expect(content.calls.filter((c) => c.op === 'revoke')).toEqual([])
    // One that has a display lets go of that one, though the owner's own has gone longer unopened
    expect(await code(screen.browser.mutation(api.displays.register, { key: 'alice-screen-key-003', userAgent: 'x' }))).toBe('ok')
    await settle(t)
    const after = await displays()
    expect([after.length, after.includes(alice.display.id), after.includes(screen.display.id)]).toEqual([QUOTA.displays, true, false])
    expect(content.calls.filter((c) => c.op === 'revoke').map((c) => c.body.displayId)).toEqual([screen.display.id])
  })

  test('a screen is refused whatever changes what the person has, or says what else they have, and nothing comes of its asking', async () => {
    const { t, alice, m, p, screen, s } = await household()
    const before = await t.run(async (ctx) =>
      JSON.stringify([
        await ctx.db.query('users').collect(),
        await ctx.db.query('displays').collect(),
        await ctx.db.query('machines').collect(),
        await ctx.db.query('artifacts').collect(),
        await ctx.db.query('sessions').collect(),
        await ctx.db.query('invites').collect(),
      ]),
    )
    const refused: (() => Promise<unknown>)[] = [
      () => s.query(api.displays.list, {}),
      () => s.mutation(api.displays.forget, { displayId: alice.display.id }),
      () => s.mutation(api.displays.forget, { displayId: screen.display.id }),
      () => s.query(api.machines.list, {}),
      () => s.mutation(api.machines.revoke, { machineId: m.id }),
      () => s.mutation(api.machines.rename, { machineId: m.id, name: 'mine' }),
      () => s.mutation(api.machines.toggle, { machineId: m.id, harness: 'codex', on: true }),
      () => s.mutation(api.machines.wake, { machineId: m.id, harness: 'claude-code', on: true }),
      () => s.mutation(api.artifacts.remove, { slug: 'plan' }),
      () => s.mutation(api.artifacts.organize, { artifactId: p.artifactId, pinned: true }),
      () => s.mutation(api.artifacts.rollback, { slug: 'plan', version: 1 }),
      () => s.mutation(api.account.exportStart, {}),
      () => s.query(api.account.exportMachines, { owner: alice.user, cursor: null }),
      () => s.query(api.account.exportPage, { artifactId: p.artifactId }),
      () => s.query(api.account.exportActions, { artifactId: p.artifactId, cursor: null }),
      () => s.query(api.account.exportNotifications, { owner: alice.user, cursor: null }),
      () => s.mutation(api.account.requestDeletion, { confirm: 'erase everything', user: alice.user }),
      () => s.mutation(api.sessions.inviteOwner, {}),
      () => s.mutation(api.sessions.inviteScreen, {}),
      () => s.mutation(api.sessions.inviteMachine, {}),
      // And, like any browser, what only a machine may do
      () => s.action(api.publish.begin, { title: 'x', files: page }),
      () => s.mutation(api.state.patch, { slug: 'plan', patch: '{}' }),
      () => s.mutation(api.notifications.send, { text: 'hi' }),
      () => s.mutation(api.displays.show, { slug: 'plan' }),
      () => s.query(api.delivery.inbox, { listening: [] }),
      () => s.query(api.machines.me, {}),
    ]
    for (const c of refused) expect(await code(c)).toBe('forbidden')
    // Another display is, to a screen, no display to name
    expect(await code(s.mutation(api.displays.rename, { displayId: alice.display.id, name: 'Mine now' }))).toBe('not_found')
    expect(
      await t.run(async (ctx) =>
        JSON.stringify([
          await ctx.db.query('users').collect(),
          await ctx.db.query('displays').collect(),
          await ctx.db.query('machines').collect(),
          await ctx.db.query('artifacts').collect(),
          await ctx.db.query('sessions').collect(),
          await ctx.db.query('invites').collect(),
        ]),
      ),
    ).toBe(before)
    // Every one of the person's own is the owner's browser's to do
    const o = alice.browser
    for (const c of [
      () => o.query(api.displays.list, {}),
      () => o.mutation(api.displays.rename, { displayId: screen.display.id, name: 'Kitchen' }),
      () => o.query(api.machines.list, {}),
      () => o.mutation(api.machines.rename, { machineId: m.id, name: 'laptop' }),
      () => o.mutation(api.artifacts.organize, { artifactId: p.artifactId, pinned: true }),
      () => o.mutation(api.artifacts.rollback, { slug: 'plan', version: 1 }),
      () => o.mutation(api.account.exportStart, {}),
      () => o.mutation(api.sessions.inviteScreen, {}),
      () => o.mutation(api.displays.forget, { displayId: screen.display.id }),
      () => o.mutation(api.artifacts.remove, { slug: 'plan' }),
    ])
      expect(await code(c)).toBe('ok')
  })

  test('what a screen puts away or has seen of a notification sent to every display goes from its own tray, and stays new in the owner’s and is still pushed', async () => {
    const { t, alice, m, s } = await household()
    const other = await paired(t, 'alice', 'screen', 'alice-screen-key-002')
    const laptop = { key: displayKey('alice') }
    const wall = { key: 'alice-screen-key-002' }
    const trays = async () =>
      Promise.all(
        [alice.browser.query(api.notifications.list, laptop), s.query(api.notifications.list, { key }), other.browser.query(api.notifications.list, wall)].map(
          async (l) => (await l).map((n) => [n.text, n.seen]),
        ),
      )
    await alice.browser.mutation(api.push.subscribe, { ...laptop, endpoint: PUSH('alive'), p256dh: 'p', auth: 'a' })
    const { id } = await m.as.mutation(api.notifications.send, { text: 'Dinner is at eight', everywhere: true })
    // The guest opens the tray, and the owner's bell still counts it
    await s.mutation(api.notifications.seen, { key, ids: [id] })
    expect(await trays()).toEqual([[['Dinner is at eight', false]], [['Dinner is at eight', true]], [['Dinner is at eight', false]]])
    // And presses Clear all
    await s.mutation(api.notifications.dismiss, { key, ids: [id] })
    expect(await trays()).toEqual([[['Dinner is at eight', false]], [], [['Dinner is at eight', false]]])
    // The owner, whose browser has closed since, has it pushed as one that nobody of theirs has seen
    await vi.advanceTimersByTimeAsync(200_000)
    await t.finishInProgressScheduledFunctions()
    expect(sender.asked.map((a) => a.subscription.endpoint)).toEqual([PUSH('alive')])
    // What the owner has seen or puts away is seen and put away on every screen, as before
    await alice.browser.mutation(api.notifications.seen, { ...laptop, ids: [id] })
    expect(await trays()).toEqual([[['Dinner is at eight', true]], [], [['Dinner is at eight', true]]])
    await alice.browser.mutation(api.notifications.dismiss, { ...laptop, ids: [id] })
    expect(await trays()).toEqual([[], [], []])
  })

  test('opening the notifications sees what goes by itself, and leaves one that waits for the person new on every display until it is put away or answered', async () => {
    const { t, alice, m, s } = await household()
    const laptop = { key: displayKey('alice') }
    const trays = async () =>
      Promise.all(
        [alice.browser.query(api.notifications.list, laptop), s.query(api.notifications.list, { key })].map(async (l) =>
          Object.fromEntries((await l).map((n) => [n.text, n.seen])),
        ),
      )
    await alice.browser.mutation(api.push.subscribe, { ...laptop, endpoint: PUSH('laptop'), p256dh: 'p', auth: 'a' })
    const send = (text: string, more = {}) => m.as.mutation(api.notifications.send, { text, everywhere: true, ...more })
    const goes = await send('Dinner is at eight')
    const stays = await send('Bring a coat', { sticky: true })
    const asks = await send('Ship it?', { slug: 'plan', buttons: [{ label: 'Yes', action: 'yes' }] })
    const ids = [goes.id, stays.id, asks.id]
    // On a paired screen it is so of that screen alone
    await s.mutation(api.notifications.seen, { key, ids, opened: true })
    expect(await trays()).toEqual([
      { 'Dinner is at eight': false, 'Bring a coat': false, 'Ship it?': false },
      { 'Dinner is at eight': true, 'Bring a coat': false, 'Ship it?': false },
    ])
    await alice.browser.mutation(api.notifications.seen, { ...laptop, ids, opened: true })
    const read = { 'Dinner is at eight': true, 'Bring a coat': false, 'Ship it?': false }
    expect(await trays()).toEqual([read, read])
    // They have been read all the same, and are not pushed once the browser has closed
    await vi.advanceTimersByTimeAsync(200_000)
    await t.finishInProgressScheduledFunctions()
    expect(sender.asked).toEqual([])
    // Put away on one, or answered, it is new on none
    await alice.browser.mutation(api.notifications.seen, { ...laptop, ids: [stays.id] })
    await alice.browser.mutation(api.notifications.answer, { id: asks.id, action: 'yes', displayKey: laptop.key })
    // Answered otherwise from the other, which was out of reach meanwhile: told which answer stands
    const { stands, actionId } = (await s.mutation(api.notifications.answer, { id: asks.id, action: 'no', displayKey: key })) as Record<string, unknown>
    expect([actionId, stands]).toEqual([null, { action: 'yes', label: 'Yes' }])
    const done = { 'Dinner is at eight': true, 'Bring a coat': true, 'Ship it?': true }
    expect(await trays()).toEqual([done, done])
  })

  test('a notification that every display it went to has put away by itself has ended, and is pushed to none of them', async () => {
    const { t, alice, m, s } = await household()
    await alice.browser.mutation(api.displays.allowAgents, { displayId: alice.display.id, allowed: false })
    await s.mutation(api.push.subscribe, { key, endpoint: PUSH('kitchen'), p256dh: 'p', auth: 'a' })
    const { id } = await m.as.mutation(api.notifications.send, { text: 'Dinner is at eight', everywhere: true })
    await s.mutation(api.notifications.dismiss, { key, ids: [id] })
    expect((await t.run((ctx) => ctx.db.get(id)))?.dismissedAt).toBe(Date.now())
    await vi.advanceTimersByTimeAsync(200_000)
    await t.finishInProgressScheduledFunctions()
    expect(sender.asked).toEqual([])
  })

  test('a screen that has seen a notification is not pushed it, where the owner still is', async () => {
    const { t, alice, m, s } = await household()
    await alice.browser.mutation(api.push.subscribe, { key: displayKey('alice'), endpoint: PUSH('laptop'), p256dh: 'p', auth: 'a' })
    await s.mutation(api.push.subscribe, { key, endpoint: PUSH('kitchen'), p256dh: 'p', auth: 'a' })
    const { id } = await m.as.mutation(api.notifications.send, { text: 'Dinner is at eight', everywhere: true })
    await s.mutation(api.notifications.seen, { key, ids: [id] })
    await vi.advanceTimersByTimeAsync(200_000)
    await t.finishInProgressScheduledFunctions()
    expect(sender.asked.map((a) => a.subscription.endpoint)).toEqual([PUSH('laptop')])
  })

  test('a screen is only ever the display it registered itself: naming another display’s key gets it nowhere', async () => {
    const { t, alice, m, p, screen, s } = await household()
    const theirs = displayKey('alice')
    const note = await m.as.mutation(api.notifications.send, {
      text: 'For the laptop',
      slug: 'plan',
      display: 'chrome on linux',
      buttons: [{ label: 'Yes', action: 'yes' }],
    })
    expect(await s.query(api.displays.mine, { key: theirs })).toBeNull()
    for (const c of [
      () => s.mutation(api.displays.heartbeat, { key: theirs }),
      () => s.mutation(api.displays.signOut, { key: theirs }),
      () => s.action(api.displays.signOutToken, { key: theirs }),
      () => s.mutation(api.mounts.create, { artifactId: p.artifactId, displayKey: theirs }),
      () => s.mutation(api.push.subscribe, { key: theirs, endpoint: PUSH('x'), p256dh: 'p', auth: 'a' }),
      () => s.mutation(api.push.unsubscribe, { key: theirs }),
      () => s.mutation(api.notifications.seen, { key: theirs, ids: [note.id] }),
      () => s.mutation(api.notifications.dismiss, { key: theirs, ids: [note.id] }),
      () => s.mutation(api.notifications.answer, { id: note.id, action: 'yes', displayKey: theirs }),
    ])
      expect(await code(c)).toBe('not_found')
    // What is addressed to the laptop alone is in the screen's tray under neither key, and is not the screen's to answer
    expect(await s.query(api.notifications.list, { key: theirs })).toEqual([])
    expect(await s.query(api.notifications.list, { key })).toEqual([])
    expect(await code(s.mutation(api.notifications.dismiss, { key, ids: [note.id] }))).toBe('not_found')
    expect(await code(s.mutation(api.notifications.answer, { id: note.id, action: 'yes', displayKey: key }))).toBe('not_found')
    // Nor is it given the ticket of a showing on the laptop, though it has come by the showing's id
    const onLaptop = await alice.browser.mutation(api.mounts.create, { artifactId: p.artifactId, displayKey: theirs })
    expect(await code(s.action(api.mounts.ticket, { mountId: onLaptop.mountId }))).toBe('conflict')
    expect((await alice.browser.action(api.mounts.ticket, { mountId: onLaptop.mountId })).ticket).toBeTruthy()
    expect((await alice.browser.query(api.notifications.list, { key: theirs })).map((n) => [n.id, n.seen])).toEqual([[note.id, false]])
    // A click it sends under that key is still a click of the person's, noted against no display
    const { actionId } = await s.mutation(api.actions.submit, { artifactId: p.artifactId, displayKey: theirs, envelope: envelope('click-0001') })
    expect((await t.run((ctx) => ctx.db.get(actionId)))?.displayId).toBeUndefined()
    // The owner's browser speaks for any display the person has
    expect((await alice.browser.query(api.displays.mine, { key }))?.id).toBe(screen.display.id)
    expect((await alice.browser.mutation(api.displays.heartbeat, { key })).now).toBe(Date.now())
  })
})

describe('several clicks sent in one call, as a tab closes', () => {
  test('are taken in the order they are given, each as its own function takes it, and one refused for good leaves nothing and stops none', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const bob = await person(t, 'bob')
    const am = await machineOf(t, 'alice')
    const p = await publish(am, 'plan', { session: SESSION })
    const { until: replayUntil } = await alice.browser.mutation(api.actions.replayGrant, {})
    const all = { displayKey: displayKey('alice'), replayUntil, artifactId: p.artifactId }
    const calls = [
      { kind: 'submit' as const, args: { ...all, envelope: envelope('click-0001') } },
      { kind: 'submit' as const, args: { ...all, envelope: { ...envelope('click-0002'), name: 'message', payload: '{' } } },
      { kind: 'message' as const, args: { ...all, clientActionId: 'typed-0003', text: 'And this' } },
      { kind: 'submit' as const, args: { ...all, envelope: envelope('click-0004') } },
    ]
    const said = await alice.browser.mutation(api.actions.together, { calls })
    expect(said.map((x) => x !== null)).toEqual([true, false, true, true])
    const has = () => t.run(async (ctx) => (await ctx.db.query('actions').collect()).sort((x, y) => x.seq! - y.seq!).map((x) => x.clientActionId))
    expect(await has()).toEqual(['click-0001', 'typed-0003', 'click-0004'])
    // Sent again, they are the same clicks, and nobody else's page takes them
    expect(await alice.browser.mutation(api.actions.together, { calls })).toEqual(said)
    expect(await bob.browser.mutation(api.actions.together, { calls })).not.toContainEqual({ actionId: expect.anything() })
    expect(await has()).toHaveLength(3)
  })

  test('one that names what was done before it is taken only once that is here, and refused for now until then', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const p = await publish(await machineOf(t, 'alice'), 'plan', { session: SESSION })
    const all = { displayKey: displayKey('alice'), artifactId: p.artifactId }
    const first = { ...all, envelope: envelope('click-0001') }
    const second = { ...all, envelope: envelope('click-0002'), behind: 'click-0001' }
    const typed = { ...all, clientActionId: 'typed-0003', text: 'And this', behind: 'click-0002' }
    await expect(alice.browser.mutation(api.actions.submit, second)).rejects.toThrow(/behind/)
    await expect(alice.browser.mutation(api.actions.message, typed)).rejects.toThrow(/behind/)
    await alice.browser.mutation(api.actions.submit, first)
    const { actionId } = await alice.browser.mutation(api.actions.submit, second)
    await alice.browser.mutation(api.actions.message, typed)
    // What was typed is said with the id its browser sent it under, and a page's own click without one
    const seen = await alice.browser.query(api.actions.forArtifact, { artifactId: p.artifactId })
    expect(seen.map((x) => x.typedAs)).toEqual(['typed-0003', undefined, undefined])
    // Sent again, it is the same click, whatever it names
    expect(await alice.browser.mutation(api.actions.submit, { ...second, behind: 'click-gone' })).toEqual({ actionId })
    expect(await t.run(async (ctx) => (await ctx.db.query('actions').collect()).map((x) => x.clientActionId))).toEqual([
      'click-0001',
      'click-0002',
      'typed-0003',
    ])
  })

  test('one refused for now stops those after it, which were made after it', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const p = await publish(await machineOf(t, 'alice'), 'plan', { session: SESSION })
    const { until: replayUntil } = await alice.browser.mutation(api.actions.replayGrant, {})
    const of = (id: string, note: string) => ({
      kind: 'submit' as const,
      args: { displayKey: displayKey('alice'), replayUntil, artifactId: p.artifactId, envelope: { ...envelope(id), payload: JSON.stringify({ note }) } },
    })
    // Too large to be taken, which is refused as a limit is
    const calls = [of('click-0001', 'a'), of('click-0002', 'a'.repeat(40 * 1024)), of('click-0003', 'a')]
    expect(await alice.browser.mutation(api.actions.together, { calls })).toEqual([{ actionId: expect.any(String) }, null])
  })
})

describe("two people cannot see or touch each other's things", () => {
  test('every way in is closed', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const bob = await person(t, 'bob')
    const am = await machineOf(t, 'alice')
    const bm = await machineOf(t, 'bob')
    const p = await publish(am, 'plan', { state: '{"secret":"alice only"}', session: SESSION })
    const { actionId } = await alice.browser.mutation(api.actions.submit, {
      artifactId: p.artifactId,
      displayKey: displayKey('alice'),
      envelope: envelope('click-0001'),
    })
    const mount = await alice.browser.mutation(api.mounts.create, { artifactId: p.artifactId, displayKey: displayKey('alice') })
    const note = await am.as.mutation(api.notifications.send, { text: 'approve?', slug: 'plan', buttons: [{ label: 'Yes', action: 'yes' }] })

    // Bob in a browser
    const b = bob.browser
    for (const c of [
      () => b.query(api.artifacts.get, { artifactId: p.artifactId }),
      () => b.query(api.state.get, { artifactId: p.artifactId }),
      () => b.query(api.actions.forArtifact, { artifactId: p.artifactId }),
      () => b.query(api.account.exportPage, { artifactId: p.artifactId }),
      () => b.query(api.account.exportActions, { artifactId: p.artifactId, cursor: null }),
      () => b.mutation(api.artifacts.remove, { artifactId: p.artifactId }),
      () => b.mutation(api.artifacts.organize, { artifactId: p.artifactId, pinned: true }),
      () => b.mutation(api.actions.submit, { artifactId: p.artifactId, displayKey: displayKey('bob'), envelope: envelope('click-0002') }),
      () => b.mutation(api.mounts.create, { artifactId: p.artifactId, displayKey: displayKey('bob') }),
      () => b.mutation(api.state.storeSet, { artifactId: p.artifactId, key: 'k', value: '1' }),
      () => b.mutation(api.displays.rename, { displayId: alice.display.id, name: 'mine now' }),
      () => b.mutation(api.displays.forget, { displayId: alice.display.id }),
      () => b.mutation(api.machines.revoke, { machineId: am.id }),
      () => b.mutation(api.machines.rename, { machineId: am.id, name: 'mine' }),
      () => b.mutation(api.machines.toggle, { machineId: am.id, harness: 'codex', on: true }),
      () => b.mutation(api.machines.wake, { machineId: am.id, harness: 'claude-code', on: true }),
      () => b.mutation(api.notifications.answer, { id: note.id, action: 'yes', displayKey: displayKey('bob') }),
      () => b.mutation(api.notifications.dismiss, { ids: [note.id], key: displayKey('bob') }),
      () => b.query(api.artifacts.get, { slug: 'plan' }),
    ])
      expect(await code(c)).toBe('not_found')
    // Bob cannot take the ticket for Alice's mount, nor use Alice's display key
    expect(await code(b.action(api.mounts.ticket, { mountId: mount.mountId }))).toBe('conflict')
    expect(await code(b.mutation(api.displays.heartbeat, { key: displayKey('alice') }))).toBe('not_found')
    expect(await code(b.mutation(api.notifications.seen, { key: displayKey('alice'), ids: [note.id] }))).toBe('not_found')
    // Named with his own display, another person's notification is simply not his to mark
    await b.mutation(api.notifications.seen, { key: displayKey('bob'), ids: [note.id] })
    expect((await alice.browser.query(api.notifications.list, { key: displayKey('alice') }))[0]).toMatchObject({ seen: false })
    expect(await b.query(api.displays.mine, { key: displayKey('alice') })).toBeNull()

    // Bob's machine
    for (const c of [
      () => bm.as.query(api.artifacts.get, { artifactId: p.artifactId }),
      () => bm.as.query(api.state.get, { slug: 'plan' }),
      () => bm.as.mutation(api.state.patch, { slug: 'plan', patch: '{"x":1}' }),
      () => bm.as.query(api.delivery.waiting, { slug: 'plan' }),
      () => bm.as.query(api.delivery.waitingPage, { slug: 'plan' }),
      () => bm.as.query(api.delivery.waitingPage, { slug: 'plan', after: '0' }),
      () => bm.as.query(api.delivery.get, { id: actionId }),
      () => bm.as.mutation(api.delivery.handedOff, { id: actionId, route: 'addon' }),
      () => bm.as.mutation(api.delivery.release, { id: actionId }),
      () => bm.as.mutation(api.displays.show, { slug: 'plan' }),
      () => bm.as.mutation(api.artifacts.rollback, { slug: 'plan', version: 1 }),
      () => bm.as.action(api.publish.finish, { artifactId: p.artifactId, version: 1 }),
      () => bm.as.mutation(api.notifications.send, { text: 'x', slug: 'plan' }),
    ])
      expect(await code(c)).toBe('not_found')
    expect(await bm.as.mutation(api.delivery.claim, { ids: [actionId] })).toEqual([])
    expect(await bm.as.mutation(api.delivery.renew, { ids: [actionId] })).toEqual([])
    // Even naming Alice's conversation, Bob's machine is offered nothing
    expect(await inbox(bm)).toEqual([])
    expect(await inbox(bm, [], ['claude-code'])).toEqual([])
    expect(await bm.as.query(api.delivery.allWaiting, {})).toEqual([])

    // What each of them lists is only their own
    expect((await b.query(api.artifacts.list, {})).length).toBe(0)
    expect((await bm.as.query(api.artifacts.list, {})).length).toBe(0)
    expect((await b.query(api.displays.list, {})).map((d) => d.id)).toEqual([bob.display.id])
    expect((await b.query(api.machines.list, {})).map((m) => m.id)).toEqual([bm.id])
    expect((await b.query(api.notifications.list, { key: displayKey('bob') })).length).toBe(0)
    const bobs = await b.mutation(api.account.exportStart, {})
    expect(bobs.pages).toEqual([])
    expect((await b.query(api.account.exportNotifications, { owner: bobs.owner, cursor: null })).notifications).toEqual([])

    // And nothing of Alice's was changed by any of it
    expect(await stateOf(alice.browser, 'plan')).toEqual({ secret: 'alice only' })
    expect((await alice.browser.query(api.artifacts.list, {})).map((a) => a.slug)).toEqual(['plan'])
    expect((await inbox(am)).map((c) => c.id)).toEqual([actionId])

    // Bob publishing under the same id makes a page of his own
    await publish(bm, 'plan')
    expect((await alice.browser.query(api.artifacts.list, {})).length).toBe(1)
    expect((await b.query(api.artifacts.list, {}))[0]?.id).not.toBe(p.artifactId)
  })
})

describe('publishing', () => {
  test('a page goes live only when the content service confirms the files, and the old version stays until then', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const first = await publish(m, 'plan')
    expect(first.version).toBe(1)
    // What is uploaded goes to the door on this machine, and the page is where the person at this machine opens the site
    expect([first.upload.url, first.url]).toEqual([`${DOOR}/upload/`, 'http://localhost:39000/p/plan'])
    const begun = await m.as.action(api.publish.begin, { slug: 'plan', title: 'Plan, revised', files: page })
    // Neither the content nor the title changes until the new version is confirmed
    expect(await alice.browser.query(api.artifacts.get, { slug: 'plan' })).toMatchObject({ version: 1, title: 'Title of plan' })
    content.verifyOk = false
    expect(await code(m.as.action(api.publish.finish, { artifactId: begun.artifactId, version: 2 }))).toBe('invalid')
    expect((await alice.browser.query(api.artifacts.get, { slug: 'plan' })).version).toBe(1)
    content.verifyOk = true
    expect((await m.as.action(api.publish.finish, { artifactId: begun.artifactId, version: 2 })).version).toBe(2)
    expect(await alice.browser.query(api.artifacts.get, { slug: 'plan' })).toMatchObject({ version: 2, title: 'Plan, revised' })
    expect(await code(m.as.action(api.publish.finish, { artifactId: begun.artifactId, version: 2 }))).toBe('ok')
    const verify = content.calls.filter((c) => c.op === 'verify').at(-1)!
    expect(verify.body.prefix).toMatch(/^u\/[^/]+\/[^/]+\/2\/$/)
  })

  test('a machine is given the link at the place the owner chose for links where It can be reached there, and otherwise which place and why, as the network stands when it asks', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const named = 'http://studio.tail1234.ts.net:39000'
    // Nothing chosen: the site's own address on this computer, and nothing beside it
    const plain = await publish(m, 'plan')
    expect([plain.url, 'link' in plain, 'unlinked' in plain]).toEqual(['http://localhost:39000/p/plan', false, false])
    await t.mutation(internal.network.report, {
      on: true,
      wanted: true,
      addresses: [named, 'http://100.101.102.103:39000'],
      tailnet: true,
      canTailnet: true,
      tailnetName: 'studio.tail1234.ts.net',
    })
    await alice.browser.mutation(api.network.link, { to: 'tailnet' })
    const linked = await publish(m, 'plan')
    expect([linked.url, linked.link, 'unlinked' in linked]).toEqual(['http://localhost:39000/p/plan', `${named}/p/plan`, false])
    // The network is turned off: the same publish, finished again, says where the links were to be and why It cannot be reached there now
    await t.mutation(internal.network.report, { on: false, wanted: false, addresses: [], tailnet: false, canTailnet: true })
    const again = await m.as.action(api.publish.finish, { artifactId: linked.artifactId, version: linked.version })
    expect([again.url, 'link' in again, again.unlinked]).toEqual(['http://localhost:39000/p/plan', false, { to: 'tailnet', why: 'off' }])
  })

  test('the content service is told exactly which files to expect before a grant is given, and the grant names only the folder', async () => {
    const t = backend()
    await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const begun = await m.as.action(api.publish.begin, { slug: 'plan', title: 'Plan', files: page })
    const stage = content.calls.find((c) => c.op === 'stage')!
    expect(stage.body).toEqual({ prefix: expect.stringMatching(/^u\/[^/]+\/[^/]+\/1\/$/), files: page })
    const jwks = createLocalJWKSet(await (await t.fetch('/.well-known/jwks.json')).json())
    const { payload } = await jwtVerify(begun.upload.grant, jwks, { issuer: SITE, audience: 'it-upload' })
    expect(payload.p).toBe(stage.body.prefix)
    expect(payload.exp! - payload.iat!).toBe(PUBLICATION.grantSeconds)
    await expect(jwtVerify(begun.upload.grant, jwks, { issuer: SITE, audience: 'it-content' })).rejects.toThrow()
  })

  test('a machine that publishes is told which files the content service has already, as it begins and as it goes on', async () => {
    const t = backend()
    await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    // An older content service says nothing of them
    expect((await m.as.action(api.publish.begin, { slug: 'plan', title: 'Plan', files: page })).have).toEqual([])
    content.have = [0]
    const operation = crypto.randomUUID()
    expect((await m.as.action(api.publish.begin, { slug: 'plan', title: 'Plan', files: page, operation })).have).toEqual([0])
    expect((await m.as.action(api.publish.resume, { operation })).have).toEqual([0])
    content.have = 'nonsense'
    expect((await m.as.action(api.publish.resume, { operation })).have).toEqual([])
  })

  test('every message to the content service is signed for that operation and for that exact body', async () => {
    const t = backend()
    await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    await m.as.action(api.publish.begin, { slug: 'plan', title: 'Plan', files: page })
    const stage = content.calls.find((c) => c.op === 'stage')!
    const jwks = createLocalJWKSet(await (await t.fetch('/.well-known/jwks.json')).json())
    const { payload } = await jwtVerify(stage.token, jwks, { issuer: SITE, audience: 'it-control' })
    const digest = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(stage.body)))).toString('hex')
    expect(payload).toMatchObject({ sub: 'stage', h: digest })
    expect(payload.exp! - payload.iat!).toBe(60)
    // And every one of them goes to the door on this machine, whatever it is about
    await publish(m, 'other')
    await m.as.mutation(api.artifacts.remove, { slug: 'other' })
    await settle(t)
    expect([...new Set(content.calls.map((c) => c.op))].sort()).toEqual(['delete', 'stage', 'verify'])
    for (const c of content.calls) expect(c.url).toBe(`${DOOR}/control/${c.op}`)
  })

  test('a slower publish that finishes late does not replace a newer one, even after a rollback', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    await publish(m, 'plan')
    const slow = await m.as.action(api.publish.begin, { slug: 'plan', title: 'Slow', files: page })
    const fast = await m.as.action(api.publish.begin, { slug: 'plan', title: 'Fast', files: page })
    expect((await m.as.action(api.publish.finish, { artifactId: fast.artifactId, version: fast.version })).version).toBe(3)
    await m.as.mutation(api.artifacts.rollback, { slug: 'plan', version: 1 })
    // And the one that was too slow is told so, not that it was published: nobody will ever see it
    expect(await code(m.as.action(api.publish.finish, { artifactId: slow.artifactId, version: slow.version }))).toBe('conflict')
    // The page is as it was rolled back to, title included
    expect(await alice.browser.query(api.artifacts.get, { slug: 'plan' })).toMatchObject({ version: 1, title: 'Title of plan' })
  })

  test('bad files are refused before anything is stored', async () => {
    const t = backend()
    await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const begin = (files: unknown, extra: Record<string, unknown> = {}) =>
      code(m.as.action(api.publish.begin, { title: 'x', files: files as typeof page, ...extra }))
    expect(await begin([{ path: 'other.html', size: 1, sha256: sha }])).toBe('invalid')
    expect(await begin([...page, { path: '../escape.html', size: 1, sha256: sha }])).toBe('invalid')
    expect(await begin([...page, { path: '/etc/passwd', size: 1, sha256: sha }])).toBe('invalid')
    expect(await begin([...page, { path: 'a/./b.js', size: 1, sha256: sha }])).toBe('invalid')
    expect(await begin([...page, page[0]])).toBe('invalid')
    expect(await begin([{ path: 'index.html', size: 1, sha256: 'not-a-hash' }])).toBe('invalid')
    expect(await begin([{ path: 'index.html', size: LIMITS.fileBytes + 1, sha256: sha }])).toBe('limit')
    expect(await begin([...page, ...Array.from({ length: 5 }, (_, i) => ({ path: `big${i}.bin`, size: LIMITS.fileBytes, sha256: sha }))])).toBe('limit')
    expect(await begin(page, { slug: 'Not A Slug' })).toBe('invalid')
    expect(await begin(page, { title: ' ' })).toBe('invalid')
    expect(await begin(page, { state: '[1,2]' })).toBe('invalid')
    expect(await begin(page, { state: 'not json' })).toBe('invalid')
    expect(await t.run((ctx) => ctx.db.query('artifacts').collect())).toEqual([])
  })

  test('a publish that was begun counts against the quota until it is finished or cleared away', async () => {
    const t = backend()
    await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    // As large as a version may be, so that the bytes run out before the count of publishes in progress does
    const big = [
      ...page,
      { path: 'video.mp4', size: LIMITS.fileBytes, sha256: sha },
      { path: 'b.mp4', size: LIMITS.versionBytes - LIMITS.fileBytes - 100, sha256: sha },
    ]
    const each = LIMITS.versionBytes
    expect(Math.floor(STORAGE.pages.bytes / each)).toBeLessThan(QUOTA.staging)
    let begun = 0
    // Never finishing any of them: the quota still fills
    for (let i = 0; i < QUOTA.staging; i++) {
      const r = await code(m.as.action(api.publish.begin, { slug: `p${i}`, title: 'x', files: big }))
      if (r !== 'ok') {
        expect(r).toBe('limit')
        break
      }
      begun++
      await vi.advanceTimersByTimeAsync(3000)
    }
    expect(begun).toBe(Math.floor(STORAGE.pages.bytes / each))
    const user = () => totals(t)
    expect(await user()).toMatchObject({ stagingCount: begun, stagingBytes: begun * each })
    // An hour on, the sweep takes them away, gives the quota back, and has their bytes removed
    await vi.advanceTimersByTimeAsync(3_700_000)
    await t.mutation(internal.retention.sweepStaging, {})
    await settle(t)
    expect(await user()).toMatchObject({ stagingCount: 0, stagingBytes: 0 })
    expect(content.calls.filter((c) => c.op === 'delete').length).toBe(begun)
    expect(await code(m.as.action(api.publish.begin, { slug: 'p-again', title: 'x', files: big }))).toBe('ok')
  })

  test('the files of pages may come to what It was set up to keep, and the refusal says how much that is and how to keep more', async () => {
    process.env[STORAGE.pages.setting] = '0.5'
    try {
      const t = backend()
      await person(t, 'alice')
      const m = await machineOf(t, 'alice')
      const of = (mb: number) => [...page, { path: 'film.webm', size: mb * 1024 * 1024 - 100, sha256: sha }]
      expect(await code(m.as.action(api.publish.begin, { slug: 'first', title: 'x', files: of(300) }))).toBe('ok')
      const refused = await m.as.action(api.publish.begin, { slug: 'second', title: 'x', files: of(300) }).then(
        () => null,
        (e) => e,
      )
      expect(refusalCode(refused)).toBe('limit')
      expect(String(refused)).toContain(
        `It keeps at most 512 MB of pages' files, with every kept version counted, and this would go past that. Delete some pages first, or let It keep more with \`${STORAGE.pages.setting}=<GB> it service install\`.`,
      )
      expect(await code(m.as.action(api.publish.begin, { slug: 'second', title: 'x', files: of(200) }))).toBe('ok')
    } finally {
      delete process.env[STORAGE.pages.setting]
    }
  })

  test('with the most pages It keeps, a new page is refused, and the agent is told what the person and it can do to make room', async () => {
    const t = backend()
    const { user } = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    await t.run(async (ctx) => {
      for (let i = 0; i < QUOTA.artifacts; i++)
        await ctx.db.insert('artifacts', {
          userId: user as never,
          slug: `kept-${i}`,
          title: 'x',
          currentVersion: 1,
          lastVersion: 1,
          bytes: 1,
          createdAt: 1,
          updatedAt: 1,
        })
    })
    const refused = await m.as.action(api.publish.begin, { slug: 'one-more', title: 'x', files: page }).then(
      () => null,
      (e) => e,
    )
    expect(refusalCode(refused)).toBe('limit')
    expect(String(refused)).toContain(
      `It has ${QUOTA.artifacts} pages, the most it keeps. Tell the user, who can delete pages they no longer need from a card’s menu on Pages, or delete pages of yours that are done with \`it delete <id>\`.`,
    )
  })

  test('only so many publishes may be in progress at once, and an abandoned one for the same page is cleared by the next', async () => {
    const t = backend()
    await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    for (let i = 0; i < QUOTA.staging; i++) {
      await m.as.action(api.publish.begin, { slug: `p${i}`, title: 'x', files: page })
      await vi.advanceTimersByTimeAsync(2500)
    }
    expect(await code(m.as.action(api.publish.begin, { slug: 'one-more', title: 'x', files: page }))).toBe('limit')
    // The grant for p0 ran out long ago, so beginning p0 again replaces its abandoned attempt
    await vi.advanceTimersByTimeAsync(PUBLICATION.grantTailMs)
    expect(await code(m.as.action(api.publish.begin, { slug: 'p0', title: 'x', files: page }))).toBe('ok')
    expect((await totals(t)).stagingCount).toBe(QUOTA.staging)
  })

  test('asking to finish again and again is rate limited, even when every attempt fails', async () => {
    const t = backend()
    await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const begun = await m.as.action(api.publish.begin, { slug: 'plan', title: 'x', files: page })
    content.verifyOk = false
    const results = []
    for (let i = 0; i < 35; i++) results.push(await code(m.as.action(api.publish.finish, { artifactId: begun.artifactId, version: 1 })))
    expect(results.filter((r) => r === 'invalid').length).toBe(30)
    expect(results.at(-1)).toBe('rate_limited')
    expect(content.calls.filter((c) => c.op === 'verify').length).toBe(30)
  })

  test('only the newest versions are kept, however many were begun in between, and the rest have their bytes removed', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    for (let i = 0; i < LIMITS.versionsKept + 3; i++) {
      await publish(m, 'plan')
      // Attempts that are never finished must not confuse the count
      await m.as.action(api.publish.begin, { slug: 'plan', title: 'abandoned', files: page })
      await vi.advanceTimersByTimeAsync(5000)
    }
    await settle(t)
    const got = await alice.browser.query(api.artifacts.get, { slug: 'plan' })
    const published = (await t.run((ctx) => ctx.db.query('versions').collect())).filter((x) => x.status !== 'staging')
    expect(published.length).toBe(LIMITS.versionsKept)
    expect(published.filter((x) => x.status === 'live').map((x) => x.n)).toEqual([got.version])
    expect((await t.run((ctx) => ctx.db.query('artifacts').collect()))[0]!.bytes).toBe(LIMITS.versionsKept * 100)
    expect(content.calls.filter((c) => c.op === 'delete').length).toBe(3)
    const kept = published.map((x) => x.n).sort((a, b) => a - b)
    expect((await m.as.mutation(api.artifacts.rollback, { slug: 'plan', version: kept[2]! })).version).toBe(kept[2])
    expect(await code(m.as.mutation(api.artifacts.rollback, { slug: 'plan', version: 1 }))).toBe('not_found')
  })

  test('every version that can still be gone back to is listed, however many publishes were begun since and never finished', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    for (let i = 0; i < LIMITS.versionsKept; i++) {
      await publish(m, 'plan')
      await vi.advanceTimersByTimeAsync(5000)
    }
    // Twelve more are begun and left, which is as many as the list once held of every kind together
    for (let i = 0; i < 12; i++) {
      await m.as.action(api.publish.begin, { slug: 'plan', title: 'abandoned', files: page })
      await vi.advanceTimersByTimeAsync(5000)
    }
    const listed = (await alice.browser.query(api.artifacts.get, { slug: 'plan' })).versions
    const finished = listed.filter((x) => x.status !== 'staging').map((x) => x.n)
    expect(finished).toEqual([10, 9, 8, 7, 6, 5, 4, 3, 2, 1])
    // Newest first, with the newest few of the unfinished ones among them
    expect(listed.map((x) => x.n)).toEqual([...listed.map((x) => x.n)].sort((a, b) => b - a))
    expect(listed.filter((x) => x.status === 'staging').length).toBeLessThanOrEqual(2)
    // And each of them can be gone back to
    expect((await m.as.mutation(api.artifacts.rollback, { slug: 'plan', version: 1 })).version).toBe(1)
    expect((await alice.browser.query(api.artifacts.get, { slug: 'plan' })).versions.filter((x) => x.status !== 'staging').map((x) => [x.n, x.status])).toEqual(
      [
        [10, 'retired'],
        [9, 'retired'],
        [8, 'retired'],
        [7, 'retired'],
        [6, 'retired'],
        [5, 'retired'],
        [4, 'retired'],
        [3, 'retired'],
        [2, 'retired'],
        [1, 'live'],
      ],
    )
  })

  test('the conversation that made a page keeps it, unless its machine is revoked or another says it is taking the page', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const laptop = await machineOf(t, 'alice', 'laptop')
    const server = await machineOf(t, 'alice', 'server')
    // The one that makes it, and the same one publishing it again, are told nothing: the page is theirs
    expect((await publish(laptop, 'plan', { session: SESSION })).elsewhere).toBeUndefined()
    expect((await publish(laptop, 'plan', { session: SESSION })).elsewhere).toBeUndefined()
    // Another conversation that publishes it is told that the page stays where it was, on another machine or on the same one
    expect((await publish(server, 'plan', { session: { harness: 'codex', id: 'thread-9' } })).elsewhere).toBe(true)
    expect((await publish(laptop, 'plan', { session: { harness: 'claude-code', id: 'sess-2' } })).elsewhere).toBe(true)
    // A script that is in no conversation has nothing to take the page to, and is told nothing
    expect((await publish(laptop, 'plan')).elsewhere).toBeUndefined()
    const owner = async () => {
      const got = await alice.browser.query(api.artifacts.get, { slug: 'plan' })
      return [got.machine, got.session]
    }
    expect(await owner()).toEqual(['laptop', SESSION])
    // Said explicitly, the page changes hands, and the one that took it is told that it has
    const taken = await publish(server, 'plan', { session: { harness: 'codex', id: 'thread-9' }, take: true })
    expect([taken.elsewhere, taken.took]).toEqual([undefined, true])
    expect(await owner()).toEqual(['server', { harness: 'codex', id: 'thread-9' }])
    // Asked for again by the one that has it, nothing changes hands and nothing is said
    expect((await publish(server, 'plan', { session: { harness: 'codex', id: 'thread-9' }, take: true })).took).toBeUndefined()
    // And a page whose machine is gone goes to whoever publishes it next
    await alice.browser.mutation(api.machines.revoke, { machineId: server.id })
    expect((await publish(laptop, 'plan', { session: { harness: 'claude-code', id: 'sess-2' } })).elsewhere).toBeUndefined()
    expect(await owner()).toEqual(['laptop', { harness: 'claude-code', id: 'sess-2' }])
  })

  test('a conversation that makes a page under an id that is another conversation’s page publishes nothing and is told so, also where the two began it at the same moment; its own page, one nobody has, and one whose machine is gone are made', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const laptop = await machineOf(t, 'alice', 'laptop')
    const server = await machineOf(t, 'alice', 'server')
    const other = { harness: 'pi', id: 'conversation-2' }
    /** What a refusal says of itself: its code, and that the page is another conversation's. */
    const refused = (p: Promise<unknown>) =>
      p.then(
        () => 'published',
        (err) => [refusalCode(err), /anothers\\*":true/.test(JSON.stringify((err as { data?: unknown }).data ?? String(err)))],
      )
    const own = (m: typeof laptop, session: { harness: string; id: string } | undefined, slug = 'counter') => publish(m, slug, { session, own: true })
    const has = async (slug = 'counter') => {
      const got = await alice.browser.query(api.artifacts.get, { slug })
      return [got.machine, got.session, got.version]
    }
    // The one that makes it, and makes it again, has it
    await own(laptop, SESSION)
    expect((await own(laptop, SESSION)).version).toBe(2)
    // Another conversation that chose the same id, on another machine or on the same one, publishes nothing
    expect(await refused(own(server, other))).toEqual(['conflict', true])
    expect(await refused(own(laptop, other))).toEqual(['conflict', true])
    expect(await has()).toEqual(['laptop', SESSION, 2])
    // Nothing of what it began is left to be counted or cleaned: it was refused before anything was begun
    expect(await t.run((ctx) => ctx.db.query('versions').collect())).toHaveLength(2)
    // Said in so many words, it takes the page, as before
    expect((await publish(server, 'counter', { session: other, own: true, take: true })).took).toBe(true)
    expect(await has()).toEqual(['server', other, 3])
    // And the conversation that had it is now the one that is refused
    expect(await refused(own(laptop, SESSION))).toEqual(['conflict', true])
    // A page made from a plain terminal is nobody's, and the conversation that makes it under that id has it
    await publish(laptop, 'notes')
    await own(server, other, 'notes')
    expect(await has('notes')).toEqual(['server', other, 2])
    // From a plain terminal there is no conversation to keep a page for: what is shown changes, and the page stays where it was
    expect((await publish(laptop, 'notes', { own: true })).version).toBe(3)
    expect(await has('notes')).toEqual(['server', other, 3])
    // Two conversations begin a page of an id nobody has at the same moment: both are let begin, the first to finish has made it,
    // and the other is told that it is that one's, with nothing of its own shown or left behind
    const first = await laptop.as.action(api.publish.begin, { slug: 'board', title: 'Board', files: page, session: SESSION, own: true })
    const second = await server.as.action(api.publish.begin, { slug: 'board', title: 'Board too', files: page, session: other, own: true })
    await server.as.action(api.publish.finish, { artifactId: second.artifactId, version: second.version })
    expect(await refused(laptop.as.action(api.publish.finish, { artifactId: first.artifactId, version: first.version }))).toEqual(['conflict', true])
    expect(await has('board')).toEqual(['server', other, 2])
    expect((await alice.browser.query(api.artifacts.get, { slug: 'board' })).title).toBe('Board too')
    expect((await t.run((ctx) => ctx.db.query('versions').collect())).filter((x) => x.status === 'staging')).toEqual([])
    // A page whose machine is gone is nobody's to keep: the next conversation to make it has it
    await alice.browser.mutation(api.machines.revoke, { machineId: server.id })
    await settle(t)
    await own(laptop, SESSION)
    expect((await has())[0]).toBe('laptop')
  })

  test('a conversation that shows a page takes it, with what was waiting on it, and the one that has it already takes nothing', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const laptop = await machineOf(t, 'alice', 'laptop')
    const yesterday = { harness: 'claude-code', id: 'sess-yesterday' }
    const today = { harness: 'claude-code', id: 'sess-today' }
    const p = await publish(laptop, 'board', { session: yesterday })
    const { actionId } = await alice.browser.mutation(api.actions.submit, {
      artifactId: p.artifactId,
      displayKey: displayKey('alice'),
      envelope: envelope('click-0001'),
    })
    const owner = async () => (await alice.browser.query(api.artifacts.get, { slug: 'board' })).session
    expect(await laptop.as.mutation(api.artifacts.take, { slug: 'board', session: yesterday })).toEqual({ took: false })
    expect(await laptop.as.mutation(api.artifacts.take, { slug: 'board', session: today, agent: 'claude-code' })).toEqual({ took: true })
    expect(await owner()).toEqual(today)
    await settle(t)
    // What was done on it before it changed hands is today's conversation's to answer
    expect((await inbox(laptop, [today])).map((c) => c.id)).toEqual([actionId])
    expect((await inbox(laptop, [yesterday])).map((c) => c.id)).toEqual([])
    // A browser cannot hand a page to a conversation, and nor can another person's machine
    expect(await code(alice.browser.mutation(api.artifacts.take, { slug: 'board', session: today }))).toBe('forbidden')
    await person(t, 'bob')
    const theirs = await machineOf(t, 'bob', 'desk')
    expect(await code(theirs.as.mutation(api.artifacts.take, { slug: 'board', session: today }))).toBe('not_found')
  })

  test('a page is given to a conversation only while no conversation has it, where that is asked, with what was waiting on it', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const laptop = await machineOf(t, 'alice', 'laptop')
    const first = { harness: 'opencode', id: 'ses_first' }
    const second = { harness: 'opencode', id: 'ses_second' }
    // Made in no conversation, as by an OpenCode that has not loaded It's add-on
    const p = await publish(laptop, 'ping')
    const { actionId } = await alice.browser.mutation(api.actions.submit, {
      artifactId: p.artifactId,
      displayKey: displayKey('alice'),
      envelope: envelope('click-0001'),
    })
    const owner = async () => (await alice.browser.query(api.artifacts.get, { slug: 'ping' })).session
    expect(await owner()).toBeNull()
    expect(await laptop.as.mutation(api.artifacts.take, { artifactId: p.artifactId, session: first, agent: 'opencode', unowned: true })).toEqual({ took: true })
    expect(await owner()).toEqual(first)
    await settle(t)
    expect((await inbox(laptop, [first])).map((c) => c.id)).toEqual([actionId])
    // Once a conversation has it, it is given to no other this way, and nothing changes
    expect(await laptop.as.mutation(api.artifacts.take, { artifactId: p.artifactId, session: second, unowned: true })).toEqual({ took: false })
    expect(await owner()).toEqual(first)
  })

  test('a conversation that carries on as another hands every page it has on this machine to that one, with what was waiting on them, and none it has elsewhere', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const laptop = await machineOf(t, 'alice', 'laptop')
    const server = await machineOf(t, 'alice', 'server')
    const claude = { harness: 'claude-code', id: 'claude-in-the-thread' }
    const codex = { harness: 'codex', id: 'codex-in-the-thread' }
    const board = await publish(laptop, 'board', { session: claude, agent: 'claude-code' })
    await publish(laptop, 'named', { session: claude, agent: 'Planner', agentExplicit: true })
    await publish(laptop, 'someone-else', { session: { harness: 'claude-code', id: 'another-conversation' } })
    // The same id on another machine is another conversation
    await publish(server, 'elsewhere', { session: claude })
    const { actionId } = await alice.browser.mutation(api.actions.submit, {
      artifactId: board.artifactId,
      displayKey: displayKey('alice'),
      envelope: envelope('click-0001'),
    })
    const owners = async () =>
      Object.fromEntries(
        await Promise.all(
          ['board', 'named', 'someone-else', 'elsewhere'].map(async (slug) => {
            const a = await alice.browser.query(api.artifacts.get, { slug })
            return [slug, [a.session, a.agent]] as const
          }),
        ),
      )
    expect(await laptop.as.mutation(api.artifacts.carryOn, { from: claude, to: codex })).toEqual({ moved: 2 })
    await settle(t)
    expect(await owners()).toEqual({
      board: [codex, 'codex'],
      // A name the agent gave the page is kept
      named: [codex, 'Planner'],
      'someone-else': [{ harness: 'claude-code', id: 'another-conversation' }, null],
      elsewhere: [claude, null],
    })
    // What was done on the page before it went is the later conversation's to answer
    expect((await inbox(laptop, [codex])).map((c) => c.id)).toEqual([actionId])
    expect((await inbox(laptop, [claude])).map((c) => c.id)).toEqual([])
    // Asked again, or of a conversation that carries on as itself, nothing more moves
    expect(await laptop.as.mutation(api.artifacts.carryOn, { from: claude, to: codex })).toEqual({ moved: 0 })
    expect(await laptop.as.mutation(api.artifacts.carryOn, { from: codex, to: codex })).toEqual({ moved: 0 })
    // A browser cannot say so, nor can it be said of a conversation whose name no publishing could have
    expect(await code(alice.browser.mutation(api.artifacts.carryOn, { from: codex, to: claude }))).toBe('forbidden')
    expect(await code(laptop.as.mutation(api.artifacts.carryOn, { from: codex, to: { harness: 'codex', id: 's'.repeat(201) } }))).toBe('invalid')
    expect((await owners()).board).toEqual([codex, 'codex'])
    // And switched back, the pages go back with the thread
    expect(await laptop.as.mutation(api.artifacts.carryOn, { from: codex, to: claude })).toEqual({ moved: 2 })
    await settle(t)
    expect((await owners()).board).toEqual([claude, 'claude-code'])
    expect((await inbox(laptop, [claude])).map((c) => c.id)).toEqual([actionId])
  })

  test('a page is not taken for a conversation whose name is longer than one that publishes may have, and stays with the one it had', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const laptop = await machineOf(t, 'alice', 'laptop')
    const p = await publish(laptop, 'board', { session: SESSION })
    const take = (session: { harness: string; id: string }) => code(laptop.as.mutation(api.artifacts.take, { slug: 'board', session }))
    expect(await take({ harness: 'claude-code', id: 's'.repeat(201) })).toBe('invalid')
    expect(await take({ harness: 'h'.repeat(41), id: 'sess-2' })).toBe('invalid')
    expect((await alice.browser.query(api.artifacts.get, { slug: 'board' })).session).toEqual(SESSION)
    // One as long as publishing takes is taken
    expect(await take({ harness: 'h'.repeat(40), id: 's'.repeat(200) })).toBe('ok')
    // A run of that conversation is the page's run, so the page says it is running and can be stopped
    await laptop.as.mutation(api.machines.runBegan, { for: { harness: 'h'.repeat(40), id: 's'.repeat(200) } })
    expect((await alice.browser.query(api.artifacts.get, { slug: 'board' })).run).not.toBeNull()
    expect(await alice.browser.mutation(api.artifacts.stop, { artifactId: p.artifactId })).toEqual({ stopping: true })
  })

  test('a publish that cannot be prepared leaves nothing behind, and says it may be tried again', async () => {
    const t = backend()
    await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    content.stageOk = false
    expect(await code(m.as.action(api.publish.begin, { title: 'New page', files: page }))).toBe('unavailable')
    expect(await t.run(async (ctx) => [(await ctx.db.query('artifacts').collect()).length, (await ctx.db.query('versions').collect()).length])).toEqual([0, 0])
    expect(await totals(t)).toEqual({ waiting: 0, stagingCount: 0, stagingBytes: 0 })
    // A page that is already live is not touched by a failed attempt to update it
    content.stageOk = true
    await publish(m, 'plan')
    content.stageOk = false
    expect(await code(m.as.action(api.publish.begin, { slug: 'plan', title: 'Second try', files: page }))).toBe('unavailable')
    expect((await t.run((ctx) => ctx.db.query('artifacts').collect())).map((a) => [a.slug, a.currentVersion])).toEqual([['plan', 1]])
  })

  test('a publish the disk has no room for is refused as a limit, says so, and holds nothing', async () => {
    const t = backend()
    await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    await publish(m, 'plan')
    content.full = true
    for (const slug of ['plan', 'film']) {
      const refused = await m.as.action(api.publish.begin, { slug, title: 'Film', files: page, operation: `no-room-for-${slug}-0001` }).then(
        () => null,
        (e) => e,
      )
      expect(refusalCode(refused)).toBe('limit')
      expect(String(refused)).toContain('The disk It keeps its files on has too little room left for these: It always leaves 2 GB of it free.')
    }
    expect(await totals(t)).toEqual({ waiting: 0, stagingCount: 0, stagingBytes: 0 })
    expect((await t.run((ctx) => ctx.db.query('artifacts').collect())).map((a) => [a.slug, a.currentVersion])).toEqual([['plan', 1]])
    content.full = false
    expect(await code(m.as.action(api.publish.begin, { slug: 'film', title: 'Film', files: page }))).toBe('ok')
  })

  test('a first publish that is abandoned takes its page record with it when it is swept', async () => {
    const t = backend()
    await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    await m.as.action(api.publish.begin, { title: 'Never finished', files: page })
    expect((await t.run((ctx) => ctx.db.query('artifacts').collect())).length).toBe(1)
    await vi.advanceTimersByTimeAsync(3_700_000)
    await t.mutation(internal.retention.sweepStaging, {})
    expect((await t.run((ctx) => ctx.db.query('artifacts').collect())).length).toBe(0)
  })

  test('taking a page over moves it only once the publish has succeeded, and takes its waiting clicks along', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const laptop = await machineOf(t, 'alice', 'laptop')
    const server = await machineOf(t, 'alice', 'server')
    const p = await publish(laptop, 'plan', { session: SESSION })
    const { actionId } = await alice.browser.mutation(api.actions.submit, {
      artifactId: p.artifactId,
      displayKey: displayKey('alice'),
      envelope: envelope('click-0001'),
    })
    const theirs = { harness: 'codex', id: 'thread-9' }
    expect(await code(server.as.action(api.publish.begin, { slug: 'plan', title: 'x', files: page, take: true }))).toBe('invalid')
    // The attempt fails: nothing about who owns the page changes
    const begun = await server.as.action(api.publish.begin, { slug: 'plan', title: 'x', files: page, session: theirs, take: true })
    content.verifyOk = false
    await code(server.as.action(api.publish.finish, { artifactId: begun.artifactId, version: begun.version }))
    expect((await alice.browser.query(api.artifacts.get, { slug: 'plan' })).machine).toBe('laptop')
    expect((await inbox(laptop)).map((c) => c.id)).toEqual([actionId])
    // It succeeds: the page and the click already waiting on it go to the new conversation
    content.verifyOk = true
    await server.as.action(api.publish.finish, { artifactId: begun.artifactId, version: begun.version })
    await settle(t)
    expect((await alice.browser.query(api.artifacts.get, { slug: 'plan' })).machine).toBe('server')
    expect(await inbox(laptop)).toEqual([])
    expect((await inbox(server, [theirs])).map((c) => c.id)).toEqual([actionId])
  })

  test('file names are measured in bytes, each and all together', async () => {
    const t = backend()
    await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const begin = (files: typeof page) => code(m.as.action(api.publish.begin, { title: 'x', files }))
    // 150 characters of three bytes each is past the limit for one path
    expect(await begin([...page, { path: `${'長'.repeat(150)}.js`, size: 1, sha256: sha }])).toBe('invalid')
    // Short enough each, too long together
    const many = Array.from({ length: 400 }, (_, i) => ({ path: `${String(i).padStart(4, '0')}-${'x'.repeat(200)}.js`, size: 1, sha256: sha }))
    expect(await begin([...page, ...many])).toBe('limit')
    expect(await begin([...page, ...many.slice(0, 100)])).toBe('ok')
  })

  test('past the limit on projects a page is still published, just without one', async () => {
    const t = backend()
    await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    await t.run(async (ctx) => {
      const user = (await ctx.db.query('users').collect())[0]!
      for (let i = 0; i < QUOTA.projects; i++) await ctx.db.insert('projects', { userId: user._id, key: `k${i}`, name: 'n', createdAt: 0 })
    })
    await publish(m, 'plan', { project: { key: 'one-more', name: 'x' } })
    expect((await t.run((ctx) => ctx.db.query('projects').collect())).length).toBe(QUOTA.projects)
  })
})

describe('tour page ownership', () => {
  const start = (m: Awaited<ReturnType<typeof machineOf>>, name: string, state = '{}') =>
    m.as.action(api.publish.begin, { slug: `tour-${name}`, title: 'A checklist', files: page, state, tour: name })
  const finish = (m: Awaited<ReturnType<typeof machineOf>>, begun: { artifactId: any; version: number }) =>
    m.as.action(api.publish.finish, { artifactId: begun.artifactId, version: begun.version })
  const make = async (m: Awaited<ReturnType<typeof machineOf>>, name: string, state = '{}') => {
    const begun = await start(m, name, state)
    await finish(m, begun)
    return begun
  }

  test('a legacy page with the same id, title and state keys is adopted once and keeps its mark on later showings', async () => {
    const t = backend()
    const m = await machineOf(t, 'tour-legacy-match')
    const old = await publish(m, 'tour-checklist', { title: 'A checklist', state: '{"note":"the rain","added":[{"text":"Umbrella"}]}' })
    // Earlier programs wrote no ownership field. A current ordinary publication is not a legacy page.
    await t.run((ctx) => ctx.db.patch(old.artifactId, { tour: undefined }))
    const adopted = await make(m, 'checklist', '{"added":[],"note":""}')
    const mark = (await t.run((ctx) => ctx.db.get(old.artifactId)))!.tour
    expect(mark).toEqual({ name: 'checklist', identity: expect.any(String) })
    expect(adopted.artifactId).toBe(old.artifactId)
    await m.as.mutation(api.state.patch, { slug: 'tour-checklist', patch: '{"note":"an answer"}' })
    await make(m, 'checklist', '{"added":[],"note":""}')
    expect((await t.run((ctx) => ctx.db.get(old.artifactId)))!.tour).toEqual(mark)
    const cleared = await m.as.mutation(api.tour.clear, {})
    expect(cleared).toEqual({
      requested: ['tour-checklist'].map((slug) => ({ slug, job: expect.any(String) })),
      kept: [],
      seen: 0,
    })
    const receipt = await m.as.query(api.deletions.get, { job: cleared.requested[0]!.job })
    expect(receipt).toMatchObject({ slug: 'tour-checklist', state: 'pending' })
  })

  test('an old tour menu with progress is adopted once and keeps the steps already seen', async () => {
    const t = backend()
    const m = await machineOf(t, 'tour-legacy-progress')
    const title = 'The It tour'
    const old = await publish(m, 'tour-menu', { title, state: '{"status":"done","picked":"chess","seen":["chess"]}' })
    await t.run((ctx) => ctx.db.patch(old.artifactId, { tour: undefined }))
    const begun = await m.as.action(api.publish.begin, {
      slug: 'tour-menu',
      title,
      files: page,
      state: '{"seen":[],"picked":"","status":"open"}',
      tour: 'menu',
    })
    await finish(m, begun)
    expect(begun.artifactId).toBe(old.artifactId)
    expect(await m.as.query(api.tour.seen, {})).toEqual({ seen: ['chess'] })
    expect(JSON.parse((await m.as.query(api.state.get, { slug: 'tour-menu' })).json)).toEqual({ status: 'open', picked: '', seen: ['chess'] })
  })

  test.each([
    { difference: 'id', slug: 'tour-menu', title: 'A checklist', state: '{"added":[],"note":""}' },
    { difference: 'title', slug: 'tour-checklist', title: 'My checklist', state: '{"added":[],"note":""}' },
    { difference: 'missing state key', slug: 'tour-checklist', title: 'A checklist', state: '{"added":[]}' },
    { difference: 'state key', slug: 'tour-checklist', title: 'A checklist', state: '{"added":[],"note":"","extra":true}' },
  ])('a legacy page with a different $difference is reported and left untouched', async ({ slug, title, state }) => {
    const t = backend()
    const m = await machineOf(t, 'tour-legacy-different')
    const old = await publish(m, slug, { title, state })
    await t.run((ctx) => ctx.db.patch(old.artifactId, { tour: undefined }))
    const before = await m.as.query(api.artifacts.get, { slug })
    const beforeState = await m.as.query(api.state.get, { slug })
    await expect(
      m.as.action(api.publish.begin, { slug, title: 'A checklist', state: '{"added":[],"note":""}', files: page, tour: 'checklist' }),
    ).rejects.toThrow(slug === 'tour-checklist' ? 'tour does not own' : 'known tour page id')
    expect(await m.as.mutation(api.tour.clear, {})).toEqual({ requested: [], kept: [slug], seen: 0 })
    expect(await m.as.query(api.artifacts.get, { slug })).toEqual(before)
    expect(await m.as.query(api.state.get, { slug })).toEqual(beforeState)
    expect((await t.run((ctx) => ctx.db.get(old.artifactId)))!.tour).toBeUndefined()
  })

  test.each(['publish', 'take', 'rollback'])('a legacy page adopted once cannot be adopted again after an ordinary %s', async (how) => {
    const t = backend()
    const m = await machineOf(t, 'tour-legacy-once')
    const initial = { title: 'A checklist', state: '{"added":[],"note":""}' }
    const old = await publish(m, 'tour-checklist', initial)
    await t.run((ctx) => ctx.db.patch(old.artifactId, { tour: undefined }))
    await make(m, 'checklist', initial.state)
    if (how === 'publish') await publish(m, 'tour-checklist', initial)
    else if (how === 'take') await m.as.mutation(api.artifacts.take, { slug: 'tour-checklist', session: SESSION })
    else await m.as.mutation(api.artifacts.rollback, { slug: 'tour-checklist', version: old.version })
    await expect(start(m, 'checklist', initial.state)).rejects.toThrow('tour does not own')
    expect(await m.as.mutation(api.tour.clear, {})).toEqual({
      requested: [],
      kept: ['tour-checklist'],
      seen: 0,
    })
  })

  test('a state change while an adopted legacy page uploads refuses its stale reset', async () => {
    const t = backend()
    const m = await machineOf(t, 'tour-legacy-race')
    const old = await publish(m, 'tour-checklist', { title: 'A checklist', state: '{"added":[],"note":""}' })
    await t.run((ctx) => ctx.db.patch(old.artifactId, { tour: undefined }))
    const pending = await start(m, 'checklist', '{"added":[],"note":""}')
    await m.as.mutation(api.state.patch, { slug: 'tour-checklist', patch: '{"note":"keep this answer"}' })
    const state = await m.as.query(api.state.get, { slug: 'tour-checklist' })
    await expect(finish(m, pending)).rejects.toThrow('Nothing was replaced')
    expect((await m.as.query(api.artifacts.get, { slug: 'tour-checklist' })).version).toBe(old.version)
    expect(await m.as.query(api.state.get, { slug: 'tour-checklist' })).toEqual(state)
  })

  test('matching titles and state keys never adopt personal or unfinished pages', async () => {
    const t = backend()
    const m = await machineOf(t, 'tour-legacy')
    const initial = { added: [{ text: 'Umbrella' }], note: 'the rain', extra: true }
    await publish(m, 'tour-checklist', { title: 'A checklist', state: JSON.stringify(initial) })
    await publish(m, 'tour-menu', { title: 'The It tour', state: '{"status":"open","picked":"","seen":["chess"]}' })
    await m.as.action(api.publish.begin, { slug: 'tour-chess', title: 'A chessboard', files: page })
    const before = await m.as.query(api.artifacts.get, { slug: 'tour-checklist' })
    for (const name of ['checklist', 'menu', 'chess']) await expect(start(m, name)).rejects.toThrow('tour does not own')
    expect(await m.as.query(api.tour.seen, {})).toEqual({ seen: [] })
    const cleared = await m.as.mutation(api.tour.clear, {})
    expect(cleared.requested.map((r) => r.slug)).toEqual([])
    expect(cleared.kept).toEqual(['tour-menu', 'tour-chess', 'tour-checklist'])
    expect(await m.as.query(api.artifacts.get, { slug: 'tour-checklist' })).toEqual(before)
    expect(JSON.parse((await m.as.query(api.state.get, { slug: 'tour-checklist' })).json)).toEqual(initial)
    expect((await m.as.query(api.tour.get, {})).doneAt).toBeNull()
  })

  test('publication resets the step and merges the current marked menu progress in its transaction', async () => {
    const t = backend()
    const m = await machineOf(t, 'tour-progress')
    await make(m, 'menu', '{"status":"open","picked":"","seen":[]}')
    const chess = await start(m, 'chess', '{"reply":"","note":""}')
    const drums = await start(m, 'drums', '{"theirs":[],"note":""}')
    await finish(m, drums)
    await finish(m, chess)
    expect(await m.as.query(api.tour.seen, {})).toEqual({ seen: ['drums', 'chess'] })
    await m.as.mutation(api.state.patch, { slug: 'tour-chess', patch: '{"reply":"e7e5","note":"answer"}' })
    await make(m, 'chess', '{"reply":"","note":""}')
    expect(JSON.parse((await m.as.query(api.state.get, { slug: 'tour-chess' })).json)).toEqual({ reply: '', note: '' })
    await m.as.mutation(api.state.patch, { slug: 'tour-menu', patch: '{"picked":"chess","status":"done"}' })
    await make(m, 'menu', '{"status":"open","picked":"","seen":[]}')
    expect(JSON.parse((await m.as.query(api.state.get, { slug: 'tour-menu' })).json)).toEqual({ status: 'open', picked: '', seen: ['drums', 'chess'] })
    expect((await m.as.mutation(api.tour.clear, {})).requested.map((r) => r.slug)).toEqual(['tour-menu', 'tour-chess', 'tour-drums'])
  })

  test('a personal publication committed after tour inspection survives both finish and cleanup', async () => {
    const t = backend()
    const m = await machineOf(t, 'tour-reauthored')
    await make(m, 'checklist', '{"added":[],"note":""}')
    // The personal publish starts first, but commits after the tour checked the mark.
    const personal = await m.as.action(api.publish.begin, { slug: 'tour-checklist', title: 'A checklist', files: page })
    const tour = await start(m, 'checklist', '{"added":[],"note":""}')
    await finish(m, personal)
    await m.as.mutation(api.state.patch, { slug: 'tour-checklist', patch: '{"added":["Umbrella"],"note":"keep","extra":true}', replace: true })
    const before = await m.as.query(api.artifacts.get, { slug: 'tour-checklist' })
    const state = await m.as.query(api.state.get, { slug: 'tour-checklist' })
    await expect(finish(m, tour)).rejects.toThrow('Nothing was replaced')
    expect(await m.as.mutation(api.tour.clear, {})).toEqual({
      requested: [],
      kept: ['tour-checklist'],
      seen: 0,
    })
    expect(await m.as.query(api.artifacts.get, { slug: 'tour-checklist' })).toEqual({
      ...before,
      versions: before.versions.filter((v) => v.n !== tour.version),
    })
    expect(await m.as.query(api.state.get, { slug: 'tour-checklist' })).toEqual(state)
    expect(await t.run((ctx) => ctx.db.query('starts').collect())).toEqual([])
    expect((await t.run((ctx) => ctx.db.query('tallies').first()))?.stagingCount).toBe(0)
  })

  test('a newer state revision refuses a stale reset and commits neither its content nor menu progress', async () => {
    const t = backend()
    const m = await machineOf(t, 'tour-state-race')
    await make(m, 'menu', '{"status":"open","picked":"","seen":[]}')
    const page = await make(m, 'chess', '{"reply":"","note":""}')
    const pending = await start(m, 'chess', '{"reply":"","note":""}')
    await m.as.mutation(api.state.patch, { slug: 'tour-chess', patch: '{"reply":"e7e5","note":"keep this answer"}' })
    const state = await m.as.query(api.state.get, { slug: 'tour-chess' })
    const menu = await m.as.query(api.state.get, { slug: 'tour-menu' })
    await expect(finish(m, pending)).rejects.toThrow('Nothing was replaced')
    expect((await m.as.query(api.artifacts.get, { slug: 'tour-chess' })).version).toBe(page.version)
    expect(await m.as.query(api.state.get, { slug: 'tour-chess' })).toEqual(state)
    expect(await m.as.query(api.state.get, { slug: 'tour-menu' })).toEqual(menu)
  })

  test.each(['menu', 'chess', 'done'])('a saved navigation attempt on %s survives a stale tour reset', async (name) => {
    const t = backend()
    const m = await machineOf(t, `tour-navigation-${name}`)
    const p = await person(t, `tour-navigation-${name}`)
    const showing = await make(m, name)
    const pending = await start(m, name)
    const attempt = { version: showing.version, attempt: 2, attempt_display: 'page-load-b' }
    await p.browser.mutation(api.state.storeSet, { artifactId: showing.artifactId, key: 'tour-navigation', value: JSON.stringify(attempt) })
    const state = await m.as.query(api.state.get, { slug: `tour-${name}` })
    await expect(finish(m, pending)).rejects.toThrow('Nothing was replaced')
    expect(await m.as.query(api.state.get, { slug: `tour-${name}` })).toEqual(state)
    expect(JSON.parse(state.json)[STORE_KEY]['tour-navigation']).toEqual(attempt)
    expect((await m.as.query(api.artifacts.get, { slug: `tour-${name}` })).version).toBe(showing.version)
    if (name === 'menu') {
      await make(m, 'drums')
      const progressed = JSON.parse((await m.as.query(api.state.get, { slug: 'tour-menu' })).json)
      expect(progressed[STORE_KEY]['tour-navigation']).toEqual(attempt)
      expect(progressed.seen).toEqual(['drums'])
    }
    // A fresh showing has its own version, so its counter may start again.
    const next = await make(m, name)
    expect(next.version).toBeGreaterThan(showing.version)
    expect(JSON.parse((await m.as.query(api.state.get, { slug: `tour-${name}` })).json)[STORE_KEY]).toBeUndefined()
  })

  test('progress added during a menu upload survives a stale menu reset', async () => {
    const t = backend()
    const m = await machineOf(t, 'tour-menu-progress-race')
    await make(m, 'menu', '{"status":"open","picked":"","seen":[]}')
    const pending = await start(m, 'menu', '{"status":"open","picked":"","seen":[]}')
    await make(m, 'chess', '{"reply":"","note":""}')
    const state = await m.as.query(api.state.get, { slug: 'tour-menu' })
    await expect(finish(m, pending)).rejects.toThrow('Nothing was replaced')
    expect(await m.as.query(api.state.get, { slug: 'tour-menu' })).toEqual(state)
    expect(await m.as.query(api.tour.seen, {})).toEqual({ seen: ['chess'] })
  })

  test('clearing every marked page preserves an identified tour waiter and personal pages', async () => {
    const t = backend()
    const m = await machineOf(t, 'tour-clear-all')
    await m.as.mutation(api.tour.wait, { waitId: 'waiting-command', first: true })
    const waiting = await m.as.query(api.tour.get, {})
    for (const name of ['start', 'menu', 'whiteboard', 'chess', 'checklist', 'drums', 'button', 'done']) await make(m, name)
    await publish(m, 'tour-of-my-project')
    expect(await m.as.mutation(api.tour.clear, {})).toEqual({
      requested: ['tour-start', 'tour-menu', 'tour-whiteboard', 'tour-chess', 'tour-checklist', 'tour-drums', 'tour-button', 'tour-done'].map((slug) => ({
        slug,
        job: expect.any(String),
      })),
      kept: [],
      seen: 5,
    })
    expect((await m.as.query(api.artifacts.list, {})).map((p) => p.slug)).toEqual(['tour-of-my-project'])
    expect((await m.as.query(api.tour.get, {})).waitingUntil).toBe(waiting.waitingUntil)
    expect(await m.as.mutation(api.tour.wait, { waitId: 'waiting-command' })).toEqual({ asked: false })
    expect((await m.as.query(api.tour.get, {})).doneAt).not.toBeNull()
  })

  test('a menu replaced during a step upload keeps all its personal state and supplies no progress', async () => {
    const t = backend()
    const m = await machineOf(t, 'tour-menu-race')
    await make(m, 'menu', '{"status":"open","picked":"","seen":[]}')
    const pending = await start(m, 'chess', '{"reply":"","note":""}')
    await publish(m, 'tour-menu', { title: 'The It tour' })
    await m.as.mutation(api.state.patch, { slug: 'tour-menu', patch: '{"status":"open","picked":"","seen":["Kyoto","Lima"]}', replace: true })
    const state = await m.as.query(api.state.get, { slug: 'tour-menu' })
    await finish(m, pending)
    expect(await m.as.query(api.state.get, { slug: 'tour-menu' })).toEqual(state)
    expect(await m.as.query(api.tour.seen, {})).toEqual({ seen: [] })
    expect(await m.as.mutation(api.tour.clear, {})).toEqual({
      requested: ['tour-chess'].map((slug) => ({ slug, job: expect.any(String) })),
      kept: ['tour-menu'],
      seen: 0,
    })
  })

  test.each(['take', 'shared take', 'shared transfer', 'rollback'] as const)('%s revokes tour ownership and a pending tour cannot restore it', async (how) => {
    const t = backend()
    const m = await machineOf(t, `tour-${how}`)
    const mine = { harness: 'pi', id: 'conversation-1' }
    await publish(m, 'tour-chess', { tour: 'chess', state: '{"reply":"","note":""}', session: mine })
    const pending = await start(m, 'chess')
    if (how === 'take') expect(await m.as.mutation(api.artifacts.take, { slug: 'tour-chess', session: mine })).toEqual({ took: false })
    else if (how === 'rollback') await m.as.mutation(api.artifacts.rollback, { slug: 'tour-chess', version: 1 })
    else
      expect(
        await t.run(async (ctx) => takePage(ctx, (await ctx.db.get(pending.artifactId))!, (await ctx.db.get(m.id))!, how === 'shared take' ? mine : SESSION)),
      ).toEqual({ took: how === 'shared transfer' })
    await expect(finish(m, pending)).rejects.toThrow('Nothing was replaced')
    expect((await m.as.mutation(api.tour.clear, {})).kept).toEqual(['tour-chess'])
    await expect(start(m, 'chess')).rejects.toThrow('tour does not own')
  })

  test('a tour page that no conversation has stays the tour’s when it is given to its first conversation', async () => {
    const t = backend()
    const m = await machineOf(t, 'tour-unowned')
    const mine = { harness: 'opencode', id: 'ses_after_restart' }
    // Made by an OpenCode that had not loaded It's add-on, so in no conversation
    const made = await publish(m, 'tour-chess', { tour: 'chess', state: '{"reply":"","note":""}' })
    expect(await m.as.mutation(api.artifacts.take, { artifactId: made.artifactId, session: mine, unowned: true })).toEqual({ took: true })
    expect((await t.run((ctx) => ctx.db.get(made.artifactId)))!.tour).not.toBeNull()
    // The tour carries on with it in that conversation
    const pending = await start(m, 'chess')
    await finish(m, pending)
    expect((await m.as.query(api.artifacts.get, { slug: 'tour-chess' })).session).toEqual(mine)
  })

  test('reusing an id after deletion never gives the replacement an old tour mark', async () => {
    const t = backend()
    const m = await machineOf(t, 'tour-reused')
    const pending = await start(m, 'chess')
    await m.as.mutation(api.artifacts.remove, { slug: 'tour-chess' })
    await publish(m, 'tour-chess', { title: 'A chessboard', state: '{"reply":"","note":""}' })
    const before = await m.as.query(api.artifacts.get, { slug: 'tour-chess' })
    await expect(finish(m, pending)).rejects.toThrow('No such page')
    expect((await m.as.mutation(api.tour.clear, {})).kept).toEqual(['tour-chess'])
    expect(await m.as.query(api.artifacts.get, { slug: 'tour-chess' })).toEqual(before)
  })

  test('a picture is written for an action only where it was done on the tour’s first page as the machine that asks published it', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const other = await machineOf(t, 'alice', 'desk')
    let clicks = 0
    const click = async (artifactId: any, contentVersion: number) =>
      (
        await alice.browser.mutation(api.actions.submit, {
          artifactId,
          displayKey: displayKey('alice'),
          envelope: envelope(`click-${String(++clicks).padStart(4, '0')}`, { contentVersion }),
        })
      ).actionId as string
    const may = (who: Awaited<ReturnType<typeof machineOf>>, id: string) => who.as.query(api.tour.picture, { id })
    // It's own first page of the tour, as this machine published it with `it tour show start`
    const own = await publish(m, 'tour-start', { tour: 'start', state: '{}' })
    const onOwn = await click(own.artifactId, own.version)
    expect(await may(m, onOwn)).toBe(true)
    // Another of the person's machines did not publish it
    expect(await may(other, onOwn)).toBe(false)
    // Another machine publishes over it as the tour's: the page stays the tour's and this machine's, and what is done on that version is not this machine's to write
    const over = await publish(other, 'tour-start', { tour: 'start', state: '{}' })
    const onOver = await click(own.artifactId, over.version)
    expect(await may(m, onOver)).toBe(false)
    expect(await may(other, onOver)).toBe(true)
    // An agent's own page under the tour's id, published as any page is
    const agents = await publish(m, 'tour-start')
    const onAgents = await click(own.artifactId, agents.version)
    expect(await may(m, onAgents)).toBe(false)
    expect(await may(other, onAgents)).toBe(false)
    // What was done on It's own version before then still is
    expect(await may(m, onOwn)).toBe(true)
    // A version that the screen says it showed and that is no version of the page
    expect(await may(m, await click(own.artifactId, 99))).toBe(false)
    // Another page of the tour, published as the tour's, is not its first page
    const chess = await publish(m, 'tour-chess', { tour: 'chess', state: '{"reply":"","note":""}' })
    expect(await may(m, await click(chess.artifactId, chess.version))).toBe(false)
    // An action of nobody's, and one of another person's
    expect(await may(m, 'not an id')).toBe(false)
    const bob = await person(t, 'bob')
    const bobs = await machineOf(t, 'bob')
    const theirs = await publish(bobs, 'tour-start', { tour: 'start', state: '{}' })
    const onTheirs = (
      await bob.browser.mutation(api.actions.submit, {
        artifactId: theirs.artifactId,
        displayKey: displayKey('bob'),
        envelope: envelope('click-bob1', { contentVersion: theirs.version }),
      })
    ).actionId as string
    expect(await may(bobs, onTheirs)).toBe(true)
    expect(await may(m, onTheirs)).toBe(false)
    // And only a machine asks
    expect(await code(alice.browser.query(api.tour.picture, { id: onOwn }))).toBe('forbidden')
  })

  test('tour ownership rejects unknown names and callers without machine authority', async () => {
    const t = backend()
    const m = await machineOf(t, 'tour-authority')
    const p = await person(t, 'tour-authority')
    await expect(start(m, 'personal')).rejects.toThrow('known tour page')
    await expect(m.as.action(api.publish.begin, { slug: 'personal', title: 'Page', files: page, tour: 'menu', state: '{}' })).rejects.toThrow('known tour page')
    await expect(p.browser.mutation(api.tour.clear, {})).rejects.toThrow('Only an enrolled machine')
    await expect(p.browser.query(api.tour.seen, {})).rejects.toThrow('Only an enrolled machine')
  })
})

describe('state', () => {
  test('a patch merges, null deletes, replace replaces, and a stale base is refused', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    await publish(m, 'plan')
    const patch = (value: unknown, extra: Record<string, unknown> = {}) =>
      m.as.mutation(api.state.patch, { slug: 'plan', patch: JSON.stringify(value), ...extra })
    await patch({ a: 1, nested: { x: 1, y: 2 } })
    expect((await patch({ nested: { y: null, z: 3 } })).revision).toBe(2)
    expect(await stateOf(alice.browser, 'plan')).toEqual({ a: 1, nested: { x: 1, z: 3 } })
    expect(await code(patch({ a: 2 }, { baseRevision: 1 }))).toBe('conflict')
    await patch({ only: true }, { replace: true, baseRevision: 2 })
    expect(await stateOf(alice.browser, 'plan')).toEqual({ only: true })
    expect(await code(patch({ big: 'x'.repeat(LIMITS.stateBytes) }))).toBe('limit')
    expect(await code(patch([1, 2], { replace: true }))).toBe('invalid')
    expect(await code(m.as.mutation(api.state.patch, { slug: 'plan', patch: 'not json' }))).toBe('invalid')
  })

  test('state may use any keys a page likes: other alphabets, a leading dollar or underscore', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const p = await publish(m, 'plan', { state: '{"進捗":1}' })
    await m.as.mutation(api.state.patch, { slug: 'plan', patch: '{"$ref":{"_id":"x"},"":"empty key","__proto__":{"polluted":true}}' })
    expect(await stateOf(alice.browser, 'plan')).toEqual({ 進捗: 1, $ref: { _id: 'x' }, '': 'empty key' })
    await alice.browser.mutation(api.actions.submit, {
      artifactId: p.artifactId,
      displayKey: displayKey('alice'),
      envelope: envelope('click-0001', { payload: '{"名前":"值","$set":1}' }),
    })
    expect((await m.as.query(api.delivery.waiting, { slug: 'plan' }))[0]!.payload).toBe('{"名前":"值","$set":1}')
  })

  test('what was sent to the bell about a page goes from the bell when the page is removed, and what was sent about another stays', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    await publish(m, 'tour-whiteboard')
    await publish(m, 'plan')
    const key = displayKey('alice')
    const about = await m.as.mutation(api.notifications.send, {
      text: 'Drew on yours. Next when you have had a look.',
      slug: 'tour-whiteboard',
      buttons: [{ label: 'Next', action: 'next' }],
    })
    const other = await m.as.mutation(api.notifications.send, { text: 'Deploy?', slug: 'plan' })
    const none = await m.as.mutation(api.notifications.send, { text: 'Done.' })
    const shown = async () => (await alice.browser.query(api.notifications.list, { key })).map((n) => n.id).sort()
    expect(await shown()).toEqual([about.id, other.id, none.id].sort())
    await m.as.mutation(api.artifacts.remove, { slug: 'tour-whiteboard' })
    expect(await shown()).toEqual([other.id, none.id].sort())
  })

  test('and so it does however much has been sent to the bell since', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    await publish(m, 'plan')
    await publish(m, 'other')
    const key = displayKey('alice')
    const about = await m.as.mutation(api.notifications.send, { text: 'Deploy?', slug: 'plan', buttons: [{ label: 'Approve', action: 'approve' }] })
    const kept = await m.as.mutation(api.notifications.send, { text: 'Read this.', slug: 'other', buttons: [{ label: 'Read', action: 'read' }] })
    // Three hundred more since, each of them put away by now
    await t.run(async (ctx) => {
      const now = Date.now()
      for (let i = 1; i <= 300; i++)
        await ctx.db.insert('notifications', { userId: alice.user as never, text: `Note ${i}`, sticky: false, createdAt: now + i, dismissedAt: now + i })
    })
    const shown = async () => (await alice.browser.query(api.notifications.list, { key })).map((n) => n.id).sort()
    expect(await shown()).toEqual([about.id, kept.id].sort())
    await m.as.mutation(api.artifacts.remove, { slug: 'plan' })
    // Left there, it would offer a button that can only answer that the page is gone
    expect(await shown()).toEqual([kept.id])
    expect(await code(alice.browser.mutation(api.notifications.answer, { id: about.id, action: 'approve', displayKey: key }))).toBe('not_found')
  })

  test('when the page’s agent last changed the page is said, and what the page stores for itself does not count as that', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const p = await publish(m, 'plan', { state: '{"count":0}' })
    const answered = async () => (await alice.browser.query(api.artifacts.get, { slug: 'plan' })).answeredAt
    const published = await answered()
    expect(published).toBeGreaterThan(0)
    // The page keeping something for itself is not its agent answering
    vi.setSystemTime(Date.now() + 5000)
    await alice.browser.mutation(api.state.storeSet, { artifactId: p.artifactId, key: 'draft', value: '"kept"' })
    expect(await answered()).toBe(published)
    // The agent writing the state is
    vi.setSystemTime(Date.now() + 5000)
    await m.as.mutation(api.state.patch, { slug: 'plan', patch: '{"count":1}' })
    expect(await answered()).toBe(Date.now())
    // And so is its publishing the page again
    vi.setSystemTime(Date.now() + 5000)
    await publish(m, 'plan')
    expect(await answered()).toBe(Date.now())
  })

  test('the list of pages reads no workspace’s own record, however many there are, and gives the page changed last first', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    // By their ids they stand in another order than by when each was changed
    for (const slug of ['plan', '0-first', 'zebra', 'plan']) {
      await publish(m, slug)
      vi.setSystemTime(Date.now() + 5000)
    }
    const { user } = alice
    await t.run(async (ctx) => {
      const now = Date.now()
      for (let n = 0; n < 30; n++) {
        const own = { slug: pageSlugOf(`w${String(n).padStart(32, 'a')}`), title: '', lastVersion: 0, bytes: 0, createdAt: now, updatedAt: now }
        const page = await ctx.db.insert('artifacts', { userId: user as never, machineId: m.id as never, ...own })
        const times = { createdAt: now, updatedAt: now, archivedAt: now }
        const of = { key: own.slug.slice(1), machineId: m.id as never, harness: 'claude-code', folder: '/home/alice', title: 'Done', clientId: `start-${n}` }
        await ctx.db.patch(page, { workspace: await ctx.db.insert('workspaces', { userId: user as never, page, ...of, ...times }) })
      }
    })
    const { got, read } = await t.run(async (ctx) => {
      const { db, read } = watched(ctx.db)
      const identity = { issuer: SITE, subject: user, kind: 'browser', sid: alice.session }
      return {
        got: await (listQuery as any)._handler({ ...ctx, db, auth: { getUserIdentity: async () => identity } }, {}),
        read: read.flatMap((row) => (row.slug === undefined ? [] : [row.slug])),
      }
    })
    expect(got.map((a: { slug: string }) => a.slug)).toEqual(['plan', 'zebra', '0-first'])
    expect([...read].sort()).toEqual(['0-first', 'plan', 'zebra'])
  })

  test('a page asked for without its history, as a screen that shows it asks, is told how its state stands without the state or any version’s list of files being read', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    await publish(m, 'plan', { state: '{"count":0}' })
    await publish(m, 'plan')
    vi.setSystemTime(Date.now() + 5000)
    await m.as.mutation(api.state.patch, { slug: 'plan', patch: '{"count":1}' })
    const changed = Date.now()
    vi.setSystemTime(Date.now() + 5000)
    // The page keeps something for itself afterwards, which is no answer of its agent's
    const p = await alice.browser.query(api.artifacts.get, { slug: 'plan' })
    await alice.browser.mutation(api.state.storeSet, { artifactId: p.id, key: 'draft', value: '"kept"' })
    const asked = (args: Record<string, unknown>) =>
      t.run(async (ctx) => {
        const { db, read } = watched(ctx.db)
        const identity = { issuer: SITE, subject: alice.user, kind: 'browser', sid: alice.session }
        const got = await (pageQuery as any)._handler({ ...ctx, db, auth: { getUserIdentity: async () => identity } }, args)
        return { got, states: read.filter((row) => typeof row.json === 'string').length, lists: read.filter((row) => Array.isArray(row.files)).length }
      })
    const light = await asked({ slug: 'plan', history: false })
    expect([light.states, light.lists]).toEqual([0, 0])
    expect(light.got).toMatchObject({ version: 2, stateRevision: 3, answeredAt: changed, versions: [] })
    // Asked for whole, as `it read` asks, it comes with its versions, and says the same of its state
    const whole = await asked({ slug: 'plan' })
    expect(whole.got.versions.map((x: { n: number }) => x.n)).toEqual([2, 1])
    expect(whole.got).toMatchObject({ stateRevision: 3, answeredAt: changed })
    expect(whole.states).toBe(0)
    // A page whose state was last written before that time was kept beside its revision has it read from the state, until it is written again
    await t.run(async (ctx) => {
      for (const r of await ctx.db.query('revisions').collect()) await ctx.db.replace(r._id, { artifactId: r.artifactId, revision: r.revision })
    })
    const older = await asked({ slug: 'plan', history: false })
    expect(older.got).toMatchObject({ stateRevision: 3, answeredAt: changed })
    expect(older.states).toBe(1)
    await m.as.mutation(api.state.patch, { slug: 'plan', patch: '{"count":2}' })
    const again = await asked({ slug: 'plan', history: false })
    expect(again.got).toMatchObject({ stateRevision: 4, answeredAt: Date.now() })
    expect(again.states).toBe(0)
  })

  test('a page can only write under its own key, and what it stores under a name replaces what was there', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const p = await publish(m, 'plan', { state: '{"status":"draft"}' })
    const store = (key: string, value: unknown) => alice.browser.mutation(api.state.storeSet, { artifactId: p.artifactId, key, value: JSON.stringify(value) })
    await store('draft', { text: 'hello', extra: 1 })
    await store('draft', { text: 'again' })
    await store('status', 'hijacked')
    const json = await stateOf(alice.browser, 'plan')
    expect(json.status).toBe('draft')
    expect(json[STORE_KEY]).toEqual({ draft: { text: 'again' }, status: 'hijacked' })
    await store('draft', null)
    expect((await stateOf(alice.browser, 'plan'))[STORE_KEY]).toEqual({ status: 'hijacked' })
    for (const key of ['__proto__ x', 'a.b', '', 'x'.repeat(65), '__proto__', 'constructor', 'prototype']) expect(await code(store(key, 1))).toBe('invalid')
    expect(await code(alice.browser.mutation(api.state.storeSet, { artifactId: p.artifactId, key: 'k', value: 'not json' }))).toBe('invalid')
  })

  test('a publish whose starting state, with what the page stored for itself, would be over the limit is refused whole', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    // Published with no state, and the page then keeps a draft of its own
    const p = await publish(m, 'plan')
    await alice.browser.mutation(api.state.storeSet, { artifactId: p.artifactId, key: 'draft', value: JSON.stringify('d'.repeat(32_000)) })
    // A starting state that is within the limit by itself, and not together with the draft
    const start = JSON.stringify({ text: 'x'.repeat(LIMITS.stateBytes - 2_000) })
    expect(new TextEncoder().encode(start).length).toBeLessThanOrEqual(LIMITS.stateBytes)
    const begun = await m.as.action(api.publish.begin, { slug: 'plan', title: 'Title of plan', files: page, state: start })
    expect(await code(m.as.action(api.publish.finish, { artifactId: begun.artifactId, version: begun.version }))).toBe('limit')
    dropWhatAFailedCallScheduled()
    // Nothing of it was kept: the page is as it was, and can still be changed
    const now = await stateOf(alice.browser, 'plan')
    expect(Object.keys(now)).toEqual([STORE_KEY])
    expect(new TextEncoder().encode(JSON.stringify(now)).length).toBeLessThan(LIMITS.stateBytes)
    expect(await code(m.as.mutation(api.state.patch, { slug: 'plan', patch: '{"status":"fine"}' }))).toBe('ok')
    expect((await m.as.query(api.artifacts.get, { slug: 'plan' })).version).toBe(1)
  })
})

describe('what a page keeps for itself, and how its displays are told of it', () => {
  type Who = ReturnType<T['withIdentity']>
  const live = (who: Who, artifactId: Id<'artifacts'>, since?: number) => who.query(api.state.live, { artifactId, ...(since === undefined ? {} : { since }) })
  const keep = (who: Who, artifactId: Id<'artifacts'>, changes: Record<string, unknown>) =>
    who.mutation(api.state.store, { artifactId, changes: Object.entries(changes).map(([key, value]) => ({ key, value: JSON.stringify(value) })) })
  /** What a display is sent of what the page keeps, in the order of the names. */
  const sorted = (kept: [string, string | null][] | undefined) => [...(kept ?? [])].sort(([a], [b]) => a.localeCompare(b))
  const keptRecords = (t: T) => t.run((ctx) => ctx.db.query('stored').collect())

  test('several values are kept in one write, and a display is sent only what changed since the revision it has', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const p = await publish(m, 'plan', { state: '{"status":"draft"}' })
    const first = await live(alice.browser, p.artifactId)
    expect(first).toEqual({ revision: first.revision, whole: true, state: '{"status":"draft"}', kept: [] })
    const one = await keep(alice.browser, p.artifactId, { a: 1, b: { x: 1 } })
    expect(one.revision).toBe(first.revision + 1)
    // Only the page's own values changed, and only they are sent
    const since = await live(alice.browser, p.artifactId, first.revision)
    expect(since.state).toBeUndefined()
    expect(sorted(since.kept)).toEqual([
      ['a', '1'],
      ['b', '{"x":1}'],
    ])
    // Asked again with the revision it was given, it is given that revision alone
    expect(await live(alice.browser, p.artifactId, one.revision)).toEqual({ revision: one.revision })
    // A value taken away is sent as nothing, beside one that was set
    const two = await keep(alice.browser, p.artifactId, { a: null, c: 'c' })
    expect(sorted((await live(alice.browser, p.artifactId, one.revision)).kept)).toEqual([
      ['a', null],
      ['c', '"c"'],
    ])
    // A value set again to what it is changes nothing, and moves the revision on not at all
    expect(await keep(alice.browser, p.artifactId, { c: 'c' })).toEqual({ revision: two.revision })
    expect(await live(alice.browser, p.artifactId, two.revision)).toEqual({ revision: two.revision })
    // What the agent changes is sent whole, and alone
    await m.as.mutation(api.state.patch, { slug: 'plan', patch: '{"status":"done"}' })
    const agent = await live(alice.browser, p.artifactId, two.revision)
    expect(agent).toEqual({ revision: two.revision + 1, state: '{"status":"done"}', kept: [] })
    // The agent reads the state whole, with what the page keeps under its own key, and an export holds it the same
    const whole = { status: 'done', [STORE_KEY]: { b: { x: 1 }, c: 'c' } }
    expect(await stateOf(m.as, 'plan')).toEqual(whole)
    expect((await m.as.query(api.state.get, { slug: 'plan' })).revision).toBe(agent.revision)
    expect(JSON.parse((await alice.browser.query(api.account.exportPage, { artifactId: p.artifactId })).state)).toEqual(whole)
    // A display that says it has a revision the page never reached is sent the whole state
    const ahead = await live(alice.browser, p.artifactId, agent.revision + 5)
    expect(ahead).toMatchObject({ revision: agent.revision, whole: true, state: '{"status":"done"}' })
    expect(sorted(ahead.kept)).toEqual([
      ['b', '{"x":1}'],
      ['c', '"c"'],
    ])
    // The agent's part of the record holds nothing of what the page keeps
    const [record] = await t.run((ctx) => ctx.db.query('states').collect())
    expect(JSON.parse(record!.json)).toEqual({ status: 'done' })
  })

  test('a write that would hold more than a page may is refused and changes nothing, and one that holds less goes through', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const p = await publish(m, 'plan')
    await keep(alice.browser, p.artifactId, { k0: 1, k1: 1 })
    // As many names as a page may keep a value under, as the page's record counts them (the stand-in
    // backend these tests run on takes too long to be given five thousand), and one more
    await t.run(async (ctx) => {
      for (const r of await ctx.db.query('revisions').collect()) if (r.artifactId === p.artifactId) await ctx.db.patch(r._id, { keys: LIMITS.storeKeys })
    })
    const full = (await live(alice.browser, p.artifactId)).revision
    expect(await code(keep(alice.browser, p.artifactId, { over: 1 }))).toBe('limit')
    expect((await live(alice.browser, p.artifactId)).revision).toBe(full)
    // A write that sets more at once than one write may is refused before anything is read
    const tooMany = Object.fromEntries(Array.from({ length: LIMITS.storeKeysAtOnce + 1 }, (_, i) => [`k${i}`, 2]))
    expect(await code(keep(alice.browser, p.artifactId, tooMany))).toBe('invalid')
    // Changing a value that is there, and taking one away, still go through
    expect(await code(keep(alice.browser, p.artifactId, { k0: 2, k1: null }))).toBe('ok')
    expect(await code(keep(alice.browser, p.artifactId, { over: 1 }))).toBe('ok')

    // And by size: values of nearly the most a value may be, until the state is full
    const q = await publish(m, 'big')
    const big = (i: number) => `${i}`.padEnd(LIMITS.storeValueBytes - 100, 'z')
    let i = 0
    while ((await code(keep(alice.browser, q.artifactId, { [`v${i}`]: big(i) }))) === 'ok') i++
    expect(i).toBe(Math.floor((LIMITS.stateBytes - 12) / (LIMITS.storeValueBytes - 100 + 8)))
    const revision = (await live(alice.browser, q.artifactId)).revision
    expect(await code(keep(alice.browser, q.artifactId, { [`v${i}`]: big(i) }))).toBe('limit')
    expect((await live(alice.browser, q.artifactId)).revision).toBe(revision)
    expect(await code(keep(alice.browser, q.artifactId, { v0: 'small' }))).toBe('ok')
    // Nor may the agent's part grow past what is left
    expect(await code(m.as.mutation(api.state.patch, { slug: 'big', patch: JSON.stringify({ text: 'x'.repeat(64 * 1024) }) }))).toBe('limit')
  })

  test('names taken away are kept a while, and past that a display further behind is sent the whole state', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const p = await publish(m, 'plan')
    const names = (from: number, count: number, value: unknown) => Object.fromEntries(Array.from({ length: count }, (_, i) => [`n${from + i}`, value]))
    for (const from of [0, 500, 1000]) await keep(alice.browser, p.artifactId, names(from, 500, 1))
    // Taken away, a thousand of them are kept with no value, and a display that is behind is told which went
    const before = (await live(alice.browser, p.artifactId)).revision
    await keep(alice.browser, p.artifactId, names(0, 500, null))
    await keep(alice.browser, p.artifactId, names(500, 500, null))
    const told = await live(alice.browser, p.artifactId, before)
    expect(told.whole).toBeUndefined()
    expect(told.kept?.filter(([, json]) => json === null)).toHaveLength(1000)
    expect((await keptRecords(t)).filter((r) => r.gone)).toHaveLength(1000)
    // One more and they all go: a display from before then is sent the whole state, which has none of them
    const now = await keep(alice.browser, p.artifactId, names(1000, 1, null))
    expect((await keptRecords(t)).filter((r) => r.gone)).toHaveLength(0)
    const behind = await live(alice.browser, p.artifactId, before)
    expect(behind).toMatchObject({ revision: now.revision, whole: true })
    expect(behind.kept).toHaveLength(499)
    // A display that was up to date is sent what changed after, as before
    await keep(alice.browser, p.artifactId, { n1001: null })
    expect(await live(alice.browser, p.artifactId, now.revision)).toEqual({ revision: now.revision + 1, kept: [['n1001', null]] })
  }, 30_000)

  test('what a page kept inside a state written before each value had a record of its own is moved out, and nothing of it is lost', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const p = await publish(m, 'plan', { state: '{"status":"draft"}' })
    // A state as one was written before: what the page kept is inside it, and the record of
    // its revision says nothing of how much the page keeps
    await t.run(async (ctx) => {
      const [s] = await ctx.db.query('states').collect()
      // An agent could keep a value there under any name, and a page could read it by that name
      await ctx.db.patch(s!._id, { json: JSON.stringify({ status: 'draft', [STORE_KEY]: { draft: 'd', n: 1, 'a name of the agent’s': 2 } }), revision: 7 })
      for (const r of await ctx.db.query('revisions').collect()) await ctx.db.replace(r._id, { artifactId: r.artifactId, revision: 7 })
    })
    expect(await stateOf(m.as, 'plan')).toEqual({ status: 'draft', [STORE_KEY]: { draft: 'd', n: 1, 'a name of the agent’s': 2 } })
    const shown = await live(alice.browser, p.artifactId, 7)
    expect(shown).toMatchObject({ revision: 7 })
    const whole = await live(alice.browser, p.artifactId)
    expect(whole).toMatchObject({ revision: 7, whole: true, state: '{"status":"draft"}' })
    expect(sorted(whole.kept)).toEqual([
      ['a name of the agent’s', '2'],
      ['draft', '"d"'],
      ['n', '1'],
    ])
    // The first write moves it out, at the write's revision, and changes what it says it changes
    expect(await keep(alice.browser, p.artifactId, { n: 2 })).toEqual({ revision: 8 })
    expect(await stateOf(m.as, 'plan')).toEqual({ status: 'draft', [STORE_KEY]: { draft: 'd', n: 2, 'a name of the agent’s': 2 } })
    expect(sorted((await live(alice.browser, p.artifactId, 7)).kept)).toEqual([
      ['a name of the agent’s', '2'],
      ['draft', '"d"'],
      ['n', '2'],
    ])
    const [record] = await t.run((ctx) => ctx.db.query('states').collect())
    expect(JSON.parse(record!.json)).toEqual({ status: 'draft' })
    // The same is so where the agent is the first to write
    const q = await publish(m, 'other', { state: '{"a":1}' })
    await t.run(async (ctx) => {
      const s = (await ctx.db.query('states').collect()).find((x) => x.artifactId === q.artifactId)!
      await ctx.db.patch(s._id, { json: JSON.stringify({ a: 1, [STORE_KEY]: { kept: true } }) })
      for (const r of await ctx.db.query('revisions').collect())
        if (r.artifactId === q.artifactId) await ctx.db.replace(r._id, { artifactId: r.artifactId, revision: r.revision })
    })
    await m.as.mutation(api.state.patch, { slug: 'other', patch: '{"a":2}' })
    expect(await stateOf(m.as, 'other')).toEqual({ a: 2, [STORE_KEY]: { kept: true } })
  })

  test('a value an older state kept for its page under a name no page may store under now is kept all the same, and only what is written from now on is held to the rules', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const p = await publish(m, 'plan', { state: '{"status":"draft"}' })
    // Written whole, as a replacing patch or a starting state wrote it before: names that every object has among them
    const older = '{"status":"draft","_page":{"prototype":1,"constructor":{"c":2},"__proto__":{"x":3},"draft":"d"}}'
    await t.run(async (ctx) => {
      const [s] = await ctx.db.query('states').collect()
      await ctx.db.patch(s!._id, { json: older, revision: 7 })
      for (const r of await ctx.db.query('revisions').collect()) await ctx.db.replace(r._id, { artifactId: r.artifactId, revision: 7 })
    })
    /** The names of what the page keeps, as the agent reads it, and that each is a value of the page's own and not what its object is made from. */
    const read = async () => {
      const kept = JSON.parse((await m.as.query(api.state.get, { slug: 'plan' })).json)[STORE_KEY]
      return {
        names: Object.keys(kept).sort(),
        own: Object.getPrototypeOf(kept) === Object.prototype && Object.getOwnPropertyDescriptor(kept, '__proto__')?.value?.x === 3,
      }
    }
    expect(await read()).toEqual({ names: ['__proto__', 'constructor', 'draft', 'prototype'], own: true })
    expect((await live(alice.browser, p.artifactId)).kept?.map(([key]) => key).sort()).toEqual(['__proto__', 'constructor', 'draft', 'prototype'])
    // Moved out by the first write, and nothing of it lost
    await keep(alice.browser, p.artifactId, { n: 2 })
    expect(await read()).toEqual({ names: ['__proto__', 'constructor', 'draft', 'n', 'prototype'], own: true })
    expect((await keptRecords(t)).map((r) => r.key).sort()).toEqual(['__proto__', 'constructor', 'draft', 'n', 'prototype'])
    // What is written from now on, by the page, by the agent or as a page's starting state, is held to the names a page may store under
    expect(await code(keep(alice.browser, p.artifactId, { prototype: 2 }))).toBe('invalid')
    expect(await code(m.as.mutation(api.state.patch, { slug: 'plan', patch: '{"_page":{"constructor":1}}' }))).toBe('invalid')
    for (const state of ['{"_page":{"prototype":1}}', '{"_page":{"a b":1}}', '{"_page":5}'])
      expect(await code(m.as.action(api.publish.begin, { slug: 'next', title: 'Title of next', files: page, state }))).toBe('invalid')
    const fine = await publish(m, 'next', { state: '{"status":"new","_page":{"a":1}}' })
    expect(await stateOf(m.as, 'next')).toEqual({ status: 'new', [STORE_KEY]: { a: 1 } })
    expect(fine.version).toBe(1)
    // And the agent can still take them away
    await m.as.mutation(api.state.patch, { slug: 'plan', patch: '{"status":"plain"}', replace: true })
    expect(await stateOf(m.as, 'plan')).toEqual({ status: 'plain' })
  })

  test('a page whose record of its revision is from before It counted what the page keeps, or missing, is at the later of that record and its state, however the revision is asked for', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const p = await publish(m, 'plan', { title: 'Approve the plan', state: '{"plan":"A"}', session: SESSION })
    const click = (id: string, baseStateRevision: number) =>
      alice.browser.mutation(api.actions.submit, {
        artifactId: p.artifactId,
        displayKey: displayKey('alice'),
        envelope: envelope(id, { contentVersion: 1, baseStateRevision }),
      })
    // A record behind its state, which no It writes and data from elsewhere can hold
    await t.run(async (ctx) => {
      const [s] = await ctx.db.query('states').collect()
      await ctx.db.patch(s!._id, { revision: 9 })
      for (const r of await ctx.db.query('revisions').collect()) await ctx.db.replace(r._id, { artifactId: r.artifactId, revision: 7 })
    })
    // A display that has the record's revision is sent the later state, whole
    expect(await live(alice.browser, p.artifactId, 7)).toMatchObject({ revision: 9, whole: true, state: '{"plan":"A"}' })
    expect(await live(alice.browser, p.artifactId, 9)).toEqual({ revision: 9 })
    expect((await m.as.query(api.state.get, { slug: 'plan' })).revision).toBe(9)
    // And a click made on that state is not said to have been made on an older one
    await click('click-0001', 9)
    expect((await inbox(m))[0]).not.toHaveProperty('nowStateRevision')
    // With no record at all, the state's own revision is the page's
    await t.run(async (ctx) => {
      for (const r of await ctx.db.query('revisions').collect()) await ctx.db.delete(r._id)
    })
    await click('click-0002', 9)
    expect((await inbox(m))[1]).not.toHaveProperty('nowStateRevision')
    expect(await live(alice.browser, p.artifactId, 9)).toEqual({ revision: 9 })
    // The page's first write goes on from there
    expect(await keep(alice.browser, p.artifactId, { a: 1 })).toEqual({ revision: 10 })
  })

  test('an agent can change what the page keeps value by value, take all of it away, or put all of it in place', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const p = await publish(m, 'plan', { state: '{"status":"draft"}' })
    await keep(alice.browser, p.artifactId, { draft: { a: 1 }, other: 'o' })
    const agentPatch = (patch: unknown, replace = false) =>
      m.as.mutation(api.state.patch, { slug: 'plan', patch: JSON.stringify(patch), ...(replace ? { replace } : {}) })
    // Merged into a value, as any patch is merged
    await agentPatch({ [STORE_KEY]: { draft: { b: 2 } } })
    expect((await stateOf(m.as, 'plan'))[STORE_KEY]).toEqual({ draft: { a: 1, b: 2 }, other: 'o' })
    await agentPatch({ [STORE_KEY]: { draft: null } })
    expect((await stateOf(m.as, 'plan'))[STORE_KEY]).toEqual({ other: 'o' })
    // What it does not name stays as it is
    await agentPatch({ status: 'working' })
    expect(await stateOf(m.as, 'plan')).toEqual({ status: 'working', [STORE_KEY]: { other: 'o' } })
    // `null` takes all of it away
    await agentPatch({ [STORE_KEY]: null })
    expect(await stateOf(m.as, 'plan')).toEqual({ status: 'working' })
    // A replacement puts in place what it names, and leaves nothing where it names nothing
    await keep(alice.browser, p.artifactId, { x: 1 })
    await agentPatch({ status: 'new', [STORE_KEY]: { y: 2 } }, true)
    expect(await stateOf(m.as, 'plan')).toEqual({ status: 'new', [STORE_KEY]: { y: 2 } })
    await agentPatch({ status: 'plain' }, true)
    expect(await stateOf(m.as, 'plan')).toEqual({ status: 'plain' })
    // What the page keeps is an object of values under names it could store them under
    expect(await code(agentPatch({ [STORE_KEY]: 5 }))).toBe('invalid')
    expect(await code(agentPatch({ [STORE_KEY]: { 'a.b': 1 } }))).toBe('invalid')
    // A display is sent what the agent changed of the page's values beside its own part
    const before = (await live(alice.browser, p.artifactId)).revision
    await agentPatch({ status: 'both', [STORE_KEY]: { z: 3 } })
    expect(await live(alice.browser, p.artifactId, before)).toEqual({ revision: before + 1, state: '{"status":"both"}', kept: [['z', '3']] })
  })

  test('a page that is deleted takes what it kept with it', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const p = await publish(m, 'plan')
    await keep(alice.browser, p.artifactId, Object.fromEntries(Array.from({ length: 450 }, (_, i) => [`k${i}`, i])))
    await keep(alice.browser, p.artifactId, { k0: null })
    expect((await keptRecords(t)).length).toBe(450)
    await m.as.mutation(api.artifacts.remove, { slug: 'plan' })
    await settle(t)
    expect(await keptRecords(t)).toEqual([])
  }, 30_000)
})

describe('clicks and their delivery', () => {
  async function setup() {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    // These delivery fixtures have connected apps whose reopening has not been switched on.
    await t.run((ctx) =>
      ctx.db.patch(m.id, { wanted: ['claude-code', 'codex'], harnesses: ['claude-code', 'codex'].map((id) => ({ id, addon: 'connected' })) }),
    )
    const p = await publish(m, 'plan', { session: SESSION })
    const click = (id: string, over = {}) =>
      alice.browser.mutation(api.actions.submit, { artifactId: p.artifactId, displayKey: displayKey('alice'), envelope: envelope(id, over) })
    const counts = async () =>
      t.run(async (ctx) => [
        (await ctx.db.query('artifacts').collect()).find((a) => a.slug === 'plan')?.waiting ?? 0,
        (await ctx.db.query('tallies').collect())[0]?.waiting ?? 0,
      ])
    return { t, alice, m, p, click, counts }
  }

  test('the same click sent twice is one click, and a page cannot shadow another page’s click by reusing its id', async () => {
    const { alice, m, click } = await setup()
    const a = await click('click-0001')
    const b = await click('click-0001')
    expect(b.actionId).toBe(a.actionId)
    expect((await inbox(m)).length).toBe(1)
    const other = await publish(m, 'other', { session: SESSION })
    const c = await alice.browser.mutation(api.actions.submit, {
      artifactId: other.artifactId,
      displayKey: displayKey('alice'),
      envelope: envelope('click-0001'),
    })
    expect(c.actionId).not.toBe(a.actionId)
    expect((await inbox(m)).map((x) => x.artifact).sort()).toEqual(['other', 'plan'])
  })

  test('a click that is too big, misnamed, not JSON or in another protocol is refused', async () => {
    const { click } = await setup()
    expect(await code(click('click-0001', { payload: JSON.stringify('x'.repeat(LIMITS.actionPayloadBytes)) }))).toBe('limit')
    expect(await code(click('click-0002', { name: 'has spaces' }))).toBe('invalid')
    expect(await code(click('short'))).toBe('invalid')
    expect(await code(click('click-0003', { v: 2 }))).toBe('invalid')
    expect(await code(click('click-0004', { payload: '{not json' }))).toBe('invalid')
  })

  test('a click moves from waiting, to leased, to handed off, to done, and is counted as waiting only until it is handed off', async () => {
    const { alice, m, p, click, counts } = await setup()
    const { actionId } = await click('click-0001', { attended: true })
    expect(await counts()).toEqual([1, 1])
    const [offered] = await inbox(m)
    expect(offered).toMatchObject({ id: actionId, artifact: 'plan', name: 'approve', payload: '{"n":1}', attended: true, session: SESSION })
    expect(await m.as.mutation(api.delivery.claim, { ids: [actionId] })).toEqual([actionId])
    expect(await inbox(m)).toEqual([])
    expect(await code(m.as.mutation(api.delivery.settle, { id: actionId, outcome: 'succeeded' }))).toBe('conflict')
    expect(await counts()).toEqual([1, 1])
    // The first report is the hand-over, and says so with what a machine needs to count it once:
    // when the click was made and for which harness. A second report of it says it is not new.
    const first = await m.as.mutation(api.delivery.handedOff, { id: actionId, route: 'addon' })
    expect(first).toEqual({ already: false, at: expect.any(Number), harness: SESSION.harness })
    expect(Date.now() - first.at).toBeLessThan(60_000)
    expect(await m.as.mutation(api.delivery.handedOff, { id: actionId, route: 'addon' })).toEqual({ ...first, already: true })
    expect(await counts()).toEqual([0, 0])
    await m.as.mutation(api.delivery.settle, { id: actionId, outcome: 'succeeded' })
    const [seen] = await alice.browser.query(api.actions.forArtifact, { artifactId: p.artifactId })
    expect(seen).toMatchObject({ delivery: 'handed_off', route: 'addon', outcome: 'succeeded' })
    // With when the agent said so, which the page's bar weighs an answer on the page against
    expect(Date.now() - seen.settledAt!).toBeLessThan(60_000)
    expect(seen.settledAt!).toBeGreaterThanOrEqual(first.at)
    expect(seen).not.toHaveProperty('payload')
    expect((await m.as.query(api.actions.forArtifact, { slug: 'plan' }))[0]).toHaveProperty('payload')
    // An agent told only the action's id can read it, whatever has become of it
    expect(await m.as.query(api.delivery.get, { id: actionId })).toMatchObject({ artifact: 'plan', payload: '{"n":1}', delivery: 'handed_off' })
  })

  test('a click says which display it was done on', async () => {
    const { t, m, click } = await setup()
    const { actionId } = await click('click-0001')
    const display = await t.run(async (ctx) => (await ctx.db.query('displays').collect()).find((d) => d.key === displayKey('alice'))!._id)
    expect((await m.as.query(api.delivery.waitingPage, { slug: 'plan' })).actions).toMatchObject([{ id: actionId, displayId: display }])
    expect(await m.as.query(api.delivery.get, { id: actionId })).toMatchObject({ displayId: display })
    // One that came by no display says none
    await t.run((ctx) => ctx.db.patch(actionId, { displayId: undefined }))
    expect((await m.as.query(api.delivery.waitingPage, { slug: 'plan' })).actions[0]).not.toHaveProperty('displayId')
  })

  test('why its machine holds a click back is kept with the click: offered to that machine, said on its page however many other conversations fail meanwhile, and taken away by that machine', async () => {
    const { t, alice, m, p, click } = await setup()
    const WHY = 'its conversation is open without It’s add-on: type /reload-plugins in it'
    const { actionId } = await click('click-0001')
    const onPage = async () => (await alice.browser.query(api.actions.forArtifact, { artifactId: p.artifactId })).find((x) => x.id === actionId)!.heldBack
    expect(await onPage()).toBeNull()
    expect((await inbox(m))[0]).not.toHaveProperty('heldBack')
    expect(await m.as.mutation(api.delivery.holdBack, { ids: [actionId], why: WHY })).toEqual([actionId])
    expect(await onPage()).toBe(WHY)
    // Offered to the machine with it said, so that it says it once, also after it starts again
    expect((await inbox(m))[0]).toMatchObject({ id: actionId, heldBack: WHY })
    // Twenty-five other conversations could not be woken since: the machine's list of failures
    // keeps its last twenty, and the click keeps its own reason all the same
    for (let n = 0; n < 25; n++) await m.as.mutation(api.machines.wakeFailed, { for: { harness: 'claude-code', id: `other-${n}` }, why: 'gone' })
    expect((await t.run((ctx) => ctx.db.get(m.id)))!.fails!.length).toBeLessThanOrEqual(20)
    expect(await onPage()).toBe(WHY)
    // Said again, it is as it was. A browser cannot say it, nor another person's machine, and fifty is the most at a time
    expect(await m.as.mutation(api.delivery.holdBack, { ids: [actionId, actionId], why: WHY })).toEqual([actionId])
    expect(await code(alice.browser.mutation(api.delivery.holdBack, { ids: [actionId], why: 'x' }))).toBe('forbidden')
    await person(t, 'bob')
    const his = await machineOf(t, 'bob')
    expect(await his.as.mutation(api.delivery.holdBack, { ids: [actionId], why: 'x' })).toEqual([])
    expect(await code(m.as.mutation(api.delivery.holdBack, { ids: Array(51).fill(actionId), why: 'x' }))).toBe('invalid')
    expect(await onPage()).toBe(WHY)
    // A long reason is kept to what the page has room for
    await m.as.mutation(api.delivery.holdBack, { ids: [actionId], why: 'x'.repeat(500) })
    expect((await onPage())!.length).toBe(300)
    // Taken away by the machine, it is said no more
    await m.as.mutation(api.delivery.holdBack, { ids: [actionId], why: null })
    expect(await onPage()).toBeNull()
    expect((await inbox(m))[0]).not.toHaveProperty('heldBack')
    // Held back again and then taken by an agent: that click is on its way, and is not said to be held back
    await m.as.mutation(api.delivery.holdBack, { ids: [actionId], why: WHY })
    expect(await m.as.mutation(api.delivery.claim, { ids: [actionId] })).toEqual([actionId])
    expect(await onPage()).toBeNull()
    // A word that arrives late, while it is taken, changes nothing of what is kept with it: neither another reason nor none
    const kept = async () => (await t.run((ctx) => ctx.db.get(actionId as never)))!
    const leased = await kept()
    expect(leased).toMatchObject({ delivery: 'leased', heldBack: { by: m.id, why: WHY } })
    expect(await m.as.mutation(api.delivery.holdBack, { ids: [actionId], why: 'another reason' })).toEqual([actionId])
    expect(await m.as.mutation(api.delivery.holdBack, { ids: [actionId], why: null })).toEqual([actionId])
    expect(await kept()).toEqual(leased)
    await m.as.mutation(api.delivery.handedOff, { id: actionId, route: 'addon' })
    expect(await onPage()).toBeNull()
    // Nor is anything held back once it has been handed over
    expect(await m.as.mutation(api.delivery.holdBack, { ids: [actionId], why: WHY })).toEqual([actionId])
    expect(await onPage()).toBeNull()
  })

  test('an agent is told when a page sent an action and the site had seen no sign of anyone using it', async () => {
    const { m, click } = await setup()
    await click('click-0001', { attended: false })
    const [c] = await inbox(m)
    const text = describeClick({ ...c!, payload: JSON.parse(c!.payload), attended: c!.attended ?? undefined })
    expect(text).toBe(`[It] The page "Title of plan" (plan) sent this with no sign that anyone had just used it: approve {"n":1} [action ${c!.id}]`)
    expect(describeClick({ ...c!, payload: { n: 1 }, attended: true })).toBe(
      `[It] The page "Title of plan" (plan) sent this just after someone used it: approve {"n":1} [action ${c!.id}]`,
    )
    expect(describeClick({ ...c!, payload: { text: 'x'.repeat(5000) }, attended: true })).toContain(`run \`it action ${c!.id}\` to read all of it`)
  })

  test('a click whose connector died goes back in the queue, still addressed to the machine that owns the page', async () => {
    const { t, m, click } = await setup()
    const other = await machineOf(t, 'alice', 'server')
    const { actionId } = await click('click-0001')
    // Another of the person's machines borrows it (an agent there ran `it wait`) and then dies
    expect(await other.as.mutation(api.delivery.claim, { ids: [actionId] })).toEqual([actionId])
    expect(await m.as.mutation(api.delivery.claim, { ids: [actionId] })).toEqual([])
    expect(await code(m.as.mutation(api.delivery.handedOff, { id: actionId, route: 'addon' }))).toBe('conflict')
    await vi.advanceTimersByTimeAsync(LEASE_MS + 1000)
    expect(await t.mutation(internal.delivery.reap, {})).toBe(1)
    // The owner's connector sees it again, and the borrower's does not
    expect((await inbox(m)).map((c) => c.id)).toEqual([actionId])
    expect(await inbox(other)).toEqual([])
    expect((await other.as.query(api.delivery.waiting, { slug: 'plan' })).length).toBe(1)
    expect(await m.as.mutation(api.delivery.claim, { ids: [actionId] })).toEqual([actionId])
  })

  test('a connector that starts is given back what its machine still holds, at once and in the order it was made, and nothing another machine holds', async () => {
    const { t, m, click } = await setup()
    const other = await machineOf(t, 'alice', 'server')
    const first = (await click('click-0001')).actionId
    const second = (await click('click-0002')).actionId
    const borrowed = (await click('click-0003')).actionId
    // The connector claimed the first and ended before it had handed it over. Another machine holds one of its own
    expect(await m.as.mutation(api.delivery.claim, { ids: [first] })).toEqual([first])
    expect(await other.as.mutation(api.delivery.claim, { ids: [borrowed] })).toEqual([borrowed])
    // Until the lease runs out, the one made after it is all that is offered
    expect((await inbox(m)).map((c) => c.id)).toEqual([second])
    expect(await m.as.mutation(api.delivery.giveBackBatch, {})).toMatchObject({ back: [first], done: true })
    expect((await inbox(m)).map((c) => c.id)).toEqual([first, second])
    // The other machine's is still its own, and a second asking gives back nothing more
    expect(await m.as.mutation(api.delivery.claim, { ids: [borrowed] })).toEqual([])
    expect(await m.as.mutation(api.delivery.giveBackBatch, {})).toMatchObject({ back: [], done: true })
    // It is a machine's to ask, and nobody else's
    const browser = t.withIdentity({ issuer: 'x', subject: 'nobody', kind: 'browser' })
    expect(await code(browser.mutation(api.delivery.giveBackBatch, {}))).not.toBe('ok')
  })

  test('recovery reads returned clicks directly and resolves stopped, deleted and reassigned actions', async () => {
    const { t, m, click } = await setup()
    const other = await machineOf(t, 'alice', 'other')
    const first = (await click('recover-first')).actionId
    const gone = (await click('recover-gone')).actionId
    const moved = (await click('recover-moved')).actionId
    await m.as.mutation(api.delivery.claim, { ids: [first, gone, moved] })
    const batch = await m.as.mutation(api.delivery.giveBackBatch, {})
    expect(batch.routes).toHaveLength(3)
    await t.run(async (ctx) => {
      await ctx.db.delete(gone)
      const row = (await ctx.db.get(moved))!
      await ctx.db.patch(row.artifactId, { machineId: other.id })
    })
    // All actions share this page, so its reassignment resolves every remaining hold.
    expect(await m.as.query(api.delivery.recover, { ids: [first, gone, moved] })).toEqual([
      { id: first, click: null },
      { id: gone, click: null },
      { id: moved, click: null },
    ])
    await t.run(async (ctx) => {
      const row = (await ctx.db.get(first))!
      await ctx.db.patch(row.artifactId, { machineId: m.id })
    })
    expect((await m.as.query(api.delivery.recover, { ids: [first] }))[0]?.click?.id).toBe(first)
    await m.as.mutation(api.delivery.claim, { ids: [first] })
    await m.as.mutation(api.delivery.handedOff, { id: first, route: 'queue' })
    expect(await m.as.query(api.delivery.recover, { ids: [first] })).toEqual([{ id: first, click: null }])
    const stranger = await machineOf(t, 'bob', 'stranger')
    expect(await stranger.as.query(api.delivery.recover, { ids: [moved] })).toEqual([{ id: moved, click: null }])
    expect(await m.as.query(api.delivery.recover, { ids: Array(40).fill('invalid') })).toHaveLength(32)
  })

  test('more than four thousand leases held by another machine cannot hide this machine’s lease when it starts', async () => {
    const { t, m, click } = await setup()
    const other = await machineOf(t, 'alice', 'server')
    const first = (await click('click-0001')).actionId
    expect(await m.as.mutation(api.delivery.claim, { ids: [first] })).toEqual([first])
    await t.run(async (ctx) => {
      const { _id, _creationTime, ...base } = (await ctx.db.get(first))!
      for (let i = 0; i < 4001; i++)
        await ctx.db.insert('actions', { ...base, clientActionId: `foreign-${i}`, leaseMachineId: other.id, leaseExpiresAt: Date.now() })
    })
    expect(await m.as.mutation(api.delivery.giveBackBatch, {})).toMatchObject({ back: [first], done: true })
    expect((await inbox(m)).map((c) => c.id)).toEqual([first])
    expect(
      await t.run((ctx) =>
        ctx.db
          .query('actions')
          .filter((q) => q.eq(q.field('delivery'), 'leased'))
          .collect(),
      ),
    ).toHaveLength(4001)
  })

  test('recovery visits more than five hundred maximum-size leases in bounded batches, oldest first', async () => {
    const { t, m, click } = await setup()
    const first = (await click('click-0001')).actionId
    await m.as.mutation(api.delivery.claim, { ids: [first] })
    const ids = await t.run(async (ctx) => {
      const { _id, _creationTime, ...base } = (await ctx.db.get(first))!
      const payload = JSON.stringify('x'.repeat(LIMITS.actionPayloadBytes - 2))
      const createdAt = Date.now() - 10_000
      await ctx.db.patch(first, { payload, createdAt })
      const ids = [first]
      for (let i = 1; i < 513; i++)
        ids.push(
          await ctx.db.insert('actions', {
            ...base,
            clientActionId: `recover-${i}`,
            payload,
            createdAt: createdAt + i,
            // Lease expiry is unrelated to when the person acted.
            leaseExpiresAt: Date.now() + 1000 - i,
          }),
        )
      return ids
    })
    const back = []
    for (let i = 0; i < 9; i++) {
      const batch = await m.as.mutation(api.delivery.giveBackBatch, {})
      expect(batch.back.length).toBeLessThanOrEqual(64)
      expect(batch.done).toBe(i === 8)
      back.push(...batch.back)
    }
    expect(back).toEqual(ids)
    expect(await m.as.mutation(api.delivery.giveBackBatch, {})).toMatchObject({ back: [], done: true })
    const browser = t.withIdentity({ issuer: 'x', subject: 'nobody', kind: 'browser' })
    expect(await code(browser.mutation(api.delivery.giveBackBatch, {}))).not.toBe('ok')
  })

  test('a full recovery batch of stopped clicks does not hide a later lease or revive a stopped click', async () => {
    const { t, m, click } = await setup()
    const first = (await click('click-0001')).actionId
    await m.as.mutation(api.delivery.claim, { ids: [first] })
    const later = await t.run(async (ctx) => {
      const { _id, _creationTime, ...base } = (await ctx.db.get(first))!
      // A stop written after all of these and before the last, as a stop is that has its place among the person's clicks
      await ctx.db.patch(base.artifactId, { stoppedThrough: Date.now(), stoppedSequence: base.sequence! + 1 })
      for (let i = 1; i < 64; i++) await ctx.db.insert('actions', { ...base, clientActionId: `stopped-${i}` })
      return ctx.db.insert('actions', {
        ...base,
        clientActionId: 'after-stop',
        createdAt: Date.now() + 1,
        madeAt: Date.now() + 1,
        sequence: base.sequence! + 2,
      })
    })
    expect(await m.as.mutation(api.delivery.giveBackBatch, {})).toMatchObject({ back: [], done: false })
    expect(await t.run((ctx) => ctx.db.get(first))).toMatchObject({ delivery: 'handed_off', route: 'stopped' })
    expect(await m.as.mutation(api.delivery.giveBackBatch, {})).toMatchObject({ back: [later], done: true })
  })

  test('a connector keeps a click it is still delivering by renewing, and cannot renew what it has lost', async () => {
    const { t, m: laptop, click } = await setup()
    const { actionId: id } = await click('click-0001')
    const server = await machineOf(t, 'alice', 'server')
    await laptop.as.mutation(api.delivery.claim, { ids: [id] })
    vi.advanceTimersByTime(LEASE_MS - 5_000)
    expect(await laptop.as.mutation(api.delivery.renew, { ids: [id] })).toEqual([id])
    expect(await server.as.mutation(api.delivery.renew, { ids: [id] })).toEqual([])
    // Renewed, so the original expiry passing changes nothing
    vi.advanceTimersByTime(10_000)
    expect(await server.as.mutation(api.delivery.claim, { ids: [id] })).toEqual([])
    // Not renewed again: the lease runs out, another machine takes it, and the first cannot take it back by renewing
    vi.advanceTimersByTime(LEASE_MS)
    expect(await server.as.mutation(api.delivery.claim, { ids: [id] })).toEqual([id])
    expect(await laptop.as.mutation(api.delivery.renew, { ids: [id] })).toEqual([])
  })

  test('a released click is waiting again', async () => {
    const { m, click } = await setup()
    const { actionId } = await click('click-0001')
    await m.as.mutation(api.delivery.claim, { ids: [actionId] })
    await m.as.mutation(api.delivery.release, { id: actionId })
    expect((await inbox(m)).length).toBe(1)
  })

  test('clicks nobody can take never hide a click that somebody can', async () => {
    const { t, alice, m } = await setup()
    // A page whose conversation is closed, pressed many times
    const dead = await publish(m, 'dead', { session: { harness: 'claude-code', id: 'gone' } })
    await t.run(async (ctx) => {
      const a = (await ctx.db.get(dead.artifactId))!
      for (let i = 0; i < 80; i++)
        await ctx.db.insert('actions', {
          userId: a.userId,
          title: a.title,
          artifactId: a._id,
          clientActionId: `dead-${String(i).padStart(4, '0')}`,
          name: 'press',
          payload: '{}',
          contentVersion: 1,
          createdAt: i,
          delivery: 'pending',
          machineId: a.machineId,
          harness: 'claude-code',
          sessionId: 'gone',
        })
    })
    const live = await publish(m, 'live', { session: SESSION })
    const { actionId } = await alice.browser.mutation(api.actions.submit, {
      artifactId: live.artifactId,
      displayKey: displayKey('alice'),
      envelope: envelope('click-live'),
    })
    expect((await inbox(m)).map((c) => c.id)).toEqual([actionId])
    // A harness with a queue of its own is offered its clicks whether or not a conversation is listening
    const queued = await publish(m, 'queued', { session: { harness: 'codex', id: 'thread-1' } })
    await alice.browser.mutation(api.actions.submit, { artifactId: queued.artifactId, displayKey: displayKey('alice'), envelope: envelope('click-queued') })
    expect((await inbox(m, [SESSION], ['codex'])).map((c) => c.artifact).sort()).toEqual(['live', 'queued'])
  })

  test('a click its machine cannot deliver is set aside, so it does not stand in the way of ones it can', async () => {
    const { t, alice, m } = await setup()
    const dead = await publish(m, 'dead', { session: { harness: 'codex', id: 'deleted-thread' } })
    const live = await publish(m, 'live', { session: { harness: 'codex', id: 'thread-1' } })
    const stuck: string[] = []
    await t.run(async (ctx) => {
      const a = (await ctx.db.get(dead.artifactId))!
      for (let i = 0; i < 25; i++)
        stuck.push(
          await ctx.db.insert('actions', {
            userId: a.userId,
            title: a.title,
            artifactId: a._id,
            clientActionId: `dead-${String(i).padStart(4, '0')}`,
            name: 'press',
            payload: '{}',
            contentVersion: 1,
            createdAt: Date.now() + i,
            delivery: 'pending',
            machineId: a.machineId,
            harness: 'codex',
            sessionId: 'deleted-thread',
          }),
        )
    })
    await vi.advanceTimersByTimeAsync(1000)
    const behind = await alice.browser.mutation(api.actions.submit, {
      artifactId: live.artifactId,
      displayKey: displayKey('alice'),
      envelope: envelope('click-live'),
    })
    // A conversation that takes nothing is offered its oldest few, and stands in nobody's way
    const offered = await inbox(m, [], ['codex'])
    expect(offered.map((c) => c.id).sort()).toEqual([...stuck.slice(0, 2), behind.actionId].sort())
    for (const id of stuck) expect(await m.as.mutation(api.delivery.park, { id: id as never })).toBe(true)
    expect((await inbox(m, [], ['codex'])).map((c) => c.id)).toEqual([behind.actionId])
    // Set aside, not lost: still waiting, still listed
    expect((await m.as.query(api.delivery.waiting, { slug: 'dead' })).length).toBe(25)
    // The conversation is heard from again (its app is open, its folder is back): what this machine
    // set aside for it is its to deliver again, the oldest first, and nothing of another conversation's is touched
    expect(await m.as.mutation(api.delivery.unpark, { for: { harness: 'codex', id: 'some-other-thread' } })).toBe(0)
    expect((await inbox(m, [], ['codex'])).map((c) => c.id)).toEqual([behind.actionId])
    expect(await m.as.mutation(api.delivery.unpark, { for: { harness: 'codex', id: 'deleted-thread' } })).toBe(25)
    expect((await inbox(m, [], ['codex'])).map((c) => c.id).sort()).toEqual([...stuck.slice(0, 2), behind.actionId].sort())
    // Asked again, there is nothing left to give back
    expect(await m.as.mutation(api.delivery.unpark, { for: { harness: 'codex', id: 'deleted-thread' } })).toBe(0)
  })

  test('a closed conversation’s clicks are offered for reopening only where the owner switched it on, and what had waited longer than a day by then never hides what was done since', async () => {
    const { alice, m, click } = await setup()
    const DAY = 24 * 60 * 60_000
    const offered = async () => (await inbox(m, [], ['claude-code'])).map((c) => c.id)
    // Three clicks long ago, and one a few hours before the switch is turned
    const stale: string[] = []
    for (const id of ['click-old-0001', 'click-old-0002', 'click-old-0003']) stale.push((await click(id)).actionId)
    await vi.advanceTimersByTimeAsync(3 * DAY)
    const recent = (await click('click-recent-0001')).actionId
    await vi.advanceTimersByTimeAsync(2 * 60 * 60_000)
    // Off, nothing of a closed conversation is offered, whatever the connector asks for
    expect(await offered()).toEqual([])
    await alice.browser.mutation(api.machines.wake, { machineId: m.id, harness: 'claude-code', on: true })
    // On, the one from the day before is, and the three that are older stand in front of nothing
    expect(await offered()).toEqual([recent])
    await vi.advanceTimersByTimeAsync(60_000)
    const first = (await click('click-new-0001')).actionId
    const second = (await click('click-new-0002')).actionId
    // All of what may be reopened for, in the order it was done: one reopening carries it all
    expect(await offered()).toEqual([recent, first, second])
    await m.as.mutation(api.delivery.claim, { ids: [recent as never], for: SESSION })
    await m.as.mutation(api.delivery.handedOff, { id: recent as never, route: 'queue' })
    expect(await offered()).toEqual([first, second])
    // The older ones are still waiting, and a conversation that is open and listening is offered them as before
    expect((await inbox(m)).map((c) => c.id)).toEqual(stale.slice(0, 2))
    // Switched off, nothing is offered for reopening again
    await alice.browser.mutation(api.machines.wake, { machineId: m.id, harness: 'claude-code', on: false })
    expect(await offered()).toEqual([])
  })

  test('one reopening is offered all that waits for a conversation, up to a few, and Codex’s queue is offered its two whatever is switched on', async () => {
    const { alice, m, click } = await setup()
    await alice.browser.mutation(api.machines.wake, { machineId: m.id, harness: 'claude-code', on: true })
    const made: string[] = []
    for (let i = 0; i < 11; i++) made.push((await click(`click-many-${String(i).padStart(4, '0')}`)).actionId)
    expect((await inbox(m, [], ['claude-code'])).map((c) => c.id)).toEqual(made.slice(0, 8))
    // Codex's clicks go to its own queue, switched on or not, the oldest two of a conversation at a time
    const codex = await publish(m, 'sketch', { session: { harness: 'codex', id: 'thr-1' } })
    const queued: string[] = []
    for (let i = 0; i < 4; i++)
      queued.push(
        (
          await alice.browser.mutation(api.actions.submit, {
            artifactId: codex.artifactId,
            displayKey: displayKey('alice'),
            envelope: envelope(`click-codex-${String(i).padStart(4, '0')}`),
          })
        ).actionId,
      )
    expect((await inbox(m, [], ['codex'])).map((c) => c.id)).toEqual(queued.slice(0, 2))
    await alice.browser.mutation(api.machines.wake, { machineId: m.id, harness: 'codex', on: true })
    expect((await inbox(m, [], ['codex'])).map((c) => c.id)).toEqual(queued.slice(0, 2))
  })

  test('the backend keeps the mode the owner chose for Codex on a machine, Approve for me where none was, tells a run that begins which it is, and takes a choice only from the owner’s own browser', async () => {
    const { t, alice, m } = await setup()
    const thread = { harness: 'codex', id: 'thr-reviewed' }
    await publish(m, 'reviewed', { session: thread })
    await alice.browser.mutation(api.machines.wake, { machineId: m.id, harness: 'codex', on: true })
    const listed = async () =>
      (await alice.browser.query(api.machines.list, {})).find((x: { id: string }) => x.id === m.id) as { wakeModes: { harness: string; mode: string }[] }
    const begin = (more = {}) => m.as.mutation(api.machines.runBegan, { for: thread, ids: [], modes: ['codex', 'claude-code'], ...more })
    // Nothing chosen: a run begins in the app's default, as on every machine before there was a choice
    expect((await listed()).wakeModes).toEqual([])
    expect(await begin()).toEqual({ stopped: false, mode: 'approve-for-me' })
    // Chosen by the owner, a run that begins after is in it, whatever its machine had heard
    for (const mode of ['full-access', 'read-only', 'ask', 'approve-for-me']) {
      await alice.browser.mutation(api.machines.wakeMode, { machineId: m.id, harness: 'codex', mode })
      expect((await listed()).wakeModes).toEqual([{ harness: 'codex', mode }])
      expect((await m.as.query(api.machines.me, {})).wakeModes).toEqual([{ harness: 'codex', mode }])
      expect(await begin()).toEqual({ stopped: false, mode })
    }
    // Nobody but the owner's own browser chooses: not the machine itself, not another of the owner's machines, not a screen paired to the owner, not another person
    await alice.browser.mutation(api.machines.wakeMode, { machineId: m.id, harness: 'codex', mode: 'ask' })
    const screen = await browserOf(t, 'alice', 'screen')
    const bob = await person(t, 'bob')
    const other = await machineOf(t, 'alice', 'desktop')
    for (const caller of [m.as, other.as, screen.browser, bob.browser]) {
      expect(await code(caller.mutation(api.machines.wakeMode, { machineId: m.id, harness: 'codex', mode: 'full-access' }))).not.toBe('ok')
      expect(await code(caller.mutation(api.machines.wakeMode, { machineId: other.id, harness: 'codex', mode: 'full-access' }))).not.toBe('ok')
    }
    expect((await listed()).wakeModes).toEqual([{ harness: 'codex', mode: 'ask' }])
    // Nor a mode the app does not offer, or an app that has no choice
    expect(await code(alice.browser.mutation(api.machines.wakeMode, { machineId: m.id, harness: 'codex', mode: 'yolo' }))).toBe('invalid')
    expect(await code(alice.browser.mutation(api.machines.wakeMode, { machineId: m.id, harness: 'pi', mode: 'ask' }))).toBe('invalid')
    // A name this It does not know, as a newer one may have written, reads as the mode that allows least
    await t.run((ctx) => ctx.db.patch(m.id as never, { wakeModes: [{ harness: 'codex', mode: 'something-newer' }] }))
    expect(await begin()).toEqual({ stopped: false, mode: 'read-only' })
    // How the run was in fact reopened, where it is not as chosen, is said on the page in It's own words, from a code the machine running it gives of its own run
    await alice.browser.mutation(api.machines.wakeMode, { machineId: m.id, harness: 'codex', mode: 'full-access' })
    await begin({ run: 'run-1' })
    const note = { for: thread, run: 'run-1', why: 'refused', mode: 'full-access', instead: 'approve-for-me' }
    expect(await other.as.mutation(api.machines.runNoted, note)).toEqual({ noted: false })
    expect(await m.as.mutation(api.machines.runNoted, { ...note, run: 'run-0' })).toEqual({ noted: false })
    expect(await code(m.as.mutation(api.machines.runNoted, { ...note, why: 'Read Only; nothing can change' }))).toBe('invalid')
    expect(await code(m.as.mutation(api.machines.runNoted, { ...note, instead: 'anything at all' }))).toBe('invalid')
    // Nor a note that would say something untrue: that a mode which allows more allows less, or an unreviewed mode other than Approve for me
    expect(await code(m.as.mutation(api.machines.runNoted, { ...note, mode: 'read-only', instead: 'full-access' }))).toBe('invalid')
    expect(await code(m.as.mutation(api.machines.runNoted, { ...note, why: 'unreviewed', mode: 'full-access', instead: 'ask' }))).toBe('invalid')
    expect(await code(screen.browser.mutation(api.machines.runNoted, note))).not.toBe('ok')
    expect(await m.as.mutation(api.machines.runNoted, note)).toEqual({ noted: true })
    expect((await alice.browser.query(api.artifacts.get, { slug: 'reviewed' })).run).toMatchObject({ note: 'refused:full-access:approve-for-me' })
    // Another app, which has no choice, is told nothing of one
    expect(await m.as.mutation(api.machines.runBegan, { for: { harness: 'pi', id: 'pi-1' }, modes: ['codex', 'claude-code'] })).toEqual({ stopped: false })
  })

  test('the backend does not let a machine whose It is from before the choice of mode run Codex where it may run more than the owner chose, and the page says where it runs less', async () => {
    const { t, alice, m } = await setup()
    const thread = { harness: 'codex', id: 'thr-older' }
    await publish(m, 'older', { session: thread })
    await alice.browser.mutation(api.machines.wake, { machineId: m.id, harness: 'codex', on: true })
    // An older connector does not say that it knows modes; it gives Codex the workspace sandbox and leaves who approves to the person's own settings: at most Approve for me
    const olderBegins = () => m.as.mutation(api.machines.runBegan, { for: thread, ids: [], run: 'old-run' })
    const fails = async () => ((await t.run((ctx) => ctx.db.get(m.id as never))) as { fails?: { why: string }[] }).fails ?? []
    // Nothing chosen, in a record from before there was a choice: it runs as that It always ran it, with nothing said
    expect(await olderBegins()).toEqual({ stopped: false, mode: 'approve-for-me' })
    expect(await fails()).toEqual([])
    expect((await alice.browser.query(api.artifacts.get, { slug: 'older' })).run).toMatchObject({ note: null })
    await m.as.mutation(api.machines.runEnded, { for: thread, ok: true, run: 'old-run' })
    // Read Only and Ask for approval allow less than that: no run is started, and the page says why
    for (const mode of ['read-only', 'ask']) {
      await alice.browser.mutation(api.machines.wakeMode, { machineId: m.id, harness: 'codex', mode })
      expect(await olderBegins()).toEqual({ stopped: false, off: true })
      expect((await fails()).at(-1)?.why).toMatch(/It from before the choice of mode/)
    }
    // And it stays said, though that It then says its run went well, as it does of one it did not start
    await m.as.mutation(api.machines.runEnded, { for: thread, ok: true, run: 'old-run' })
    expect((await fails()).at(-1)?.why).toMatch(/It from before the choice of mode/)
    // Approve for me is the most it may run: it goes ahead, with nothing to say, and what was said of it is over
    await alice.browser.mutation(api.machines.wakeMode, { machineId: m.id, harness: 'codex', mode: 'approve-for-me' })
    expect(await olderBegins()).toEqual({ stopped: false, mode: 'approve-for-me' })
    expect(await fails()).toEqual([])
    expect((await alice.browser.query(api.artifacts.get, { slug: 'older' })).run).toMatchObject({ note: null })
    // Full Access allows more: it runs, in what it runs, and the page says so
    await alice.browser.mutation(api.machines.wakeMode, { machineId: m.id, harness: 'codex', mode: 'full-access' })
    expect(await olderBegins()).toEqual({ stopped: false, mode: 'full-access' })
    expect((await alice.browser.query(api.artifacts.get, { slug: 'older' })).run).toMatchObject({ note: 'older:full-access:approve-for-me' })
  })

  test('a computer that takes the place of another takes the mode chosen there for its reopened conversations, as it stands when the place is given up', async () => {
    const { t, alice, m } = await setup()
    const rows = async () => t.run((ctx) => ctx.db.query('machines').collect())
    // A second identity of the same computer asks for its place while the first is still live
    const heir = await machineOf(t, 'alice', 'the laptop again')
    await t.run((ctx) => ctx.db.patch(heir.id as never, { replaces: m.id as never }))
    // The owner chooses on the first after that, and then gives its place up
    await alice.browser.mutation(api.machines.wakeMode, { machineId: m.id, harness: 'codex', mode: 'read-only' })
    await alice.browser.mutation(api.machines.revoke, { machineId: m.id })
    await settle(t)
    expect((await rows()).find((x) => x._id === heir.id)?.wakeModes).toEqual([{ harness: 'codex', mode: 'read-only' }])
  })

  test('a click that another machine handed over is lost to a machine that was at work on it, and one that its own agent said was done is not', async () => {
    const { t, m, click } = await setup()
    const other = await machineOf(t, 'alice', 'desktop')
    const first = (await click('click-0001')).actionId
    const second = (await click('click-0002')).actionId
    expect(await m.as.mutation(api.delivery.claim, { ids: [first, second], for: SESSION })).toEqual([first, second])
    expect(await m.as.query(api.delivery.lost, { ids: [first, second] })).toEqual([])
    // Its own agent says the first is done, as `it ack` does: held no more, and not lost
    await m.as.mutation(api.delivery.handedOff, { id: first, route: 'cli' })
    expect(await m.as.mutation(api.delivery.renew, { ids: [first, second] })).toEqual([second])
    expect(await m.as.query(api.delivery.lost, { ids: [first] })).toEqual([])
    // The hold on the second runs out, and an agent waiting on another machine is given it
    await vi.advanceTimersByTimeAsync(31_000)
    expect(await m.as.query(api.delivery.lost, { ids: [second] })).toEqual([second])
    expect(await other.as.mutation(api.delivery.claim, { ids: [second] })).toEqual([second])
    await other.as.mutation(api.delivery.handedOff, { id: second, route: 'waiter' })
    expect(await m.as.mutation(api.delivery.renew, { ids: [second] })).toEqual([])
    expect(await m.as.query(api.delivery.lost, { ids: [second] })).toEqual([second])
    // And the machine that handed it over has not lost it
    expect(await other.as.query(api.delivery.lost, { ids: [second] })).toEqual([])
  })

  test('a reopened Claude Code conversation runs in the mode the owner chose for Claude Code, Auto where none was, and the page says where it ran in less than chosen or more than the conversation was last in', async () => {
    const { t, alice, m } = await setup()
    await alice.browser.mutation(api.machines.wake, { machineId: m.id, harness: 'claude-code', on: true })
    const begin = (more = {}) => m.as.mutation(api.machines.runBegan, { for: SESSION, ids: [], modes: ['codex', 'claude-code'], ...more })
    const page = async () => (await alice.browser.query(api.artifacts.get, { slug: 'plan' })).run as { note: string | null } | null
    // Nothing chosen: Auto
    expect(await begin()).toEqual({ stopped: false, mode: 'auto' })
    // Each mode Claude Code offers, and the conversation's own, takes effect from the next run, with nothing restarted
    for (const mode of ['bypassPermissions', 'acceptEdits', 'default', 'dontAsk', 'conversation', 'auto']) {
      await alice.browser.mutation(api.machines.wakeMode, { machineId: m.id, harness: 'claude-code', mode })
      expect(await begin()).toEqual({ stopped: false, mode })
    }
    // Not plan mode, which is not offered, nor another app's mode
    expect(await code(alice.browser.mutation(api.machines.wakeMode, { machineId: m.id, harness: 'claude-code', mode: 'plan' }))).toBe('invalid')
    expect(await code(alice.browser.mutation(api.machines.wakeMode, { machineId: m.id, harness: 'claude-code', mode: 'full-access' }))).toBe('invalid')
    // A name a newer It may have written reads as the mode that allows least
    await t.run((ctx) => ctx.db.patch(m.id as never, { wakeModes: [{ harness: 'claude-code', mode: 'everything' }] }))
    expect(await begin()).toEqual({ stopped: false, mode: 'dontAsk' })
    // What the machine says of its run is said on the page in It's words: a step down, and a raise above the conversation's own mode
    await alice.browser.mutation(api.machines.wakeMode, { machineId: m.id, harness: 'claude-code', mode: 'auto' })
    await begin({ run: 'run-1' })
    expect(await m.as.mutation(api.machines.runNoted, { for: SESSION, run: 'run-1', why: 'refused', mode: 'auto', instead: 'acceptEdits' })).toEqual({
      noted: true,
    })
    expect(await page()).toMatchObject({ note: 'refused:auto:acceptEdits' })
    expect(await m.as.mutation(api.machines.runNoted, { for: SESSION, run: 'run-1', why: 'raised', mode: 'default', instead: 'auto' })).toEqual({ noted: true })
    expect(await page()).toMatchObject({ note: 'raised:default:auto' })
    expect(await m.as.mutation(api.machines.runNoted, { for: SESSION, run: 'run-1', why: 'raised', mode: 'plan', instead: 'acceptEdits' })).toEqual({
      noted: true,
    })
    // Never one that would be untrue: a raise to less, or a step down to more
    expect(await code(m.as.mutation(api.machines.runNoted, { for: SESSION, run: 'run-1', why: 'raised', mode: 'auto', instead: 'default' }))).toBe('invalid')
    expect(await code(m.as.mutation(api.machines.runNoted, { for: SESSION, run: 'run-1', why: 'refused', mode: 'acceptEdits', instead: 'auto' }))).toBe(
      'invalid',
    )
    await m.as.mutation(api.machines.runEnded, { for: SESSION, run: 'run-1', ok: true })
    expect(await page()).toBeNull()
  })

  test('a machine says which apps it reopens in the mode chosen: an app it does not name is run as by an It from before the choice, and its old word that it knows modes is taken for Codex alone', async () => {
    const { alice, m } = await setup()
    await alice.browser.mutation(api.machines.wake, { machineId: m.id, harness: 'claude-code', on: true })
    await alice.browser.mutation(api.machines.wakeMode, { machineId: m.id, harness: 'claude-code', mode: 'default' })
    const begin = (modes: boolean | string[]) => m.as.mutation(api.machines.runBegan, { for: SESSION, ids: [], modes })
    // It names Claude Code: Manual chosen holds
    expect(await begin(['codex', 'claude-code'])).toEqual({ stopped: false, mode: 'default' })
    // It names Codex alone, or says only that it knows modes, as an It did that knew Codex's alone: Claude Code is run as an older It runs it, so Manual chosen is not let run
    expect(await begin(['codex'])).toEqual({ stopped: false, off: true })
    expect(await begin(true)).toEqual({ stopped: false, off: true })
    // And what it says in its reports is kept, for the Machines page, with the old word read the same way
    await m.as.mutation(api.machines.report, { connectorVersion: '9.9.9', harnesses: [], modes: true })
    expect(((await alice.browser.query(api.machines.list, {})) as { id: string; modes: readonly string[] }[]).find((x) => x.id === m.id)?.modes).toEqual([
      'codex',
    ])
    await m.as.mutation(api.machines.report, { connectorVersion: '9.9.9', harnesses: [], modes: ['codex', 'claude-code'] })
    expect(((await alice.browser.query(api.machines.list, {})) as { id: string; modes: readonly string[] }[]).find((x) => x.id === m.id)?.modes).toEqual([
      'codex',
      'claude-code',
    ])
  })

  test('a machine whose It is from before the choice reopens Claude Code as it always did where the owner chose nothing, and where they chose a mode it may run more than, it is not let, and the page says which machine to update', async () => {
    const { t, alice, m } = await setup()
    await alice.browser.mutation(api.machines.wake, { machineId: m.id, harness: 'claude-code', on: true })
    // An older connector does not say that it knows modes; it reopens a conversation in the mode it was last in, which can be Bypass Permissions
    const olderBegins = (run = 'old-run') => m.as.mutation(api.machines.runBegan, { for: SESSION, ids: [], run })
    const fails = async () => ((await t.run((ctx) => ctx.db.get(m.id as never))) as { fails?: { why: string }[] }).fails ?? []
    const page = async () => (await alice.browser.query(api.artifacts.get, { slug: 'plan' })).run as { note: string | null } | null
    // A record from before there was a choice, and one where the choice was never made: Auto is the starting value only, and
    // the older It runs it as it always did, with nothing said. An update of the It it joined does not take Auto-wake away from it
    for (const record of [undefined, [{ harness: 'codex', mode: 'ask' }]]) {
      await t.run((ctx) => ctx.db.patch(m.id as never, { wakeModes: record }))
      expect(await olderBegins()).toEqual({ stopped: false, mode: 'auto' })
      expect(await fails()).toEqual([])
      expect(await page()).toMatchObject({ note: null })
      await m.as.mutation(api.machines.runEnded, { for: SESSION, ok: true, run: 'old-run' })
    }
    // Auto chosen is not the starting value: the older It may run more than it, so it is not let run, and the page says
    // which machine to update for the choice to hold
    for (const mode of ['auto', 'acceptEdits', 'default', 'dontAsk']) {
      await alice.browser.mutation(api.machines.wakeMode, { machineId: m.id, harness: 'claude-code', mode })
      expect(await olderBegins()).toEqual({ stopped: false, off: true })
      expect((await fails()).at(-1)?.why).toBe(
        'laptop runs an It from before the choice of mode, which cannot reopen this conversation in the mode chosen for it. Run `it upgrade` on laptop for the choice to hold there, or choose another mode under Machines',
      )
    }
    // Bypass Permissions, the most it may run, and the conversation's own, which is what it does, go ahead with nothing said
    for (const mode of ['bypassPermissions', 'conversation']) {
      await alice.browser.mutation(api.machines.wakeMode, { machineId: m.id, harness: 'claude-code', mode })
      expect(await olderBegins()).toEqual({ stopped: false, mode })
      expect(await fails()).toEqual([])
    }
    // And a connector that knows modes is let run whatever is chosen
    await alice.browser.mutation(api.machines.wakeMode, { machineId: m.id, harness: 'claude-code', mode: 'default' })
    expect(await m.as.mutation(api.machines.runBegan, { for: SESSION, ids: [], run: 'new-run', modes: ['codex', 'claude-code'] })).toEqual({
      stopped: false,
      mode: 'default',
    })
  })

  test('a stop drops what waits for the conversation on the machine it was stopped on, and nothing of a conversation of the same name on another machine', async () => {
    const { t, alice, m, p, click } = await setup()
    const other = await machineOf(t, 'alice', 'desktop')
    const theirs = await publish(other, 'elsewhere', { session: SESSION })
    await alice.browser.mutation(api.machines.wake, { machineId: m.id, harness: 'claude-code', on: true })
    await m.as.mutation(api.machines.runBegan, { modes: ['codex', 'claude-code'], for: SESSION })
    const here = (await click('click-0001')).actionId
    const there = (
      await alice.browser.mutation(api.actions.submit, { artifactId: theirs.artifactId, displayKey: displayKey('alice'), envelope: envelope('click-0002') })
    ).actionId
    await vi.advanceTimersByTimeAsync(1000)
    await alice.browser.mutation(api.artifacts.stop, { artifactId: p.artifactId })
    await settle(t)
    const became = async (id: string) => {
      const x = await t.run((ctx) => ctx.db.get(id as never) as Promise<{ delivery: string; route?: string } | null>)
      return [x?.delivery, x?.route]
    }
    expect(await became(here)).toEqual(['handed_off', 'stopped'])
    expect(await became(there)).toEqual(['pending', undefined])
    expect(await other.as.mutation(api.delivery.claim, { ids: [there], for: SESSION })).toEqual([there])
  })

  test('a stop drops what waits on every page of the conversation, also a click that is addressed to nobody, and it stays dropped when its page is taken by another conversation', async () => {
    const { t, alice, m, p, click } = await setup()
    const second = await publish(m, 'second', { session: SESSION })
    await alice.browser.mutation(api.machines.wake, { machineId: m.id, harness: 'claude-code', on: true })
    await m.as.mutation(api.machines.runBegan, { modes: ['codex', 'claude-code'], for: SESSION })
    const here = (await click('click-0001')).actionId
    const there = (
      await alice.browser.mutation(api.actions.submit, { artifactId: second.artifactId, displayKey: displayKey('alice'), envelope: envelope('click-0002') })
    ).actionId
    // Each is addressed to nobody, as a click is while its page changes hands
    await t.run(async (ctx) => {
      for (const x of await ctx.db.query('actions').collect()) await ctx.db.patch(x._id, { machineId: undefined })
    })
    await vi.advanceTimersByTimeAsync(1000)
    // Stopped from the first page
    const stopped = Date.now()
    await alice.browser.mutation(api.artifacts.stop, { artifactId: p.artifactId })
    // Before any later step has run, the other page already keeps the moment: taken by another conversation now, its click goes to nobody
    const other = { harness: 'claude-code', id: 'sess-2' }
    expect(await m.as.mutation(api.artifacts.take, { slug: 'second', session: other, agent: 'claude-code' })).toEqual({ took: true })
    expect(await m.as.mutation(api.delivery.claim, { ids: [there as never], for: other })).toEqual([])
    await settle(t)
    const became = async (id: string) => {
      const x = await t.run((ctx) => ctx.db.get(id as never) as Promise<{ delivery: string; route?: string } | null>)
      return [x?.delivery, x?.route]
    }
    expect(await became(here)).toEqual(['handed_off', 'stopped'])
    expect(await became(there)).toEqual(['handed_off', 'stopped'])
    expect((await alice.browser.query(api.artifacts.list, {})).map((x) => x.pending)).toEqual([0, 0])
    // The page that changed conversation still says when it was stopped, so that what was dropped there is said to have been stopped
    expect((await alice.browser.query(api.artifacts.get, { slug: 'second' }))?.stoppedAt).toBe(stopped)
    // What is done on it after the stop is its new conversation's
    await vi.advanceTimersByTimeAsync(1000)
    const next = (
      await alice.browser.mutation(api.actions.submit, { artifactId: second.artifactId, displayKey: displayKey('alice'), envelope: envelope('click-0003') })
    ).actionId
    expect(await m.as.mutation(api.delivery.claim, { ids: [next as never], for: other })).toEqual([next])
  })

  test('everything a machine had set aside for a conversation comes back when the conversation does, however much that is, and is let go of when the machine is revoked', async () => {
    const { t, alice, m, p } = await setup()
    const made = Date.now()
    const aside = () =>
      t.run(async (ctx) => (await ctx.db.query('actions').collect()).filter((x) => x.delivery === 'pending' && x.parkedBy !== undefined).length)
    const setAside = (n: number) =>
      t.run(async (ctx) => {
        const a = (await ctx.db.get(p.artifactId))!
        for (let i = 0; i < n; i++)
          await ctx.db.insert('actions', {
            userId: a.userId,
            title: a.title,
            artifactId: a._id,
            clientActionId: `aside-${made}-${String(i).padStart(4, '0')}-${Math.random().toString(36).slice(2)}`,
            name: 'press',
            payload: '{}',
            contentVersion: 1,
            createdAt: made + i,
            delivery: 'pending',
            parkedBy: m.id as never,
            harness: SESSION.harness,
            sessionId: SESSION.id,
          })
        await ctx.db.patch(a._id, { waiting: (a.waiting ?? 0) + n })
      })
    // More than one step brings back
    await setAside(61)
    expect(await m.as.mutation(api.delivery.unpark, { for: SESSION })).toBe(50)
    await settle(t)
    expect(await aside()).toBe(0)
    expect((await inbox(m, [SESSION], [])).length).toBeGreaterThan(0)
    // Set aside again, and the machine is revoked: none of it stays tied to a machine that is gone
    await t.run(async (ctx) => {
      for (const x of await ctx.db.query('actions').collect()) await ctx.db.patch(x._id, { machineId: undefined, parkedBy: m.id as never })
    })
    expect(await aside()).toBe(61)
    await alice.browser.mutation(api.machines.revoke, { machineId: m.id })
    await settle(t)
    expect(await aside()).toBe(0)
  })

  test('a stop drops everything that was waiting for the conversation by then, however much that is, and nothing done on the page after it', async () => {
    const { t, alice, m, p } = await setup()
    await alice.browser.mutation(api.machines.wake, { machineId: m.id, harness: 'claude-code', on: true })
    await m.as.mutation(api.machines.runBegan, { modes: ['codex', 'claude-code'], for: SESSION })
    // More waiting than one step drops: some that nobody has yet, and some a machine has in hand
    const made = Date.now()
    await t.run(async (ctx) => {
      const a = (await ctx.db.get(p.artifactId))!
      for (let i = 0; i < 520; i++)
        await ctx.db.insert('actions', {
          userId: a.userId,
          title: a.title,
          artifactId: a._id,
          clientActionId: `waiting-${String(i).padStart(4, '0')}`,
          name: 'press',
          payload: '{}',
          contentVersion: 1,
          createdAt: made + i,
          delivery: i % 2 ? 'leased' : 'pending',
          ...(i % 2 ? { leaseMachineId: m.id as never, leaseExpiresAt: made + 600_000 } : {}),
          machineId: m.id as never,
          harness: SESSION.harness,
          sessionId: SESSION.id,
        })
      await ctx.db.patch(a._id, { waiting: 520 })
    })
    await vi.advanceTimersByTimeAsync(1000)
    expect(await alice.browser.mutation(api.artifacts.stop, { artifactId: p.artifactId })).toEqual({ stopping: true })
    // The stop has dropped its first step and no more yet. What the later steps have still to
    // come to is given to nobody meanwhile, by any way: asked for, it is not given, and one
    // that a machine had in hand and says it handed over counts as stopped all the same
    const yetToDrop = await t.run(async (ctx) => (await ctx.db.query('actions').collect()).filter((x) => x.route !== 'stopped'))
    // One step drops a hundred, of every way a click can be waiting taken together
    expect(yetToDrop.length).toBe(420)
    const waitingStill = yetToDrop.find((x) => x.delivery === 'pending')!
    const inHand = yetToDrop.find((x) => x.delivery === 'leased')!
    expect(await m.as.mutation(api.delivery.claim, { ids: [waitingStill._id], for: SESSION })).toEqual([])
    expect(await m.as.mutation(api.delivery.handedOff, { id: inHand._id, route: 'addon' })).toMatchObject({ already: true })
    expect((await t.run((ctx) => ctx.db.get(inHand._id)))?.route).toBe('stopped')
    // Nor where the page has been taken over by another conversation in between: what was done before the stop was
    // done for the conversation that was stopped, and is not the new one's to be given
    const other = { harness: SESSION.harness, id: 'another-conversation' }
    const carried = yetToDrop.find((x) => x.delivery === 'pending' && x._id !== waitingStill._id)!
    await t.run((ctx) => ctx.db.patch(p.artifactId, { session: other }))
    expect(await m.as.mutation(api.delivery.claim, { ids: [carried._id], for: other })).toEqual([])
    expect((await t.run((ctx) => ctx.db.get(carried._id)))?.route).toBe('stopped')
    await t.mutation(internal.actions.readdress, { artifactId: p.artifactId })
    expect((await t.run(async (ctx) => (await ctx.db.query('actions').collect()).filter((x) => x.sessionId === other.id))).length).toBe(0)
    await t.run((ctx) => ctx.db.patch(p.artifactId, { session: SESSION }))
    // The person does something more on the page, after stopping
    await vi.advanceTimersByTimeAsync(50)
    const after = await alice.browser.mutation(api.actions.submit, {
      artifactId: p.artifactId,
      displayKey: displayKey('alice'),
      envelope: envelope('click-after-stop'),
    })
    // That one is as good as any click: a machine may take it
    expect(await m.as.mutation(api.delivery.claim, { ids: [after.actionId], for: SESSION })).toEqual([after.actionId])
    await m.as.mutation(api.delivery.release, { id: after.actionId })
    await settle(t)
    const all = await t.run((ctx) => ctx.db.query('actions').collect())
    expect(all.filter((x) => x.route === 'stopped').length).toBe(520)
    expect(all.filter((x) => x.delivery === 'pending' || x.delivery === 'leased').map((x) => x._id)).toEqual([after.actionId])
    expect((await t.run((ctx) => ctx.db.get(p.artifactId)))?.waiting).toBe(1)
  })

  test('a stop takes a hundred of what is waiting in its own step, however it is waiting and on however many pages, and the rest in steps that follow', async () => {
    const { t, alice, m, p } = await setup()
    // Two earlier pages of the same conversation, and on each of the three as much as one step may take of each way a click can be waiting
    const oldest = await publish(m, 'oldest', { session: SESSION })
    const older = await publish(m, 'older', { session: SESSION })
    await alice.browser.mutation(api.machines.wake, { machineId: m.id, harness: 'claude-code', on: true })
    await m.as.mutation(api.machines.runBegan, { modes: ['codex', 'claude-code'], for: SESSION })
    const made = Date.now()
    // Each carries as much as an action may
    const payload = JSON.stringify({ text: 'x'.repeat(LIMITS.actionPayloadBytes - 11) })
    expect(new TextEncoder().encode(payload).length).toBe(LIMITS.actionPayloadBytes)
    await t.run(async (ctx) => {
      const put = async (artifactId: string, from: number, setAside: boolean) => {
        const a = (await ctx.db.get(artifactId as never)) as { _id: never; userId: never; title: string }
        for (let i = 0; i < 200; i++)
          await ctx.db.insert('actions', {
            userId: a.userId,
            title: a.title,
            artifactId: a._id,
            clientActionId: `waiting-${from}-${String(i).padStart(4, '0')}`,
            name: 'press',
            payload,
            contentVersion: 1,
            createdAt: made + from + i,
            delivery: i % 2 ? 'leased' : 'pending',
            ...(i % 2 ? { leaseMachineId: m.id as never, leaseExpiresAt: made + 600_000 } : {}),
            ...(setAside ? { parkedBy: m.id as never } : { machineId: m.id as never }),
            harness: SESSION.harness,
            sessionId: SESSION.id,
          })
        await ctx.db.patch(a._id, { waiting: 200 })
      }
      await put(oldest.artifactId, 0, true)
      await put(older.artifactId, 1000, false)
      await put(p.artifactId, 2000, false)
    })
    await vi.advanceTimersByTimeAsync(5000)
    const stopped = async () => (await t.run((ctx) => ctx.db.query('actions').collect())).filter((x) => x.route === 'stopped').length
    expect(await alice.browser.mutation(api.artifacts.stop, { artifactId: p.artifactId })).toEqual({ stopping: true })
    // The step that tells the machine to stop is the one that must be kept: it reads and writes
    // a hundred actions and no more, where six hundred of this size are more than the backend
    // lets one step read, and it would have been refused with the stop in it
    expect(await stopped()).toBe(100)
    expect((await alice.browser.query(api.artifacts.get, { slug: 'plan' })).run).toMatchObject({ stopping: true })
    await settle(t)
    expect(await stopped()).toBe(600)
    expect((await alice.browser.query(api.artifacts.list, {})).map((x) => x.pending)).toEqual([0, 0, 0])
  })

  test('a page deleted while a stop is still dropping what waited on it gives back what was waiting on it once, and what waits on another page goes on being counted', async () => {
    const { t, alice, m, p } = await setup()
    const another = { harness: 'claude-code', id: 'sess-2' }
    const other = await publish(m, 'other', { session: another })
    await alice.browser.mutation(api.machines.wake, { machineId: m.id, harness: 'claude-code', on: true })
    await m.as.mutation(api.machines.runBegan, { modes: ['codex', 'claude-code'], for: SESSION })
    const made = Date.now()
    await t.run(async (ctx) => {
      const put = async (artifactId: string, of: { harness: string; id: string }, n: number) => {
        const a = (await ctx.db.get(artifactId as never)) as { _id: never; userId: never; title: string }
        for (let i = 0; i < n; i++)
          await ctx.db.insert('actions', {
            userId: a.userId,
            title: a.title,
            artifactId: a._id,
            clientActionId: `waiting-${of.id}-${String(i).padStart(4, '0')}`,
            name: 'press',
            payload: '{}',
            contentVersion: 1,
            createdAt: made + i,
            delivery: 'pending',
            machineId: m.id as never,
            harness: of.harness,
            sessionId: of.id,
          })
        await ctx.db.patch(a._id, { waiting: n })
      }
      await put(p.artifactId, SESSION, 300)
      await put(other.artifactId, another, 40)
      const [tally] = await ctx.db.query('tallies').collect()
      await ctx.db.patch(tally!._id, { waiting: 340 })
    })
    await vi.advanceTimersByTimeAsync(1000)
    const at = Date.now()
    expect(await alice.browser.mutation(api.artifacts.stop, { artifactId: p.artifactId })).toEqual({ stopping: true })
    // The stop has dropped its first hundred, and two hundred of the page's are still to be dropped
    expect((await totals(t)).waiting).toBe(240)
    await alice.browser.mutation(api.artifacts.remove, { artifactId: p.artifactId })
    // Deleting the page gave back all that still counted as waiting on it
    expect((await totals(t)).waiting).toBe(40)
    // The stop's next step comes before the page's records have been cleared away, and finds them: it gives back none of them again
    await t.mutation(internal.artifacts.dropRest, { userId: alice.user as never, machineId: m.id, session: SESSION, at, artifactId: p.artifactId })
    expect((await totals(t)).waiting).toBe(40)
    await settle(t)
    expect((await totals(t)).waiting).toBe(40)
    expect((await alice.browser.query(api.artifacts.list, {})).map((x) => [x.slug, x.pending])).toEqual([['other', 40]])
  })

  test.each([false, true])(
    'the inbox stays within its byte and response limits with forty listeners and five queues of maximum payloads, paged: %s',
    async (paged) => {
      const t = backend()
      await person(t, 'alice')
      const m = await machineOf(t, 'alice')
      const queues = ['codex', 'claude-code', 'pi', 'opencode', 'hermes']
      const listening = Array.from({ length: 40 }, (_, i) => ({ harness: 'claude-code', id: `z-listener-${String(i).padStart(2, '0')}` }))
      const now = Date.now()
      // Each carries as much as an action may
      const payload = JSON.stringify({ text: 'x'.repeat(LIMITS.actionPayloadBytes - 11) })
      await t.run(async (ctx) => {
        const machine = (await ctx.db.get(m.id as never)) as { _id: never; userId: never }
        await ctx.db.patch(machine._id, { wakes: queues.map((harness) => ({ harness, since: now - 10_000 })) })
        let pages = 0
        const put = async (of: { harness: string; id: string }, n: number, at: number, addressed = true) => {
          const artifactId = await ctx.db.insert('artifacts', {
            userId: machine.userId,
            slug: `page-${++pages}`,
            title: 'Page',
            currentVersion: 1,
            lastVersion: 1,
            bytes: 1,
            createdAt: now,
            updatedAt: now,
            machineId: machine._id,
            session: of,
            waiting: n,
          })
          // The paged case must also pay for both attended-index reads beyond timer clicks.
          const attendedLookups = paged && addressed && !of.id.startsWith('z-listener')
          const count = attendedLookups ? Math.max(n, 10) : n
          for (let i = 0; i < count; i++)
            await ctx.db.insert('actions', {
              userId: machine.userId,
              title: 'Page',
              artifactId,
              clientActionId: `click-${pages}-${String(i).padStart(3, '0')}`,
              name: 'press',
              payload,
              ...(attendedLookups ? { attended: i === count - 1 ? undefined : i === count - 2 } : {}),
              contentVersion: 1,
              createdAt: at + i,
              madeAt: at + i,
              delivery: 'pending',
              ...(addressed ? { machineId: machine._id } : {}),
              harness: of.harness,
              sessionId: of.id,
            })
        }
        for (const s of listening) {
          await put(s, 2, now - 500)
          // And two that are addressed to no machine, as a click is whose page was made on a machine that is gone
          await put(s, 2, now - 400, false)
        }
        for (const harness of queues) {
          // One conversation that has waited longest, one that was used last, and twelve more by their names
          await put({ harness, id: 'b-old' }, 40, now - 3000)
          await put({ harness, id: 'c-new' }, 20, now - 100)
          for (let n = 0; n < 12; n++) await put({ harness, id: `a-head${String(n).padStart(2, '0')}` }, 1, now - 1500)
        }
      })
      // The query itself, asked as the machine asks it, with everything it reads of a click counted: also what it reads twice
      const asked = await t.run(async (ctx) => {
        const { db, read } = watched(ctx.db)
        const identity = { issuer: SITE, subject: m.id, kind: 'machine' }
        const answer = await ((paged ? inboxPageQuery : inboxQuery) as any)._handler(
          { ...ctx, db, auth: { getUserIdentity: async () => identity } },
          { listening, queues, ...(paged ? { after: [{ harness: 'codex', id: 'a-head05' }] } : {}) },
        )
        const clicks: { id: string; at: number; attended: boolean | null; session: { harness: string; id: string } }[] = paged ? answer.clicks : answer
        const carried = read.filter((row) => typeof row.payload === 'string').map((row) => new TextEncoder().encode(row.payload).length)
        return { read: carried.reduce((sum, n) => sum + n + 2048, 0), clicks }
      })
      // The backend refuses a query that reads over 16 MB. Include every repeated read and
      // the allowance for each action's fields beside its maximum payload.
      expect(asked.read).toBeLessThanOrEqual(12 * 1024 * 1024)
      const of = (harness: string, id: string) => asked.clicks.filter((c) => c.session.harness === harness && c.session.id === id)
      // Listeners keep their oldest two. Each queue has room for a conversation's oldest
      // work and, in the paged case, its attended click beyond the timer backlog.
      for (const s of listening) expect(of(s.harness, s.id).map((c) => c.at)).toEqual([now - 500, now - 499])
      for (const harness of queues) {
        const id = paged ? (harness === 'codex' ? 'a-head06' : 'a-head00') : 'b-old'
        const oldest = of(harness, id).map((c) => c.at)
        expect(oldest.length).toBeGreaterThan(0)
        if (paged) {
          expect(oldest).toEqual([now - 1500, now - 1500 + 8])
          expect(of(harness, id).at(-1)?.attended).toBe(true)
        } else expect(oldest).toEqual(oldest.map((_, i) => now - 3000 + i))
      }
      expect(asked.clicks.length).toBeLessThanOrEqual(150)
      expect(new Set(asked.clicks.map((c) => c.id)).size).toBe(asked.clicks.length)
    },
  )

  test('a conversation that its machine says has not loaded It’s add-on is said so on its page and on the site, by its pages alone, until the machine says otherwise', async () => {
    const { t, alice, m } = await setup()
    const listening = async () => (await alice.browser.query(api.artifacts.get, { slug: 'plan' })).listening
    const site = () => alice.browser.query(api.artifacts.notLoaded, {})
    expect(await listening()).toBeNull()
    expect(await site()).toEqual([])
    // Only Claude Code's are kept, and one that has no pages is said nowhere on the site
    await m.as.mutation(api.machines.notLoaded, {
      conversations: [
        { harness: 'claude-code', sessionId: 'sess-1', since: 1 },
        { harness: 'claude-code', sessionId: 'no-pages', since: 2 },
        { harness: 'codex', sessionId: 'sess-1', since: 3 },
      ],
    })
    expect(await listening()).toBe('not_loaded')
    const seenAt = (await t.run((ctx) => ctx.db.get(m.id)))!.lastSeenAt
    expect(await site()).toEqual([{ harness: 'claude-code', slugs: ['plan'], title: 'Title of plan', seenAt }])
    expect((await m.as.query(api.machines.me, {})).notLoaded).toBe(2)
    // A page of another conversation is not said to be one of them
    await publish(m, 'other', { session: { harness: 'claude-code', id: 'sess-2' } })
    expect((await alice.browser.query(api.artifacts.get, { slug: 'other' })).listening).toBeNull()
    expect((await site())[0]!.slugs).toEqual(['plan'])
    // Another person is told nothing of it, nor is a screen of the person's own, and nobody but the machine can say it
    const bob = await person(t, 'bob')
    expect(await bob.browser.query(api.artifacts.notLoaded, {})).toEqual([])
    const screen = await paired(t, 'alice', 'screen', displayKey('screen'))
    expect(await screen.browser.query(api.artifacts.notLoaded, {})).toEqual([])
    expect(await code(alice.browser.mutation(api.machines.notLoaded, { conversations: [] }))).toBe('forbidden')
    // A machine that says it is stopping says nothing of it any more, until it is heard from again
    await m.as.mutation(api.machines.stopping, {})
    expect(await listening()).toBeNull()
    expect(await site()).toEqual([])
    expect((await m.as.query(api.machines.me, {})).notLoaded).toBe(0)
    await m.as.mutation(api.machines.report, {
      harnesses: [
        { id: 'claude-code', addon: 'connected' },
        { id: 'codex', addon: 'connected' },
      ],
      connectorVersion: '0.1.36',
    })
    expect(await listening()).toBe('not_loaded')
    // A machine that has gone quiet without saying it was stopping, as one does that lost its power, says nothing of it either
    await vi.advanceTimersByTimeAsync(ALIVE.onlineMs + 1000)
    expect(await listening()).toBeNull()
    expect(await site()).toEqual([])
    await m.as.mutation(api.machines.report, {
      harnesses: [
        { id: 'claude-code', addon: 'connected' },
        { id: 'codex', addon: 'connected' },
      ],
      connectorVersion: '0.1.36',
    })
    expect(await listening()).toBe('not_loaded')
    // And once the add-on is heard from there, the machine says so, and it is gone
    await m.as.mutation(api.machines.notLoaded, { conversations: [{ harness: 'claude-code', sessionId: 'no-pages', since: 2 }] })
    expect(await listening()).toBeNull()
    expect(await site()).toEqual([])
    await m.as.mutation(api.machines.notLoaded, { conversations: [] })
    expect((await t.run((ctx) => ctx.db.get(m.id)))!.notLoaded).toBeUndefined()
  })

  test('a reopened conversation is said to be running for as long as its machine says so, and anyone who can use the page can stop it: what was waiting by then goes with the stop', async () => {
    const { t, alice, m, p, click } = await setup()
    await alice.browser.mutation(api.machines.wake, { machineId: m.id, harness: 'claude-code', on: true })
    const onPage = async () => (await alice.browser.query(api.artifacts.get, { slug: 'plan' })).run
    const offered = async () => (await inbox(m, [], ['claude-code'])).map((c) => c.id)
    expect(await onPage()).toBeNull()
    // Nothing is running, so there is nothing to stop
    expect(await alice.browser.mutation(api.artifacts.stop, { artifactId: p.artifactId })).toEqual({ stopping: false })
    const first = (await click('click-run-0001')).actionId
    await m.as.mutation(api.delivery.claim, { ids: [first as never], for: SESSION })
    const began = Date.now()
    await m.as.mutation(api.machines.runBegan, { modes: ['codex', 'claude-code'], for: SESSION })
    expect(await onPage()).toMatchObject({ since: began, stopping: false })
    expect((await m.as.query(api.machines.me, {})).runs).toEqual([{ harness: 'claude-code', sessionId: 'sess-1', since: began }])
    // Said twice, it is one run
    await m.as.mutation(api.machines.runBegan, { modes: ['codex', 'claude-code'], for: SESSION })
    expect((await m.as.query(api.machines.me, {})).runs.length).toBe(1)
    await vi.advanceTimersByTimeAsync(5000)
    const waiting = (await click('click-run-0002')).actionId
    expect(await offered()).toEqual([waiting])
    expect((await alice.browser.query(api.artifacts.list, {})).find((x) => x.slug === 'plan')!.pending).toBe(2)
    // A screen can stop it, as it can click
    const screen = await paired(t, 'alice', 'screen', displayKey('screen'))
    expect(await screen.browser.mutation(api.artifacts.stop, { artifactId: p.artifactId })).toEqual({ stopping: true })
    expect(await onPage()).toMatchObject({ stopping: true })
    expect((await m.as.query(api.machines.me, {})).runs).toMatchObject([{ harness: 'claude-code', sessionId: 'sess-1', stop: true }])
    // What was waiting when it was stopped goes with the stop: it is not reopened for, it is not handed to the
    // conversation when that is next opened, and it no longer counts as waiting on the page
    expect(await offered()).toEqual([])
    expect((await inbox(m)).map((c) => c.id)).toEqual([])
    expect((await alice.browser.query(api.actions.forArtifact, { slug: 'plan' })).find((x) => x.id === waiting)).toMatchObject({
      delivery: 'handed_off',
      route: 'stopped',
      outcome: 'failed',
    })
    // And so does the one the stopped turn was given, and anything its machine held for the run's own add-on:
    // nothing of that conversation's is left waiting, and nothing of it comes back with the next click
    expect((await alice.browser.query(api.actions.forArtifact, { slug: 'plan' })).find((x) => x.id === first)).toMatchObject({
      delivery: 'handed_off',
      route: 'stopped',
    })
    // Each says when it was dropped, which is no earlier than the stop the page tells of: the site counts by that what this stop dropped
    const stoppedAt = (await alice.browser.query(api.artifacts.get, { slug: 'plan' }))!.stoppedAt!
    expect(
      (await alice.browser.query(api.actions.forArtifact, { slug: 'plan' })).filter((x) => x.route === 'stopped').map((x) => x.handedAt! >= stoppedAt),
    ).toEqual([true, true])
    expect((await alice.browser.query(api.artifacts.list, {})).find((x) => x.slug === 'plan')!.pending).toBe(0)
    // The machine saying afterwards that it had handed that one over changes nothing, and is no error
    expect(await m.as.mutation(api.delivery.handedOff, { id: first as never, route: 'queue' })).toMatchObject({ already: true })
    // The machine is told, as it says the run is over, that the person had stopped it: it may not have heard yet
    expect(await m.as.mutation(api.machines.runEnded, { for: SESSION })).toEqual({ stopped: true })
    expect(await onPage()).toBeNull()
    expect(await offered()).toEqual([])
    // What is done after it reopens the conversation as before
    await vi.advanceTimersByTimeAsync(1000)
    const next = (await click('click-run-0003')).actionId
    expect(await offered()).toEqual([next])
    // A machine with nothing named says that nothing it reopened is running
    await m.as.mutation(api.machines.runBegan, { modes: ['codex', 'claude-code'], for: SESSION })
    await m.as.mutation(api.machines.runEnded, {})
    expect((await m.as.query(api.machines.me, {})).runs).toEqual([])
    // Why a conversation could not be reopened is said on its page, and taken back once it has run
    const failedOn = async () => (await alice.browser.query(api.artifacts.get, { slug: 'plan' })).wakeFailed
    expect(await failedOn()).toBeNull()
    const at = Date.now()
    await m.as.mutation(api.machines.wakeFailed, { for: SESSION, why: 'Claude Code was not found' })
    expect(await failedOn()).toEqual({ at, why: 'Claude Code was not found' })
    await m.as.mutation(api.machines.wakeFailed, { for: SESSION, why: 'x'.repeat(500) })
    expect((await failedOn())?.why.length).toBe(300)
    // Ended without having run, it is still so, and nobody had stopped it
    expect(await m.as.mutation(api.machines.runEnded, { for: SESSION })).toEqual({ stopped: false })
    expect(await failedOn()).not.toBeNull()
    await m.as.mutation(api.machines.runEnded, { for: SESSION, ok: true })
    expect(await failedOn()).toBeNull()
    expect(await code(alice.browser.mutation(api.machines.wakeFailed, { for: SESSION, why: 'x' }))).toBe('forbidden')
    // Another person can stop nothing of it, and a machine cannot stop for a person
    const bob = await person(t, 'bob')
    await m.as.mutation(api.machines.runBegan, { modes: ['codex', 'claude-code'], for: SESSION })
    expect(await code(bob.browser.mutation(api.artifacts.stop, { artifactId: p.artifactId }))).toBe('not_found')
    expect(await code(m.as.mutation(api.artifacts.stop, { artifactId: p.artifactId }))).toBe('forbidden')
    expect(await onPage()).toMatchObject({ stopping: false })
  })

  test('a machine that says a stopped run is over is told it was stopped, however often it says so, and of that run alone', async () => {
    const { alice, m, p } = await setup()
    await m.as.mutation(api.machines.runBegan, { modes: ['codex', 'claude-code'], for: SESSION, run: 'stopped-run' })
    expect(await alice.browser.mutation(api.artifacts.stop, { artifactId: p.artifactId })).toEqual({ stopping: true })
    expect(await m.as.mutation(api.machines.runEnded, { for: SESSION, run: 'stopped-run' })).toEqual({ stopped: true })
    // Said again, as by a machine that did not hear the answer: the run is gone, and the stop is still told
    expect(await m.as.mutation(api.machines.runEnded, { for: SESSION, run: 'stopped-run' })).toEqual({ stopped: true })
    // Another run of the same conversation was not stopped
    await m.as.mutation(api.machines.runBegan, { modes: ['codex', 'claude-code'], for: SESSION, run: 'next-run' })
    expect(await m.as.mutation(api.machines.runEnded, { for: SESSION, run: 'next-run' })).toEqual({ stopped: false })
  })

  test('the ending of an earlier run of a conversation, told late, does not take away the run that has begun since, and an ending that names none is never that of a named run', async () => {
    const { m } = await setup()
    const runs = async () => (await m.as.query(api.machines.me, {})).runs.map((r) => (r as { run?: string }).run ?? null)
    await m.as.mutation(api.machines.runBegan, { modes: ['codex', 'claude-code'], for: SESSION, run: 'first' })
    // The same conversation is reopened again before the first run's ending has been heard
    await m.as.mutation(api.machines.runBegan, { modes: ['codex', 'claude-code'], for: SESSION, run: 'second' })
    expect(await runs()).toEqual(['second'])
    await m.as.mutation(api.machines.runEnded, { for: SESSION, run: 'first' })
    await m.as.mutation(api.machines.runEnded, { for: SESSION })
    expect(await runs()).toEqual(['second'])
    await m.as.mutation(api.machines.runEnded, { for: SESSION, run: 'second', ok: true })
    expect(await runs()).toEqual([])
    // A run begun with no name, as an earlier It begins them, is ended by an ending with none and by no other
    await m.as.mutation(api.machines.runBegan, { modes: ['codex', 'claude-code'], for: SESSION })
    await m.as.mutation(api.machines.runEnded, { for: SESSION, run: 'second' })
    expect(await runs()).toEqual([null])
    await m.as.mutation(api.machines.runEnded, { for: SESSION })
    expect(await runs()).toEqual([])
  })

  test('a run is not said to begin for something a stop has dropped meanwhile: the stop a person pressed beside the run before is not lost on the run that was being got ready', async () => {
    const { alice, m, p, click } = await setup()
    await alice.browser.mutation(api.machines.wake, { machineId: m.id, harness: 'claude-code', on: true })
    const listed = async () => (await m.as.query(api.machines.me, {})).runs.map((r) => [(r as { run?: string }).run ?? null, r.stop ?? false])
    // The run before is over on its machine, and It still has it down as running: its ending has not been heard
    await m.as.mutation(api.machines.runBegan, { modes: ['codex', 'claude-code'], for: SESSION, run: 'before' })
    // The next thing done on the page is taken by the machine, which gets a new run ready for it
    const waiting = (await click('click-0001')).actionId
    await m.as.mutation(api.delivery.claim, { ids: [waiting as never], for: SESSION })
    await vi.advanceTimersByTimeAsync(1000)
    // The person presses Stop, beside the run that is still listed
    expect(await alice.browser.mutation(api.artifacts.stop, { artifactId: p.artifactId })).toEqual({ stopping: true })
    // Told now that the new run begins for that click, It says the click was stopped, and lists no new run
    expect(await m.as.mutation(api.machines.runBegan, { modes: ['codex', 'claude-code'], for: SESSION, run: 'next', ids: [waiting] })).toEqual({
      stopped: true,
    })
    expect(await listed()).toEqual([['before', true]])
    // What is done after the stop is reopened for as before, and a run told of with nothing named begins as it always did
    await vi.advanceTimersByTimeAsync(1000)
    const after = (await click('click-0002')).actionId
    expect(await m.as.mutation(api.machines.runBegan, { modes: ['codex', 'claude-code'], for: SESSION, run: 'next', ids: [after] })).toEqual({
      stopped: false,
      mode: 'auto',
    })
    expect(await listed()).toEqual([['next', false]])
    expect(await m.as.mutation(api.machines.runBegan, { modes: ['codex', 'claude-code'], for: SESSION, run: 'another' })).toEqual({
      stopped: false,
      mode: 'auto',
    })
    // A click that is no longer there is not there to be reopened for: its page was deleted meanwhile, and what the stop said of it went with it
    expect(await m.as.mutation(api.machines.runBegan, { modes: ['codex', 'claude-code'], for: SESSION, run: 'another', ids: ['not an id'] })).toEqual({
      stopped: true,
    })
    await alice.browser.mutation(api.artifacts.remove, { artifactId: p.artifactId })
    expect(await m.as.mutation(api.machines.runBegan, { modes: ['codex', 'claude-code'], for: SESSION, run: 'another', ids: [after] })).toEqual({
      stopped: true,
    })
    expect(await listed()).toEqual([['another', false]])
  })

  test('a run is not said to begin where reopening was switched off for its app since the machine last heard', async () => {
    const { alice, m, click } = await setup()
    await alice.browser.mutation(api.machines.wake, { machineId: m.id, harness: 'claude-code', on: true })
    const waiting = (await click('click-0001')).actionId
    await m.as.mutation(api.delivery.claim, { ids: [waiting as never], for: SESSION })
    // The person switches it off, and the machine, which has not heard yet, says the run begins
    await alice.browser.mutation(api.machines.wake, { machineId: m.id, harness: 'claude-code', on: false })
    expect(await m.as.mutation(api.machines.runBegan, { modes: ['codex', 'claude-code'], for: SESSION, run: 'next', ids: [waiting] })).toEqual({
      stopped: false,
      off: true,
    })
    expect((await m.as.query(api.machines.me, {})).runs).toEqual([])
    await alice.browser.mutation(api.machines.wake, { machineId: m.id, harness: 'claude-code', on: true })
    expect(await m.as.mutation(api.machines.runBegan, { modes: ['codex', 'claude-code'], for: SESSION, run: 'next', ids: [waiting] })).toEqual({
      stopped: false,
      mode: 'auto',
    })
  })

  test('clicks that were set aside, or are another machine’s, never hide one a listening machine may take', async () => {
    const { t, alice, m: old, p } = await setup()
    // Another of the person's machines, which stays enrolled and has clicks of its own for a
    // conversation of the same name
    const elsewhere = await machineOf(t, 'alice', 'desktop')
    // Clicks for the conversation that the machine about to listen may not deliver: some set
    // aside with no machine, as a revoked machine's are, and some that are the other machine's
    await t.run(async (ctx) => {
      const a = (await ctx.db.get(p.artifactId))!
      const row = (i: number, extra: Record<string, unknown>) =>
        ctx.db.insert('actions', {
          userId: a.userId,
          title: a.title,
          artifactId: a._id,
          clientActionId: `stuck-${String(i).padStart(4, '0')}`,
          name: 'press',
          payload: '{}',
          contentVersion: 1,
          createdAt: Date.now() + i,
          delivery: 'pending',
          harness: SESSION.harness,
          sessionId: SESSION.id,
          ...extra,
        })
      for (let i = 0; i < 12; i++) await row(i, { parkedBy: old.id })
      for (let i = 12; i < 24; i++) await row(i, { machineId: elsewhere.id })
    })
    await vi.advanceTimersByTimeAsync(1000)
    // The person signs this computer in again, as a new machine that does not take the old one's place
    await alice.browser.mutation(api.machines.revoke, { machineId: old.id as never })
    await settle(t)
    const fresh = await machineOf(t, 'alice', 'laptop again')
    const pressed = await alice.browser.mutation(api.actions.submit, {
      artifactId: p.artifactId,
      displayKey: displayKey('alice'),
      envelope: envelope('click-fresh'),
    })
    // The conversation is here and listening on the new machine: the click just made is offered,
    // whatever stands before it in the order they were made
    expect((await inbox(fresh)).map((c) => c.id)).toEqual([pressed.actionId])
    expect(await fresh.as.mutation(api.delivery.claim, { ids: [pressed.actionId], for: SESSION })).toEqual([pressed.actionId])
  })

  test('a page whose machine is gone belongs, from the first click of it that another machine takes for its conversation, to that machine: clicks go there with nobody listening, and it can be reopened there', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const old = await machineOf(t, 'alice', 'laptop')
    const p = await publish(old, 'plan', { session: SESSION })
    const press = async (id: string) =>
      (await alice.browser.mutation(api.actions.submit, { artifactId: p.artifactId, displayKey: displayKey('alice'), envelope: envelope(id) })).actionId
    const page = () => alice.browser.query(api.artifacts.get, { slug: 'plan' })
    const sentTo = async (id: string) => ((await t.run((ctx) => ctx.db.get(id as never))) as { machineId?: string } | null)?.machineId
    await alice.browser.mutation(api.machines.revoke, { machineId: old.id as never })
    await settle(t)
    // Its machine was removed: the site is told so, and there is nowhere to reopen its conversation
    expect(await page()).toMatchObject({ machine: 'laptop', machineGone: true, machineSeenAt: null, wake: null })
    // The computer joins again as a new machine that names no earlier identity, and another of the person's machines is there too
    const again = await machineOf(t, 'alice', 'laptop again')
    const other = await machineOf(t, 'alice', 'server')
    await again.as.mutation(api.machines.report, { connectorVersion: '0.1.0', harnesses: [{ id: 'claude-code', addon: 'connected' }] })
    const first = await press('click-first')
    expect(await sentTo(first)).toBeUndefined()
    // A machine that takes it for no conversation takes the click and not the page
    expect(await other.as.mutation(api.delivery.claim, { ids: [first as never] })).toEqual([first])
    await settle(t)
    expect(await page()).toMatchObject({ machine: 'laptop', machineGone: true })
    await other.as.mutation(api.delivery.release, { id: first as never })
    // Its conversation is open on the machine that joined again, which takes the click for it: the page is that machine's now
    expect(await again.as.mutation(api.delivery.claim, { ids: [first as never], for: SESSION })).toEqual([first])
    await settle(t)
    expect(await page()).toMatchObject({ machine: 'laptop again', machineGone: false, wake: null })
    await t.run((ctx) => ctx.db.patch(again.id, { wanted: ['claude-code'] }))
    expect((await page()).wake).toEqual({ machineId: again.id, harness: 'claude-code', on: false })
    expect((await page()).machineSeenAt).toBeGreaterThan(0)
    // The next click is that machine's with nobody listening, and no other machine is offered it
    const second = await press('click-second')
    expect(await sentTo(second)).toBe(again.id)
    expect((await inbox(other)).map((c) => c.id)).toEqual([])
    expect(await other.as.mutation(api.delivery.claim, { ids: [second as never], for: SESSION })).toEqual([])
  })

  test('nor do another person’s clicks for a conversation of the same name, however many, or clicks set aside on both sides of it', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const bob = await person(t, 'bob')
    const hers = await machineOf(t, 'alice')
    const listener = await machineOf(t, 'alice', 'listener')
    const his = await machineOf(t, 'bob')
    const parker = await machineOf(t, 'alice', 'parker')
    const ap = await publish(hers, 'plan', { session: SESSION })
    const bp = await publish(his, 'plan', { session: SESSION })
    const set = await publish(parker, 'aside', { session: SESSION })
    // Both pages' machines are gone, so clicks on them belong to no machine
    await bob.browser.mutation(api.machines.revoke, { machineId: his.id })
    await alice.browser.mutation(api.machines.revoke, { machineId: hers.id })
    await settle(t)
    const press = async (who: typeof alice, name: string, artifactId: typeof ap.artifactId, id: string) => {
      await vi.advanceTimersByTimeAsync(1)
      return (await who.browser.mutation(api.actions.submit, { artifactId, displayKey: displayKey(name), envelope: envelope(id) })).actionId
    }
    const aside = async (id: string) =>
      expect(await parker.as.mutation(api.delivery.park, { id: (await press(alice, 'alice', set.artifactId, id)) as never, for: SESSION })).toBe(true)
    // Before hers: eight of his, and eight of her own that were set aside
    for (let i = 0; i < 8; i++) await press(bob, 'bob', bp.artifactId, `his-before-${i}`)
    for (let i = 0; i < 8; i++) await aside(`aside-before-${i}`)
    const first = await press(alice, 'alice', ap.artifactId, 'hers-first')
    const second = await press(alice, 'alice', ap.artifactId, 'hers-second')
    const third = await press(alice, 'alice', ap.artifactId, 'hers-third')
    // And after hers: as many again
    for (let i = 0; i < 8; i++) await press(bob, 'bob', bp.artifactId, `his-after-${i}`)
    for (let i = 0; i < 8; i++) await aside(`aside-after-${i}`)
    // Her listening machine is offered hers, the oldest first, and nothing of his
    expect((await inbox(listener)).map((c) => c.id)).toEqual([first, second])
    expect(await listener.as.mutation(api.delivery.claim, { ids: [first as never], for: SESSION })).toEqual([first])
    expect((await inbox(listener)).map((c) => c.id)).toEqual([second, third])
  })

  test('a computer enrolled again twice before the first hand-over ran still ends up with the pages its first identity made', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const first = await machineOf(t, 'alice', 'first')
    const thread = { harness: 'codex', id: 'closed-thread' }
    const p = await publish(first, 'plan', { session: thread })
    await first.as.mutation(api.machines.leave, {})
    const second = await machineOf(t, 'alice', 'second', first.id)
    // Signed in once more before anything scheduled has run
    await second.as.mutation(api.machines.leave, {})
    const third = await machineOf(t, 'alice', 'third', second.id)
    await settle(t)
    expect((await t.run((ctx) => ctx.db.get(p.artifactId)))?.machineId).toBe(third.id)
    const click = await alice.browser.mutation(api.actions.submit, {
      artifactId: p.artifactId,
      displayKey: displayKey('alice'),
      envelope: envelope('after-second-replace'),
    })
    // Codex's own queue on the newest identity is offered the click, with no conversation open
    expect((await inbox(third, [], ['codex'])).map((c) => c.id)).toEqual([click.actionId])
    // An identity that is someone else's, or still live, is never walked back through
    const bob = await person(t, 'bob')
    void bob
    const his = await machineOf(t, 'bob', 'his', third.id)
    await settle(t)
    expect((await t.run((ctx) => ctx.db.get(p.artifactId)))?.machineId).toBe(third.id)
    expect(((await t.run((ctx) => ctx.db.get(his.id as never))) as { replaces?: string } | null)?.replaces).toBeUndefined()
  })

  test('enrolled again six times before any hand-over ran, the computer’s newest identity still gets the pages its first one made', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const first = await machineOf(t, 'alice')
    let last = first
    const thread = { harness: 'codex', id: 'closed-thread' }
    const p = await publish(first, 'plan', { session: thread })
    for (let i = 0; i < 6; i++) {
      await last.as.mutation(api.machines.leave, {})
      // Only the clock moves, so that enrolling again is allowed and nothing scheduled runs
      vi.setSystemTime(Date.now() + 12_001)
      last = await machineOf(t, 'alice', `again-${i}`, last.id)
    }
    await settle(t)
    expect((await t.run((ctx) => ctx.db.get(p.artifactId)))?.machineId).toBe(last.id)
    const click = await alice.browser.mutation(api.actions.submit, {
      artifactId: p.artifactId,
      displayKey: displayKey('alice'),
      envelope: envelope('after-six'),
    })
    expect((await inbox(last, [], ['codex'])).map((c) => c.id)).toEqual([click.actionId])
  })

  test('a computer that comes back after more than a month still gets its pages: cleanup keeps a revoked machine’s record while a page names it', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const first = await machineOf(t, 'alice')
    const idle = await machineOf(t, 'alice', 'made nothing')
    const thread = { harness: 'codex', id: 'closed-thread' }
    const p = await publish(first, 'plan', { session: thread })
    await first.as.mutation(api.machines.leave, {})
    await idle.as.mutation(api.machines.leave, {})
    await settle(t)
    vi.setSystemTime(Date.now() + 31 * 86_400_000)
    await t.mutation(internal.retention.sweepRecords, {})
    // The one a page names is kept, and the one that made nothing is gone
    expect(await t.run((ctx) => ctx.db.get(first.id as never))).not.toBeNull()
    expect(await t.run((ctx) => ctx.db.get(idle.id as never))).toBeNull()
    const back = await machineOf(t, 'alice', 'back again', first.id)
    await settle(t)
    expect((await t.run((ctx) => ctx.db.get(p.artifactId)))?.machineId).toBe(back.id)
    const click = await alice.browser.mutation(api.actions.submit, {
      artifactId: p.artifactId,
      displayKey: displayKey('alice'),
      envelope: envelope('back-late'),
    })
    expect((await inbox(back, [], ['codex'])).map((c) => c.id)).toEqual([click.actionId])
    // With no page naming it any more, the old record goes at the next cleanup a month on
    vi.setSystemTime(Date.now() + 31 * 86_400_000)
    await t.mutation(internal.retention.sweepRecords, {})
    expect(await t.run((ctx) => ctx.db.get(first.id as never))).toBeNull()
  })

  test('a click on a page whose machine was revoked waits where any of the person’s machines can take it', async () => {
    const { t, alice, m, p, click } = await setup()
    await alice.browser.mutation(api.machines.revoke, { machineId: m.id })
    const { actionId } = await click('click-0001')
    const other = await machineOf(t, 'alice', 'server')
    expect((await t.run((ctx) => ctx.db.get(actionId)))?.machineId).toBeUndefined()
    expect((await other.as.query(api.delivery.waiting, { slug: 'plan' })).map((c) => c.id)).toEqual([actionId])
    expect((await other.as.query(api.delivery.allWaiting, {})).length).toBe(1)
    void p
  })

  test('what is listed for a conversation is what waits on its own pages and on pages no conversation has, and with no conversation named, everything', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const another = { harness: 'codex', id: 'thread-2' }
    const pages = {
      mine: await publish(m, 'workout', { session: SESSION }),
      theirs: await publish(m, 'creatine', { session: another }),
      nobodys: await publish(m, 'shopping'),
    }
    const clicked: Record<string, string> = {}
    for (const [whose, p] of Object.entries(pages)) {
      vi.setSystemTime(Date.now() + 1000)
      const made = await alice.browser.mutation(api.actions.submit, {
        artifactId: p.artifactId,
        displayKey: displayKey('alice'),
        envelope: envelope(`click-${whose}`),
      })
      clicked[whose] = made.actionId
    }
    const listed = async (asking?: { harness: string; id: string }) =>
      (await m.as.query(api.delivery.allWaiting, asking ? { for: asking } : {})).map((c) => c.id)
    expect(await listed(SESSION)).toEqual([clicked.nobodys, clicked.mine])
    expect(await listed(another)).toEqual([clicked.nobodys, clicked.theirs])
    expect(await listed()).toEqual([clicked.nobodys, clicked.theirs, clicked.mine])
    // A page that another conversation takes takes what waits on it along
    await publish(m, 'creatine', { session: SESSION, take: true })
    await settle(t)
    expect(await listed(SESSION)).toEqual([clicked.nobodys, clicked.theirs, clicked.mine])
    expect(await listed(another)).toEqual([clicked.nobodys])
  })

  test('clicks are rate limited for one page, so that one page cannot use up what the others need', async () => {
    const { alice, m, click } = await setup()
    const results = []
    // More than a person clicks in half a minute of quick play is taken at once
    for (let i = 0; i < 130; i++) results.push(await code(click(`click-${String(i).padStart(4, '0')}`)))
    expect(results.filter((r) => r === 'ok').length).toBe(120)
    expect(results.at(-1)).toBe('rate_limited')
    const other = await publish(m, 'other', { session: SESSION })
    expect(
      await code(
        alice.browser.mutation(api.actions.submit, { artifactId: other.artifactId, displayKey: displayKey('alice'), envelope: envelope('click-other') }),
      ),
    ).toBe('ok')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(await code(click('click-later'))).toBe('ok')
  })

  test('the largest clicks cannot be sent at the fastest rate', async () => {
    const { t, click } = await setup()
    const big = JSON.stringify('x'.repeat(LIMITS.actionPayloadBytes - 100))
    const results = []
    // Just under one a second is within the count for a page. As small clicks that could go on for ever
    for (let i = 0; i < 240; i++) {
      results.push(await code(click(`big-${String(i).padStart(4, '0')}`, { payload: big })))
      // A limit that is reached is written down by a job of its own, which is let run before the clock moves
      if (results.at(-1) === 'ok') await runWhatIsDue(t)
      else dropWhatAFailedCallScheduled()
      await vi.advanceTimersByTimeAsync(1100)
    }
    // As the largest clicks allowed, the bytes run out: about 4 MB at once and half a megabyte a minute after
    const refused = results.filter((r) => r === 'rate_limited').length
    expect(refused).toBeGreaterThan(10)
    expect(results.slice(0, 100).every((r) => r === 'ok')).toBe(true)
  })

  test('a clock that is set back takes nothing away from what a limit allows', async () => {
    const { click } = await setup()
    expect(await code(click('click-0001'))).toBe('ok')
    // The machine It runs on has its clock set back an hour: counted on from a time that is now still to come, an hour's worth would be taken off
    vi.setSystemTime(Date.now() - 3_600_000)
    expect(await code(click('click-0002'))).toBe('ok')
  })

  test.each([0, 3, 59_999, 60_000])('a retry delay includes a refill time that is %i milliseconds ahead', async (ahead) => {
    const { t, click } = await setup()
    const countedAt = Date.now()
    for (let i = 0; i < 120; i++) await click(`click-${String(i).padStart(4, '0')}`)
    await runWhatIsDue(t)
    vi.setSystemTime(countedAt - ahead)
    await expect(click('click-refused')).rejects.toThrow(`"retryAfterMs":${ahead + 1000}`)

    // Waiting for the future baseline earns nothing. The next token needs another second.
    vi.setSystemTime(countedAt)
    await expect(click('click-at-baseline')).rejects.toThrow('"retryAfterMs":1000')
    vi.setSystemTime(countedAt + 999)
    await expect(click('click-before-ready')).rejects.toThrow('"retryAfterMs":1')
    vi.setSystemTime(countedAt + 1000)
    expect(await code(click('click-ready'))).toBe('ok')
    expect(await code(click('click-no-second-token'))).toBe('rate_limited')
  })

  test('callers that come a moment out of order are not given the limit afresh', async () => {
    const { click } = await setup()
    // As many small clicks as the limit lets through at once, each a few milliseconds "before" the one that came ahead of it,
    // as callers at once are when one that began earlier is answered later
    const results: string[] = []
    for (let i = 0; i < 400; i++) {
      vi.setSystemTime(Date.now() - 3)
      results.push(await code(click(`click-${String(i).padStart(4, '0')}`)))
      if (results.at(-1) !== 'ok') dropWhatAFailedCallScheduled()
    }
    // The limit is met all the same: counted afresh for each that came out of order, none would ever be refused
    expect(results.filter((r) => r === 'ok')).toHaveLength(120)
    expect(results.filter((r) => r === 'rate_limited')).toHaveLength(280)
  })

  test('only so many clicks may wait: on one page, and for one person', async () => {
    const { t, p, click } = await setup()
    await t.run((ctx) => ctx.db.patch(p.artifactId, { waiting: QUOTA.pendingActionsPerPage }))
    expect(await code(click('click-0001'))).toBe('limit')
    await t.run(async (ctx) => {
      await ctx.db.patch(p.artifactId, { waiting: 0 })
      const row = (await ctx.db.query('tallies').collect())[0]!
      await ctx.db.patch(row._id, { waiting: QUOTA.pendingActions })
    })
    expect(await code(click('click-0002'))).toBe('limit')
  })

  test('a click handed over after its page was deleted is not taken off the person’s count a second time', async () => {
    const { alice, m, click, counts } = await setup()
    const other = await publish(m, 'other', { session: SESSION })
    await alice.browser.mutation(api.actions.submit, { artifactId: other.artifactId, displayKey: displayKey('alice'), envelope: envelope('click-other') })
    const { actionId } = await click('click-0001')
    await m.as.mutation(api.delivery.claim, { ids: [actionId] })
    // The page goes while its click is out for delivery; then the delivery is reported
    await m.as.mutation(api.artifacts.remove, { slug: 'plan' })
    await m.as.mutation(api.delivery.handedOff, { id: actionId, route: 'addon' })
    // One click is still waiting, on the other page, and the person's count still says so
    expect((await counts())[1]).toBe(1)
  })

  test('a click that was out for delivery when its page changed hands goes to the new owner when the lease ends', async () => {
    const { t, alice, m: laptop, p, click } = await setup()
    const server = await machineOf(t, 'alice', 'server')
    const theirs = { harness: 'codex', id: 'thread-9' }
    const lost = await click('click-0001')
    const given = await click('click-0002')
    await laptop.as.mutation(api.delivery.claim, { ids: [lost.actionId, given.actionId] })
    await publish(server, 'plan', { session: theirs, take: true })
    await settle(t)
    // The laptop gives one back, and dies holding the other
    await laptop.as.mutation(api.delivery.release, { id: given.actionId })
    await vi.advanceTimersByTimeAsync(LEASE_MS + 1000)
    await t.mutation(internal.delivery.reap, {})
    expect((await inbox(server, [theirs])).map((c) => c.id).sort()).toEqual([lost.actionId, given.actionId].sort())
    expect(await inbox(laptop)).toEqual([])
    void alice
    void p
  })

  test('when a page changes hands, every waiting click goes with it, however many were made at the same moment', async () => {
    const { t, m: laptop, p } = await setup()
    const server = await machineOf(t, 'alice', 'server')
    await t.run(async (ctx) => {
      const a = (await ctx.db.get(p.artifactId))!
      // More than one batch of them, and all at one instant
      for (let i = 0; i < 120; i++)
        await ctx.db.insert('actions', {
          userId: a.userId,
          title: a.title,
          artifactId: a._id,
          clientActionId: `tied-${String(i).padStart(4, '0')}`,
          name: 'press',
          payload: '{}',
          contentVersion: 1,
          createdAt: 5000,
          delivery: 'pending',
          machineId: a.machineId,
          harness: 'claude-code',
          sessionId: 'sess-1',
        })
    })
    await publish(server, 'plan', { session: { harness: 'codex', id: 'thread-9' }, take: true })
    await settle(t)
    const left = await t.run(async (ctx) => (await ctx.db.query('actions').collect()).filter((x) => x.sessionId !== 'thread-9').length)
    expect(left).toBe(0)
    void laptop
  })

  test('old clicks are removed, and one nobody ever took stops counting as waiting', async () => {
    const { t, m, click, counts } = await setup()
    const taken = await click('click-0001')
    await m.as.mutation(api.delivery.handedOff, { id: taken.actionId, route: 'manual' })
    await click('click-0002')
    expect(await counts()).toEqual([1, 1])
    await vi.advanceTimersByTimeAsync(8 * 86_400_000)
    await t.mutation(internal.retention.sweepActions, {})
    expect((await t.run((ctx) => ctx.db.query('actions').collect())).map((x) => x.clientActionId)).toEqual(['click-0002'])
    await vi.advanceTimersByTimeAsync(23 * 86_400_000)
    await t.mutation(internal.retention.sweepActions, {})
    expect(await t.run((ctx) => ctx.db.query('actions').collect())).toEqual([])
    expect(await counts()).toEqual([0, 0])
  })
})

describe('showing a page', () => {
  /** Alice, a page of hers, and a way to ask for a showing of it and for that showing's ticket. */
  async function showing() {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const p = await publish(m, 'plan')
    const show = () => alice.browser.mutation(api.mounts.create, { artifactId: p.artifactId, displayKey: displayKey('alice') })
    const open = (mountId: string) => alice.browser.action(api.mounts.ticket, { mountId })
    return { t, alice, p, show, open }
  }

  test('a showing gets a mount of its own and exactly one ticket, which names the showing', async () => {
    const { t, alice, p, show, open } = await showing()
    const one = await show()
    const two = await show()
    expect(one.mountId).toMatch(/^[0-9a-f]{32}$/)
    expect(Object.keys(one).sort()).toEqual(['mountId', 'version'])
    expect([one.version, two.mountId === one.mountId]).toEqual([1, false])
    const { ticket } = await open(one.mountId)
    const jwks = createLocalJWKSet(await (await t.fetch('/.well-known/jwks.json')).json())
    const { payload } = await jwtVerify(ticket, jwks, { issuer: SITE, audience: 'it-content' })
    expect(payload).toMatchObject({ sub: one.mountId, m: one.mountId, a: p.artifactId, v: '1', d: alice.display.id, e: 0 })
    // Who it is for, what it shows and where that is kept, and nothing else
    expect(Object.keys(payload).sort()).toEqual(['a', 'aud', 'd', 'e', 'exp', 'iat', 'iss', 'jti', 'm', 'p', 's', 'sub', 'u', 'v'])
    expect(payload.p).toMatch(/^u\/[^/]+\/[^/]+\/1\/$/)
    expect(payload.exp! - payload.iat!).toBe(60)
    expect(typeof payload.jti).toBe('string')
    expect(await code(open(one.mountId))).toBe('conflict')
    expect(await code(open('f'.repeat(32)))).toBe('conflict')
  })

  test('opening from a card gives one signed ticket for the right page and display', async () => {
    const { t, alice, p, open } = await showing()
    const args = { artifactId: p.artifactId, displayKey: displayKey('alice') }
    const made = await alice.browser.action(api.mounts.openPage, args)
    expect(Object.keys(made).sort()).toEqual(['mountId', 'ticket', 'version'])
    const jwks = createLocalJWKSet(await (await t.fetch('/.well-known/jwks.json')).json())
    const { payload } = await jwtVerify(made.ticket, jwks, { issuer: SITE, audience: 'it-content' })
    expect(payload).toMatchObject({ sub: made.mountId, m: made.mountId, a: p.artifactId, v: '1', d: alice.display.id, e: 0 })
    expect(payload.exp! - payload.iat!).toBe(60)
    expect(await code(open(made.mountId))).toBe('conflict')
    const bob = await person(t, 'bob')
    expect(await code(bob.browser.action(api.mounts.openPage, { ...args, displayKey: displayKey('bob') }))).toBe('not_found')
    expect(await code(t.action(api.mounts.openPage, args))).toBe('unauthenticated')
  })

  test('the combined request uses the ordinary limit for opening a page', async () => {
    const { alice, p, show } = await showing()
    for (let i = 0; i < 60; i++) await show()
    expect(await code(alice.browser.action(api.mounts.openPage, { artifactId: p.artifactId, displayKey: displayKey('alice') }))).toBe('rate_limited')
  })

  test('showings asked for at the same moment are each given a mount of their own', async () => {
    const { show } = await showing()
    const made = await Promise.all(Array.from({ length: 6 }, () => show()))
    expect(new Set(made.map((x) => x.mountId)).size).toBe(6)
  })

  test('any number of showings are open at once, and one made earlier is still given its ticket after many more were made', async () => {
    const { t, show, open } = await showing()
    const first = await show()
    const made = []
    for (let i = 0; i < 40; i++) {
      made.push(await show())
      await vi.advanceTimersByTimeAsync(1000)
    }
    // Every one of them opens, and none took anything from another
    for (const x of made) expect((await open(x.mountId)).ticket).toBeTruthy()
    // The first was asked for before all of them, and is opened last: it is still within its two minutes
    expect((await open(first.mountId)).ticket).toBeTruthy()
    const rows = await t.run((ctx) => ctx.db.query('mounts').collect())
    expect(rows.length).toBe(41)
    expect(rows.every((r) => r.ticketGiven)).toBe(true)
  })

  test('a card’s preview is counted against the display it is on: one display using all of it refuses neither another display’s previews nor a page opened on itself', async () => {
    const { t, alice, p, show } = await showing()
    const tv = await paired(t, 'alice', 'screen', 'alice-tv-display-key-01')
    const preview = (b: typeof alice, key: string) => () => b.browser.mutation(api.mounts.create, { artifactId: p.artifactId, displayKey: key, picture: true })
    const onLaptop = preview(alice, displayKey('alice'))
    const onTv = preview(tv as typeof alice, 'alice-tv-display-key-01')
    const previews = []
    for (let i = 0; i < 121; i++) previews.push(await code(onTv))
    // A hundred and twenty at once on the television, and then no more for the moment
    expect([previews.filter((r) => r === 'ok').length, previews.at(-1)]).toEqual([120, 'rate_limited'])
    // The laptop's grid has its own
    expect(await code(onLaptop)).toBe('ok')
    // And a page opens as often as ever, on the television itself as well
    const openOnTv = () => tv.browser.mutation(api.mounts.create, { artifactId: p.artifactId, displayKey: 'alice-tv-display-key-01' })
    expect([await code(openOnTv), await code(show)]).toEqual(['ok', 'ok'])
    // The television's previews come back at four a second
    await vi.advanceTimersByTimeAsync(1000)
    const again = []
    for (let i = 0; i < 5; i++) again.push(await code(onTv))
    expect(again).toEqual(['ok', 'ok', 'ok', 'ok', 'rate_limited'])
  })

  test('opening pages until the limit leaves a display’s previews untouched', async () => {
    const { alice, p, show } = await showing()
    const opened = []
    for (let i = 0; i < 61; i++) opened.push(await code(show))
    expect([opened.filter((r) => r === 'ok').length, opened.at(-1)]).toEqual([60, 'rate_limited'])
    expect(await code(alice.browser.mutation(api.mounts.create, { artifactId: p.artifactId, displayKey: displayKey('alice'), picture: true }))).toBe('ok')
  })

  test('a preview is marked as one on its showing, and is not noted as a page shown, while opening the page is', async () => {
    const { t, alice, p, show } = await showing()
    await t.mutation(internal.network.report, { on: false, wanted: false, addresses: [], usage: true })
    const preview = await alice.browser.mutation(api.mounts.create, { artifactId: p.artifactId, displayKey: displayKey('alice'), picture: true })
    const opened = await show()
    const rows = await t.run((ctx) => ctx.db.query('mounts').collect())
    expect(rows.map((r) => [r.mountId, r.picture])).toEqual([
      [preview.mountId, true],
      [opened.mountId, undefined],
    ])
    const notes = await t.run((ctx) => ctx.db.query('counted').collect())
    expect(notes.map((n) => [n.name, JSON.parse(n.properties)])).toEqual([['page.shown', { screen: 'computer', by: 'person' }]])
  })

  test('a preview is asked for on a display of the caller’s own, and on no other', async () => {
    const { t, p } = await showing()
    const bob = await person(t, 'bob')
    expect(await code(bob.browser.mutation(api.mounts.create, { artifactId: p.artifactId, displayKey: displayKey('alice'), picture: true }))).toBe('not_found')
  })

  test('the backend names previews among the later forms of a call it takes, to the site and at its door', async () => {
    const { t, alice } = await showing()
    const beat = await alice.browser.mutation(api.displays.heartbeat, { key: displayKey('alice') })
    expect((beat as { takes?: string[] }).takes).toContain('mounts.picture')
    expect(((await (await t.fetch('/cli/config')).json()) as { takes: string[] }).takes).toContain('mounts.picture')
  })

  test('the cleanup removes a showing’s record once it is a week old, and not before', async () => {
    const { t, show, open } = await showing()
    const old = await show()
    await open(old.mountId)
    await vi.advanceTimersByTimeAsync((7 * 24 - 1) * 3_600_000)
    const later = await show()
    await t.mutation(internal.retention.sweepRecords, {})
    expect((await t.run((ctx) => ctx.db.query('mounts').collect())).map((r) => r.mountId).sort()).toEqual([old.mountId, later.mountId].sort())
    await vi.advanceTimersByTimeAsync(2 * 3_600_000)
    await t.mutation(internal.retention.sweepRecords, {})
    expect((await t.run((ctx) => ctx.db.query('mounts').collect())).map((r) => r.mountId)).toEqual([later.mountId])
  })

  describe('an open showing, when its page is published again', () => {
    const shaOf = (n: number) => n.toString(16).padStart(64, '0')
    const files = (over: Record<string, number> = {}) =>
      Object.entries({ 'index.html': 1, 'style.css': 2, ...over }).map(([path, n]) => ({ path, size: 100, sha256: shaOf(n) }))
    /** Alice with a page of two files open on her display, its ticket given, and a way to publish it again. */
    async function open(first: Record<string, unknown> = {}) {
      const t = backend()
      const alice = await person(t, 'alice')
      const m = await machineOf(t, 'alice')
      const p = await publish(m, 'plan', { files: files(), ...first })
      const mount = await alice.browser.mutation(api.mounts.create, { artifactId: p.artifactId, displayKey: displayKey('alice') })
      await alice.browser.action(api.mounts.ticket, { mountId: mount.mountId })
      const again = (over: Record<string, number> = {}, extra: Record<string, unknown> = {}) => publish(m, 'plan', { files: files(over), ...first, ...extra })
      const advance = () => alice.browser.action(api.mounts.advance, { mountId: mount.mountId })
      const row = () => t.run(async (ctx) => (await ctx.db.query('mounts').collect()).find((r) => r.mountId === mount.mountId)!)
      /** The showing is of the newest version, as after it was moved on, or shown afresh, which leaves the same behind. */
      const advanced = () =>
        t.run(async (ctx) => {
          const shown = (await ctx.db.query('mounts').collect()).find((r) => r.mountId === mount.mountId)!
          await ctx.db.patch(shown._id, { version: (await ctx.db.get(shown.artifactId))!.currentVersion! })
        })
      /** Another showing of the page on the same display, of the version that is newest by then. */
      const next = () => alice.browser.mutation(api.mounts.create, { artifactId: p.artifactId, displayKey: displayKey('alice') })
      const handsOn = (to: string) => alice.browser.query(api.mounts.handsOn, { from: mount.mountId, to })
      return { t, alice, m, p, mount, again, advance, advanced, row, next, handsOn }
    }

    test('where only its styles may have changed the content service is asked to move it on, and it is of the new version once that has', async () => {
      const { t, alice, p, mount, again, advance, row } = await open()
      await again({ 'index.html': 3, 'style.css': 4 })
      content.advances = () => ({ moved: true, styles: [['a{color:red}', 'a{color:blue}']] })
      const before = content.calls.length
      const moved = await advance()
      expect(moved).toEqual({ version: 2, changed: expect.anything(), styles: [['a{color:red}', 'a{color:blue}']] })
      if ('fresh' in moved) throw new Error(moved.fresh)
      expect(moved.changed.sort()).toEqual(['index.html', 'style.css'])
      // Asked of the content service, signed as everything asked of it is, and naming the showing, whose it is, both versions and the document that differs
      const asked = content.calls.slice(before)
      expect(asked.map((c) => c.op)).toEqual(['advance'])
      const ask = asked[0]!.body
      expect(ask).toEqual({
        mount: mount.mountId,
        userId: alice.user,
        displayId: alice.display.id,
        epoch: 0,
        from: expect.stringMatching(/^u\/[^/]+\/[^/]+\/1\/$/),
        prefix: expect.stringMatching(/^u\/[^/]+\/[^/]+\/2\/$/),
        h: 'index.html',
      })
      expect(ask.from.split('/').slice(0, 3)).toEqual(ask.prefix.split('/').slice(0, 3))
      expect(ask.prefix).toContain(p.artifactId)
      const jwks = createLocalJWKSet(await (await t.fetch('/.well-known/jwks.json')).json())
      const { payload } = await jwtVerify(asked[0]!.token, jwks, { issuer: SITE, audience: 'it-control' })
      expect(payload.sub).toBe('advance')
      // The showing is of the new version from then on, and is not asked about again
      expect((await row()).version).toBe(2)
      expect(await advance()).toEqual({ fresh: 'this showing cannot be moved on' })
      expect(content.calls.length).toBe(before + 1)
      // With a stylesheet alone, no document is named: there is none to compare
      await again({ 'index.html': 3, 'style.css': 5 })
      content.advances = undefined
      expect(await advance()).toEqual({ version: 3, changed: ['style.css'], styles: [] })
      expect(content.calls.at(-1)!.body.h).toBeUndefined()
      expect((await row()).version).toBe(3)
    })

    test('where the content service does not move it on, it is shown afresh and stays of the version it was', async () => {
      const cases: [string, (body: unknown) => unknown, RegExp][] = [
        ['the document differs in more than its styles', () => ({ moved: false, why: 'more_than_styles' }), /more than the page’s styles/],
        ['a style that differs had the same words as another', () => ({ moved: false, why: 'styles_alike' }), /same words as another/],
        ['more of its styles differ than are handed to a page', () => ({ moved: false, why: 'styles_too_long' }), /more of the page’s styles changed/],
        ['the showing is not the one it knows', () => ({ moved: false, why: 'not_that_showing' }), /could not be moved on/],
        ['it refuses what it was asked', () => new Response(null, { status: 400 }), /could not be moved on/],
        ['it cannot be reached', () => new Response(null, { status: 503 }), /could not be moved on/],
        ['it answers with something else', () => ({ ok: true }), /could not be moved on/],
        ['it answers with styles that are none', () => ({ moved: true, styles: [['a', 1]] }), /could not be moved on/],
        ['it answers with what cannot be read', () => new Response('{"moved": tr'), /could not be moved on/],
      ]
      for (const [what, answers, why] of cases) {
        const s = await open()
        await s.again({ 'index.html': 3 })
        content.advances = answers
        expect([what, await s.advance()]).toEqual([what, { fresh: expect.stringMatching(why) }])
        expect([what, (await s.row()).version]).toEqual([what, 1])
      }
    })

    test('it is to be shown afresh where more than its styles changed, and the content service is not asked', async () => {
      const cases: [string, (s: Awaited<ReturnType<typeof open>>) => Promise<unknown>, RegExp][] = [
        ['published again as it is', (s) => s.again(), /as it is/],
        ['a script of the page changed', (s) => s.again({ 'app.js': 5 }), /more than the page’s styles/],
        [
          'a picture changed',
          (s) =>
            s
              .again({ 'logo.svg': 5 })
              .then(s.advanced)
              .then(() => s.again({ 'logo.svg': 6 })),
          /more than the page’s styles/,
        ],
        ['a stylesheet was added', (s) => s.again({ 'more.css': 5 }), /more than the page’s styles/],
        ['a file was taken away', (s) => s.again({}, { files: files().filter((f) => f.path !== 'style.css') }), /more than the page’s styles/],
        [
          'two documents changed',
          (s) =>
            s
              .again({ 'more.html': 5 })
              .then(s.advanced)
              .then(() => s.again({ 'index.html': 6, 'more.html': 7 })),
          /more than the page’s styles/,
        ],
        ['it was published twice since', (s) => s.again({ 'style.css': 5 }).then(() => s.again({ 'style.css': 6 })), /more than once/],
      ]
      for (const [what, publishIt, why] of cases) {
        const s = await open()
        await publishIt(s)
        const moved = await s.advance()
        expect([what, moved]).toEqual([what, { fresh: expect.stringMatching(why) }])
        expect([what, content.calls.filter((c) => c.op === 'advance')]).toEqual([what, []])
      }
      // An earlier version put back
      const back = await open()
      await back.again({ 'index.html': 3 })
      await back.advanced()
      await back.m.as.mutation(api.artifacts.rollback, { slug: 'plan', version: 1 })
      expect(await back.advance()).toEqual({ fresh: expect.stringMatching(/earlier version/) })
      expect((await back.row()).version).toBe(2)
    })

    test('where another may have published it, it is shown afresh, and nothing of the old document may be handed to the new', async () => {
      const mine = { harness: 'claude-code', id: 'session-1' }
      const cases: [string, (s: Awaited<ReturnType<typeof open>>) => Promise<unknown>][] = [
        ['another conversation published it', (s) => s.again({ 'style.css': 3 }, { session: { harness: 'claude-code', id: 'session-2' }, take: true })],
        ['another agent published it', (s) => s.again({ 'style.css': 3 }, { agent: 'someone-else' })],
        [
          'another agent published it twice',
          (s) => s.again({ 'style.css': 3 }, { agent: 'someone-else' }).then(() => s.again({ 'style.css': 4 }, { agent: 'someone-else' })),
        ],
      ]
      for (const [what, publishIt] of cases) {
        const s = await open({ session: mine })
        await publishIt(s)
        expect([what, await s.advance()]).toEqual([what, { fresh: 'it was published by another' }])
        expect([what, (await s.row()).version]).toEqual([what, 1])
        expect([what, content.calls.filter((c) => c.op === 'advance')]).toEqual([what, []])
        expect([what, await s.handsOn((await s.next()).mountId)]).toEqual([what, false])
      }
      // Another machine's publish
      const s = await open()
      const other = await machineOf(s.t, 'alice', 'server')
      await publish(other, 'plan', { files: files({ 'style.css': 3 }) })
      expect(await s.advance()).toEqual({ fresh: 'it was published by another' })
      expect(await s.handsOn((await s.next()).mountId)).toBe(false)
    })

    test('what was typed into one showing is handed to another only of the same page, person and display, and from the same publisher', async () => {
      const s = await open({ session: { harness: 'claude-code', id: 'session-1' } })
      const { t, alice, mount, again, handsOn, next } = s
      // The same version, as when a showing is made again for itself
      expect(await handsOn((await next()).mountId)).toBe(true)
      // A later version from the same conversation, however much of the page it changed, and an earlier one put back
      await again({ 'app.js': 5 })
      await again({ 'app.js': 6 })
      const third = await next()
      expect(await handsOn(third.mountId)).toBe(true)
      expect(await alice.browser.query(api.mounts.handsOn, { from: third.mountId, to: mount.mountId })).toBe(false)
      // No showing at all, a card's preview, and one on another display of hers
      expect(await handsOn('f'.repeat(32))).toBe(false)
      const preview = await alice.browser.mutation(api.mounts.create, { artifactId: s.p.artifactId, displayKey: displayKey('alice'), picture: true })
      expect(await handsOn(preview.mountId)).toBe(false)
      const tv = await paired(t, 'alice', 'screen', 'alice-tv-display-key-01')
      const onTv = await tv.browser.mutation(api.mounts.create, { artifactId: s.p.artifactId, displayKey: 'alice-tv-display-key-01' })
      expect(await handsOn(onTv.mountId)).toBe(false)
      expect(await tv.browser.query(api.mounts.handsOn, { from: mount.mountId, to: onTv.mountId })).toBe(false)
      // Another page of hers
      const m = await machineOf(t, 'alice')
      const elsewhere = await publish(m, 'other', { files: files() })
      const there = await alice.browser.mutation(api.mounts.create, { artifactId: elsewhere.artifactId, displayKey: displayKey('alice') })
      expect(await handsOn(there.mountId)).toBe(false)
      // Another person, and nobody
      const bob = await person(t, 'bob')
      expect(await bob.browser.query(api.mounts.handsOn, { from: mount.mountId, to: third.mountId })).toBe(false)
      expect(await code(t.query(api.mounts.handsOn, { from: mount.mountId, to: third.mountId }))).toBe('unauthenticated')
      // Once another conversation has taken the page over, nothing is handed to its version
      await again({ 'app.js': 7 }, { session: { harness: 'claude-code', id: 'session-2' }, take: true })
      expect(await handsOn((await next()).mountId)).toBe(false)
      expect(await handsOn(third.mountId)).toBe(true)
      // Signed out since: nothing is handed on from what was shown before
      await alice.browser.mutation(api.displays.signOut, { key: displayKey('alice') })
      await settle(t)
      expect(await handsOn(third.mountId)).toBe(false)
    })

    test('what was typed in a page that stood in a tab for longer than a showing lasts is still handed to the showing that takes its place', async () => {
      const { t, alice, again, handsOn, next } = await open({ session: { harness: 'claude-code', id: 'session-1' } })
      // A page left open past its day, and a computer that slept from a Friday to the Monday, with the hourly cleanup run meanwhile
      for (const hours of [25, 2 * 24]) {
        await vi.advanceTimersByTimeAsync(hours * 3_600_000)
        await t.mutation(internal.retention.sweepRecords, {})
        expect([hours, await handsOn((await next()).mountId)]).toEqual([hours, true])
      }
      // And where it was published again while the computer slept, by the same agent
      await again({ 'app.js': 5 })
      expect(await handsOn((await next()).mountId)).toBe(true)
      expect(await alive(alice.browser)).toBe(true)
    })

    test('only the showing’s own person and display move it on, and only while it is theirs to show', async () => {
      const { t, alice, p, mount, again, advance, row } = await open()
      const no = { fresh: 'this showing cannot be moved on' }
      // Of the newest version already
      expect(await advance()).toEqual(no)
      await again({ 'style.css': 3 })
      expect(await alice.browser.action(api.mounts.advance, { mountId: 'f'.repeat(32) })).toEqual(no)
      // Another person, another display of hers, and a machine: each is told the same, and no more
      const bob = await person(t, 'bob')
      expect(await bob.browser.action(api.mounts.advance, { mountId: mount.mountId })).toEqual(no)
      const tv = await paired(t, 'alice', 'screen', 'alice-tv-display-key-01')
      expect(await tv.browser.action(api.mounts.advance, { mountId: mount.mountId })).toEqual(no)
      expect(await code(t.action(api.mounts.advance, { mountId: mount.mountId }))).toBe('unauthenticated')
      // A showing whose ticket was never given
      const unopened = await alice.browser.mutation(api.mounts.create, { artifactId: p.artifactId, displayKey: displayKey('alice') })
      expect(await alice.browser.action(api.mounts.advance, { mountId: unopened.mountId })).toEqual(no)
      // For none of them was the content service asked, or the showing moved
      expect(content.calls.filter((c) => c.op === 'advance')).toEqual([])
      expect((await row()).version).toBe(1)
      // No function a browser can call says a showing has moved on: it is noted by the backend alone, once the content service has moved it
      const mounts = (await modules['./mounts.ts']!()) as Record<string, { isPublic?: boolean }>
      expect(
        Object.keys(mounts)
          .filter((name) => mounts[name]?.isPublic === true)
          .sort(),
      ).toEqual(['advance', 'create', 'handsOn', 'openPage', 'ticket'])
      expect(await advance()).toMatchObject({ version: 2 })
      // Signed out since: nothing is moved on for what was shown before
      await again({ 'style.css': 4 })
      await alice.browser.mutation(api.displays.signOut, { key: displayKey('alice') })
      await settle(t)
      expect(await advance()).toEqual(no)
      expect((await row()).version).toBe(2)
    })

    test('asking is counted, whatever the answer, and apart from opening a page: a page published many times over leaves opening one alone', async () => {
      const { alice, p, advance } = await open()
      // Asked of a showing that is not to be moved on at all, it is counted the same
      let refused = 0
      for (let i = 0; i < 130; i++) if ((await code(advance())) === 'rate_limited') refused++
      expect(refused).toBeGreaterThan(0)
      dropWhatAFailedCallScheduled()
      expect(await code(alice.browser.mutation(api.mounts.create, { artifactId: p.artifactId, displayKey: displayKey('alice') }))).toBe('ok')
    })
  })

  test('a mount left too long gives no ticket', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const p = await publish(m, 'plan')
    const mount = await alice.browser.mutation(api.mounts.create, { artifactId: p.artifactId, displayKey: displayKey('alice') })
    await vi.advanceTimersByTimeAsync(121_000)
    expect(await code(alice.browser.action(api.mounts.ticket, { mountId: mount.mountId }))).toBe('conflict')
  })

  test("signing out raises the display's number, tells the content service, and later tickets carry it", async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const p = await publish(m, 'plan')
    await alice.browser.mutation(api.displays.signOut, { key: displayKey('alice') })
    await settle(t)
    const call = content.calls.find((c) => c.op === 'revoke')!
    expect(call.body).toMatchObject({ displayId: alice.display.id, epoch: 1 })
    const jwks = createLocalJWKSet(await (await t.fetch('/.well-known/jwks.json')).json())
    const control = await jwtVerify(call.token, jwks, { issuer: SITE, audience: 'it-control' })
    expect(control.payload.sub).toBe('revoke')
    const mount = await alice.browser.mutation(api.mounts.create, { artifactId: p.artifactId, displayKey: displayKey('alice') })
    const { ticket } = await alice.browser.action(api.mounts.ticket, { mountId: mount.mountId })
    expect((await jwtVerify(ticket, jwks, { audience: 'it-content' })).payload.e).toBe(1)
  })

  test('a display can be signed out by the token it was given, even once its browser is not paired', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const bob = await person(t, 'bob')
    await alice.browser.mutation(api.push.subscribe, { key: displayKey('alice'), endpoint: PUSH('x'), p256dh: 'p', auth: 'a' })
    const { token } = await alice.browser.action(api.displays.signOutToken, { key: displayKey('alice') })
    const present = (body: unknown) =>
      t.fetch('/display/signout', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })
    // The token says what it is for, and nothing else is accepted in its place
    const jwks = createLocalJWKSet(await (await t.fetch('/.well-known/jwks.json')).json())
    expect((await jwtVerify(token, jwks, { issuer: SITE, audience: 'it-signout' })).payload).toMatchObject({ sub: alice.display.id, e: 1 })
    const mount = await alice.browser.mutation(api.mounts.create, {
      artifactId: (await publish(await machineOf(t, 'alice'), 'plan')).artifactId,
      displayKey: displayKey('alice'),
    })
    const ticket = (await alice.browser.action(api.mounts.ticket, { mountId: mount.mountId })).ticket
    expect((await present({ token: ticket })).status).toBe(401)
    expect((await present({ token: 'nonsense' })).status).toBe(401)
    expect((await present({})).status).toBe(400)
    // Presented by a browser that is not paired, it signs that one display out: its number goes up, the
    // content service is told, and nothing more is pushed to it
    // The site asks at its own address, so nothing is said that would let a page elsewhere read the answer
    const done = await present({ token })
    expect([done.status, done.headers.get('access-control-allow-origin')]).toEqual([200, null])
    expect((await t.fetch('/display/signout', { method: 'OPTIONS' })).status).toBe(404)
    await settle(t)
    expect(content.calls.filter((c) => c.op === 'revoke').map((c) => [c.body.displayId, c.body.epoch])).toEqual([[alice.display.id, 1]])
    expect((await alice.browser.query(api.displays.list, {}))[0]!.push).toBe(false)
    // Presenting it again does nothing more, and it never touches anyone else's display
    await present({ token })
    await settle(t)
    expect(content.calls.filter((c) => c.op === 'revoke').length).toBe(1)
    expect((await t.run((ctx) => ctx.db.query('displays').collect())).find((d) => d._id === bob.display.id)?.epoch).toBe(0)
  })

  test('a revocation the content service did not hear is told again until it confirms', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    content.failNext = 3
    await alice.browser.mutation(api.displays.signOut, { key: displayKey('alice') })
    await settle(t)
    const told = content.calls.filter((c) => c.op === 'revoke')
    expect(told.length).toBe(4)
    expect(told.every((c) => c.body.epoch === 1)).toBe(true)
    expect(await t.run((ctx) => ctx.db.query('contentJobs').collect())).toEqual([])
  })

  test('a job whose retry was lost is started again', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    await t.run((ctx) =>
      ctx.db.insert('contentJobs', {
        op: 'delete',
        body: '{"prefix":"u/x/y/1/"}',
        attempts: 2,
        nextAt: Date.now() - 600_000,
        createdAt: 0,
        userId: alice.user as never,
      }),
    )
    expect(await t.mutation(internal.content.kick, {})).toBe(1)
    await settle(t)
    expect(content.calls.filter((c) => c.op === 'delete').map((c) => c.body.prefix)).toEqual(['u/x/y/1/'])
    expect(await t.run((ctx) => ctx.db.query('contentJobs').collect())).toEqual([])
  })

  test('an agent can bring a page up on one named display or on all of them', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    await publish(m, 'plan')
    await alice.browser.mutation(api.displays.rename, { displayId: alice.display.id, name: 'Kitchen' })
    expect((await m.as.mutation(api.displays.show, { slug: 'plan', display: 'kitchen' })).displays).toEqual(['Kitchen'])
    expect((await alice.browser.query(api.displays.mine, { key: displayKey('alice') }))?.showing?.slug).toBe('plan')
    expect(await code(m.as.mutation(api.displays.show, { slug: 'plan', display: 'Garage' }))).toBe('not_found')
  })
})

describe('still pictures of pages', () => {
  // The first bytes of a PNG, which is all the backend reads of a picture
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).buffer
  // And of another picture, as large
  const OTHER = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 14]).buffer
  async function opened() {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const p = await publish(m, 'plan')
    const key = displayKey('alice')
    const { mountId } = await alice.browser.action(api.mounts.openPage, { artifactId: p.artifactId, displayKey: key })
    const index = Object.assign(() => alice.browser.query(api.pictures.index, { displayKey: key }), {
      older: () => alice.browser.query(api.pictures.index, { displayKey: key, older: true }),
    })
    const keep = (extra: Record<string, unknown> = {}) =>
      alice.browser.mutation(api.pictures.keep, { mountId, version: 1, revision: 0, scheme: 'dark' as const, bytes: PNG, ...extra })
    const revision = async () => (await m.as.query(api.state.get, { slug: 'plan' })).revision
    return { t, alice, m, p, key, mountId, index, keep, revision }
  }

  test('a grid draws a page only where the machine It runs on cannot: with nothing to draw with, or having tried that version and state', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const { artifactId } = await publish(m, 'plan')
    const card = { artifactId, displayKey: displayKey('alice') }
    const wanted = () => alice.browser.query(api.pictures.wanted, card)
    const ask = () => alice.browser.action(api.pictures.grid, card)
    // The service has said nothing, or says that it draws: the page is the machine's to draw, however long it takes
    expect([await wanted(), await ask()]).toEqual([null, null])
    await t.mutation(internal.pictures._offlineDraws, { draws: true })
    expect([await wanted(), await ask()]).toEqual([null, null])
    // It tried the page as it was, and not as it is now
    await t.mutation(internal.pictures._offlineCouldNot, { artifactId, version: 1, revision: 0 })
    expect(await wanted()).toBe('1:0')
    await m.as.mutation(api.state.patch, { slug: 'plan', patch: '{"total":5}' })
    expect([await wanted(), await ask()]).toEqual([null, null])
    await t.mutation(internal.pictures._offlineCouldNot, { artifactId, version: 1, revision: 1 })
    const copy = (await ask())!
    expect([copy.version, copy.revision, JSON.parse(copy.state)]).toEqual([1, 1, { total: 5 }])
    // The copy that runs nothing of the page, and no page opened by it
    const jwks = createLocalJWKSet(await (await t.fetch('/.well-known/jwks.json')).json())
    const { payload } = await jwtVerify(copy.ticket, jwks, { issuer: SITE, audience: 'it-content' })
    expect(payload).toMatchObject({ k: 'still', a: artifactId, v: '1', d: alice.display.id })
    expect(await t.run((ctx) => ctx.db.query('mounts').collect())).toEqual([])
    const keep = (extra = {}) => alice.browser.mutation(api.pictures.keepGrid, { ...card, version: 1, revision: 1, scheme: 'light', bytes: PNG, ...extra })
    expect(await keep({ revision: 0 })).toEqual({ kept: false })
    expect(await keep()).toEqual({ kept: true })
    expect([await wanted(), await ask()]).toEqual([null, null])
    // With nothing to draw with, any page with no picture of it as it is now
    await publish(m, 'plan')
    expect(await wanted()).toBeNull()
    await t.mutation(internal.pictures._offlineDraws, { draws: false })
    expect(await wanted()).toMatch(/^2:/)
    // Nobody else's page, and nothing on a display with no grid
    const bob = await person(t, 'bob')
    const theirs = { ...card, displayKey: displayKey('bob') }
    expect(await bob.browser.query(api.pictures.wanted, theirs)).toBeNull()
    expect(await code(bob.browser.action(api.pictures.grid, theirs))).toBe('not_found')
    expect(await code(t.action(api.pictures.grid, card))).toBe('unauthenticated')
    await alice.browser.action(api.displays.lock, { displayId: alice.display.id, artifactId })
    expect(await wanted()).toBeNull()
    expect(await code(ask())).toBe('conflict')
    // What was tried goes with the page
    await m.as.mutation(api.artifacts.remove, { slug: 'plan' })
    await settle(t)
    expect(await t.run((ctx) => ctx.db.query('undrawn').collect())).toEqual([])
  })

  test('a display with a page open is told what is kept of that page alone, and the same after its state changes', async () => {
    const { t, alice, m, p, key, keep, revision } = await opened()
    const card = { displayKey: key, artifactId: p.artifactId }
    const ofPage = () => alice.browser.query(api.pictures.ofPage, card)
    expect(await ofPage()).toEqual([])
    await keep()
    await keep({ scheme: 'light' })
    const both = ['dark', 'light'].map((scheme) => ({ scheme, version: 1, revision: 0 }))
    expect(await ofPage()).toEqual(both)
    await m.as.mutation(api.state.patch, { slug: 'plan', patch: '{"total":2}' })
    expect(await ofPage()).toEqual(both)
    expect(await keep({ revision: await revision() })).toEqual({ kept: true })
    expect(await ofPage()).toEqual([{ ...both[0], revision: 1 }, both[1]])
    // The machine's picture for both schemes is said as the one of each, so that no screen draws one of its own beside it
    await t.mutation(internal.pictures._keepOffline, {
      artifactId: p.artifactId as Id<'artifacts'>,
      version: 1,
      revision: 1,
      scheme: 'light',
      both: true,
      bytes: PNG,
    })
    expect(await ofPage()).toEqual(['light', 'dark'].map((scheme) => ({ scheme, version: 1, revision: 1 })))
    // Nobody else's page, and nothing on a display that is locked
    const bob = await person(t, 'bob')
    expect(await bob.browser.query(api.pictures.ofPage, { ...card, displayKey: displayKey('bob') })).toEqual([])
    expect(await code(t.query(api.pictures.ofPage, card))).toBe('unauthenticated')
    await alice.browser.action(api.displays.lock, { displayId: alice.display.id, artifactId: p.artifactId as Id<'artifacts'> })
    expect(await ofPage()).toBeNull()
  })

  test('a still copy is given only under a page opened on this display, as a still copy of the newest version', async () => {
    const { t, alice, m, p, key, mountId } = await opened()
    const { ticket, version } = await alice.browser.action(api.pictures.still, { mountId })
    expect(version).toBe(1)
    const jwks = createLocalJWKSet(await (await t.fetch('/.well-known/jwks.json')).json())
    const { payload } = await jwtVerify(ticket, jwks, { issuer: SITE, audience: 'it-content' })
    expect(payload).toMatchObject({ k: 'still', a: p.artifactId, v: '1', d: alice.display.id, e: 0 })
    // A showing of its own, which is not the page that is open
    expect(payload.m).toMatch(/^[0-9a-f]{32}$/)
    expect([payload.sub === payload.m, payload.m === mountId]).toEqual([true, false])
    expect(payload.exp! - payload.iat!).toBe(60)
    // Of the newest version, whatever the open showing is of
    await publish(m, 'plan')
    expect((await alice.browser.action(api.pictures.still, { mountId })).version).toBe(2)
    // Nothing that is not a page opened here: a showing with no ticket given, a card's preview, someone else's, no one's
    const made = await alice.browser.mutation(api.mounts.create, { artifactId: p.artifactId, displayKey: key })
    expect(await code(alice.browser.action(api.pictures.still, { mountId: made.mountId }))).toBe('conflict')
    const preview = await alice.browser.mutation(api.mounts.create, { artifactId: p.artifactId, displayKey: key, picture: true })
    await alice.browser.action(api.mounts.ticket, { mountId: preview.mountId })
    expect(await code(alice.browser.action(api.pictures.still, { mountId: preview.mountId }))).toBe('conflict')
    expect(await code(alice.browser.action(api.pictures.still, { mountId: 'f'.repeat(32) }))).toBe('conflict')
    const bob = await person(t, 'bob')
    expect(await code(bob.browser.action(api.pictures.still, { mountId }))).toBe('conflict')
    expect(await code(t.action(api.pictures.still, { mountId }))).toBe('unauthenticated')
    expect(await code(m.as.action(api.pictures.still, { mountId }))).toBe('forbidden')
  })

  test('a picture is kept only of the page as it is now, and a screen is told of it only while the page is so', async () => {
    const { alice, m, key, index, keep, revision } = await opened()
    expect(await index()).toEqual([])
    expect(await keep()).toEqual({ kept: true })
    const [one] = (await index())!
    expect(one).toMatchObject({ scheme: 'dark', type: 'image/png' })
    // The same page and state drawn again, as by another display, is passed over
    expect(await keep()).toEqual({ kept: false })
    // A change of the page's state: the picture is of the page no more, and one drawn before the change comes too late
    await m.as.mutation(api.state.patch, { slug: 'plan', patch: '{"total":2}' })
    expect(await index()).toEqual([])
    expect(await keep()).toEqual({ kept: false })
    expect(await keep({ revision: await revision() })).toEqual({ kept: true })
    expect(await index()).toHaveLength(1)
    // Another version
    await publish(m, 'plan')
    expect(await index()).toEqual([])
    expect(await keep({ revision: await revision() })).toEqual({ kept: false })
    expect(await keep({ version: 2, revision: await revision(), bytes: OTHER })).toEqual({ kept: true })
    // One of each scheme, the newest taking the place of the one before, file and all
    expect(await keep({ version: 2, revision: await revision(), scheme: 'light' })).toEqual({ kept: true })
    const kept = (await index())!
    expect(kept.map((k) => k.scheme).sort()).toEqual(['dark', 'light'])
    const files = await alice.browser.query(api.pictures.files, { displayKey: key, files: kept.map((k) => k.file) })
    expect(files.map((f) => new Uint8Array(f.bytes)[0])).toEqual([0x89, 0x89])
    expect(await alice.browser.query(api.pictures.files, { displayKey: key, files: [one!.file] })).toEqual([])
  })

  test('cards are told of their pages what the list of every page says of them, and of nobody else’s', async () => {
    const { t, alice, m, p, key, index, keep, revision } = await opened()
    const id = p.artifactId as Id<'artifacts'>
    const mine = () => alice.browser.query(api.pictures.ofCards, { artifactIds: [id] })
    const machine = async (extra = {}) =>
      t.mutation(internal.pictures._keepOffline, { artifactId: id, version: 1, revision: await revision(), scheme: 'light', bytes: PNG, ...extra })
    const other = (await publish(m, 'other')).artifactId as Id<'artifacts'>
    await t.mutation(internal.pictures._keepOffline, { artifactId: other, version: 1, revision: 0, scheme: 'dark', bytes: PNG })
    /** How many pictures the card is told of and how many are of the page as it is now, once it is seen that the list says the same. */
    const told = async () => {
      const said = await mine()
      expect(said.map(({ version: _, ...k }) => k)).toEqual((await index.older())!.filter((k) => k.artifactId === id))
      // And of which version each is, which the list does not say
      const kept = await t.run((ctx) => ctx.db.query('pictures').collect())
      expect(said.map((k) => k.version)).toEqual(said.map((k) => kept.find((p) => p.file === k.file)!.version))
      return [said.length, said.filter((k) => k.current).length]
    }
    expect(await told()).toEqual([0, 0])
    await keep()
    expect(await told()).toEqual([1, 1])
    await m.as.mutation(api.state.patch, { slug: 'plan', patch: '{"total":2}' })
    expect(await told()).toEqual([1, 0])
    // One in each scheme, of which one is of the page as it is now, and then the one for both
    await machine()
    expect(await told()).toEqual([2, 1])
    await machine({ both: true })
    expect(await told()).toEqual([2, 2])
    await m.as.mutation(api.state.patch, { slug: 'plan', patch: '{"total":3}' })
    expect(await told()).toEqual([2, 0])
    // Another conversation has the page now: what was drawn before is not told of
    await t.run((ctx) => ctx.db.patch(id, { session: { harness: 'codex', id: 'another' } }))
    expect(await told()).toEqual([0, 0])
    // Nor one an earlier It kept, but while the page is as it was drawn
    await machine()
    await t.run(async (ctx) => {
      for (const k of await ctx.db.query('pictures').collect()) if (k.artifactId === id) await ctx.db.patch(k._id, { by: undefined, owner: undefined })
    })
    expect(await told()).toEqual([1, 1])
    await m.as.mutation(api.state.patch, { slug: 'plan', patch: '{"total":4}' })
    expect(await told()).toEqual([0, 0])
    // Several at once, in the order they were asked for, and no more than a few
    await machine()
    const two = await alice.browser.query(api.pictures.ofCards, { artifactIds: [other, id] })
    expect(two.map((k) => k.artifactId)).toEqual([other, id])
    expect(await code(alice.browser.query(api.pictures.ofCards, { artifactIds: Array(9).fill(id) }))).toBe('invalid')
    const bob = await person(t, 'bob')
    expect(await bob.browser.query(api.pictures.ofCards, { artifactIds: [other] })).toEqual([])
    expect(await code(t.query(api.pictures.ofCards, { artifactIds: [other] }))).toBe('unauthenticated')
    // A display that is locked is given no picture, whatever a card there is told
    const [one] = await alice.browser.query(api.pictures.ofCards, { artifactIds: [other] })
    await alice.browser.action(api.displays.lock, { displayId: alice.display.id, artifactId: id })
    expect(await alice.browser.query(api.pictures.files, { displayKey: key, files: [one!.file] })).toEqual([])
  })

  test('a screen that asks for older pictures too is told of the newest there is, until a newer one is drawn', async () => {
    const { m, index, keep, revision } = await opened()
    const older = async () => ((await index.older()) ?? []).map((k) => [k.file, k.current])
    expect(await keep({ revision: await revision() })).toEqual({ kept: true })
    const [first] = (await index())!
    expect(await older()).toEqual([[first!.file, true]])
    // The page's state changed: the picture stays, as of the page as it was, and a screen that does not ask for older ones is told of none
    await m.as.mutation(api.state.patch, { slug: 'plan', patch: '{"total":2}' })
    expect(await older()).toEqual([[first!.file, false]])
    expect(await index()).toEqual([])
    // Published again: the same
    await publish(m, 'plan')
    expect(await older()).toEqual([[first!.file, false]])
    // A newer one drawn takes its place
    expect(await keep({ version: 2, revision: await revision(), bytes: OTHER })).toEqual({ kept: true })
    const [second] = (await index())!
    expect(second!.file).not.toBe(first!.file)
    expect(await older()).toEqual([[second!.file, true]])
  })

  test('a picture drawn anew that is the same to the last byte keeps its file, which no screen asks for again', async () => {
    const { t, alice, m, key, index, keep, revision } = await opened()
    expect(await keep()).toEqual({ kept: true })
    const [first] = (await index())!
    await m.as.mutation(api.state.patch, { slug: 'plan', patch: '{"total":2}' })
    expect(await index()).toEqual([])
    expect(await keep({ revision: await revision() })).toEqual({ kept: true })
    const [again] = (await index())!
    expect(again!.file).toBe(first!.file)
    const files = await alice.browser.query(api.pictures.files, { displayKey: key, files: [first!.file] })
    expect(files.map((f) => new Uint8Array(f.bytes))).toEqual([new Uint8Array(PNG)])
    // One as large that is not the same is another, and the one before goes
    await m.as.mutation(api.state.patch, { slug: 'plan', patch: '{"total":3}' })
    expect(await keep({ revision: await revision(), bytes: OTHER })).toEqual({ kept: true })
    const [other] = (await index())!
    expect(other!.file).not.toBe(first!.file)
    expect(await t.run(async (ctx) => (await ctx.db.query('pictureFiles').collect()).map((f) => f._id))).toEqual([other!.file])
  })

  test('no older picture is shown of a page that another conversation has now, or whose version was taken back, or that an earlier It kept', async () => {
    const { t, m, p, index, keep, revision } = await opened()
    const older = async () => ((await index.older()) ?? []).map((k) => k.current)
    expect(await keep({ revision: await revision() })).toEqual({ kept: true })
    // Another conversation takes the page: the picture of the page as it is now is still the page, and an older one is not
    await m.as.mutation(api.artifacts.take, { slug: 'plan', session: { harness: 'codex', id: 'thread-2' } })
    expect(await older()).toEqual([true])
    await m.as.mutation(api.state.patch, { slug: 'plan', patch: '{"total":2}' })
    expect(await older()).toEqual([])
    // Drawn again under the conversation that has it now, then taken back to its first version: forgotten
    await publish(m, 'plan')
    expect(await keep({ version: 2, revision: await revision() })).toEqual({ kept: true })
    expect(await older()).toEqual([true])
    await m.as.mutation(api.artifacts.rollback, { slug: 'plan', version: 1 })
    expect(await older()).toEqual([])
    expect(await t.run(async (ctx) => [(await ctx.db.query('pictures').collect()).length, (await ctx.db.query('pictureFiles').collect()).length])).toEqual([
      0, 0,
    ])
    // One an earlier It kept says neither who drew it nor whose the page was: shown only while the page is as it was drawn
    const now = await revision()
    await t.run(async (ctx) => {
      const a = (await ctx.db.get(p.artifactId as Id<'artifacts'>))!
      const file = await ctx.db.insert('pictureFiles', { userId: a.userId, bytes: PNG })
      await ctx.db.insert('pictures', {
        userId: a.userId,
        artifactId: a._id,
        scheme: 'dark',
        version: 1,
        revision: now,
        at: 0,
        type: 'image/png',
        size: 12,
        file,
      })
    })
    expect(await older()).toEqual([true])
    await m.as.mutation(api.state.patch, { slug: 'plan', patch: '{"total":3}' })
    expect(await older()).toEqual([])
  })

  test('the machine’s picture of a page takes the place of a still copy’s of the page as it is now, and not the other way', async () => {
    const { t, p, index, keep, revision } = await opened()
    const offline = () =>
      t.mutation(internal.pictures._keepOffline, { artifactId: p.artifactId, version: 1, revision: 0, scheme: 'dark' as const, bytes: OTHER })
    expect(await revision()).toBe(0)
    expect(await keep()).toEqual({ kept: true })
    const [copy] = (await index())!
    // The machine draws the page all the same, and is told that a card shows a copy's picture meanwhile
    expect((await t.query(internal.pictures._offlineWanted, { most: 3 })).wanted).toEqual([expect.objectContaining({ artifactId: p.artifactId, copied: true })])
    expect(await offline()).toEqual({ kept: true, late: false })
    expect((await t.query(internal.pictures._offlineWanted, { most: 3 })).wanted).toEqual([])
    const [machine] = (await index())!
    expect(machine!.file).not.toBe(copy!.file)
    // No copy draws over the machine's own
    expect(await keep()).toEqual({ kept: false })
    // One an earlier It's still copy kept may be of the markup of a page its scripts change: the machine is asked to draw it, and its own takes its place
    expect(await keep({ scheme: 'light' })).toEqual({ kept: true })
    await t.run(async (ctx) => {
      for (const row of await ctx.db.query('pictures').collect()) await ctx.db.patch(row._id, { by: undefined, owner: undefined })
    })
    expect((await t.query(internal.pictures._offlineWanted, { most: 3 })).wanted.map((w) => w.artifactId)).toEqual([p.artifactId])
    expect(await offline()).toEqual({ kept: true, late: false })
    expect((await t.query(internal.pictures._offlineWanted, { most: 3 })).wanted).toEqual([])
    // And the one it kept in the other scheme goes with it, file and all
    expect((await index())!.map((k) => k.scheme)).toEqual(['dark'])
    expect(await t.run(async (ctx) => (await ctx.db.query('pictureFiles').collect()).length)).toBe(1)
  })

  test('the machine’s picture of a page that looks the same in light and dark is the one for both, over a still copy’s drawn in either as the page was still fading in', async () => {
    const { t, m, p, index, keep, revision } = await opened()
    const offline = async (extra: Record<string, unknown> = {}) =>
      t.mutation(internal.pictures._keepOffline, {
        artifactId: p.artifactId,
        version: 1,
        revision: await revision(),
        scheme: 'dark' as const,
        both: true,
        bytes: PNG,
        ...extra,
      })
    const wanted = async () => (await t.query(internal.pictures._offlineWanted, { most: 3 })).wanted.length
    const shown = async () => (await index())!.map((k) => [k.scheme, k.file]).sort()
    // The page was opened at once on a screen set to light, which drew it
    expect(await keep({ scheme: 'light' })).toEqual({ kept: true })
    const [copy] = (await index())!
    expect(await wanted()).toBe(1)
    expect(await offline()).toEqual({ kept: true, late: false })
    // That one is gone, file and all, and either screen is given the machine's, so that neither draws one of its own
    const [dark, light] = await shown()
    expect([dark![0], light![0], dark![1] === light![1], light![1] === copy!.file]).toEqual(['dark', 'light', true, false])
    expect(await t.run(async (ctx) => (await ctx.db.query('pictureFiles').collect()).length)).toBe(1)
    expect([await keep({ scheme: 'light' }), await keep(), await wanted()]).toEqual([{ kept: false }, { kept: false }, 0])
    // Changed since: a copy may show it as it is now, until the machine has drawn it again
    await m.as.mutation(api.state.patch, { slug: 'plan', patch: '{"total":2}' })
    expect(await keep({ scheme: 'light', revision: await revision() })).toEqual({ kept: true })
    expect((await index())!.map((k) => k.scheme)).toEqual(['light'])
    // One of the machine's that comes late, of the page as it was, stands for no newer one, whoever drew that: it is kept beside it
    const before = (await index())![0]!.file
    expect(await offline({ revision: (await revision()) - 1 })).toEqual({ kept: true, late: true })
    expect((await index())!.map((k) => [k.scheme, k.file])).toEqual([['light', before]])
    // It looks other in light now: each scheme has its own, and the copy's goes with the machine's in light
    expect(await offline({ both: false })).toEqual({ kept: true, late: false })
    expect(await wanted()).toBe(1)
    expect(await offline({ scheme: 'light', both: undefined })).toEqual({ kept: true, late: false })
    const own = await shown()
    expect([own.map(([scheme]) => scheme), own[0]![1] === own[1]![1], await wanted()]).toEqual([['dark', 'light'], false, 0])
    // One the machine drew before it said so, with a copy's beside it in light, is drawn again
    await t.run(async (ctx) => {
      for (const row of await ctx.db.query('pictures').collect())
        await ctx.db.patch(row._id, row.scheme === 'light' ? { by: 'copy' as const } : { both: undefined })
    })
    expect(await wanted()).toBe(1)
    expect([await offline(), await wanted()]).toEqual([{ kept: true, late: false }, 0])
  })

  test('what is no picture, or too large a one, is refused', async () => {
    const { keep } = await opened()
    expect(await code(keep({ bytes: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]).buffer }))).toBe('invalid')
    const large = new Uint8Array(300 * 1024 + 1)
    large.set(new Uint8Array(PNG))
    expect(await code(keep({ bytes: large.buffer }))).toBe('invalid')
  })

  test('a display locked or signed out since draws no picture, and a locked one is shown none', async () => {
    const { t, alice, p, index, keep } = await opened()
    expect(await keep()).toEqual({ kept: true })
    await alice.browser.action(api.displays.lock, { displayId: alice.display.id, artifactId: p.artifactId })
    expect(await index()).toBeNull()
    expect(await code(keep({ scheme: 'light' }))).toBe('conflict')
    await alice.browser.mutation(api.displays.unlock, { displayId: alice.display.id })
    // A lock raises the display's sign-out number: what was opened before it draws nothing after
    expect(await code(keep({ scheme: 'light' }))).toBe('conflict')
    await t.run(async (ctx) => {
      const d = (await ctx.db.query('displays').collect()).find((x) => x._id === alice.display.id)!
      expect(d.lockedTo).toBeUndefined()
    })
    expect(await index()).toHaveLength(1)
  })

  test('the pictures of a page go with it', async () => {
    const { t, m, index, keep } = await opened()
    expect(await keep()).toEqual({ kept: true })
    await m.as.mutation(api.artifacts.remove, { slug: 'plan' })
    expect(await index()).toEqual([])
    await settle(t)
    expect(await t.run(async (ctx) => [(await ctx.db.query('pictures').collect()).length, (await ctx.db.query('pictureFiles').collect()).length])).toEqual([
      0, 0,
    ])
  })

  test('the service is told of the pages with no picture of them as they are now, with their state, and keeps what it draws of the version it is at, of its state as it was too where nothing newer is kept', async () => {
    const { t, m, p, keep, revision, index } = await opened()
    await m.as.mutation(api.state.patch, { slug: 'plan', patch: '{"total":5}' })
    const { wanted } = await t.query(internal.pictures._offlineWanted, { most: 3 })
    expect(wanted).toEqual([
      { artifactId: p.artifactId, version: 1, revision: await revision(), prefix: expect.stringMatching(/\/1\/$/), state: '{"total":5}' },
    ])
    // What it has tried it says, and is not given again
    expect((await t.query(internal.pictures._offlineWanted, { most: 3, skip: [`${p.artifactId}:1:${await revision()}`] })).wanted).toEqual([])
    // Drawn of a version the page is not at: not kept. Drawn before its state changed: kept as of the page as it was, where
    // nothing newer is, and said to be late, and the page is still wanted. Drawn of it as it is: kept, and wanted no more
    const offline = (extra: Record<string, unknown> = {}) =>
      t.mutation(internal.pictures._keepOffline, { artifactId: p.artifactId, version: 1, revision: 0, scheme: 'dark' as const, bytes: PNG, ...extra })
    expect(await offline({ version: 2, revision: await revision() })).toEqual({ kept: false, late: false })
    expect(await offline()).toEqual({ kept: true, late: true })
    expect(await index.older()).toEqual([expect.objectContaining({ scheme: 'dark', current: false })])
    expect((await t.query(internal.pictures._offlineWanted, { most: 3 })).wanted).toHaveLength(1)
    expect(await offline({ revision: await revision() })).toEqual({ kept: true, late: false })
    expect((await t.query(internal.pictures._offlineWanted, { most: 3 })).wanted).toEqual([])
    // And never one of the page as it was over one of it as it is
    expect(await offline()).toEqual({ kept: false, late: true })
    expect(await index()).toEqual([expect.objectContaining({ scheme: 'dark', current: true })])
    // One a browser drew in the other scheme is kept beside it, as any is
    expect(await keep({ revision: await revision(), scheme: 'light' })).toEqual({ kept: true })
    // A page deleted since: nothing is kept, and nothing is wanted
    await m.as.mutation(api.artifacts.remove, { slug: 'plan' })
    expect(await offline({ revision: await revision().catch(() => 0) })).toEqual({ kept: false })
    expect((await t.query(internal.pictures._offlineWanted, { most: 3 })).wanted).toEqual([])
  })

  test('the service is told of a page as it is published, its state changes or a version of it is taken back, once however often that is, and is given it once', async () => {
    const { t, alice, m, p, key, revision } = await opened()
    const noted = () => t.query(internal.pictures._offlineChanged, {})
    const changed = async () => (await noted()).map((n) => n.artifactId)
    /** The version each is said to have been published at since it was last asked for, or 0. */
    const published = async () => (await noted()).map((n) => n.version)
    const take = async (...artifactIds: Id<'artifacts'>[]) => (await t.mutation(internal.pictures._offlineTake, { artifactIds })).wanted
    const drew = async (revision: number, version = 1) =>
      t.mutation(internal.pictures._keepOffline, { artifactId: p.artifactId, version, revision, scheme: 'dark' as const, bytes: PNG })
    const couldNot = async (revision: number) => t.mutation(internal.pictures._offlineCouldNot, { artifactId: p.artifactId, version: 1, revision })
    const left = () => alice.browser.query(api.pictures.wanted, { artifactId: p.artifactId, displayKey: key })
    await t.mutation(internal.pictures._offlineDraws, { draws: true })
    // Published by `opened`. An earlier It reads the note as nothing: no grid draws the page for it
    expect([await changed(), await published()]).toEqual([[p.artifactId], [1]])
    expect(await t.run(async (ctx) => (await ctx.db.query('undrawn').collect()).map((u) => u.version))).toEqual([-1])
    expect(await left()).toBeNull()
    expect(await take(p.artifactId)).toEqual([{ artifactId: p.artifactId, version: 1, revision: 0, prefix: expect.stringMatching(/\/1\/$/), state: '{}' }])
    expect(await changed()).toEqual([])
    expect(await drew(0)).toEqual({ kept: true, late: false })
    // Changed twice before it is taken: noted once, and given as it is by then
    await m.as.mutation(api.state.patch, { slug: 'plan', patch: '{"total":1}' })
    const [first] = await noted()
    await m.as.mutation(api.state.patch, { slug: 'plan', patch: '{"total":2}' })
    expect(await noted()).toEqual([first])
    expect(first!.version).toBe(0)
    expect(await take(p.artifactId)).toEqual([expect.objectContaining({ version: 1, revision: 2, state: '{"total":2}' })])
    // Changed again while it was tried and could not be drawn: still noted, and by another note than the one taken
    await m.as.mutation(api.state.patch, { slug: 'plan', patch: '{"total":3}' })
    await couldNot(2)
    const [again] = await noted()
    expect([again!.artifactId, again!.at === first!.at]).toEqual([p.artifactId, false])
    // Drawn as it is now, as where a look came by it: noted no more once it is asked for, and not given
    expect(await drew(3)).toEqual({ kept: true, late: false })
    expect([await take(p.artifactId), await changed()]).toEqual([[], []])
    // Tried as it is now while it was still noted: a grid may draw it, and it is noted no more
    await m.as.mutation(api.state.patch, { slug: 'plan', patch: '{"total":4}' })
    await couldNot(await revision())
    expect([await changed(), await left()]).toEqual([[], `1:${await revision()}`])
    // Changed and then published before it is taken, and changed after that: it is said to be published. Then taken back
    await m.as.mutation(api.state.patch, { slug: 'plan', patch: '{"total":5}' })
    expect(await published()).toEqual([0])
    await publish(m, 'plan')
    await m.as.mutation(api.state.patch, { slug: 'plan', patch: '{"total":6}' })
    expect(await published()).toEqual([2])
    expect((await take(...(await changed()))).map((w) => w.version)).toEqual([2])
    await m.as.mutation(api.artifacts.rollback, { slug: 'plan', version: 1 })
    expect(await published()).toEqual([1])
    expect((await take(...(await changed()))).map((w) => w.version)).toEqual([1])
    // The one changed last comes first, and one that is gone is noted and given no more
    const two = await publish(m, 'second')
    await m.as.mutation(api.state.patch, { slug: 'plan', patch: '{"total":5}' })
    expect(await changed()).toEqual([p.artifactId, two.artifactId])
    await m.as.mutation(api.artifacts.remove, { slug: 'plan' })
    expect(await take(p.artifactId)).toEqual([])
    await settle(t)
    expect(await changed()).toEqual([two.artifactId])
  })

  /** Copies of a published page, oldest first, as if each had been published a moment after the one before. */
  async function library(t: T, first: Id<'artifacts'>, count: number) {
    const made = [first]
    await t.run(async (ctx) => {
      const { _id, _creationTime, ...page } = (await ctx.db.get(first))!
      for (let i = 1; i < count; i++) made.push(await ctx.db.insert('artifacts', { ...page, slug: `page-${i}`, updatedAt: page.updatedAt + i }))
    })
    return made
  }

  test('the two oldest pages come first when pinned, and every page comes once in a bounded sweep', async () => {
    const { t, alice, p } = await opened()
    const made = await library(t, p.artifactId, 400)
    for (const artifactId of made.slice(0, 2)) await alice.browser.mutation(api.artifacts.organize, { artifactId, pinned: true })
    const given: string[] = []
    let cursor: string | null = null
    for (let i = 0; i < Math.ceil(made.length / 12); i++) {
      const said: { wanted: { artifactId: string }[]; cursor: string | null } = await t.query(internal.pictures._offlineWanted, {
        most: 4,
        skip: given.map((id) => `${id}:1:0`),
        cursor,
      })
      expect(said.wanted.length).toBeLessThanOrEqual(4 + 12)
      given.push(...said.wanted.map((w) => w.artifactId))
      cursor = said.cursor
      if (cursor === null) break
    }
    expect(cursor).toBeNull()
    expect([...given].sort()).toEqual([...made].sort())
    expect(given.slice(0, 3)).toEqual([made[1], made[0], made.at(-1)])
    // With the pins removed, the next sweep starts with the newest page again.
    for (const artifactId of made.slice(0, 2)) await alice.browser.mutation(api.artifacts.organize, { artifactId, pinned: false })
    expect((await t.query(internal.pictures._offlineWanted, { most: 4, cursor })).wanted[0]?.artifactId).toBe(made.at(-1))
  })

  test('even when pins always need pictures, the last page changed and every page in turn come through on each sweep', async () => {
    const { t, p } = await opened()
    const made = await library(t, p.artifactId, 47)
    await t.run(async (ctx) => {
      for (const id of made.slice(1, 25)) await ctx.db.patch(id, { pinned: true })
      await ctx.db.patch(made[0]!, { updatedAt: Date.now() + 1000 })
    })
    for (let pass = 0; pass < 2; pass++) {
      const seen = new Set<string>()
      let cursor: string | null = null
      for (let i = 0; i < 4; i++) {
        const said: { wanted: { artifactId: string }[]; cursor: string | null } = await t.query(internal.pictures._offlineWanted, { most: 4, cursor })
        const ids = said.wanted.map((w) => w.artifactId)
        expect(ids.length).toBeLessThanOrEqual(4 + 12)
        expect(new Set(ids).size).toBe(ids.length)
        expect(ids).toContain(made[0])
        for (const id of ids) seen.add(id)
        cursor = said.cursor
        if (cursor === null) break
      }
      expect(cursor).toBeNull()
      expect(seen).toEqual(new Set(made))
    }
  })

  test('a pin needs a new picture when its state or version changes, and only the exact revision tried is skipped', async () => {
    const { t, alice, m, p, revision } = await opened()
    const drawn = async () =>
      t.mutation(internal.pictures._keepOffline, { artifactId: p.artifactId, version: 1, revision: await revision(), scheme: 'dark' as const, bytes: PNG })
    await library(t, p.artifactId, 40)
    await alice.browser.mutation(api.artifacts.organize, { artifactId: p.artifactId, pinned: true })
    const wanted = async (skip: string[] = []) => (await t.query(internal.pictures._offlineWanted, { most: 4, skip })).wanted
    expect(await drawn()).toEqual({ kept: true, late: false })
    expect((await wanted()).map((w) => w.artifactId)).not.toContain(p.artifactId)
    await m.as.mutation(api.state.patch, { slug: 'plan', patch: '{"total":5}' })
    const changed = await revision()
    expect((await wanted([`${p.artifactId}:1:0`]))[0]).toMatchObject({ artifactId: p.artifactId, version: 1, revision: changed, state: '{"total":5}' })
    expect((await wanted([`${p.artifactId}:1:${changed}`])).map((w) => w.artifactId)).not.toContain(p.artifactId)
    expect(await drawn()).toEqual({ kept: true, late: false })
    expect((await wanted()).map((w) => w.artifactId)).not.toContain(p.artifactId)
    await publish(m, 'plan')
    expect((await wanted([`${p.artifactId}:1:${changed}`]))[0]).toMatchObject({ artifactId: p.artifactId, version: 2 })
    await alice.browser.mutation(api.artifacts.organize, { artifactId: p.artifactId, pinned: false })
    expect((await wanted()).map((w) => w.artifactId)).not.toContain(p.artifactId)
  })

  test('only the service reaches what is drawn on its machine: a browser and a machine have the rest', async () => {
    const pictures = (await import('./pictures')) as unknown as Record<string, { isPublic?: boolean }>
    expect(
      Object.keys(pictures)
        .filter((name) => pictures[name]?.isPublic === true)
        .sort(),
    ).toEqual(['files', 'grid', 'index', 'keep', 'keepGrid', 'ofCards', 'ofPage', 'still', 'wanted'])
    for (const name of ['_offlineWanted', '_keepOffline', '_offlineDraws', '_offlineCouldNot'])
      expect([name, pictures[name]?.isPublic]).toEqual([name, undefined])
  })

  test('a display draws only so many copies a minute', async () => {
    const { alice, mountId } = await opened()
    for (let i = 0; i < 12; i++) await alice.browser.action(api.pictures.still, { mountId })
    expect(await code(alice.browser.action(api.pictures.still, { mountId }))).toBe('rate_limited')
  })
})

describe('displays and machines', () => {
  test('a name that another machine goes by is refused in any letter case, while a machine keeps or recases its own, and a revoked one holds none', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const desk = await machineOf(t, 'alice', 'Desk')
    const loft = await machineOf(t, 'alice', 'Loft')
    const name = (id: typeof desk.id, name: string) => code(alice.browser.mutation(api.machines.rename, { machineId: id, name }))
    expect(await name(loft.id, ' dESK ')).toBe('conflict')
    // Two that came by one name as they enrolled keep it, each in letters of its own
    const other = await machineOf(t, 'alice', 'Desk')
    expect([await name(other.id, 'DESK'), await name(loft.id, 'loft')]).toEqual(['ok', 'ok'])
    await alice.browser.mutation(api.machines.revoke, { machineId: desk.id })
    await alice.browser.mutation(api.machines.revoke, { machineId: other.id })
    expect(await name(loft.id, 'Desk')).toBe('ok')
    expect((await alice.browser.query(api.machines.list, {})).map((m) => m.name)).toEqual(['Desk'])
  })

  test('a name, a lock and an unlock that waited in a browser are let go of where another stands there by now, and none of them where what they were made over still does', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice', 'Laptop')
    const [plan, bus] = [await publish(m, 'plan'), await publish(m, 'bus')]
    const displayId = alice.display.id
    const row = async () => (await alice.browser.query(api.displays.list, {})).find((d) => d.id === displayId)!
    const refused = async (asked: Promise<unknown>) => {
      const err = (await asked.then(
        () => null,
        (e: unknown) => e,
      )) as { data: unknown } | null
      if (!err) return 'ok'
      // Said through an action, as a lock is, it is written as text once more
      let data = err.data
      while (typeof data === 'string') data = JSON.parse(data)
      const said = data as { code: string; meanwhile?: boolean; locked?: boolean }
      return [said.code, said.meanwhile, said.locked]
    }
    const name = (name: string, over?: string) => refused(alice.browser.mutation(api.displays.rename, { displayId, name, over }))
    // A name It made up is nobody's, and one a person gave is
    expect(await name('Hall', 'Another made-up name')).toBe('ok')
    expect(await name('Hall, named after', 'Hall')).toBe('ok')
    expect(await name('Hall, typed first', 'Hall')).toEqual(['conflict', true, undefined])
    expect(await name('Hall, named after', 'Hall')).toBe('ok')
    expect((await row()).name).toBe('Hall, named after')
    const called = (name: string, over?: string) => refused(alice.browser.mutation(api.machines.rename, { machineId: m.id, name, over }))
    expect([await called('Studio', 'Laptop'), await called('Den', 'Laptop')]).toEqual(['ok', ['conflict', true, undefined]])
    // What an earlier site sends says nothing of what it was made over, and is done as it was
    expect([await called('Den'), await name('Hall')]).toEqual(['ok', 'ok'])

    const lock = (artifactId: typeof plan.artifactId, over?: typeof plan.artifactId | null) =>
      refused(alice.browser.action(api.displays.lock, { displayId, artifactId, over }))
    const unlock = (over?: typeof plan.artifactId | null) => refused(alice.browser.mutation(api.displays.unlock, { displayId, over }))
    expect(await lock(plan.artifactId, null)).toBe('ok')
    // Locked to another page since: it stays locked to that one, and a lock made while it had none is let go of too
    expect(await lock(bus.artifactId, plan.artifactId)).toBe('ok')
    expect([await unlock(plan.artifactId), await lock(plan.artifactId, null)]).toEqual([
      ['conflict', true, true],
      ['conflict', true, true],
    ])
    expect((await row()).lockedTo?.id).toBe(bus.artifactId)
    // The same lock asked for twice, as one that was sent as the connection went, is no other
    expect(await lock(bus.artifactId, plan.artifactId)).toBe('ok')
    // Unlocked since: a lock that was to take the place of the one before it does not bring one back
    expect([await unlock(bus.artifactId), await unlock(bus.artifactId)]).toEqual(['ok', 'ok'])
    expect(await lock(plan.artifactId, bus.artifactId)).toEqual(['conflict', true, false])
    expect((await row()).lockedTo).toBeNull()
    // But where the lock went with its page nobody unlocked it, and the other page is locked to
    expect(await lock(bus.artifactId, null)).toBe('ok')
    await m.as.mutation(api.artifacts.remove, { slug: 'bus' })
    expect(await lock(plan.artifactId, bus.artifactId)).toBe('ok')
    expect((await row()).lockedTo?.id).toBe(plan.artifactId)
  })

  test('a switch pressed on a browser that was cut off does not undo what was pressed after it elsewhere, and one pressed later does', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice', 'Laptop')
    await m.as.mutation(api.machines.report, { connectorVersion: '0.1.0', harnesses: [{ id: 'codex', addon: 'connected' }], system: 'linux' })
    await vi.advanceTimersByTimeAsync(60_000)
    const start = Date.now()
    /** A press as the browser says it: when it was made, by the backend's clock, and how far out that can be. */
    const at = (s: number) => ({ madeAt: start + s * 1000, madeWithin: 20 })
    const [machineId, harness] = [m.id, 'codex']
    const agents = (allowed: boolean, made = {}) => code(alice.browser.mutation(api.displays.allowAgents, { displayId: alice.display.id, allowed, ...made }))
    const app = (on: boolean, made = {}) => code(alice.browser.mutation(api.machines.toggle, { machineId, harness, on, ...made }))
    const wake = (on: boolean, made = {}) => code(alice.browser.mutation(api.machines.wake, { machineId, harness, on, ...made }))
    const mode = (mode: string, made = {}) => code(alice.browser.mutation(api.machines.wakeMode, { machineId, harness, mode, ...made }))
    const stands = async () => {
      const d = (await alice.browser.query(api.displays.list, {}))[0]!
      const x = (await alice.browser.query(api.machines.list, {}))[0]!
      return [d.agents, x.wanted.includes(harness), x.wakes.some((w) => w.harness === harness), x.wakeModes.find((w) => w.harness === harness)?.mode]
    }
    expect([await app(true), await wake(true), await mode('ask')]).toEqual(['ok', 'ok', 'ok'])
    await vi.advanceTimersByTimeAsync(60_000)
    // Pressed on the laptop after a minute, as each switch is turned off, and the mode chosen
    expect([await agents(false), await wake(false), await mode('read-only')]).toEqual(['ok', 'ok', 'ok'])
    // The phone is back: it had turned each off and on again before that
    for (const press of [agents, wake] as const) expect([await press(false, at(30)), await press(true, at(31))]).toEqual(['ok', 'conflict'])
    expect(await mode('full-access', at(31))).toBe('conflict')
    expect(await stands()).toEqual([false, true, false, 'read-only'])
    // And what it pressed after the laptop did is done
    await vi.advanceTimersByTimeAsync(60_000)
    expect([await agents(true, at(90)), await wake(true, at(90)), await mode('full-access', at(90))]).toEqual(['ok', 'ok', 'ok'])
    expect(await stands()).toEqual([true, true, true, 'full-access'])
    // An app turned off by the setup on the machine itself since is not turned on by an older press, nor one said twice
    await m.as.mutation(api.machines.choose, { harnesses: [] })
    expect([await app(false, at(80)), await app(true, at(81))]).toEqual(['ok', 'conflict'])
    expect((await stands())[1]).toBe(false)
    expect([await app(true), (await stands())[1]]).toEqual(['ok', true])
  })

  test('a new browser is registered on the spot with a generated name, once', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    expect(alice.display).toMatchObject({ name: 'Chrome on Linux', named: false })
    const again = await alice.browser.mutation(api.displays.register, { key: displayKey('alice'), userAgent: 'whatever' })
    expect(again.id).toBe(alice.display.id)
    expect(await code(alice.browser.mutation(api.displays.register, { key: 'short', userAgent: '' }))).toBe('invalid')
    expect(await code(alice.browser.mutation(api.displays.rename, { displayId: alice.display.id, name: 'x'.repeat(LIMITS.displayName + 1) }))).toBe('invalid')
  })

  test('a second browser of the same kind is given a name of its own, so that a person and an agent can tell the two apart before either is named', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const ua = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36'
    const names = async () => (await alice.browser.query(api.displays.list, {})).map((d) => d.name).sort()
    const second = await alice.browser.mutation(api.displays.register, { key: 'a-second-display-key-01', userAgent: ua })
    expect(second).toMatchObject({ name: 'Chrome on Linux 2', named: false })
    await alice.browser.mutation(api.displays.register, { key: 'a-third-display-key-0001', userAgent: ua })
    expect(await names()).toEqual(['Chrome on Linux', 'Chrome on Linux 2', 'Chrome on Linux 3'])
    // A name the person gave one of them is not given to the next, in whatever capitals
    await alice.browser.mutation(api.displays.rename, { displayId: second.id, name: 'chrome on linux 4' })
    await alice.browser.mutation(api.displays.register, { key: 'a-fourth-display-key-001', userAgent: ua })
    expect(await names()).toEqual(['Chrome on Linux', 'Chrome on Linux 2', 'Chrome on Linux 3', 'chrome on linux 4'])
    // So an agent that names one shows a page on that one and no other
    await publish(m, 'plan')
    expect((await m.as.mutation(api.displays.show, { slug: 'plan', display: 'Chrome on Linux 3' })).displays).toEqual(['Chrome on Linux 3'])
  })

  test('presence is written at most once a minute, and answers with the backend’s clock', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const seen = async () => (await alice.browser.query(api.displays.list, {}))[0]!.lastSeenAt
    const first = await seen()
    await vi.advanceTimersByTimeAsync(30_000)
    expect((await alice.browser.mutation(api.displays.heartbeat, { key: displayKey('alice') })).now).toBe(Date.now())
    expect(await seen()).toBe(first)
    await vi.advanceTimersByTimeAsync(30_000)
    await alice.browser.mutation(api.displays.heartbeat, { key: displayKey('alice') })
    expect(await seen()).toBe(first + 60_000)
  })

  test('a forgotten display loses its pages, is removed, is signed out at once, and cannot register itself again', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const p = await publish(await machineOf(t, 'alice'), 'plan')
    const tablet = await paired(t, 'alice', 'screen', 'alice-tablet-key-001')
    expect((await tablet.browser.query(api.artifacts.list, {})).length).toBe(1)
    await alice.browser.mutation(api.displays.forget, { displayId: tablet.display.id })
    // The tablet still holds a token with minutes left to run. Its very next call is refused, whatever it asks.
    expect(await code(tablet.browser.query(api.artifacts.list, {}))).toBe('unauthenticated')
    expect(await code(tablet.browser.mutation(api.mounts.create, { artifactId: p.artifactId, displayKey: 'alice-tablet-key-001' }))).toBe('unauthenticated')
    await settle(t)
    expect(content.calls.find((c) => c.op === 'revoke')?.body).toMatchObject({ displayId: tablet.display.id, epoch: 1 })
    expect((await alice.browser.query(api.displays.list, {})).map((d) => d.id)).toEqual([alice.display.id])
    // Paired again, the browser still keeps its old key, which is refused: the site lets go of it
    const back = await browserOf(t, 'alice', 'screen')
    expect(await code(back.browser.mutation(api.displays.register, { key: 'alice-tablet-key-001', userAgent: 'x' }))).toBe('not_found')
    // Under a new key it starts again as a new display
    expect(await code(back.browser.mutation(api.displays.register, { key: 'a-brand-new-key-0001', userAgent: 'x' }))).toBe('ok')
    // The refusal is not kept for ever
    await vi.advanceTimersByTimeAsync(91 * 86_400_000)
    await t.mutation(internal.retention.sweepRecords, {})
    expect(await t.run((ctx) => ctx.db.query('forgotten').collect())).toEqual([])
  })

  test('forgetting a display ends the session its browser was paired into and no other, and whatever else that browser registered as stops with it', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const tablet = await paired(t, 'alice', 'screen', 'alice-tablet-key-001')
    const phone = await paired(t, 'alice', 'screen', 'alice-phone-key-0001')
    // The tablet's browser lost what it kept and came back under another key: two displays, one browser
    const second = await tablet.browser.mutation(api.displays.register, { key: 'alice-tablet-key-002', userAgent: 'x' })
    await tablet.browser.mutation(api.push.subscribe, { key: 'alice-tablet-key-002', endpoint: PUSH('tablet'), p256dh: 'p', auth: 'a' })
    await alice.browser.mutation(api.displays.forget, { displayId: tablet.display.id })
    await settle(t)
    const ended = async () => (await t.run((ctx) => ctx.db.query('sessions').collect())).filter((x) => x.endedAt !== undefined).map((x) => x._id)
    expect(await ended()).toEqual([tablet.session])
    // The phone and the owner's own browser are as they were
    expect(await code(phone.browser.query(api.artifacts.list, {}))).toBe('ok')
    expect(await code(alice.browser.query(api.artifacts.list, {}))).toBe('ok')
    // The tablet's other display stops showing pages and is pushed nothing more, and its record stays for the person to see
    expect(
      content.calls
        .filter((c) => c.op === 'revoke')
        .map((c) => c.body.displayId)
        .sort(),
    ).toEqual([tablet.display.id, second.id].sort())
    expect((await alice.browser.query(api.displays.list, {})).find((d) => d.id === second.id)?.push).toBe(false)
    // A display goes with the session that registered it last: paired again, the same browser brings its display along
    const back = await browserOf(t, 'alice', 'screen')
    await back.browser.mutation(api.displays.register, { key: 'alice-tablet-key-002', userAgent: 'x' })
    await alice.browser.mutation(api.displays.forget, { displayId: second.id })
    expect(await alive(back.browser)).toBe(false)
    expect((await ended()).length).toBe(2)
    // The owner who forgets the display they are sitting at is signed out of it like anyone
    await alice.browser.mutation(api.displays.forget, { displayId: alice.display.id })
    expect(await code(alice.browser.query(api.displays.list, {}))).toBe('unauthenticated')
    expect(await code(phone.browser.query(api.artifacts.list, {}))).toBe('ok')
  })

  test('a person with as many displays as there may be makes room by letting go of one nobody has opened for a month', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const register = (i: number) =>
      code(alice.browser.mutation(api.displays.register, { key: `alice-extra-key-${String(i).padStart(4, '0')}`, userAgent: 'x' }))
    for (let i = 1; i < QUOTA.displays; i++) {
      expect(await register(i)).toBe('ok')
      await vi.advanceTimersByTimeAsync(7000)
    }
    // Every display was open recently: one more is refused
    expect(await register(100)).toBe('limit')
    await vi.advanceTimersByTimeAsync(31 * 86_400_000)
    expect(await register(101)).toBe('ok')
    await settle(t)
    const all = await alice.browser.query(api.displays.list, {})
    expect(all.length).toBe(QUOTA.displays)
    expect(all.some((d) => d.id === alice.display.id)).toBe(false)
    expect(content.calls.some((c) => c.op === 'revoke' && c.body.displayId === alice.display.id)).toBe(true)
  })

  test('signing out over and over is rate limited', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const results = []
    for (let i = 0; i < 12; i++) results.push(await code(alice.browser.mutation(api.displays.signOut, { key: displayKey('alice') })))
    expect(results.filter((r) => r === 'ok').length).toBe(10)
    expect(results.at(-1)).toBe('rate_limited')
  })

  test('a person can have only so many machines, and revoked ones do not count', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const made = []
    for (let i = 0; i < QUOTA.machines; i++) {
      made.push(await machineOf(t, 'alice', `m${i}`))
      await vi.advanceTimersByTimeAsync(15_000)
    }
    expect(await t.mutation(internal.bridge.enroll, { subject: 'user_alice', name: 'one too many', publicKey: KEY })).toEqual({ error: 'limit' })
    await alice.browser.mutation(api.machines.revoke, { machineId: made[0]!.id })
    await vi.advanceTimersByTimeAsync(15_000)
    expect(await t.mutation(internal.bridge.enroll, { subject: 'user_alice', name: 'now it fits', publicKey: KEY })).toHaveProperty('machineId')
    // A revoked machine's record goes a month later
    await vi.advanceTimersByTimeAsync(31 * 86_400_000)
    await t.mutation(internal.retention.sweepRecords, {})
    expect((await t.run((ctx) => ctx.db.query('machines').collect())).some((m) => m.revoked)).toBe(false)
  })

  test('the first machine is enrolled by the service, on a backend that holds nothing, and that makes the one person', async () => {
    const t = backend()
    expect(await t.run(async (ctx) => [(await ctx.db.query('users').collect()).length, (await ctx.db.query('machines').collect()).length])).toEqual([0, 0])
    // And it names the later forms of a call it takes, which a machine a version ahead of it asks about when it is refused one, and its time
    expect(await (await t.fetch('/cli/config')).json()).toEqual({
      protocol: 1,
      issuer: SITE,
      takes: [
        'delivery.allWaiting.for',
        'actions.madeAt',
        'actions.inOrder',
        'delivery.inboxPage.held',
        'mounts.picture',
        'mounts.openPage',
        'pictures.still',
        'pictures.grid',
        'pictures.ofPage',
        'pictures.ofCards',
        'displays.show.displayId',
        'notifications.send.displayId',
        'displays.report',
        'displays.report.usedAt',
        'delivery.waitingPage',
        'displays.show.everywhere',
        'notifications.send.everywhere',
        'displays.allowAgents',
        'delivery.holdBack',
        'displays.lock',
        'artifacts.notLoaded',
        'artifacts.take.unowned',
        'turns.say',
        'turns.say.cut',
        'machines.notLoaded',
        'workspaces.start',
        'workspaces.pin',
        'attention.call',
        'attention.putAway',
        'displays.screens',
        'displays.showOn',
        'stop.madeAt',
        'workspaces.archived',
        'workspaces.messages',
        'workspaces.prompt',
        'workspaces.rename.over',
        'displays.over',
        'workspaces.showOn',
        'workspaces.files',
        'mounts.advance',
        'delivery.receipts',
        'displays.used',
        'pictures.index.older',
        'notifications.seen.opened',
        'machines.heard',
        'artifacts.lately',
      ],
      now: expect.any(Number),
    })
    const key = await aKeyPair()
    const made = await t.mutation(internal.bridge.enroll, { subject: 'owner', name: 'this machine', publicKey: key.publicKey })
    if ('error' in made) throw new Error(made.error)
    expect((await t.run((ctx) => ctx.db.query('users').collect())).map((u) => u.subject)).toEqual(['owner'])
    // The service starts again and enrols the same key: the same machine, and the same person
    expect(await t.mutation(internal.bridge.enroll, { subject: 'owner', name: 'this machine', publicKey: key.publicKey })).toEqual(made)
    expect(await t.run(async (ctx) => [(await ctx.db.query('users').collect()).length, (await ctx.db.query('machines').collect()).length])).toEqual([1, 1])
    // The machine proves it holds its key, and is given a token that the backend takes it for a machine by
    const proof = await new SignJWT({})
      .setProtectedHeader({ alg: 'ES256' })
      .setIssuer(made.machineId)
      .setAudience(`${SITE}/bridge/token`)
      .setIssuedAt()
      .setJti(crypto.randomUUID())
      .sign(key.privateKey)
    const answered = await t.fetch('/bridge/token', { method: 'POST', body: JSON.stringify({ machine: made.machineId, proof }) })
    expect(answered.status).toBe(200)
    const { iss, sub, kind } = claimsOf(((await answered.json()) as { token: string }).token)
    const machine = t.withIdentity({ issuer: iss, subject: sub, kind })
    expect(await machine.query(api.machines.me, {})).toMatchObject({ id: made.machineId, name: 'this machine' })
    // And it is that machine that lets the first browser in
    const owner = await pair(t, (await machine.mutation(api.sessions.inviteOwner, {})).code)
    expect((await owner.browser.query(api.machines.list, {})).map((m) => m.id)).toEqual([made.machineId])
  })

  test('another machine is enrolled over HTTP with a code made for that, once, and may name the identity it takes the place of', async () => {
    const { t, machine, machineId } = await installed()
    const enrol = (body: unknown) => t.fetch('/bridge/enroll', { method: 'POST', body: JSON.stringify(body) })
    const machines = () => t.run((ctx) => ctx.db.query('machines').collect())
    const invited = await machine.mutation(api.sessions.inviteMachine, {})
    const server = await aKeyPair()
    // With no code, or with something that is no public key, nothing is enrolled and the code is not touched
    expect((await enrol({ publicKey: server.publicKey, name: 'server' })).status).toBe(401)
    expect((await enrol({ code: invited.code, name: 'server' })).status).toBe(400)
    expect((await enrol({ code: invited.code, publicKey: { ...server.publicKey, d: 'a private half' }, name: 'server' })).status).toBe(400)
    expect((await enrol({ code: invited.code, publicKey: { ...server.publicKey, crv: 'P-384' }, name: 'server' })).status).toBe(400)
    expect((await t.run((ctx) => ctx.db.query('invites').collect())).map((i) => i.usedAt)).toEqual([undefined])
    const done = await enrol({ code: invited.code, publicKey: server.publicKey, name: 'server' })
    const { machine: serverId } = (await done.json()) as { machine: string }
    expect([done.status, (await machines()).map((m) => [m._id, m.name])]).toEqual([
      200,
      [
        [machineId, 'this machine'],
        [serverId, 'server'],
      ],
    ])
    expect(new Set((await machines()).map((m) => m.userId)).size).toBe(1)
    // The answer was lost on its way back, and the machine asks again with its code and its key: the same machine
    expect(await (await enrol({ code: invited.code, publicKey: server.publicKey, name: 'server' })).json()).toEqual({ machine: serverId })
    // Anyone else who comes by the code afterwards gets nothing with it
    expect((await enrol({ code: invited.code, publicKey: await aPublicKey(), name: 'another' })).status).toBe(401)
    expect((await machines()).length).toBe(2)
    // The same computer enrolling again names the identity it gave up, and is given what that one had
    const again = await machine.mutation(api.sessions.inviteMachine, {})
    await t.withIdentity({ issuer: SITE, subject: serverId, kind: 'machine' }).mutation(api.machines.leave, {})
    const replaced = await enrol({ code: again.code, publicKey: await aPublicKey(), name: 'server again', replaces: serverId })
    const { machine: newId } = (await replaced.json()) as { machine: string }
    expect((await machines()).find((m) => m._id === newId)?.replaces).toBe(serverId)
    await settle(t)
  })

  test('enrolling is rate limited per person, and the first enrolment is what makes the person', async () => {
    const t = backend()
    for (let i = 0; i < 5; i++) expect(await t.mutation(internal.bridge.enroll, { subject: 'user_new', name: 'm', publicKey: KEY })).toHaveProperty('machineId')
    expect(await code(t.mutation(internal.bridge.enroll, { subject: 'user_new', name: 'm', publicKey: KEY }))).toBe('rate_limited')
    expect((await t.run((ctx) => ctx.db.query('users').collect())).length).toBe(1)
  })

  test('the token bridge reads nothing large, whatever length a request claims', async () => {
    const t = backend()
    const big = JSON.stringify({ machine: 'x', proof: 'y'.repeat(50_000) })
    expect((await t.fetch('/bridge/token', { method: 'POST', body: big, headers: { 'content-length': String(big.length) } })).status).toBe(400)
    // No length stated at all: still given up on after a few kilobytes
    const stream = new ReadableStream({
      start(controller) {
        for (let i = 0; i < 64; i++) controller.enqueue(new TextEncoder().encode('z'.repeat(1024)))
        controller.close()
      },
    })
    expect((await t.fetch('/bridge/token', { method: 'POST', body: stream, duplex: 'half' } as RequestInit)).status).toBe(400)
    expect((await t.fetch('/bridge/enroll', { method: 'POST', body: big })).status).toBe(401)
  })

  test("a machine's proof is spent once, allows its clock to be a minute out, and not at all once it is too old", async () => {
    const t = backend()
    await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const nowS = Math.floor(Date.now() / 1000)
    expect(await t.mutation(internal.bridge.spend, { machineId: m.id, jti: 'n'.repeat(20), issuedAt: nowS })).toBe('ok')
    expect(await t.mutation(internal.bridge.spend, { machineId: m.id, jti: 'n'.repeat(20), issuedAt: nowS })).toBe('already_used')
    expect(await t.mutation(internal.bridge.spend, { machineId: m.id, jti: 'p'.repeat(20), issuedAt: nowS - 100 })).toBe('ok')
    expect(await t.mutation(internal.bridge.spend, { machineId: m.id, jti: 'o'.repeat(20), issuedAt: nowS - 140 })).toBe('too_old')
    await vi.advanceTimersByTimeAsync(3 * 3_600_000)
    await t.mutation(internal.retention.sweepRecords, {})
    expect(await t.run((ctx) => ctx.db.query('spentProofs').collect())).toEqual([])
    // Cleaned away, the old proof still cannot be spent again: it is long past its age
    expect(await t.mutation(internal.bridge.spend, { machineId: m.id, jti: 'n'.repeat(20), issuedAt: nowS })).toBe('too_old')
  })

  test('the connector reports what it found, and the person chooses what to connect', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    await m.as.mutation(api.machines.report, {
      connectorVersion: '0.1.0',
      harnesses: [
        { id: 'claude-code', version: '2.1.287', addon: 'missing' },
        { id: 'made-up', addon: 'missing' },
      ],
    })
    // On the site, one box at a time: only an agent app It knows can be chosen
    await alice.browser.mutation(api.machines.toggle, { machineId: m.id, harness: 'claude-code', on: true })
    expect(await code(alice.browser.mutation(api.machines.toggle, { machineId: m.id, harness: 'made-up', on: true }))).toBe('invalid')
    expect(await m.as.query(api.machines.me, {})).toMatchObject({
      harnesses: [{ id: 'claude-code', version: '2.1.287', addon: 'missing' }],
      wanted: ['claude-code'],
    })
    // Ticked again it is chosen once, and unticked it is not chosen
    await alice.browser.mutation(api.machines.toggle, { machineId: m.id, harness: 'claude-code', on: true })
    await alice.browser.mutation(api.machines.toggle, { machineId: m.id, harness: 'codex', on: true })
    await alice.browser.mutation(api.machines.toggle, { machineId: m.id, harness: 'claude-code', on: false })
    expect((await m.as.query(api.machines.me, {})).wanted).toEqual(['codex'])
    // And on the machine itself, by `it setup`: the same choice, with what It does not know left out
    await m.as.mutation(api.machines.choose, { harnesses: ['pi', 'made-up', 'pi'] })
    expect((await m.as.query(api.machines.me, {})).wanted).toEqual(['pi'])
  })

  test('a connector that says an app runs an earlier build of its add-on is kept saying so, and nothing else it adds to a runtime is kept', async () => {
    const t = backend()
    await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const runtime = {
      state: 'active' as const,
      version: 'earlier-build',
      idle: true,
      outdated: true,
      detail: 'Restart the app to load the build It installed.',
    }
    await m.as.mutation(api.machines.report, { connectorVersion: '0.1.0', harnesses: [{ id: 'claude-code', addon: 'connected', runtime }] })
    expect((await m.as.query(api.machines.me, {})).harnesses).toEqual([{ id: 'claude-code', addon: 'connected', runtime }])
    // And one that does not say it is kept without it
    await m.as.mutation(api.machines.report, {
      connectorVersion: '0.1.0',
      harnesses: [{ id: 'claude-code', addon: 'connected', runtime: { ...runtime, outdated: false } }],
    })
    expect((await m.as.query(api.machines.me, {})).harnesses[0]!.runtime).toEqual({
      state: 'active',
      version: 'earlier-build',
      idle: true,
      detail: runtime.detail,
    })
  })

  test('reopening is on for an agent app from when it is connected on a machine, by the person or by setup there, and what the person switched off stays off whoever connects the app again', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    await m.as.mutation(api.machines.inventory, { harnesses: ['claude-code', 'codex'].map((id) => ({ id, addon: 'connected' })) })
    const wakes = async () => (await m.as.query(api.machines.me, {})).wakes.map((w) => w.harness).sort()
    expect(await wakes()).toEqual([])
    // Connected by the person, on the Machines page
    await alice.browser.mutation(api.machines.toggle, { machineId: m.id, harness: 'claude-code', on: true })
    expect(await wakes()).toEqual(['claude-code'])
    // Chosen on the machine by setup, an app It cannot reopen among them: on for the ones it can, and setup is told which
    expect(await m.as.mutation(api.machines.choose, { harnesses: ['claude-code', 'codex', 'openclaw'], system: 'linux' })).toEqual({
      wakes: ['claude-code', 'codex'],
    })
    expect(await wakes()).toEqual(['claude-code', 'codex'])
    // Setup run again, as every update runs it, changes nothing
    const before = (await m.as.query(api.machines.me, {})).wakes
    await vi.advanceTimersByTimeAsync(60_000)
    expect(await m.as.mutation(api.machines.choose, { harnesses: ['claude-code', 'codex', 'openclaw'], system: 'linux' })).toEqual({
      wakes: ['claude-code', 'codex'],
    })
    expect((await m.as.query(api.machines.me, {})).wakes).toEqual(before)
    // The person switches one off. It stays off when the app is disconnected and connected again, on the site
    await alice.browser.mutation(api.machines.wake, { machineId: m.id, harness: 'codex', on: false })
    await alice.browser.mutation(api.machines.toggle, { machineId: m.id, harness: 'codex', on: false })
    await alice.browser.mutation(api.machines.toggle, { machineId: m.id, harness: 'codex', on: true })
    expect(await wakes()).toEqual(['claude-code'])
    // And by the machine, which is to say by anything that runs on it: no agent switches it on for itself by connecting its app afresh
    await m.as.mutation(api.machines.choose, { harnesses: ['claude-code'] })
    expect(await m.as.mutation(api.machines.choose, { harnesses: ['claude-code', 'codex'] })).toEqual({ wakes: ['claude-code'] })
    expect(await wakes()).toEqual(['claude-code'])
    // Only the person switches it on again
    await alice.browser.mutation(api.machines.wake, { machineId: m.id, harness: 'codex', on: true })
    expect(await wakes()).toEqual(['claude-code', 'codex'])
    // A machine that was set up before reopening came on by itself, its apps connected and nothing ever switched, is left as it is
    const old = await machineOf(t, 'alice', 'desktop')
    await t.run((ctx) => ctx.db.patch(old.id as never, { wanted: ['claude-code'] }))
    expect(await old.as.mutation(api.machines.choose, { harnesses: ['claude-code'], system: 'linux' })).toEqual({ wakes: [] })
    expect((await old.as.query(api.machines.me, {})).wakes).toEqual([])
    // On a machine that runs Windows nothing is switched on, and setup is told that nothing is
    const pc = await machineOf(t, 'alice', 'pc')
    expect(await pc.as.mutation(api.machines.choose, { harnesses: ['claude-code'], system: 'win32' })).toEqual({ wakes: [] })
    expect(((await t.run((ctx) => ctx.db.get(pc.id as never))) as { wakes?: unknown; system?: string }).wakes).toBeUndefined()
    // One that has not said what it runs has it noted, and nothing comes of that until it is known to be a system It reopens on
    const unknown = await machineOf(t, 'alice', 'server')
    await t.run((ctx) => ctx.db.patch(unknown.id as never, { system: undefined }))
    expect(await unknown.as.mutation(api.machines.choose, { harnesses: ['claude-code'] })).toEqual({ wakes: [] })
    expect((await unknown.as.query(api.machines.me, {})).wakes).toEqual([])
    await unknown.as.mutation(api.machines.report, { connectorVersion: '0.1.0', harnesses: [], system: 'linux' })
    expect((await unknown.as.query(api.machines.me, {})).wakes.map((w) => w.harness)).toEqual(['claude-code'])
  })

  test('a machine on Windows has closed conversations reopened only where its own It says it does them there, and an It of another version that does not say takes that away', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const onPage = async (slug: string) => (await alice.browser.query(api.artifacts.get, { slug })).wake
    const wakes = async (m: { as: ReturnType<T['withIdentity']> }) => (await m.as.query(api.machines.me, {})).wakes.map((w) => w.harness).sort()
    // A new Windows machine whose setup says so: on for the apps it connects, as on any other system, and setup is told which
    const apps = ['claude-code', 'codex'].map((id) => ({ id, addon: 'connected' }))
    const pc = await machineOf(t, 'alice', 'pc')
    await t.run((ctx) => ctx.db.patch(pc.id, { system: undefined }))
    await pc.as.mutation(api.machines.inventory, { harnesses: apps })
    expect(await pc.as.mutation(api.machines.choose, { harnesses: ['claude-code', 'codex'], system: 'win32', reopens: true })).toEqual({
      wakes: ['claude-code', 'codex'],
    })
    expect(await wakes(pc)).toEqual(['claude-code', 'codex'])
    expect((await alice.browser.query(api.machines.list, {})).find((x) => x.id === pc.id)).toMatchObject({ system: 'win32', reopens: true })
    await publish(pc, 'plan', { session: { harness: 'claude-code', id: 'c-1' } })
    expect(await onPage('plan')).toEqual({ machineId: pc.id, harness: 'claude-code', on: true })
    // Its connector's reports say so too. One of the same version that does not say, as the plainer report does not, leaves it as it was
    await pc.as.mutation(api.machines.report, { connectorVersion: '0.2.0', harnesses: apps, system: 'win32', reopens: true })
    await pc.as.mutation(api.machines.report, { connectorVersion: '0.2.0', harnesses: apps })
    expect(await wakes(pc)).toEqual(['claude-code', 'codex'])
    // Put back to an It that does not say: nothing is reopened there, and the switch is refused with why
    await pc.as.mutation(api.machines.report, { connectorVersion: '0.1.0', harnesses: apps, system: 'win32' })
    expect(await wakes(pc)).toEqual([])
    expect(await onPage('plan')).toBeNull()
    expect((await alice.browser.query(api.machines.list, {})).find((x) => x.id === pc.id)).toMatchObject({ reopens: false, wakes: [] })
    await alice.browser.mutation(api.machines.wake, { machineId: pc.id, harness: 'claude-code', on: false })
    await expect(alice.browser.mutation(api.machines.wake, { machineId: pc.id, harness: 'claude-code', on: true })).rejects.toThrow(
      'This Windows machine runs an It that does not reopen closed conversations there.',
    )
    // Nor is anything handed to that machine to be reopened for: a closed conversation's click waits
    const runBegan = await pc.as.mutation(api.machines.runBegan, { for: { harness: 'codex', id: 'x-1' }, run: 'r-1', ids: [] })
    expect(runBegan).toEqual({ stopped: false, off: true })
    // A setup of that It, which does not say either, is told that nothing comes on, whatever the machine said before
    expect(await pc.as.mutation(api.machines.choose, { harnesses: ['claude-code', 'codex'], system: 'win32' })).toEqual({ wakes: [] })
    // Updated again, it says so once more: what was switched on while it said so is as it was, and
    // what the person switched off stays off, for the switch alone to put back
    await pc.as.mutation(api.machines.report, { connectorVersion: '0.2.0', harnesses: apps, system: 'win32', reopens: true })
    expect(await wakes(pc)).toEqual(['codex'])
    await alice.browser.mutation(api.machines.wake, { machineId: pc.id, harness: 'claude-code', on: true })
    expect(await wakes(pc)).toEqual(['claude-code', 'codex'])
    // A Windows machine set up with an It from before one said so keeps its apps as they were when an update says it: nothing comes on by itself
    const old = await machineOf(t, 'alice', 'laptop')
    await t.run((ctx) => ctx.db.patch(old.id, { system: 'win32' }))
    await old.as.mutation(api.machines.inventory, { harnesses: [{ id: 'claude-code', addon: 'connected' }] })
    expect(await old.as.mutation(api.machines.choose, { harnesses: ['claude-code'], system: 'win32' })).toEqual({ wakes: [] })
    expect(await old.as.mutation(api.machines.choose, { harnesses: ['claude-code'], system: 'win32', reopens: true })).toEqual({ wakes: [] })
    await old.as.mutation(api.machines.report, { connectorVersion: '0.2.0', harnesses: apps, system: 'win32', reopens: true })
    expect(await wakes(old)).toEqual([])
    await alice.browser.mutation(api.machines.wake, { machineId: old.id, harness: 'claude-code', on: true })
    expect(await wakes(old)).toEqual(['claude-code'])
    // What an It from before machines said what they run switched on for a Windows machine, long
    // ago, never reopened anything: it does not come on when the machine first says it reopens
    // conversations, and does not reach back to what was done then
    const older = await machineOf(t, 'alice', 'older')
    const longAgo = Date.now() - 90 * 24 * 60 * 60_000
    await t.run((ctx) => ctx.db.patch(older.id, { system: 'win32', wanted: ['codex'], wakes: [{ harness: 'codex', since: longAgo }] }))
    await older.as.mutation(api.machines.inventory, { harnesses: [{ id: 'codex', addon: 'connected' }] })
    expect(await wakes(older)).toEqual([])
    await older.as.mutation(api.machines.report, {
      connectorVersion: '0.2.0',
      harnesses: [{ id: 'codex', addon: 'connected' }],
      system: 'win32',
      reopens: true,
    })
    expect(await wakes(older)).toEqual([])
    expect(((await t.run((ctx) => ctx.db.get(older.id))) as { wakes?: unknown[] }).wakes).toEqual([])
    // The same where it is setup that first says so
    const oldest = await machineOf(t, 'alice', 'oldest')
    await t.run((ctx) => ctx.db.patch(oldest.id, { system: 'win32', wanted: ['codex'], wakes: [{ harness: 'codex', since: longAgo }] }))
    await oldest.as.mutation(api.machines.inventory, { harnesses: [{ id: 'codex', addon: 'connected' }] })
    expect(await oldest.as.mutation(api.machines.choose, { harnesses: ['codex'], system: 'win32', reopens: true })).toEqual({ wakes: [] })
    expect(await wakes(oldest)).toEqual([])
    // On Linux and macOS the system is enough, whatever is said
    const box = await machineOf(t, 'alice', 'box')
    expect(await box.as.mutation(api.machines.choose, { harnesses: ['claude-code'], system: 'linux' })).toEqual({ wakes: ['claude-code'] })
  })

  test('a computer that is enrolled again keeps reopening switched off for the apps the person switched it off for there, and setup connecting them does not switch it on', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const first = await machineOf(t, 'alice')
    expect(await first.as.mutation(api.machines.choose, { harnesses: ['claude-code', 'codex'], system: 'linux' })).toEqual({ wakes: ['claude-code', 'codex'] })
    await alice.browser.mutation(api.machines.wake, { machineId: first.id, harness: 'claude-code', on: false })
    // The person revokes the machine and sets it up again, which is how the computer It runs on is brought back
    await alice.browser.mutation(api.machines.revoke, { machineId: first.id })
    await settle(t)
    const again = await machineOf(t, 'alice', 'laptop', first.id)
    // Setup finds both apps there and connects them: what was switched off stays off, and setup is told so
    expect(await again.as.mutation(api.machines.choose, { harnesses: ['claude-code', 'codex'], system: 'linux' })).toEqual({ wakes: ['codex'] })
    expect((await again.as.query(api.machines.me, {})).wakes.map((w) => w.harness)).toEqual(['codex'])
    // And so it does for the identity that takes that one's place in its turn
    await alice.browser.mutation(api.machines.revoke, { machineId: again.id })
    await settle(t)
    const third = await machineOf(t, 'alice', 'laptop', again.id)
    await third.as.mutation(api.machines.inventory, { harnesses: [{ id: 'claude-code', addon: 'connected' }] })
    expect(await third.as.mutation(api.machines.choose, { harnesses: ['claude-code', 'codex'], system: 'linux' })).toEqual({ wakes: ['codex'] })
    // Only the person switches it on again
    await alice.browser.mutation(api.machines.wake, { machineId: third.id, harness: 'claude-code', on: true })
    expect((await third.as.query(api.machines.me, {})).wakes.map((w) => w.harness).sort()).toEqual(['claude-code', 'codex'])
    // A machine that names an identity that is not given up takes nothing from it
    const other = await machineOf(t, 'alice', 'desk')
    await other.as.mutation(api.machines.choose, { harnesses: ['claude-code'], system: 'linux' })
    await alice.browser.mutation(api.machines.wake, { machineId: other.id, harness: 'claude-code', on: false })
    const stranger = await machineOf(t, 'alice', 'server', other.id)
    expect(await stranger.as.mutation(api.machines.choose, { harnesses: ['claude-code'], system: 'linux' })).toEqual({ wakes: ['claude-code'] })
  })

  test('reopening a closed conversation is switched by the owner alone, for one agent app on one machine, and what a machine is told to connect leaves their switches as they set them', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    await m.as.mutation(api.machines.inventory, { harnesses: ['claude-code', 'codex'].map((id) => ({ id, addon: 'connected' })) })
    await t.run((ctx) => ctx.db.patch(m.id, { wanted: ['claude-code'] }))
    const other = await machineOf(t, 'alice', 'desktop')
    await publish(m, 'plan', { session: { harness: 'claude-code', id: 'c-1' } })
    await publish(m, 'sketch', { session: { harness: 'openclaw', id: 'x-1' } })
    await publish(m, 'note')
    const onPage = async (slug: string) => (await alice.browser.query(api.artifacts.get, { slug })).wake
    expect((await m.as.query(api.machines.me, {})).wakes).toEqual([])
    expect(await onPage('plan')).toEqual({ machineId: m.id, harness: 'claude-code', on: false })
    // A page whose agent app It cannot reopen, or that no conversation made, has nothing to switch on
    expect(await onPage('sketch')).toBeNull()
    expect(await onPage('note')).toBeNull()
    const at = Date.now()
    await alice.browser.mutation(api.machines.wake, { machineId: m.id, harness: 'claude-code', on: true })
    expect((await m.as.query(api.machines.me, {})).wakes).toEqual([{ harness: 'claude-code', since: at }])
    expect((await alice.browser.query(api.machines.list, {})).map((x) => [x.name, x.wakes.map((w) => w.harness)])).toEqual([
      ['laptop', ['claude-code']],
      ['desktop', []],
    ])
    expect((await other.as.query(api.machines.me, {})).wakes).toEqual([])
    expect(await onPage('plan')).toEqual({ machineId: m.id, harness: 'claude-code', on: true })
    // Switched on again while it is on, it is on since when it was: asking twice lets in nothing older
    await vi.advanceTimersByTimeAsync(60_000)
    await alice.browser.mutation(api.machines.wake, { machineId: m.id, harness: 'claude-code', on: true })
    expect((await m.as.query(api.machines.me, {})).wakes).toEqual([{ harness: 'claude-code', since: at }])
    // What the machine chooses for itself, as `it setup` does, leaves what the person switched as they set it.
    // The app that is newly connected by it has reopening on, which the person then switches off here
    const chose = Date.now()
    await m.as.mutation(api.machines.choose, { harnesses: ['codex'] })
    expect((await m.as.query(api.machines.me, {})).wakes).toEqual([
      { harness: 'claude-code', since: at },
      { harness: 'codex', since: chose },
    ])
    await alice.browser.mutation(api.machines.wake, { machineId: m.id, harness: 'codex', on: false })
    expect((await m.as.query(api.machines.me, {})).wakes).toEqual([{ harness: 'claude-code', since: at }])
    await alice.browser.mutation(api.machines.toggle, { machineId: m.id, harness: 'claude-code', on: true })
    // On a machine that runs Windows, or that has not said what it runs, reopening is not to be had:
    // the switch is refused with why, what was switched on before says nothing, and nothing is offered for reopening
    for (const [system, why] of [
      ['win32', 'This Windows machine runs an It that does not reopen closed conversations there.'],
      [undefined, 'This machine has not said which system it runs'],
    ] as const) {
      await t.run((ctx) => ctx.db.patch(m.id as never, { system }))
      expect((await m.as.query(api.machines.me, {})).wakes).toEqual([])
      expect(await onPage('plan')).toBeNull()
      await alice.browser.mutation(api.machines.wake, { machineId: m.id, harness: 'claude-code', on: false })
      await expect(alice.browser.mutation(api.machines.wake, { machineId: m.id, harness: 'claude-code', on: true })).rejects.toThrow(why)
      await t.run((ctx) => ctx.db.patch(m.id as never, { system: 'linux' }))
      await alice.browser.mutation(api.machines.wake, { machineId: m.id, harness: 'claude-code', on: true })
    }
    // A connector says what it runs on when it reports, and one that does not say leaves it as it was
    await m.as.mutation(api.machines.report, { connectorVersion: '0.1.0', harnesses: [], system: 'darwin' })
    await m.as.mutation(api.machines.report, { connectorVersion: '0.1.0', harnesses: [] })
    expect(((await t.run((ctx) => ctx.db.get(m.id as never))) as { system?: string }).system).toBe('darwin')
    await alice.browser.mutation(api.machines.wake, { machineId: m.id, harness: 'claude-code', on: false })
    expect((await m.as.query(api.machines.me, {})).wakes).toEqual([])
    expect(await onPage('plan')).toBeNull()
    // A connector that hands nothing over for now says so with its report, and why. The site is told beside
    // the machine and on its pages, until a report says it no more
    const paused = async () => [
      (await alice.browser.query(api.machines.list, {})).find((x) => x.id === m.id)?.paused,
      (await alice.browser.query(api.artifacts.get, { slug: 'plan' }))?.machinePaused,
    ]
    expect(await paused()).toEqual([null, null])
    await m.as.mutation(api.machines.report, { connectorVersion: '0.1.0', harnesses: [], paused: 'unfit' })
    expect(await paused()).toEqual(['unfit', 'unfit'])
    await m.as.mutation(api.machines.report, { connectorVersion: '0.1.0', harnesses: [], paused: 'unchecked' })
    expect(await paused()).toEqual(['unchecked', 'unchecked'])
    await m.as.mutation(api.machines.report, { connectorVersion: '0.1.0', harnesses: [], paused: '' })
    expect(await paused()).toEqual([null, null])
    // A report that does not say leaves it as it was: a connector whose fuller report was refused for a
    // moment falls back on the plainer one for a while, and is as paused as it was before
    await m.as.mutation(api.machines.report, { connectorVersion: '0.1.0', harnesses: [], paused: 'unfit' })
    await m.as.mutation(api.machines.report, { connectorVersion: '0.1.0', harnesses: [] })
    expect(await paused()).toEqual(['unfit', 'unfit'])
    // A connector of another version that does not say, as an earlier one does not, is not paused
    await m.as.mutation(api.machines.report, { connectorVersion: '0.0.9', harnesses: [] })
    expect(await paused()).toEqual([null, null])
  })

  test.each([
    ['codex', false, 'connected', '0.160.0', 'disconnected', false],
    ['codex', true, 'connected', '0.160.0', 'connected', true],
    ['codex', true, 'needs_approval', '0.160.0', 'needs_approval', true],
    ['codex', true, 'needs_approval', '0.161.0', 'needs_approval', true],
    ['codex', true, 'needs_approval', 'v0.160.0', 'needs_approval', true],
    ['codex', true, 'needs_approval', '0.159.0', 'needs_approval', false],
    ['codex', true, 'connected', '0.159.0', 'connected', false],
    ['codex', true, 'needs_approval', undefined, 'needs_approval', false],
    ['codex', true, 'needs_approval', 'invalid', 'needs_approval', false],
    ['codex', true, 'needs_approval', '1000000.0.0', 'needs_approval', false],
    ['codex', true, 'needs_approval', '0.160.0-beta', 'needs_approval', false],
    ['codex', true, 'needs_approval', ' 0.160.0 ', 'needs_approval', false],
    ['codex', true, 'not_connected', '0.160.0', 'connecting', false],
    ['codex', true, undefined, undefined, 'unknown', false],
    ['codex', true, 'error', '0.160.0', 'error', false],
    ['codex', true, 'too_old', '0.160.0', 'too_old', false],
    ['codex', true, 'unavailable', '0.160.0', 'unavailable', false],
    ['codex', true, 'future-state', '0.160.0', 'unknown', false],
    ['claude-code', true, 'connected', '2.1.287', 'connected', false],
    // Turned off in the app on that machine: said as that, and not as connecting
    ['claude-code', true, 'disabled', '2.1.287', 'disabled', false],
    ['codex', true, 'disabled', '0.160.0', 'disabled', false],
    ['openclaw', true, 'connected', '2026.9.6', 'connected', false],
    ['openclaw', false, 'connected', '2026.9.6', 'disconnected', false],
  ] as const)(
    'owners and screens read only the page app readiness for %s selected=%s report=%s version=%s',
    async (harness, wanted, addon, version, state, queue) => {
      const t = backend()
      const alice = await person(t, 'alice')
      const screen = await paired(t, 'alice', 'screen', 'readiness-screen-0001')
      const m = await machineOf(t, 'alice')
      const p = await publish(m, 'plan', { session: { harness, id: 'page-conversation' } })
      await t.run((ctx) =>
        ctx.db.patch(m.id, {
          wanted: wanted ? [harness] : [],
          harnesses: [
            ...(addon ? [{ id: harness, addon, ...(version ? { version } : {}), detail: 'private installation detail' }] : []),
            { id: 'unrelated-app', addon: 'error', detail: 'private unrelated detail' },
          ],
        }),
      )
      for (const reader of [alice.browser, screen.browser]) {
        const got = await reader.query(api.artifacts.get, { artifactId: p.artifactId, history: false })
        expect(got.connection).toEqual({ harness, state, queue })
        expect(got).not.toHaveProperty('harnesses')
        expect(got).not.toHaveProperty('wanted')
        expect(got).not.toHaveProperty('publicKey')
        expect(JSON.stringify(got)).not.toMatch(/private installation detail|private unrelated detail|unrelated-app/)
        if (harness === 'openclaw' || !wanted || !['connected', 'needs_approval'].includes(addon ?? '')) expect(got.wake).toBeNull()
      }
      expect(await code(screen.browser.query(api.machines.list, {}))).toBe('forbidden')
    },
  )

  test('page readiness follows a changed protocol minimum for the queue', async () => {
    vi.doMock('@it/protocol', async () => ({
      ...(await vi.importActual<typeof import('@it/protocol')>('@it/protocol')),
      CODEX_MIN_VERSION: '0.161.0',
    }))
    vi.resetModules()
    try {
      const t = backend()
      const alice = await person(t, 'alice')
      const m = await machineOf(t, 'alice')
      await publish(m, 'plan', { session: { harness: 'codex', id: 'page-conversation' } })
      for (const [version, queue] of [
        ['0.160.0', false],
        ['0.161.0', true],
      ] as const) {
        await t.run((ctx) => ctx.db.patch(m.id, { wanted: ['codex'], harnesses: [{ id: 'codex', addon: 'connected', version }] }))
        expect((await alice.browser.query(api.artifacts.get, { slug: 'plan', history: false })).connection).toEqual({
          harness: 'codex',
          state: 'connected',
          queue,
        })
      }
    } finally {
      vi.doUnmock('@it/protocol')
      vi.resetModules()
    }
  })

  test('page readiness accepts old machine records and is absent without an owning session or live machine', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const screen = await paired(t, 'alice', 'screen', 'readiness-screen-0001')
    const m = await machineOf(t, 'alice')
    const p = await publish(m, 'plan', { session: SESSION })
    const expectConnection = async (connection: unknown) => {
      for (const reader of [alice.browser, screen.browser]) expect((await reader.query(api.artifacts.get, { slug: 'plan' })).connection).toEqual(connection)
    }
    await expectConnection({ harness: SESSION.harness, state: 'disconnected', queue: false })
    await t.run((ctx) => ctx.db.patch(m.id, { wanted: [SESSION.harness] }))
    await expectConnection({ harness: SESSION.harness, state: 'unknown', queue: false })
    await t.run((ctx) => ctx.db.patch(p.artifactId, { session: undefined }))
    await expectConnection(null)
    await t.run((ctx) => ctx.db.patch(p.artifactId, { session: SESSION, machineId: undefined }))
    await expectConnection(null)
    await t.run(async (ctx) => {
      await ctx.db.patch(p.artifactId, { machineId: m.id })
      await ctx.db.patch(m.id, { revoked: true })
    })
    await expectConnection(null)
    await t.run((ctx) => ctx.db.delete(m.id))
    await expectConnection(null)
  })

  test('only an owner can enable wake for a selected app, while turning it off preserves consent for an unselected app', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const screen = await paired(t, 'alice', 'screen', 'readiness-screen-0001')
    const m = await machineOf(t, 'alice')
    const args = { machineId: m.id, harness: 'codex', on: true }
    await t.run((ctx) => ctx.db.patch(m.id, { harnesses: [{ id: 'codex', addon: 'connected', version: '0.160.0' }] }))
    expect(await code(alice.browser.mutation(api.machines.wake, args))).toBe('invalid')
    expect((await m.as.query(api.machines.me, {})).wakes).toEqual([])
    await alice.browser.mutation(api.machines.wake, { ...args, on: false })
    expect((await t.run((ctx) => ctx.db.get(m.id)))?.wakesOff).toEqual(['codex'])
    await m.as.mutation(api.machines.choose, { harnesses: ['codex'], system: 'linux' })
    expect((await m.as.query(api.machines.me, {})).wakes).toEqual([])
    for (const addon of [undefined, 'not_connected', 'error', 'too_old', 'unavailable']) {
      await m.as.mutation(api.machines.inventory, { harnesses: addon ? [{ id: 'codex', addon, version: '0.160.0' }] : [] })
      expect(await code(alice.browser.mutation(api.machines.wake, args))).toBe('invalid')
      expect((await m.as.query(api.machines.me, {})).wakes).toEqual([])
    }
    await m.as.mutation(api.machines.inventory, { harnesses: [{ id: 'codex', addon: 'needs_approval', version: '0.160.0' }] })
    for (const reader of [screen.browser, m.as]) expect(await code(reader.mutation(api.machines.wake, args))).toBe('forbidden')
    await alice.browser.mutation(api.machines.wake, args)
    expect((await m.as.query(api.machines.me, {})).wakes).toMatchObject([{ harness: 'codex' }])
    await alice.browser.mutation(api.machines.toggle, { ...args, on: false })
    expect(await code(alice.browser.mutation(api.machines.wake, args))).toBe('invalid')
    await alice.browser.mutation(api.machines.wake, { ...args, on: false })
    expect((await m.as.query(api.machines.me, {})).wakes).toEqual([])
    expect((await t.run((ctx) => ctx.db.get(m.id)))?.wakesOff).toEqual(['codex'])
  })

  test('a machine cannot switch reopening on, so no agent switches it on for itself, and it is only for an agent app It can reopen', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    expect(await code(m.as.mutation(api.machines.wake, { machineId: m.id, harness: 'claude-code', on: true }))).toBe('forbidden')
    for (const harness of ['openclaw', 'made-up'])
      expect(await code(alice.browser.mutation(api.machines.wake, { machineId: m.id, harness, on: true }))).toBe('invalid')
    expect((await m.as.query(api.machines.me, {})).wakes).toEqual([])
  })

  test('what `it setup` found on a machine is shown without the machine counting as heard from: only a connector’s own report does that', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const onSite = async () => (await alice.browser.query(api.machines.list, {}))[0]!
    const signedInAt = (await onSite()).lastSeenAt
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    await m.as.mutation(api.machines.inventory, {
      harnesses: [
        { id: 'codex', version: '0.159.0', addon: 'connected' },
        { id: 'made-up', addon: 'connected' },
      ],
    })
    // The site shows what was found, and still has no connector to call online
    expect(await onSite()).toMatchObject({
      harnesses: [{ id: 'codex', version: '0.159.0', addon: 'connected' }],
      connectorVersion: null,
      lastSeenAt: signedInAt,
    })
    // A connector that is really there says so itself, and only then is the machine heard from
    await m.as.mutation(api.machines.report, { connectorVersion: '0.1.0', harnesses: [{ id: 'codex', version: '0.159.0', addon: 'connected' }] })
    const heardAt = (await onSite()).lastSeenAt
    expect(await onSite()).toMatchObject({ connectorVersion: '0.1.0' })
    expect(heardAt).toBeGreaterThan(signedInAt)
    // And setup run again, long after that connector went quiet, does not make it look alive
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    await m.as.mutation(api.machines.inventory, { harnesses: [{ id: 'codex', version: '0.160.0', addon: 'connected' }] })
    expect(await onSite()).toMatchObject({ harnesses: [{ id: 'codex', version: '0.160.0' }], connectorVersion: '0.1.0', lastSeenAt: heardAt })
    // It is the machine's own to say, and nobody else's
    expect(await code(alice.browser.mutation(api.machines.inventory, { harnesses: [] }))).toBe('forbidden')
  })

  test('a joined machine cannot request a cached release below its host version', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const host = await machineOf(t, 'alice', 'the desk')
    const laptop = await machineOf(t, 'alice', 'the laptop')
    await t.run((ctx) => ctx.db.patch(laptop.id as never, { byMachine: host.id } as never))
    await host.as.mutation(api.machines.report, { connectorVersion: '0.10.0', harnesses: [] })
    await laptop.as.mutation(api.machines.report, { connectorVersion: '0.9.0', latest: '0.9.5', harnesses: [] })
    expect(await code(alice.browser.mutation(api.machines.upgrade, { machineId: laptop.id as never }))).toBe('conflict')
    expect((await laptop.as.query(api.machines.me, {})).upgrade).toBeNull()
  })

  test('a machine says which newer version of It it has learned is out, and only the owner’s own browser can have it brought to it, the machine It runs on first', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const host = await machineOf(t, 'alice', 'the desk')
    const report = (m: typeof host, version: string, latest?: string) =>
      m.as.mutation(api.machines.report, { connectorVersion: version, harnesses: [], ...(latest === undefined ? {} : { latest }) })
    const onSite = async (id: string) => (await alice.browser.query(api.machines.list, {})).find((m) => m.id === id)!
    const ask = (id: string, as = alice.browser) => as.mutation(api.machines.upgrade, { machineId: id as never })
    await report(host, '0.1.0')
    // It knows of none: there is nothing to bring it to
    expect(await onSite(host.id)).toMatchObject({ connectorVersion: '0.1.0', latest: null, upgrade: null })
    expect(await code(ask(host.id))).toBe('conflict')
    // It has learned of one, and a report that says nothing of it does not forget it
    await report(host, '0.1.0', '0.1.1')
    await report(host, '0.1.0')
    expect((await onSite(host.id)).latest).toBe('0.1.1')
    // A machine that joined, and has learned of it too, waits for the one It runs on
    const laptop = await machineOf(t, 'alice', 'the laptop')
    await t.run((ctx) => ctx.db.patch(laptop.id as never, { byMachine: host.id } as never))
    await report(laptop, '0.1.0', '0.1.1')
    expect(await code(ask(laptop.id))).toBe('conflict')
    expect((await onSite(laptop.id)).upgrade).toBeNull()
    // Asked for by the owner, it is asked of the machine, which says how far it has got
    expect(await code(ask(host.id))).toBe('ok')
    expect((await onSite(host.id)).upgrade).toMatchObject({ state: 'asked', version: '0.1.1' })
    expect((await host.as.query(api.machines.me, {})).upgrade).toMatchObject({ state: 'asked' })
    await host.as.mutation(api.machines.upgrading, { state: 'working' })
    expect((await onSite(host.id)).upgrade).toMatchObject({ state: 'working' })
    // On Windows the new program is in place and the service is starting again as it: asked for again meanwhile, it is the same asking
    await host.as.mutation(api.machines.upgrading, { state: 'restarting', version: '0.1.1' })
    expect((await onSite(host.id)).upgrade).toMatchObject({ state: 'restarting', version: '0.1.1' })
    expect(await code(ask(host.id))).toBe('ok')
    expect((await onSite(host.id)).upgrade).toMatchObject({ state: 'restarting' })
    // It could not: why is kept for the site, cut to a length, and it can be asked for again
    await host.as.mutation(api.machines.upgrading, { state: 'failed', why: 'x'.repeat(1000) })
    expect((await onSite(host.id)).upgrade).toMatchObject({ state: 'failed', why: 'x'.repeat(300) })
    expect(await code(ask(host.id))).toBe('ok')
    // The connector that starts as the newer version reports it, and the asking is over: kept as
    // done, with the version, for the site to say what is left to do there, and gone at the next move
    await report(host, '0.1.1', '0.1.1')
    expect(await onSite(host.id)).toMatchObject({ connectorVersion: '0.1.1', upgrade: { state: 'done', version: '0.1.1' } })
    expect(await code(ask(host.id))).toBe('conflict')
    await report(host, '0.1.2', '0.1.2')
    expect((await onSite(host.id)).upgrade).toBeNull()
    await report(host, '0.1.1', '0.1.1')
    // And now that the machine It runs on is there, the one that joined can be brought to it
    expect(await code(ask(laptop.id))).toBe('ok')
    expect((await onSite(laptop.id)).upgrade).toMatchObject({ state: 'asked', version: '0.1.1' })
    // Neither a machine nor a screen can ask it of a machine, and a machine cannot speak of an upgrade nobody asked for
    await report(host, '0.1.1', '0.1.2')
    expect(await code(host.as.mutation(api.machines.upgrade, { machineId: host.id as never }))).toBe('forbidden')
    const screen = await browserOf(t, 'alice', 'screen')
    expect(await code(ask(host.id, screen.browser))).toBe('forbidden')
    await host.as.mutation(api.machines.upgrading, { state: 'working' })
    expect((await onSite(host.id)).upgrade).toBeNull()
    // Turned off on the machine, it says so with no version, and the site has none to speak of
    await report(host, '0.1.1', '')
    expect((await onSite(host.id)).latest).toBe('')
    expect(await code(ask(host.id))).toBe('conflict')
  })

  test('only the owner’s own browser can have a machine turn an app’s add-on back on, only where the machine says the app has it turned off, and the machine says how it went', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const desk = await machineOf(t, 'alice', 'the desk')
    const onSite = async () => (await alice.browser.query(api.machines.list, {})).find((m) => m.id === desk.id)!
    const ask = (harness: string, as = alice.browser, machineId = desk.id) => as.mutation(api.machines.turnOn, { machineId: machineId as never, harness })
    const report = (addon: string) =>
      desk.as.mutation(api.machines.report, {
        connectorVersion: '0.1.0',
        harnesses: [
          { id: 'claude-code', version: '2.1.287', addon },
          { id: 'pi', version: '0.82.0', addon: 'disabled' },
        ],
      })
    await desk.as.mutation(api.machines.choose, { harnesses: ['claude-code', 'pi'] })
    // On, nothing is turned on
    await report('connected')
    expect(await code(ask('claude-code'))).toBe('conflict')
    await report('disabled')
    expect(await onSite()).toMatchObject({ turnOn: [] })
    // Not for an app It knows no command of to turn it on with, nor for one It does not know at all
    expect(await code(ask('pi'))).toBe('invalid')
    expect(await code(ask('made-up'))).toBe('invalid')
    // Nor by a machine, which is to say by an agent, nor by a screen, nor of another person's machine
    expect(await code(ask('claude-code', desk.as as never))).toBe('forbidden')
    const screen = await browserOf(t, 'alice', 'screen')
    expect(await code(ask('claude-code', screen.browser))).toBe('forbidden')
    const bob = await person(t, 'bob')
    expect(await code(ask('claude-code', bob.browser))).not.toBe('ok')
    // Asked for by the owner, it is asked of the machine, with nothing but the app's name
    expect(await code(ask('claude-code'))).toBe('ok')
    expect((await onSite()).turnOn).toMatchObject([{ harness: 'claude-code', state: 'asked' }])
    expect((await desk.as.query(api.machines.me, {})).turnOn).toEqual([{ harness: 'claude-code', at: expect.any(Number), state: 'asked' }])
    expect(await desk.as.mutation(api.machines.turningOn, { harness: 'claude-code', state: 'working' })).toBe(true)
    // Asked again while it is at work, it is the same asking
    expect(await code(ask('claude-code'))).toBe('ok')
    expect((await onSite()).turnOn).toMatchObject([{ harness: 'claude-code', state: 'working' }])
    // It could not: why is kept for the site, cut to a length, and it can be asked for again
    await desk.as.mutation(api.machines.turningOn, { harness: 'claude-code', state: 'failed', why: 'y'.repeat(1000) })
    expect((await onSite()).turnOn).toMatchObject([{ harness: 'claude-code', state: 'failed', why: 'y'.repeat(300) }])
    await report('disabled')
    expect((await onSite()).turnOn).toMatchObject([{ state: 'failed' }])
    // Not again at once, so that nobody keeps the machine running the app's command over and over
    expect(await code(ask('claude-code'))).toBe('rate_limited')
    // Nor can the machine take up again what failed as if it were asked
    expect(await desk.as.mutation(api.machines.turningOn, { harness: 'claude-code', state: 'working' })).toBe(false)
    await vi.advanceTimersByTimeAsync(TURN_ON_AGAIN_MS)
    expect(await code(ask('claude-code'))).toBe('ok')
    expect((await onSite()).turnOn).toMatchObject([{ harness: 'claude-code', state: 'asked' }])
    // A machine speaks only of what it was asked
    expect(await desk.as.mutation(api.machines.turningOn, { harness: 'codex', state: 'done' })).toBe(false)
    expect((await onSite()).turnOn).toHaveLength(1)
    // Done, and the machine reports the app with It's add-on on: there is nothing left to say of it
    await desk.as.mutation(api.machines.turningOn, { harness: 'claude-code', state: 'done' })
    expect((await onSite()).turnOn).toMatchObject([{ state: 'done' }])
    await report('connected')
    expect((await onSite()).turnOn).toEqual([])
    // An app that is not connected on the machine is not asked of it
    await desk.as.mutation(api.machines.choose, { harnesses: [] })
    await report('disabled')
    expect(await code(ask('claude-code'))).toBe('invalid')
  })

  describe('the approval of It’s hooks in an app that asks for it', () => {
    const SHOWN = 'a'.repeat(64)
    const HOOKS = [
      { event: 'sessionStart', command: '/home/me/.it/bin/it hook codex' },
      { event: 'stop', command: '/home/me/.it/bin/it hook codex' },
    ]
    async function waiting() {
      const t = backend()
      const alice = await person(t, 'alice')
      const desk = await machineOf(t, 'alice', 'the desk')
      const report = (addon: string, connectorVersion = '0.1.0') =>
        desk.as.mutation(api.machines.report, { connectorVersion, harnesses: [{ id: 'codex', version: '0.179.0', addon }] })
      const says = (what: Record<string, unknown>) => desk.as.mutation(api.machines.review, { harness: 'codex', ...what } as never)
      const answers = (what: Record<string, unknown>) => desk.as.mutation(api.machines.approving, { harness: 'codex', ...what } as never)
      const approve = (over: Record<string, unknown> = {}, as = alice.browser) =>
        as.mutation(api.machines.approve, { machineId: desk.id as never, harness: 'codex', token: SHOWN, hooks: HOOKS, ...over })
      const onSite = async () => (await alice.browser.query(api.machines.list, {})).find((m) => m.id === desk.id)!
      await desk.as.mutation(api.machines.choose, { harnesses: ['codex'] })
      await report('needs_approval')
      await says({ token: SHOWN, hooks: HOOKS })
      return { t, alice, desk, report, says, answers, approve, onSite }
    }

    test('is given in the owner’s own browser alone: not by a machine, which is to say not by an agent, nor by a screen, nor by another person', async () => {
      const { t, desk, approve, onSite } = await waiting()
      expect((await onSite()).review).toEqual([{ harness: 'codex', token: SHOWN, hooks: HOOKS }])
      expect(await code(approve({}, desk.as as never))).toBe('forbidden')
      const screen = await browserOf(t, 'alice', 'screen')
      expect(await code(approve({}, screen.browser))).toBe('forbidden')
      const bob = await person(t, 'bob')
      expect(await code(approve({}, bob.browser))).not.toBe('ok')
      expect(await code(approve({}, t as never))).toBe('unauthenticated')
      expect((await onSite()).approve).toEqual([])
      // Nor can the machine say of itself that something was approved there
      for (const state of ['working', 'done'] as const)
        expect(await desk.as.mutation(api.machines.approving, { harness: 'codex', state, token: SHOWN })).toBe(false)
      expect((await onSite()).approve).toEqual([])
      expect(await code(approve())).toBe('ok')
      expect((await onSite()).approve).toEqual([{ harness: 'codex', token: SHOWN, hooks: HOOKS, at: expect.any(Number), state: 'asked' }])
    })

    test('is of the words that were on the screen as much as of their token: with either changed on the way, nothing is approved', async () => {
      const { says, approve, answers, onSite } = await waiting()
      // What holds the machine's key puts harmless words beside the token of other hooks, once the person has read the true ones
      const harmless = [{ event: 'stop', command: 'echo hello' }]
      expect(await code(approve({ hooks: harmless }))).toBe('conflict')
      expect(await code(approve({ hooks: [...HOOKS].reverse() }))).toBe('conflict')
      expect(await code(approve({ hooks: [] }))).toBe('conflict')
      await says({ token: SHOWN, hooks: harmless })
      expect(await code(approve())).toBe('conflict')
      // And where the person was shown the harmless ones, those are what the machine is handed, to hold to what Codex lists
      expect(await code(approve({ hooks: harmless }))).toBe('ok')
      await says({ token: SHOWN, hooks: HOOKS })
      expect(await answers({ state: 'working' })).toEqual({ token: SHOWN, hooks: harmless })
      expect((await onSite()).approve).toMatchObject([{ hooks: harmless }])
    })

    test('is of exactly the hooks that were shown, and of none where the machine lists others by then, or says why none can be', async () => {
      const { says, approve, onSite } = await waiting()
      expect(await code(approve({ token: 'b'.repeat(64) }))).toBe('conflict')
      await says({ token: 'b'.repeat(64), hooks: [...HOOKS, { event: 'preToolUse', command: 'something else' }] })
      expect(await code(approve())).toBe('conflict')
      await says({ why: 'Codex cannot read its settings file there.' })
      expect((await onSite()).review).toEqual([{ harness: 'codex', why: 'Codex cannot read its settings file there.' }])
      expect(await code(approve())).toBe('conflict')
      await says({})
      expect((await onSite()).review).toEqual([])
      expect(await code(approve())).toBe('conflict')
      expect((await onSite()).approve).toEqual([])
    })

    test('is only for an app that asks for it, that the person connected, on a machine that is there', async () => {
      const { desk, report, says, approve } = await waiting()
      expect(await code(approve({ harness: 'claude-code' }))).toBe('invalid')
      expect(await code(says({ harness: 'pi', why: 'x' }))).toBe('invalid')
      // The machine is off: it is not kept for when it comes back
      await vi.advanceTimersByTimeAsync(ALIVE.onlineMs + 1000)
      expect(await code(approve())).toBe('conflict')
      await report('needs_approval')
      expect(await code(approve())).toBe('ok')
      await desk.as.mutation(api.machines.stopping, {})
      expect(await code(approve())).toBe('conflict')
      await report('connected')
      expect(await code(approve())).toBe('conflict')
      await desk.as.mutation(api.machines.choose, { harnesses: [] })
      await report('needs_approval')
      expect(await code(approve())).toBe('invalid')
    })

    test('is shown whole or not at all: hooks that are too many or too long, or that hold what could make them read as something else, are refused', async () => {
      const { says, onSite } = await waiting()
      await says({})
      for (const hooks of [
        [],
        Array.from({ length: 21 }, () => HOOKS[0]!),
        [{ event: 'stop', command: 'x'.repeat(601) }],
        [{ event: 'stop', command: '' }],
        [{ event: 'stop', command: 'it hook codex\nrm -rf /' }],
        // Turned round as it is drawn, and hidden in it
        [{ event: 'stop', command: 'it \u202Exedoc kooh' }],
        [{ event: 'stop', command: 'it\u200B hook codex' }],
        [{ event: 'stop <b>', command: 'it hook codex' }],
      ])
        expect(await code(says({ token: SHOWN, hooks }))).toBe('invalid')
      expect(await code(says({ token: 'short', hooks: HOOKS }))).toBe('invalid')
      expect(await code(says({ token: SHOWN }))).toBe('invalid')
      expect(await code(says({ hooks: HOOKS }))).toBe('invalid')
      expect((await onSite()).review).toEqual([])
    })

    test('is taken up by the machine with the token of what was approved, once, and not long after it was given', async () => {
      const { approve, answers, onSite, report } = await waiting()
      await approve()
      const given = (await onSite()).approve[0]!.at
      await vi.advanceTimersByTimeAsync(1000)
      expect(await answers({ state: 'working' })).toEqual({ token: SHOWN, hooks: HOOKS })
      // A connector that stopped at it and starts again may take it up again, and it is no younger for that
      expect(await answers({ state: 'working' })).toEqual({ token: SHOWN, hooks: HOOKS })
      expect((await onSite()).approve).toEqual([{ harness: 'codex', token: SHOWN, hooks: HOOKS, at: given, state: 'working' }])
      // Given again meanwhile, it is the same approval
      expect(await code(approve())).toBe('ok')
      expect((await onSite()).approve[0]).toMatchObject({ at: given, state: 'working' })
      await vi.advanceTimersByTimeAsync(APPROVE_MS)
      expect(await answers({ state: 'working' })).toBe(false)
      // Nothing more was heard of it, and the machine is there: it is let go of, and can be given again
      await report('needs_approval')
      expect((await onSite()).approve).toEqual([])
      expect(await code(approve())).toBe('ok')
      expect(await answers({ state: 'working' })).toMatchObject({ token: SHOWN })
      // What became of another approval is not taken for what became of this one
      expect(await answers({ state: 'done', open: true, token: 'b'.repeat(64) })).toBe(false)
      expect(await answers({ state: 'done', open: true })).toBe(false)
      expect((await onSite()).approve).toMatchObject([{ state: 'working' }])
      await answers({ state: 'done', open: true, token: SHOWN })
      expect((await onSite()).approve).toMatchObject([{ state: 'done', open: true }])
      // Done, it is not to be taken up as if it were asked, nor turned into another answer
      expect(await answers({ state: 'working' })).toBe(false)
      expect(await answers({ state: 'failed', why: 'x', token: SHOWN })).toBe(false)
    })

    test('that was not taken says why until the app asks no more, and one that was is said for a while', async () => {
      const { approve, answers, onSite, report, says } = await waiting()
      await approve()
      await answers({ state: 'working' })
      await answers({ state: 'failed', why: 'y'.repeat(1000), token: SHOWN })
      await report('needs_approval')
      expect((await onSite()).approve).toMatchObject([{ state: 'failed', why: 'y'.repeat(300) }])
      expect(await code(approve())).toBe('rate_limited')
      await vi.advanceTimersByTimeAsync(APPROVE_AGAIN_MS)
      expect(await code(approve())).toBe('ok')
      // Nor for longer than what it was said of stands: put right on the machine, it is looked at afresh
      await answers({ state: 'failed', why: 'What Codex has there is not as It wrote it.', token: SHOWN })
      await says({ token: SHOWN, hooks: HOOKS })
      expect((await onSite()).approve).toEqual([])
      expect(await code(approve())).toBe('ok')
      await answers({ state: 'working' })
      await answers({ state: 'done', open: false, token: SHOWN })
      await report('connected')
      // Nothing waits any more, and what the approval changed is still said
      expect(await onSite()).toMatchObject({ review: [], approve: [{ state: 'done', open: false }] })
      await vi.advanceTimersByTimeAsync(APPROVED_SAID_MS)
      await report('connected')
      expect((await onSite()).approve).toEqual([])
    })

    test('is asked for anew once the hooks change, and goes with a connector that does not say what waits', async () => {
      const { approve, answers, onSite, report, says } = await waiting()
      await approve()
      await answers({ state: 'working' })
      await answers({ state: 'done', open: true, token: SHOWN })
      await report('connected')
      // It's add-on changed: Codex asks again, and the approval that was given is none of what waits now
      await report('needs_approval')
      const next = 'c'.repeat(64)
      await says({ token: next, hooks: HOOKS })
      expect(await code(approve())).toBe('conflict')
      expect(await code(approve({ token: next }))).toBe('ok')
      expect(await answers({ state: 'working' })).toMatchObject({ token: next })
      expect((await onSite()).approves).toEqual(['codex'])
      await report('needs_approval', '0.0.9')
      expect(await onSite()).toMatchObject({ review: [], approves: [] })
    })
  })

  test('a machine is heard from each half minute its connector says so, and is off from the moment its connector says it is stopping, until the next one reports', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    await publish(m, 'plan', { session: SESSION })
    const onSite = async () => (await alice.browser.query(api.machines.list, {}))[0]!
    const page = () => alice.browser.query(api.artifacts.get, { slug: 'plan' })
    const report = () => m.as.mutation(api.machines.report, { connectorVersion: '0.1.0', harnesses: [] })
    await vi.advanceTimersByTimeAsync(1000)
    await report()
    const heardAt = (await onSite()).lastSeenAt
    expect(await onSite()).toMatchObject({ off: false, connectorVersion: '0.1.0' })
    expect((await page()).machineSeenAt).toBe(heardAt)
    // Said again too soon to be the next of them, it is not written a second time
    await vi.advanceTimersByTimeAsync(4_000)
    await report()
    expect((await onSite()).lastSeenAt).toBe(heardAt)
    // The next of them, half a minute after the first and a moment early, is
    await vi.advanceTimersByTimeAsync(ALIVE.everyMs - 4_000 - 500)
    await report()
    expect((await onSite()).lastSeenAt).toBe(heardAt + ALIVE.everyMs - 500)
    // So a machine that goes on saying so is never quiet for as long as the site takes to call it off
    expect(ALIVE.onlineMs).toBeGreaterThanOrEqual(3 * ALIVE.everyMs)
    // Asked to stop, its connector says so: the machine is off from then, and its pages wait for it
    await m.as.mutation(api.machines.stopping, {})
    expect(await onSite()).toMatchObject({ off: true, lastSeenAt: heardAt + ALIVE.everyMs - 500 })
    expect((await page()).machineSeenAt).toBeNull()
    // The connector that starts next reports at once, however soon after the last, and the machine is there again
    await vi.advanceTimersByTimeAsync(2000)
    await report()
    expect(await onSite()).toMatchObject({ off: false })
    expect((await page()).machineSeenAt).toBe(heardAt + ALIVE.everyMs + 1500)
    // It is the machine's own to say: a browser cannot say it of one
    expect(await code(alice.browser.mutation(api.machines.stopping, {}))).toBe('forbidden')
  })

  test('a machine can make the same choice for itself, and for no other machine', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const laptop = await machineOf(t, 'alice', 'laptop')
    const server = await machineOf(t, 'alice', 'server')
    await laptop.as.mutation(api.machines.choose, { harnesses: ['codex', 'codex', 'made-up'] })
    expect((await laptop.as.query(api.machines.me, {})).wanted).toEqual(['codex'])
    expect((await server.as.query(api.machines.me, {})).wanted).toEqual([])
    expect(await code(alice.browser.mutation(api.machines.choose, { harnesses: [] }))).toBe('forbidden')
  })

  test('a machine that gives up its own access is nobody from then on, and its key gets no more tokens', async () => {
    const t = backend()
    await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    await m.as.mutation(api.machines.leave, {})
    expect(await code(m.as.query(api.machines.me, {}))).toBe('unauthenticated')
    expect(await t.query(internal.bridge.machine, { id: m.id })).toMatchObject({ revoked: true })
  })
})

describe('whether a turn of a page’s conversation is running, as its machine says', () => {
  const turns = (t: T) => t.run((ctx) => ctx.db.query('turns').collect())

  test('a turn said to be running and then to have ended is told to the page of that conversation, with the backend’s own times, in one record', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    await publish(m, 'plan', { session: SESSION })
    await publish(m, 'other', { session: { harness: 'claude-code', id: 'sess-2' } })
    await publish(m, 'nobodys')
    const turn = async (slug: string) => (await alice.browser.query(api.artifacts.get, { slug })).turn
    // Nothing has been said of any conversation
    expect([await turn('plan'), await turn('other'), await turn('nobodys')]).toEqual([null, null, null])
    const began = Date.now()
    await m.as.mutation(api.turns.say, { for: SESSION, running: true })
    expect(await turn('plan')).toEqual({ since: began, endedAt: null })
    // Of that conversation alone: a page of another, and one that belongs to none, are told nothing
    expect([await turn('other'), await turn('nobodys')]).toEqual([null, null])
    // Said again while it runs, it has been running since it was first said
    await vi.advanceTimersByTimeAsync(5000)
    await m.as.mutation(api.turns.say, { for: SESSION, running: true })
    expect(await turn('plan')).toEqual({ since: began, endedAt: null })
    await vi.advanceTimersByTimeAsync(20_000)
    await m.as.mutation(api.turns.say, { for: SESSION, running: false })
    expect(await turn('plan')).toEqual({ since: began, endedAt: began + 25_000 })
    // And said again to have ended, it ended when it was first said to
    await vi.advanceTimersByTimeAsync(1000)
    await m.as.mutation(api.turns.say, { for: SESSION, running: false })
    expect(await turn('plan')).toEqual({ since: began, endedAt: began + 25_000 })
    // The next turn is written in the place of the last: one record for the conversation, however many turns it has
    await m.as.mutation(api.turns.say, { for: SESSION, running: true })
    expect(await turn('plan')).toEqual({ since: began + 26_000, endedAt: null })
    expect((await turns(t)).map((row) => [row.harness, row.sessionId, row.since, row.endedAt])).toEqual([['claude-code', 'sess-1', began + 26_000, undefined]])
    // A screen that shows the page is told as the owner's browser is
    const screen = await paired(t, 'alice', 'screen', 'alice-screen-key-001')
    expect((await screen.browser.query(api.artifacts.get, { slug: 'plan' })).turn).toEqual({ since: began + 26_000, endedAt: null })
  })

  test('the list of pages says the same of each page’s turn as the page does, with when its machine was heard from, so that a card can say its agent is at work', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    await publish(m, 'plan', { session: SESSION })
    await publish(m, 'second', { session: SESSION })
    await publish(m, 'other', { session: { harness: 'claude-code', id: 'sess-2' } })
    await publish(m, 'nobodys')
    const work = async () => Object.fromEntries((await alice.browser.query(api.artifacts.list, {})).map((p) => [p.slug, p.work]))
    expect(Object.values(await work()).map((w) => w.turn)).toEqual([null, null, null, null])
    const began = Date.now()
    await m.as.mutation(api.turns.say, { for: SESSION, running: true })
    const running = await work()
    // Every page of that conversation, and of no other
    expect([running.plan?.turn, running.second?.turn, running.other?.turn, running.nobodys?.turn]).toEqual([
      { since: began, endedAt: null },
      { since: began, endedAt: null },
      null,
      null,
    ])
    expect(running.plan).toEqual(
      (({ turn, machineSeenAt, stoppedAt }) => ({ turn, machineSeenAt, stoppedAt }))(await alice.browser.query(api.artifacts.get, { slug: 'plan' })),
    )
    await vi.advanceTimersByTimeAsync(4000)
    await m.as.mutation(api.turns.say, { for: SESSION, running: false })
    expect((await work()).plan?.turn).toEqual({ since: began, endedAt: began + 4000 })
    // With no turn running a sign of life of the machine changes nothing in the list, which is not sent again for it
    const rests = await alice.browser.query(api.artifacts.list, {})
    expect(rests.map((p) => p.work.machineSeenAt)).toEqual([null, null, null, null])
    const report = () => m.as.mutation(api.machines.report, { connectorVersion: '0.1.0', harnesses: [] })
    await vi.advanceTimersByTimeAsync(ALIVE.everyMs)
    await report()
    expect(await alice.browser.query(api.artifacts.list, {})).toEqual(rests)
    // While one runs it says of the agent whether its machine is there still
    await m.as.mutation(api.turns.say, { for: SESSION, running: true })
    await vi.advanceTimersByTimeAsync(ALIVE.everyMs)
    await report()
    const seen = await work()
    expect([seen.plan?.machineSeenAt, seen.second?.machineSeenAt, seen.other?.machineSeenAt]).toEqual([Date.now(), Date.now(), null])
    // What its agent said above a page is told with when, since that is no change to the page
    expect((await alice.browser.query(api.artifacts.list, {})).find((p) => p.slug === 'plan')?.saidAt).toBeNull()
  })

  test('a turn said to have ended that was never said to be running is nothing to keep', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    await publish(m, 'plan', { session: SESSION })
    await m.as.mutation(api.turns.say, { for: SESSION, running: false })
    expect(await turns(t)).toEqual([])
    expect((await alice.browser.query(api.artifacts.get, { slug: 'plan' })).turn).toBeNull()
  })

  test('a turn its machine never said was running, said to have ended, is kept as one that began and ended at that moment, also in the place of an earlier one', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    await publish(m, 'plan', { session: SESSION })
    const turn = async () => (await alice.browser.query(api.artifacts.get, { slug: 'plan' })).turn
    const first = Date.now()
    await m.as.mutation(api.turns.say, { for: SESSION, running: false, untold: true })
    expect(await turn()).toEqual({ since: first, endedAt: first })
    vi.advanceTimersByTime(9_000)
    await m.as.mutation(api.turns.say, { for: SESSION, running: false, untold: true })
    expect(await turns(t)).toHaveLength(1)
    expect(await turn()).toEqual({ since: first + 9_000, endedAt: first + 9_000 })
    // One that is running when that is said has ended, and began when it was said to
    vi.advanceTimersByTime(1_000)
    await m.as.mutation(api.turns.say, { for: SESSION, running: true })
    vi.advanceTimersByTime(4_000)
    await m.as.mutation(api.turns.say, { for: SESSION, running: false, untold: true })
    expect(await turn()).toEqual({ since: first + 10_000, endedAt: first + 14_000 })
  })

  test('forgetting a machine’s turns a step at a time never takes away what the machine said after it asked for that', async () => {
    const t = backend()
    await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const of = (n: number) => ({ harness: 'claude-code', id: `sess-${n}` })
    for (let n = 0; n < 3; n++) {
      vi.advanceTimersByTime(1_000)
      await m.as.mutation(api.turns.say, { for: of(n), running: true })
    }
    const asked = Date.now()
    vi.advanceTimersByTime(1_000)
    await m.as.mutation(api.turns.say, { for: of(9), running: true })
    // A later step of what was asked then, which runs after the machine has said this
    await t.mutation(internal.turns.forget, { machineId: m.id as never, before: asked })
    expect((await turns(t)).map((row) => row.sessionId)).toEqual(['sess-9'])
  })

  test('a machine has room for so many records and no more: one past that takes the place of the turn that ended longest ago, and of the one running longest where none has ended', async () => {
    const t = backend()
    await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const other = await machineOf(t, 'alice', 'desktop')
    const of = (n: number) => ({ harness: 'claude-code', id: `sess-${n}` })
    await other.as.mutation(api.turns.say, { for: of(0), running: true })
    for (let n = 0; n < TURNS_MOST; n++) {
      vi.advanceTimersByTime(1_000)
      await m.as.mutation(api.turns.say, { for: of(n), running: true })
    }
    // The fifth ended, and the rest run on
    vi.advanceTimersByTime(1_000)
    await m.as.mutation(api.turns.say, { for: of(4), running: false })
    const mine = async () => (await turns(t)).filter((row) => row.machineId === m.id).map((row) => row.sessionId)
    expect(await mine()).toHaveLength(TURNS_MOST)
    vi.advanceTimersByTime(1_000)
    await m.as.mutation(api.turns.say, { for: of(TURNS_MOST), running: true })
    expect(await mine()).toHaveLength(TURNS_MOST)
    expect(await mine()).not.toContain('sess-4')
    vi.advanceTimersByTime(1_000)
    await m.as.mutation(api.turns.say, { for: of(TURNS_MOST + 1), running: true })
    expect(await mine()).toHaveLength(TURNS_MOST)
    expect(await mine()).not.toContain('sess-0')
    expect(await mine()).toContain(`sess-${TURNS_MOST + 1}`)
    // Another machine's records are none of this one's to make room with
    expect((await turns(t)).filter((row) => row.machineId !== m.id)).toHaveLength(1)
  })

  test('only a machine says it, and only of its own conversations: a browser is refused, and another person’s machine and another machine of the person’s change nothing', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    await person(t, 'bob')
    const m = await machineOf(t, 'alice')
    const desktop = await machineOf(t, 'alice', 'desktop')
    const bobs = await machineOf(t, 'bob')
    await publish(m, 'plan', { session: SESSION })
    const turn = async () => (await alice.browser.query(api.artifacts.get, { slug: 'plan' })).turn
    expect(await code(alice.browser.mutation(api.turns.say, { for: SESSION, running: true }))).toBe('forbidden')
    expect(await code(t.mutation(api.turns.say, { for: SESSION, running: true }))).toBe('unauthenticated')
    // A conversation of the same name on another machine is another conversation
    await bobs.as.mutation(api.turns.say, { for: SESSION, running: true })
    await desktop.as.mutation(api.turns.say, { for: SESSION, running: true })
    expect(await turn()).toBeNull()
    const began = Date.now()
    await m.as.mutation(api.turns.say, { for: SESSION, running: true })
    // And neither of them ends the turn the page's own machine spoke of
    await vi.advanceTimersByTimeAsync(1000)
    await bobs.as.mutation(api.turns.say, { for: SESSION, running: false })
    await desktop.as.mutation(api.turns.say, { for: SESSION, running: false })
    await desktop.as.mutation(api.turns.say, {})
    expect(await turn()).toEqual({ since: began, endedAt: null })
    // What is kept is no longer than a conversation's name may be
    await m.as.mutation(api.turns.say, { for: { harness: 'h'.repeat(100), id: 's'.repeat(500) }, running: true })
    expect((await turns(t)).map((row) => [row.harness.length, row.sessionId.length]).sort()).toContainEqual([40, 200])
  })

  test('a turn that is not known any more is told to nobody: one conversation’s, or all of a machine’s when its connector starts', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const desktop = await machineOf(t, 'alice', 'desktop')
    const other = { harness: 'codex', id: 'sess-2' }
    await publish(m, 'plan', { session: SESSION })
    await publish(m, 'other', { session: other })
    await publish(desktop, 'elsewhere', { session: SESSION })
    const turn = async (slug: string) => (await alice.browser.query(api.artifacts.get, { slug })).turn
    for (const s of [SESSION, other]) await m.as.mutation(api.turns.say, { for: s, running: true })
    await desktop.as.mutation(api.turns.say, { for: SESSION, running: true })
    // Its add-on went quiet in the middle of the turn: nothing is known of that one conversation
    await m.as.mutation(api.turns.say, { for: SESSION })
    expect([await turn('plan'), (await turn('other'))?.endedAt, (await turn('elsewhere'))?.endedAt]).toEqual([null, null, null])
    // The machine's connector starts, and knows of none of its turns. Another machine's are as they were.
    // Those it said were running are kept as cut off then, for their workspaces, and are nothing to a page
    await m.as.mutation(api.turns.say, { for: SESSION, running: true })
    await m.as.mutation(api.turns.say, {})
    expect([await turn('plan'), await turn('other'), (await turn('elsewhere'))?.endedAt]).toEqual([null, null, null])
    const left = await turns(t)
    expect(left.filter((row) => row.machineId === desktop.id)).toHaveLength(1)
    expect(left.filter((row) => row.machineId !== desktop.id).every((row) => row.cut === true && row.endedAt !== undefined)).toBe(true)
  })

  test('a machine that is revoked takes what it said with it, and so does one that gives up its own access', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const desktop = await machineOf(t, 'alice', 'desktop')
    const server = await machineOf(t, 'alice', 'server')
    await publish(m, 'plan', { session: SESSION })
    await publish(server, 'served', { session: SESSION })
    for (const machine of [m, desktop, server]) await machine.as.mutation(api.turns.say, { for: SESSION, running: true })
    // And more of them than one step removes
    await t.run(async (ctx) => {
      for (let n = 0; n < 450; n++)
        await ctx.db.insert('turns', { userId: alice.user as Id<'users'>, machineId: m.id, harness: 'codex', sessionId: `s-${n}`, since: 1, endedAt: 2 })
    })
    await alice.browser.mutation(api.machines.revoke, { machineId: m.id as never })
    await desktop.as.mutation(api.machines.leave, {})
    await settle(t)
    expect((await turns(t)).map((row) => row.machineId)).toEqual([server.id])
    expect((await alice.browser.query(api.artifacts.get, { slug: 'plan' })).turn).toBeNull()
    expect((await alice.browser.query(api.artifacts.get, { slug: 'served' })).turn).toMatchObject({ endedAt: null })
  })

  test('a turn that ended is kept for as long as what was handed to its conversation is, and one that is running is kept', async () => {
    const t = backend()
    await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    await m.as.mutation(api.turns.say, { for: SESSION, running: true })
    await m.as.mutation(api.turns.say, { for: { harness: 'codex', id: 'sess-2' }, running: true })
    await m.as.mutation(api.turns.say, { for: SESSION, running: false })
    await vi.advanceTimersByTimeAsync(7 * 86_400_000 - 60_000)
    await t.mutation(internal.retention.sweepRecords, {})
    expect((await turns(t)).length).toBe(2)
    await vi.advanceTimersByTimeAsync(120_000)
    await t.mutation(internal.retention.sweepRecords, {})
    expect((await turns(t)).map((row) => row.sessionId)).toEqual(['sess-2'])
  })

  test('a machine is held to a pace in saying it, and what the person downloads holds none of it', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    await publish(m, 'plan', { session: SESSION })
    const said: string[] = []
    for (let n = 0; n < 241; n++) said.push(await code(m.as.mutation(api.turns.say, { for: SESSION, running: n % 2 === 0 })))
    dropWhatAFailedCallScheduled()
    expect([said.slice(0, 240).every((c) => c === 'ok'), said[240]]).toEqual([true, 'rate_limited'])
    // The download has the machine by its name and its dates, and its pages and what was done on them
    const start = await alice.browser.mutation(api.account.exportStart, {})
    const held = [
      start,
      await alice.browser.query(api.account.exportMachines, { owner: alice.user, cursor: null }),
      await alice.browser.query(api.account.exportPage, { artifactId: start.pages[0]! }),
      await alice.browser.query(api.account.exportActions, { artifactId: start.pages[0]!, cursor: null }),
    ]
    expect((await turns(t)).length).toBe(1)
    expect(JSON.stringify(held)).not.toMatch(/since|endedAt|sess-1/)
  })
})

describe('notifications', () => {
  test('a button needs a page, and pressing it is one ordinary click however often it is pressed', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    await publish(m, 'plan', { session: SESSION })
    expect(await code(m.as.mutation(api.notifications.send, { text: 'Deploy?', buttons: [{ label: 'Yes', action: 'yes' }] }))).toBe('invalid')
    const { id } = await m.as.mutation(api.notifications.send, {
      text: 'Deploy?',
      slug: 'plan',
      buttons: [
        { label: 'Yes', action: 'yes' },
        { label: 'No', action: 'no' },
      ],
    })
    expect((await alice.browser.query(api.notifications.list, { key: displayKey('alice') }))[0]).toMatchObject({ text: 'Deploy?', slug: 'plan', seen: false })
    expect(await code(alice.browser.mutation(api.notifications.answer, { id, action: 'maybe', displayKey: displayKey('alice') }))).toBe('invalid')
    const first = await alice.browser.mutation(api.notifications.answer, { id, action: 'yes', displayKey: displayKey('alice') })
    const second = await alice.browser.mutation(api.notifications.answer, { id, action: 'no', displayKey: displayKey('alice') })
    expect(first.actionId).toBeTruthy()
    expect(second.actionId).toBeNull()
    expect((await inbox(m)).map((c) => [c.name, c.attended])).toEqual([['yes', true]])
  })

  test('a notification is not sent with a button named as what a person types above a page is, which pressing it could never send', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    await publish(m, 'plan', { session: SESSION })
    const send = (action: string) => code(m.as.mutation(api.notifications.send, { text: 'Reply?', slug: 'plan', buttons: [{ label: 'Reply', action }] }))
    expect(await send('it:message')).toBe('invalid')
    expect(await alice.browser.query(api.notifications.list, { key: displayKey('alice') })).toEqual([])
    expect(await t.run((ctx) => ctx.db.query('notifications').collect())).toEqual([])
    // A name that only begins as that one does is a page's own
    expect(await send('it:message.read')).toBe('ok')
  })

  test('opening or clearing the tray on one display leaves alone what is addressed to another', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const phoneKey = 'alice-phone-key-0001'
    const phone = await alice.browser.mutation(api.displays.register, { key: phoneKey, userAgent: 'iPhone Safari/605' })
    await alice.browser.mutation(api.displays.rename, { displayId: phone.id, name: 'Phone' })
    const forPhone = await m.as.mutation(api.notifications.send, { text: 'for the phone', display: 'phone' })
    const forAll = await m.as.mutation(api.notifications.send, { text: 'for everyone' })
    const unseenByAnyone = await m.as.mutation(api.notifications.send, { text: 'not shown yet' })
    const laptop = { key: displayKey('alice') }
    // The laptop's tray says what it was showing. Even if it names the phone's, only its own are marked.
    await alice.browser.mutation(api.notifications.seen, { ...laptop, ids: [forAll.id, forPhone.id] })
    await alice.browser.mutation(api.notifications.dismiss, { ...laptop, ids: [forAll.id, forPhone.id] })
    expect(await code(alice.browser.mutation(api.notifications.dismiss, { ...laptop, ids: [forPhone.id] }))).toBe('not_found')
    // What the tray had not shown is untouched
    expect(await alice.browser.query(api.notifications.list, laptop)).toMatchObject([{ id: unseenByAnyone.id, seen: false }])
    await alice.browser.mutation(api.notifications.dismiss, { ...laptop, ids: [unseenByAnyone.id] })
    expect(await alice.browser.query(api.notifications.list, { key: phoneKey })).toMatchObject([{ text: 'for the phone', seen: false }])
  })

  test('only a real push service is accepted as a subscription', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const sub = (endpoint: string) => code(alice.browser.mutation(api.push.subscribe, { key: displayKey('alice'), endpoint, p256dh: 'p', auth: 'a' }))
    for (const bad of [
      'http://fcm.googleapis.com/fcm/send/x',
      'https://push.example/x',
      'https://fcm.googleapis.com.evil.example/x',
      'https://fcm.googleapis.com:8443/x',
      'https://user@fcm.googleapis.com/x',
      'https://169.254.169.254/latest/meta-data',
      'https://localhost/x',
      'not a url',
    ])
      expect(await sub(bad)).toBe('invalid')
    for (const good of [
      PUSH('x'),
      'https://updates.push.services.mozilla.com/wpush/v2/x',
      'https://web.push.apple.com/x',
      'https://wns2-by3p.notify.windows.com/w/?token=x',
    ])
      expect(await sub(good)).toBe('ok')
  })

  test('a display that is not open is pushed to, once, and a dead subscription is forgotten', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const second = await alice.browser.mutation(api.displays.register, { key: 'alice-phone-key-0001', userAgent: 'iPhone Safari/605' })
    await alice.browser.mutation(api.push.subscribe, { key: displayKey('alice'), endpoint: PUSH('alive'), p256dh: 'p', auth: 'a' })
    await alice.browser.mutation(api.push.subscribe, { key: 'alice-phone-key-0001', endpoint: PUSH('gone'), p256dh: 'p', auth: 'a' })
    await vi.advanceTimersByTimeAsync(200_000)
    const later = await m.as.mutation(api.notifications.send, { text: 'later', everywhere: true })
    expect(await t.action(internal.push.deliver, { notificationId: later.id })).toBe(1)
    // The second look, a few minutes on, does not push it a second time
    expect(await t.action(internal.push.deliver, { notificationId: later.id })).toBe(0)
    const displays = await alice.browser.query(api.displays.list, {})
    expect(displays.find((d) => d.id === second.id)?.push).toBe(false)
    expect(displays.find((d) => d.id === alice.display.id)?.push).toBe(true)
  })

  test('a push is asked of the service on this machine, with a token made for sending that one message and for nothing else', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    await publish(m, 'plan')
    await alice.browser.mutation(api.push.subscribe, { key: displayKey('alice'), endpoint: PUSH('alive'), p256dh: 'the-p256dh', auth: 'the-auth' })
    await vi.advanceTimersByTimeAsync(200_000)
    const about = await m.as.mutation(api.notifications.send, { text: 'x'.repeat(400), slug: 'plan' })
    const general = await m.as.mutation(api.notifications.send, { text: 'about no page in particular' })
    expect(await t.action(internal.push.deliver, { notificationId: about.id })).toBe(1)
    expect(await t.action(internal.push.deliver, { notificationId: general.id })).toBe(1)
    const [first, second] = sender.asked
    expect(first).toMatchObject({ subscription: { endpoint: PUSH('alive'), p256dh: 'the-p256dh', auth: 'the-auth' }, ttl: 3600 })
    // What the display is sent is what it is from, a line of text and where to go, as a path: it opens that at whatever address it reaches the site by
    expect(JSON.parse(first!.payload)).toEqual({ title: 'Title of plan', body: 'x'.repeat(180), url: '/p/plan', id: about.id })
    expect(JSON.parse(second!.payload)).toMatchObject({ title: 'It', body: 'about no page in particular', url: '/' })
    const jwks = createLocalJWKSet(await (await t.fetch('/.well-known/jwks.json')).json())
    const { payload } = await jwtVerify(first!.token, jwks, { issuer: SITE, audience: 'it-push' })
    const digest = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(first!.body))).toString('hex')
    expect(payload).toMatchObject({ sub: 'send', h: digest })
    expect(payload.exp! - payload.iat!).toBe(60)
    await expect(jwtVerify(first!.token, jwks, { issuer: SITE, audience: 'it-control' })).rejects.toThrow()
  })

  test('the key a browser subscribes with is the one the service sends with, and is only asked for on behalf of a paired browser', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    expect(await code(t.action(api.push.publicKey, {}))).toBe('unauthenticated')
    expect(sender.keyAsked).toHaveLength(0)
    expect(await alice.browser.action(api.push.publicKey, {})).toBe('the-key-a-browser-subscribes-with')
    const jwks = createLocalJWKSet(await (await t.fetch('/.well-known/jwks.json')).json())
    const { payload } = await jwtVerify(sender.keyAsked[0]!, jwks, { issuer: SITE, audience: 'it-push' })
    expect([payload.sub, payload.exp! - payload.iat!]).toEqual(['key', 60])
    // The service does not answer: the browser is told to try again, and is given nothing in a key's place
    sender.down = true
    expect(await code(alice.browser.action(api.push.publicKey, {}))).toBe('unavailable')
    sender.down = false
    // Ten a minute, and no more
    const results = []
    for (let i = 0; i < 10; i++) results.push(await code(alice.browser.action(api.push.publicKey, {})))
    expect([results.filter((r) => r === 'ok').length, results.at(-1)]).toEqual([8, 'rate_limited'])
  })

  test('a subscription is forgotten when the push service says it is gone or was made for another key, and never because the sending failed', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    await alice.browser.mutation(api.push.subscribe, { key: displayKey('alice'), endpoint: PUSH('alive'), p256dh: 'p', auth: 'a' })
    await vi.advanceTimersByTimeAsync(200_000)
    const n = await m.as.mutation(api.notifications.send, { text: 'hello' })
    const subscribed = async () => (await alice.browser.query(api.displays.list, {}))[0]!.push
    // The service cannot be asked, and then the push service is in trouble: nothing was sent, and the subscription stays
    sender.down = true
    expect(await t.action(internal.push.deliver, { notificationId: n.id })).toBe(0)
    sender.down = false
    sender.answers = () => 503
    expect(await t.action(internal.push.deliver, { notificationId: n.id })).toBe(0)
    expect(await subscribed()).toBe(true)
    // It was not counted as pushed either, so the next look sends it
    sender.answers = () => undefined
    expect(await t.action(internal.push.deliver, { notificationId: n.id })).toBe(1)
    // The push service says the subscription was made for another key: it is no use any more
    const next = await m.as.mutation(api.notifications.send, { text: 'again' })
    sender.answers = () => 403
    expect(await t.action(internal.push.deliver, { notificationId: next.id })).toBe(0)
    expect(await subscribed()).toBe(false)
  })

  test('a display that was open a moment ago and has since closed is pushed to on the second look, unless someone saw it', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    await alice.browser.mutation(api.push.subscribe, { key: displayKey('alice'), endpoint: PUSH('alive'), p256dh: 'p', auth: 'a' })
    await m.as.mutation(api.notifications.send, { text: 'nobody saw this' })
    await t.finishInProgressScheduledFunctions()
    // The display said it was open a moment ago, so nothing is pushed yet
    expect(sender.asked).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(181_000)
    await t.finishInProgressScheduledFunctions()
    expect(sender.asked).toHaveLength(1)
    expect(sender.asked[0]!.payload).toContain('nobody saw this')
    // Had it been seen in the tray meanwhile, nothing is pushed
    await alice.browser.mutation(api.displays.heartbeat, { key: displayKey('alice') })
    await m.as.mutation(api.notifications.send, { text: 'seen in time' })
    const shown = await alice.browser.query(api.notifications.list, { key: displayKey('alice') })
    await alice.browser.mutation(api.notifications.seen, { key: displayKey('alice'), ids: shown.map((n) => n.id) })
    await vi.advanceTimersByTimeAsync(181_000)
    await t.finishInProgressScheduledFunctions()
    expect(sender.asked).toHaveLength(1)
  })

  test('signing out stops pushes to that browser, and a browser’s subscription belongs to one display at a time', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const bob = await person(t, 'bob')
    await alice.browser.mutation(api.push.subscribe, { key: displayKey('alice'), endpoint: PUSH('shared-browser'), p256dh: 'p', auth: 'a' })
    // The same browser is paired for Bob, who turns notifications on: it stops being Alice's
    await bob.browser.mutation(api.push.subscribe, { key: displayKey('bob'), endpoint: PUSH('shared-browser'), p256dh: 'p', auth: 'a' })
    expect((await alice.browser.query(api.displays.list, {}))[0]!.push).toBe(false)
    expect((await bob.browser.query(api.displays.list, {}))[0]!.push).toBe(true)
    await bob.browser.mutation(api.displays.signOut, { key: displayKey('bob') })
    expect((await bob.browser.query(api.displays.list, {}))[0]!.push).toBe(false)
  })
})

describe('leaving', () => {
  test('an export includes every retained deletion receipt, with cleanup timestamps, only for its owner', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const bob = await person(t, 'bob')
    const screen = await paired(t, 'alice', 'screen', 'export-screen-key-001')
    const m = await machineOf(t, 'alice')
    const p = await publish(m, 'plan')
    const { job } = await m.as.mutation(api.artifacts.remove, { slug: 'plan' })
    const start = await alice.browser.mutation(api.account.exportStart, {})
    expect(start.pages).toEqual([])
    const original = (await t.run((ctx) => ctx.db.get(job)))!
    await t.run(async (ctx) => {
      for (let i = 0; i < 230; i++) {
        await ctx.db.insert('deletions', {
          userId: alice.user,
          artifactId: p.artifactId,
          slug: `gone-${i}`,
          title: `Gone ${i}`,
          requestedAt: 1000 + i,
          attempts: i % 3,
          ...(i % 3 === 1 ? { failedAt: 2000 + i, nextAt: 3000 + i } : {}),
          ...(i % 3 === 2 ? { contentAt: 2000 + i, recordsAt: 3000 + i, completedAt: 3000 + i } : {}),
        })
      }
      await ctx.db.insert('deletions', { userId: bob.user, artifactId: p.artifactId, slug: 'private', title: 'Another person', requestedAt: 1000, attempts: 0 })
    })
    const all = []
    let cursor: string | null = null
    for (let i = 0; i < 10; i++) {
      const batch: FunctionReturnType<typeof api.account.exportDeletions> = await alice.browser.query(api.account.exportDeletions, {
        owner: start.owner,
        cursor,
      })
      all.push(...batch.deletions)
      if (batch.next === null) break
      cursor = batch.next
    }
    expect(all).toHaveLength(231)
    expect(all[0]).toEqual({
      job,
      artifactId: p.artifactId,
      slug: 'plan',
      title: original.title,
      requestedAt: original.requestedAt,
      state: 'pending',
      attempts: 0,
      contentAt: null,
      recordsAt: null,
      completedAt: null,
      failedAt: null,
      nextAt: null,
    })
    expect(all.find((d) => d.slug === 'gone-1')).toMatchObject({ state: 'retrying', failedAt: 2001, nextAt: 3001 })
    expect(all.find((d) => d.slug === 'gone-2')).toMatchObject({ state: 'completed', contentAt: 2002, recordsAt: 3002, completedAt: 3002 })
    expect(all.some((d) => d.slug === 'private')).toBe(false)
    expect(await code(bob.browser.query(api.account.exportDeletions, { owner: start.owner, cursor: null }))).toBe('not_found')
    expect(await code(screen.browser.query(api.account.exportDeletions, { owner: start.owner, cursor: null }))).toBe('forbidden')
    expect(await code(m.as.query(api.account.exportDeletions, { owner: start.owner, cursor: null }))).toBe('forbidden')
  })

  test("an export holds the person's pages, state and history in pieces, and is rate limited", async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const p = await publish(m, 'plan', { state: '{"status":"draft"}', session: SESSION })
    await t.run(async (ctx) => {
      const a = (await ctx.db.get(p.artifactId))!
      for (let i = 0; i < 230; i++)
        await ctx.db.insert('actions', {
          userId: a.userId,
          title: a.title,
          artifactId: a._id,
          clientActionId: `c-${String(i).padStart(5, '0')}`,
          name: 'press',
          payload: '{}',
          contentVersion: 1,
          createdAt: 1000 + i,
          delivery: 'handed_off',
        })
    })
    const start = await alice.browser.mutation(api.account.exportStart, {})
    expect(start.pages).toEqual([p.artifactId])
    expect(JSON.stringify(start)).not.toContain('publicKey')
    // Attempts that were begun and never finished do not push the published version out of the export
    for (let i = 0; i < 20; i++) {
      await m.as.action(api.publish.begin, { slug: 'plan', title: 'unfinished', files: page })
      await vi.advanceTimersByTimeAsync(2500)
    }
    expect((await alice.browser.query(api.account.exportPage, { artifactId: p.artifactId })).versions.map((x) => [x.n, x.status])).toEqual([[1, 'live']])
    expect(await alice.browser.query(api.account.exportPage, { artifactId: p.artifactId })).toMatchObject({
      slug: 'plan',
      state: '{"status":"draft"}',
      versions: [{ n: 1, status: 'live' }],
    })
    // Every action, however many, a batch at a time
    let cursor: string | null = null
    let total = 0
    for (let i = 0; i < 10; i++) {
      const batch: { actions: unknown[]; next: string | null } = await alice.browser.query(api.account.exportActions, { artifactId: p.artifactId, cursor })
      total += batch.actions.length
      if (batch.next === null) break
      cursor = batch.next
    }
    expect(total).toBe(230)
    // Two a minute, and no more
    await alice.browser.mutation(api.account.exportStart, {})
    await alice.browser.mutation(api.account.exportStart, {})
    expect(await code(alice.browser.mutation(api.account.exportStart, {}))).toBe('rate_limited')
  })

  test('erasing everything ends access at once and removes every record, bytes included, the person’s own record last', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const bob = await person(t, 'bob')
    const m = await machineOf(t, 'alice')
    const bm = await machineOf(t, 'bob')
    const p = await publish(m, 'plan', { state: '{"a":1}' })
    await m.as.action(api.publish.begin, { slug: 'plan', title: 'never finished', files: page })
    await publish(bm, 'bobs')
    await alice.browser.mutation(api.actions.submit, { artifactId: p.artifactId, displayKey: displayKey('alice'), envelope: envelope('click-0001') })
    await m.as.mutation(api.notifications.send, { text: 'hi' })
    await alice.browser.mutation(api.displays.register, { key: 'alice-second-key-001', userAgent: 'x' })
    await paired(t, 'alice', 'screen', 'alice-screen-key-001')
    const invited = await m.as.mutation(api.sessions.inviteOwner, {})
    await alice.browser.mutation(api.sessions.inviteScreen, {})
    const count = () =>
      t.run(async (ctx) => {
        const out: Record<string, number> = {}
        const tables = ['users', 'displays', 'machines', 'sessions', 'invites', 'artifacts', 'versions', 'states', 'actions', 'notifications', 'contentJobs']
        for (const table of tables as 'users'[]) out[table] = (await ctx.db.query(table).collect()).length
        return out
      })
    // The content service is unreachable when the files are to be deleted: the person's record waits for it
    content.failNext = 50
    await alice.browser.mutation(api.account.requestDeletion, { confirm: 'erase everything', user: alice.user })
    expect([await alive(alice.browser), await alive(m.as)]).toEqual([false, false])
    // And nothing new is let in for it while it is going: no machine, and no browser with a code made before
    expect(await t.mutation(internal.bridge.enroll, { subject: subjectOf('alice'), name: 'late', publicKey: KEY })).toEqual({ error: 'deleted' })
    expect((await redeem(t, invited.code)).status).toBe(401)
    await t.finishInProgressScheduledFunctions()
    await vi.advanceTimersByTimeAsync(1000)
    await t.finishInProgressScheduledFunctions()
    expect((await count()).users).toBe(2)
    content.failNext = 0
    await settle(t)
    expect(await count()).toEqual({
      users: 1,
      displays: 1,
      machines: 1,
      sessions: 1,
      invites: 0,
      artifacts: 1,
      versions: 1,
      states: 0,
      actions: 0,
      notifications: 0,
      contentJobs: 0,
    })
    expect(content.calls.some((c) => c.op === 'delete' && /^u\/[^/]+\/$/.test(c.body.prefix))).toBe(true)
    expect(content.calls.filter((c) => c.op === 'revoke').some((c) => c.body.epoch >= 1_000_000)).toBe(true)
    expect((await bob.browser.query(api.artifacts.list, {})).map((a) => a.slug)).toEqual(['bobs'])
  })

  test('once everything is erased, no record in any table names the person, a browser, a machine, a display or a page of theirs', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const bob = await person(t, 'bob')
    const m = await machineOf(t, 'alice')
    const bm = await machineOf(t, 'bob')
    const p = await publish(m, 'plan', { state: '{"a":1}' })
    await publish(bm, 'bobs')
    const screen = await paired(t, 'alice', 'screen', 'alice-screen-key-001')
    // A showing, a click, what a page keeps for itself, a notification, a code, and a proof a machine has used
    const showing = await alice.browser.mutation(api.mounts.create, { artifactId: p.artifactId, displayKey: displayKey('alice') })
    await alice.browser.mutation(api.actions.submit, { artifactId: p.artifactId, displayKey: displayKey('alice'), envelope: envelope('click-0001') })
    await screen.browser.mutation(api.state.storeSet, { artifactId: p.artifactId, key: 'k', value: '1' })
    await m.as.mutation(api.notifications.send, { text: 'hi' })
    await alice.browser.mutation(api.sessions.inviteScreen, {})
    await t.mutation(internal.bridge.spend, { machineId: m.id, jti: 'a-proof-number-0001', issuedAt: Math.floor(Date.now() / 1000) })
    await t.mutation(internal.bridge.spend, { machineId: bm.id, jti: 'a-proof-number-0002', issuedAt: Math.floor(Date.now() / 1000) })
    // And a turn of a conversation that each machine said was running
    await m.as.mutation(api.turns.say, { for: SESSION, running: true })
    await bm.as.mutation(api.turns.say, { for: SESSION, running: true })
    // And a limit the person reached, which is written down by a job of the backend's
    await alice.browser.mutation(api.account.exportStart, {})
    await alice.browser.mutation(api.account.exportStart, {})
    // Everything of theirs that has an id
    const theirs = await t.run(async (ctx) => {
      const ids: string[] = [alice.user]
      for (const table of ['sessions', 'machines', 'displays', 'artifacts'] as const)
        for (const row of await ctx.db.query(table).collect()) if (row.userId === alice.user) ids.push(row._id)
      return ids
    })
    expect(theirs.length).toBe(7)
    const tables = Object.keys(schema.tables) as (keyof typeof schema.tables)[]
    /** For each table, how many of its records name one of those ids anywhere in them. */
    const naming = () =>
      t.run(async (ctx) => {
        const out: Record<string, number> = {}
        for (const table of tables) {
          const n = (await ctx.db.query(table).collect()).filter((row) => theirs.some((id) => JSON.stringify(row).includes(id))).length
          if (n) out[table] = n
        }
        return out
      })
    // Before: there is something of theirs in every table that holds anything of a person
    const before = await naming()
    for (const table of ['mounts', 'rateLimits', 'spentProofs', 'actions', 'states', 'notifications', 'invites', 'tallies'])
      expect([table, before[table] ?? 0]).toEqual([table, expect.any(Number)])
    expect([before.mounts, before.spentProofs, before.turns, (before.rateLimits ?? 0) > 3]).toEqual([1, 1, 1, true])
    await alice.browser.mutation(api.account.requestDeletion, { confirm: 'erase everything', user: alice.user })
    await settle(t)
    // After: nothing, in any table, though no hourly cleaning has run
    expect(await naming()).toEqual({})
    expect(await t.run((ctx) => ctx.db.get(alice.user as never))).toBeNull()
    // Nor was any job the backend ran started with the person's id, or with a browser's: the
    // backend program keeps what each job was started with for days after it has run
    const jobs = await t.run((ctx) => ctx.db.system.query('_scheduled_functions').collect())
    expect(jobs.map((j) => j.name)).toEqual(expect.arrayContaining(['retention:purgeErased', 'logs:limitReached', 'content:run']))
    const whose = [alice.user, alice.session, screen.session]
    expect(jobs.filter((j) => whose.some((id) => JSON.stringify(j.args).includes(id))).map((j) => j.name)).toEqual([])
    // Another person's are as they were: their showing would be, and their machine's proof is
    expect((await t.run((ctx) => ctx.db.query('spentProofs').collect())).map((x) => x.key)).toEqual([`${bm.id}:a-proof-number-0002`])
    expect((await t.run((ctx) => ctx.db.query('rateLimits').collect())).some((x) => x.who === bob.user)).toBe(true)
    expect((await t.run((ctx) => ctx.db.query('turns').collect())).map((x) => x.machineId)).toEqual([bm.id])
    expect(showing.mountId).toMatch(/^[0-9a-f]{32}$/)
  })

  test('a machine is kept until the last of the proofs it used has gone, however many there are', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    await person(t, 'bob')
    const m = await machineOf(t, 'alice')
    const bm = await machineOf(t, 'bob')
    // One spent as a machine spends it, and then as many more, kept the same way, as it takes several runs to remove
    const issuedAt = Math.floor(Date.now() / 1000)
    await t.mutation(internal.bridge.spend, { machineId: m.id, jti: 'a-proof-number-0000', issuedAt })
    await t.mutation(internal.bridge.spend, { machineId: bm.id, jti: 'a-proof-number-0000', issuedAt })
    await t.run(async (ctx) => {
      const [spent] = await ctx.db.query('spentProofs').collect()
      expect(spent!.key).toBe(`${m.id}:a-proof-number-0000`)
      for (let n = 1; n <= 450; n++)
        await ctx.db.insert('spentProofs', { key: `${m.id}:a-proof-number-${String(n).padStart(4, '0')}`, expiresAt: spent!.expiresAt })
    })
    await alice.browser.mutation(api.account.requestDeletion, { confirm: 'erase everything', user: alice.user })
    await settle(t)
    expect(await t.run((ctx) => ctx.db.get(m.id as never))).toBeNull()
    expect(await t.run((ctx) => ctx.db.get(alice.user as never))).toBeNull()
    // Every one of them went with the machine, and nobody else's did
    expect((await t.run((ctx) => ctx.db.query('spentProofs').collect())).map((x) => x.key)).toEqual([`${bm.id}:a-proof-number-0000`])
  })

  test('when the person’s own record goes, nothing still waiting to be asked of the content service names them', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const bob = await person(t, 'bob')
    const m = await machineOf(t, 'alice')
    const bm = await machineOf(t, 'bob')
    await publish(m, 'plan')
    await publish(m, 'gone')
    await publish(bm, 'bobs')
    // A page deleted a moment before, whose files are looked for again once an upload could no
    // more land, and a display whose signing out the content service has yet to hear of
    await m.as.mutation(api.artifacts.remove, { slug: 'gone' })
    await bm.as.mutation(api.artifacts.remove, { slug: 'bobs' })
    await runWhatIsDue(t)
    const waiting = async () => (await t.run((ctx) => ctx.db.query('contentJobs').collect())).map((j) => [j.op, j.body.includes(alice.user)])
    expect(await waiting()).toEqual([
      ['delete', true],
      ['delete', false],
    ])
    // And more signings out than one run lets go of, each put off as one is that the content service has not answered
    await t.run(async (ctx) => {
      const [job] = await ctx.db.query('contentJobs').collect()
      for (let n = 0; n < 250; n++) {
        const body = JSON.stringify({ userId: alice.user, displayId: alice.display.id, epoch: n + 2 })
        await ctx.db.insert('contentJobs', { op: 'revoke', body, attempts: 3, nextAt: Date.now() + 3_600_000, createdAt: Date.now(), userId: job!.userId })
      }
      expect(job!.userId).toBe(alice.user)
    })
    const before = content.calls.length
    await alice.browser.mutation(api.account.requestDeletion, { confirm: 'erase everything', user: alice.user })
    // Only what is due now is run, a millisecond at a time: the clock never reaches the moment anything was put off until
    for (let i = 0; i < 400 && (await t.run((ctx) => ctx.db.get(alice.user as never))); i++) {
      await vi.advanceTimersByTimeAsync(1)
      await t.finishInProgressScheduledFunctions()
    }
    expect(await t.run((ctx) => ctx.db.get(alice.user as never))).toBeNull()
    expect(content.calls.slice(before).some((c) => c.op === 'delete' && c.body.prefix === `u/${alice.user}/`)).toBe(true)
    // No table holds the person's id by then, and what waits for another person is as it was
    const naming = await t.run(async (ctx) => {
      const out: string[] = []
      for (const table of Object.keys(schema.tables) as (keyof typeof schema.tables)[])
        if ((await ctx.db.query(table).collect()).some((row) => JSON.stringify(row).includes(alice.user))) out.push(table)
      return out
    })
    expect(naming).toEqual([])
    expect(await waiting()).toEqual([['delete', false]])
    // And nothing more is asked of the content service for them, however long after
    const asked = content.calls.length
    await settle(t)
    expect(content.calls.slice(asked).filter((c) => JSON.stringify(c.body).includes(alice.user))).toEqual([])
    expect(await t.run((ctx) => ctx.db.query('contentJobs').collect())).toEqual([])
    void bob
  })

  test('what was counted under a page’s id goes with the last of what hung off the page, however the page came to be removed', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    /** The counts kept under an id, by the limit each is for. */
    const countedUnder = async (id: string) =>
      (await t.run((ctx) => ctx.db.query('rateLimits').collect())).filter((row) => row.who === id).map((row) => row.key.split(':')[0])
    // A page with a state it started with, a click and something it stored for itself: each is counted under the page's own id
    const removed = await publish(m, 'removed', { state: '{"a":1}' })
    await alice.browser.mutation(api.actions.submit, { artifactId: removed.artifactId, displayKey: displayKey('alice'), envelope: envelope('click-0001') })
    await alice.browser.mutation(api.state.storeSet, { artifactId: removed.artifactId, key: 'k', value: '1' })
    expect((await countedUnder(removed.artifactId)).sort()).toEqual(['stateKilobytesPage', 'storeKilobytesPage', 'storeSetPage', 'submitActionPage'])
    // And a first publish that is given up on, whose page record goes with it
    const abandoned = await m.as.action(api.publish.begin, { slug: 'abandoned', title: 'Never finished', files: page, state: '{"b":2}' })
    expect(await countedUnder(abandoned.artifactId)).toEqual(['stateKilobytesPage'])
    await m.as.mutation(api.artifacts.remove, { slug: 'removed' })
    await m.as.mutation(api.publish.abandon, { artifactId: abandoned.artifactId, version: abandoned.version })
    await runWhatIsDue(t)
    await runWhatIsDue(t)
    expect([await countedUnder(removed.artifactId), await countedUnder(abandoned.artifactId)]).toEqual([[], []])
    // So an erasing that follows finds nothing of either page to leave behind, though their records had gone before it began
    await alice.browser.mutation(api.account.requestDeletion, { confirm: 'erase everything', user: alice.user })
    await settle(t)
    const naming = await t.run(async (ctx) => {
      const out: string[] = []
      for (const table of Object.keys(schema.tables) as (keyof typeof schema.tables)[])
        for (const row of await ctx.db.query(table).collect())
          if ([removed.artifactId, abandoned.artifactId, alice.user].some((id) => JSON.stringify(row).includes(id))) out.push(table)
      return out
    })
    expect(naming).toEqual([])
  })

  test('a machine that asks for a token after its record has gone is counted nowhere, and one that is revoked and still there is held to its pace', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const other = await machineOf(t, 'alice', 'desktop')
    const counted = async (id: string) => (await t.run((ctx) => ctx.db.query('rateLimits').collect())).filter((row) => row.who === id).length
    const issuedAt = () => Math.floor(Date.now() / 1000)
    // Revoked, and its record is kept: it is told so, and what it asks is counted, so that it is written down no faster than its pace
    await alice.browser.mutation(api.machines.revoke, { machineId: other.id as never })
    expect(await t.mutation(internal.bridge.spend, { machineId: other.id, jti: 'a-proof-number-0001', issuedAt: issuedAt() })).toBe('revoked')
    expect(await counted(other.id)).toBe(1)
    // The route has read the machine and is checking its proof when everything is erased
    expect(await t.query(internal.bridge.machine, { id: m.id })).not.toBeNull()
    await alice.browser.mutation(api.account.requestDeletion, { confirm: 'erase everything', user: alice.user })
    await settle(t)
    expect(await t.run((ctx) => ctx.db.get(m.id as never))).toBeNull()
    // The proof was good, and is spent against a machine that is not there: refused, and nothing is written under its id
    expect(await t.mutation(internal.bridge.spend, { machineId: m.id, jti: 'a-proof-number-0002', issuedAt: issuedAt() })).toBe('revoked')
    expect([await counted(m.id), await counted(other.id)]).toEqual([0, 0])
    expect(await t.run((ctx) => ctx.db.query('spentProofs').collect())).toEqual([])
  })

  test('an erasing that stopped part of the way is started again, and its files are never given up on', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    await publish(m, 'plan')
    // The deletion was asked for, and the run that should have carried it out never happened
    await t.run(async (ctx) => {
      const user = (await ctx.db.query('users').collect())[0]!
      await ctx.db.patch(user._id, { deletedAt: Date.now() - 2 * 3_600_000 })
    })
    // The content service stays unreachable far longer than the usual number of tries covers,
    // for the deleting of the files and for the signing out of the display alike
    content.failNext = 120
    expect(await t.mutation(internal.retention.resumeDeletions, {})).toBe(1)
    await settle(t)
    expect(content.calls.filter((c) => c.op === 'delete' && /^u\/[^/]+\/$/.test(c.body.prefix)).length).toBeGreaterThan(60)
    expect(await t.run(async (ctx) => [(await ctx.db.query('users').collect()).length, (await ctx.db.query('artifacts').collect()).length])).toEqual([0, 0])
    void alice
  })

  test('everything is erased all the same for a person with a page that was never finished publishing', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    await m.as.action(api.publish.begin, { title: 'A first publish, never finished', files: page })
    await alice.browser.mutation(api.account.requestDeletion, { confirm: 'erase everything', user: alice.user })
    await settle(t)
    expect(
      await t.run(async (ctx) => [
        (await ctx.db.query('users').collect()).length,
        (await ctx.db.query('artifacts').collect()).length,
        (await ctx.db.query('versions').collect()).length,
      ]),
    ).toEqual([0, 0, 0])
  })

  test('deletion receipts distinguish requested, failed and confirmed cleanup without treating a missing receipt as success', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const bob = await person(t, 'bob')
    const screen = await browserOf(t, 'alice', 'screen')
    const m = await machineOf(t, 'alice')
    await publish(m, 'plan')
    content.failNext = 1
    const { job } = await m.as.mutation(api.artifacts.remove, { slug: 'plan' })
    expect(await m.as.query(api.deletions.get, { job })).toMatchObject({ state: 'pending', completedAt: null })
    expect(await code(screen.browser.query(api.deletions.get, { job }))).toBe('forbidden')
    expect(await code(screen.browser.query(api.deletions.list, {}))).toBe('forbidden')
    expect(await code(bob.browser.query(api.deletions.get, { job }))).toBe('not_found')
    for (let i = 0; i < 4; i++) await runWhatIsDue(t)
    expect(await alice.browser.query(api.deletions.get, { job })).toMatchObject({
      state: 'retrying',
      attempts: 1,
      nextAt: Date.now() + 5000,
      completedAt: null,
    })
    // A restart loses an action in progress. Its durable job is restarted by the periodic sweep.
    vi.clearAllTimers()
    vi.setSystemTime(Date.now() + 3 * 60_000)
    expect(await t.mutation(internal.content.kick, {})).toBe(1)
    for (let i = 0; i < 4; i++) await runWhatIsDue(t)
    expect(await m.as.query(api.deletions.get, { job })).toMatchObject({ state: 'completed', completedAt: Date.now() })
    expect(await alice.browser.query(api.deletions.list, {})).toHaveLength(1)
    // Reusing a page name neither completes nor deletes a new incarnation of that page.
    await publish(m, 'plan')
    expect(await m.as.query(api.deletions.get, { slug: 'plan' })).toMatchObject({ job, state: 'completed' })
    expect(await m.as.query(api.artifacts.get, { slug: 'plan' })).toMatchObject({ slug: 'plan' })
    await t.run((ctx) => ctx.db.delete(job))
    expect(await code(m.as.query(api.deletions.get, { job }))).toBe('not_found')
  })

  test('content confirmation alone does not complete a deletion whose records remain', async () => {
    const t = backend()
    await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    await publish(m, 'plan')
    const { job } = await m.as.mutation(api.artifacts.remove, { slug: 'plan' })
    vi.clearAllTimers()
    const contentJob = await t.run((ctx) =>
      ctx.db
        .query('contentJobs')
        .filter((q) => q.eq(q.field('deletionId'), job))
        .first(),
    )
    await t.action(internal.content.run, { jobId: contentJob!._id })
    expect(await m.as.query(api.deletions.get, { job })).toMatchObject({ state: 'pending', completedAt: null })
    const receipt = await t.run((ctx) => ctx.db.get(job))
    await t.mutation(internal.retention.purgeArtifact, { artifactId: receipt!.artifactId, deletionId: job })
    expect(await m.as.query(api.deletions.get, { job })).toMatchObject({ state: 'completed' })
  })

  test('completed deletion receipts expire after a week, while unfinished ones stay until erasure', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    await publish(m, 'finished')
    const done = await m.as.mutation(api.artifacts.remove, { slug: 'finished' })
    await settle(t)
    await publish(m, 'waiting')
    const pending = await m.as.mutation(api.artifacts.remove, { slug: 'waiting' })
    vi.clearAllTimers()
    vi.setSystemTime(Date.now() + 8 * 86_400_000)
    await t.mutation(internal.retention.sweepRecords, {})
    expect(await t.run((ctx) => ctx.db.get(done.job))).toBeNull()
    expect(await t.run((ctx) => ctx.db.get(pending.job))).not.toBeNull()
    await t.run((ctx) => ctx.db.patch(alice.user as never, { deletedAt: Date.now() }))
    await t.mutation(internal.retention.purgeErased, {})
    await settle(t)
    expect(await t.run((ctx) => ctx.db.query('deletions').collect())).toEqual([])
  })

  test('an answer from the content service that cannot be read is not taken for "done"', async () => {
    const t = backend()
    await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    await publish(m, 'plan')
    content.garbleNext = 2
    await m.as.mutation(api.artifacts.remove, { slug: 'plan' })
    await settle(t)
    // Twice unreadable, then a proper answer, and the later look: four askings, and nothing left to do
    expect(content.calls.filter((c) => c.op === 'delete').length).toBe(4)
    expect(await t.run((ctx) => ctx.db.query('contentJobs').collect())).toEqual([])
  })

  test('a deletion the content service could only do part of is carried on until it is all gone', async () => {
    const t = backend()
    await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    await publish(m, 'plan')
    content.moreNext = 3
    await m.as.mutation(api.artifacts.remove, { slug: 'plan' })
    await settle(t)
    // Three times told there was more, a fourth that finished it, and the look twenty minutes
    // later that catches anything an upload already under way wrote meanwhile
    expect(content.calls.filter((c) => c.op === 'delete').length).toBe(5)
    expect(await t.run((ctx) => ctx.db.query('contentJobs').collect())).toEqual([])
  })

  test('a deletion that is told there is more, and that nothing was removed, is not asked for again at once: it waits as one that failed does', async () => {
    const t = backend()
    await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    await publish(m, 'plan')
    content.stuckNext = 3
    await m.as.mutation(api.artifacts.remove, { slug: 'plan' })
    for (let i = 0; i < 4; i++) await runWhatIsDue(t)
    // Asked once. Carried on at once, as a deletion that removed something is, it would be asked without end and without a pause where a folder cannot be removed
    expect(content.calls.filter((c) => c.op === 'delete').length).toBe(1)
    const [job] = (await t.run((ctx) => ctx.db.query('contentJobs').collect())).sort((a, b) => a.nextAt - b.nextAt)
    expect([job!.attempts, job!.nextAt - Date.now()]).toEqual([1, 5000])
    await settle(t)
    // Three times that got nowhere, each after a longer wait, the one that finished it, and the look twenty minutes later
    expect(content.calls.filter((c) => c.op === 'delete').length).toBe(5)
    expect(await t.run((ctx) => ctx.db.query('contentJobs').collect())).toEqual([])
  })

  test('deleting a page removes what hung off it, and gives back what it counted for', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const p = await publish(m, 'plan', { state: '{"a":1}' })
    await m.as.action(api.publish.begin, { slug: 'plan', title: 'never finished', files: page })
    await alice.browser.mutation(api.actions.submit, { artifactId: p.artifactId, displayKey: displayKey('alice'), envelope: envelope('click-0001') })
    await m.as.mutation(api.artifacts.remove, { slug: 'plan' })
    await settle(t)
    expect(
      await t.run(async (ctx) => [
        (await ctx.db.query('versions').collect()).length,
        (await ctx.db.query('states').collect()).length,
        (await ctx.db.query('actions').collect()).length,
      ]),
    ).toEqual([0, 0, 0])
    expect(await totals(t)).toEqual({ waiting: 0, stagingCount: 0, stagingBytes: 0 })
    expect(content.calls.filter((c) => c.op === 'delete').at(-1)?.body.prefix).toMatch(/^u\/[^/]+\/[^/]+\/$/)
  })
})

describe('when a click was made', () => {
  const MINUTE = 60_000
  const HOUR = 60 * MINUTE
  const DAY = 24 * HOUR
  async function setup() {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    await t.run((ctx) => ctx.db.patch(m.id, { wanted: ['claude-code'], harnesses: [{ id: 'claude-code', addon: 'connected' }] }))
    const p = await publish(m, 'plan', { session: SESSION })
    const paired = (await t.run((ctx) => ctx.db.query('sessions').collect()))[0]!.createdAt
    // The browser has been paired for a while
    await vi.advanceTimersByTimeAsync(2 * DAY)
    // A click the browser sends, saying when it was made, and how far out that can be, where it says so
    const click = (id: string, madeAt?: number, madeWithin = 0) =>
      alice.browser.mutation(api.actions.submit, {
        artifactId: p.artifactId,
        displayKey: displayKey('alice'),
        envelope: envelope(id),
        ...(madeAt === undefined ? {} : { madeAt, madeWithin }),
      })
    const row = async (id: string) => (await t.run((ctx) => ctx.db.get(id as Id<'actions'>)))!
    const offered = async () => (await inbox(m, [], ['claude-code'])).map((c) => c.id)
    const paged = async () => (await m.as.query(api.delivery.inboxPage, { listening: [], queues: ['claude-code'], after: [] })).clicks.map((c) => c.id)
    return { t, alice, m, p, paired, click, row, offered, paged }
  }

  test('a click made before Stop and sent after it goes with the stop, however many there are, and one made after Stop is delivered', async () => {
    const { t, alice, m, p, click, row, offered, paged } = await setup()
    await alice.browser.mutation(api.machines.wake, { machineId: m.id, harness: 'claude-code', on: true })
    await m.as.mutation(api.machines.runBegan, { modes: ['codex', 'claude-code'], for: SESSION })
    // Ten clicks and a message are made while It cannot be reached, and saved in the browser
    const before = Date.now()
    await vi.advanceTimersByTimeAsync(5 * MINUTE)
    expect(await alice.browser.mutation(api.artifacts.stop, { artifactId: p.artifactId })).toEqual({ stopping: true })
    await vi.advanceTimersByTimeAsync(5 * MINUTE)
    // The browser reaches It again, and sends what it saved
    const late: string[] = []
    for (let i = 0; i < 10; i++) late.push((await click(`click-saved-${String(i).padStart(4, '0')}`, before + i)).actionId)
    const typed = await alice.browser.mutation(api.actions.message, {
      artifactId: p.artifactId,
      displayKey: displayKey('alice'),
      clientActionId: 'typed-saved-0001',
      text: 'And this too',
      madeAt: before + 20,
      madeWithin: 0,
    })
    late.push(typed.actionId!)
    for (const id of late) expect(await row(id)).toMatchObject({ madeAt: expect.any(Number), delivery: 'handed_off', route: 'stopped', outcome: 'failed' })
    expect((await row(late[0]!)).madeAt).toBe(before)
    // Nothing of them waits, on the page or for the person
    expect((await alice.browser.query(api.artifacts.list, {})).find((x) => x.slug === 'plan')!.pending).toBe(0)
    expect(await totals(t)).toMatchObject({ waiting: 0 })
    // One made after Stop and saved, and one sent at once, are delivered, by every way a click is offered
    const after = (await click('click-saved-after', Date.now() - 2 * MINUTE)).actionId
    const now = (await click('click-now-0001')).actionId
    expect(await offered()).toEqual([after, now])
    expect(await paged()).toEqual([after, now])
    expect((await inbox(m)).map((c) => c.id)).toEqual([after, now])
    expect(await m.as.mutation(api.delivery.claim, { ids: [after, now] as never, for: SESSION })).toEqual([after, now])
  })

  test('a click made just after Stop is never taken for one made before it, whatever the browser’s idea of the time', async () => {
    const { alice, m, p, click, offered } = await setup()
    await alice.browser.mutation(api.machines.wake, { machineId: m.id, harness: 'claude-code', on: true })
    await m.as.mutation(api.machines.runBegan, { modes: ['codex', 'claude-code'], for: SESSION })
    // The browser's own clock, an hour ahead of the backend's, and its clock that only goes forward, as the site tells the backend's time by them
    let mono = 1000
    let wall = Date.now() + HOUR
    const pass = async (ms: number) => {
      mono += ms
      wall += ms
      await vi.advanceTimersByTimeAsync(ms)
    }
    const browser = new BackendClock(
      () => mono,
      () => wall,
    )
    // A heartbeat, whose answer is on its way back for `back` and is taken in `late` after that
    const beat = async (back = 100, late = 0) => {
      const sent = browser.read()
      await pass(100)
      const { now } = await alice.browser.mutation(api.displays.heartbeat, { key: displayKey('alice') })
      await pass(back + late)
      return browser.learn(now, sent, browser.read())
    }
    const told = () => browser.now()!
    expect(await beat()).toBe(true)
    expect(told()).toEqual({ at: Date.now(), within: 100 })
    // A later heartbeat's answer is taken in twenty seconds late, as a tab held back from running takes it: it says the time as it was then, and is not learned from
    await pass(30_000)
    expect(await beat(100, 20_000)).toBe(false)
    expect(Math.abs(told().at - Date.now())).toBeLessThanOrEqual(told().within)
    // A click made a second before Stop by that clock is certainly before it, and goes with it
    const before = told()
    await pass(1000)
    await alice.browser.mutation(api.artifacts.stop, { artifactId: p.artifactId })
    await pass(1000)
    const dropped = await click('click-before-late-beat', before.at, before.within)
    expect(await offered()).toEqual([])
    expect((await m.as.query(api.delivery.get, { id: dropped.actionId })).delivery).toBe('handed_off')
    const late = await click('click-after-late-beat', told().at, told().within)
    expect(await offered()).toEqual([late.actionId])
    // The browser's own clock is set back an hour, which leaves the time it tells alone, and only says it can be that far out
    wall -= HOUR
    expect(Math.abs(told().at - Date.now())).toBeLessThanOrEqual(1000)
    expect(told().within).toBeGreaterThanOrEqual(HOUR)
    await alice.browser.mutation(api.artifacts.stop, { artifactId: p.artifactId })
    await pass(1000)
    const set = await click('click-after-set-back', told().at, told().within)
    // A time two seconds behind, said to be within two seconds, is a click that may have been made after Stop
    await alice.browser.mutation(api.artifacts.stop, { artifactId: p.artifactId })
    await pass(1000)
    const behind = await click('click-two-behind-01', Date.now() - 2000, 2000)
    expect(await offered()).toEqual([late.actionId, set.actionId, behind.actionId])
  })

  test('a heartbeat the machine slept through is never taken for a short one, so a click made just after Stop is delivered', async () => {
    const { alice, m, p, click, offered } = await setup()
    await alice.browser.mutation(api.machines.wake, { machineId: m.id, harness: 'claude-code', on: true })
    await m.as.mutation(api.machines.runBegan, { modes: ['codex', 'claude-code'], for: SESSION })
    // The browser's clocks, of which the one that only goes forward stands still while the machine sleeps, as it does in some browsers
    let mono = 1000
    let wall = Date.now()
    const pass = async (ms: number) => {
      mono += ms
      wall += ms
      await vi.advanceTimersByTimeAsync(ms)
    }
    const sleep = async (ms: number) => {
      wall += ms
      await vi.advanceTimersByTimeAsync(ms)
    }
    const browser = new BackendClock(
      () => mono,
      () => wall,
    )
    // A heartbeat whose answer is said fifty milliseconds after it is asked and comes back fifty after that, with whatever is done before it is said, before it comes back and before it is learned from
    const beat = async (before = async () => {}, during = async () => {}, after = async () => {}) => {
      const sent = browser.read()
      await before()
      await pass(50)
      const { now } = await alice.browser.mutation(api.displays.heartbeat, { key: displayKey('alice') })
      await during()
      await pass(50)
      const back = browser.read()
      await after()
      return browser.learn(now, sent, back)
    }
    // A click sent as the site sends it: with when it was made where the browser knows the backend's clock, and without it otherwise
    const send = (id: string) => {
      const made = browser.now()
      return click(id, made?.at, made?.within)
    }
    const stopped = async () => {
      await alice.browser.mutation(api.artifacts.stop, { artifactId: p.artifactId })
      await pass(100)
    }
    // With nothing learned before, a heartbeat slept through, before the backend said its time or after, is not learned from
    expect(await beat(() => sleep(20_000))).toBe(false)
    expect(await beat(undefined, () => sleep(20_000))).toBe(false)
    expect(browser.now()).toBeUndefined()
    // So a click made a tenth of a second after Stop is judged by when it arrives, and delivered
    await stopped()
    const first = (await send('click-slept-unknown')).actionId
    expect(await offered()).toEqual([first])
    // A heartbeat that was not slept through is learned from
    expect(await beat()).toBe(true)
    expect(browser.now()).toEqual({ at: Date.now(), within: 50 })
    // A later one slept through after the backend said its time is not taken over it, and what was known is said to be as far out as the sleep
    expect(await beat(undefined, () => sleep(20_000))).toBe(false)
    expect(Math.abs(browser.now()!.at - Date.now())).toBeLessThanOrEqual(browser.now()!.within)
    expect(browser.now()!.within).toBeGreaterThanOrEqual(20_000)
    await stopped()
    const second = (await send('click-slept-known')).actionId
    expect(await offered()).toEqual([first, second])
    // A heartbeat not slept through is learned from in its place
    expect(await beat()).toBe(true)
    expect(browser.now()).toEqual({ at: Date.now(), within: 50 })
    // One that came back before the machine slept, and is learned from only after it woke, is learned from as it was when it came back, and said to be as far out as the sleep since
    expect(await beat(undefined, undefined, () => sleep(20_000))).toBe(true)
    expect(Math.abs(browser.now()!.at - Date.now())).toBeLessThanOrEqual(browser.now()!.within)
    expect(browser.now()!.within).toBeGreaterThanOrEqual(20_000)
    await stopped()
    const third = await send('click-slept-learning')
    expect(await offered()).toEqual([first, second, third.actionId])
  })

  test('a click is dropped by a Stop only where it was certainly made before it, and one that may have been made after is delivered', async () => {
    const { alice, m, p, click, row } = await setup()
    await alice.browser.mutation(api.machines.wake, { machineId: m.id, harness: 'claude-code', on: true })
    await m.as.mutation(api.machines.runBegan, { modes: ['codex', 'claude-code'], for: SESSION })
    // Made a second before Stop, and arriving a second after it: it goes with the stop
    const made = Date.now()
    await vi.advanceTimersByTimeAsync(1000)
    await alice.browser.mutation(api.artifacts.stop, { artifactId: p.artifactId })
    const stop = Date.now()
    await vi.advanceTimersByTimeAsync(1000)
    expect(await row((await click('click-second-before', made)).actionId)).toMatchObject({ madeAt: made, route: 'stopped' })
    // Just before, at and just after the Stop, said exactly and said within half a second: what
    // may have been made after it is delivered, and what was made at its very moment goes with
    // it, as a click that arrives at the moment of a Stop does
    const cases: [string, number, number, boolean][] = [
      ['click-exact-below-1', stop - 1, 0, true],
      ['click-exact-at-0001', stop, 0, true],
      ['click-exact-above-1', stop + 1, 0, false],
      ['click-within-below', stop - 501, 500, true],
      ['click-within-at-001', stop - 500, 500, true],
      ['click-within-above', stop - 499, 500, false],
      ['click-within-spans', stop - 100, 500, false],
    ]
    for (const [id, at, within, stopped] of cases) {
      const r = await row((await click(id, at, within)).actionId)
      expect([id, r.route === 'stopped', r.delivery]).toEqual([id, stopped, stopped ? 'handed_off' : 'pending'])
    }
  })

  test('Auto-wake’s cutoff goes by when a click was made, and what was made before it never hides what was made since', async () => {
    const { m, alice, click, row, offered, paged } = await setup()
    await alice.browser.mutation(api.machines.wake, { machineId: m.id, harness: 'claude-code', on: true })
    const on = Date.now()
    await vi.advanceTimersByTimeAsync(MINUTE)
    // Ten clicks made more than a day before Auto-wake was switched on, which arrive only now, more than one reopening's worth
    const stale: string[] = []
    for (let i = 0; i < 10; i++) stale.push((await click(`click-stale-${String(i).padStart(4, '0')}`, on - DAY - HOUR + i)).actionId)
    // One made within the day before, which arrives as late, and one made now
    const within = (await click('click-within-0001', on - HOUR)).actionId
    const fresh = (await click('click-fresh-0001')).actionId
    expect((await row(stale[0]!)).madeAt).toBe(on - DAY - HOUR)
    expect(await offered()).toEqual([within, fresh])
    expect(await paged()).toEqual([within, fresh])
    // And an agent is told when each was made, which is what its connector's own check goes by
    expect((await inbox(m, [], ['claude-code'])).map((c) => c.at)).toEqual([on - HOUR, Date.now()])
    // The old ones still wait, for a conversation that is open
    expect((await inbox(m)).map((c) => c.id)).toEqual(stale.slice(0, 2))
  })

  test('a time to come is taken as now, and one from before the browser was paired, or from longer ago than a browser keeps a click, is held to those', async () => {
    const { alice, p, click, row, paired } = await setup()
    const future = await row((await click('click-future-0001', Date.now() + DAY)).actionId)
    expect(future.madeAt).toBe(future.createdAt)
    expect(future.madeAt).toBe(Date.now())
    expect((await row((await click('click-before-pairing', paired - HOUR)).actionId)).madeAt).toBe(paired)
    await vi.advanceTimersByTimeAsync(10 * DAY)
    expect((await row((await click('click-long-ago-0001', 0)).actionId)).madeAt).toBe(Date.now() - 8 * DAY)
    // A few seconds before it arrived is a few seconds before, and a minute before is a minute before
    expect((await row((await click('click-prompt-0001', Date.now() - 3000)).actionId)).madeAt).toBe(Date.now() - 3000)
    expect((await row((await click('click-minute-0001', Date.now() - MINUTE)).actionId)).madeAt).toBe(Date.now() - MINUTE)
    // What is kept is the latest it can have been made, which is never after it arrived
    expect((await row((await click('click-within-0001', Date.now() - MINUTE, 1500)).actionId)).madeAt).toBe(Date.now() - MINUTE + 1500)
    expect((await row((await click('click-within-0002', Date.now() - 1000, 1500)).actionId)).madeAt).toBe(Date.now())
    // A time said without how far out it can be, or said to be out by less than nothing, is taken as now
    const unsure = await alice.browser.mutation(api.actions.submit, {
      artifactId: p.artifactId,
      displayKey: displayKey('alice'),
      envelope: envelope('click-unsure-0001'),
      madeAt: Date.now() - MINUTE,
    })
    expect((await row(unsure.actionId)).madeAt).toBe(Date.now())
    expect((await row((await click('click-unsure-0002', Date.now() - MINUTE, -1)).actionId)).madeAt).toBe(Date.now())
  })

  test('a click from a site that does not say when it was made is taken as made when it arrived', async () => {
    const { m, click, row } = await setup()
    const sent = await row((await click('click-unsaid-0001')).actionId)
    expect(sent.madeAt).toBe(sent.createdAt)
    expect((await inbox(m)).map((c) => c.at)).toEqual([sent.createdAt])
  })

  test('a waiting click kept before It kept when clicks were made is dated by when it arrived, and reopens its conversation from then on', async () => {
    const { t, m, alice, p, click, row, offered } = await setup()
    await alice.browser.mutation(api.machines.wake, { machineId: m.id, harness: 'claude-code', on: true })
    const sent = await row((await click('click-unsaid-0001')).actionId)
    const { _id, _creationTime, madeAt, ...rest } = sent
    const old = await t.run((ctx) => ctx.db.insert('actions', { ...rest, clientActionId: 'click-kept-before', createdAt: Date.now() - HOUR }))
    await t.run((ctx) => ctx.db.patch(p.artifactId, { waiting: 2 }))
    // A conversation that is open is given it as before, by when it arrived
    expect((await inbox(m)).map((c) => c.id)).toEqual([old, sent._id])
    // Within the minute it is dated, and is offered for reopening with the rest
    await t.mutation(internal.delivery.dateOld, {})
    expect((await row(old)).madeAt).toBe(Date.now() - HOUR)
    expect(await offered()).toEqual([old, sent._id])
  })

  test('the same click sent again keeps when it was first made, and one a stop dropped stays dropped', async () => {
    const { alice, m, p, click, row } = await setup()
    const made = Date.now() - HOUR
    const first = await click('click-twice-0001', made)
    expect((await click('click-twice-0001', Date.now() - 30 * MINUTE)).actionId).toBe(first.actionId)
    expect((await click('click-twice-0001')).actionId).toBe(first.actionId)
    expect((await row(first.actionId)).madeAt).toBe(made)
    // Made before a stop and sent after it, and then sent again: one click, stopped
    await alice.browser.mutation(api.machines.wake, { machineId: m.id, harness: 'claude-code', on: true })
    await m.as.mutation(api.machines.runBegan, { modes: ['codex', 'claude-code'], for: SESSION })
    const before = Date.now()
    await vi.advanceTimersByTimeAsync(MINUTE)
    await alice.browser.mutation(api.artifacts.stop, { artifactId: p.artifactId })
    await vi.advanceTimersByTimeAsync(MINUTE)
    const dropped = await click('click-stopped-0001', before)
    expect(await click('click-stopped-0001', before)).toEqual(dropped)
    expect(await click('click-stopped-0001')).toEqual(dropped)
    expect(await row(dropped.actionId)).toMatchObject({ delivery: 'handed_off', route: 'stopped' })
  })

  test('a notification’s button pressed before Stop and sent after it goes with the stop', async () => {
    const { t, m, p, row } = await setup()
    const screen = await paired(t, 'alice', 'owner', displayKey('kitchen'))
    await screen.browser.mutation(api.machines.wake, { machineId: m.id, harness: 'claude-code', on: true })
    await m.as.mutation(api.machines.runBegan, { modes: ['codex', 'claude-code'], for: SESSION })
    const note = await m.as.mutation(api.notifications.send, { text: 'Deploy?', slug: 'plan', buttons: [{ label: 'Yes', action: 'yes' }] })
    const pressed = Date.now()
    await vi.advanceTimersByTimeAsync(MINUTE)
    await screen.browser.mutation(api.artifacts.stop, { artifactId: p.artifactId })
    await vi.advanceTimersByTimeAsync(MINUTE)
    const { actionId } = await screen.browser.mutation(api.notifications.answer, {
      id: note.id,
      action: 'yes',
      displayKey: displayKey('kitchen'),
      madeAt: pressed,
      madeWithin: 0,
    })
    expect(await row(actionId!)).toMatchObject({ madeAt: pressed, route: 'stopped' })
  })

  test('a conversation held in a thread is not offered a click made before the connector began to ask for it that way and sent after, and is offered one made after', async () => {
    const { t, m, click } = await setup()
    // Two clicks are made while It cannot be reached, and saved in the browser
    const madeBefore = Date.now()
    await vi.advanceTimersByTimeAsync(MINUTE)
    // The connector begins to ask for the conversation as one held in a thread, from this moment by It's clock
    const since = Date.now()
    await vi.advanceTimersByTimeAsync(MINUTE)
    const madeAfter = Date.now()
    await vi.advanceTimersByTimeAsync(MINUTE)
    // The browser reaches It again, and sends what it saved, and then two clicks made since
    const before = [(await click('click-held-before-1', madeBefore)).actionId, (await click('click-held-before-2', madeBefore + 1)).actionId]
    const after = [(await click('click-held-after-01', madeAfter)).actionId, (await click('click-held-after-02', madeAfter + 1)).actionId]
    // One of each kind is addressed to no machine, which any of the person's machines may take
    await t.run(async (ctx) => {
      for (const id of [before[1]!, after[1]!]) await ctx.db.patch(id as Id<'actions'>, { machineId: undefined })
    })
    const held = async () =>
      (await m.as.query(api.delivery.inboxPage, { listening: [], after: [], held: [{ ...SESSION, since }] })).clicks.map((c) => c.id).sort()
    // All four arrived after the moment, and only the two made after it are offered
    expect(await held()).toEqual([...after].sort())
    // The ones made before are still waiting, for `it wait` and the site
    expect((await m.as.query(api.delivery.waitingFor, { session: SESSION })).map((c) => c.id)).toEqual(expect.arrayContaining([...before, ...after]))
  })
})

describe('cases at the edges', () => {
  const insertClicks = (t: T, artifactId: string, n: number, over: Record<string, unknown> = {}, at = Date.now()) =>
    t.run(async (ctx) => {
      const a = (await ctx.db.get(artifactId as never)) as any
      const ids: string[] = []
      for (let i = 0; i < n; i++)
        ids.push(
          await ctx.db.insert('actions', {
            userId: a.userId,
            title: a.title,
            artifactId: a._id,
            clientActionId: `made-${Math.random().toString(36).slice(2)}-${i}`,
            name: `press-${i}`,
            payload: '{}',
            contentVersion: 1,
            createdAt: at + i,
            madeAt: at + i,
            delivery: 'pending',
            machineId: a.machineId,
            harness: a.session?.harness,
            sessionId: a.session?.id,
            ...over,
          } as never),
        )
      return ids
    })

  describe("a page's waiting actions, read a bounded page at a time", () => {
    /** Every page after a place, followed to the end, as a reader that pages through them does. */
    async function pages(m: { as: ReturnType<T['withIdentity']> }, slug: string, after = '0') {
      const read: { actions: { id: string; cursor: string; payload: string }[]; more: boolean }[] = []
      for (let at = after; read.length < 100; ) {
        const page = await m.as.query(api.delivery.waitingPage, { slug, after: at })
        read.push(page)
        if (!page.more) break
        at = page.actions.at(-1)!.cursor
      }
      return read
    }

    test('the 51st action is read while fifty older ones wait unanswered, both by itself and after the place of the newest seen', async () => {
      const t = backend()
      await person(t, 'alice')
      const m = await machineOf(t, 'alice')
      const p = await publish(m, 'plan')
      const now = Date.now()
      const old = await insertClicks(t, p.artifactId, 50, {}, now - 100_000)
      // A follower that started now has read the newest of them, and watches after the last
      const first = await m.as.query(api.delivery.waitingPage, { slug: 'plan' })
      expect(first.actions.map((c) => c.id)).toEqual(old)
      expect(first).toMatchObject({ from: `${p.artifactId}.0`, earlier: false, more: false })
      const watching = first.actions.at(-1)!.cursor
      expect(await m.as.query(api.delivery.waitingPage, { slug: 'plan', after: watching })).toMatchObject({ actions: [], more: false })
      const [fresh] = await insertClicks(t, p.artifactId, 1, {}, now)
      // The oldest fifty stand in front of it in the read that an earlier backend has
      expect((await m.as.query(api.delivery.waiting, { slug: 'plan' })).map((c) => c.id)).not.toContain(fresh)
      // Not in these
      const after = await m.as.query(api.delivery.waitingPage, { slug: 'plan', after: watching })
      expect(after.actions.map((c) => c.id)).toEqual([fresh])
      expect(after.more).toBe(false)
      const newest = await m.as.query(api.delivery.waitingPage, { slug: 'plan' })
      expect(newest.actions.map((c) => c.id)).toEqual([...old.slice(1), fresh])
      expect(newest.earlier).toBe(true)
      // Read after the place it says, it gives the same ones again: nothing between is skipped
      expect((await m.as.query(api.delivery.waitingPage, { slug: 'plan', after: newest.from })).actions.map((c) => c.id)).toEqual(
        newest.actions.map((c) => c.id),
      )
      // And reading changed nothing: every one of them still waits, held by no one
      const rows = await t.run((ctx) => ctx.db.query('actions').collect())
      expect(rows.length).toBe(51)
      expect(rows.every((x) => x.delivery === 'pending' && x.leaseMachineId === undefined && x.handedAt === undefined)).toBe(true)
    })

    test('paged from the start, every waiting action is read once and in order, also many received at the same moment', async () => {
      const t = backend()
      await person(t, 'alice')
      const m = await machineOf(t, 'alice')
      const p = await publish(m, 'plan')
      const now = Date.now()
      const ids = [
        ...(await insertClicks(t, p.artifactId, 70, {}, now - 10_000)),
        // A hundred and twenty with the same moment of arrival, which a page's end falls among
        ...(await insertClicks(t, p.artifactId, 120, { createdAt: now }, now)),
        ...(await insertClicks(t, p.artifactId, 10, {}, now + 1)),
      ]
      const read = await pages(m, 'plan')
      expect(read.map((page) => page.actions.length)).toEqual([50, 50, 50, 50])
      expect(read.flatMap((page) => page.actions.map((c) => c.id))).toEqual(ids)
      expect(read.at(-1)!.more).toBe(false)
      // What has been taken for delivery since is not waiting, and is not read
      await m.as.mutation(api.delivery.claim, { ids: [ids[199] as never] })
      expect((await pages(m, 'plan', read[3]!.actions[48]!.cursor)).flatMap((page) => page.actions)).toEqual([])
    })

    test('a page of them holds no more than about 192 KB of what they carried, and always at least one', async () => {
      const t = backend()
      await person(t, 'alice')
      const m = await machineOf(t, 'alice')
      const p = await publish(m, 'plan')
      const big = JSON.stringify({ text: 'x'.repeat(LIMITS.actionPayloadBytes - 20) })
      expect(new TextEncoder().encode(big).length).toBeLessThanOrEqual(LIMITS.actionPayloadBytes)
      const ids = await insertClicks(t, p.artifactId, 50, { payload: big })
      const newest = await m.as.query(api.delivery.waitingPage, { slug: 'plan' })
      const carried = (page: { actions: { payload: string }[] }) => page.actions.reduce((n, c) => n + c.payload.length, 0)
      expect(newest.actions.length).toBeGreaterThan(0)
      expect(newest.actions.length).toBeLessThan(10)
      expect(carried(newest)).toBeLessThanOrEqual(192 * 1024)
      // The newest are the ones read, and the older ones are said to have been left out
      expect(newest.actions.map((c) => c.id)).toEqual(ids.slice(-newest.actions.length))
      expect(newest.earlier).toBe(true)
      // Paged through, they are every one of them, each page within the bound
      const read = await pages(m, 'plan')
      expect(read.flatMap((page) => page.actions.map((c) => c.id))).toEqual(ids)
      for (const page of read) expect(carried(page)).toBeLessThanOrEqual(192 * 1024)
    })

    /**
     * Runs `waitingPage` by hand over a view of the database in which every action has the same
     * moment of arrival and the same moment its record was made, which the stand-in backend
     * never gives two records but the real one may.
     */
    async function tiedRead(t: T, m: { id: string }, args: { slug: string; after?: string }) {
      const tie = (x: any) => (x && typeof x === 'object' && 'clientActionId' in x ? { ...x, _creationTime: 0, createdAt: 0, madeAt: 0 } : x)
      const view = (q: any): any =>
        new Proxy(q, {
          get(target, name) {
            if (name === Symbol.asyncIterator)
              return async function* () {
                for await (const x of target) yield tie(x)
              }
            const value = target[name]
            if (typeof value !== 'function') return value
            return (...given: unknown[]) => {
              const out = value.apply(target, given)
              return ['take', 'first', 'unique', 'collect'].includes(String(name))
                ? Promise.resolve(out).then((r) => (Array.isArray(r) ? r.map(tie) : tie(r)))
                : view(out)
            }
          },
        })
      return t.run(async (ctx) => {
        const db = new Proxy(ctx.db, {
          get(target: any, name) {
            if (name === 'query') return (table: never) => view(target.query(table))
            if (name === 'get') return async (id: never) => tie(await target.get(id))
            const value = target[name]
            return typeof value === 'function' ? value.bind(target) : value
          },
        })
        const identity = { issuer: SITE, subject: m.id, kind: 'machine' }
        return (waitingPageQuery as any)._handler({ ...ctx, db, auth: { getUserIdentity: async () => identity } }, args) as Promise<{
          actions: { id: string; cursor: string }[]
          from: string
          more: boolean
          earlier: boolean
        }>
      })
    }

    test('fifty-one actions that arrived at the same moment, with records made at the same moment, are each read once, numbered or not', async () => {
      for (const numbered of [false, true]) {
        const t = backend()
        await person(t, 'alice')
        const m = await machineOf(t, 'alice')
        const p = await publish(m, 'plan')
        const ids = await insertClicks(t, p.artifactId, 51)
        if (numbered) await t.run(async (ctx) => ids.forEach((id, i) => void ctx.db.patch(id as never, { seq: i + 1 } as never)))
        const first = await tiedRead(t, m, { slug: 'plan', after: '0' })
        expect(first.actions.length).toBe(50)
        expect(first.more).toBe(true)
        const rest = await tiedRead(t, m, { slug: 'plan', after: first.actions.at(-1)!.cursor })
        expect(rest.actions.length).toBe(1)
        expect(rest.more).toBe(false)
        const read = [...first.actions, ...rest.actions].map((c) => c.id)
        expect(new Set(read).size).toBe(51)
        expect([...read].sort()).toEqual([...ids].sort())
        // Numbered, they come by number; from before then, by id, the one order that tells them apart
        expect(read).toEqual(numbered ? ids : [...ids].sort())
        // The newest of them, and the place before them, which read after gives them again
        const newest = await tiedRead(t, m, { slug: 'plan' })
        expect(newest.actions.map((c) => c.id)).toEqual(read.slice(1))
        expect(newest.earlier).toBe(true)
        expect((await tiedRead(t, m, { slug: 'plan', after: newest.from })).actions.map((c) => c.id)).toEqual(read.slice(1))
      }
    })

    test('each action recorded is given its page’s next number, after any kept from before, and read after them', async () => {
      const t = backend()
      const alice = await person(t, 'alice')
      const m = await machineOf(t, 'alice')
      const p = await publish(m, 'plan')
      const old = await insertClicks(t, p.artifactId, 3)
      const made = []
      for (const id of ['click-0001', 'click-0002'])
        made.push(
          (await alice.browser.mutation(api.actions.submit, { artifactId: p.artifactId, displayKey: displayKey('alice'), envelope: envelope(id) })).actionId,
        )
      // Two recorded in one transaction from the same reading of the page are numbered apart
      const twice = await t.run(async (ctx) => {
        const page = (await ctx.db.get(p.artifactId as never))!
        const one = await recordAction(ctx as never, page as never, { clientActionId: 'click-0003', name: 'approve', payload: '{}', contentVersion: 1 })
        const two = await recordAction(ctx as never, page as never, { clientActionId: 'click-0004', name: 'approve', payload: '{}', contentVersion: 1 })
        return [one.actionId, two.actionId]
      })
      const rows = await t.run((ctx) => ctx.db.query('actions').collect())
      const seqOf = (id: string) => rows.find((x) => x._id === id)!.seq
      expect([...made, ...twice].map(seqOf)).toEqual([1, 2, 3, 4])
      expect(old.map(seqOf)).toEqual([undefined, undefined, undefined])
      const read = (await pages(m, 'plan')).flatMap((page) => page.actions)
      expect(read.map((c) => c.id)).toEqual([...old, ...made, ...twice])
      expect(read.slice(3).map((c) => c.cursor)).toEqual(['1', '2', '3', '4'].map((n) => `${p.artifactId}.${n}`))
      expect((await m.as.query(api.delivery.waitingPage, { slug: 'plan', after: `${p.artifactId}.2` })).actions.map((c) => c.id)).toEqual(twice)
    })

    test('a cursor of a page that was deleted is refused on the page made again under its id, and says to start again', async () => {
      const t = backend()
      const alice = await person(t, 'alice')
      const m = await machineOf(t, 'alice')
      const click = (artifactId: string, id: string) =>
        alice.browser.mutation(api.actions.submit, { artifactId: artifactId as never, displayKey: displayKey('alice'), envelope: envelope(id) })
      const first = await publish(m, 'plan')
      await click(first.artifactId, 'click-0001')
      const [old] = (await m.as.query(api.delivery.waitingPage, { slug: 'plan' })).actions
      expect(old!.cursor).toBe(`${first.artifactId}.1`)
      await m.as.mutation(api.artifacts.remove, { slug: 'plan' })
      await settle(t)
      const again = await publish(m, 'plan')
      expect(again.artifactId).not.toBe(first.artifactId)
      // Numbered afresh: its first action is 1 again, which the old cursor would have passed over
      const { actionId } = await click(again.artifactId, 'click-0002')
      const refused = await m.as.query(api.delivery.waitingPage, { slug: 'plan', after: old!.cursor }).then(
        () => null,
        (e: ConvexError<string>) => JSON.parse(e.data),
      )
      expect(refused).toMatchObject({ code: 'conflict', staleCursor: true, message: expect.stringContaining('Start again without --after.') })
      // A cursor of the start of the old page is just as stale; the start of whatever page is there is not
      expect(await code(m.as.query(api.delivery.waitingPage, { slug: 'plan', after: `${first.artifactId}.0` }))).toBe('conflict')
      const fresh = await m.as.query(api.delivery.waitingPage, { slug: 'plan', after: '0' })
      expect(fresh.actions.map((c) => [c.id, c.cursor])).toEqual([[actionId, `${again.artifactId}.1`]])
      expect(fresh.from).toBe(`${again.artifactId}.0`)
      expect((await m.as.query(api.delivery.waitingPage, { slug: 'plan' })).from).toBe(`${again.artifactId}.0`)
    })

    test('a place that is not one is refused, and so is a page that is not there', async () => {
      const t = backend()
      await person(t, 'alice')
      const m = await machineOf(t, 'alice')
      await publish(m, 'plan')
      for (const after of ['', 'x', '1:2', '1:2:3', '-1', '01', 'o1', 'o1:not an id', '9'.repeat(17)]) {
        expect(await code(m.as.query(api.delivery.waitingPage, { slug: 'plan', after }))).toBe('invalid')
      }
      expect(await code(m.as.query(api.delivery.waitingPage, { slug: 'none' }))).toBe('not_found')
      // A cursor that names no page's record, or a record of another kind, is no cursor: never a deleted page's
      const [action] = await insertClicks(t, (await m.as.query(api.delivery.waitingPage, { slug: 'plan' })).from.split('.')[0]!, 1)
      for (const after of ['fake.1', 'fake.0', `${action}.1`, `${action}.0`]) {
        const said = await m.as.query(api.delivery.waitingPage, { slug: 'plan', after }).then(
          () => 'ok',
          (e: unknown) => (e instanceof ConvexError ? JSON.parse(e.data as string).code : `not a refusal: ${String(e)}`),
        )
        expect([after, said]).toEqual([after, 'invalid'])
      }
    })
  })

  test('inbox discovery reaches a middle conversation while twelve earlier names stay pending', async () => {
    const t = backend()
    await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const now = Date.now()
    for (let i = 0; i < 12; i++) {
      const p = await publish(m, `busy-${i}`, { session: { harness: 'codex', id: `a-${String(i).padStart(2, '0')}` } })
      await insertClicks(t, p.artifactId, 4, {}, now - 1000)
      await insertClicks(t, p.artifactId, 2, {}, now + 1000)
    }
    const p = await publish(m, 'middle', { session: { harness: 'codex', id: 'z-middle' } })
    const [wanted] = await insertClicks(t, p.artifactId, 1, {}, now)
    const found = new Map<string, number>()
    let after: { harness: string; id: string }[] = []
    for (let cycle = 0; cycle < 4; cycle++) {
      const page = await m.as.query(api.delivery.inboxPage, { listening: [], queues: ['codex'], after })
      after = page.after
      for (const c of page.clicks) found.set(c.id, (found.get(c.id) ?? 0) + 1)
      if (cycle === 0) expect(after).toEqual([{ harness: 'codex', id: 'a-11' }])
    }
    expect(found.get(wanted!)).toBe(2)
    expect(after).toEqual([{ harness: 'codex', id: '' }])
  })

  test('a conversation held in a thread is offered only what came after the connector began to ask for it that way, however much older waits in front, and the older stays for it wait', async () => {
    const t = backend()
    await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const now = Date.now()
    const since = now - 60_000
    const p = await publish(m, 'plan', { session: SESSION })
    // Weeks old, on this machine and on none, which would take both places each kind has
    const old = [
      ...(await insertClicks(t, p.artifactId, 3, {}, now - 21 * 86_400_000)),
      ...(await insertClicks(t, p.artifactId, 3, { machineId: undefined }, now - 21 * 86_400_000 + 10)),
    ]
    const [mine] = await insertClicks(t, p.artifactId, 1, {}, now - 1000)
    const [loose] = await insertClicks(t, p.artifactId, 1, { machineId: undefined }, now - 500)
    const offered = async (args: Record<string, unknown>) =>
      (await m.as.query(api.delivery.inboxPage, { listening: [], after: [], ...args } as never)).clicks.map((c) => c.id)
    expect(await offered({ held: [{ ...SESSION, since }] })).toEqual([mine, loose])
    // Asked for in no way, nothing is offered, and asked for as here and listening, the oldest are, as always
    expect(await offered({})).toEqual([])
    expect(await offered({ listening: [SESSION] })).toEqual(old.slice(0, 2))
    expect(await offered({ listening: [SESSION], held: [{ ...SESSION, since }] })).toEqual(old.slice(0, 2))
    // The older ones are still waiting, for `it wait` and the site
    expect((await m.as.query(api.delivery.waitingFor, { session: SESSION })).map((c) => c.id)).toEqual(expect.arrayContaining([...old, mine, loose]))
  })

  test('the conversations held in threads are read within the forty a machine listens for, after the ones that are here', async () => {
    const t = backend()
    await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const listening = Array.from({ length: 39 }, (_, n) => ({ harness: 'codex', id: `here-${n}` }))
    const held = ['a', 'b'].map((id) => ({ harness: 'claude-code', id: `held-${id}`, since: Date.now() - 60_000 }))
    const p = await publish(m, 'plan', { session: SESSION })
    const clicks: string[] = []
    for (const s of [...listening, ...held]) clicks.push(...(await insertClicks(t, p.artifactId, 1, { harness: s.harness, sessionId: s.id })))
    const { clicks: offered } = await m.as.query(api.delivery.inboxPage, { listening, held, after: [] })
    expect(offered.map((c) => c.id).sort()).toEqual(clicks.slice(0, 40).sort())
  })

  test('an attended click behind eight timer clicks has a place in the first reopening batch', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const p = await publish(m, 'plan', { session: SESSION })
    await t.run((ctx) => ctx.db.patch(m.id, { wanted: ['claude-code'], harnesses: [{ id: 'claude-code', addon: 'connected' }] }))
    await alice.browser.mutation(api.machines.wake, { machineId: m.id, harness: 'claude-code', on: true })
    const timers = await insertClicks(t, p.artifactId, 8, { attended: false }, Date.now() - 1000)
    const [attended] = await insertClicks(t, p.artifactId, 1, { attended: true })
    const { clicks } = await m.as.query(api.delivery.inboxPage, { listening: [], queues: ['claude-code'], after: [] })
    expect(clicks.map((c) => c.id)).toEqual([...timers.slice(0, 7), attended])
    expect(await m.as.mutation(api.delivery.claim, { ids: clicks.map((c) => c.id), for: SESSION })).toEqual(clicks.map((c) => c.id))
    expect((await m.as.query(api.delivery.inboxPage, { listening: [], queues: ['claude-code'], after: [] })).clicks.map((c) => c.id)).toEqual([timers[7]])
  })

  test('a Codex conversation is offered as many clicks as one reopening carries where Auto-wake is on for Codex, and two where Codex’s queue alone takes them', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const thread = { harness: 'codex', id: 'thread-studio' }
    const p = await publish(m, 'studio', { session: thread })
    const made = await insertClicks(t, p.artifactId, 5, { attended: true }, Date.now() - 1000)
    const offered = async () => (await m.as.query(api.delivery.inboxPage, { listening: [], queues: ['codex'], after: [] })).clicks.map((c) => c.id)
    await t.run((ctx) => ctx.db.patch(m.id, { wanted: ['codex'], harnesses: [{ id: 'codex', addon: 'connected' }], wakesOff: ['codex'] }))
    expect(await offered()).toEqual(made.slice(0, 2))
    // Three things done in the last seconds of a reopened turn, and two more, go in the one reopening that follows it
    await alice.browser.mutation(api.machines.wake, { machineId: m.id, harness: 'codex', on: true })
    expect(await offered()).toEqual(made)
  })

  test('a deleted cursor and new earlier conversations do not reset discovery before it rolls over', async () => {
    const t = backend()
    await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const made: { harness: string; id: string }[] = []
    for (let n = 0; n < 26; n++) {
      const of = { harness: 'codex', id: `thread-${String(n).padStart(2, '0')}` }
      const p = await publish(m, `page-${n}`, { session: of })
      await insertClicks(t, p.artifactId, 2)
      made.push(of)
    }
    const first = await m.as.query(api.delivery.inboxPage, { listening: [], queues: ['codex'], after: [] })
    expect(first.after).toEqual([{ harness: 'codex', id: 'thread-11' }])
    await m.as.mutation(api.artifacts.remove, { slug: 'page-11' })
    const early = await publish(m, 'new-early', { session: { harness: 'codex', id: 'a-new' } })
    await insertClicks(t, early.artifactId, 1)
    const second = await m.as.query(api.delivery.inboxPage, { listening: [], queues: ['codex'], after: first.after })
    expect(second.clicks.map((c) => c.session)).toEqual(made.slice(12, 24).flatMap((s) => [s, s]))
    const third = await m.as.query(api.delivery.inboxPage, { listening: [], queues: ['codex'], after: second.after })
    expect(third.clicks.map((c) => c.session)).toEqual(made.slice(24).flatMap((s) => [s, s]))
    expect(third.after).toEqual([{ harness: 'codex', id: '' }])
    const rolled = await m.as.query(api.delivery.inboxPage, { listening: [], queues: ['codex'], after: third.after })
    expect(rolled.clicks[0]?.artifact).toBe('new-early')
  })

  test.each([true, undefined])('attended discovery finds both stored forms beyond timer clicks and respects stops, attended: %s', async (attended) => {
    const t = backend()
    await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const now = Date.now()
    const p = await publish(m, 'plan', { session: SESSION })
    await t.run((ctx) =>
      ctx.db.patch(m.id, { wakes: [{ harness: SESSION.harness, since: now }], stops: [{ harness: SESSION.harness, sessionId: SESSION.id, at: now - 100 }] }),
    )
    await insertClicks(t, p.artifactId, 1, { attended }, now - 101)
    const timers = await insertClicks(t, p.artifactId, 80, { attended: false }, now)
    const [attendedId] = await insertClicks(t, p.artifactId, 1, { attended }, now + 100)
    const answer = await m.as.query(api.delivery.inboxPage, { listening: [], queues: [SESSION.harness], after: [] })
    expect(answer.clicks.map((c) => c.id)).toEqual([...timers.slice(0, 7), attendedId])
  })

  test('a queue with large old clicks still offers a recent conversation in its original order on every asking', async () => {
    const t = backend()
    await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const queues = ['codex', 'claude-code', 'pi', 'opencode', 'hermes']
    const now = Date.now()
    const payload = JSON.stringify({ text: 'x'.repeat(LIMITS.actionPayloadBytes - 11) })
    expect(new TextEncoder().encode(payload).length).toBe(LIMITS.actionPayloadBytes)
    await t.run(async (ctx) => {
      await ctx.db.patch(m.id, { wakes: queues.slice(1).map((harness) => ({ harness, since: now - 10_000 })), wakesOff: ['codex'] })
    })
    const put = async (id: string, count: number, at: number) => {
      const p = await publish(m, id, { session: { harness: 'codex', id } })
      return insertClicks(t, p.artifactId, count, { payload }, at)
    }
    await put('b-closed', 40, now - 3000)
    const recent = await put('c-deliverable', 20, now - 100)
    for (let i = 0; i < 12; i++) await put(`a-middle-${i}`, 1, now - 1500)
    const ask = () => inbox(m, [], queues)
    const first = await ask()
    expect(first.filter((c) => c.session?.id === 'c-deliverable').map((c) => c.id)).toEqual(recent.slice(0, 2))
    expect((await ask()).map((c) => c.id)).toEqual(first.map((c) => c.id))
    const pending = await t.run((ctx) => ctx.db.query('actions').collect())
    for (const id of new Set(first.map((c) => c.session?.id))) {
      const returned = first.filter((c) => c.session?.id === id)
      expect(returned.map((c) => c.id)).toEqual(
        pending
          .filter((c) => c.sessionId === id)
          .slice(0, returned.length)
          .map((c) => c._id),
      )
    }
  })

  test('every conversation a connector may name is looked at, not only the first twenty', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const sessions = Array.from({ length: 40 }, (_, i) => ({ harness: 'claude-code', id: `sess-${String(i).padStart(2, '0')}` }))
    const last = await publish(m, 'last', { session: sessions[39] })
    const { actionId } = await alice.browser.mutation(api.actions.submit, {
      artifactId: last.artifactId,
      displayKey: displayKey('alice'),
      envelope: envelope('click-0001'),
    })
    expect((await inbox(m, sessions)).map((c) => c.id)).toEqual([actionId])
  })

  test('a harness’s own queue is offered the oldest clicks of each conversation, however many one of them has', async () => {
    const t = backend()
    await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const p = await publish(m, 'plan', { session: { harness: 'codex', id: 'thread-1' } })
    const ids = await insertClicks(t, p.artifactId, 25)
    const other = await publish(m, 'other', { session: { harness: 'codex', id: 'thread-2' } })
    const late = await insertClicks(t, other.artifactId, 2, {}, Date.now() + 60_000)
    // Three hundred clicks for a conversation that takes none would not change this either
    expect((await inbox(m, [], ['codex'])).map((c) => c.id)).toEqual([...ids.slice(0, 2), ...late])
  })

  test('setting a click aside does not take it from another machine that holds it now', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const laptop = await machineOf(t, 'alice')
    const server = await machineOf(t, 'alice', 'server')
    const p = await publish(laptop, 'plan', { session: { harness: 'codex', id: 'thread-1' } })
    const { actionId } = await alice.browser.mutation(api.actions.submit, {
      artifactId: p.artifactId,
      displayKey: displayKey('alice'),
      envelope: envelope('click-0001'),
    })
    // The laptop's lease runs out while its command is still running, and the server takes the click
    await laptop.as.mutation(api.delivery.claim, { ids: [actionId] })
    await vi.advanceTimersByTimeAsync(LEASE_MS + 1000)
    await t.mutation(internal.delivery.reap, {})
    expect(await server.as.mutation(api.delivery.claim, { ids: [actionId] })).toEqual([actionId])
    // It says so, so that the laptop asks again later and does not take the click for set aside
    expect(await laptop.as.mutation(api.delivery.park, { id: actionId })).toBe(false)
    expect(await t.run((ctx) => ctx.db.get(actionId))).toMatchObject({ delivery: 'leased', leaseMachineId: server.id, machineId: laptop.id })
    // Once nobody holds it, it can be set aside
    await server.as.mutation(api.delivery.release, { id: actionId })
    expect(await laptop.as.mutation(api.delivery.park, { id: actionId })).toBe(true)
    expect((await t.run((ctx) => ctx.db.get(actionId)))?.machineId).toBeUndefined()
  })

  test('a connector about to deliver into a conversation cannot take a click that has since gone to another', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const laptop = await machineOf(t, 'alice')
    const server = await machineOf(t, 'alice', 'server')
    const p = await publish(laptop, 'plan', { session: { harness: 'codex', id: 'thread-1' } })
    const { actionId } = await alice.browser.mutation(api.actions.submit, {
      artifactId: p.artifactId,
      displayKey: displayKey('alice'),
      envelope: envelope('click-0001'),
    })
    // The page is taken over while the click stands in the laptop's own line for Codex
    await publish(server, 'plan', { session: { harness: 'codex', id: 'thread-9' }, take: true })
    await settle(t)
    expect(await laptop.as.mutation(api.delivery.claim, { ids: [actionId], for: { harness: 'codex', id: 'thread-1' } })).toEqual([])
    expect(await server.as.mutation(api.delivery.claim, { ids: [actionId], for: { harness: 'codex', id: 'thread-1' } })).toEqual([])
    expect(await server.as.mutation(api.delivery.claim, { ids: [actionId], for: { harness: 'codex', id: 'thread-9' } })).toEqual([actionId])
  })

  test('a conversation waiting for its own clicks is not held up by any number of clicks for others', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const mine = await publish(m, 'mine', { session: SESSION })
    const { actionId } = await alice.browser.mutation(api.actions.submit, {
      artifactId: mine.artifactId,
      displayKey: displayKey('alice'),
      envelope: envelope('click-0001'),
    })
    const other = await publish(m, 'other', { session: { harness: 'claude-code', id: 'sess-2' } })
    await insertClicks(t, other.artifactId, 60, {}, Date.now() + 1000)
    expect((await m.as.query(api.delivery.allWaiting, {})).some((c) => c.id === actionId)).toBe(false)
    expect((await m.as.query(api.delivery.waitingFor, { session: SESSION })).map((c) => c.id)).toEqual([actionId])
    // Nor is what `it actions` lists for the conversation
    expect((await m.as.query(api.delivery.allWaiting, { for: SESSION })).map((c) => c.id)).toEqual([actionId])
  })

  test('nor by any number waiting for a conversation of the same name on another of the person’s machines, which are that machine’s to take', async () => {
    const t = backend()
    await person(t, 'alice')
    const desk = await machineOf(t, 'alice', 'desk')
    const laptop = await machineOf(t, 'alice', 'laptop')
    const theirs = await publish(desk, 'theirs', { session: SESSION })
    const mine = await publish(laptop, 'mine', { session: SESSION })
    const now = Date.now()
    // Fifty that are older, on the desk's page, and the desk is asleep
    await insertClicks(t, theirs.artifactId, 50, {}, now - 60_000)
    const [here] = await insertClicks(t, mine.artifactId, 1, {}, now)
    const waiting = async () => (await laptop.as.query(api.delivery.waitingFor, { session: SESSION })).map((c) => c.id)
    expect(await waiting()).toEqual([here])
    expect(await laptop.as.mutation(api.delivery.claim, { ids: [here as never], for: SESSION })).toEqual([here])
    await laptop.as.mutation(api.delivery.release, { id: here as never })
    // What this machine set aside waits for it still, and so does what is addressed to no machine: oldest first, whichever of the three it is
    const [aside] = await insertClicks(t, mine.artifactId, 1, { machineId: undefined, parkedBy: laptop.id }, now - 2000)
    const [loose] = await insertClicks(t, mine.artifactId, 1, { machineId: undefined }, now - 1000)
    expect(await waiting()).toEqual([aside, loose, here])
    // The desk's own waiter has the desk's, and no more than one asking gives
    expect((await desk.as.query(api.delivery.waitingFor, { session: SESSION })).length).toBe(50)
    // What is listed for the conversation on the laptop is those same three, newest first, and none of the desk's
    expect((await laptop.as.query(api.delivery.allWaiting, { for: SESSION })).map((c) => c.id)).toEqual([here, loose, aside])
  })

  test('more than a batch of expired leases is put back in one go', async () => {
    const t = backend()
    await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const p = await publish(m, 'plan', { session: SESSION })
    await insertClicks(t, p.artifactId, 130, { delivery: 'leased', leaseMachineId: m.id, leaseExpiresAt: Date.now() + 1000 })
    await vi.advanceTimersByTimeAsync(5000)
    await t.mutation(internal.delivery.reap, {})
    await settle(t)
    expect((await t.run((ctx) => ctx.db.query('actions').collect())).filter((x) => x.delivery === 'pending').length).toBe(130)
  })

  test('a click that waited a week and was then handed over is kept a week from the hand-over', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const p = await publish(m, 'plan', { session: SESSION })
    const { actionId } = await alice.browser.mutation(api.actions.submit, {
      artifactId: p.artifactId,
      displayKey: displayKey('alice'),
      envelope: envelope('click-0001'),
    })
    await vi.advanceTimersByTimeAsync(8 * 86_400_000)
    await m.as.mutation(api.delivery.handedOff, { id: actionId, route: 'manual' })
    await vi.advanceTimersByTimeAsync(86_400_000)
    await t.mutation(internal.retention.sweepActions, {})
    expect((await t.run((ctx) => ctx.db.query('actions').collect())).length).toBe(1)
    await vi.advanceTimersByTimeAsync(7 * 86_400_000)
    await t.mutation(internal.retention.sweepActions, {})
    expect((await t.run((ctx) => ctx.db.query('actions').collect())).length).toBe(0)
  })

  test.each([60, 450])('deleting a page clears its %s notices so an older live notice can be shown and dismissed', async (count) => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const live = await publish(m, 'live')
    const dead = await publish(m, 'dead')
    const kept = await m.as.mutation(api.notifications.send, { text: 'Still useful', slug: 'live' })
    await t.run(async (ctx) => {
      const page = (await ctx.db.get(dead.artifactId))!
      for (let i = 0; i < count; i++) {
        await ctx.db.insert('notifications', { userId: page.userId, artifactId: dead.artifactId, text: 'Gone', sticky: false, createdAt: Date.now() + i + 1 })
      }
      for (let i = 0; i < 300; i++) {
        await ctx.db.insert('notifications', {
          userId: page.userId,
          text: 'Dismissed',
          sticky: false,
          createdAt: Date.now() + count + i + 1,
          dismissedAt: Date.now(),
        })
      }
    })
    await alice.browser.mutation(api.artifacts.remove, { artifactId: dead.artifactId })
    await settle(t)
    const listed = await alice.browser.query(api.notifications.list, { key: displayKey('alice') })
    expect(listed.map((n) => n.id)).toEqual([kept.id])
    expect(await t.run(async (ctx) => (await ctx.db.query('notifications').collect()).filter((n) => n.artifactId === dead.artifactId))).toEqual([])
    expect(await t.run((ctx) => ctx.db.get(live.artifactId))).not.toBeNull()
    await alice.browser.mutation(api.notifications.dismiss, { key: displayKey('alice'), ids: [kept.id] })
    expect(await alice.browser.query(api.notifications.list, { key: displayKey('alice') })).toEqual([])
  })

  test('a deleted page cannot be pushed while its old notices wait beyond the immediate cleanup batch', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const dead = await publish(m, 'dead')
    await alice.browser.mutation(api.push.subscribe, { key: displayKey('alice'), endpoint: PUSH('phone'), p256dh: 'p', auth: 'a' })
    await vi.advanceTimersByTimeAsync(200_000)
    const notices = await t.run(async (ctx) => {
      const p = (await ctx.db.get(dead.artifactId))!
      const ids = []
      for (let i = 0; i < 601; i++)
        ids.push(await ctx.db.insert('notifications', { userId: p.userId, artifactId: p._id, text: 'Gone', sticky: false, createdAt: Date.now() + i }))
      return ids
    })
    const newest = notices.at(-1)!
    const oldest = notices[0]!
    const still = (notificationId: typeof oldest) => t.query(internal.push._still, { notificationId, displayId: alice.display.id, endpoint: PUSH('phone') })
    for (const notificationId of [oldest, newest]) {
      expect((await t.query(internal.push._targets, { notificationId, now: Date.now() }))?.url).toBe('/p/dead')
      expect(await still(notificationId)).toBe(true)
    }
    await alice.browser.mutation(api.artifacts.remove, { artifactId: dead.artifactId })
    // Timers have not advanced. The oldest notice is still stored and was not dismissed by the immediate batch.
    expect((await t.run((ctx) => ctx.db.get(oldest)))?.dismissedAt).toBeUndefined()
    expect((await t.run((ctx) => ctx.db.get(newest)))?.dismissedAt).toBe(Date.now())
    for (const notificationId of [oldest, newest]) {
      expect(await t.query(internal.push._targets, { notificationId, now: Date.now() })).toBeNull()
      expect(await still(notificationId)).toBe(false)
      expect(await t.action(internal.push.deliver, { notificationId })).toBe(0)
    }
    expect(sender.asked).toHaveLength(0)
    const independent = await m.as.mutation(api.notifications.send, { text: 'Still useful' })
    expect((await t.query(internal.push._targets, { notificationId: independent.id, now: Date.now() }))?.url).toBe('/')
    expect(await still(independent.id)).toBe(true)
    await settle(t)
    expect(await t.run((ctx) => ctx.db.get(oldest))).toBeNull()
  })

  test('a page deleted during push delivery is not sent to the remaining displays before its older notices are purged', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const p = await publish(m, 'plan')
    const phoneKey = 'alice-phone-key-0001'
    await alice.browser.mutation(api.displays.register, { key: phoneKey, userAgent: 'Phone' })
    for (const key of [displayKey('alice'), phoneKey]) await alice.browser.mutation(api.push.subscribe, { key, endpoint: PUSH(key), p256dh: 'p', auth: 'a' })
    await vi.advanceTimersByTimeAsync(200_000)
    const notificationId = await t.run(async (ctx) => {
      const userId = (await ctx.db.get(p.artifactId))!.userId
      const n = await ctx.db.insert('notifications', { userId, artifactId: p.artifactId, text: 'Old', sticky: false, createdAt: Date.now() })
      for (let i = 0; i < 301; i++)
        await ctx.db.insert('notifications', { userId, artifactId: p.artifactId, text: 'Newer', sticky: false, createdAt: Date.now() + i + 1 })
      return n
    })
    expect((await t.query(internal.push._targets, { notificationId, now: Date.now() }))?.targets).toHaveLength(2)
    sender.whileSending = async () => {
      await alice.browser.mutation(api.artifacts.remove, { artifactId: p.artifactId })
    }
    expect(await t.action(internal.push.deliver, { notificationId })).toBe(1)
    expect(sender.asked).toHaveLength(1)
    expect((await t.run((ctx) => ctx.db.get(notificationId)))?.dismissedAt).toBeUndefined()
    await settle(t)
  })

  test('a tray holds what is for its display, however much is addressed elsewhere or was dismissed since', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const phoneKey = 'alice-phone-key-0001'
    const phone = await alice.browser.mutation(api.displays.register, { key: phoneKey, userAgent: 'iPhone Safari/605' })
    const old = await m.as.mutation(api.notifications.send, { text: 'an old one for the laptop' })
    await vi.advanceTimersByTimeAsync(1000)
    const user = (await t.run((ctx) => ctx.db.query('users').collect()))[0]!
    await t.run(async (ctx) => {
      for (let i = 0; i < 250; i++)
        await ctx.db.insert('notifications', {
          userId: user._id,
          text: `for the phone ${i}`,
          displayId: phone.id as never,
          sticky: false,
          createdAt: Date.now() + i,
        })
      for (let i = 0; i < 250; i++)
        await ctx.db.insert('notifications', {
          userId: user._id,
          text: `gone ${i}`,
          sticky: false,
          createdAt: Date.now() + 1000 + i,
          dismissedAt: Date.now() + 2000,
        })
    })
    expect((await alice.browser.query(api.notifications.list, { key: displayKey('alice') })).map((n) => n.id)).toEqual([old.id])
    // The phone's own tray holds its newest sixty, newest first, with the one for every display behind them
    const onPhone = await alice.browser.query(api.notifications.list, { key: phoneKey })
    expect([onPhone.length, onPhone[0]?.text, onPhone.some((n) => n.id === old.id)]).toEqual([60, 'for the phone 249', false])
  })

  test('nothing is pushed to a display forgotten while the push was on its way, and a refused subscription takes only itself', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const phoneKey = 'alice-phone-key-0001'
    const phone = (await paired(t, 'alice', 'screen', phoneKey, 'iPhone Safari/605')).display
    await alice.browser.mutation(api.push.subscribe, { key: phoneKey, endpoint: PUSH('phone'), p256dh: 'p', auth: 'a' })
    await vi.advanceTimersByTimeAsync(200_000)
    const n = await m.as.mutation(api.notifications.send, { text: 'private' })
    const still = () => t.query(internal.push._still, { notificationId: n.id, displayId: phone.id, endpoint: PUSH('phone') })
    expect(await still()).toBe(true)
    // The push service refuses the old subscription after the browser has made a new one: the new one stays
    await alice.browser.mutation(api.push.subscribe, { key: phoneKey, endpoint: PUSH('phone-2'), p256dh: 'p', auth: 'a' })
    expect(await still()).toBe(false)
    await t.mutation(internal.push._pushed, { notificationId: n.id, sent: [], gone: [{ displayId: phone.id, endpoint: PUSH('phone') }] })
    expect((await alice.browser.query(api.displays.list, {})).find((d) => d.id === phone.id)?.push).toBe(true)
    // Forgotten while a send to another display was under way: this one is not sent to any more
    await alice.browser.mutation(api.displays.forget, { displayId: phone.id })
    expect(await t.query(internal.push._still, { notificationId: n.id, displayId: phone.id, endpoint: PUSH('phone-2') })).toBe(false)
    expect(await t.action(internal.push.deliver, { notificationId: n.id })).toBe(0)
    expect(sender.asked).toHaveLength(0)
  })

  test('a machine that gives up on a publish gets its share of the quota back at once, and what reached storage is removed', async () => {
    const t = backend()
    await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const begun = await m.as.action(api.publish.begin, { title: 'Upload will fail', files: page })
    expect(await totals(t)).toMatchObject({ stagingCount: 1, stagingBytes: 100 })
    await m.as.mutation(api.publish.abandon, { artifactId: begun.artifactId, version: begun.version })
    expect(await totals(t)).toMatchObject({ stagingCount: 0, stagingBytes: 0 })
    expect(await t.run(async (ctx) => [(await ctx.db.query('artifacts').collect()).length, (await ctx.db.query('versions').collect()).length])).toEqual([0, 0])
    // Removed now, and again once the upload grant has run out
    expect((await t.run((ctx) => ctx.db.query('contentJobs').collect())).map((j) => j.op)).toEqual(['delete', 'delete'])
    await settle(t)
    expect(content.calls.filter((c) => c.op === 'delete').map((c) => c.body.prefix)).toEqual([expect.stringMatching(/\/1\/$/), expect.stringMatching(/\/1\/$/)])
    // A live version cannot be abandoned, and neither can someone else's
    const live = await publish(m, 'plan')
    await m.as.mutation(api.publish.abandon, { artifactId: live.artifactId, version: live.version })
    expect((await t.run((ctx) => ctx.db.query('artifacts').collect())).map((a) => a.currentVersion)).toEqual([1])
    await person(t, 'bob')
    const bobs = await machineOf(t, 'bob')
    await m.as.action(api.publish.begin, { slug: 'plan', title: 'second', files: page })
    await bobs.as.mutation(api.publish.abandon, { artifactId: live.artifactId, version: 2 })
    expect(await totals(t)).toMatchObject({ stagingCount: 1 })
    // A page deleted and made again under the same name is another page: giving up on a
    // publish of the first does not touch the second
    const first = await m.as.action(api.publish.begin, { slug: 'reused', title: 'first', files: page })
    await m.as.mutation(api.publish.abandon, { artifactId: first.artifactId, version: first.version })
    const second = await m.as.action(api.publish.begin, { slug: 'reused', title: 'second', files: page })
    await m.as.mutation(api.publish.abandon, { artifactId: first.artifactId, version: first.version })
    expect(await t.run((ctx) => ctx.db.get(second.artifactId))).not.toBeNull()
  })

  test('a publish that could not be prepared has its folder emptied, in case the declaration was stored all the same', async () => {
    const t = backend()
    await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    content.stageOk = false
    expect(await code(m.as.action(api.publish.begin, { title: 'New page', files: page }))).toBe('unavailable')
    await settle(t)
    expect(content.calls.filter((c) => c.op === 'delete').length).toBe(2)
  })

  test('a click on a page that never went live is given back to the person’s count when the page is cleared away', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const begun = await m.as.action(api.publish.begin, { slug: 'plan', title: 'Never finished', files: page })
    const sent = await m.as.mutation(api.notifications.send, { text: 'Approve?', slug: 'plan', buttons: [{ label: 'Yes', action: 'yes' }] })
    await alice.browser.mutation(api.notifications.answer, { id: sent.id, action: 'yes', displayKey: displayKey('alice') })
    expect(await totals(t)).toMatchObject({ waiting: 1 })
    await m.as.mutation(api.publish.abandon, { artifactId: begun.artifactId, version: begun.version })
    await settle(t)
    expect(await totals(t)).toMatchObject({ waiting: 0 })
    expect(await t.run(async (ctx) => (await ctx.db.query('actions').collect()).length)).toBe(0)
  })

  test('state is limited by how much is written as well as how often, for a page and for an agent', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const p = await publish(m, 'plan')
    const big = JSON.stringify({ blob: 'x'.repeat(500 * 1024) })
    const results = []
    for (let i = 0; i < 20; i++) results.push(await code(m.as.mutation(api.state.patch, { slug: 'plan', patch: big, replace: true })))
    // Sixteen writes of half a megabyte fit in one page's allowance; the next is told to wait
    expect([results.filter((r) => r === 'ok').length, results.at(-1)]).toEqual([16, 'rate_limited'])
    // A page's own store takes values of modest size only
    const set = (value: string) => code(alice.browser.mutation(api.state.storeSet, { artifactId: p.artifactId, key: 'k', value }))
    expect(await set(JSON.stringify('y'.repeat(LIMITS.storeValueBytes)))).toBe('limit')
    await vi.advanceTimersByTimeAsync(600_000)
    expect(await set('"small"')).toBe('ok')
  })

  test('a sign-out token that could not be dealt with is answered as trouble, not as a bad token', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const { token } = await alice.browser.action(api.displays.signOutToken, { key: displayKey('alice') })
    const present = () => t.fetch('/display/signout', { method: 'POST', body: JSON.stringify({ token }), headers: { 'content-type': 'application/json' } })
    // The backend's key cannot be read: the browser must keep its token and come back
    const [key] = await t.run((ctx) => ctx.db.query('signingKeys').collect())
    await t.run((ctx) => ctx.db.patch(key!._id, { publicJwk: null }))
    expect((await present()).status).toBe(503)
    expect(((await t.run((ctx) => ctx.db.get(alice.display.id as never))) as any).epoch).toBe(0)
    // When it can be read again, the same token does what it is for
    await t.run((ctx) => ctx.db.patch(key!._id, { publicJwk: key!.publicJwk }))
    expect((await present()).status).toBe(200)
    expect(((await t.run((ctx) => ctx.db.get(alice.display.id as never))) as any).epoch).toBe(1)
  })

  test('the site can tell a sign-out the content service has confirmed from one it has only been promised', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const bob = await person(t, 'bob')
    content.failNext = 1
    const { job } = await alice.browser.mutation(api.displays.signOut, { key: displayKey('alice') })
    expect(await alice.browser.query(api.displays.signOutConfirmed, { job })).toBe(false)
    await t.finishInProgressScheduledFunctions()
    // The content service refused the first time: still only promised
    expect(await alice.browser.query(api.displays.signOutConfirmed, { job })).toBe(false)
    await settle(t)
    expect(await alice.browser.query(api.displays.signOutConfirmed, { job })).toBe(true)
    // Nobody else learns anything from a job's id
    content.failNext = 5
    const again = await alice.browser.mutation(api.displays.signOut, { key: displayKey('alice') })
    expect(await bob.browser.query(api.displays.signOutConfirmed, { job: again.job })).toBe(true)
    expect(await alice.browser.query(api.displays.signOutConfirmed, { job: again.job })).toBe(false)
  })

  test('an export asks for the pieces that belong to no one page by whose export it is, and lists every machine', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const bob = await person(t, 'bob')
    const user = (await t.run((ctx) => ctx.db.query('users').collect()))[0]!
    await t.run(async (ctx) => {
      for (let i = 0; i < 230; i++)
        await ctx.db.insert('machines', {
          userId: user._id,
          name: `old ${i}`,
          publicKey: KEY,
          createdAt: Date.now(),
          lastSeenAt: Date.now(),
          revoked: true,
          revokedAt: Date.now(),
        } as never)
    })
    const start = await alice.browser.mutation(api.account.exportStart, {})
    let cursor: string | null = null
    let total = 0
    for (let i = 0; i < 10; i++) {
      const batch: { machines: unknown[]; next: string | null } = await alice.browser.query(api.account.exportMachines, { owner: start.owner, cursor })
      total += batch.machines.length
      if (batch.next === null) break
      cursor = batch.next
    }
    expect(total).toBe(230)
    // The same browser has been paired for someone else since: nothing of theirs is handed to this export
    expect(await code(bob.browser.query(api.account.exportNotifications, { owner: start.owner, cursor: null }))).toBe('not_found')
    expect(await code(bob.browser.query(api.account.exportMachines, { owner: start.owner, cursor: null }))).toBe('not_found')
  })

  test('every person whose erasing stood still gets a turn, however many there are', async () => {
    const t = backend()
    await t.run(async (ctx) => {
      for (let i = 0; i < 45; i++) await ctx.db.insert('users', { subject: `user_gone_${i}`, createdAt: Date.now(), deletedAt: Date.now() } as never)
    })
    await vi.advanceTimersByTimeAsync(2 * 3_600_000)
    await t.mutation(internal.retention.resumeDeletions, {})
    await settle(t)
    expect((await t.run((ctx) => ctx.db.query('users').collect())).length).toBe(0)
    // One last job each, asked once, however often the purge ran
    expect(content.calls.filter((c) => c.op === 'delete' && /^u\/[^/]+\/$/.test(c.body.prefix)).length).toBe(45)
  })

  test('deleting pages is rate limited', async () => {
    const t = backend()
    await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    for (let i = 0; i < 70; i++) {
      await publish(m, `page-${i}`)
      await vi.advanceTimersByTimeAsync(2500)
    }
    const results = []
    for (let i = 0; i < 70; i++) results.push(await code(m.as.mutation(api.artifacts.remove, { slug: `page-${i}` })))
    expect([results.filter((r) => r === 'ok').length, results.at(-1)]).toEqual([60, 'rate_limited'])
  })

  test('more unfinished publishes than one batch are all cleared', async () => {
    const t = backend()
    await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    for (let i = 0; i < 25; i++) await m.as.action(api.publish.begin, { slug: `page-${i}`, title: 'Never finished', files: page })
    expect(await totals(t)).toMatchObject({ stagingCount: 25 })
    await vi.advanceTimersByTimeAsync(3_700_000)
    await t.mutation(internal.retention.sweepStaging, {})
    await settle(t)
    expect(await t.run(async (ctx) => [(await ctx.db.query('artifacts').collect()).length, (await ctx.db.query('versions').collect()).length])).toEqual([0, 0])
    expect(await totals(t)).toMatchObject({ stagingCount: 0, stagingBytes: 0 })
  })

  test('the moment a page is taken over, its old conversation cannot claim a click on it any more, even before the click is addressed afresh', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const laptop = await machineOf(t, 'alice')
    const server = await machineOf(t, 'alice', 'server')
    const old = { harness: 'codex', id: 'thread-1' }
    const next = { harness: 'codex', id: 'thread-9' }
    const p = await publish(laptop, 'plan', { session: old })
    const submit = (id: string) =>
      alice.browser.mutation(api.actions.submit, { artifactId: p.artifactId, displayKey: displayKey('alice'), envelope: envelope(id) })
    const first = await submit('click-0001')
    const second = await submit('click-0002')
    // The laptop is in the middle of its last try at the second click when the page changes hands
    await laptop.as.mutation(api.delivery.claim, { ids: [second.actionId], for: old })
    const begun = await server.as.action(api.publish.begin, { slug: 'plan', title: 'x', files: page, session: next, take: true })
    await server.as.action(api.publish.finish, { artifactId: begun.artifactId, version: begun.version })
    // Nothing scheduled has run yet: the first click still carries its old address
    expect((await t.run((ctx) => ctx.db.get(first.actionId)))?.sessionId).toBe('thread-1')
    expect(await laptop.as.mutation(api.delivery.claim, { ids: [first.actionId], for: old })).toEqual([])
    expect(await server.as.mutation(api.delivery.claim, { ids: [first.actionId], for: next })).toEqual([first.actionId])
    // The laptop's try fails and it sets the click aside: it goes to the page's new owner instead
    await settle(t)
    await laptop.as.mutation(api.delivery.park, { id: second.actionId })
    expect(await t.run((ctx) => ctx.db.get(second.actionId))).toMatchObject({ delivery: 'pending', machineId: server.id, sessionId: 'thread-9' })
    expect((await inbox(server, [], ['codex'])).map((c) => c.id)).toEqual([second.actionId])
  })

  test('nothing is pushed for a person once everything of theirs is being erased', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    await alice.browser.mutation(api.push.subscribe, { key: displayKey('alice'), endpoint: PUSH('alive'), p256dh: 'p', auth: 'a' })
    await vi.advanceTimersByTimeAsync(200_000)
    const n = await m.as.mutation(api.notifications.send, { text: 'private' })
    await alice.browser.mutation(api.account.requestDeletion, { confirm: 'erase everything', user: alice.user })
    expect(await t.query(internal.push._targets, { notificationId: n.id, now: Date.now() })).toBeNull()
    expect(await t.query(internal.push._still, { notificationId: n.id, displayId: alice.display.id, endpoint: PUSH('alive') })).toBe(false)
    expect(await t.action(internal.push.deliver, { notificationId: n.id })).toBe(0)
    expect(sender.asked).toHaveLength(0)
  })

  test('the state a page is first published with is counted by size like any other write of it', async () => {
    const t = backend()
    await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const big = JSON.stringify({ blob: 'x'.repeat(500 * 1024) })
    // Ten writes of half a megabyte to one page use up five of the person's sixteen megabytes
    await publish(m, 'plan')
    for (let i = 0; i < 10; i++) await m.as.mutation(api.state.patch, { slug: 'plan', patch: big, replace: true })
    const results = []
    for (let i = 0; i < 26; i++) {
      const r = await m.as.action(api.publish.begin, { slug: `draft-${i}`, title: 'Never finished', files: page, state: big }).then(
        (b) => m.as.mutation(api.publish.abandon, { artifactId: b.artifactId, version: b.version }).then(() => 'ok'),
        (e) => refusalCode(e),
      )
      results.push(r)
    }
    // Twenty-two more half-megabyte states fit in what is left, though each draft was given up at once
    expect([results.filter((r) => r === 'ok').length, results.at(-1)]).toEqual([22, 'rate_limited'])
  })

  test('the backend makes its signing key the first time one is needed, keeps it, and gives out only its public half', async () => {
    const t = backend()
    const keys = async (of: T) => ((await (await of.fetch('/.well-known/jwks.json')).json()) as { keys: Record<string, string>[] }).keys
    expect(await t.run((ctx) => ctx.db.query('signingKeys').collect())).toEqual([])
    const first = await keys(t)
    expect(first.length).toBe(1)
    expect(Object.keys(first[0]!).sort()).toEqual(['alg', 'crv', 'kid', 'kty', 'use', 'x', 'y'])
    // Everything it signs from then on is signed with that key, under its name
    const alice = await person(t, 'alice')
    const { token } = await alice.browser.action(api.displays.signOutToken, { key: displayKey('alice') })
    expect(JSON.parse(Buffer.from(token.split('.')[0]!, 'base64url').toString()).kid).toBe(first[0]!.kid)
    expect(await keys(t)).toEqual(first)
    // Two requests that each find no key yet end up with the same one
    const other = backend()
    const [a, b] = await Promise.all([keys(other), keys(other)])
    expect(a).toEqual(b)
    expect((await other.run((ctx) => ctx.db.query('signingKeys').collect())).length).toBe(1)
  })

  test('a mount made before a sign-out gets no ticket after it', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const p = await publish(await machineOf(t, 'alice'), 'plan')
    const before = await alice.browser.mutation(api.mounts.create, { artifactId: p.artifactId, displayKey: displayKey('alice') })
    await alice.browser.mutation(api.displays.signOut, { key: displayKey('alice') })
    expect(await code(alice.browser.action(api.mounts.ticket, { mountId: before.mountId }))).toBe('conflict')
    // One made after it is as good as ever, and carries the new number
    const after = await alice.browser.mutation(api.mounts.create, { artifactId: p.artifactId, displayKey: displayKey('alice') })
    const { ticket } = await alice.browser.action(api.mounts.ticket, { mountId: after.mountId })
    expect(JSON.parse(Buffer.from(ticket.split('.')[1]!, 'base64url').toString()).e).toBe(1)
  })

  test('the site is told the number its sign-out token raises the display to, and the number the display is at', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const kept = await alice.browser.action(api.displays.signOutToken, { key: displayKey('alice') })
    expect([kept.raisesTo, (await alice.browser.query(api.displays.mine, { key: displayKey('alice') }))?.epoch]).toEqual([1, 0])
    // Once the display is there, by whatever route, the kept token is spent: the site can see that
    await alice.browser.mutation(api.displays.signOut, { key: displayKey('alice') })
    expect((await alice.browser.query(api.displays.mine, { key: displayKey('alice') }))?.epoch).toBe(1)
  })

  test('after a computer is enrolled again, clicks on its earlier pages still reach the conversation that is listening there', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const first = await machineOf(t, 'alice')
    const p = await publish(first, 'plan', { session: SESSION })
    // The computer is enrolled again: the old machine is withdrawn and the computer gets a new identity
    await alice.browser.mutation(api.machines.revoke, { machineId: first.id })
    const again = await machineOf(t, 'alice', 'laptop again')
    const { actionId } = await alice.browser.mutation(api.actions.submit, {
      artifactId: p.artifactId,
      displayKey: displayKey('alice'),
      envelope: envelope('click-0001'),
    })
    expect((await inbox(again)).map((c) => c.id)).toEqual([actionId])
    expect(await again.as.mutation(api.delivery.claim, { ids: [actionId], for: SESSION })).toEqual([actionId])
    // A conversation that is not listening there is offered nothing
    await again.as.mutation(api.delivery.release, { id: actionId })
    expect(await inbox(again, [{ harness: 'claude-code', id: 'another' }])).toEqual([])
  })

  test('an erasing is for the person who asked for it, and for nobody the browser was paired for afterwards', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const bob = await person(t, 'bob')
    // Alice confirmed; by the time the request is sent, that browser is paired for Bob
    expect(await code(bob.browser.mutation(api.account.requestDeletion, { confirm: 'erase everything', user: alice.user }))).toBe('conflict')
    expect((await t.run((ctx) => ctx.db.query('users').collect())).every((u) => !u.deletedAt)).toBe(true)
  })

  test('one box ticked and another, in quick succession, are both kept', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    await Promise.all([
      alice.browser.mutation(api.machines.toggle, { machineId: m.id, harness: 'claude-code', on: true }),
      alice.browser.mutation(api.machines.toggle, { machineId: m.id, harness: 'codex', on: true }),
    ])
    await alice.browser.mutation(api.machines.toggle, { machineId: m.id, harness: 'pi', on: true })
    await alice.browser.mutation(api.machines.toggle, { machineId: m.id, harness: 'pi', on: false })
    expect((await m.as.query(api.machines.me, {})).wanted.sort()).toEqual(['claude-code', 'codex'])
    expect(await code(alice.browser.mutation(api.machines.toggle, { machineId: m.id, harness: 'emacs', on: true }))).toBe('invalid')
  })

  test('a page saving for itself on every keystroke uses up what pages may write, and nothing of what its agent may', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const p = await publish(m, 'plan', { state: JSON.stringify({ blob: 'x'.repeat(400 * 1024) }) })
    // A write of the page's is counted by what it changes, and the agent's large part is none of that
    const small = []
    for (let i = 0; i < 100; i++)
      small.push(await code(alice.browser.mutation(api.state.storeSet, { artifactId: p.artifactId, key: 'draft', value: `"${i}"` })))
    expect(small.every((r) => r === 'ok')).toBe(true)
    // Large values, written over and over, use up what the page may write
    const large = []
    for (let i = 0; i < 400 && large.at(-1) !== 'rate_limited'; i++)
      large.push(
        await code(alice.browser.mutation(api.state.storeSet, { artifactId: p.artifactId, key: 'draft', value: JSON.stringify(`${i}`.padEnd(30_000, 'y')) })),
      )
    expect(large.at(-1)).toBe('rate_limited')
    dropWhatAFailedCallScheduled()
    expect(await code(m.as.mutation(api.state.patch, { slug: 'plan', patch: '{"status":"still writable"}' }))).toBe('ok')
  })

  test('a display forgotten while a push to another display is on its way is not sent to', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const phoneKey = 'alice-phone-key-0001'
    const phone = (await paired(t, 'alice', 'screen', phoneKey, 'iPhone Safari/605')).display
    await alice.browser.mutation(api.push.subscribe, { key: displayKey('alice'), endpoint: PUSH('laptop'), p256dh: 'p', auth: 'a' })
    await alice.browser.mutation(api.push.subscribe, { key: phoneKey, endpoint: PUSH('phone'), p256dh: 'p', auth: 'a' })
    await vi.advanceTimersByTimeAsync(200_000)
    const n = await m.as.mutation(api.notifications.send, { text: 'private' })
    // Both displays are closed, so both are to be pushed to. While the first send is under
    // way, the person forgets the other display.
    sender.whileSending = async (endpoint) => {
      const other = endpoint === PUSH('phone') ? alice.display.id : phone.id
      if (sender.asked.length === 1) await alice.browser.mutation(api.displays.forget, { displayId: other as never })
    }
    expect(await t.action(internal.push.deliver, { notificationId: n.id })).toBe(1)
    expect(sender.asked).toHaveLength(1)
  })

  test('a person with as many displays as there may be lets go of one nobody named or subscribed that is closed, and keeps the ones they set up', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    await alice.browser.mutation(api.displays.rename, { displayId: alice.display.id as never, name: 'Kitchen TV' })
    const register = (i: number) => alice.browser.mutation(api.displays.register, { key: `alice-extra-key-${String(i).padStart(4, '0')}`, userAgent: 'x' })
    const phone = await register(1)
    await alice.browser.mutation(api.push.subscribe, { key: 'alice-extra-key-0001', endpoint: PUSH('phone'), p256dh: 'p', auth: 'a' })
    await vi.advanceTimersByTimeAsync(7000)
    const passing = await register(2)
    for (let i = 3; i < QUOTA.displays; i++) {
      await vi.advanceTimersByTimeAsync(7000)
      await register(i)
    }
    expect(await code(register(100))).toBe('limit')
    // A little later, a private window that has since been closed makes room
    await vi.advanceTimersByTimeAsync(11 * 60_000)
    expect(await code(register(101))).toBe('ok')
    const ids = (await alice.browser.query(api.displays.list, {})).map((d) => d.id)
    expect([ids.length, ids.includes(passing.id), ids.includes(alice.display.id), ids.includes(phone.id)]).toEqual([QUOTA.displays, false, true, true])
    // The browser that was let go can tell that from having been forgotten, and comes back by registering again
    expect(await alice.browser.query(api.displays.wasForgotten, { key: 'alice-extra-key-0002' })).toBe(false)
    const elsewhere = await browserOf(t, 'alice', 'owner')
    await elsewhere.browser.mutation(api.displays.forget, { displayId: phone.id as never })
    expect(await elsewhere.browser.query(api.displays.wasForgotten, { key: 'alice-extra-key-0001' })).toBe(true)
  })

  test('a computer that is enrolled again keeps its pages: clicks already waiting, later ones, and Codex threads that are not open', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const first = await machineOf(t, 'alice')
    const thread = { harness: 'codex', id: 'thread-1' }
    const p = await publish(first, 'plan', { session: thread })
    const submit = (id: string) =>
      alice.browser.mutation(api.actions.submit, { artifactId: p.artifactId, displayKey: displayKey('alice'), envelope: envelope(id) })
    // Pressed while the conversation was closed, and still waiting for the old identity
    const early = await submit('click-0001')
    // The computer is enrolled again: the old identity is given up, and the new one names it
    await first.as.mutation(api.machines.leave, {})
    const again = await machineOf(t, 'alice', 'laptop again', first.id)
    await settle(t)
    const late = await submit('click-0002')
    expect((await t.run((ctx) => ctx.db.get(p.artifactId)))?.machineId).toBe(again.id)
    // Codex is not open: its own queue is still offered both, oldest first
    expect((await inbox(again, [], ['codex'])).map((c) => c.id)).toEqual([early.actionId, late.actionId])
    expect(await again.as.mutation(api.delivery.claim, { ids: [early.actionId], for: thread })).toEqual([early.actionId])
    // Somebody else's old identity cannot be named, and neither can one that is still in use
    const bob = await person(t, 'bob')
    void bob
    const bobs = await machineOf(t, 'bob', 'bobs', again.id)
    const other = await machineOf(t, 'alice', 'server', again.id)
    await settle(t)
    expect((await t.run((ctx) => ctx.db.get(p.artifactId)))?.machineId).toBe(again.id)
    void bobs
    void other
  })

  test('a computer that enrols again as an identity that has already been replaced takes nothing from the identity that stands in its place, until the person revokes that one', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const first = await machineOf(t, 'alice')
    const thread = { harness: 'codex', id: 'thread-1' }
    const p = await publish(first, 'plan', { session: thread })
    const submit = (id: string) =>
      alice.browser.mutation(api.actions.submit, { artifactId: p.artifactId, displayKey: displayKey('alice'), envelope: envelope(id) })
    const machine = (id: string) => t.run((ctx) => ctx.db.get(id as never) as Promise<{ replaces?: string; replacedBy?: string; revoked: boolean } | null>)
    const pageIsWith = async () => (await t.run((ctx) => ctx.db.get(p.artifactId)))?.machineId
    // It left and joined again, and its pages went to the identity it has now
    await first.as.mutation(api.machines.leave, {})
    const second = await machineOf(t, 'alice', 'laptop', first.id)
    await second.as.mutation(api.machines.choose, { harnesses: ['codex'], system: 'linux' })
    await alice.browser.mutation(api.machines.wake, { machineId: second.id, harness: 'codex', on: false })
    await settle(t)
    expect(await pageIsWith()).toBe(second.id)
    // A copy of its folder from before then is put back, which holds the first identity and not the key of the second: it joins as the first once more
    const third = await machineOf(t, 'alice', 'laptop', first.id)
    await settle(t)
    // The second is still one of the person's machines, and nothing shows that it is not in use: its pages are its own, and its place is not given away
    expect(await pageIsWith()).toBe(second.id)
    expect((await machine(first.id))?.replacedBy).toBe(second.id)
    expect((await machine(second.id))?.revoked).toBe(false)
    const early = await submit('click-0001')
    expect((await inbox(third, [], ['codex'])).map((c) => c.id)).toEqual([])
    // What the person switched off for that computer is off for this identity of it too
    expect(await third.as.mutation(api.machines.choose, { harnesses: ['codex'], system: 'linux' })).toEqual({ wakes: [] })
    // The person revokes the one whose key is lost, and the computer that asked for its place has it, with its pages and what waits on them
    await alice.browser.mutation(api.machines.revoke, { machineId: second.id })
    await settle(t)
    expect(await pageIsWith()).toBe(third.id)
    expect((await machine(second.id))?.replacedBy).toBe(third.id)
    const late = await submit('click-0002')
    expect((await inbox(third, [], ['codex'])).map((c) => c.id)).toEqual([early.actionId, late.actionId])
    // Whoever enrols a machine that has to wait so is told the name of the machine it waits for, to say so to the person
    const waiting = await t.mutation(internal.bridge.enroll, {
      subject: subjectOf('alice'),
      name: 'laptop',
      publicKey: { ...KEY, x: 'put-back' },
      replaces: first.id,
    })
    expect(waiting).toMatchObject({ waitsFor: 'laptop' })
    expect(await pageIsWith()).toBe(third.id)
    // And where the identity that stands in its place was given up too, the one that names the first has that one's place at once
    await alice.browser.mutation(api.machines.revoke, { machineId: 'machineId' in waiting ? waiting.machineId : third.id })
    await third.as.mutation(api.machines.leave, {})
    const fifth = await machineOf(t, 'alice', 'laptop', first.id)
    await settle(t)
    expect(await pageIsWith()).toBe(fifth.id)
    expect((await machine(third.id))?.replacedBy).toBe(fifth.id)
  })

  test('clicks waiting for a machine that was revoked can be taken by a conversation listening on another of the person’s machines', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const first = await machineOf(t, 'alice')
    const p = await publish(first, 'plan', { session: SESSION })
    const { actionId } = await alice.browser.mutation(api.actions.submit, {
      artifactId: p.artifactId,
      displayKey: displayKey('alice'),
      envelope: envelope('click-0001'),
    })
    await alice.browser.mutation(api.machines.revoke, { machineId: first.id })
    await settle(t)
    const other = await machineOf(t, 'alice', 'server')
    expect((await t.run((ctx) => ctx.db.get(actionId)))?.machineId).toBeUndefined()
    expect((await inbox(other)).map((c) => c.id)).toEqual([actionId])
  })

  test('a click that was set aside stays set aside while its conversation is listening, until its page changes hands', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const laptop = await machineOf(t, 'alice')
    const server = await machineOf(t, 'alice', 'server')
    const thread = { harness: 'codex', id: 'thread-1' }
    const p = await publish(laptop, 'plan', { session: thread })
    const { actionId } = await alice.browser.mutation(api.actions.submit, {
      artifactId: p.artifactId,
      displayKey: displayKey('alice'),
      envelope: envelope('click-0001'),
    })
    expect(await laptop.as.mutation(api.delivery.park, { id: actionId })).toBe(true)
    // The thread is running hooks, so the connector names it as listening: still not offered
    expect(await inbox(laptop, [thread], ['codex'])).toEqual([])
    expect((await laptop.as.query(api.delivery.waiting, { slug: 'plan' })).map((c) => c.id)).toEqual([actionId])
    // Borrowed by a waiter that then gives it back: set aside as before
    await laptop.as.mutation(api.delivery.claim, { ids: [actionId] })
    await laptop.as.mutation(api.delivery.release, { id: actionId })
    expect(await inbox(laptop, [thread], ['codex'])).toEqual([])
    // Another conversation on the same machine takes the page over: the click is its to try
    const next = { harness: 'codex', id: 'thread-9' }
    await publish(laptop, 'plan', { session: next, take: true })
    await settle(t)
    expect((await inbox(laptop, [], ['codex'])).map((c) => [c.id, c.session?.id])).toEqual([[actionId, 'thread-9']])
    // Set aside there too, and then taken over from another machine: again the new owner's to try
    expect(await laptop.as.mutation(api.delivery.park, { id: actionId, for: next })).toBe(true)
    expect(await inbox(laptop, [next], ['codex'])).toEqual([])
    await publish(server, 'plan', { session: { harness: 'codex', id: 'thread-s' }, take: true })
    await settle(t)
    expect((await inbox(server, [], ['codex'])).map((c) => c.id)).toEqual([actionId])
  })

  test('the site is told which clicks were set aside, until their conversation is heard from again', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const laptop = await machineOf(t, 'alice')
    const thread = { harness: 'codex', id: 'thread-1' }
    const p = await publish(laptop, 'plan', { session: thread })
    const { actionId } = await alice.browser.mutation(api.actions.submit, {
      artifactId: p.artifactId,
      displayKey: displayKey('alice'),
      envelope: envelope('click-0001'),
    })
    const seen = async () => (await alice.browser.query(api.actions.forArtifact, { artifactId: p.artifactId })).find((x) => x.id === actionId)
    expect(await seen()).toMatchObject({ parked: false })
    expect(await laptop.as.mutation(api.delivery.park, { id: actionId, for: thread })).toBe(true)
    expect(await seen()).toMatchObject({ delivery: 'pending', parked: true })
    // An agent waiting on the page takes it meanwhile: it is being delivered, and is not said to be
    // set aside, though it stays marked so, in case that delivery comes to nothing
    await t.run((ctx) => ctx.db.patch(actionId, { delivery: 'leased' }))
    expect(await seen()).toMatchObject({ delivery: 'leased', parked: false })
    expect((await t.run((ctx) => ctx.db.get(actionId)))?.parkedBy).toBe(laptop.id)
    await t.run((ctx) => ctx.db.patch(actionId, { delivery: 'pending' }))
    expect(await seen()).toMatchObject({ delivery: 'pending', parked: true })
    // The conversation is heard from again, and its machine asks for what was set aside for it
    expect(await laptop.as.mutation(api.delivery.unpark, { for: thread })).toBe(1)
    expect(await seen()).toMatchObject({ delivery: 'pending', parked: false })
  })

  test('a set-aside click is not said to be set aside once its page changes hands', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const laptop = await machineOf(t, 'alice')
    const thread = { harness: 'codex', id: 'thread-1' }
    const p = await publish(laptop, 'plan', { session: thread })
    const { actionId } = await alice.browser.mutation(api.actions.submit, {
      artifactId: p.artifactId,
      displayKey: displayKey('alice'),
      envelope: envelope('click-0001'),
    })
    const seen = async () => (await alice.browser.query(api.actions.forArtifact, { artifactId: p.artifactId })).find((x) => x.id === actionId)
    expect(await laptop.as.mutation(api.delivery.park, { id: actionId, for: thread })).toBe(true)
    expect(await seen()).toMatchObject({ parked: true })
    // Another conversation takes the page over: the click is its to try, and is tried
    await publish(laptop, 'plan', { session: { harness: 'codex', id: 'thread-9' }, take: true })
    await settle(t)
    expect(await seen()).toMatchObject({ delivery: 'pending', parked: false })
  })

  test('a click nobody took is said to expire exactly when the sweep of such clicks removes it', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const laptop = await machineOf(t, 'alice')
    const thread = { harness: 'codex', id: 'thread-1' }
    const p = await publish(laptop, 'plan', { session: thread })
    const submit = (id: string) =>
      alice.browser.mutation(api.actions.submit, { artifactId: p.artifactId, displayKey: displayKey('alice'), envelope: envelope(id) })
    const { actionId } = await submit('click-0001')
    const taken = await submit('click-0002')
    await laptop.as.mutation(api.delivery.handedOff, { id: taken.actionId, route: 'manual' })
    expect(await laptop.as.mutation(api.delivery.park, { id: actionId, for: thread })).toBe(true)
    const recent = await alice.browser.query(api.actions.forArtifact, { artifactId: p.artifactId })
    const aside = recent.find((x) => x.id === actionId)!
    expect(aside.expiresAt).toBe(aside.at + 30 * 86_400_000)
    // What was handed over is done with: there is nothing about it to expire on the page
    expect(recent.find((x) => x.id === taken.actionId)?.expiresAt).toBeNull()
    // Still there at the very moment it is said to expire, and gone at the next sweep after it
    vi.setSystemTime(aside.expiresAt!)
    await t.mutation(internal.retention.sweepActions, {})
    expect(await t.run((ctx) => ctx.db.get(actionId))).not.toBeNull()
    vi.setSystemTime(aside.expiresAt! + 1)
    await t.mutation(internal.retention.sweepActions, {})
    expect(await t.run((ctx) => ctx.db.get(actionId))).toBeNull()
  })

  test('what its machine set aside on a page is tried again when the owner asks, and its machine is told when that was asked', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const laptop = await machineOf(t, 'alice')
    const thread = { harness: 'codex', id: 'thread-1' }
    const p = await publish(laptop, 'plan', { session: thread })
    const submit = (id: string) =>
      alice.browser.mutation(api.actions.submit, { artifactId: p.artifactId, displayKey: displayKey('alice'), envelope: envelope(id) })
    const { actionId } = await submit('click-0001')
    const other = await submit('click-0002')
    expect(await laptop.as.mutation(api.delivery.park, { id: actionId, for: thread, all: true })).toBe(true)
    await settle(t)
    await laptop.as.mutation(api.machines.wakeFailed, { for: thread, why: 'its command ended with an error' })
    const seen = async () => await alice.browser.query(api.actions.forArtifact, { artifactId: p.artifactId })
    expect((await seen()).map((x) => x.parked)).toEqual([true, true])
    // Set aside, it is offered to no machine, even with its conversation listening
    expect(await inbox(laptop, [thread])).toEqual([])
    vi.setSystemTime(Date.now() + 60_000)
    const asked = Date.now()
    expect(await alice.browser.mutation(api.actions.retry, { artifactId: p.artifactId })).toEqual({ retried: 2 })
    expect((await seen()).map((x) => x.parked)).toEqual([false, false])
    // Its machine's again, as it was before it was set aside, and marked with when the person asked
    for (const id of [actionId, other.actionId]) {
      const x = await t.run((ctx) => ctx.db.get(id))
      expect(x).toMatchObject({ delivery: 'pending', machineId: laptop.id, harness: 'codex', sessionId: 'thread-1', retriedAt: asked })
      expect(x?.parkedBy).toBeUndefined()
    }
    const offered = await inbox(laptop, [thread])
    expect(offered.map((c) => [c.id, c.retriedAt])).toEqual([
      [actionId, asked],
      [other.actionId, asked],
    ])
    // Why the conversation could not be reopened was about the tries that are over: the bar no longer says it while they are tried again
    expect((await alice.browser.query(api.artifacts.get, { slug: 'plan' })).wakeFailed).toBeNull()
  })

  test('what was set aside is tried again when the owner asks before the rest of its conversation has been set aside', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const laptop = await machineOf(t, 'alice')
    const thread = { harness: 'codex', id: 'thread-1' }
    const p = await publish(laptop, 'plan', { session: thread })
    const submit = (id: string) =>
      alice.browser.mutation(api.actions.submit, { artifactId: p.artifactId, displayKey: displayKey('alice'), envelope: envelope(id) })
    const { actionId } = await submit('click-0001')
    const other = await submit('click-0002')
    // The conversation takes nothing: the click is set aside, and the rest is to follow by itself
    expect(await laptop.as.mutation(api.delivery.park, { id: actionId, for: thread, all: true })).toBe(true)
    // The owner presses Retry before the rest has been reached
    vi.setSystemTime(Date.now() + 1)
    expect(await alice.browser.mutation(api.actions.retry, { artifactId: p.artifactId })).toEqual({ retried: 1 })
    await settle(t)
    // Retried after the machine gave up, the click keeps its fresh tries. What the person did
    // not ask about is set aside as the machine decided
    expect((await inbox(laptop, [thread])).map((c) => c.id)).toEqual([actionId])
    expect((await t.run((ctx) => ctx.db.get(other.actionId)))?.parkedBy).toBe(laptop.id)
  })

  test('clicks tried again since their conversation was given up on are passed over, and what comes after them is still set aside', async () => {
    const t = backend()
    await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const thread = { harness: 'codex', id: 'thread-1' }
    const p = await publish(m, 'plan', { session: thread })
    const [first] = await insertClicks(t, p.artifactId, 1, {}, Date.now() - 1000)
    // More than a batch of clicks the person had tried again a moment from now, then a few more
    const retried = await insertClicks(t, p.artifactId, 120, { retriedAt: Date.now() + 1 }, Date.now() - 900)
    const after = await insertClicks(t, p.artifactId, 10, {}, Date.now() - 500)
    expect(await m.as.mutation(api.delivery.park, { id: first as never, for: thread, all: true })).toBe(true)
    vi.setSystemTime(Date.now() + 1)
    await settle(t)
    const rows = await t.run((ctx) => ctx.db.query('actions').collect())
    const parked = new Set(rows.filter((x) => x.parkedBy === m.id).map((x) => x._id as string))
    expect(retried.filter((id) => parked.has(id))).toEqual([])
    expect(after.every((id) => parked.has(id))).toBe(true)
  })

  test('the bar stops saying the conversation could not be reopened when only a later batch brings back what was set aside, and not when a try since says it again', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const laptop = await machineOf(t, 'alice')
    const thread = { harness: 'codex', id: 'thread-1' }
    const p = await publish(laptop, 'plan', { session: thread })
    // A whole first batch of clicks waiting as they are, and the one that was set aside after them
    await insertClicks(t, p.artifactId, 100, {}, Date.now() - 1000)
    const [aside] = await insertClicks(t, p.artifactId, 1, { machineId: undefined, parkedBy: laptop.id }, Date.now() - 500)
    await laptop.as.mutation(api.machines.wakeFailed, { for: thread, why: 'its command ended with an error' })
    const failed = async () => (await alice.browser.query(api.artifacts.get, { slug: 'plan' })).wakeFailed
    expect(await failed()).not.toBeNull()
    vi.setSystemTime(Date.now() + 60_000)
    const asked = Date.now()
    expect(await alice.browser.mutation(api.actions.retry, { artifactId: p.artifactId })).toEqual({ retried: 0 })
    // A fresh try comes to nothing before the later batch is reached: that is said, and stays said
    vi.setSystemTime(asked + 1000)
    await laptop.as.mutation(api.machines.wakeFailed, { for: thread, why: 'its command ended with an error again' })
    await settle(t)
    expect((await t.run((ctx) => ctx.db.get(aside as never))) as any).toMatchObject({ machineId: laptop.id, retriedAt: asked })
    expect(await failed()).toMatchObject({ why: 'its command ended with an error again' })
    // Without that try, the batch that brought the click back takes away what was said before the person asked
    await t.run((ctx) => ctx.db.patch(aside as never, { machineId: undefined, parkedBy: laptop.id } as never))
    await t.run((ctx) =>
      ctx.db.patch(
        laptop.id as never,
        { fails: [{ harness: 'codex', sessionId: 'thread-1', at: asked + 2000, why: 'its command ended with an error' }] } as never,
      ),
    )
    vi.setSystemTime(asked + 60_000)
    expect(await alice.browser.mutation(api.actions.retry, { artifactId: p.artifactId })).toEqual({ retried: 0 })
    await settle(t)
    expect(await failed()).toBeNull()
  })

  test('only the owner’s browser can have what was set aside tried again, and nobody else’s asking changes anything', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const bob = await person(t, 'bob')
    const laptop = await machineOf(t, 'alice')
    const thread = { harness: 'codex', id: 'thread-1' }
    const p = await publish(laptop, 'plan', { session: thread })
    const { actionId } = await alice.browser.mutation(api.actions.submit, {
      artifactId: p.artifactId,
      displayKey: displayKey('alice'),
      envelope: envelope('click-0001'),
    })
    expect(await laptop.as.mutation(api.delivery.park, { id: actionId, for: thread })).toBe(true)
    const screen = await browserOf(t, 'alice', 'screen')
    const before = await t.run((ctx) => ctx.db.get(actionId))
    expect(await code(screen.browser.mutation(api.actions.retry, { artifactId: p.artifactId }))).toBe('forbidden')
    expect(await code(laptop.as.mutation(api.actions.retry, { artifactId: p.artifactId }))).toBe('forbidden')
    expect(await code(t.mutation(api.actions.retry, { artifactId: p.artifactId }))).not.toBe('ok')
    // Another person's page is no page to them
    expect(await code(bob.browser.mutation(api.actions.retry, { artifactId: p.artifactId }))).toBe('not_found')
    // Asked under a pairing of the owner's that has since been replaced, as a saved request can be
    expect(await code(alice.browser.mutation(api.actions.retry, { artifactId: p.artifactId, expectedSession: screen.session }))).toBe('conflict')
    expect(await t.run((ctx) => ctx.db.get(actionId))).toEqual(before)
  })

  test('asking to try again what is not set aside changes nothing about it', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const laptop = await machineOf(t, 'alice')
    const thread = { harness: 'codex', id: 'thread-1' }
    const p = await publish(laptop, 'plan', { session: thread })
    const submit = (id: string) =>
      alice.browser.mutation(api.actions.submit, { artifactId: p.artifactId, displayKey: displayKey('alice'), envelope: envelope(id) })
    const waiting = await submit('click-0001')
    const taken = await submit('click-0002')
    const handed = await submit('click-0003')
    // Set aside, and taken meanwhile by an agent waiting on the page: it is being delivered
    expect(await laptop.as.mutation(api.delivery.park, { id: taken.actionId, for: thread })).toBe(true)
    await t.run((ctx) => ctx.db.patch(taken.actionId, { delivery: 'leased', leaseMachineId: laptop.id, leaseExpiresAt: Date.now() + 30_000 }))
    // And one its conversation took and was handed
    await laptop.as.mutation(api.delivery.handedOff, { id: handed.actionId, route: 'manual' })
    const rows = () => t.run(async (ctx) => Promise.all([waiting, taken, handed].map((x) => ctx.db.get(x.actionId))))
    const before = await rows()
    expect(await alice.browser.mutation(api.actions.retry, { artifactId: p.artifactId })).toEqual({ retried: 0 })
    expect(await rows()).toEqual(before)
    // Asked again, as a person who pressed twice does: still nothing
    expect(await alice.browser.mutation(api.actions.retry, { artifactId: p.artifactId })).toEqual({ retried: 0 })
    expect(await rows()).toEqual(before)
  })

  test('a machine that asks to be enrolled a second time with the same key is the same machine', async () => {
    const t = backend()
    await person(t, 'alice')
    const key = { ...KEY, x: 'the-same-key' }
    const first = await t.mutation(internal.bridge.enroll, { subject: 'user_alice', name: 'laptop', publicKey: key })
    // The answer was lost on its way back, and the machine asks again
    const second = await t.mutation(internal.bridge.enroll, { subject: 'user_alice', name: 'laptop', publicKey: key })
    expect(second).toEqual(first)
    expect((await t.run((ctx) => ctx.db.query('machines').collect())).length).toBe(1)
  })

  test('a late request to set a click aside does nothing once the click belongs to another conversation on the same machine', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const old = { harness: 'codex', id: 'thread-1' }
    const next = { harness: 'codex', id: 'thread-9' }
    const p = await publish(m, 'plan', { session: old })
    const { actionId } = await alice.browser.mutation(api.actions.submit, {
      artifactId: p.artifactId,
      displayKey: displayKey('alice'),
      envelope: envelope('click-0001'),
    })
    await publish(m, 'plan', { session: next, take: true })
    await settle(t)
    // The request to set it aside was made for the old conversation, and arrives only now
    expect(await m.as.mutation(api.delivery.park, { id: actionId, for: old })).toBe(true)
    expect((await inbox(m, [], ['codex'])).map((c) => [c.id, c.session?.id])).toEqual([[actionId, 'thread-9']])
  })

  test('a conversation that takes nothing has everything waiting for it set aside at once, and thirty such conversations hide nobody', async () => {
    const t = backend()
    await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const dead = await publish(m, 'dead', { session: { harness: 'codex', id: 'a-dead-thread' } })
    const ids = await insertClicks(t, dead.artifactId, 180)
    await m.as.mutation(api.delivery.park, { id: ids[0] as never, for: { harness: 'codex', id: 'a-dead-thread' }, all: true })
    await settle(t)
    expect(await inbox(m, [], ['codex'])).toEqual([])
    expect((await t.run((ctx) => ctx.db.query('actions').collect())).filter((x) => x.parkedBy === m.id).length).toBe(180)
    expect((await m.as.query(api.delivery.waiting, { slug: 'dead' })).length).toBe(50)
    // Thirty conversations whose names sort first, each with clicks older than the live one's
    for (let i = 0; i < 30; i++) {
      const gone = await publish(m, `gone-${i}`, { session: { harness: 'codex', id: `a-gone-${String(i).padStart(2, '0')}` } })
      await insertClicks(t, gone.artifactId, 4, {}, Date.now() - 100_000)
      await vi.advanceTimersByTimeAsync(2500)
    }
    const live = await publish(m, 'live', { session: { harness: 'codex', id: 'z-live-thread' } })
    // Pressed just now: newer than everything waiting for the conversations that take nothing
    const [mine] = await insertClicks(t, live.artifactId, 1, {}, Date.now())
    expect((await inbox(m, [], ['codex'])).some((c) => c.id === mine)).toBe(true)
  })

  test('every listening conversation keeps its place however much is waiting for a harness’s own queue', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    for (let i = 0; i < 12; i++) {
      const q = await publish(m, `queued-${i}`, { session: { harness: 'codex', id: `thread-${String(i).padStart(2, '0')}` } })
      await insertClicks(t, q.artifactId, 10)
      await vi.advanceTimersByTimeAsync(2500)
    }
    const sessions = Array.from({ length: 40 }, (_, i) => ({ harness: 'claude-code', id: `sess-${String(i).padStart(2, '0')}` }))
    const last = await publish(m, 'last', { session: sessions[39] })
    const { actionId } = await alice.browser.mutation(api.actions.submit, {
      artifactId: last.artifactId,
      displayKey: displayKey('alice'),
      envelope: envelope('click-0001'),
    })
    const offered = await inbox(m, sessions, ['codex'])
    expect(offered.some((c) => c.id === actionId)).toBe(true)
    expect(offered.filter((c) => c.session?.harness === 'codex').length).toBe(24)
  })

  test('a click made on a display whose record has been let go is still the person’s click', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const p = await publish(m, 'plan', { session: SESSION })
    // The tab was asleep while its display made room for another; what was clicked there is sent when it wakes
    const sent = await alice.browser.mutation(api.actions.submit, {
      artifactId: p.artifactId,
      displayKey: 'a-display-that-was-let-go-01',
      envelope: envelope('click-0001'),
    })
    expect((await inbox(m)).map((c) => c.id)).toEqual([sent.actionId])
    // It is still only ever the person's own page
    const bob = await person(t, 'bob')
    expect(
      await code(bob.browser.mutation(api.actions.submit, { artifactId: p.artifactId, displayKey: displayKey('bob'), envelope: envelope('click-0002') })),
    ).toBe('not_found')
  })
})

describe('more cases at the edges', () => {
  test('a click says which version of the page it was made on, and that the page has moved on, in the words that version carried', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const p = await publish(m, 'plan', { title: 'Approve plan A', session: SESSION })
    // Made on version 1, where the display could see revision 0 of the state; it arrives after the agent has published again
    const { actionId } = await alice.browser.mutation(api.actions.submit, {
      artifactId: p.artifactId,
      displayKey: displayKey('alice'),
      envelope: envelope('click-0001', { contentVersion: 1, baseStateRevision: 0 }),
    })
    const [fresh] = await inbox(m)
    expect(fresh).toMatchObject({ id: actionId, version: 1, stateRevision: 0, title: 'Approve plan A' })
    expect(fresh!.nowVersion).toBeUndefined()
    expect(describeClick({ ...fresh!, payload: JSON.parse(fresh!.payload), attended: true })).toBe(
      `[It] The page "Approve plan A" (plan) sent this just after someone used it: approve {"n":1} [action ${actionId}]`,
    )
    await publish(m, 'plan', { title: 'Approve plan B', session: SESSION })
    await settle(t)
    const [late] = await inbox(m)
    // It is described by the title it was made under, and says so
    expect(late).toMatchObject({ id: actionId, version: 1, nowVersion: 2, title: 'Approve plan A' })
    expect(describeClick({ ...late!, payload: JSON.parse(late!.payload), attended: true })).toBe(
      `[It] The page "Approve plan A" (plan) sent this just after someone used it, as it was at version 1 (the page is now at version 2): approve {"n":1} [action ${actionId}]`,
    )
    expect(await m.as.query(api.delivery.get, { id: actionId })).toMatchObject({ version: 1, nowVersion: 2, stateRevision: 0 })
  })

  test('a click made on one state of a page, and delivered after the state has changed, says so', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const p = await publish(m, 'plan', { title: 'Approve the plan', state: '{"plan":"A"}', session: SESSION })
    // The person approves while the page shows plan A (revision 1 of its state); the page itself is never published again
    const { actionId } = await alice.browser.mutation(api.actions.submit, {
      artifactId: p.artifactId,
      displayKey: displayKey('alice'),
      envelope: envelope('click-0001', { contentVersion: 1, baseStateRevision: 1 }),
    })
    expect((await inbox(m))[0]).not.toHaveProperty('nowStateRevision')
    await m.as.mutation(api.state.patch, { slug: 'plan', patch: '{"plan":"B"}' })
    const [late] = await inbox(m)
    expect(late).toMatchObject({ id: actionId, version: 1, stateRevision: 1, nowStateRevision: 2 })
    expect(late).not.toHaveProperty('nowVersion')
    expect(describeClick({ ...late!, payload: JSON.parse(late!.payload), attended: true })).toBe(
      `[It] The page "Approve the plan" (plan) sent this just after someone used it, when its state was at revision 1 (it is now at revision 2): approve {"n":1} [action ${actionId}]`,
    )
    // A click made on the state as it is now says nothing of the kind
    await alice.browser.mutation(api.actions.submit, {
      artifactId: p.artifactId,
      displayKey: displayKey('alice'),
      envelope: envelope('click-0002', { contentVersion: 1, baseStateRevision: 2 }),
    })
    expect((await inbox(m))[1]).not.toHaveProperty('nowStateRevision')
  })

  test('a notification’s button answers what the page showed when the notification was sent', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    await publish(m, 'release', { title: 'Deploy release A', state: '{"release":"A"}', session: SESSION })
    const note = await m.as.mutation(api.notifications.send, { text: 'Deploy?', slug: 'release', buttons: [{ label: 'Yes', action: 'yes' }] })
    // Before the person answers, the agent moves on to release B: a new version, and a new state
    await publish(m, 'release', { title: 'Deploy release B', session: SESSION })
    await m.as.mutation(api.state.patch, { slug: 'release', patch: '{"release":"B"}' })
    await settle(t)
    const { actionId } = await alice.browser.mutation(api.notifications.answer, { id: note.id, action: 'yes', displayKey: displayKey('alice') })
    const [click] = await inbox(m)
    // It is a yes to release A, at the version and the state the question was asked about, and says so
    expect(click).toMatchObject({ id: actionId, title: 'Deploy release A', version: 1, nowVersion: 2, stateRevision: 1, nowStateRevision: 2 })
    expect(describeClick({ ...click!, payload: JSON.parse(click!.payload), attended: true })).toContain(
      '"Deploy release A" (release) sent this just after someone used it, as it was at version 1 (the page is now at version 2), when its state was at revision 1 (it is now at revision 2): yes',
    )
  })

  test('a notification about a page whose state was never written, answered after the version it was about is gone, still says what it was about', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    // No starting state: the page's state has never been written, and is at revision 0
    await publish(m, 'release', { title: 'Deploy release A', session: SESSION })
    const note = await m.as.mutation(api.notifications.send, { text: 'Deploy?', slug: 'release', buttons: [{ label: 'Yes', action: 'yes' }] })
    // The state is written for the first time, and the page is published again more often than versions are kept
    await m.as.mutation(api.state.patch, { slug: 'release', patch: '{"release":"B"}' })
    for (let i = 0; i < LIMITS.versionsKept + 2; i++) await publish(m, 'release', { title: `Deploy release ${i}`, session: SESSION })
    await settle(t)
    await alice.browser.mutation(api.notifications.answer, { id: note.id, action: 'yes', displayKey: displayKey('alice') })
    expect((await inbox(m))[0]).toMatchObject({
      title: 'Deploy release A',
      version: 1,
      stateRevision: 0,
      nowStateRevision: 1,
      nowVersion: LIMITS.versionsKept + 3,
    })
  })

  test('a click keeps the title its page had, when that version is not kept any more, and reading a full inbox reads no version', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const p = await publish(m, 'plan', { title: 'Approve plan A', session: SESSION })
    const { actionId } = await alice.browser.mutation(api.actions.submit, {
      artifactId: p.artifactId,
      displayKey: displayKey('alice'),
      envelope: envelope('click-0001', { contentVersion: 1 }),
    })
    // Published again more times than versions are kept: version 1 is gone
    for (let i = 0; i < LIMITS.versionsKept + 2; i++) await publish(m, 'plan', { title: `Approve plan ${i}`, session: SESSION })
    await settle(t)
    expect(await t.run((ctx) => ctx.db.query('versions').collect())).not.toContainEqual(expect.objectContaining({ artifactId: p.artifactId, n: 1 }))
    expect((await inbox(m))[0]).toMatchObject({ id: actionId, title: 'Approve plan A', version: 1, nowVersion: LIMITS.versionsKept + 3 })
  })

  test('a page that was begun and never shown takes its starting state from the publish that is shown', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    // A first attempt is cut off part of the way, and nothing takes it back
    await m.as.action(api.publish.begin, { slug: 'plan', title: 'First try', files: page, state: '{"plan":"from the attempt that died"}' })
    // The retry starts with another state, and is the one that is shown
    await publish(m, 'plan', { title: 'Second try', state: '{"plan":"from the one that was shown"}' })
    expect(await stateOf(alice.browser, 'plan')).toEqual({ plan: 'from the one that was shown' })
    // Once the page has been shown, a starting state given with a later publish changes nothing
    await publish(m, 'plan', { title: 'Third', state: '{"plan":"too late"}' })
    expect(await stateOf(alice.browser, 'plan')).toEqual({ plan: 'from the one that was shown' })
  })

  test('a starting state belongs to the publish that asked for it, and starts nothing unless that publish is shown', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    // Two attempts at a new page, each with a state of its own. The second is given up on; the first is shown.
    const a = await m.as.action(api.publish.begin, { slug: 'plan', title: 'From A', files: page, state: '{"plan":"A"}' })
    const b = await m.as.action(api.publish.begin, { slug: 'plan', title: 'From B', files: page, state: '{"plan":"B"}' })
    await m.as.mutation(api.publish.abandon, { artifactId: b.artifactId, version: b.version })
    await m.as.action(api.publish.finish, { artifactId: a.artifactId, version: a.version })
    await settle(t)
    expect(await stateOf(alice.browser, 'plan')).toEqual({ plan: 'A' })
    expect(await t.run((ctx) => ctx.db.query('starts').collect())).toEqual([])
    // A page that is live and has no state: an update that asks for one and is given up on leaves it with none
    await publish(m, 'bare')
    const update = await m.as.action(api.publish.begin, { slug: 'bare', title: 'Bare, updated', files: page, state: '{"from":"an update nobody saw"}' })
    await m.as.mutation(api.publish.abandon, { artifactId: update.artifactId, version: update.version })
    await settle(t)
    expect(await stateOf(alice.browser, 'bare')).toEqual({})
    // And one that is shown gives it its state, at revision 1, in the same step
    const shown = await m.as.action(api.publish.begin, { slug: 'bare', title: 'Bare, updated', files: page, state: '{"from":"the update that was shown"}' })
    await m.as.action(api.publish.finish, { artifactId: shown.artifactId, version: shown.version })
    expect(await m.as.query(api.state.get, { slug: 'bare' })).toMatchObject({ json: '{"from":"the update that was shown"}', revision: 1 })
    // A page whose only state is what the page stored for itself has no state of its agent's: a starting state goes in beside it
    await publish(m, 'stores')
    const stores = await alice.browser.query(api.artifacts.get, { slug: 'stores' })
    await alice.browser.mutation(api.state.storeSet, { artifactId: stores.id, key: 'draft', value: '"kept by the page"' })
    await publish(m, 'stores', { state: '{"plan":"from the agent"}' })
    expect(await stateOf(alice.browser, 'stores')).toEqual({ plan: 'from the agent', _page: { draft: 'kept by the page' } })
    // A publish that loses to a newer one starts nothing either
    const slow = await m.as.action(api.publish.begin, { slug: 'other', title: 'Slow', files: page, state: '{"from":"the slow one"}' })
    await publish(m, 'other', { title: 'Fast' })
    expect(await code(m.as.action(api.publish.finish, { artifactId: slow.artifactId, version: slow.version }))).toBe('conflict')
    expect(await stateOf(alice.browser, 'other')).toEqual({})
    expect(await t.run((ctx) => ctx.db.query('starts').collect())).toEqual([])
  })

  test('a page two conversations begin at once belongs to the one that finishes publishing it', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const laptop = await machineOf(t, 'alice', 'laptop')
    const server = await machineOf(t, 'alice', 'server')
    const A = { harness: 'claude-code', id: 'began-and-gave-up' }
    const B = { harness: 'claude-code', id: 'finished' }
    // A begins a page nobody has seen yet, and B begins the same id before A is done
    const a = await laptop.as.action(api.publish.begin, { slug: 'plan', title: 'From A', files: page, session: A })
    const b = await server.as.action(api.publish.begin, { slug: 'plan', title: 'From B', files: page, session: B })
    await server.as.action(api.publish.finish, { artifactId: b.artifactId, version: b.version })
    // A finishes after all, too late: it is told its publish was not shown, and nothing changes hands
    expect(await code(laptop.as.action(api.publish.finish, { artifactId: a.artifactId, version: a.version }))).toBe('conflict')
    await settle(t)
    // What is shown is B's, and so is the page: its clicks go to B's conversation, on B's machine
    expect(await alice.browser.query(api.artifacts.get, { slug: 'plan' })).toMatchObject({ title: 'From B', machine: 'server' })
    const sent = await alice.browser.mutation(api.actions.submit, {
      artifactId: b.artifactId,
      displayKey: displayKey('alice'),
      envelope: envelope('click-0001', { contentVersion: b.version }),
    })
    expect((await inbox(server, [B])).map((c) => c.id)).toEqual([sent.actionId])
    expect(await inbox(laptop, [A])).toEqual([])
    // Once it has been shown, the conversation that made it keeps it, as before
    const again = await laptop.as.action(api.publish.begin, { slug: 'plan', title: 'From A again', files: page, session: A })
    await laptop.as.action(api.publish.finish, { artifactId: again.artifactId, version: again.version })
    await settle(t)
    expect(await alice.browser.query(api.artifacts.get, { slug: 'plan' })).toMatchObject({ title: 'From A again', machine: 'server' })
  })
})

describe('a step of publishing that the backend gave up on because another touched the same record', () => {
  test('is asked again by the action itself until it is let through, for a minute at most or the time its caller gives, as is one turned away, and nothing else is', async () => {
    const { overClashes, askingUntil, clashed, CLASH_MS } = await import('./lib/clash')
    const clash = () =>
      new Error('Documents read from or written to the "tallies" table changed while this mutation was being run and on every subsequent retry.')
    // The time is the test's own: it passes while a step is waited for, and while one runs
    let now = 0
    const pauses: number[] = []
    const clock = {
      now: () => now,
      pause: async (ms: number) => {
        pauses.push(ms)
        now += ms
      },
    }
    let asked = 0
    expect(
      await overClashes(async () => {
        if (++asked < 3) throw clash()
        return 'done'
      }, clock),
    ).toBe('done')
    expect(asked).toBe(3)
    expect(pauses).toHaveLength(2)
    // One the backend turned away, having more to run or to write down than it could get to in time, is asked again in the same way
    asked = 0
    const turnedAway = [
      'Too many concurrent requests in a short period of time. Spread out your requests out over time or throttle them to avoid errors.',
      'Too many concurrent commits in a short period of time. Spread your writes out over time or throttle them to avoid errors.',
    ]
    expect(
      await overClashes(async () => {
        if (++asked < 3) throw new Error(turnedAway[asked - 1])
        return 'done'
      }, clock),
    ).toBe('done')
    expect(asked).toBe(3)
    // One that keeps being given up on is asked for as long as CLASH_MS says, each asking taking
    // the half second it takes on a machine with little to spare, and is then given up on with
    // the clash as the reason. No asking begins once that time is up.
    now = 0
    pauses.length = 0
    const began: number[] = []
    await expect(
      overClashes(async () => {
        began.push(now)
        now += 500
        throw clash()
      }, clock),
    ).rejects.toSatisfy(clashed)
    expect(began.every((at) => at < CLASH_MS)).toBe(true)
    // Given up on when the next asking would have begun too late, which is within one wait of that time
    expect(now + 1050).toBeGreaterThanOrEqual(CLASH_MS)
    // Far more often than the few times the backend asks by itself, and with a wait before each asking but the first
    expect(began.length).toBeGreaterThan(10)
    expect(pauses).toHaveLength(began.length - 1)
    // Each wait is its own, between a twentieth of a second and what the asking's number allows, which is never much more than a second
    expect(pauses.every((ms, i) => ms >= 50 && ms <= 50 + Math.min(150 * (i + 1), 1000))).toBe(true)
    expect(new Set(pauses).size).toBe(pauses.length)
    const longest = vi.spyOn(Math, 'random').mockReturnValue(1)
    try {
      now = 0
      pauses.length = 0
      await expect(
        overClashes(async () => {
          throw clash()
        }, clock),
      ).rejects.toSatisfy(clashed)
      expect(pauses.slice(0, 8)).toEqual([200, 350, 500, 650, 800, 950, 1050, 1050])
    } finally {
      longest.mockRestore()
    }
    // A caller that waits less gives a shorter time, which is kept to in the same way
    now = 0
    began.length = 0
    const until = askingUntil(4000, clock.now)
    await expect(
      overClashes(
        async () => {
          began.push(now)
          now += 500
          throw clash()
        },
        { ...clock, until },
      ),
    ).rejects.toSatisfy(clashed)
    expect(began.length).toBeGreaterThan(2)
    expect(began.every((at) => at < 4000)).toBe(true)
    expect(now + 1050).toBeGreaterThanOrEqual(4000)
    // A step that comes after it in the same action or route has the same time, and not a new
    // one: begun with less than an asking left, it is asked once
    asked = 0
    await expect(
      overClashes(
        async () => {
          asked++
          now += 1050
          throw clash()
        },
        { ...clock, until },
      ),
    ).rejects.toSatisfy(clashed)
    expect(asked).toBe(1)
    // A wait that ends later than it was asked to, as one does on a machine that slept through it, is followed by no asking
    now = 0
    asked = 0
    await expect(
      overClashes(
        async () => {
          asked++
          throw clash()
        },
        {
          now: () => now,
          pause: async () => {
            now += CLASH_MS + 1000
          },
        },
      ),
    ).rejects.toSatisfy(clashed)
    expect(asked).toBe(1)
    // Anything else is not asked again: it may have been done, or is a refusal that says why
    asked = 0
    pauses.length = 0
    await expect(
      overClashes(async () => {
        asked++
        throw new ConvexError({ code: 'limit', message: 'no' })
      }, clock),
    ).rejects.toBeInstanceOf(ConvexError)
    expect([asked, pauses]).toEqual([1, []])
  })

  test('a check of a version’s files is waited for as long as their size asks for, and never as long as the command waits', async () => {
    const { checkMs, CHECK_MS } = await import('./content')
    const { FINISH_MS } = await import('./publish')
    expect([checkMs([{ size: 2_000_000 }]), checkMs([{ size: 3_000_000_000 }, { size: 2_000_000_000 }])]).toEqual([25_040, 80_000])
    // Ten seconds less than the minute and a half the command waits, which is also how long a publish is gone on with
    expect([CHECK_MS, FINISH_MS]).toEqual([80_000, 80_000])
  })
})

describe('a publish that is finished on a machine with little to spare, where every step is let through late', () => {
  const put: (() => void)[] = []
  afterEach(() => {
    for (const back of put.splice(0)) back()
  })
  /**
   * A publish begun, with `finish` still to be asked for, on a backend where time passes as
   * `takes` says: before the first step, before the check is started, before the key is read
   * that what the check asks is signed with, while the content service checks the files, and
   * before the last step, as it does for each of them that waits to be let through. How long
   * the backend waits for the content service is counted on the same clock, and `checks` has
   * how long that was each time the content service was asked.
   */
  async function slowPublish() {
    const t = backend()
    await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const begun = await m.as.action(api.publish.begin, { slug: 'plan', title: 'Plan', files: page })
    const takes = { gate: 0, starting: 0, signing: 0, check: 0, publishing: 0 }
    const late = (fn: unknown, ms: () => number) => {
      const held = fn as { _handler: (...all: unknown[]) => unknown }
      const real = held._handler
      held._handler = (...all) => {
        vi.setSystemTime(Date.now() + ms())
        return real(...all)
      }
      put.push(() => {
        held._handler = real
      })
    }
    const publishing = await import('./publish')
    late(publishing._gate, () => takes.gate)
    late((await import('./content')).verify, () => takes.starting)
    late((await import('./keys')).current, () => takes.signing)
    late(publishing._finish, () => takes.publishing)
    const waited: number[] = []
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
      waited.push(ms)
      const ending = new AbortController()
      setTimeout(() => ending.abort(new DOMException('The operation timed out.', 'TimeoutError')), ms)
      return ending.signal
    })
    put.push(() => timeout.mockRestore())
    const checks: number[] = []
    const answers = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation(async (...asked) => {
      if (String(asked[0]).endsWith('/control/verify')) {
        checks.push(waited.at(-1)!)
        // A second at a time, and for no longer than the backend waits for the answer
        for (let passed = 0; passed < takes.check; passed += 1000) {
          await vi.advanceTimersByTimeAsync(1000)
          asked[1]?.signal?.throwIfAborted()
        }
      }
      return answers(...asked)
    })
    return {
      takes,
      checks,
      as: m.as,
      version: { artifactId: begun.artifactId, version: begun.version },
      /** Asks for the publish to be finished, as the command does: how it was answered, and how long after it was asked. */
      finish: async () => {
        const asked = Date.now()
        const answer = await code(m.as.action(api.publish.finish, { artifactId: begun.artifactId, version: begun.version }))
        return [answer, Date.now() - asked]
      },
      /** Whether the version is the page yet, and whether an outcome is recorded for it. */
      stands: () =>
        t.run(async (ctx) => [
          (await ctx.db.query('versions').collect()).map((v) => v.status),
          (await ctx.db.query('publications').collect()).filter((p) => p.result !== undefined).length,
        ]),
    }
  }

  test('a check is waited for only what is left of the eighty seconds when it can be asked, one cut short publishes nothing, and the command, answered in time, asks again', async () => {
    const p = await slowPublish()
    // The first step is let through after most of a minute. Starting the check and reading the
    // key take twelve seconds more, and the check itself would take twenty: it would end, and
    // the page be published, a second after the command had stopped waiting.
    Object.assign(p.takes, { gate: 59_000, starting: 7_000, signing: 5_000, check: 20_000 })
    // The check is waited for the nine seconds that are left of eighty, and the command is told to ask again
    expect(await p.finish()).toEqual(['unavailable', 80_000])
    expect([p.checks, await p.stands()]).toEqual([[9_000], [['staging'], 0]])
    // Asked again once the machine has time to spare, the check is given what its files' size asks for, and the page is published
    Object.assign(p.takes, { gate: 0, starting: 0, signing: 0, check: 3_000 })
    expect(await p.finish()).toEqual(['ok', 3_000])
    expect([p.checks, await p.stands()]).toEqual([
      [9_000, 25_001],
      [['live'], 1],
    ])
  })

  test('a last step whose transaction begins after the eighty seconds publishes nothing, nor does a check for which no time is left when it can be asked, and an outcome that is recorded is given however late', async () => {
    const p = await slowPublish()
    // The check ends a second before the eighty seconds are up, and the transaction of the step that publishes begins two seconds later
    Object.assign(p.takes, { gate: 59_000, check: 20_000, publishing: 2_000 })
    expect(await p.finish()).toEqual(['unavailable', 81_000])
    expect([p.checks, await p.stands()]).toEqual([[21_000], [['staging'], 0]])
    // The time is gone while what the check asks is signed: the content service is asked nothing
    Object.assign(p.takes, { gate: 70_000, starting: 6_000, signing: 6_000, check: 0, publishing: 0 })
    expect(await p.finish()).toEqual(['unavailable', 82_000])
    // And where the first step alone was let through after all of it
    Object.assign(p.takes, { gate: 81_000, starting: 0, signing: 0 })
    expect(await p.finish()).toEqual(['unavailable', 81_000])
    expect([p.checks, await p.stands()]).toEqual([[21_000], [['staging'], 0]])
    // Published in time, with a second to spare at the last step
    Object.assign(p.takes, { gate: 59_000, check: 20_000 })
    expect(await p.finish()).toEqual(['ok', 79_000])
    expect(await p.stands()).toEqual([['live'], 1])
    // What was recorded is given to a command that asks again, and to an asking of before that reaches its last step late: neither publishes anything
    Object.assign(p.takes, { gate: 85_000, check: 0 })
    expect(await p.finish()).toEqual(['ok', 85_000])
    expect(await p.as.mutation(internal.publish._finish, { ...p.version, by: Date.now() - 1 })).toMatchObject({ slug: 'plan', version: 1 })
    expect(p.checks).toEqual([21_000, 21_000])
  })
})

describe('a function that an action or a route runs, given up on by the backend because another caller touched the same record', () => {
  const put: (() => void)[] = []
  afterEach(() => {
    for (const back of put.splice(0)) back()
  })
  /**
   * Has one of the backend's own functions fail the next time it is run, as the backend program
   * fails one it gave up on, with nothing of it done. Answers with how often it has been run since.
   */
  function givenUpOnOnce(fn: unknown) {
    const held = fn as { _handler: (...all: unknown[]) => unknown }
    const real = held._handler
    let runs = 0
    held._handler = (...all) => {
      if (++runs === 1)
        throw new Error('Documents read from or written to the "rateLimits" table changed while this mutation was being run and on every subsequent retry.')
      return real(...all)
    }
    put.push(() => {
      held._handler = real
    })
    return () => runs
  }
  /**
   * Lets the clock go on, a little at a time, until something has come about. What is waited
   * for runs by itself and takes the machine's own time as well as the clock's, so each step
   * of the clock is given a moment of real time, and the clock is moved far less than the three
   * minutes after which a notification is looked at a second time.
   */
  async function comes(what: () => boolean | Promise<boolean>): Promise<void> {
    for (let steps = 0; steps < 3000 && !(await what()); steps++) {
      await vi.advanceTimersByTimeAsync(10)
      await new Promise((r) => realTimeout(r, 2))
    }
  }
  /** Lets the moment go by that is waited before a function is asked for again, until whatever was asked is answered. */
  async function answered<A>(asked: Promise<A>): Promise<A> {
    let over = false
    const done = () => {
      over = true
    }
    asked.then(done, done)
    await comes(() => over)
    return asked
  }

  test('the token a display signs out with is given all the same, the count against the person having been asked for again', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const runs = givenUpOnOnce((await import('./displays'))._signOutClaims)
    const given = await answered(alice.browser.action(api.displays.signOutToken, { key: displayKey('alice') }))
    expect([claimsOf(given.token).sub, given.raisesTo, runs()]).toEqual([alice.display.id, 1, 2])
  })

  test('the key a browser subscribes to notifications with is given all the same', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const runs = givenUpOnOnce((await import('./push'))._gate)
    expect([await answered(alice.browser.action(api.push.publicKey, {})), runs()]).toEqual(['the-key-a-browser-subscribes-with', 2])
  })

  test('a showing is given its one ticket all the same', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const p = await publish(await machineOf(t, 'alice'), 'plan')
    const mount = await alice.browser.mutation(api.mounts.create, { artifactId: p.artifactId, displayKey: displayKey('alice') })
    const runs = givenUpOnOnce((await import('./mounts'))._take)
    const { ticket } = await answered(alice.browser.action(api.mounts.ticket, { mountId: mount.mountId }))
    expect([claimsOf(ticket).m, runs()]).toEqual([mount.mountId, 2])
  })

  test('the key the backend signs with is kept all the same, the first time one is needed', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const runs = givenUpOnOnce((await import('./keys')).keep)
    const given = await answered(alice.browser.action(api.displays.signOutToken, { key: displayKey('alice') }))
    expect([claimsOf(given.token).sub, runs(), (await t.run((ctx) => ctx.db.query('signingKeys').collect())).length]).toEqual([alice.display.id, 2, 1])
  })

  test('a session a browser ends is ended, and the browser is told so and not to try again', async () => {
    const { t, machine } = await installed()
    const laptop = await pair(t, (await machine.mutation(api.sessions.inviteOwner, {})).code)
    const runs = givenUpOnOnce((await import('./sessions'))._end)
    const ended = await answered(endOf(t, laptop))
    expect([ended.status, runs(), await alive(laptop.browser)]).toEqual([200, 2, false])
  })

  test('a sign-out token a display presents is taken, and the display is signed out', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const { token } = await alice.browser.action(api.displays.signOutToken, { key: displayKey('alice') })
    const runs = givenUpOnOnce((await import('./displays'))._signOutByToken)
    const presented = await answered(
      t.fetch('/display/signout', { method: 'POST', body: JSON.stringify({ token }), headers: { 'content-type': 'application/json' } }),
    )
    expect([presented.status, runs(), ((await t.run((ctx) => ctx.db.get(alice.display.id as never))) as any).epoch]).toEqual([200, 2, 1])
  })

  test('what a notification was pushed to is recorded, so that it is pushed there once', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    await alice.browser.mutation(api.push.subscribe, { key: displayKey('alice'), endpoint: PUSH('alive'), p256dh: 'p', auth: 'a' })
    await vi.advanceTimersByTimeAsync(200_000)
    const runs = givenUpOnOnce((await import('./push'))._pushed)
    const n = await m.as.mutation(api.notifications.send, { text: 'later' })
    const pushedTo = async () => ((await t.run((ctx) => ctx.db.get(n.id as never))) as any).pushedTo ?? []
    // It is pushed by itself as soon as it is sent, and what was pushed to is asked to be recorded a moment after the first asking
    await comes(async () => (await pushedTo()).length > 0)
    expect([runs(), await pushedTo()]).toEqual([2, [alice.display.id]])
    expect(await t.action(internal.push.deliver, { notificationId: n.id })).toBe(0)
    expect(sender.asked.map((a) => a.subscription.endpoint)).toEqual([PUSH('alive')])
  }, 30_000)

  test('a job the content service has done is settled, and not left to be done over', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const runs = givenUpOnOnce((await import('./content'))._settle)
    await alice.browser.mutation(api.displays.signOut, { key: displayKey('alice') })
    const jobs = () => t.run((ctx) => ctx.db.query('contentJobs').collect())
    // The job runs by itself, and waits a moment of its own before it asks again
    await comes(async () => (await jobs()).length === 0)
    expect([runs(), await jobs(), content.calls.map((c) => c.op)]).toEqual([2, [], ['revoke']])
  }, 30_000)
})

describe('what is written down', () => {
  /** Everything the backend logs while a test runs: each line as it was written, and as the event it is. */
  function written() {
    const raw: string[] = []
    const events: Record<string, any>[] = []
    const spies = (['log', 'warn', 'error'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        raw.push(args.map(String).join(' '))
        try {
          events.push({ level, ...JSON.parse(String(args[0])) })
        } catch {}
      }),
    )
    return {
      raw,
      events,
      of: (event: string) => events.filter((e) => e.event === event),
      stop: () => {
        for (const spy of spies) spy.mockRestore()
      },
    }
  }

  test('a machine being enrolled, revoked, and asking again are each written down', async () => {
    const out = written()
    try {
      const t = backend()
      const alice = await person(t, 'alice')
      const m = await machineOf(t, 'alice', 'the laptop in the hall')
      expect(out.of('machine.enrolled')).toMatchObject([{ machineId: m.id, level: 'log' }])
      await alice.browser.mutation(api.machines.revoke, { machineId: m.id })
      await settle(t)
      expect(out.of('machine.revoked')).toMatchObject([{ machineId: m.id, by: 'person' }])
      // Its token is good for a few minutes yet, and it is refused all the same: that is worth a line
      expect(await code(m.as.query(api.machines.me, {}))).toBe('unauthenticated')
      expect(out.of('auth.refused')).toMatchObject([{ machineId: m.id, reason: 'machine_revoked', level: 'warn' }])
      // Knowing a revoked machine's id is not holding its key: asking with no proof of that is refused, and is not a line
      const asked = await t.fetch('/bridge/token', { method: 'POST', body: JSON.stringify({ machine: m.id, proof: 'x.y.z' }) })
      expect([asked.status, ((await asked.json()) as { reason?: string }).reason]).toEqual([401, 'signature'])
      expect(out.of('token.refused')).toEqual([])
      // A machine that does hold its key, revoked, and still asking: that is written down, once an hour and not each time
      const pair = await generateKeyPair('ES256', { extractable: true })
      const jwk = await exportJWK(pair.publicKey)
      const real = await t.mutation(internal.bridge.enroll, {
        subject: 'user_alice',
        name: 'held',
        publicKey: { kty: 'EC', crv: 'P-256', x: jwk.x!, y: jwk.y! },
      })
      if ('error' in real) throw new Error(real.error)
      const proof = () =>
        new SignJWT({})
          .setProtectedHeader({ alg: 'ES256' })
          .setIssuer(real.machineId)
          .setAudience(`${SITE}/bridge/token`)
          .setIssuedAt()
          .setJti(crypto.randomUUID())
          .sign(pair.privateKey)
      const ask = async () => {
        const r = await t.fetch('/bridge/token', { method: 'POST', body: JSON.stringify({ machine: real.machineId, proof: await proof() }) })
        return [r.status, ((await r.json()) as { reason?: string }).reason]
      }
      expect((await ask())[0]).toBe(200)
      await alice.browser.mutation(api.machines.revoke, { machineId: real.machineId })
      await settle(t)
      for (let i = 0; i < 5; i++) expect(await ask()).toEqual([401, 'revoked'])
      expect(out.of('token.refused')).toMatchObject([{ machineId: real.machineId, reason: 'revoked' }])
      await vi.advanceTimersByTimeAsync(3_600_000)
      expect(await ask()).toEqual([401, 'revoked'])
      expect(out.of('token.refused')).toHaveLength(2)
      // What anyone can send, as often as they like, without being paired or enrolled, is not written down at all.
      // (The backend's own key is made the first time it is needed, which is said once.)
      await t.fetch('/.well-known/jwks.json')
      const lines = out.raw.length
      // A machine It holds no record of is told that in so many words, as one is after everything was erased: a machine goes by that word, and by `revoked`, and by no other
      const nobodys = await t.fetch('/bridge/token', { method: 'POST', body: JSON.stringify({ machine: 'made-up-by-the-caller', proof: 'x.y.z' }) })
      expect([nobodys.status, ((await nobodys.json()) as { reason?: string }).reason]).toEqual([401, 'unknown'])
      for (let i = 0; i < 20; i++) {
        expect((await t.fetch('/bridge/token', { method: 'POST', body: JSON.stringify({ machine: 'made-up-by-the-caller', proof: 'x.y.z' }) })).status).toBe(
          401,
        )
        expect((await t.fetch('/bridge/enroll', { method: 'POST', body: '{}' })).status).toBe(401)
        expect((await t.fetch('/bridge/enroll', { method: 'POST', body: JSON.stringify({ code: 'made-up-by-the-caller', publicKey: 'no key' }) })).status).toBe(
          400,
        )
        expect((await tokenFor(t, `it_session_nobodys=${'x'.repeat(43)}`)).status).toBe(401)
        expect((await t.fetch('/session/redeem', { method: 'POST', body: JSON.stringify({ code: 'made-up-by-the-caller' }) })).status).toBe(403)
        expect((await endOf(t, { session: 'made-up-by-the-caller', cookie: `it_session_nobodys=${'x'.repeat(43)}` })).status).toBe(401)
        expect((await t.fetch('/display/signout', { method: 'POST', body: JSON.stringify({ token: 'not.a.token' }) })).status).toBe(401)
      }
      expect(out.raw.slice(lines)).toEqual([])
      expect(out.raw.join('\n')).not.toContain('made-up-by-the-caller')
      expect(out.raw.join('\n')).not.toContain('the laptop in the hall')
    } finally {
      out.stop()
    }
  })

  test('a look at another person’s things is written down, though the one who looked is told only that there is no such thing', async () => {
    const out = written()
    try {
      const t = backend()
      const alice = await person(t, 'alice')
      const bob = await person(t, 'bob')
      const am = await machineOf(t, 'alice')
      const p = await publish(am, 'plan')
      expect(out.of('access.denied')).toEqual([])
      expect(await code(bob.browser.query(api.artifacts.get, { artifactId: p.artifactId }))).toBe('not_found')
      expect(await code(bob.browser.mutation(api.machines.revoke, { machineId: am.id }))).toBe('not_found')
      expect(await code(bob.browser.mutation(api.displays.forget, { displayId: alice.display.id }))).toBe('not_found')
      expect(out.of('access.denied')).toMatchObject([
        { what: 'page', id: p.artifactId, level: 'warn' },
        { what: 'machine', id: am.id },
        { what: 'display', id: alice.display.id },
      ])
      // Whoever looked is named by their own id, which is not the owner's
      const owner = await t.run((ctx) => ctx.db.get(p.artifactId).then((a) => a!.userId))
      for (const line of out.of('access.denied')) expect(line.userId).not.toBe(owner)
      // Something that does not exist at all is nobody's attempt on anybody
      await alice.browser.mutation(api.artifacts.remove, { artifactId: p.artifactId })
      await settle(t)
      expect(await code(bob.browser.query(api.artifacts.get, { artifactId: p.artifactId }))).toBe('not_found')
      expect(out.of('access.denied')).toHaveLength(3)
      await settle(t)
    } finally {
      out.stop()
    }
  })

  test('a limit that is reached is written down with its rule, once a minute however hard it is pressed', async () => {
    const out = written()
    try {
      const t = backend()
      const alice = await person(t, 'alice')
      await alice.browser.mutation(api.account.exportStart, {})
      await settle(t)
      expect(out.of('limit.reached')).toEqual([])
      // The call that takes the last of what was allowed is the one that is written down
      await alice.browser.mutation(api.account.exportStart, {})
      await settle(t)
      expect(out.of('limit.reached')).toMatchObject([{ rule: 'export', level: 'warn' }])
      const lines = out.raw.length
      // Every call after it is refused, and none of those is a line
      for (let i = 0; i < 50; i++) expect(await code(alice.browser.mutation(api.account.exportStart, {}))).toBe('rate_limited')
      await settle(t)
      expect(out.raw.length).toBe(lines)
      // Pressed for minutes on end, it is said once a minute at most: each time a little is allowed again and taken
      for (let i = 0; i < 40; i++) {
        await vi.advanceTimersByTimeAsync(15_000)
        await code(alice.browser.mutation(api.account.exportStart, {}))
        await settle(t)
      }
      expect(out.of('limit.reached').length).toBeGreaterThan(2)
      expect(out.of('limit.reached').length).toBeLessThanOrEqual(11)
      // Enrolling is counted against the person's subject, which is no id of the backend's own, and that is not written down
      for (let i = 0; i < 6; i++)
        await t.mutation(internal.bridge.enroll, { subject: subjectOf('alice'), name: 'm', publicKey: { ...KEY, x: `enroll${i}` } }).catch(() => {})
      await settle(t)
      expect(out.of('limit.reached').some((e) => e.rule === 'enroll' && e.who === undefined)).toBe(true)
      expect(out.raw.join('\n')).not.toContain('user_alice')
    } finally {
      out.stop()
    }
  })

  test.each([
    { correction: 'no clock change', setBack: 0, recovered: false },
    { correction: 'a one-hour clock correction', setBack: 3_600_000, recovered: false },
    { correction: 'a clock correction handled by a previous version', setBack: 3_600_000, recovered: true },
    { correction: 'a previous correction with its old warning now only three milliseconds ahead', setBack: 3, recovered: true },
  ])('limit warnings remain one minute apart after $correction', async ({ setBack, recovered }) => {
    const out = written()
    try {
      const t = backend()
      const alice = await person(t, 'alice')
      const ask = () => alice.browser.mutation(api.account.exportStart, {})
      await ask()
      await ask()
      await runWhatIsDue(t)
      expect(out.of('limit.reached')).toMatchObject([{ rule: 'export', level: 'warn' }])
      expect(out.of('limit.reached')).toHaveLength(1)

      const correctedAt = Date.now() - setBack
      vi.setSystemTime(correctedAt)
      if (setBack) {
        if (recovered) {
          // An older version restarted the count thirty seconds ago but kept the warning's old time.
          await t.run(async (ctx) => {
            const row = (await ctx.db.query('rateLimits').collect()).find((row) => row.key === `export:${alice.user}`)!
            await ctx.db.patch(row._id, { tokens: 1, updatedAt: correctedAt - 30_000 })
          })
        }
        // The bucket has two tokens after reset or refill. This call leaves one and writes no warning.
        await ask()
        const count = await t.run(async (ctx) => (await ctx.db.query('rateLimits').collect()).find((row) => row.key === `export:${alice.user}`))
        expect(count).toMatchObject({ tokens: 1, updatedAt: correctedAt, saidAt: correctedAt })
        await ask()
        await runWhatIsDue(t)
        expect(out.of('limit.reached')).toHaveLength(1)
      }

      for (const elapsed of [0, 15_000, 30_000, 45_000, 59_999, 60_000, 75_000, 90_000, 105_000, 119_999, 120_000]) {
        vi.setSystemTime(correctedAt + elapsed)
        // This bucket earns one token every thirty seconds. Refusals never add a log line.
        expect(await code(ask())).toBe(elapsed > 0 && elapsed % 30_000 === 0 ? 'ok' : 'rate_limited')
        for (let i = 0; i < 5; i++) expect(await code(ask())).toBe('rate_limited')
        await runWhatIsDue(t)
        expect(out.of('limit.reached')).toHaveLength(1 + Math.floor(elapsed / 60_000))
      }
    } finally {
      out.stop()
    }
  })

  test('a call that reaches a limit and then fails gives back what it took, and writes nothing, however often it is made', async () => {
    const out = written()
    try {
      const t = backend()
      await person(t, 'alice')
      const m = await machineOf(t, 'alice')
      // Fourteen notifications leave room for one more. (The clock is not moved in between: what is allowed comes back with time.)
      for (let i = 0; i < 14; i++) await m.as.mutation(api.notifications.send, { text: `note ${i}` })
      await runWhatIsDue(t)
      expect(out.of('limit.reached')).toEqual([])
      // The fifteenth, twenty times over, names a display that is not there: counted, then refused, then not counted after all
      for (let i = 0; i < 20; i++) expect(await code(m.as.mutation(api.notifications.send, { text: 'again', display: 'nowhere' }))).toBe('not_found')
      dropWhatAFailedCallScheduled()
      // One that is kept takes the last of what was allowed
      await m.as.mutation(api.notifications.send, { text: 'the fifteenth' })
      expect(await code(m.as.mutation(api.notifications.send, { text: 'one too many' }))).toBe('rate_limited')
      await runWhatIsDue(t)
      // And that one is the one line: none of the twenty that failed, and none of the refusals after
      expect(out.of('limit.reached')).toMatchObject([{ rule: 'notify' }])
      expect(out.of('limit.reached')).toHaveLength(1)
    } finally {
      out.stop()
    }
  })

  test('a limit counted in kilobytes is written down by the call that leaves too little for another like it', async () => {
    const out = written()
    try {
      const t = backend()
      await person(t, 'alice')
      const m = await machineOf(t, 'alice')
      const p = await publish(m, 'plan')
      // Each write stores about 480 KB, and the page may store 8192 KB at once
      const big = JSON.stringify({ text: 'x'.repeat(480 * 1024) })
      let wrote = 0
      for (; wrote < 40; wrote++) if ((await code(m.as.mutation(api.state.patch, { slug: 'plan', patch: big, replace: true }))) !== 'ok') break
      await settle(t)
      expect(wrote).toBeGreaterThan(10)
      expect(wrote).toBeLessThan(30)
      // It was said before the first refusal, by the last write that was taken, though plenty was left by the count of one
      expect(out.of('limit.reached').map((e) => e.rule)).toContain('stateKilobytesPage')
      const count = () => t.run(async (ctx) => (await ctx.db.query('rateLimits').collect()).find((row) => row.key === `stateKilobytesPage:${p.artifactId}`))
      const warned = (await count())!
      expect(warned.saidAt).toBe(warned.updatedAt)
      // A smaller write that arrived out of order can still fit, but must not move the warning backwards.
      vi.setSystemTime(warned.updatedAt - 3)
      await m.as.mutation(api.state.patch, { slug: 'plan', patch: '{"text":"small"}', replace: true })
      expect(await count()).toMatchObject({ updatedAt: warned.updatedAt, saidAt: warned.saidAt })
    } finally {
      out.stop()
    }
  })

  test('nothing written down holds a name, a title, a key, a token, or what a page or a person sent', async () => {
    const out = written()
    try {
      const t = backend()
      const alice = await person(t, 'alice')
      const m = await machineOf(t, 'alice', 'private machine name')
      await alice.browser.mutation(api.displays.rename, { displayId: alice.display.id, name: 'private display name' })
      const p = await publish(m, 'private-slug', { state: '{"note":"private state"}', session: SESSION })
      await alice.browser.mutation(api.actions.submit, {
        artifactId: p.artifactId,
        displayKey: displayKey('alice'),
        envelope: envelope('click-0001', { name: 'private-action', payload: '{"said":"private payload"}' }),
      })
      await alice.browser.mutation(api.state.storeSet, { artifactId: p.artifactId, key: 'k', value: '"private store"' })
      await m.as.mutation(api.notifications.send, { text: 'private notification', slug: 'private-slug' })
      await alice.browser.mutation(api.push.subscribe, {
        key: displayKey('alice'),
        endpoint: PUSH('gone-private-endpoint'),
        p256dh: 'private-p256dh',
        auth: 'private-auth',
      })
      await m.as.mutation(api.notifications.send, { text: 'private notification two', slug: 'private-slug' })
      await settle(t)
      const { token } = await alice.browser.action(api.displays.signOutToken, { key: displayKey('alice') })
      const post = (body: unknown) =>
        t.fetch('/display/signout', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })
      expect((await post({ token })).status).toBe(200)
      expect((await post({ token: `${token}x` })).status).toBe(401)
      await alice.browser.mutation(api.account.exportStart, {})
      // A screen is paired with a code, after a wrong one was tried, and is later forgotten
      const invited = await alice.browser.mutation(api.sessions.inviteScreen, {})
      expect((await redeem(t, 'a-private-wrong-code')).status).toBe(401)
      const screen = await pair(t, invited.code)
      const tablet = await screen.browser.mutation(api.displays.register, { key: 'private-screen-key-01', userAgent: 'x' })
      await alice.browser.mutation(api.displays.forget, { displayId: tablet.id })
      const other = await pair(t, (await alice.browser.mutation(api.sessions.inviteScreen, {})).code)
      expect((await endOf(t, other)).status).toBe(200)
      await alice.browser.mutation(api.account.requestDeletion, { confirm: 'erase everything', user: alice.user })
      await settle(t)
      // The scenario did write things down, among them the ones a person would later ask about
      for (const event of [
        'machine.enrolled',
        'display.registered',
        'display.signed_out',
        'push.dropped',
        'account.export',
        'invite.made',
        'code.refused',
        'session.begun',
        'session.ended',
        'display.forgotten',
        'account.deletion_requested',
        'account.deleted',
      ])
        expect(out.of(event).length, event).toBeGreaterThan(0)
      const all = out.raw.join('\n')
      const credentials = [invited.code, screen.cookie.split('=')[1]!, screen.token, screen.token.split('.')[2]!, other.cookie.split('=')[1]!]
      for (const secret of ['private', token, token.split('.')[2], displayKey('alice'), 'user_alice', 'Title of', '"d":', ...credentials])
        expect(all.includes(secret), `the log holds ${secret.slice(0, 12)}`).toBe(false)
      // And every line is one event with a name
      for (const line of out.raw) expect(() => JSON.parse(line).event.length).not.toThrow()
    } finally {
      out.stop()
    }
  })
})

describe('publication transactions', () => {
  test('opening validates the display before ownership and showing commit together', async () => {
    const t = backend()
    await person(t, 'alice')
    const first = await machineOf(t, 'alice')
    const next = await machineOf(t, 'alice', 'next')
    const p = await publish(first, 'atomic', { session: SESSION })
    const mine = { harness: 'pi', id: 'new-conversation' }
    expect(await code(next.as.mutation(api.displays.show, { slug: 'atomic', display: 'missing', session: mine }))).toBe('not_found')
    expect(await t.run((ctx) => ctx.db.get(p.artifactId))).toMatchObject({ machineId: first.id, session: SESSION })
    const screen = await paired(t, 'alice', 'screen', displayKey('atomic'))
    const shown = await next.as.mutation(api.displays.show, { slug: 'atomic', display: screen.display.name, session: mine })
    expect(shown).toMatchObject({ took: true, displays: [screen.display.name] })
    expect(await t.run((ctx) => ctx.db.get(p.artifactId))).toMatchObject({ machineId: next.id, session: mine })
    expect(await t.run((ctx) => ctx.db.get(screen.display.id))).toMatchObject({ showing: { artifactId: p.artifactId } })
    const before = await t.run((ctx) => ctx.db.get(screen.display.id))
    // Validation reached after display writes still rolls back both parts of the mutation.
    expect(await code(first.as.mutation(api.displays.show, { slug: 'atomic', session: { harness: 'x'.repeat(41), id: 'bad' } }))).toBe('invalid')
    expect(await t.run((ctx) => ctx.db.get(p.artifactId))).toMatchObject({ machineId: next.id, session: mine })
    expect(await t.run((ctx) => ctx.db.get(screen.display.id))).toEqual(before)
  })

  test('only an explicit label from the owning conversation changes its label', async () => {
    const t = backend()
    await person(t, 'alice')
    const owner = await machineOf(t, 'alice')
    const other = await machineOf(t, 'alice', 'other')
    const p = await publish(owner, 'label', { session: SESSION, agent: 'Original' })
    await publish(owner, 'label', { session: SESSION, agent: 'Renamed', agentExplicit: true })
    await publish(owner, 'label', { session: SESSION, agent: SESSION.harness })
    await publish(other, 'label', { session: SESSION, agent: 'Foreign', agentExplicit: true })
    expect(await t.run((ctx) => ctx.db.get(p.artifactId))).toMatchObject({ agent: 'Renamed', machineId: owner.id, session: SESSION })
  })

  test('an automatic alias takeover refuses an owner changed before begin or during upload', async () => {
    const t = backend()
    await person(t, 'alice')
    const owner = await machineOf(t, 'alice')
    const other = await machineOf(t, 'alice', 'other')
    const p = await publish(owner, 'alias', { session: SESSION })
    const next = { harness: SESSION.harness, id: 'continued' }
    const expectedOwner = { machineId: owner.id, session: SESSION }
    const request = { slug: 'alias', title: 'continued', files: page, session: next, take: true, expectedOwner }
    const begun = await owner.as.action(api.publish.begin, request)
    await other.as.mutation(api.artifacts.take, { slug: 'alias', session: next })
    expect(await code(owner.as.action(api.publish.finish, { artifactId: p.artifactId, version: begun.version }))).toBe('conflict')
    expect(await code(owner.as.action(api.publish.begin, request))).toBe('conflict')
    expect(await t.run((ctx) => ctx.db.get(p.artifactId))).toMatchObject({ machineId: other.id, currentVersion: 1 })
    await publish(owner, 'alias', { session: next, take: true })
    expect(await t.run((ctx) => ctx.db.get(p.artifactId))).toMatchObject({ machineId: owner.id, session: next })
  })

  test('a lost completion is recovered after newer publications prune its content version', async () => {
    const t = backend()
    await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const request = { slug: 'receipt', title: 'Original', files: page, operation: 'stable-publication-identity' }
    const begun = await m.as.action(api.publish.begin, request)
    const original = await m.as.action(api.publish.finish, { artifactId: begun.artifactId, version: begun.version })
    const checked = content.calls.filter((c) => c.op === 'verify').length
    expect(await m.as.action(api.publish.finish, { artifactId: begun.artifactId, version: begun.version })).toEqual(original)
    expect(content.calls.filter((c) => c.op === 'verify')).toHaveLength(checked)
    for (let n = 0; n < LIMITS.versionsKept + 1; n++) await publish(m, 'receipt')
    expect((await t.run((ctx) => ctx.db.query('versions').collect())).some((v) => v.artifactId === begun.artifactId && v.n === 1)).toBe(false)
    const live = await t.run((ctx) => ctx.db.get(begun.artifactId))
    const again = await m.as.action(api.publish.begin, request)
    expect(again).toMatchObject({ artifactId: begun.artifactId, version: 1, upload: { grant: '' } })
    expect(await m.as.action(api.publish.resume, { operation: request.operation })).toEqual(again)
    const other = await machineOf(t, 'alice', 'other')
    expect(await code(other.as.action(api.publish.resume, { operation: request.operation }))).toBe('not_found')
    expect(await m.as.action(api.publish.finish, { artifactId: begun.artifactId, version: 1 })).toEqual(original)
    expect(await t.run((ctx) => ctx.db.get(begun.artifactId))).toEqual(live)
    expect(await code(m.as.action(api.publish.begin, { ...request, title: 'Different request' }))).toBe('conflict')
  })

  test('a begin refused for what it asked is said to be settled, and one refused for its identity is not', async () => {
    const t = backend()
    await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    // What an action passes on of a mutation's refusal arrives here as JSON in JSON
    const refusal = (begun: Promise<unknown>) =>
      begun.then(
        () => null,
        (e: ConvexError<string>) => {
          let data: unknown = e.data
          while (typeof data === 'string') data = JSON.parse(data)
          return data as { code: string; message: string; settled?: boolean }
        },
      )
    await publish(m, 'tour-checklist', { title: 'My checklist', state: '{"added":[],"note":""}' })
    const tour = { slug: 'tour-checklist', title: 'A checklist', state: '{"added":[],"note":""}', files: page, tour: 'checklist' }
    expect(await refusal(m.as.action(api.publish.begin, { ...tour, operation: 'tour-conflict-identity' }))).toMatchObject({
      code: 'conflict',
      settled: true,
      message: expect.stringContaining('tour does not own'),
    })
    const owner = { machineId: m.id, session: { harness: 'claude', id: 'someone-else' } }
    const taking = { slug: 'tour-checklist', title: 'Mine', files: page, session: SESSION, take: true, expectedOwner: owner }
    expect(await refusal(m.as.action(api.publish.begin, { ...taking, operation: 'changed-owner-identity' }))).toMatchObject({
      code: 'conflict',
      settled: true,
      message: expect.stringContaining('changed owner'),
    })
    // Nothing was recorded under either identity: the same one can be used again
    await m.as.action(api.publish.begin, { slug: 'other', title: 'Other', files: page, operation: 'tour-conflict-identity' })
    const used = await refusal(m.as.action(api.publish.begin, { slug: 'other', title: 'Changed', files: page, operation: 'tour-conflict-identity' }))
    expect(used).toMatchObject({ code: 'conflict', message: 'That publication identity was used for another request.' })
    expect(used?.settled).toBeUndefined()
  })

  test('a failed preparation keeps a named publication available to recover', async () => {
    const t = backend()
    await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const operation = 'preparation-can-be-retried'
    content.stageOk = false
    expect(await code(m.as.action(api.publish.begin, { slug: 'prepared', title: 'Prepared', files: page, operation }))).toBe('unavailable')
    content.stageOk = true
    const resumed = await m.as.action(api.publish.resume, { operation })
    expect(resumed.version).toBe(1)
    expect(await m.as.action(api.publish.finish, { artifactId: resumed.artifactId, version: resumed.version })).toMatchObject({ version: 1 })
    expect(await totals(t)).toMatchObject({ stagingCount: 0, stagingBytes: 0 })
  })

  test('a delayed preparation failure cannot abandon a resumed publication', async () => {
    const t = backend()
    await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    let reached!: () => void
    let release!: () => void
    const preparing = new Promise<void>((resolve) => (reached = resolve))
    const held = new Promise<void>((resolve) => (release = resolve))
    const fetchContent = vi.mocked(fetch).getMockImplementation()!
    let first = true
    vi.mocked(fetch).mockImplementation(async (...args) => {
      if (String(args[0]).endsWith('/control/stage') && first) {
        first = false
        reached()
        await held
        return new Response(null, { status: 503 })
      }
      return fetchContent(...args)
    })
    const operation = 'concurrent-preparation-failure'
    const beginning = code(m.as.action(api.publish.begin, { slug: 'shared', title: 'Shared', files: page, operation }))
    try {
      await preparing
      const resumed = await m.as.action(api.publish.resume, { operation })
      release()
      expect(await beginning).toBe('unavailable')
      expect(await m.as.action(api.publish.finish, { artifactId: resumed.artifactId, version: resumed.version })).toMatchObject({ version: 1 })
      expect(await totals(t)).toMatchObject({ stagingCount: 0, stagingBytes: 0 })
    } finally {
      release()
      await beginning
    }
  })

  test('a recorded completion is recovered when new finishes have exhausted their rate limit', async () => {
    const t = backend()
    await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const request = { slug: 'limited-receipt', title: 'Original', files: page, operation: 'limited-publication-identity' }
    const begun = await m.as.action(api.publish.begin, request)
    const args = { artifactId: begun.artifactId, version: begun.version }
    const original = await m.as.action(api.publish.finish, args)
    const next = await m.as.action(api.publish.begin, { ...request, operation: 'another-publication-identity' })
    const waiting = { artifactId: next.artifactId, version: next.version }
    for (let n = 0; n < 29; n++) await m.as.mutation(internal.publish._gate, waiting)
    expect(await code(m.as.action(api.publish.finish, waiting))).toBe('rate_limited')
    const checked = content.calls.filter((c) => c.op === 'verify').length
    expect(await m.as.action(api.publish.resume, { operation: request.operation })).toMatchObject({ version: 1, upload: { grant: '' } })
    for (let n = 0; n < 3; n++) expect(await m.as.action(api.publish.finish, args)).toEqual(original)
    expect(content.calls.filter((c) => c.op === 'verify')).toHaveLength(checked)
    expect(await code(m.as.action(api.publish.finish, waiting))).toBe('rate_limited')
    expect(await t.run((ctx) => ctx.db.get(begun.artifactId))).toMatchObject({ currentVersion: 1, lastVersion: 2 })
    vi.setSystemTime(Date.now() + 1000)
    expect(await m.as.action(api.publish.finish, waiting)).toMatchObject({ version: 2 })
  })

  test('publication outcomes leave with the page and expire after thirty days', async () => {
    const t = backend()
    const alice = await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const p = await publish(m, 'removed-receipt')
    expect(await t.run((ctx) => ctx.db.query('publications').collect())).toHaveLength(1)
    await alice.browser.mutation(api.artifacts.remove, { artifactId: p.artifactId })
    await settle(t)
    expect(await t.run((ctx) => ctx.db.query('publications').collect())).toEqual([])
    await publish(m, 'old-receipt')
    vi.setSystemTime(Date.now() + PUBLICATION.receiptDays * 86_400_000 + 1)
    await t.mutation(internal.retention.sweepRecords, {})
    expect(await t.run((ctx) => ctx.db.query('publications').collect())).toEqual([])
  })

  test('the fixed publication budget covers a slow full version and cannot be renewed', async () => {
    const { PUBLICATION, uploadBudgetMs } = await import('@it/protocol')
    const t = backend()
    await person(t, 'alice')
    const m = await machineOf(t, 'alice')
    const files = Array.from({ length: 100 }, (_, n) => ({ path: n ? `${n}.bin` : 'index.html', size: 1024 * 1024, sha256: sha }))
    const request = { slug: 'slow', title: 'Slow', files, operation: 'fixed-publication-budget' }
    const begun = await m.as.action(api.publish.begin, request)
    // A version of 100 MB at 100,000 bytes a second, and one of the largest at 2.5 MB a second:
    // the budget is fixed, so on a slower line the largest page that arrives in time is smaller
    const time = Math.ceil(((100 * 1024 * 1024) / 100_000) * 1000)
    expect(PUBLICATION.budgetMs).toBeGreaterThan(Math.ceil((LIMITS.versionBytes / (2.5 * 1024 * 1024)) * 1000))
    expect(uploadBudgetMs(LIMITS.fileBytes)).toBeGreaterThan((LIMITS.fileBytes / 35_000) * 1000)
    expect(PUBLICATION.budgetMs).toBeGreaterThan(time)
    expect(PUBLICATION.deletedSeconds * 1000).toBeGreaterThan(PUBLICATION.grantTailMs)
    vi.setSystemTime(Date.now() + time)
    expect((await m.as.action(api.publish.begin, request)).deadline).toBe(begun.deadline)
    expect((await m.as.action(api.publish.finish, { artifactId: begun.artifactId, version: begun.version })).version).toBe(1)
    const late = await m.as.action(api.publish.begin, { slug: 'slow', title: 'Too late', files: page })
    vi.setSystemTime(Date.now() + PUBLICATION.budgetMs)
    expect(await code(m.as.action(api.publish.finish, { artifactId: late.artifactId, version: late.version }))).toBe('conflict')
    await m.as.mutation(api.publish.abandon, { artifactId: late.artifactId, version: late.version })
    await m.as.mutation(api.publish.abandon, { artifactId: late.artifactId, version: late.version })
    expect(await totals(t)).toMatchObject({ stagingCount: 0, stagingBytes: 0 })
  })
})
