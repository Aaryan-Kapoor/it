// Which models an agent app has, as the app itself says when it is asked on this machine: what the
// composer's menu shows for it. Nothing here names a model. Each app is asked by its own command,
// in a way that puts nothing to a model and opens no conversation, and what it answers is only put
// in the one shape It keeps (`StartModelOffer`). An app that does not answer, or answers with an
// error, is said to have done so, beside the models it named the last time it did.
//
// Codex is not asked here: it keeps its list in a file, which start.ts reads. Nor is T3 Code, whose
// server says what its threads can be given (t3.ts). Hermes Agent names its models only inside a
// conversation, so it is not asked at all.
import { type ChildProcess, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { newer, type StartModelOffer, startModelsOf } from '@it/protocol'
import { direct } from './lib'
import { claudeFolder, profileOf } from './profiles'

/** The agent apps that are asked by their command, each with how. */
export const ASKED = ['claude-code', 'pi', 'opencode'] as const
export type AskedApp = (typeof ASKED)[number]
export const isAsked = (harness: string): harness is AskedApp => (ASKED as readonly string[]).includes(harness)

/** What came of asking an app: its list, or why there is none, as `ModelsWhy` has it. Nothing where the asking was broken off. */
export type Said = { offer: StartModelOffer } | { why: 'late' | 'failed' } | null

/**
 * How long an app may take to answer. They take from half a second to five, and one that is started
 * with everything else, as a machine starts, takes many times that.
 */
export const ANSWERS_IN_MS = 45_000
/** The most an app may print, in characters: the longest list seen, of 360 models, is under 400,000. */
const PRINTS_MOST = 16_000_000

export interface How {
  /** The words that start the app: its name, or on Windows where its program is, and null where that was not found. */
  words: string[] | null
  env: NodeJS.ProcessEnv
  /** The folder it is asked in: one of It's own, so that no project's settings change the answer and none is noted for it. */
  cwd: string
  /** The app's version, where it is known. */
  version?: string | null
  signal?: AbortSignal
  /** Only tests say. */
  patience?: number
}

/** Ends a command with everything it started, also where it has ended itself and left something of its own. */
function end(child: ChildProcess): void {
  if (!child.pid) return
  if (process.platform === 'win32') {
    // Windows finds what a program started only while the program is there
    if (child.exitCode !== null || child.signalCode !== null) return
    spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => child.kill())
    return
  }
  // It leads a group of its own, so that what it started is ended with it
  const all = (signal: NodeJS.Signals) => {
    try {
      process.kill(-child.pid!, signal)
    } catch {}
  }
  all('SIGTERM')
  setTimeout(() => all('SIGKILL'), 1000).unref()
}

/**
 * Runs an app's command, gives it `input`, and hands `read` what it prints: each line as it comes,
 * and all of it once the command has ended well. The first thing `read` answers with is the
 * answer, which may be one that takes a while yet and needs the command until then. The command is
 * then told, by the end of its input, that no more is asked, and ended where it does not end by
 * itself.
 */
function asked<T>(
  how: How,
  args: string[],
  input: string,
  read: { line?: (line: string) => T | Promise<T> | undefined; all?: (printed: string) => T | undefined },
): Promise<T | 'late' | 'failed' | null> {
  const { words, env, cwd, signal, patience = ANSWERS_IN_MS } = how
  if (!words?.length) return Promise.resolve('failed')
  if (signal?.aborted) return Promise.resolve(null)
  return new Promise((resolve) => {
    let child: ChildProcess
    try {
      child = spawn(words[0]!, [...words.slice(1), ...args], {
        cwd,
        env,
        stdio: ['pipe', 'pipe', 'ignore'],
        windowsHide: true,
        detached: process.platform !== 'win32',
      })
    } catch {
      return resolve('failed')
    }
    let over = false
    let answer: T | undefined
    /** Whether what it said is enough, though the answer may take a while yet. */
    let enough = false
    const pieces: string[] = []
    let rest = ''
    let size = 0
    const finish = (said: T | 'late' | 'failed' | null) => {
      if (over) return
      over = true
      clearTimeout(late)
      clearTimeout(lingers)
      signal?.removeEventListener('abort', broken)
      // Said once it is over, so that the next app is not started beside one that is still ending
      const gone = () => resolve(said)
      const already = !child.pid || child.exitCode !== null || child.signalCode !== null
      end(child)
      child.stdout?.destroy()
      if (already) return gone()
      child.once('exit', gone)
      setTimeout(gone, 3000).unref()
    }
    const broken = () => finish(null)
    const late = setTimeout(() => finish('late'), patience)
    let lingers: ReturnType<typeof setTimeout> | undefined
    signal?.addEventListener('abort', broken, { once: true })
    const got = (said: T | Promise<T> | undefined) => {
      if (said === undefined || over || answer !== undefined) return
      enough = true
      if (said instanceof Promise) {
        said.then(got, () => finish('failed'))
        return
      }
      answer = said
      clearTimeout(late)
      child.stdin?.end()
      // It has answered, and is given a moment to end by itself, so that it leaves its own files in order
      lingers = setTimeout(() => finish(said), 3000)
    }
    child.on('error', () => finish(answer ?? 'failed'))
    child.stdin?.on('error', () => {})
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (piece: string) => {
      if (over || enough) return
      size += piece.length
      if (size > PRINTS_MOST) return finish('failed')
      if (read.all) pieces.push(piece)
      if (!read.line) return
      const lines = (rest + piece).split('\n')
      rest = lines.pop()!
      for (const line of lines) if (!enough) got(read.line(line))
    })
    let ended = false
    const close = (code: number | null) => {
      if (ended) return
      ended = true
      if (!enough && read.line && rest) got(read.line(rest))
      if (!enough && read.all && code === 0) got(read.all(pieces.join('')))
      finish(answer ?? 'failed')
    }
    child.on('close', close)
    // What it started may hold its output open after it: all that it printed itself has come by a moment after its end
    child.on('exit', (code) => setTimeout(() => close(code), 1000).unref())
    if (read.all) child.stdin?.end(input)
    else child.stdin?.write(input)
  })
}

const parsed = (text: string): any => {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}
const word = (x: unknown): string => (typeof x === 'string' ? x.trim() : '')
/** The levels of effort any of the models takes, in the order they come in. */
const allOf = (models: { efforts?: string[] }[]): string[] => [...new Set(models.flatMap((m) => m.efforts ?? []))]
/** A list as It keeps it, with why it is empty where the app has no model. */
function offerOf(harness: AskedApp, models: { id: string; label: string; efforts?: string[]; full?: string; from?: string }[], efforts = allOf(models)): Said {
  // Whom a model is reached through is said only where there are several to be told apart
  const several = new Set(models.map((m) => m.from)).size > 1
  const offer = startModelsOf({
    [harness]: { models: several ? models : models.map(({ from: _, ...m }) => m), efforts, ...(models.length ? {} : { why: 'none' }) },
  })[harness]
  return offer ? { offer } : { why: 'failed' }
}

/**
 * Claude Code's list, as it gives it to whoever holds a conversation with it as a program does: the
 * answer to the first thing such a program sends, before there is a prompt. It is the list of its
 * own menu, by the person's plan and settings there. It runs none of the person's hooks and starts
 * none of their other servers for it, and keeps no conversation. Its own default is left out, since
 * that is what a start that names no model has.
 *
 * Where it names a model by its family alone, as it does where nobody is signed in with a plan and
 * as versions before did, the words beside it begin with the whole name ("Opus 5.5 · Best for
 * everyday, complex tasks"), and that is what is shown.
 */
export function claudeOffer(said: unknown): Said {
  const listed = (said as { models?: unknown } | null)?.models
  if (!Array.isArray(listed)) return { why: 'failed' }
  return offerOf(
    'claude-code',
    listed.flatMap((m: Record<string, unknown> | null) => {
      const id = word(m?.value)
      if (!m || !id || id === 'default') return []
      const name = word(m.displayName) || id
      const first = word(m.description).split(' · ')[0]!.trim()
      const levels = Array.isArray(m.supportedEffortLevels) ? m.supportedEffortLevels.filter((e): e is string => typeof e === 'string') : []
      return [{ id, label: first.startsWith(`${name} `) ? first : name, efforts: m.supportsEffort === false ? [] : levels, full: word(m.resolvedModel) }]
    }),
  )
}
const CLAUDE_ASKS = { type: 'control_request', request_id: 'it-models', request: { subtype: 'initialize' } }

async function askClaude(how: How): Promise<Said> {
  const said = await asked<{ response?: unknown; subtype?: unknown }>(
    how,
    [
      '--print',
      ...['--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'],
      ...['--no-session-persistence', '--strict-mcp-config', '--settings', '{"disableAllHooks":true}'],
    ],
    `${JSON.stringify(CLAUDE_ASKS)}\n`,
    {
      line: (line) => {
        const m = parsed(line)
        return m?.type === 'control_response' && m.response?.request_id === CLAUDE_ASKS.request_id ? m.response : undefined
      },
    },
  )
  if (said === null) return null
  if (said === 'late' || said === 'failed') return { why: said }
  return said.subtype === 'success' ? claudeOffer(said.response) : { why: 'failed' }
}

/** Pi's levels of thinking, in its order. A model that thinks takes those up to `high` but where its own map says it does not, and the two above only where that map has them. */
const PI_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
const PI_BY_MAP = ['xhigh', 'max']

/** Pi's list, as it gives it to a program that runs it (`get_available_models`): the models of every provider the person has set up in it. */
export function piOffer(said: unknown): Said {
  const listed = (said as { models?: unknown } | null)?.models
  if (!Array.isArray(listed)) return { why: 'failed' }
  const models = listed.flatMap((m: Record<string, unknown> | null) => {
    const id = word(m?.id)
    const provider = word(m?.provider)
    if (!m || !id || !provider) return []
    const map = (m.thinkingLevelMap ?? {}) as Record<string, unknown>
    const efforts = m.reasoning ? PI_LEVELS.filter((l) => map[l] !== null && (!PI_BY_MAP.includes(l) || map[l] !== undefined)) : []
    return [{ id: `${provider}/${id}`, label: word(m.name) || id, efforts, from: provider }]
  })
  const taken = new Set(allOf(models))
  return offerOf(
    'pi',
    models,
    PI_LEVELS.filter((l) => taken.has(l)),
  )
}
/** What tells It's add-on in Pi that Pi was started only to be asked, and holds no conversation a click could come back to. */
export const ONLY_ASKED = 'IT_ONLY_ASKED'

async function askPi(how: How): Promise<Said> {
  const said = await asked<{ success?: unknown; data?: unknown }>(
    { ...how, env: { ...how.env, [ONLY_ASKED]: '1' } },
    ['--mode', 'rpc', '--no-session', '--no-skills', '--no-prompt-templates', '--no-context-files'],
    `${JSON.stringify({ id: 'it-models', type: 'get_available_models' })}\n`,
    {
      line: (line) => {
        const m = parsed(line)
        return m?.type === 'response' && m.id === 'it-models' ? m : undefined
      },
    },
  )
  if (said === null) return null
  if (said === 'late' || said === 'failed') return { why: said }
  return said.success === true ? piOffer(said.data) : { why: 'failed' }
}

/** One model of OpenCode's, of either form of its list. Those it has turned off, and those that hold no conversation, are not shown. */
function opencodeModel(m: any): { id: string; label: string; efforts: string[]; from: string }[] {
  const id = word(m?.id)
  const provider = word(m?.providerID)
  if (!id || !provider || m.enabled === false || (m.type !== undefined && m.type !== 'chat')) return []
  const variants: unknown[] = Array.isArray(m.variants)
    ? m.variants.map((v: any) => v?.id)
    : Object.entries((m.variants ?? {}) as Record<string, any>).flatMap(([name, v]) => (v?.disabled ? [] : [name]))
  return [{ id: `${provider}/${id}`, label: word(m.name) || id, efforts: variants.filter((v): v is string => typeof v === 'string'), from: provider }]
}
/** OpenCode 2's list, as its own server gives it. */
export function opencodeOffer(said: unknown): Said {
  const listed = (said as { data?: unknown } | null)?.data
  return Array.isArray(listed) ? offerOf('opencode', listed.flatMap(opencodeModel)) : { why: 'failed' }
}
/** OpenCode 1's, as `opencode models --verbose` prints it: each model's name on a line of its own, and all that is known of it as JSON under that. */
export function opencodeOfferPrinted(printed: string): Said {
  const models: unknown[] = []
  let held: string[] | null = null
  for (const line of printed.split(/\r?\n/)) {
    if (held) held.push(line)
    else if (line === '{') held = [line]
    if (line !== '}' || !held) continue
    const m = parsed(held.join('\n'))
    if (m === undefined) return { why: 'failed' }
    models.push(m)
    held = null
  }
  return held || (!models.length && printed.trim()) ? { why: 'failed' } : offerOf('opencode', models.flatMap(opencodeModel))
}

/** Whether this OpenCode is of its second major version, whose commands are others. */
export const secondOpenCode = (version: string | null | undefined): boolean => Boolean(version) && !newer('2.0.0', version!)

/** The folder of the project that OpenCode was used in last, of those it lists, where it is still there. */
export function lastProject(said: unknown, there: (folder: string) => boolean = existsSync): string | null {
  const at = (p: any): number => Number(p?.time?.active ?? p?.time?.updated ?? 0) || 0
  const listed = (Array.isArray(said) ? said : []).filter((p) => typeof p?.canonical === 'string' && path.isAbsolute(p.canonical) && there(p.canonical))
  return listed.sort((a, b) => at(b) - at(a))[0]?.canonical ?? null
}
/** Whether OpenCode has a database of its own yet, which it makes the first time it is used. */
function openCodeUsed(env: NodeJS.ProcessEnv): boolean {
  if (env.OPENCODE_DB) return true
  try {
    return readdirSync(path.join(profileOf('opencode', env)?.paths.XDG_DATA_HOME ?? '', 'opencode')).some((f) => /^opencode.*\.db$/.test(f))
  } catch {
    return false
  }
}
const IN_MEMORY = { OPENCODE_DB: ':memory:' }
/**
 * What a settings file of OpenCode's holds, or nothing where it cannot be read. As OpenCode reads
 * it: there may be comments in it, a comma too many, and the mark some editors put before a file's
 * first letter. A value it takes from the environment or a file may stand there without quotes,
 * and is not looked up here, where nothing hangs on it.
 */
function settingsIn(text: string | undefined): any {
  if (text === undefined) return undefined
  const outside = (pattern: string) => new RegExp(`("(?:\\\\.|[^"\\\\])*")|${pattern}`, 'g')
  const bare = text
    .replace(/^\uFEFF/, '')
    .replace(outside('//[^\\n]*|/\\*[\\s\\S]*?\\*/'), (_, quoted) => quoted ?? '')
    .replace(outside('\\{(?:env|file):[^}]*\\}'), (_, quoted) => quoted ?? 'null')
    .replace(outside(',(\\s*[}\\]])'), (_, quoted, close) => quoted ?? close)
  return parsed(bare)
}
/**
 * What OpenCode 2 is given beside the person's settings where it is only asked: nothing of the
 * project's own, whose plugins are run and whose models are in that project alone, and none of the
 * MCP servers, since every one is a program that would be started for this and ended again.
 *
 * The servers are turned off twice. A policy of OpenCode's own turns off all of them, also those
 * no file here names, as an organisation's, unless that organisation has a policy that allows its
 * own. It stands after any that is given in the same place, where the last that fits counts.
 * OpenCode 2.0 knows no such policy yet, and there each is turned off by its name. Only those names
 * are taken from the person's settings.
 */
export function onlyAsked(env: NodeJS.ProcessEnv, read: (file: string) => string | undefined = readIfThere): NodeJS.ProcessEnv {
  const at = profileOf('opencode', env)?.paths ?? {}
  const own = (process.platform === 'win32' ? env.USERPROFILE : env.HOME) ?? ''
  const folders = [at.XDG_CONFIG_HOME && path.join(at.XDG_CONFIG_HOME, 'opencode'), at.OPENCODE_CONFIG_DIR, own && path.join(own, '.opencode')]
  const files = folders.flatMap((f) => (f ? ['config.json', 'opencode.json', 'opencode.jsonc'].map((n) => path.join(f, n)) : []))
  const given = settingsIn(env.OPENCODE_CONFIG_CONTENT)
  const names = [...files, ...(at.OPENCODE_CONFIG ? [at.OPENCODE_CONFIG] : [])]
    .map((file) => settingsIn(read(file)))
    .concat(given)
    .flatMap((settings) => {
      const { servers, timeout: _, ...older } = (settings?.mcp ?? {}) as Record<string, unknown>
      return [...Object.keys(older), ...Object.keys((servers ?? {}) as object)]
    })
  const servers = Object.fromEntries(names.map((name) => [name, { type: 'local', command: ['-'], disabled: true }]))
  const policies = [...(Array.isArray(given?.policies) ? given.policies : []), { action: 'mcp.use', resource: '*', effect: 'deny' }]
  return {
    OPENCODE_DISABLE_PROJECT_CONFIG: '1',
    OPENCODE_CONFIG_PROJECT_DISABLE: '1',
    OPENCODE_CONFIG_CONTENT: JSON.stringify({ ...given, ...(names.length ? { mcp: { servers } } : {}), policies }),
  }
}
function readIfThere(file: string): string | undefined {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return undefined
  }
}
/** How long OpenCode's server is waited for to have loaded its plugins: it lists only what it has loaded, and as long is what OpenCode itself waits. */
const PLUGINS_IN_MS = 5000

/**
 * OpenCode 2, asked by a server of its own that is started for this alone, as its own commands
 * start one (`serve --stdio`): it says where it listens, takes the password it was given, and ends
 * with its input. The background server that OpenCode would start otherwise stays.
 *
 * It notes every folder it is asked in as one of the person's projects, and as the one used last.
 * So it is asked in the project that was, with nothing of that project's own (`onlyAsked`), and its
 * list of them stays as it is. Only where none of them is there any more is It's own folder noted.
 *
 * With `unused`, it is given a database in memory: where it has not been used yet, since two that
 * make its database at the same moment break each other, and one of them may be the person's own
 * first start of it. Never where it has been, since who is signed in is kept in its own, and it
 * would list what it has for somebody who is not.
 */
async function askServer(how: How, unused: boolean): Promise<Said> {
  const password = randomBytes(24).toString('base64url')
  const env = { ...how.env, ...onlyAsked(how.env), OPENCODE_PASSWORD: password, ...(unused ? IN_MEMORY : {}) }
  const talk = async (at: string): Promise<Exclude<Said, null>> => {
    const get = async (what: string, folder?: string): Promise<any> => {
      const url = new URL(what, at)
      if (folder) url.searchParams.set('location[directory]', folder)
      const headers = { authorization: `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}` }
      const answer = await direct(url.href, { headers, signal: AbortSignal.timeout(how.patience ?? ANSWERS_IN_MS) })
      if (!answer.ok) throw new Error(`OpenCode answered with ${answer.status}`)
      return answer.json()
    }
    // Where none of its projects is there any more, it is asked in the folder it was started in
    const folder = unused ? null : lastProject(await get('/api/project'))
    for (const end = Date.now() + PLUGINS_IN_MS; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) {
      const plugins = await get('/api/plugin', folder ?? undefined).catch(() => null)
      if (!plugins || plugins.data?.length) break
    }
    return opencodeOffer(await get('/api/model', folder ?? undefined)) ?? { why: 'failed' }
  }
  const said = await asked<Exclude<Said, null>>({ ...how, env }, ['serve', '--stdio', '--port', '0'], '', {
    line: (line) => {
      const at = parsed(line)?.url
      return typeof at === 'string' && /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+\/?$/.test(at) ? talk(at) : undefined
    },
  })
  return said === 'late' || said === 'failed' ? { why: said } : said
}

async function askOpenCode(how: How): Promise<Said> {
  const unused = !openCodeUsed(how.env)
  if (secondOpenCode(how.version)) return askServer(how, unused)
  // Its first version makes its database as it is first used too, and can be given one in memory likewise
  const env = { ...how.env, ...(unused ? IN_MEMORY : {}) }
  const said = await asked<Exclude<Said, null>>({ ...how, env }, ['models', '--verbose'], '', { all: (printed) => opencodeOfferPrinted(printed) ?? undefined })
  return said === 'late' || said === 'failed' ? { why: said } : said
}

const ASKS: Record<AskedApp, (how: How) => Promise<Said>> = { 'claude-code': askClaude, pi: askPi, opencode: askOpenCode }
/** Asks an agent app on this machine which models it has. */
export const askModels = (harness: AskedApp, how: How): Promise<Said> => ASKS[harness](how).catch(() => ({ why: 'failed' }))

/**
 * What an app's list hangs on, as one word that changes with it: the app's version, and its own
 * files of settings and of who is signed in, each by when it was last written and its size. None
 * of them is read.
 */
export function standing(harness: AskedApp, version: string | null | undefined, env: NodeJS.ProcessEnv): string {
  const at = profileOf(harness, env)?.paths ?? {}
  const inside = (folder: string | null | undefined, ...names: string[]) => (folder ? names.map((n) => path.join(folder, n)) : [])
  const files = {
    'claude-code': () => inside(claudeFolder(env), 'settings.json', '.credentials.json'),
    pi: () => inside(at.PI_CODING_AGENT_DIR, 'settings.json', 'models.json', 'auth.json'),
    opencode: () => [
      ...inside(at.XDG_CONFIG_HOME, path.join('opencode', 'opencode.json'), path.join('opencode', 'opencode.jsonc')),
      ...inside(at.OPENCODE_CONFIG_DIR, 'opencode.json', 'opencode.jsonc'),
      ...(at.OPENCODE_CONFIG ? [at.OPENCODE_CONFIG] : []),
      ...inside(at.XDG_DATA_HOME, path.join('opencode', 'auth.json')),
    ],
  }[harness]()
  const stamp = (file: string) => {
    try {
      const st = statSync(file)
      return `${st.mtimeMs}:${st.size}`
    } catch {
      return '-'
    }
  }
  // OpenCode's database is written with every use of it, so of that only whether there is one
  const used = harness === 'opencode' ? [openCodeUsed(env) ? 'used' : 'unused'] : []
  return [version ?? '?', ...used, ...files.map(stamp)].join(' ')
}

/** How long a list stands before the app is asked again with nothing seen to have changed: a list may change at the app's maker, too. */
export const STANDS_MS = 60 * 60_000
/** How soon an app is asked again that did not answer, or has no model: the first time, and each time after. */
export const AGAIN_MS = [60_000, 5 * 60_000, 15 * 60_000, STANDS_MS] as const
/** The least time from one asking of an app to the next, however often its files are written. */
const LEAST_MS = 60_000

interface Kept {
  standing: string
  at: number
  /** How many times in a row it has given no model. */
  tries: number
  offer?: StartModelOffer
}

/**
 * What the agent apps of this machine last said of their models, and when each is to be asked
 * again: when its version, its settings or who is signed in to it changes, an hour after it last
 * answered, and sooner where it did not. One app is asked at a time, so that a machine that has
 * several, and is starting, is not given them all to start at once.
 */
export class ModelLists {
  private readonly kept = new Map<AskedApp, Kept>()
  private going: Promise<unknown> = Promise.resolve()
  private readonly waiting = new Set<AskedApp>()

  constructor(
    private readonly ask: (harness: AskedApp) => Promise<Said>,
    private readonly now: () => number = Date.now,
  ) {}

  /** What an app offers, as it last said, or nothing where it has not been asked to the end yet. */
  offer(harness: AskedApp): StartModelOffer | undefined {
    return this.kept.get(harness)?.offer
  }

  /** Whether an app is to be asked now. */
  due(harness: AskedApp, standing: string): boolean {
    if (this.waiting.has(harness)) return false
    const k = this.kept.get(harness)
    if (!k) return true
    const since = this.now() - k.at
    // A clock that was set back says nothing of how long ago that was
    if (since < 0) return true
    if (k.standing !== standing) return since >= LEAST_MS
    return since >= (k.tries ? AGAIN_MS[Math.min(k.tries, AGAIN_MS.length) - 1]! : STANDS_MS)
  }

  /** Asks an app where it is to be asked now, and says once it is over whether what it offers has changed. */
  async look(harness: AskedApp, standing: string): Promise<boolean> {
    if (!this.due(harness, standing)) return false
    this.waiting.add(harness)
    const asking = this.going.then(() => this.ask(harness))
    this.going = asking.catch(() => {})
    try {
      const said = await asking.catch((): Said => ({ why: 'failed' }))
      // Broken off, as the program ends: nothing was learned
      if (!said) return false
      const had = this.kept.get(harness)
      const offer = 'offer' in said ? said.offer : { ...(had?.offer ?? { models: [], efforts: [] }), why: said.why }
      this.kept.set(harness, { standing, at: this.now(), tries: 'offer' in said && said.offer.models.length ? 0 : (had?.tries ?? 0) + 1, offer })
      return JSON.stringify(offer) !== JSON.stringify(had?.offer)
    } finally {
      this.waiting.delete(harness)
    }
  }

  /** An app that is not there any more, or cannot be started now, is asked afresh once it can be. */
  forget(harness: AskedApp): void {
    if (!this.waiting.has(harness)) this.kept.delete(harness)
  }
}
