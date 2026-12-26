/**
 * Handing the person's approval of It's hooks to Codex.
 *
 * Codex runs no hook of a plugin until the person has approved it. In its terminal it asks as it
 * starts, and "Trust all and continue" there makes two requests of Codex's own app server:
 * `hooks/list`, which names every hook with what it runs and a hash of it, and
 * `config/batchWrite`, which notes that hash under `hooks.state` in Codex's settings. This makes
 * the same two, of the same server, once the person has approved on It's site: so Codex itself
 * reads, checks and writes its settings, and It writes nothing in them. OpenAI documents both
 * requests, and does not document that together they are how an approval is noted. Every Codex
 * from 0.160.0 to 0.180.0 does it so. One that comes to do it otherwise refuses, or goes on
 * asking, and both are said as that.
 *
 * What is approved is held to three things. It is It's plugin alone, by the name Codex has it
 * under: a hook of another plugin, of the person's own or of a project is never written, and
 * there is no way of asking for one. It is what It writes: each hook runs It's one command, and
 * the plugin Codex runs holds, byte for byte, what this It writes for it. And it is what the
 * person was shown: the very events and commands that were on their screen, with `token`, which
 * stands for those and for Codex's hash of each, are held to what Codex lists as it is approved.
 */
import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'

/** How Codex is started: its words, with no shell between and none where it was not found, and what it is given. */
export interface CodexHere {
  command: readonly string[]
  env: NodeJS.ProcessEnv
  cwd: string
}
/** What It writes for Codex: the plugin's name there, the one command its hooks run, and what the plugin holds (`pluginHash` in setup.ts), as this It writes it and in Codex's copy. */
export interface Ours {
  plugin: string
  command: string
  wrote: string | null
  runs: string | null
}
/** Hooks of It's as the person is shown them, and what stands for exactly those as Codex has them. */
export interface Shown {
  token: string
  hooks: { event: string; command: string }[]
}
/** The same as Codex lists them now, with whether it still asks for any. */
export interface Hooks extends Shown {
  waiting: boolean
}
/** Why nothing was approved, in a word for the log. The words for the person are It's own (setup.ts), never Codex's, which can hold a path. */
export type Why =
  // Codex could not be asked: not started, no answer in time, or it ended
  | 'missing'
  | 'timeout'
  | 'ended'
  // It answered, and not as every Codex It knows does
  | 'unknown'
  // Its settings file has a mistake in it
  | 'settings'
  // It runs no hook at all, or has some of It's switched off: approved, they would still not run
  | 'hooks_off'
  | 'switched_off'
  // It has no hook under It's name, or one that It did not write
  | 'not_listed'
  | 'not_ours'
  // They are not the ones the person was shown
  | 'changed'
  // The person's approval no longer stood once everything was ready for it
  | 'late'
  // It refused to note the approval, or noted it and asks for it still
  | 'refused'
  | 'still_asked'
export class NotApproved extends Error {
  constructor(
    readonly why: Why,
    /**
     * What the words for the person name: the line of Codex's settings file that it could not
     * read, how many of It's hooks are switched off, or the setting that has every hook off.
     */
    readonly names: { line?: number; off?: number; setting?: string } = {},
  ) {
    super(why)
  }
}

/** How long Codex is given for each answer. It reads its settings and its plugins before the first. */
const ANSWER_MS = 20_000
/** And how long the server its terminals share, which is there already or is not, is given for each. */
const SHARED_MS = 5_000

interface Listed {
  key: string
  eventName: string
  pluginId: string | null
  source: string
  handlerType: string
  command: string | null
  currentHash: string
  trustStatus: string
  /** Whether the person has it switched on in Codex, which is apart from whether they trust it. */
  enabled?: boolean
}
type Ask = (method: string, params: unknown) => Promise<unknown>

/** What Codex answered a request with, where that was a refusal: its words are looked through for what they say of its settings, and kept nowhere. */
class Refused extends Error {}
/** The line of Codex's settings file that a refusal names, as in `config.toml:39:8: duplicate key`. */
const lineIn = (err: unknown): number | undefined => {
  const at = err instanceof Refused ? /config\.toml:(\d{1,7})(?::\d+)?\b/.exec(err.message)?.[1] : undefined
  return at === undefined ? undefined : Number(at)
}
/** A refusal as why nothing was approved: a mistake in Codex's settings where it names a line of them, and otherwise `why`. */
const refusedFor = (err: unknown, why: Why): NotApproved => {
  const line = lineIn(err)
  return line === undefined ? new NotApproved(why) : new NotApproved('settings', { line })
}

/**
 * Starts one of Codex's servers, does `work` with it, and ends it. `wire` puts a message on the
 * child's input and hands on each that comes back.
 */
async function withServer<T>(at: CodexHere, words: string[], wire: Wire, ms: number, work: (ask: Ask) => Promise<T>): Promise<T> {
  const [bin, ...first] = at.command
  if (bin === undefined) throw new NotApproved('missing')
  const child = spawn(bin, [...first, 'app-server', ...words], { env: at.env, cwd: at.cwd, stdio: 'pipe', windowsHide: true })
  // One that was never started ends with an error, and may say nothing of its end
  const over = new Promise<void>((resolve) => {
    child.once('close', () => resolve())
    child.once('error', () => child.pid === undefined && resolve())
  })
  const waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  let failed: Error | undefined
  const fail = (err: Error) => {
    failed ??= err
    for (const w of waiting.values()) w.reject(failed)
    waiting.clear()
  }
  child.once('error', (err) => fail(new NotApproved((err as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'ended')))
  child.once('close', () => fail(new NotApproved('ended')))
  // A server that ends while it is written to says so by its end
  child.stdin.on('error', () => {})
  // What it prints beside its answers is read, so that it never waits for that, and kept nowhere
  child.stderr.resume()
  const line = wire(child, (text) => {
    let m: { id?: unknown; result?: unknown; error?: { message?: unknown } }
    try {
      m = JSON.parse(text)
    } catch {
      return
    }
    const w = typeof m?.id === 'number' ? waiting.get(m.id) : undefined
    if (!w) return
    waiting.delete(m.id as number)
    if (m.error) w.reject(new Refused(String(m.error.message ?? '')))
    else w.resolve(m.result)
  })
  let next = 1
  const ask: Ask = (method, params) =>
    new Promise((resolve, reject) => {
      if (failed) return reject(failed)
      const id = next++
      const late = setTimeout(() => waiting.delete(id) && reject(new NotApproved('timeout')), ms)
      const then =
        <A>(f: (a: A) => void) =>
        (a: A) => {
          clearTimeout(late)
          f(a)
        }
      waiting.set(id, { resolve: then(resolve), reject: then(reject) })
      line.send(JSON.stringify({ id, method, params }))
    })
  try {
    await ask('initialize', { clientInfo: { name: 'it', title: 'It', version: '1' }, capabilities: { experimentalApi: true } })
    line.send(JSON.stringify({ method: 'initialized' }))
    return await work(ask)
  } finally {
    // Its input ending is how a server is told that nobody asks any more. One that stays all the
    // same is ended, and it is waited for, so that nothing is left at work on Codex's settings
    child.stdin.end()
    const soft = setTimeout(() => child.kill(), 3_000)
    const hard = setTimeout(() => child.kill('SIGKILL'), 6_000)
    await over
    clearTimeout(soft)
    clearTimeout(hard)
  }
}

type Wire = (child: ChildProcessWithoutNullStreams, heard: (text: string) => void) => { send: (text: string) => void }
/** A message a line, as a server of one's own speaks. */
const byLine: Wire = (child, heard) => {
  let buf = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (d: string) => {
    buf += d
    for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
      heard(buf.slice(0, i))
      buf = buf.slice(i + 1)
    }
  })
  return { send: (text) => void child.stdin.write(`${text}\n`) }
}

/** One WebSocket frame from a client, which are masked. */
export function clientFrame(text: string | Buffer, op = 1): Buffer {
  const body = Buffer.from(text)
  const mask = randomBytes(4)
  const n = body.length
  const head = Buffer.alloc(n < 126 ? 2 : n < 65_536 ? 4 : 10)
  head[0] = 0x80 | op
  if (n < 126) head[1] = 0x80 | n
  else if (n < 65_536) {
    head[1] = 0x80 | 126
    head.writeUInt16BE(n, 2)
  } else {
    head[1] = 0x80 | 127
    head.writeBigUInt64BE(BigInt(n), 2)
  }
  for (let i = 0; i < n; i++) body[i]! ^= mask[i % 4]!
  return Buffer.concat([head, mask, body])
}
/**
 * A WebSocket over the child's input and output. `codex app-server proxy` hands on whatever it is
 * given to the server Codex's terminals share, and that server speaks WebSocket: neither Node nor
 * Bun opens one on anything but an address, so the little of it that is needed is here.
 */
const bySocket: Wire = (child, heard) => {
  let buf = Buffer.alloc(0)
  let open = false
  const early: string[] = []
  let parts: Buffer[] = []
  const send = (text: string) => {
    if (open) child.stdin.write(clientFrame(text))
    else early.push(text)
  }
  child.stdin.write(
    `GET / HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
  )
  child.stdout.on('data', (d: Buffer) => {
    buf = Buffer.concat([buf, d])
    if (!open) {
      const end = buf.indexOf('\r\n\r\n')
      if (end < 0) return
      // Refused, or something else entirely: nothing it says is read, and what was asked runs out of time
      if (!/^HTTP\/1\.1 101 /.test(buf.subarray(0, end).toString('latin1'))) return void child.kill()
      open = true
      buf = buf.subarray(end + 4)
      for (const text of early.splice(0)) send(text)
    }
    for (;;) {
      if (buf.length < 2) return
      const short = buf[1]! & 0x7f
      const from = short === 126 ? 4 : short === 127 ? 10 : 2
      if (buf.length < from) return
      const n = short === 126 ? buf.readUInt16BE(2) : short === 127 ? Number(buf.readBigUInt64BE(2)) : short
      if (buf.length < from + n) return
      const op = buf[0]! & 0x0f
      const last = (buf[0]! & 0x80) !== 0
      const body = Buffer.from(buf.subarray(from, from + n))
      buf = buf.subarray(from + n)
      if (op === 9) child.stdin.write(clientFrame(body, 10))
      if (op > 2) continue
      parts.push(body)
      if (!last) continue
      heard(Buffer.concat(parts).toString('utf8'))
      parts = []
    }
  })
  return { send }
}

/** A server of It's own, which begins with Codex's settings as they are now, and ends once it is done with. */
const ownServer = <T>(at: CodexHere, work: (ask: Ask) => Promise<T>) => withServer(at, ['--listen', 'stdio://'], byLine, ANSWER_MS, work)

const isListed = (h: unknown): h is Listed => {
  const x = h as Listed | null
  return typeof x === 'object' && x !== null && [x.key, x.eventName, x.source, x.handlerType, x.currentHash, x.trustStatus].every((s) => typeof s === 'string')
}
const asks = (h: Listed) => h.trustStatus !== 'trusted' && h.trustStatus !== 'managed'

/** It's own hooks as Codex lists them, once each is seen to be what It wrote. Anything else there is no concern of this, and is not looked at further. */
async function itsHooks(at: CodexHere, ours: Ours, ask: Ask): Promise<Listed[]> {
  let answer: { data?: { hooks?: unknown[] }[] }
  try {
    answer = (await ask('hooks/list', { cwds: [at.cwd] })) as typeof answer
  } catch (err) {
    throw err instanceof Refused ? refusedFor(err, 'unknown') : err
  }
  if (!Array.isArray(answer?.data)) throw new NotApproved('unknown')
  const listed = answer.data.flatMap((entry) => entry?.hooks ?? []).filter((h) => (h as Listed | null)?.pluginId === ours.plugin)
  if (!listed.length) {
    // Codex lists no plugin's hook where it cannot read its settings, or has hooks turned off in them, and says neither here
    const settings = (await ask('config/read', { includeLayers: false }).catch((err) => {
      if (lineIn(err) !== undefined) throw refusedFor(err, 'settings')
    })) as { config?: { features?: Record<string, unknown> | null } } | undefined
    // By the name Codex has for it now, or the older one it still takes
    const setting = ['hooks', 'codex_hooks'].find((name) => settings?.config?.features?.[name] === false)
    throw setting ? new NotApproved('hooks_off', { setting }) : new NotApproved('not_listed')
  }
  if (!listed.every(isListed)) throw new NotApproved('unknown')
  const right =
    ours.wrote !== null &&
    ours.runs === ours.wrote &&
    listed.every(
      (h) =>
        h.source === 'plugin' &&
        h.handlerType === 'command' &&
        h.command === ours.command &&
        h.key.startsWith(`${ours.plugin}:`) &&
        // From 0.167 the hash is of the hook and, after a slash, of all the plugin holds
        (!h.currentHash.includes('/') || h.currentHash.endsWith(`/${ours.wrote}`)),
    )
  if (!right) throw new NotApproved('not_ours')
  const off = listed.filter((h) => h.enabled === false).length
  if (off) throw new NotApproved('switched_off', { off })
  return listed
}

const asShown = (listed: Listed[]): Hooks => ({
  token: createHash('sha256')
    .update(JSON.stringify(listed.map((h) => [h.key, h.eventName, h.command, h.currentHash]).sort((a, b) => (a[0]! < b[0]! ? -1 : 1))))
    .digest('hex'),
  hooks: listed.map((h) => ({ event: h.eventName, command: h.command! })),
  waiting: listed.some(asks),
})

/** It's hooks as Codex has them now, for the person to be shown. Throws `NotApproved` where they cannot be approved from here, with why. */
export const codexHooks = (at: CodexHere, ours: Ours): Promise<Hooks> => ownServer(at, async (ask) => asShown(await itsHooks(at, ours, ask)))

const written = (ask: Ask, edits: unknown[]) => ask('config/batchWrite', { edits, filePath: null, expectedVersion: null, reloadUserConfig: true })

/**
 * Has Codex note the person's approval of It's hooks, where they are still the ones they were
 * `shown`, and where the approval `stands` still, which is asked as the last thing before it is
 * noted: getting that far can take longer than the person was told it would. Throws `NotApproved` with why not, and resolves only once Codex itself says that
 * it asks for none of them any more. `open` then says whether the server that Codex's terminals
 * share took the approval up, and with it the conversations open there. One that is open in a
 * server of its own goes on without the hooks until it is opened again.
 */
export async function approveCodexHooks(at: CodexHere, ours: Ours, shown: Shown, stands: () => Promise<boolean>): Promise<{ open: boolean }> {
  await ownServer(at, async (ask) => {
    const listed = await itsHooks(at, ours, ask)
    const now = asShown(listed)
    if (now.token !== shown.token || JSON.stringify(now.hooks) !== JSON.stringify(shown.hooks.map(({ event, command }) => ({ event, command }))))
      throw new NotApproved('changed')
    // Each by its own key: what else stands under `hooks.state` is the person's, and stays
    const value = Object.fromEntries(listed.filter(asks).map((h) => [h.key, { trusted_hash: h.currentHash }]))
    // Approved in Codex itself meanwhile, there is nothing left to note
    if (!Object.keys(value).length) return
    if (!(await stands())) throw new NotApproved('late')
    try {
      await written(ask, [{ keyPath: 'hooks.state', value, mergeStrategy: 'upsert' }])
    } catch (err) {
      throw err instanceof Refused ? refusedFor(err, 'refused') : err
    }
    if ((await itsHooks(at, ours, ask)).some(asks)) throw new NotApproved('still_asked')
  })
  // Asked to read its settings again, and to change nothing in them: what Codex's own terminal has
  // it do as it notes an approval there. Not there, or not answering, it is left at that
  const open = await withServer(at, ['proxy'], bySocket, SHARED_MS, (ask) => written(ask, [])).then(
    () => true,
    () => false,
  )
  return { open }
}
