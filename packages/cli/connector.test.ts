// The connector itself, started in a folder of its own, with stand-ins for the backend, for
// Codex's own command and for usage reporting. What add-ons and `it wait` ask of it is asked for
// real, over its socket and over its port.
import { spawn } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import fs, { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { syncBuiltinESMExports } from 'node:module'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { describeStart, LISTENING_MOST, MARK, PROTOCOL_VERSION, T3_CHECKING, TAKES, TURN_ON_MS, WAKE_BACK_MS } from '@it/protocol'
import { getFunctionName } from 'convex/server'
import { afterEach, beforeEach, describe, expect, vi, test as whole } from 'vitest'
import { ADDONS } from './src/addons.generated'
import { arrives } from './src/arrives'
import { KEPT_FOR_NOTICE_MS } from './src/claude-open'
import { conversationFolder, conversationProfile, noteConversation } from './src/publish'
import * as wake from './src/wake'
import { inParts } from './test-parts'

const stand = vi.hoisted(() => ({
  /** What each agent app says of its models where a test has it say something, and the apps that were asked, in turn. */
  models: {} as Record<string, unknown>,
  modelsAsked: [] as string[],
  /** What the add-ons were brought to each time the connector had them made to match what is wanted: the apps wanted then. */
  reconciled: [] as string[][],
  /** The apps whose add-on the connector had turned back on, and what turning one on answers where a test says. */
  turnedOn: [] as string[],
  turnOnAnswer: null as null | { ok: false; why: string; code: string },
  /** Whether Codex has yet to run It's hooks as they are now, as its settings say. */
  codexPending: true,
  /** What the connector watches the backend for, by the name of the function, and how to tell it something new. */
  watching: new Map<string, (value: any) => void>(),
  /** What it last asked to be told of, for each function it watches. */
  asking: new Map<string, any>(),
  /** What a look at this machine finds of its agent apps. */
  found: [] as { id: string; version?: string; addon: string }[],
  /** How often the machine's agent apps were looked at, each of which runs every app's own command, and what holds a look back where a test says. */
  detecting: 0,
  detectHeld: null as Promise<void> | null,
  /** The folders Claude Code keeps its settings in where It's add-on was put. */
  claudeFolders: [] as string[],
  claudeScans: 0,
  claudeKept: [] as (number | undefined)[],
  claudeRealProcesses: false,
  scan: null as null | { started: () => void; completed: () => void; delay: number; timeout?: number; child?: import('node:child_process').ChildProcess },
  /** Every call the connector made to the backend. */
  calls: [] as { name: string; args: any }[],
  /** Every event the connector recorded for usage reporting, with its properties. */
  recorded: [] as { name: string; properties: Record<string, unknown> }[],
  /** The reporting id counting goes on under, as the folder says it this moment, or null where reporting is off. */
  reporting: 'reporting-1' as string | null,
  saving: new Set<Promise<void>>(),
  /** What a call answers, when the test wants something other than the usual. Undefined leaves it to the usual. */
  answer: null as null | ((name: string, args: any) => unknown),
  /** What an update asked for on the site puts in place, where a test has one put in place, and how It is then started again as it. */
  fetched: null as null | { from: string; to: string; program: string },
  /** What fetching an update does instead, where a test says: finds this the newest (`none`), or fails with this error, once `fetchHeld` lets it. */
  fetchInstead: null as null | 'none' | Error,
  fetchHeld: null as null | Promise<void>,
  /** The new program that an update asks for what it needs before anything is replaced, where a test says one. */
  fetchedAsks: null as null | string,
  /** The newest version the releases name, where a test says. Undefined leaves it to the real look. */
  latest: undefined as undefined | string | null | Promise<string>,
  restartWay: undefined as undefined | 'setup' | 'launcher' | 'by hand',
  /** How long a run started for a workspace may say nothing before it is ended, where a test says. */
  startQuiet: null as number | null,
  /** Every time Codex's own command was started, and how the test ends it. */
  codex: [] as { args: string[]; env?: NodeJS.ProcessEnv; end: (err?: unknown) => void }[],
  /** The Codex conversations that no Codex has open. Every other one is open somewhere, as it is in a window. */
  closed: new Set<string>(),
  /**
   * The folder where a test's own stand-in for Codex's command says, with a file named
   * `holding-<conversation>`, that it holds a conversation, as a run that It started does while
   * it runs. Such a conversation is held by It's own run, whatever else the test says of it.
   */
  holding: '',
  /** Whether a look at who holds a conversation is good for a moment, as it is in `codexHolder` itself, unless it is asked for afresh. */
  lagging: false,
  /** The last look at each conversation, for `lagging`. */
  looked: new Map<string, { at: number; holder: 'elsewhere' | 'it' | false | null }>(),
  failedWrites: new Set<string>(),
  savedRuns: [] as Record<string, unknown>[],
  unknown: new Set<string>(),
  profiles: true,
  /** What It says at its door of whether it takes every later form of a call this program knows: undefined where the door cannot be asked. */
  takes: true as boolean | readonly string[] | undefined,
  /** Where a test holds It's door from answering until it lets it: the door answers once this is settled. */
  doorHeld: null as null | Promise<void>,
  /** How the live connection tells the connector that It refused this machine as nobody, with the refusal: a test tells it so as the connection would. */
  notKnown: null as null | ((why: unknown) => void),
  /** How many times It's door has answered. */
  doorAnswered: 0,
  /** How far this machine's clock is ahead of It's, which says its time at its door. */
  fast: 0,
  /**
   * T3 Code as a test has it, which is not running unless the test says so: the thread each
   * conversation is held in, by the conversation's id; every time it was asked which thread
   * holds one, with how the test answers where it has told T3 Code to keep its answer back;
   * and what was put to its threads.
   */
  t3: {
    running: false,
    threads: new Map<string, string>(),
    slow: false,
    asked: [] as {
      ids: string[]
      /** Undefined for a search that goes on, which says whether every thread in the conversation's folder has been read (`near`). */
      answer: (thread: string | null | undefined | Error | { status: 'limited'; near?: boolean }, progressed?: boolean, near?: boolean) => void
      /** The search it was asked as part of, with how many thread ids the test says it holds, and whether its folder's threads have all been read. */
      search: { held?: number; near?: boolean }
    }[],
    sent: [] as { thread: string; text: string }[],
    /** What T3 Code says where it will not take a message, and what it refused. */
    refusing: null as string | null,
    refused: [] as { thread: string; text: string }[],
    /** What each message put to a thread was named as, sent or refused: the same message sent again is named the same. */
    whats: [] as (string | undefined)[],
    /** Whether T3 Code takes what it is given and its answer is lost on the way, and what it took that way. */
    losing: false,
    /** T3 Code has ended, and its note still names it: nothing that is put to a thread is sent. */
    gone: false,
    /** T3 Code runs and does not let It in. */
    shut: false,
    /** How many times it was asked by itself whether it does. */
    letsInAsked: 0,
    /** It says yes when it is asked by itself, and takes no connection for a message all the same. */
    noConnection: false,
    /** Where it is set, what the question whether T3 Code lets It in comes to, whatever T3 Code does with a message. */
    letsIn: null as null | (() => Promise<unknown>),
    /** Whether T3 Code is never seen to take connections again, though it does. */
    unseen: false,
    /** How many times T3 Code has refused each message, by its name, as this program knows it. */
    refusals: new Map<string, number>(),
    /** The messages that a look at their thread shows, by name. */
    stands: new Set<string>(),
    /** Where it is set, a message is sent only once it has settled. */
    sendAfter: null as Promise<void> | null,
    /** Where T3 Code is. */
    origin: 'http://127.0.0.1:1',
    /** When it was last seen to take a connection, by the clock that only goes forward. */
    tookAt: 0,
    lost: new Set<string>(),
    /** By each thread, the conversation it runs now and those it ran before, and every time it was asked which thread runs one. */
    runs: new Map<string, { now: { harness: string; id: string }; before: { harness: string; id: string }[] }>(),
    looked: [] as { harness: string; ids: string[]; known?: string }[],
    /** Why T3 Code gave It no session, as its own command would have said. */
    refusal: null as string | null,
    /** What it says it offers its threads: `{ offers }`, or `{ why }`. */
    offers: undefined as unknown,
    /** Every time it was asked whether a thread runs a conversation now, by the ids it was asked of (`t3RunsNow`). */
    runsAsked: [] as string[][],
    /** Whether T3 Code could not say whether a thread runs a conversation now, as `t3RunsNow` says when its time runs out. */
    runsUnknown: false,
    /** Where it is set, whether a thread runs a conversation now is answered only once it has settled. */
    runsAfter: null as Promise<void> | null,
    /** Every thread It asked T3 Code to launch for a workspace, what each launch answers where a test says, the conversation each thread runs, and every thread It asked T3 Code to stop. */
    launches: [] as Record<string, unknown>[],
    launchAnswer: null as null | { failure: string; why: string } | (() => { failure: string; why: string } | { thread: string; resumed: boolean }),
    /** Where it is set, a launch is answered only once it has settled. */
    launchAfter: null as Promise<void> | null,
    conversations: new Map<string, { harness: string; id: string }>(),
    conversationsAsked: 0,
    stops: [] as { thread: string; what: string }[],
    /** Every time one thread was read for whether it runs a conversation now, as a command's environment named it (`t3RunsIn`). */
    claimsAsked: [] as { thread: string; harness: string; ids: string[] }[],
    /** Whether the thread a command named cannot be read, as where T3 Code does not answer for it. */
    claimsUnread: false,
    /** Where it is set, the thread a command named is answered for only once it has settled. */
    claimAfter: null as Promise<void> | null,
    /** The threads that are running a turn, as T3 Code's snapshot of each says (`t3TurnRunning`). */
    busy: new Set<string>(),
    /** Whether T3 Code could not say whether a thread is running a turn, as where the thread could not be read. */
    turnUnknown: false,
    /** Every time it was asked whether a thread is running a turn, by the thread. */
    turnsAsked: [] as string[],
    /** Where it is set, whether a thread is running a turn, as it was when asked, is answered only once it has settled. */
    turnAfter: null as Promise<void> | null,
  },
}))
// T3 Code is asked over its own server and its own command (t3.test.ts tries what is read from
// them). Here it is a stand-in, so that the way a click goes can be tried with T3 Code running.
// The agent apps are not asked which models they have (models.test.ts does that), but by a test that says what each answers
vi.mock('./src/models', async (original) => ({
  ...(await original<typeof import('./src/models')>()),
  askModels: async (harness: string) => {
    stand.modelsAsked.push(harness)
    return stand.models[harness] ?? { why: 'failed' }
  },
}))
vi.mock('./src/t3', async (original) => ({
  T3_HELD_MOST: (await original<typeof import('./src/t3')>()).T3_HELD_MOST,
  T3_ENDED: (await original<typeof import('./src/t3')>()).T3_ENDED,
  T3_NOT_YET: (await original<typeof import('./src/t3')>()).T3_NOT_YET,
  t3LetsIn: async () => {
    const real = await original<typeof import('./src/t3')>()
    stand.t3.letsInAsked++
    if (stand.t3.letsIn) return stand.t3.letsIn()
    return stand.t3.gone ? real.T3_ENDED : stand.t3.shut ? real.T3_NOT_YET : null
  },
  t3TookSince: (_t3: unknown, moment: number) => !stand.t3.unseen && stand.t3.tookAt > moment,
  t3Server: () => (stand.t3.running ? { origin: stand.t3.origin, home: '/no-t3-code', command: ['t3'] } : undefined),
  t3Refusal: () => stand.t3.refusal ?? undefined,
  // What T3 Code says it offers its threads, where a test has it say something
  t3Offers: async () => stand.t3.offers ?? { why: 'failed' },
  t3Tells: () => {},
  t3Search: () => ({}),
  t3Held: (search: { held?: number }) => search.held ?? 0,
  t3Counted: (search: { held?: number }) => ({ read: search.held ?? 0, listed: 2 * (search.held ?? 0) }),
  // Whether the search has read every thread in the conversation's folder, as its last answer said
  t3NearRead: (search: { near?: boolean }) => search.near === true,
  t3ThreadOf: (_t3: unknown, of: { ids: readonly string[] }, search: { held?: number; near?: boolean }) =>
    new Promise<{ thread: string | null | undefined | Error | { status: 'limited'; near?: boolean }; progressed: boolean; near: boolean }>((resolve) => {
      const answer = (thread: string | null | undefined | Error | { status: 'limited'; near?: boolean }, progressed = true, near = false) =>
        resolve({ thread, progressed, near })
      stand.t3.asked.push({ ids: [...of.ids], answer, search })
      if (!stand.t3.slow) answer(of.ids.map((id) => stand.t3.threads.get(id)).find((thread) => thread !== undefined) ?? null)
    }).then(({ thread, progressed, near }) => {
      search.near = typeof thread === 'object' && thread !== null && !(thread instanceof Error) ? thread.near === true : near
      if (thread instanceof Error) throw thread
      if (typeof thread === 'object' && thread !== null) return { near: false, ...thread }
      return thread === undefined ? { status: 'incomplete', progressed, near } : thread === null ? { status: 'absent' } : { status: 'found', thread }
    }),
  // Whether a thread runs a conversation now: the thread T3 Code holds it in, where the test says one does, and
  // otherwise none, or not known where the test says T3 Code could not say
  t3RunsNow: async (_t3: unknown, of: { ids: readonly string[] }) => {
    stand.t3.runsAsked.push([...of.ids])
    await stand.t3.runsAfter
    if (stand.t3.runsUnknown) return { status: 'unknown' }
    const thread = of.ids.map((id) => stand.t3.threads.get(id)).find((t) => t !== undefined)
    return thread ? { status: 'found', thread } : { status: 'none' }
  },
  // Whether that one thread runs the conversation now: where the test says T3 Code holds the conversation in it
  t3RunsIn: async (_t3: unknown, thread: string, of: { harness: string; ids: readonly string[] }) => {
    stand.t3.claimsAsked.push({ thread, harness: of.harness, ids: [...of.ids] })
    await stand.t3.claimAfter
    if (stand.t3.claimsUnread) return false
    return of.ids.some((id) => stand.t3.threads.get(id) === thread)
  },
  t3Said: () => ({}),
  t3Running: async (_t3: unknown, of: { harness: string; ids: readonly string[] }, known?: string) => {
    stand.t3.looked.push({ harness: of.harness, ids: [...of.ids], ...(known === undefined ? {} : { known }) })
    for (const [thread, run] of stand.t3.runs) if (run.now.harness === of.harness && of.ids.includes(run.now.id)) return { thread, before: run.before }
    return undefined
  },
  t3Send: async (_t3: unknown, thread: string, text: string, what?: string) => {
    stand.t3.whats.push(what)
    await stand.t3.sendAfter
    if (stand.t3.gone || stand.t3.shut || stand.t3.noConnection) {
      const real = await original<typeof import('./src/t3')>()
      return stand.t3.gone ? real.T3_ENDED : real.T3_NOT_YET
    }
    // T3 Code took this message before, and its answer was lost: it answers as it did, and adds nothing
    if (what !== undefined && stand.t3.lost.delete(what)) return null
    if (stand.t3.refusing !== null) {
      stand.t3.refused.push({ thread, text })
      return stand.t3.refusing
    }
    stand.t3.sent.push({ thread, text })
    if (stand.t3.losing && what !== undefined) {
      stand.t3.lost.add(what)
      return 'T3 Code did not answer in time'
    }
    return null
  },
  wentUnanswered: (what: string) => stand.t3.lost.has(what),
  t3HasMessage: async (_t3: unknown, _thread: string, what: string) => (stand.t3.stands.has(what) ? true : undefined),
  timesRefused: (what: string) => stand.t3.refusals.get(what) ?? 0,
  refusedBefore: (what: string, times: number) => void stand.t3.refusals.set(what, times),
  t3Launch: async (_t3: unknown, start: Record<string, unknown>) => {
    stand.t3.launches.push(start)
    await stand.t3.launchAfter
    // The folder is made just before the launch, as T3 Code is asked for it
    if (typeof start.folderReady === 'function' && !start.folderReady())
      return { failure: 'folder_gone', why: 'the folder is not there, and could not be made' }
    const answer = typeof stand.t3.launchAnswer === 'function' ? stand.t3.launchAnswer() : stand.t3.launchAnswer
    return answer ?? { thread: 'thread-launched', resumed: false }
  },
  t3ThreadConversation: async (_t3: unknown, thread: string) => {
    stand.t3.conversationsAsked++
    return stand.t3.conversations.get(thread)
  },
  t3Stop: async (_t3: unknown, thread: string, what: string) => {
    stand.t3.stops.push({ thread, what })
    return null
  },
  // Whether a thread is running a turn: where the test says it is, and not known where the test says T3 Code could not say
  t3TurnRunning: async (_t3: unknown, thread: string) => {
    stand.t3.turnsAsked.push(thread)
    const running = stand.t3.turnUnknown ? undefined : stand.t3.busy.has(thread)
    await stand.t3.turnAfter
    return running
  },
}))
// Who has a Codex conversation open is read from Codex's own folder and from the system
// (wake.test.ts tries that against real files and programs). Here the test says which are
// closed, and its stand-in for Codex's command says which it holds.
vi.mock('./src/wake', async (original) => ({
  ...(await original<typeof import('./src/wake')>()),
  codexHolder: (thread: string, _codexHome?: string, now = Date.now(), fresh = false) => {
    const before = stand.looked.get(thread)
    if (stand.lagging && !fresh && before && now - before.at < 1500) return before.holder
    const holder = stand.unknown.has(thread)
      ? null
      : stand.holding && existsSync(path.join(stand.holding, `holding-${thread}`))
        ? ('it' as const)
        : stand.closed.has(thread)
          ? false
          : ('elsewhere' as const)
    stand.looked.set(thread, { at: now, holder })
    return holder
  },
}))
vi.mock('node:child_process', async (original) => {
  const real = await original<typeof import('node:child_process')>()
  return {
    ...real,
    spawnSync: (...args: Parameters<typeof real.spawnSync>) => {
      const scan = stand.scan
      if (!scan || (args[0] !== 'ps' && args[0] !== 'powershell.exe')) return real.spawnSync(...args)
      scan.started()
      const result = real.spawnSync(process.execPath, ['-e', `setTimeout(() => console.log('00:00'), ${scan.delay})`], { encoding: 'utf8', timeout: 2500 })
      scan.completed()
      return result
    },
    execFile: (bin: string, args: string[], options: { env?: NodeJS.ProcessEnv }, done: (err: unknown, out?: string, stderr?: string) => void) => {
      const scan = stand.scan
      if (scan && (bin === 'ps' || bin === 'powershell.exe')) {
        scan.started()
        scan.child = real.execFile(
          process.execPath,
          ['-e', `setTimeout(() => console.log('00:00'), ${scan.delay})`],
          { ...options, ...(scan.timeout ? { timeout: scan.timeout } : {}) },
          (err, out, stderr) => {
            scan.completed()
            done(err, out, stderr)
          },
        )
        return scan.child
      }
      if (bin === 'ps' || bin === stand.fetchedAsks) return real.execFile(bin, args, options, done)
      // Windows PowerShell, through which a reopened run's job is asked after and ended on Windows, is run as it is, and
      // so are the system's own programs that keep a record It writes to the person there
      if (/(^|[\\/])(powershell|icacls|whoami)\.exe$/i.test(bin)) return (real.execFile as (...a: unknown[]) => unknown)(bin, args, options, done)
      stand.codex.push({ args, env: options.env, end: (err) => done(err ?? null) })
    },
  }
})
// An update asked for on the site fetches a program and starts It again as it: here, where a
// test says so, what is put in place and the way It comes back are the test's to say
vi.mock('./src/upgrade', async (original) => {
  const real = await original<typeof import('./src/upgrade')>()
  return {
    ...real,
    fetchNewer: async (...args: Parameters<typeof real.fetchNewer>) => {
      await stand.fetchHeld
      if (stand.fetchInstead === 'none') return null
      if (stand.fetchInstead) throw stand.fetchInstead
      if (stand.fetchedAsks) await args[0]!.before!(stand.fetchedAsks, '9.9.9')
      return stand.fetched ?? real.fetchNewer(...args)
    },
    latest: async (...args: Parameters<typeof real.latest>) => (stand.latest !== undefined ? stand.latest : real.latest(...args)),
  }
})
vi.mock('./src/service', async (original) => {
  const real = await original<typeof import('./src/service')>()
  return { ...real, restartWay: () => stand.restartWay ?? real.restartWay() }
})
vi.mock('./src/setup', async (original) => {
  const { KNOWN, older } = await original<typeof import('./src/setup')>()
  return {
    KNOWN,
    older,
    claudeFolders: () => stand.claudeFolders,
    detectAll: async () => {
      stand.detecting++
      await stand.detectHeld
      return stand.found
    },
    newerProgramSeen: () => false,
    codexHooksPending: () => stand.codexPending,
    turnBackOn: async (id: string) => {
      stand.turnedOn.push(id)
      if (stand.turnOnAnswer) return stand.turnOnAnswer
      stand.found = stand.found.map((h) => (h.id === id && h.addon === 'disabled' ? { ...h, addon: 'connected' } : h))
      return { ok: true }
    },
    reconcile: async (chosen: readonly string[] | (() => readonly string[])) => {
      stand.reconciled.push([...(typeof chosen === 'function' ? chosen() : chosen)])
      return []
    },
  }
})
// A run started for a workspace is ended once it has been quiet for an hour, and here for as long as a test says
vi.mock('./src/start', async (original) => {
  const real = await original<typeof import('./src/start')>()
  return {
    ...real,
    startedPatience: (heard: () => number) => {
      const usual = real.startedPatience(heard)
      return stand.startQuiet === null ? usual : { ...usual, quiet: { ...usual.quiet, ms: stand.startQuiet } }
    },
  }
})
// Claude Code's notes of the conversations it has open are read as it writes them. Whether the
// process a note names is the Claude Code that wrote it is for claude-open.test.ts to try, on each
// system: here the note names this test's own process, which is no Claude Code
vi.mock('./src/claude-open', async (original) => {
  const real = await original<typeof import('./src/claude-open')>()
  return {
    ...real,
    openClaude: (folders: readonly string[], _alive: unknown, _same: unknown, discovery: InstanceType<typeof real.ClaudeDiscovery>, keptMs?: number) => {
      stand.claudeScans++
      stand.claudeKept.push(keptMs)
      if (stand.claudeRealProcesses) return real.openClaude(folders, () => true, undefined, discovery, keptMs)
      return real.openClaude(
        folders,
        () => true,
        () => true,
        discovery,
        keptMs,
      )
    },
  }
})
vi.mock('./src/usage', async (original) => ({
  agentOf: (harness: unknown) => String(harness ?? 'unknown'),
  begin: () => {},
  record: (name: string, properties: Record<string, unknown>) => void stand.recorded.push({ name, properties }),
  generation: () => stand.reporting,
  recordUnder: (under: string | null, name: string, properties: Record<string, unknown>) =>
    void (under !== null && under === stand.reporting && stand.recorded.push({ name, properties })),
  upgradeFailureOf: (await original<typeof import('./src/usage')>()).upgradeFailureOf,
  startSender: () => ({ stop: () => {} }),
  thisMachine: () => ({}),
  thisProgram: () => ({}),
  three: (version: string) => version,
  timeBand: () => '',
}))
vi.mock('./src/lib', async (original) => {
  const real = await original<typeof import('./src/lib')>()
  return {
    ...real,
    writePrivate: (...args: Parameters<typeof real.writePrivate>) => {
      if (stand.failedWrites.has(path.basename(args[0]))) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
      real.writePrivate(...args)
      if (path.basename(args[0]) === 'runs.json') stand.savedRuns.push(JSON.parse(JSON.stringify(args[1])))
    },
    writePrivateAsync: (...args: Parameters<typeof real.writePrivateAsync>) => {
      const saving = stand.failedWrites.has(path.basename(args[0])) ? Promise.reject(new Error('disk full')) : real.writePrivateAsync(...args)
      stand.saving.add(saving)
      void saving.finally(() => stand.saving.delete(saving)).catch(() => {})
      return saving
    },
    backendDoor: async () => {
      await stand.doorHeld
      stand.doorAnswered++
      return stand.takes === undefined
        ? undefined
        : { takes: Array.isArray(stand.takes) ? stand.takes : stand.takes ? Object.values(TAKES) : [], now: Date.now() - stand.fast }
    },
    live: (onNotKnown?: (why: unknown) => void) => ({
      onUpdate: (fn: any, args: unknown, heard: (value: any) => void) => {
        stand.notKnown = onNotKnown ?? null
        stand.watching.set(getFunctionName(fn), (value) => {
          const page = getFunctionName(fn) === 'delivery:inboxPage' && Array.isArray(value) ? { clicks: value, after: [] } : value
          // Pages in these delivery fixtures were published by a known app profile. The working folder may still be unknown.
          if (getFunctionName(fn) === 'delivery:inboxPage' && stand.profiles)
            for (const click of page?.clicks ?? []) {
              if (click.session && !conversationProfile(click.session)) noteConversation(click.session, '/not-a-recorded-working-folder')
            }
          heard(page)
        })
        stand.asking.set(getFunctionName(fn), args)
        return () => {}
      },
      close: async () => {},
    }),
    call: async (_kind: string, fn: any, args: any) => {
      const name = getFunctionName(fn)
      stand.calls.push({ name, args })
      const said = await stand.answer?.(name, args)
      if (said !== undefined) return said
      // The backend as it answers when nothing is in the way: what is asked for is given
      if (name === 'delivery:claim' || name === 'delivery:renew') return args.ids
      if (name === 'delivery:lost') return []
      if (name === 'delivery:giveBackBatch') return { back: [], done: true }
      if (name === 'delivery:handedOff') return { already: false }
      // It takes a machine's word that it is at work on turning an add-on back on, as it does where it was asked
      if (name === 'machines:turningOn') return true
      return null
    },
  }
})

import {
  ADDONS_HEARD_MS,
  CLAUDE_STOPPED,
  CODEX_INTERRUPTED,
  type ConnectorInfo,
  infoFile,
  local,
  mac,
  NOT_LOADED,
  notLoadedToo,
  OPEN_WITHOUT_ADDON,
  PI_NOT_LOADED,
  PI_OPEN_WITHOUT_ADDON,
  type Route,
  runConnector,
  wayOf,
} from './src/connector'
import { DeliveryRecovery, eraseDeliveryRecovery } from './src/delivery-recovery'
import { claimLock } from './src/legacy-lock'
import * as files from './src/lib'
import { Problem, readJson, VERSION } from './src/lib'
import { alone, startOf } from './src/serve/backend'
import { T3_ENDED, T3_NOT_YET } from './src/t3'
import { identity, LEFT_ENDED, LEFT_MAY_RUN, SINCE_TOLD, WAS_CUT_OFF, WAS_STOPPED, WOKEN_MARK } from './src/wake'

// Each part of this file runs the tests that are its own (test-parts.ts)
const test = inParts(whole)

// The real clock, kept from before any test puts a stand-in in its place
const really = setTimeout
const reallyNext = setImmediate
const pause = (ms: number) => new Promise((r) => really(r, ms))
async function until(what: () => boolean | Promise<boolean>, ms = 8000): Promise<void> {
  const end = performance.now() + ms
  while (!(await what())) {
    if (performance.now() > end) throw new Error('what the test waited for did not happen')
    await pause(10)
  }
}
/**
 * Everything that is ready to run has run. Told something, the connector waits on nothing but
 * It's answers and Codex's own command before it has done all it does about it, and both of
 * those are a test's to give here. So by the end of a turn it has done what it does, and what
 * it has not done by then it does not do.
 */
const settled = async () => {
  // The connector now flushes receipts asynchronously. A pass is not settled merely
  // because its microtasks ran; wait for its real disk writes without advancing time.
  do {
    await Promise.allSettled([...stand.saving])
    await new Promise((r) => reallyNext(r))
  } while (stand.saving.size)
}
/**
 * How much longer each of the connector's passes takes, in milliseconds, where IT_TEST_SLOW_PASS
 * says so, as a pass takes longer on a busy machine. It is for finding the tests here that hold
 * only where a pass is quick: one that waits until a pass is over (`settled`) waits for this too.
 *   IT_TEST_SLOW_PASS=12 npx vitest run packages/cli/connector.test.ts
 */
const SLOW_PASS_MS = Number(process.env.IT_TEST_SLOW_PASS) || 0
if (SLOW_PASS_MS) {
  // Every pass begins with this, whatever else it does
  const { pruneWaiters } = DeliveryRecovery.prototype
  DeliveryRecovery.prototype.pruneWaiters = function (...args) {
    const slow = new Promise<void>((r) => really(r, SLOW_PASS_MS))
    stand.saving.add(slow)
    void slow.then(() => stand.saving.delete(slow))
    return slow.then(() => pruneWaiters.apply(this, args))
  }
}
/** The connector's once-a-second timer is a stand-in, and its other waits too when asked: its passes run when a test says. To be called before it starts. */
const standIn = (waits = false) => vi.useFakeTimers({ toFake: [...(waits ? (['setTimeout', 'clearTimeout'] as const) : []), 'setInterval', 'clearInterval'] })
/** A second passes for the connector whose timer is a stand-in: it makes the pass it makes every second, and that pass is over. */
async function pass(times = 1): Promise<void> {
  for (let i = 0; i < times; i++) {
    vi.advanceTimersByTime(1000)
    await settled()
  }
}

const before = { ...process.env }
let home = ''
let stop: (() => Promise<void>) | null = null
/** The connector `start` started, which answers when it has stopped, with whether it stopped because its machine is not one of It's machines any more. */
let ran: Promise<boolean> | null = null
/** What the connector wrote to its log. */
const said: string[] = []
/** Codex and Pi as a look finds them when the person has connected both. */
const CONNECTED = [
  { id: 'codex', version: '1.0.0', addon: 'connected' },
  { id: 'pi', version: '1.0.0', addon: 'connected' },
]
/**
 * Starts a connector in a folder of its own. It is stopped, and the folder removed, when the
 * test ends. Unless a test says otherwise, the person has chosen Codex and Pi and both have
 * It's add-on in them, which is what It tells the connector once it is watching.
 */
async function start(
  over: 'socket' | 'port' = 'socket',
  apps: {
    wanted?: string[]
    found?: typeof stand.found
    deferSettings?: boolean
    /** How long after it starts it reopens nothing: none, unless a test is about that wait. */
    addonsHeardMs?: number
  } = {},
  /** What is put into the folder before the connector starts in it. */
  first: (home: string) => void = () => {},
  existing?: string,
): Promise<ConnectorInfo> {
  stand.found = apps.found ?? CONNECTED
  home = existing ?? mkdtempSync(path.join(os.tmpdir(), 'it-connector-'))
  // Every folder a test starts a connector in is taken away when the test is over, and not only the last
  made.push(home)
  process.env.IT_HOME = home
  for (const key of ['CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'PI_CODING_AGENT_DIR', 'HERMES_HOME']) {
    process.env[key] = path.join(home, key)
    mkdirSync(process.env[key]!, { recursive: true })
  }
  first(home)
  if (over === 'port') process.env.IT_CONNECTOR_PORT = '1'
  else delete process.env.IT_CONNECTOR_PORT
  const had = { SIGTERM: new Set(process.listeners('SIGTERM')), SIGINT: new Set(process.listeners('SIGINT')) }
  const running = runConnector((line) => said.push(line), apps.addonsHeardMs ?? 0)
  ran = running
  // It is up once it answers, watches the backend, and can be told to stop
  const stopper = () => process.listeners('SIGTERM').find((l) => !had.SIGTERM.has(l)) as ((signal: string) => void) | undefined
  await until(() => existsSync(infoFile()) && stand.watching.has('delivery:inboxPage') && stand.watching.has('machines:me') && stopper() !== undefined)
  if (!apps.deferSettings) wants(apps.wanted ?? ['codex', 'pi'])
  stop = async () => {
    stopper()!('SIGTERM')
    await running
    for (const sig of ['SIGTERM', 'SIGINT'] as const) for (const l of process.listeners(sig)) if (!had[sig].has(l)) process.removeListener(sig, l)
  }
  return readJson<ConnectorInfo>(infoFile())!
}

/** What Codex's own file of a conversation says of its turns: one line for each word, the last of them written now. */
const codexKept = (n: number, ...marks: string[]) => {
  const day = path.join(process.env.CODEX_HOME!, 'sessions', '2026', '11', '10')
  mkdirSync(day, { recursive: true })
  const lines = marks.map((type, i) =>
    JSON.stringify({
      timestamp: new Date(Date.now() + 5 - (marks.length - 1 - i)).toISOString(),
      type: 'event_msg',
      payload: { type, ...(type === 'turn_aborted' ? { reason: 'interrupted' } : {}) },
    }),
  )
  writeFileSync(path.join(day, `rollout-2026-11-10T10-00-00-thread-${n}.jsonl`), `${lines.join('\n')}\n`)
}
/**
 * What a call fails with where It itself said, asked for a token, that this machine is not one of
 * its machines: that it was revoked, or that It holds no record of it. `token` marks it so.
 */
const saidGone = () => Object.assign(files.notKnown({ at: 'http://127.0.0.1:9' }), { gone: true })
/** And what one fails with where It refused this machine as nobody and did not say that: here, for a key that is not the one It has for it. */
const refusedOnly = () =>
  new files.Problem('It did not take this machine’s proof of who it is: the key this machine holds is not the one It has for it.', 'unauthenticated')
/** What It tells the connector the person has chosen on this machine. */
const wants = (wanted: string[]) => stand.watching.get('machines:me')!({ wanted })
/** What the connector last asked It's inbox for, but the starts and messages of workspaces, which an It that takes them is asked for besides. */
const inboxAsked = () => {
  const { workspaces: _workspaces, ...asked } = stand.asking.get('delivery:inboxPage') ?? {}
  return asked
}
/** The folders this test's connectors were started in. */
const made: string[] = []
afterEach(async () => {
  // Whatever Codex command is still open is ended, so that nothing waits on it
  for (const c of stand.codex) c.end()
  try {
    await stop?.()
  } finally {
    // Whatever became of the stopping, nothing is left in the system's folder for scratch files
    for (const folder of made.splice(0)) rmSync(folder, { recursive: true, force: true })
  }
  stop = null
  ran = null
  vi.useRealTimers()
  stand.watching.clear()
  stand.asking.clear()
  stand.calls.length = 0
  stand.recorded.length = 0
  stand.reporting = 'reporting-1'
  stand.reconciled.length = 0
  stand.turnedOn.length = 0
  stand.turnOnAnswer = null
  stand.codexPending = true
  stand.claudeFolders.length = 0
  stand.claudeScans = 0
  stand.claudeKept = []
  stand.claudeRealProcesses = false
  stand.scan = null
  said.length = 0
  stand.codex.length = 0
  stand.closed.clear()
  stand.holding = ''
  stand.lagging = false
  stand.looked.clear()
  stand.failedWrites.clear()
  stand.savedRuns.length = 0
  stand.unknown.clear()
  stand.profiles = true
  stand.takes = true
  stand.models = {}
  stand.modelsAsked = []
  stand.doorHeld = null
  stand.notKnown = null
  stand.doorAnswered = 0
  stand.fast = 0
  stand.answer = null
  stand.detecting = 0
  stand.detectHeld = null
  stand.fetched = null
  stand.fetchInstead = null
  stand.fetchHeld = null
  stand.fetchedAsks = null
  stand.latest = undefined
  stand.restartWay = undefined
  stand.startQuiet = null
  // A lookup a test left unanswered is answered, so that nothing of it outlasts the test
  for (const asked of stand.t3.asked) asked.answer(null)
  Object.assign(stand.t3, {
    running: false,
    slow: false,
    refusing: null,
    refusal: null,
    offers: undefined,
    runsUnknown: false,
    runsAfter: null,
    claimsUnread: false,
    claimAfter: null,
    turnUnknown: false,
    turnAfter: null,
  })
  stand.t3.busy.clear()
  stand.t3.turnsAsked.length = 0
  stand.t3.claimsAsked.length = 0
  stand.t3.threads.clear()
  stand.t3.asked.length = 0
  stand.t3.sent.length = 0
  stand.t3.whats.length = 0
  stand.t3.losing = false
  stand.t3.gone = false
  stand.t3.shut = false
  stand.t3.letsInAsked = 0
  stand.t3.noConnection = false
  stand.t3.letsIn = null
  stand.t3.unseen = false
  stand.t3.refusals.clear()
  stand.t3.stands.clear()
  stand.t3.sendAfter = null
  stand.t3.origin = 'http://127.0.0.1:1'
  stand.t3.tookAt = 0
  stand.t3.lost.clear()
  stand.t3.refused.length = 0
  stand.t3.runs.clear()
  stand.t3.looked.length = 0
  stand.t3.runsAsked.length = 0
  stand.t3.launches.length = 0
  stand.t3.launchAnswer = null
  stand.t3.launchAfter = null
  stand.t3.conversations.clear()
  stand.t3.stops.length = 0
  if (home) rmSync(home, { recursive: true, force: true })
  home = ''
  for (const k of Object.keys(process.env)) if (!(k in before)) delete process.env[k]
  Object.assign(process.env, before)
})

/** How to reach a connector, and what proves a request is from someone who may ask: its token over the socket, a code made from it over a port. */
function reach(info: ConnectorInfo, method: string, pathname: string, body: string) {
  if (info.socket) return { where: { socketPath: info.socket }, proof: { 'x-it-token': info.token } }
  const nonce = randomBytes(16).toString('hex')
  return {
    where: { host: '127.0.0.1', port: info.port },
    proof: { 'x-it-nonce': nonce, 'x-it-mac': mac(info.token, nonce, `${method}\n${pathname}\n${body}`) },
  }
}
/** Sends a request whose body arrives in two pieces, cut at the byte the test chooses. Resolves with the status of the answer. */
function sentInTwoPieces(info: ConnectorInfo, pathname: string, body: string, cut: number): Promise<number> {
  const bytes = Buffer.from(body)
  const { where, proof } = reach(info, 'POST', pathname, body)
  return new Promise((resolve, reject) => {
    const req = http.request(
      { ...where, path: pathname, method: 'POST', headers: { ...proof, 'content-type': 'application/json', 'content-length': bytes.length } },
      (res) => {
        res.resume().on('end', () => resolve(res.statusCode ?? 0))
      },
    )
    req.on('error', reject)
    req.write(bytes.subarray(0, cut))
    setTimeout(() => req.end(bytes.subarray(cut)), 40)
  })
}

test('a connector brings the add-ons of the apps that are wanted up to its own version as soon as It says which those are, as it does when it starts as a newer It', async () => {
  await start()
  // Told what is wanted, once, as it is as soon as it is watching
  await until(() => stand.reconciled.length > 0)
  expect(stand.reconciled[0]).toEqual(['codex', 'pi'])
})

test('an update asked for on the site that is in place before the connector has finished starting stops it with the restart code once it can stop', async () => {
  // The first report is slow to be answered, and the update is asked for as soon as the site is watched
  let answered!: () => void
  const slow = new Promise<void>((r) => {
    answered = r
  })
  stand.answer = async (name) => {
    if (name === 'machines:report') await slow
    return undefined
  }
  stand.fetched = { from: '0.1.0', to: '9.9.9', program: path.join(os.tmpdir(), 'it-new', 'it.exe') }
  stand.restartWay = 'launcher'
  stand.found = []
  home = mkdtempSync(path.join(os.tmpdir(), 'it-connector-'))
  made.push(home)
  process.env.IT_HOME = home
  delete process.env.IT_CONNECTOR_PORT
  const running = runConnector((line) => said.push(line))
  await until(() => stand.watching.has('machines:me'))
  stand.watching.get('machines:me')!({ wanted: [], upgrade: { state: 'asked', version: '9.9.9' } })
  await until(() => stand.calls.some((c) => c.name === 'machines:upgrading' && c.args.state === 'restarting'))
  // The new program is in place and the site told so, while the connector is still starting
  expect(said).toContain('upgrade: starting again as 9.9.9')
  answered()
  try {
    await running
    expect(process.exitCode).toBe(75)
  } finally {
    process.exitCode = undefined
  }
})

// The new program is a script of the shell here
test.skipIf(process.platform === 'win32')(
  'an update asked for on the site whose backend program cannot be had is not begun: the site says why, and It goes on as it was',
  async () => {
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-asked-'))
    made.push(folder)
    const program = path.join(folder, 'it')
    writeFileSync(program, `#!/bin/sh\necho '{"fetched": false, "problem": "ENOSPC"}'\nexit 1\n`, { mode: 0o755 })
    stand.fetchedAsks = program
    stand.fetched = { from: VERSION, to: '9.9.9', program }
    stand.restartWay = 'launcher'
    await start()
    await until(() => stand.watching.has('machines:me'))
    const ask = () => stand.watching.get('machines:me')!({ wanted: [], upgrade: { state: 'asked', version: '9.9.9' } })
    const told = () => stand.calls.filter((c) => c.name === 'machines:upgrading').map((c) => c.args)
    ask()
    await until(() => told().length === 2)
    expect(told()).toEqual([
      { state: 'working' },
      {
        state: 'failed',
        why: 'The backend program that It 9.9.9 runs could not be fetched (ENOSPC), so nothing was changed. It takes about 200 MB on this machine’s disk. Make room for it, then request the update again.',
      },
    ])
    expect(process.exitCode).toBeUndefined()
    // Once there is room, the update asked for again goes through
    writeFileSync(program, `#!/bin/sh\necho '{"fetched": true}'\n`, { mode: 0o755 })
    ask()
    try {
      await until(() => told().length === 4)
      expect(told()[3]).toEqual({ state: 'restarting', version: '9.9.9' })
      expect(said).toContain('upgrade: the backend program of 9.9.9 was fetched in 0 seconds, while this version went on')
    } finally {
      process.exitCode = undefined
    }
  },
)

describe('an update, as it is counted', () => {
  const counted = () => stand.recorded.filter((r) => r.name.startsWith('upgrade.'))
  const ask = (version: string) => stand.watching.get('machines:me')!({ wanted: [], upgrade: { state: 'asked', version } })
  test('asked for on the site and found the newest already is counted as asked for and as current, by this version alone', async () => {
    stand.fetchInstead = 'none'
    await start()
    await until(() => stand.watching.has('machines:me'))
    ask('7.7.7')
    await until(() => counted().length === 2)
    expect(counted()).toEqual([
      { name: 'upgrade.requested', properties: { by: 'site', from: VERSION } },
      { name: 'upgrade.current', properties: { by: 'site', version: VERSION } },
    ])
  })
  test('asked for on the site and failing before anything was put in place is counted with why in a few words', async () => {
    stand.fetchInstead = new Problem('The newest version of It could not be learned, from /home/ana.', 'offline')
    await start()
    await until(() => stand.watching.has('machines:me'))
    ask('7.7.7')
    await until(() => counted().length === 2)
    expect(counted()).toEqual([
      { name: 'upgrade.requested', properties: { by: 'site', from: VERSION } },
      { name: 'upgrade.failed', properties: { by: 'site', from: VERSION, reason: 'offline' } },
    ])
    expect(JSON.stringify(stand.recorded)).not.toContain('ana')
  })
  test('where reporting is turned off and on again while the update is fetched, how it went is not counted under the new id', async () => {
    let fetching!: () => void
    stand.fetchHeld = new Promise<void>((resolve) => {
      fetching = resolve
    })
    stand.fetchInstead = new Problem('The newest version of It could not be learned.', 'offline')
    await start()
    await until(() => stand.watching.has('machines:me'))
    ask('7.7.7')
    await until(() => counted().length === 1)
    // Off, and on again under another id, while the fetch is under way
    stand.reporting = 'reporting-2'
    fetching()
    await until(() => stand.calls.some((c) => c.name === 'machines:upgrading' && c.args.state === 'failed'))
    expect(counted().map((r) => r.name)).toEqual(['upgrade.requested'])
  })
  test('a newer version out is counted once for each such version while the connector runs, and not under an id made during the look', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'], shouldAdvanceTime: true })
    stand.latest = '9.9.9'
    await start()
    // The first look is a little after the start, and the next every half hour
    await vi.advanceTimersByTimeAsync(20_000)
    await until(() => counted().length === 1)
    await vi.advanceTimersByTimeAsync(30 * 60_000)
    stand.latest = '9.9.10'
    await vi.advanceTimersByTimeAsync(30 * 60_000)
    await until(() => counted().length === 2)
    await vi.advanceTimersByTimeAsync(30 * 60_000)
    expect(counted()).toEqual([
      { name: 'upgrade.available', properties: { from: VERSION, to: '9.9.9' } },
      { name: 'upgrade.available', properties: { from: VERSION, to: '9.9.10' } },
    ])
  })
})

describe('the lock one connector holds for a folder', () => {
  const lock = () => path.join(home, 'connector.lock')
  const TOOK = (pid: number) => `took over from a connector that is gone and left its lock behind (pid ${pid})`
  /** A process number that no process has, and a process that lives and is no connector: the one this one was started by. */
  const NOBODY = 999_999_999
  const ALIVE = process.ppid
  const kept = () => JSON.parse(readFileSync(lock(), 'utf8')) as { pid: number; holder: string }
  /** A folder of this test's own, with nothing running in it yet. */
  const folder = () => {
    stand.found = CONNECTED
    home = mkdtempSync(path.join(os.tmpdir(), 'it-connector-'))
    process.env.IT_HOME = home
  }
  /** A lock as one is made on this machine, learnt by holding this folder's for a moment. */
  const aLock = async () => {
    let made: Record<string, unknown> = {}
    await alone('connector', async () => {
      made = JSON.parse(readFileSync(lock(), 'utf8'))
    })
    return made
  }
  /** The lock as a program that is gone left it, and as a program that lives holds it. */
  const leftBehind = (shape: Record<string, unknown>) => JSON.stringify({ ...shape, pid: NOBODY, started: 'never', holder: 'a'.repeat(16) })
  const heldByAnother = (shape: Record<string, unknown>) => JSON.stringify({ ...shape, pid: ALIVE, started: startOf(ALIVE) || '', holder: 'b'.repeat(16) })
  /** Starts a connector in the folder as it is, and gives how its start ended: the code it failed with, or that it is running. */
  const starting = async () => {
    const had = { SIGTERM: new Set(process.listeners('SIGTERM')), SIGINT: new Set(process.listeners('SIGINT')) }
    const stopper = () => process.listeners('SIGTERM').find((l) => !had.SIGTERM.has(l)) as ((signal: string) => void) | undefined
    let failed: { code?: string; message?: string } | undefined
    const running = runConnector((line) => said.push(line)).catch((err: { code?: string; message?: string }) => {
      failed = err
    })
    stop = async () => {
      stopper()?.('SIGTERM')
      await running
      for (const sig of ['SIGTERM', 'SIGINT'] as const) for (const l of process.listeners(sig)) if (!had[sig].has(l)) process.removeListener(sig, l)
    }
    await until(() => failed !== undefined || stopper() !== undefined)
    return failed ? { code: failed.code, message: failed.message } : 'running'
  }

  test.skipIf(process.platform === 'win32')(
    'a connector that cannot write down where it listens closes what it opened, and leaves no socket behind',
    async () => {
      folder()
      // Where the note goes there is a folder with something in it, which nothing can be written in place of
      mkdirSync(path.join(home, 'connector.json', 'in-the-way'), { recursive: true })
      const started = await starting()
      expect(started).not.toBe('running')
      expect(existsSync(path.join(home, 'connector.sock'))).toBe(false)
      // And the lock is let go, for the next try
      expect(existsSync(lock())).toBe(false)
    },
  )

  test('names its holder for as long as the connector runs, is let go when it stops, and leaves nothing beside it', async () => {
    await start()
    expect(kept().pid).toBe(process.pid)
    await stop?.()
    stop = null
    expect(readdirSync(home).filter((name) => name.startsWith('connector.'))).toEqual([])
  })

  test.skipIf(process.platform === 'win32')(
    'a connector that stops once another has taken its place leaves that other’s socket, and whoever asks there is answered',
    async () => {
      await start()
      const at = path.join(home, 'connector.sock')
      // Another takes the folder over as a connector does: the lock, then the socket, then the note
      writeFileSync(lock(), heldByAnother(kept()))
      rmSync(at)
      const other = http.createServer((_req, res) => res.end('the other'))
      await new Promise<void>((resolve) => other.listen(at, resolve))
      writeFileSync(infoFile(), JSON.stringify({ pid: ALIVE, socket: at, token: 'a'.repeat(48) }))
      try {
        await stop?.()
        stop = null
        const answer = await new Promise((resolve) => {
          http
            .get({ socketPath: at, path: '/health' }, (res) => res.on('data', (d) => resolve(String(d))))
            .on('error', (err: { code?: string }) => resolve(err.code))
        })
        expect(answer).toBe('the other')
        expect(
          readdirSync(home)
            // Beside them the file the system keeps a lock on, where the disk is one it does that for
            .filter((name) => name.startsWith('connector.') && name !== 'connector.lock.kept')
            .sort(),
        ).toEqual(['connector.json', 'connector.lock', 'connector.sock'])
      } finally {
        await new Promise((resolve) => other.close(resolve))
      }
    },
  )

  test.skipIf(process.platform === 'win32')(
    'a connector starts over what one that crashed left at either of its socket’s names, and leaves neither when it ends',
    async () => {
      folder()
      const [at, opening] = [path.join(home, 'connector.sock'), path.join(home, 'connector.new')]
      for (const file of [at, opening]) writeFileSync(file, 'left behind')
      expect(await starting()).toBe('running')
      expect([(await local<{ ok: boolean }>('/health'))?.ok, existsSync(opening)]).toEqual([true, false])
      await stop?.()
      stop = null
      expect([existsSync(at), existsSync(opening)]).toEqual([false, false])
    },
  )

  test('is given its name only once it is whole: it is written under another name first, and nothing is ever under its own name that names no holder', async () => {
    // Whom the lock named at the moment it was given its name, and whether anything had that name then
    const given: { pid: unknown; there: boolean }[] = []
    const real = fs.linkSync
    fs.linkSync = ((from: string, to: string) => {
      if (path.basename(to) === 'connector.lock') given.push({ pid: JSON.parse(readFileSync(from, 'utf8')).pid, there: existsSync(to) })
      return real(from, to)
    }) as typeof fs.linkSync
    syncBuiltinESMExports()
    try {
      await start()
    } finally {
      fs.linkSync = real
      syncBuiltinESMExports()
    }
    expect(given).toEqual([{ pid: process.pid, there: false }])
  })

  test('one left behind by a connector that is gone is taken over, and that is written down', async () => {
    folder()
    writeFileSync(lock(), leftBehind(await aLock()))
    expect(await starting()).toBe('running')
    expect([kept().pid, said.includes(TOOK(NOBODY))]).toEqual([process.pid, true])
  })

  test('one whose holder lives is never taken from it, however long that holder has had it and whatever it answers: the connector that finds it gives up and says that one is already running', async () => {
    folder()
    const theirs = heldByAnother(await aLock())
    writeFileSync(lock(), theirs)
    // Held since long ago, by a program that answers nothing where a connector would
    const longAgo = new Date(Date.now() - 3_600_000)
    utimesSync(lock(), longAgo, longAgo)
    for (let n = 0; n < 2; n++) {
      expect(await starting()).toEqual({ code: 'already_running', message: `A connector is already running for this folder (pid ${ALIVE}).` })
      // Nothing of the holder's was touched, and nothing was opened in its place
      expect([readFileSync(lock(), 'utf8'), existsSync(infoFile()), existsSync(path.join(home, 'connector.sock'))]).toEqual([theirs, false, false])
    }
    expect(said.filter((line) => line.startsWith('took over'))).toEqual([])
  })

  for (const over of ['socket', 'port'] as const) {
    /** Runs a start of the connector with the lock made another's at a moment of the test's choosing, and gives how the start ended. */
    const lostAt = async (moment: 'before it listens' | 'before it writes its note') => {
      folder()
      if (over === 'port') process.env.IT_CONNECTOR_PORT = '1'
      else delete process.env.IT_CONNECTOR_PORT
      const theirs = heldByAnother(await aLock())
      const another = () => writeFileSync(lock(), theirs)
      const [read, listen] = [fs.readFileSync, http.Server.prototype.listen]
      /** How often anything was told to listen. */
      let listened = 0
      // The first thing a connector reads once the lock is its own is its note of conversations' earlier ids
      if (moment === 'before it listens')
        fs.readFileSync = ((file: fs.PathOrFileDescriptor, ...more: unknown[]) => {
          if (typeof file === 'string' && path.basename(file) === 'aliases.json') another()
          return (read as (...given: unknown[]) => unknown)(file, ...more)
        }) as typeof fs.readFileSync
      // And the last thing before its note is written is that it has begun to listen
      http.Server.prototype.listen = function (this: http.Server, ...given: unknown[]) {
        listened++
        const listening = given.pop() as () => void
        return (listen as (...all: unknown[]) => http.Server).call(this, ...given, () => {
          if (moment === 'before it writes its note') another()
          listening()
        })
      } as typeof http.Server.prototype.listen
      syncBuiltinESMExports()
      try {
        return { ended: await starting(), theirs, listened }
      } finally {
        fs.readFileSync = read
        http.Server.prototype.listen = listen
        syncBuiltinESMExports()
      }
    }

    test(`a connector whose lock has come to be another’s before it listens on its ${over} does not listen, and leaves that other’s lock and note alone`, async () => {
      const { ended, theirs, listened } = await lostAt('before it listens')
      expect([ended, listened]).toEqual([expect.objectContaining({ code: 'lock_lost' }), 0])
      expect([readFileSync(lock(), 'utf8'), existsSync(infoFile()), existsSync(path.join(home, 'connector.sock'))]).toEqual([theirs, false, false])
    })

    test(`a connector whose lock has come to be another’s before it has written where it listens on its ${over} writes no note, and closes what it had opened`, async () => {
      const { ended, theirs, listened } = await lostAt('before it writes its note')
      expect([ended, listened]).toEqual([expect.objectContaining({ code: 'lock_lost' }), 1])
      expect([readFileSync(lock(), 'utf8'), existsSync(infoFile()), existsSync(path.join(home, 'connector.sock'))]).toEqual([theirs, false, false])
    })
  }
})

describe.skipIf(process.platform === 'win32')('text that arrives in pieces, cut in the middle of a character', () => {
  // Two characters of three bytes each: the cut falls after the first byte of the first
  const NAME = '支付-1'
  const body = JSON.stringify({ harness: 'pi', session: NAME })
  const cut = Buffer.from(body).indexOf(Buffer.from('支')) + 1

  for (const over of ['socket', 'port'] as const)
    test(`a request to the connector over its ${over} is read as it was sent`, async () => {
      const info = await start(over)
      expect(over === 'socket' ? typeof info.socket : typeof info.port).toBe(over === 'socket' ? 'string' : 'number')
      // Over a port the request is sealed, and a body read wrongly would not match its seal
      expect(await sentInTwoPieces(info, '/session', body, cut)).toBe(200)
      expect((await local<{ sessions: string[] }>('/health'))?.sessions).toEqual([`pi:${NAME}`])
    })

  for (const over of ['socket', 'port'] as const)
    test(`an answer from the connector over its ${over} is read as it was sent`, async () => {
      home = mkdtempSync(path.join(os.tmpdir(), 'it-connector-'))
      process.env.IT_HOME = home
      const token = 'ab'.repeat(24)
      const text = JSON.stringify({ clicks: [{ id: 'click-1', payload: { note: NAME } }] })
      const bytes = Buffer.from(text)
      const at = bytes.indexOf(Buffer.from('支')) + 1
      // Something answering as the connector would, in two pieces
      const server = http.createServer((req, res) => {
        res.writeHead(200, { 'content-type': 'application/json', 'x-it-mac': mac(token, String(req.headers['x-it-nonce'] ?? ''), `200\n${text}`) })
        res.write(bytes.subarray(0, at))
        setTimeout(() => res.end(bytes.subarray(at)), 40)
      })
      const socket = path.join(home, 'stand-in.sock')
      await new Promise<void>((r) => (over === 'socket' ? server.listen(socket, r) : server.listen(0, '127.0.0.1', r)))
      try {
        const where = over === 'socket' ? { socket } : { port: (server.address() as { port: number }).port }
        writeFileSync(path.join(home, 'connector.json'), JSON.stringify({ ...where, token, pid: 1, version: 'x', startedAt: 0 }))
        expect(await local('/clicks?harness=pi&session=s')).toEqual({ clicks: [{ id: 'click-1', payload: { note: NAME } }] })
      } finally {
        await new Promise((r) => server.close(r))
      }
    })
})

describe.skipIf(process.platform === 'win32')('a request whose bytes are not text', () => {
  for (const over of ['socket', 'port'] as const)
    test(`is refused over the connector’s ${over}, though it is sealed as the text it would be read as`, async () => {
      const info = await start(over)
      // Read loosely, a byte that is no character becomes the mark that stands for any such byte
      const read = '{"harness":"pi","session":"\ufffd"}'
      const bytes = Buffer.from(read)
      const at = bytes.indexOf(Buffer.from('\ufffd'))
      const sent = Buffer.concat([bytes.subarray(0, at), Buffer.from([0xff]), bytes.subarray(at + 3)])
      const { where, proof } = reach(info, 'POST', '/session', read)
      const status = await new Promise<number>((resolve, reject) => {
        const req = http.request({ ...where, method: 'POST', path: '/session', headers: { ...proof, 'content-length': sent.length } }, (res) => {
          res.resume().on('end', () => resolve(res.statusCode ?? 0))
        })
        req.on('error', reject)
        req.end(sent)
      })
      expect(status).toBe(400)
      expect((await local<{ sessions: string[] }>('/health'))?.sessions).toEqual([])
    })
})

describe.skipIf(process.platform === 'win32')('a click on its way into Codex’s own queue, and an agent that begins to wait for it', () => {
  const click = (n: number) => ({
    id: `click-${n}`,
    artifact: `page-${n}`,
    title: 'A page',
    name: 'approve',
    payload: '{"plan":"B"}',
    at: Date.now() - 10_000 + n,
    attended: true,
    session: { harness: 'codex', id: `thread-${n}` },
  })
  const offered = (...clicks: (ReturnType<typeof click> & { retriedAt?: number; heldBack?: string })[]) => stand.watching.get('delivery:inboxPage')!(clicks)
  // The connector tells that a run it reopened has ended by looking at every process on the
  // machine, and a process of the same person's that began after the run and cannot be read
  // may be a command the run started and let go of. While one is there the run is not known to
  // be over, so the connector keeps it noted and does not tell It that it ended. On a machine
  // that runs other things at the same time such processes come and go by themselves: a crash
  // reporter, an `ssh`, another test's program as it starts. So the processes these tests'
  // connector finds on Linux are this test process and the ones it started, however far down,
  // and none of whatever else the machine runs. A test that makes the look fail still can.
  const readdir = fs.readdirSync
  /** This process and every process it started, by the names /proc gives them. */
  const ours = (): Set<string> => {
    const parents = new Map<string, string>()
    for (const name of readdir('/proc')) {
      if (!/^\d+$/.test(name)) continue
      try {
        const stat = readFileSync(`/proc/${name}/stat`, 'utf8')
        // After the name, which stands in brackets and may hold anything, the second word is the parent
        parents.set(name, stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]!)
      } catch {}
    }
    const tree = new Set([String(process.pid)])
    for (let grew = true; grew; ) {
      grew = false
      for (const [pid, parent] of parents)
        if (!tree.has(pid) && tree.has(parent)) {
          tree.add(pid)
          grew = true
        }
    }
    return tree
  }
  beforeEach(() => {
    if (process.platform !== 'linux') return
    fs.readdirSync = ((where: unknown, ...args: unknown[]) => {
      const listed = (readdir as (...a: unknown[]) => (string | fs.Dirent)[])(where, ...args)
      if (where !== '/proc') return listed
      const tree = ours()
      return listed.filter((entry) => {
        const name = typeof entry === 'string' ? entry : entry.name
        return !/^\d+$/.test(name) || tree.has(name)
      })
    }) as typeof fs.readdirSync
    syncBuiltinESMExports()
  })
  afterEach(() => {
    fs.readdirSync = readdir
    syncBuiltinESMExports()
  })
  test('Unknown Codex liveness never queues or reopens a conversation, and a waiter can still take its click.', async () => {
    standIn()
    await start()
    stand.unknown.add('thread-1')
    stand.watching.get('machines:me')!({ wanted: ['codex'], wakes: [{ harness: 'codex', since: Date.now() - 60_000 }] })
    offered(click(1))
    await pass(2)
    expect(stand.codex).toEqual([])
    expect(stand.calls.filter((c) => c.name === 'delivery:handedOff' || c.name === 'machines:runBegan')).toEqual([])
    expect((await waitingFor(1))?.ok).toBe(true)
  })

  test('A closed conversation never heard from, whose `it wait` has just ended, is not reopened for what is done before its agent waits again, while one with no wait is.', async () => {
    await start()
    stand.closed.add('thread-7')
    stand.closed.add('thread-8')
    stand.watching.get('machines:me')!({ wanted: ['codex'], wakes: [{ harness: 'codex', since: Date.now() - 60_000 }] })
    expect((await waitingFor(7))?.ok).toBe(true)
    await local('/waiting', { method: 'POST', body: { id: 'waiter-7', done: true } })
    offered(click(7), click(8))
    // Reopened, its agent would answer in a second copy of the turn that is about to wait for it
    await until(() => called('delivery:claim').includes('click-8'))
    await pause(1500)
    expect(called('delivery:claim')).not.toContain('click-7')
  })

  test('A legacy conversation with no profile receives its click through Codex’s queue in the service’s environment.', async () => {
    stand.profiles = false
    await start('socket', {}, (home) => {
      writeFileSync(path.join(home, 'conversations.json'), JSON.stringify({ 'codex:thread-1': { cwd: home, at: Date.now() } }))
    })
    offered(click(1))
    await until(() => stand.codex.length === 1)
    expect(stand.codex[0]!.args).toContain('--thread=thread-1')
    expect(stand.codex[0]!.env?.CODEX_HOME).toBe(process.env.CODEX_HOME)
    stand.codex[0]!.end()
    await until(() => called('delivery:handedOff').includes('click-1'))
    expect(conversationProfile({ harness: 'codex', id: 'thread-1' })).toBeUndefined()
    // A hand-over that happened has no why
    expect(stand.recorded.filter((r) => r.name === 'agent.woken').map((r) => r.properties)).toEqual([{ result: 'resumed', agent: 'codex', why: 'none' }])
  })

  test('Auto-wake reopens a legacy conversation with no profile in the service’s environment and gives it the click.', async () => {
    stand.profiles = false
    await start('socket', {}, (home) => {
      writeFileSync(path.join(home, 'conversations.json'), JSON.stringify({ 'codex:thread-1': { cwd: home, at: Date.now() } }))
      const bin = path.join(home, 'bin')
      mkdirSync(bin)
      writeFileSync(path.join(bin, 'codex'), '#!/bin/sh\nprintf \'%s\' "$CODEX_HOME" > "$IT_HOME/profile-used"\ncat > "$IT_HOME/given"\n', { mode: 0o755 })
      process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`
    })
    stand.closed.add('thread-1')
    stand.watching.get('machines:me')!({ wanted: ['codex'], wakes: [{ harness: 'codex', since: Date.now() - 60_000 }] })
    offered(click(1))
    await until(() => called('delivery:handedOff').includes('click-1'))
    expect(readFileSync(path.join(home, 'profile-used'), 'utf8')).toBe(process.env.CODEX_HOME)
    expect(readFileSync(path.join(home, 'given'), 'utf8')).toContain('[action click-1]')
    expect(stand.codex).toEqual([])
    expect(conversationProfile({ harness: 'codex', id: 'thread-1' })).toBeUndefined()
    // Written down as it began and as it ended, by a shortened id, a count and a word, and nothing of where it ran
    await until(() => said.some((line) => line.includes('ended its reopened run')))
    const lines = said.filter((line) => /reopened/.test(line))
    expect(lines.map((line) => line.replace(/\(thread-1\)|\([^)]*\)(?= is| ended)/, '(id)'))).toEqual([
      'a codex conversation (id) is being reopened for 1 click',
      'a codex conversation (id) ended its reopened run (done)',
    ])
    expect(lines.join('\n')).not.toContain(home)
  })

  test('Auto-wake writes down a reopening that came to nothing, by the word for how it ended and never the app’s own words.', async () => {
    stand.profiles = false
    await start('socket', {}, (home) => {
      writeFileSync(path.join(home, 'conversations.json'), JSON.stringify({ 'codex:thread-1': { cwd: home, at: Date.now() } }))
      const bin = path.join(home, 'bin')
      mkdirSync(bin)
      writeFileSync(path.join(bin, 'codex'), '#!/bin/sh\ncat > /dev/null\necho "a secret of the person\'s" >&2\nexit 3\n', { mode: 0o755 })
      process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`
    })
    stand.closed.add('thread-1')
    stand.watching.get('machines:me')!({ wanted: ['codex'], wakes: [{ harness: 'codex', since: Date.now() - 60_000 }] })
    offered(click(1))
    await until(() => said.some((line) => line.includes('ended its reopened run')))
    expect(said.filter((line) => line.includes('ended its reopened run')).map((line) => line.replace(/\([^)]*\)(?= ended)/, '(id)'))).toEqual([
      'a codex conversation (id) ended its reopened run (exited)',
    ])
    expect(said.join('\n')).not.toContain('a secret of the person')
  })

  test.each(['open', 'closed'])('A Codex conversation that is %s and whose recorded profile is gone is neither queued nor reopened.', async (state) => {
    standIn()
    stand.profiles = false
    await start()
    const session = { harness: 'codex', id: 'thread-1' }
    noteConversation(session, home)
    const profile = process.env.CODEX_HOME!
    rmSync(profile, { recursive: true })
    process.env.CODEX_HOME = path.join(home, 'another-profile')
    mkdirSync(process.env.CODEX_HOME)
    if (state === 'closed') stand.closed.add('thread-1')
    stand.watching.get('machines:me')!({ wanted: ['codex'], wakes: [{ harness: 'codex', since: Date.now() - 60_000 }] })
    offered(click(1))
    await pass(2)
    expect(stand.codex).toEqual([])
    expect(stand.calls.filter((c) => c.name === 'delivery:claim' || c.name === 'machines:runBegan')).toEqual([])
    expect(conversationProfile(session)).toMatchObject({ paths: { CODEX_HOME: profile } })
  })

  test('an incompatible build keeps an authenticated session move without listening for clicks', async () => {
    standIn()
    await start()
    const profile = { version: 1 as const, paths: { PI_CODING_AGENT_DIR: home } }
    noteConversation({ harness: 'pi', id: 'session-old' }, home, profile)
    // An app that lacks what the add-on needs to hand a click over
    const report = {
      harness: 'pi',
      session: 'session-new',
      was: 'session-old',
      instance: 'loaded-one',
      addon: { api: 1, version: 'old-build', delivery: false, idle: true },
    }
    expect(await local('/session', { method: 'POST', body: report })).toMatchObject({ ok: false })
    expect(readJson<Record<string, string>>(path.join(home, 'aliases.json'))?.['pi:session-old']).toBe('pi:session-new')
    expect(conversationProfile({ harness: 'pi', id: 'session-new' })).toEqual(profile)
    expect(conversationFolder({ harness: 'pi', id: 'session-new' })).toBe(home)
    expect((await local<{ sessions: unknown[] }>('/health'))?.sessions).toEqual([])
    expect(stand.calls.filter((c) => c.name === 'delivery:claim')).toEqual([])
  })

  test('an add-on of another delivery API receives no clicks and its status names the repair', async () => {
    standIn()
    await start()
    const report = { harness: 'pi', session: 'session-one', instance: 'loaded-one', addon: { api: 2, version: 'other-build', delivery: true, idle: true } }
    offered({ ...click(1), session: { harness: 'pi', id: 'session-one' } })
    expect(await local('/clicks', { method: 'POST', body: report })).toMatchObject({ ok: false, clicks: [], runtime: { state: 'incompatible' } })
    const health = await local<{ addons: Record<string, { detail: string }> }>('/health')
    expect(health?.addons.pi?.detail).toMatch(/restart the app/)
    expect(stand.calls.filter((c) => c.name === 'delivery:claim')).toEqual([])
    report.addon = { ...report.addon, api: 1, version: ADDONS.pi!.build }
    // Asked again until it is there: while a pass is under way, it is answered at once with what is there by then
    let given: string[] = []
    await until(async () => {
      given = ((await local<{ clicks: { id: string }[] }>('/clicks', { method: 'POST', body: report }))?.clicks ?? []).map((c) => c.id)
      return given.length > 0
    })
    expect(given).toEqual(['click-1'])
  })

  test('an app still running an earlier build of the add-on that speaks the same delivery API is given its clicks and listened for, and is said once in the log to want a restart', async () => {
    standIn()
    await start()
    const report = { harness: 'pi', session: 'session-one', instance: 'loaded-one', addon: { api: 1, version: 'earlier-build', delivery: true, idle: true } }
    offered({ ...click(1), session: { harness: 'pi', id: 'session-one' } })
    // Asked again until it is there, as an add-on asks every second: where a pass is under way, as one is once the
    // person's choice is heard, it is answered at once with what is there by then
    let given: string[] = []
    await until(async () => {
      given = ((await local<{ clicks: { id: string }[] }>('/clicks', { method: 'POST', body: report }))?.clicks ?? []).map((c) => c.id)
      return given.length > 0
    })
    expect(given).toEqual(['click-1'])
    const health = await local<{ sessions: string[]; addons: Record<string, { state: string; outdated?: boolean; detail: string }> }>('/health')
    expect(health?.sessions).toEqual(['pi:session-one'])
    expect(health?.addons.pi).toMatchObject({ state: 'active', outdated: true })
    expect(health?.addons.pi?.detail).toMatch(/Restart the app to load the build It installed/)
    for (let n = 0; n < 3; n++) await local('/clicks', { method: 'POST', body: report })
    const lines = said.filter((line) => line.includes('earlier build'))
    expect(lines).toEqual([
      `Pi is running an earlier build of its add-on (earlier-build) than this It carries (${ADDONS.pi!.build}); it still takes clicks, and restarting Pi loads the build installed`,
    ])
  })

  test('An open host without idle discovery leaves unknown conversations in the inbox.', async () => {
    standIn()
    await start('socket', { wanted: ['opencode'], found: [{ id: 'opencode', addon: 'connected' }] })
    stand.watching.get('machines:me')!({ wanted: ['opencode'], wakes: [{ harness: 'opencode', since: Date.now() - 60_000 }] })
    await local('/addon', {
      method: 'POST',
      body: { harness: 'opencode', instance: 'open-app', addon: { api: 1, version: ADDONS.opencode!.build, delivery: true, idle: false } },
    })
    offered({ ...click(1), session: { harness: 'opencode', id: 'ses_idle' } })
    await pass(2)
    expect(stand.calls.filter((c) => c.name === 'delivery:claim' || c.name === 'machines:runBegan')).toEqual([])
    expect((await local<{ sessions: unknown[] }>('/health'))?.sessions).toEqual([])
  })

  /** What each waiter has been given, which it says with its next asking, as `it wait` does once it has printed it. */
  const printed = new Map<number, string[]>()
  beforeEach(() => printed.clear())
  /** A waiter asks. `lost` is an answer that never reached it: it has printed nothing of it, and says nothing of it next time. */
  const waitingFor = async (n: number, lost = false) => {
    const answer = await local<{ ok: boolean; clicks?: { id: string }[] }>('/waiting', {
      method: 'POST',
      // As `it wait` asks: saying that it tells It of a hand-over by the receipt a click is given with
      body: { id: `waiter-${n}`, session: { harness: 'codex', id: `thread-${n}` }, receipts: true, ...(printed.has(n) ? { got: printed.get(n) } : {}) },
    })
    if (!lost && answer?.clicks?.length) printed.set(n, [...(printed.get(n) ?? []), ...answer.clicks.map((c) => c.id)])
    return answer
  }
  const called = (name: string) => stand.calls.filter((c) => c.name === name).flatMap((c) => c.args.ids ?? [c.args.id])

  const recoveryClaims = () => readJson<{ returning: string[]; targets: [string, string][] }>(path.join(home, 'delivery-recovery.json'))!

  test.each(['lost', 'failed write', 'unanswered'] as const)(
    'a held lease %s retires its durable claim only after confirmed loss and a successful save',
    async (outcome) => {
      standIn()
      let now = Date.now()
      const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
      let blocked: string | undefined
      try {
        await start()
        await turn(6, true)
        offered({ ...click(6), at: now })
        await until(async () => (await local<{ held: number }>('/health'))?.held === 1)
        offered()
        await pass()
        expect(recoveryClaims().returning).toEqual(['click-6'])
        stand.answer = (name) => {
          if (name !== 'delivery:renew') return undefined
          if (outcome === 'unanswered') throw new Error('offline')
          return []
        }
        if (outcome === 'failed write') {
          blocked = `${path.join(home, 'delivery-recovery.json')}.${process.pid}.tmp`
          mkdirSync(blocked)
        }
        now += outcome === 'unanswered' ? 31_000 : 11_000
        await pass(2)
        expect(called('delivery:renew')).toContain('click-6')
        expect((await local<{ held: number }>('/health'))?.held).toBe(0)
        if (outcome === 'failed write') {
          expect(recoveryClaims().returning).toEqual(['click-6'])
          rmSync(blocked!, { recursive: true })
          blocked = undefined
          await pass()
        }
        expect(recoveryClaims().returning).toEqual(outcome === 'unanswered' ? ['click-6'] : [])
        expect(recoveryClaims().targets).toEqual(outcome === 'unanswered' ? [['click-6', 'codex:thread-6']] : [])
        expect(called('delivery:release')).toEqual([])
        expect(called('delivery:handedOff')).toEqual([])
      } finally {
        if (blocked) rmSync(blocked, { recursive: true, force: true })
        clock.mockRestore()
      }
    },
  )

  test.each([false, true])('acknowledged releases and parks retire durable claims, with recovery write failure %s', async (diskFails) => {
    standIn()
    await start()
    let now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    let releaseFails = true
    let parkFails = true
    stand.answer = (name) => {
      if (name === 'delivery:release' && releaseFails) throw new Error('offline')
      if (name === 'delivery:park') return !parkFails
      return undefined
    }
    try {
      offered(click(1))
      await until(() => stand.codex.length === 1)
      stand.codex[0]!.end(new Error('declined'))
      await until(() => called('delivery:release').length === 1)
      await settled()
      expect(recoveryClaims().returning).toEqual(['click-1'])
      releaseFails = false
      for (let n = 2; n <= 4; n++) {
        now += 601_000
        await pass()
        await until(() => stand.codex.length === n)
        stand.codex[n - 1]!.end(new Error('declined'))
        await until(() => called(n === 4 ? 'delivery:park' : 'delivery:release').length >= (n === 4 ? 1 : n))
        await settled()
        expect(recoveryClaims().returning).toEqual(n === 4 ? ['click-1'] : [])
        if (n < 4) expect(recoveryClaims().targets).toEqual([])
      }
      parkFails = false
      if (diskFails) {
        const saving = vi.spyOn(DeliveryRecovery.prototype, 'retire').mockImplementation(() => {
          throw new Error('disk unavailable')
        })
        try {
          await pass()
          await settled()
          expect(recoveryClaims().returning).toEqual(['click-1'])
        } finally {
          saving.mockRestore()
        }
      }
      await pass()
      await until(() => recoveryClaims().returning.length === 0)
      expect(recoveryClaims().targets).toEqual([])
    } finally {
      clock.mockRestore()
    }
  })

  test('a click set aside after its tries came to nothing is tried again, with all its tries, once the person asks, and so after the connector has started anew', async () => {
    standIn()
    await start()
    let now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    const parks = () => called('delivery:park').length
    /** Codex's queue refuses the click every time it is tried, until it has been tried four times and is set aside. */
    const refusedFourTimes = async () => {
      const from = stand.codex.length
      const parked = parks()
      for (let n = 1; n <= 4; n++) {
        if (n > 1) {
          now += 601_000
          await pass()
        }
        await until(() => stand.codex.length === from + n)
        stand.codex[from + n - 1]!.end(new Error('declined'))
        await settled()
        // Not before its fourth try
        expect(parks()).toBe(n === 4 ? parked + 1 : parked)
      }
      await until(() => parks() === parked + 1)
    }
    /** Whether the click is tried again within a few seconds and ten minutes, the longest pause between its tries. */
    const triedAgain = async () => {
      const from = stand.codex.length
      for (let i = 0; i < 3 && stand.codex.length === from; i++) {
        now += 601_000
        await pass()
        await settled()
      }
      return stand.codex.length > from
    }
    try {
      offered(click(1))
      await refusedFourTimes()
      // Offered again as it was, as when another machine lets go of it: it is set aside again, and not tried
      offered(click(1))
      expect(await triedAgain()).toBe(false)
      // The person asks for it to be tried again: it is tried, and is set aside only after four more tries
      const asked = now
      offered({ ...click(1), retriedAt: asked })
      await refusedFourTimes()
      expect(said.filter((line) => line.includes('click-1 is tried again'))).toHaveLength(1)
      // The same asking is acted on once
      offered({ ...click(1), retriedAt: asked })
      expect(await triedAgain()).toBe(false)
      // The connector starts anew, remembering nothing of its tries: what it tries, it notes with
      // the asking it came after, and does not take that asking for a new one when it gives up
      const folder = home
      await stop!()
      stop = null
      await start('socket', {}, () => {}, folder)
      offered({ ...click(1), retriedAt: asked })
      await refusedFourTimes()
      offered({ ...click(1), retriedAt: asked })
      expect(await triedAgain()).toBe(false)
      // And asked once more, it is tried once more
      offered({ ...click(1), retriedAt: now })
      expect(await triedAgain()).toBe(true)
    } finally {
      clock.mockRestore()
    }
  })

  test('a delayed release acknowledgement cannot retire a newer claim of the same click', async () => {
    standIn()
    await start()
    await turn(6, true)
    offered({ ...click(6), at: Date.now() })
    await pass()
    await until(() => called('delivery:claim').length === 1)
    let acknowledge!: (value: null) => void
    stand.answer = (name) =>
      name === 'delivery:release'
        ? new Promise((resolve) => {
            acknowledge = resolve
          })
        : undefined
    await waitingFor(6)
    await until(() => acknowledge !== undefined)
    await local('/waiting', { method: 'POST', body: { id: 'waiter-6', done: true } })
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 6000)
    try {
      await pass()
      await until(() => called('delivery:claim').length === 2)
      acknowledge(null)
      stand.answer = null
      await settled()
      expect(recoveryClaims().returning).toEqual(['click-6'])
      expect(recoveryClaims().targets).toEqual([['click-6', 'codex:thread-6']])
    } finally {
      acknowledge(null)
      stand.answer = null
      clock.mockRestore()
    }
  })

  test('one that stood in line for a place is left for the waiter once its place comes', async () => {
    await start()
    // Three commands may run at once, so the fourth click waits for one of them to end
    offered(click(0), click(1), click(2), click(3))
    await until(() => stand.codex.length === 3)
    expect(called('delivery:claim')).not.toContain('click-3')
    expect(await waitingFor(3)).toMatchObject({ ok: true })
    stand.codex[0]!.end()
    await until(() => called('delivery:handedOff').includes('click-0'))
    await settled()
    // Its place came, and it was neither claimed nor given to Codex: the waiter takes it from It
    expect(called('delivery:claim')).not.toContain('click-3')
    expect(stand.codex.map((c) => c.args.find((a) => a.startsWith('--thread=')))).toEqual(['--thread=thread-0', '--thread=thread-1', '--thread=thread-2'])
  })

  test('one for a conversation no Codex has open is never put in Codex’s queue: it waits where the site shows it, unless the person has switched reopening on', async () => {
    await start()
    stand.closed.add('thread-1')
    // Open somewhere, the other conversation's goes into the queue as before
    offered(click(1), click(2))
    await until(() => stand.codex.length === 1)
    await settled()
    expect(stand.codex.map((c) => c.args.find((a) => a.startsWith('--thread=')))).toEqual(['--thread=thread-2'])
    // A message in the queue of a conversation nobody has open waits there until it is opened and a turn of it ends
    expect(called('delivery:claim')).toEqual(['click-2'])
    expect(stand.calls.filter((c) => c.name === 'machines:runBegan')).toEqual([])
  })

  test('the folder a Codex hook says its conversation is held in is noted, since Codex’s own commands cannot write it down', async () => {
    await start()
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-held-'))
    try {
      await local('/session', { method: 'POST', body: { harness: 'codex', session: 'thread-7', folder } })
      expect(conversationFolder({ harness: 'codex', id: 'thread-7' })).toBe(folder)
      // What is no folder's whole address is not noted
      await local('/session', { method: 'POST', body: { harness: 'codex', session: 'thread-8', folder: 'some/where' } })
      expect(conversationFolder({ harness: 'codex', id: 'thread-8' })).toBeUndefined()
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })

  test('answers a hook while its conversation note waits for another writer, then keeps the note after the writer finishes', async () => {
    await start()
    const lock = path.join(home, 'conversations.json.lock')
    writeFileSync(lock, JSON.stringify({ pid: process.pid, holder: 'a'.repeat(16) }))
    const wait = vi.spyOn(Atomics, 'wait').mockImplementation(() => {
      throw new Error('a hook must not block the connector')
    })
    const session = { harness: 'codex', id: 'waiting-for-note' }
    try {
      expect(await local('/session', { method: 'POST', body: { harness: session.harness, session: session.id, folder: home } })).toMatchObject({ ok: true })
      expect(wait).not.toHaveBeenCalled()
      expect(conversationFolder(session)).toBeUndefined()
    } finally {
      rmSync(lock, { force: true })
      wait.mockRestore()
    }
    await until(() => conversationFolder(session) === home)
  })

  test('writes nothing for the hooks of a conversation noted in the same folder within the hour, and notes its time again once the note is an hour old', async () => {
    await start()
    const file = path.join(home, 'conversations.json')
    const report = () => local('/session', { method: 'POST', body: { harness: 'codex', session: 'thread-busy', folder: home } })
    await report()
    const noted = readFileSync(file, 'utf8')
    const written = fs.statSync(file).ino
    for (let n = 0; n < 50; n++) await report()
    expect(readFileSync(file, 'utf8')).toBe(noted)
    expect(fs.statSync(file).ino).toBe(written)
    expect(existsSync(`${file}.lock`)).toBe(false)
    // The same note an hour old, as it is once the conversation has been at work for an hour
    const hourAgo = Date.now() - 60 * 60_000
    writeFileSync(file, JSON.stringify({ 'codex:thread-busy': { ...JSON.parse(noted)['codex:thread-busy'], at: hourAgo } }))
    await report()
    await until(() => JSON.parse(readFileSync(file, 'utf8'))['codex:thread-busy'].at > hourAgo)
    expect(conversationFolder({ harness: 'codex', id: 'thread-busy' })).toBe(home)
  })

  test('what the connector before it wrote down of the turns it cut off is kept until each conversation has been told, however often the connector is started again', async () => {
    const noted = () => JSON.parse(readFileSync(path.join(home, 'cut-off.json'), 'utf8'))
    await start('socket', {}, (home) => writeFileSync(path.join(home, 'cut-off.json'), JSON.stringify(['pi:conversation-1'])))
    expect(noted()).toEqual(['pi:conversation-1'])
    // Stopped before that conversation was reopened again, it is still owed the note
    await stop?.()
    stop = null
    expect(noted()).toEqual(['pi:conversation-1'])
  })

  test('the note of It’s Claude Code runs is kept small without a run of It’s ever ceasing to be one, and a conversation that may still run is kept whole', async () => {
    const { trimClaudeRuns } = await import('./src/connector')
    const runs = new Map<string, [number, number | null][]>([['a', Array.from({ length: 23 }, (_, n) => [n * 10, n * 10 + 5] as [number, number | null])]])
    trimClaudeRuns(runs, 20, 2)
    // Twenty left, the oldest kept as one that covers what they covered
    expect(runs.get('a')).toHaveLength(20)
    expect(runs.get('a')![0]).toEqual([0, 35])
    // Past the most conversations, one that has ended leaves its last end for every conversation; one still running stays
    runs.set('b', [[300, null]])
    runs.set('c', [[400, 405]])
    trimClaudeRuns(runs, 20, 2)
    expect([...runs.keys()].sort()).toEqual(['*', 'b', 'c'])
    expect(runs.get('*')).toEqual([[0, 225]])
    runs.set('d', [[500, null]])
    trimClaudeRuns(runs, 20, 2)
    expect(runs.has('b') && runs.has('d')).toBe(true)
    expect(runs.get('*')).toEqual([[0, 405]])
  })

  test('a Claude Code run the connector before it noted the beginning of, and not the run itself, is taken to have ended once it starts; one that note of runs names is not, until it is made sure of', async () => {
    const ID = '11111111-2222-4333-8444-555555555555'
    const HELD = '66666666-7777-4888-8999-000000000000'
    const noted = () => JSON.parse(readFileSync(path.join(home, 'claude-runs.json'), 'utf8'))
    await start('socket', {}, (home) => {
      writeFileSync(
        path.join(home, 'claude-runs.json'),
        JSON.stringify({
          [ID]: [
            [1000, 2000],
            [3000, null],
          ],
          [HELD]: [[4000, null]],
        }),
      )
      // A run of the other that the system cannot be asked about: it stays held, and so does its open run
      writeFileSync(
        path.join(home, 'runs.json'),
        JSON.stringify({ [`claude-code:${HELD}`]: { pid: 2 ** 22 - 7, since: 'not a start this system gives', unsure: true } }),
      )
    })
    await until(() => noted()[ID][1][1] !== null)
    expect(noted()[ID][0]).toEqual([1000, 2000])
    expect(noted()[ID][1][1]).toBeGreaterThan(3000)
    expect(noted()[HELD]).toEqual([[4000, null]])
  })

  test('with reopening switched on, a closed conversation is reopened with the click itself, and Codex’s queue is never used for it', async () => {
    await start()
    stand.closed.add('thread-1')
    stand.watching.get('machines:me')!({ wanted: ['codex'], wakes: [{ harness: 'codex', since: Date.now() - 60_000 }] })
    offered(click(1))
    // It goes the way of every other app's: claimed, and the conversation's own command run in its
    // folder. This machine was never told that conversation's folder, which is said in words and stops there.
    await until(() => stand.calls.some((c) => c.name === 'machines:wakeFailed'))
    expect(stand.calls.find((c) => c.name === 'machines:wakeFailed')!.args).toMatchObject({
      for: { harness: 'codex', id: 'thread-1' },
      why: 'the folder its conversation was held in is not known on this machine, or is gone',
    })
    expect(stand.codex).toEqual([])
    expect(said.some((line) => line.includes('was not taken by the reopening of its conversation'))).toBe(true)
    // Counted with the word for why, and nothing of the words themselves
    await until(() => stand.recorded.some((r) => r.name === 'agent.woken'))
    expect(stand.recorded.find((r) => r.name === 'agent.woken')!.properties).toEqual({ result: 'declined', agent: 'codex', why: 'no_folder' })
  })

  /** A connector that reopens conversations of `harness`, with what is noted of the conversation `id` written in its folder before it starts. */
  const reopensFor = async (harness: string, id: string, note: Record<string, unknown> | null, heard = false, addonsHeardMs = 0) => {
    await start('socket', { wanted: [harness], found: [...CONNECTED, { id: harness, version: '2.1.300', addon: 'connected' }], addonsHeardMs }, (home) => {
      if (note)
        writeFileSync(
          path.join(home, 'conversations.json'),
          JSON.stringify({ [`${harness}:${id}`]: { cwd: path.join(home, 'gone'), at: Date.now(), ...note } }),
        )
      if (heard) writeFileSync(path.join(home, 'heard.json'), JSON.stringify({ [`${harness}:${id}`]: 1 }))
    })
    stand.watching.get('machines:me')!({ wanted: [harness], wakes: [{ harness, since: Date.now() - 60_000 }] })
  }
  const failures = () => stand.calls.filter((c) => c.name === 'machines:wakeFailed')
  const GONE = 'the folder its conversation was held in is not known on this machine, or is gone'
  const CLAUDE_ID = '11111111-2222-4333-8444-555555555555'

  const holds = () => stand.calls.filter((c) => c.name === 'delivery:holdBack')
  const heldIds = () => holds().flatMap((c) => c.args.ids as string[])
  const blocked = (n: number, more: Record<string, unknown> = {}) => ({ ...click(n), session: { harness: 'claude-code', id: CLAUDE_ID }, ...more })

  test('a Claude Code conversation that published its page without It’s add-on, and has not been heard from since, is never reopened, and why is kept with each click for its page, said once', async () => {
    await reopensFor('claude-code', CLAUDE_ID, { addon: false })
    offered(blocked(1))
    await until(() => holds().length > 0)
    expect(holds()[0]!.args).toEqual({ ids: ['click-1'], why: OPEN_WITHOUT_ADDON })
    expect(OPEN_WITHOUT_ADDON).toContain('type /reload-plugins in it')
    expect(OPEN_WITHOUT_ADDON.length).toBeLessThanOrEqual(300)
    await until(() => said.some((line) => line.includes('is open without It’s add-on, so it is not reopened')))
    // Looked at again pass after pass, the click is still not reopened for, and It is not told again
    await new Promise((r) => setTimeout(r, 2500))
    expect(holds()).toHaveLength(1)
    expect(stand.calls.some((c) => c.name === 'machines:runBegan')).toBe(false)
    expect(failures()).toEqual([])
    expect(said.some((line) => line.includes('the reopening of its conversation'))).toBe(false)
    // Nothing was tried, so no waking is counted
    expect(stand.recorded.some((r) => r.name === 'agent.woken')).toBe(false)
    // Offered again with that kept, it is not told again; a later click is told of in its turn
    offered(blocked(1, { heldBack: OPEN_WITHOUT_ADDON }), blocked(2))
    await until(() => holds().length > 1)
    expect(holds()[1]!.args).toEqual({ ids: ['click-2'], why: OPEN_WITHOUT_ADDON })
    offered(blocked(1, { heldBack: OPEN_WITHOUT_ADDON }), blocked(2, { heldBack: OPEN_WITHOUT_ADDON }))
    await new Promise((r) => setTimeout(r, 2500))
    expect(holds()).toHaveLength(2)
  })

  test('where It could not be told why a click is held back, it is told again a while later, until it has it', async () => {
    let refused = 0
    stand.answer = (name) => {
      if (name === 'delivery:holdBack' && refused++ === 0) throw new Error('It did not answer in time, so whether that went through is not known.')
      return undefined
    }
    await reopensFor('claude-code', CLAUDE_ID, { addon: false })
    offered(blocked(1))
    await until(() => holds().length > 1, 10_000)
    expect(holds().map((c) => c.args)).toEqual([
      { ids: ['click-1'], why: OPEN_WITHOUT_ADDON },
      { ids: ['click-1'], why: OPEN_WITHOUT_ADDON },
    ])
    expect(said.some((line) => line.includes('could not tell It why a click waits'))).toBe(true)
    // Told once it was taken, and not again while it is being offered
    await new Promise((r) => setTimeout(r, 4500))
    expect(holds()).toHaveLength(2)
    expect(stand.calls.some((c) => c.name === 'machines:runBegan')).toBe(false)
  })

  test('an It that does not keep why a click is held back is told it as why its conversation could not be woken, once for each click', async () => {
    // It names none of the later forms of a call at its door, as an It of an earlier build does
    stand.takes = false
    await reopensFor('claude-code', CLAUDE_ID, { addon: false })
    offered(blocked(1))
    await until(() => failures().length > 0)
    expect(failures()[0]!.args).toEqual({ for: { harness: 'claude-code', id: CLAUDE_ID }, why: OPEN_WITHOUT_ADDON })
    offered(blocked(1), blocked(2))
    await until(() => failures().length > 1)
    await new Promise((r) => setTimeout(r, 2500))
    // Never asked what it does not take, and told once for each click
    expect(holds()).toEqual([])
    expect(failures()).toHaveLength(2)
  })

  test('for a while after It has not said at its door whether it keeps why a click is held back, nothing is told either way, and the click is still not reopened', async () => {
    // The door cannot be asked
    stand.takes = undefined
    await reopensFor('claude-code', CLAUDE_ID, { addon: false })
    offered(blocked(1))
    await new Promise((r) => setTimeout(r, 3000))
    expect(holds()).toEqual([])
    expect(failures()).toEqual([])
    expect(stand.calls.some((c) => c.name === 'machines:runBegan')).toBe(false)
  })

  test('where It’s door stays shut past the wait, each held-back click is told once the way every It takes, and the way It keeps once the door says it takes that', async () => {
    // Only the minute's own asking is faked, so that it can be brought on; everything else runs as it does
    standIn()
    stand.takes = undefined
    await reopensFor('claude-code', CLAUDE_ID, { addon: false })
    offered(blocked(1), blocked(2))
    await new Promise((r) => setTimeout(r, 1500))
    expect(failures()).toEqual([])
    // Two minutes on, the door still shut
    const later = Date.now() + 121_000
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => later + (performance.now() % 1000))
    try {
      offered(blocked(1), blocked(2))
      await until(() => failures().length > 0)
      // One word for the conversation's two clicks, which is all an It of any build keeps of it, and none again
      for (let n = 0; n < 3; n++) {
        await new Promise((r) => setTimeout(r, 500))
        offered(blocked(1), blocked(2))
      }
      await new Promise((r) => setTimeout(r, 1000))
      expect(failures().map((c) => c.args)).toEqual([{ for: { harness: 'claude-code', id: CLAUDE_ID }, why: OPEN_WITHOUT_ADDON }])
      expect(holds()).toEqual([])
      expect(said.some((line) => line.includes('could not ask It at its door'))).toBe(true)
      // The door opens, and says It keeps a reason with a click: each is told that way, once
      stand.takes = true
      await vi.advanceTimersByTimeAsync(60_000)
      offered(blocked(1), blocked(2))
      await until(() => heldIds().length >= 2)
      expect(holds().map((c) => c.args)).toEqual([{ ids: ['click-1', 'click-2'], why: OPEN_WITHOUT_ADDON }])
      offered(blocked(1, { heldBack: OPEN_WITHOUT_ADDON }), blocked(2, { heldBack: OPEN_WITHOUT_ADDON }))
      await new Promise((r) => setTimeout(r, 1500))
      expect(holds()).toHaveLength(1)
      expect(failures()).toHaveLength(1)
      expect(stand.calls.some((c) => c.name === 'machines:runBegan')).toBe(false)
    } finally {
      clock.mockRestore()
    }
  })

  test('a click that goes off the page of the inbox and comes round again keeps its wait before It is asked again', async () => {
    const asked: number[] = []
    stand.answer = (name) => {
      if (name !== 'delivery:holdBack') return undefined
      asked.push(performance.now())
      throw new Error('It did not answer in time, so whether that went through is not known.')
    }
    await reopensFor('claude-code', CLAUDE_ID, { addon: false })
    offered(blocked(1))
    await until(() => asked.length > 0)
    // The inbox pages on to other conversations and back, twice, within the wait
    offered()
    offered(blocked(1))
    await new Promise((r) => setTimeout(r, 300))
    offered()
    offered(blocked(1))
    await new Promise((r) => setTimeout(r, 800))
    expect(asked).toHaveLength(1)
    await until(() => asked.length > 1, 8000)
    expect(asked[1]! - asked[0]!).toBeGreaterThanOrEqual(1900)
  })

  test('an It of an earlier build is told once for each click, also where the inbox pages away from the click and back', async () => {
    stand.takes = false
    await reopensFor('claude-code', CLAUDE_ID, { addon: false })
    offered(blocked(1))
    await until(() => failures().length > 0)
    for (let n = 0; n < 3; n++) {
      offered()
      await new Promise((r) => setTimeout(r, 200))
      offered(blocked(1))
      await new Promise((r) => setTimeout(r, 800))
    }
    expect(failures()).toHaveLength(1)
    expect(holds()).toEqual([])
  })

  test('a click made long before It received it, as in a browser that could not reach It for a week, is noted for as long as It keeps it, and told of once', async () => {
    const DAY = 86_400_000
    stand.takes = false
    await reopensFor('claude-code', CLAUDE_ID, { addon: false })
    // Auto-wake has been on for two months, and the click was made 29 days ago and received just now
    stand.watching.get('machines:me')!({ wanted: ['claude-code'], wakes: [{ harness: 'claude-code', since: Date.now() - 60 * DAY }] })
    const old = blocked(1, { at: Date.now() - 29 * DAY })
    offered(old)
    await until(() => failures().length > 0)
    // Three days on, It still keeps the click, which it counts from receiving it, and so does this machine's note of it
    const later = Date.now() + 3 * DAY
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => later + (performance.now() % 1))
    try {
      offered(old)
      await new Promise((r) => setTimeout(r, 1500))
      offered(old)
      await new Promise((r) => setTimeout(r, 1500))
      expect(failures()).toHaveLength(1)
    } finally {
      clock.mockRestore()
    }
  })

  test('six hundred held-back clicks are each told of once, fifty at most to a call, and none again while they wait', async () => {
    await reopensFor('claude-code', CLAUDE_ID, { addon: false })
    const many = Array.from({ length: 600 }, (_, i) => blocked(i + 1))
    offered(...many)
    await until(() => heldIds().length >= 600, 20_000)
    expect(new Set(heldIds()).size).toBe(600)
    expect(holds().every((c) => c.args.ids.length <= 50 && c.args.why === OPEN_WITHOUT_ADDON)).toBe(true)
    await new Promise((r) => setTimeout(r, 3000))
    expect(heldIds()).toHaveLength(600)
    // Offered a page at a time, as It offers them, with what It keeps of each: nothing is told again
    for (let i = 0; i < 600; i += 100) offered(...many.slice(i, i + 100).map((c) => ({ ...c, heldBack: OPEN_WITHOUT_ADDON })))
    offered(...many.map((c) => ({ ...c, heldBack: OPEN_WITHOUT_ADDON })))
    await new Promise((r) => setTimeout(r, 2500))
    expect(heldIds()).toHaveLength(600)
    expect(stand.calls.some((c) => c.name === 'machines:runBegan')).toBe(false)
  })

  test('started again, the connector knows from what It keeps with the click that its page has been told, and tells it nothing again', async () => {
    await reopensFor('claude-code', CLAUDE_ID, { addon: false })
    offered(blocked(1))
    await until(() => holds().length > 0)
    const before = home
    await stop?.()
    stop = null
    stand.calls.length = 0
    stand.watching.clear()
    await start('socket', { wanted: ['claude-code'], found: [...CONNECTED, { id: 'claude-code', version: '2.1.300', addon: 'connected' }] }, () => {}, before)
    stand.watching.get('machines:me')!({ wanted: ['claude-code'], wakes: [{ harness: 'claude-code', since: Date.now() - 60_000 }] })
    offered(blocked(1, { heldBack: OPEN_WITHOUT_ADDON }))
    await new Promise((r) => setTimeout(r, 3000))
    expect(holds()).toEqual([])
    expect(failures()).toEqual([])
    expect(stand.calls.some((c) => c.name === 'machines:runBegan')).toBe(false)
  })

  test('a click whose conversation is no longer kept from reopening has why it was taken off its page, and is reopened', async () => {
    await reopensFor('claude-code', CLAUDE_ID, { addon: false }, true)
    offered(blocked(1, { heldBack: OPEN_WITHOUT_ADDON }))
    await until(() => holds().length > 0)
    expect(holds()[0]!.args).toEqual({ ids: ['click-1'], why: null })
    await until(() => failures().length > 0)
    expect(failures()[0]!.args.why).toBe(GONE)
  })

  test.each([
    ['its add-on heard from since', { addon: false }, true],
    ['a note that it published with its add-on', {}, false],
    ['no note of it', null, false],
  ] as const)('a closed Claude Code conversation with %s is reopened as before, and why it could not be is said without the advice', async (_, note, heard) => {
    await reopensFor('claude-code', CLAUDE_ID, note, heard)
    offered({ ...click(1), session: { harness: 'claude-code', id: CLAUDE_ID } })
    await until(() => failures().length > 0)
    expect(failures()[0]!.args).toEqual({ for: { harness: 'claude-code', id: CLAUDE_ID }, why: GONE })
    expect(said.some((line) => line.includes('was not taken by the reopening of its conversation'))).toBe(true)
    await until(() => stand.recorded.some((r) => r.name === 'agent.woken'))
    expect(stand.recorded.find((r) => r.name === 'agent.woken')!.properties).toEqual({ result: 'declined', agent: 'claude-code', why: 'no_folder' })
  })

  describe('a click that waited while It was stopped, for a conversation that may be open', () => {
    const ask = (harness: string, id: string) =>
      local<{ clicks: { id: string }[] }>(`/clicks?harness=${harness}&session=${encodeURIComponent(id)}`, { method: 'POST', body: {} })
    const reopenings = () => failures().length + stand.calls.filter((c) => c.name === 'machines:runBegan').length

    test.each([
      ['claude-code', CLAUDE_ID],
      ['pi', 'conversation-1'],
      ['opencode', 'conversation-1'],
      ['hermes', 'conversation-1'],
    ])(
      'is given to the open %s conversation whose add-on finds the connector a few seconds after it starts, and that conversation is not reopened beside it',
      async (harness, id) => {
        await reopensFor(harness, id, null, false, ADDONS_HEARD_MS)
        offered({ ...click(1), session: { harness, id } })
        // An add-on reads the connector's note again every three seconds while no connector answers it, and asks every second
        await pause(3500)
        expect(reopenings()).toBe(0)
        await ask(harness, id)
        await until(async () => ((await ask(harness, id))?.clicks ?? []).some((c) => c.id === 'click-1'))
        await pause(500)
        expect(reopenings()).toBe(0)
      },
      20_000,
    )

    test('is reopened for once the add-ons have had their time, where its conversation is closed, and a click that comes after that is reopened for at once', async () => {
      await reopensFor('claude-code', CLAUDE_ID, null, false, ADDONS_HEARD_MS)
      offered({ ...click(1), session: { harness: 'claude-code', id: CLAUDE_ID } })
      await pause(1000)
      expect(reopenings()).toBe(0)
      const real = performance.now.bind(performance)
      const later = vi.spyOn(performance, 'now').mockImplementation(() => real() + ADDONS_HEARD_MS)
      try {
        await until(() => failures().length > 0, 3000)
        expect(failures()[0]!.args).toEqual({ for: { harness: 'claude-code', id: CLAUDE_ID }, why: GONE })
        // Long after the connector started, nothing waits for an add-on that is silent: the click is reopened for after the usual moment
        const asked = real()
        offered({ ...click(2), session: { harness: 'claude-code', id: '22222222-2222-4333-8444-555555555555' } })
        await until(() => failures().length > 1, ADDONS_HEARD_MS)
        // Well within the seven seconds a second wait would take, with room for a slow machine
        expect(real() - asked).toBeLessThan(ADDONS_HEARD_MS / 2)
      } finally {
        later.mockRestore()
      }
    })

    test('for Codex is reopened for at once, since Codex says by its own lock whether a conversation is open', async () => {
      await reopensFor('codex', 'thread-1', null, false, ADDONS_HEARD_MS)
      stand.closed.add('thread-1')
      offered(click(1))
      await until(() => failures().length > 0, 3000)
      expect(failures()[0]!.args).toEqual({ for: { harness: 'codex', id: 'thread-1' }, why: GONE })
    })
  })

  test('a Pi conversation that published its page without It’s add-on, and has not been heard from since, is never reopened, and its page says to type /reload in it', async () => {
    await reopensFor('pi', 'conversation-1', { addon: false })
    offered({ ...click(1), session: { harness: 'pi', id: 'conversation-1' } })
    await until(() => holds().length > 0)
    expect(holds()[0]!.args).toEqual({ ids: ['click-1'], why: PI_OPEN_WITHOUT_ADDON })
    expect(PI_OPEN_WITHOUT_ADDON).toContain('type /reload in it')
    expect(PI_OPEN_WITHOUT_ADDON).not.toContain('/reload-plugins')
    expect(PI_OPEN_WITHOUT_ADDON.length).toBeLessThanOrEqual(300)
    await until(() => said.some((line) => line.includes('is open without It’s add-on, so it is not reopened; its page says to type /reload in it')))
    await new Promise((r) => setTimeout(r, 2500))
    expect(holds()).toHaveLength(1)
    expect(stand.calls.some((c) => c.name === 'machines:runBegan')).toBe(false)
    expect(failures()).toEqual([])
  })

  const piNote = () => JSON.parse(readFileSync(path.join(home, 'conversations.json'), 'utf8'))
  const piHeard = (session: string, was?: string) => local('/session', { method: 'POST', body: { harness: 'pi', session, ...(was ? { was } : {}) } })
  const piClick = (n: number, id = 'conversation-1') => ({ ...click(n), session: { harness: 'pi', id } })

  test('a Pi conversation whose add-on is heard from after it published without it has the note taken away on the disk, and is reopened as before, also after the connector starts again', async () => {
    await reopensFor('pi', 'conversation-1', { addon: false, at: Date.now() - 60_000 })
    expect(await piHeard('conversation-1')).toEqual({ ok: true })
    await until(() => piNote()['pi:conversation-1'].addon === undefined)
    // Started again, with nothing heard since: what is on the disk is all it goes by
    const folder = home
    await stop!()
    stop = null
    await start('socket', { wanted: ['pi'], found: [...CONNECTED, { id: 'pi', version: '2.1.300', addon: 'connected' }] }, () => {}, folder)
    stand.watching.get('machines:me')!({ wanted: ['pi'], wakes: [{ harness: 'pi', since: Date.now() - 60_000 }] })
    offered(piClick(1))
    await until(() => failures().length > 0)
    expect(failures()[0]!.args).toEqual({ for: { harness: 'pi', id: 'conversation-1' }, why: GONE })
    expect(holds()).toEqual([])
  })

  test('a Pi conversation that publishes without It’s add-on after its add-on was heard from, as where the add-on was switched off and Pi reloaded, is held back all the same', async () => {
    await reopensFor('pi', 'conversation-1', null)
    expect(await piHeard('conversation-1')).toEqual({ ok: true })
    // A page published a moment later without the add-on, which no longer asks
    await new Promise((r) => setTimeout(r, 50))
    writeFileSync(
      path.join(home, 'conversations.json'),
      JSON.stringify({ 'pi:conversation-1': { cwd: path.join(home, 'gone'), at: Date.now(), addon: false } }),
    )
    await new Promise((r) => setTimeout(r, 5500))
    offered(piClick(1))
    await until(() => holds().length > 0)
    expect(holds()[0]!.args).toEqual({ ids: ['click-1'], why: PI_OPEN_WITHOUT_ADDON })
    expect(stand.calls.some((c) => c.name === 'machines:runBegan')).toBe(false)
  })

  test('a Pi conversation that published without It’s add-on between two words from its add-on a moment apart has the note taken away at the second', async () => {
    await reopensFor('pi', 'conversation-1', null)
    expect(await piHeard('conversation-1')).toEqual({ ok: true })
    await new Promise((r) => setTimeout(r, 50))
    writeFileSync(
      path.join(home, 'conversations.json'),
      JSON.stringify({ 'pi:conversation-1': { cwd: path.join(home, 'gone'), at: Date.now(), addon: false } }),
    )
    await new Promise((r) => setTimeout(r, 50))
    expect(await piHeard('conversation-1')).toEqual({ ok: true })
    await until(() => piNote()['pi:conversation-1'].addon === undefined)
  })

  test('a word from a Pi conversation’s add-on that comes while its note is waiting for the lock to be taken away is not passed over', async () => {
    await reopensFor('pi', 'conversation-1', { addon: false, at: Date.now() - 60_000 })
    const release = claimLock(`${path.join(home, 'conversations.json')}.lock`, 10_000, 'abcdef0123456789')!
    expect(await piHeard('conversation-1')).toEqual({ ok: true })
    await new Promise((r) => setTimeout(r, 100))
    // A page published without the add-on meanwhile, and then the add-on heard from again
    writeFileSync(
      path.join(home, 'conversations.json'),
      JSON.stringify({ 'pi:conversation-1': { cwd: path.join(home, 'gone'), at: Date.now(), addon: false } }),
    )
    await new Promise((r) => setTimeout(r, 20))
    expect(await piHeard('conversation-1')).toEqual({ ok: true })
    release()
    await until(() => piNote()['pi:conversation-1'].addon === undefined)
  })

  test('the note that a Pi conversation published without It’s add-on is taken away for the id it carried on from too, once its add-on is heard from under the new one', async () => {
    await reopensFor('pi', 'conversation-old', { addon: false, at: Date.now() - 60_000 })
    expect(await piHeard('conversation-new', 'conversation-old')).toEqual({ ok: true })
    await until(() => piNote()['pi:conversation-old'].addon === undefined)
  })

  test('the reason a Pi conversation could not be reopened is followed by the advice to type /reload, cut to fit', () => {
    const said = notLoadedToo(`Pi exited with 1, and its last words were: ${'x'.repeat(400)}`, 'pi')
    expect(said.length).toBeLessThanOrEqual(300)
    expect(said.endsWith(PI_NOT_LOADED)).toBe(true)
    expect(PI_NOT_LOADED).toContain('type /reload in it')
    expect(PI_NOT_LOADED).not.toContain('/reload-plugins')
  })

  test('an OpenCode whose log says it refused to load It’s add-on is not called connected, and none of its conversations is reopened until its add-on is heard from', async () => {
    const data = mkdtempSync(path.join(os.tmpdir(), 'it-opencode-data-'))
    made.push(data)
    const had = process.env.XDG_DATA_HOME
    process.env.XDG_DATA_HOME = data
    try {
      await reopensFor('opencode', 'conversation-1', { addon: false })
      // What It put into OpenCode, and the line OpenCode 2.x writes as it refuses it
      const config = path.join(home, 'opencode-config')
      mkdirSync(path.join(config, 'plugins'), { recursive: true })
      const plugin = path.join(config, 'plugins', 'it-bridge.js')
      writeFileSync(plugin, '// the add-on')
      mkdirSync(path.join(home, 'addons'), { recursive: true })
      writeFileSync(
        path.join(home, 'addons', 'opencode.json'),
        JSON.stringify({ installs: [{ version: ADDONS.opencode!.version, at: Date.now(), dir: config }] }),
      )
      mkdirSync(path.join(data, 'opencode', 'log'), { recursive: true })
      const base = Date.now()
      const refusal = (at: number) =>
        `timestamp=${new Date(at).toISOString()} level=WARN run=9f604eaf message="failed to load plugin" target=${plugin} cause="Cause([Fail(PluginModule.LoadError: Plugin must export a default definition with an id and an effect or setup function.)])"\n`
      // An earlier refusal in another of OpenCode's logs, and the latest in its own
      writeFileSync(path.join(data, 'opencode', 'log', 'earlier.log'), refusal(base + 500))
      writeFileSync(path.join(data, 'opencode', 'log', 'opencode.log'), refusal(base + 1000))
      const opencode = async () => (await local<{ addons: Record<string, { state: string; detail: string }> }>('/health'))?.addons.opencode
      await until(async () => (await opencode())?.state === 'incompatible', 10_000)
      expect((await opencode())?.detail).toMatch(/^OpenCode refused to load It’s add-on/)
      expect(said).toContain('OpenCode refused to load It’s add-on, as its log says; its clicks wait, and its conversations are not reopened')
      // A click for a conversation that may be open in it waits, and nothing is reopened for it
      offered({ ...click(1), session: { harness: 'opencode', id: 'conversation-1' } })
      await new Promise((r) => setTimeout(r, 2500))
      expect(failures()).toEqual([])
      expect(stand.calls.some((c) => c.name === 'machines:runBegan')).toBe(false)
      // An add-on that began between the two refusals is heard from: the later one still stands
      const report = (instance: string, since: number) =>
        local('/addon', {
          method: 'POST',
          body: { harness: 'opencode', instance, addon: { api: 1, version: ADDONS.opencode!.build, delivery: true, idle: false, since } },
        })
      await report('between', base + 700)
      expect((await opencode())?.state).toBe('incompatible')
      // OpenCode writes on, until the refusal is past the part of its log that is read: It's file is as it was, so the refusal
      // stands, and the earlier one still read does not take its place
      writeFileSync(path.join(data, 'opencode', 'log', 'opencode.log'), 'timestamp=2026-11-11T00:00:00.000Z level=INFO message="something else"\n')
      await new Promise((r) => setTimeout(r, 5500))
      expect((await opencode())?.state).toBe('incompatible')
      expect(failures()).toEqual([])
      // An add-on that began after the refusal is heard from: OpenCode loaded it after all, and the click is the add-on's
      await report('loaded', base + 2000)
      expect((await opencode())?.state).toBe('active')
    } finally {
      if (had === undefined) delete process.env.XDG_DATA_HOME
      else process.env.XDG_DATA_HOME = had
    }
  })

  test.each(['opencode', 'hermes'])('a conversation of %s is reopened as before, whatever is noted of It’s add-on in it', async (harness) => {
    await reopensFor(harness, 'conversation-1', { addon: false })
    offered({ ...click(1), session: { harness, id: 'conversation-1' } })
    await until(() => failures().length > 0)
    expect(failures()[0]!.args).toEqual({ for: { harness, id: 'conversation-1' }, why: GONE })
    expect(said.some((line) => line.includes('was not taken by the reopening of its conversation'))).toBe(true)
  })

  test('a reason too long to fit beside the advice to load the add-on is cut short, so that the advice is never what the backend cuts off', () => {
    const said = notLoadedToo(`Claude Code exited with 1, and its last words were: ${'x'.repeat(400)}`)
    expect(said.length).toBeLessThanOrEqual(300)
    expect(said.endsWith(NOT_LOADED)).toBe(true)
    expect(said).toMatch(/^Claude Code exited with 1, and its last words were: x+…\. /)
    expect(notLoadedToo('it is being reopened already')).toBe(`it is being reopened already. ${NOT_LOADED}`)
  })

  /** A click on the page of the conversation thread-1, made a moment after click(n) would be. */
  const onFirst = (n: number) => ({ ...click(n), session: { harness: 'codex', id: 'thread-1' } })
  /**
   * Codex's own command, as a program of its own: it keeps what it was given, holds its
   * conversation while it runs, as Codex's writer lock says of a run that It started, and ends
   * when the test lets it go, having let go of the conversation a moment before.
   */
  const holdingCodex = () => {
    const bin = mkdtempSync(path.join(os.tmpdir(), 'it-codex-bin-'))
    writeFileSync(
      path.join(bin, 'codex'),
      `#!/bin/sh\nn=$(ls ${bin} | grep -c given)\ncat > ${bin}/given-$n\ntouch ${bin}/holding-thread-1\nwhile [ ! -f ${bin}/go-$n ]; do sleep 0.05; done\nrm -f ${bin}/holding-thread-1\n`,
      { mode: 0o755 },
    )
    process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`
    made.push(bin)
    stand.holding = bin
    return bin
  }
  const given = (bin: string, n: number) => {
    const file = path.join(bin, `given-${n}`)
    return existsSync(file) ? readFileSync(file, 'utf8') : ''
  }

  test.skipIf(process.platform === 'win32')(
    'clicks made while It’s own reopened run of a Codex conversation is finishing are never put in Codex’s queue: the conversation is reopened for them the moment that run has gone, together and in order',
    async () => {
      const bin = holdingCodex()
      const folder = mkdtempSync(path.join(os.tmpdir(), 'it-held-'))
      made.push(folder)
      // The connector's pass of every second never comes in this test: what is done here is done without it
      standIn()
      await start('socket', {}, () => noteConversation({ harness: 'codex', id: 'thread-1' }, folder))
      // A look at who holds a conversation is good for a moment, as Codex's own is
      stand.lagging = true
      stand.closed.add('thread-1')
      stand.watching.get('machines:me')!({ wanted: ['codex'], wakes: [{ harness: 'codex', since: Date.now() - 60_000 }] })
      offered(onFirst(1))
      await until(() => existsSync(path.join(bin, 'holding-thread-1')) && given(bin, 0).length > 0)
      // The run's own hook says that its turn has begun, as Codex's does, and the turn runs for
      // longer than a look at who holds the conversation is good for
      const hook = (busy: boolean) => local('/session', { method: 'POST', body: { harness: 'codex', session: 'thread-1', busy } })
      await hook(true)
      await pause(1600)
      // Two more things are done on the page in the run's last seconds. Codex's lock says that a
      // Codex holds the conversation, and that Codex is It's own run: nothing goes into Codex's
      // queue, and nothing is kept for the turn's next hook ahead of what the run is doing
      offered(onFirst(2), onFirst(3))
      await pass(3)
      expect(stand.codex).toEqual([])
      expect(given(bin, 1)).toBe('')
      expect(stand.calls.filter((c) => c.name === 'delivery:claim').map((c) => c.args.ids)).toEqual([['click-1']])
      // The turn ends, and the run with it. Without a pass of the clock, and though the look taken
      // a moment ago while the run held the conversation is still what a look finds, it is
      // reopened for both at once, in the order they were made
      await hook(false)
      writeFileSync(path.join(bin, 'go-0'), '')
      await until(() => given(bin, 1).length > 0)
      const second = given(bin, 1)
      expect(second).not.toContain('[action click-1]')
      expect(second.indexOf('[action click-2]')).toBeGreaterThan(-1)
      expect(second.indexOf('[action click-3]')).toBeGreaterThan(second.indexOf('[action click-2]'))
      expect(stand.calls.filter((c) => c.name === 'machines:runBegan').map((c) => c.args.ids)).toEqual([['click-1'], ['click-2', 'click-3']])
      writeFileSync(path.join(bin, 'go-1'), '')
      await until(() => ['click-1', 'click-2', 'click-3'].every((id) => called('delivery:handedOff').includes(id)))
      expect(stand.codex).toEqual([])
    },
  )

  test.skipIf(process.platform === 'win32')(
    'a conversation that a run It started holds is neither put in Codex’s queue nor reopened beside that run, though this connector did not start it, and is reopened once it is free',
    async () => {
      const bin = holdingCodex()
      const folder = mkdtempSync(path.join(os.tmpdir(), 'it-held-'))
      made.push(folder)
      standIn()
      await start('socket', {}, () => noteConversation({ harness: 'codex', id: 'thread-1' }, folder))
      stand.closed.add('thread-1')
      // Held by a run of another It's on this machine, say: Codex would refuse a second writer
      writeFileSync(path.join(bin, 'holding-thread-1'), '')
      stand.watching.get('machines:me')!({ wanted: ['codex'], wakes: [{ harness: 'codex', since: Date.now() - 60_000 }] })
      offered(onFirst(1))
      await pass(3)
      expect(stand.codex).toEqual([])
      expect(stand.calls.filter((c) => c.name === 'delivery:claim' || c.name === 'machines:runBegan')).toEqual([])
      rmSync(path.join(bin, 'holding-thread-1'))
      await pass()
      await until(() => given(bin, 0).includes('[action click-1]'))
      expect(stand.codex).toEqual([])
    },
  )

  test.skipIf(process.platform === 'win32')(
    'a hand-over that hands nothing over is not followed at once by another: what kept the click back is asked about again at the next second, and not without pause',
    async () => {
      const bin = holdingCodex()
      const folder = mkdtempSync(path.join(os.tmpdir(), 'it-held-'))
      made.push(folder)
      standIn()
      await start('socket', {}, () => noteConversation({ harness: 'codex', id: 'thread-1' }, folder))
      stand.closed.add('thread-1')
      // Its hook was heard a moment ago, as a Codex that has just been closed says it was: a
      // reopening of it is got ready and then not started, and the click goes back to waiting
      await local('/session', { method: 'POST', body: { harness: 'codex', session: 'thread-1' } })
      stand.watching.get('machines:me')!({ wanted: ['codex'], wakes: [{ harness: 'codex', since: Date.now() - 60_000 }] })
      offered(onFirst(1))
      await until(() => called('delivery:release').includes('click-1'))
      await pause(500)
      expect(stand.calls.filter((c) => c.name === 'machines:runBegan')).toHaveLength(1)
      expect(given(bin, 0)).toBe('')
      // The next second's pass tries it again
      await pass()
      await until(() => stand.calls.filter((c) => c.name === 'machines:runBegan').length === 2)
    },
  )

  test.skipIf(process.platform === 'win32')(
    'It’s door answering just as a hand-over has handed nothing over does not bring on another hand-over before the next second',
    async () => {
      holdingCodex()
      const folder = mkdtempSync(path.join(os.tmpdir(), 'it-held-'))
      made.push(folder)
      standIn()
      // The door does not answer until the test lets it
      let open = () => {}
      stand.doorHeld = new Promise<void>((r) => {
        open = r
      })
      await start('socket', {}, () => noteConversation({ harness: 'codex', id: 'thread-1' }, folder))
      stand.closed.add('thread-1')
      await local('/session', { method: 'POST', body: { harness: 'codex', session: 'thread-1' } })
      stand.watching.get('machines:me')!({ wanted: ['codex'], wakes: [{ harness: 'codex', since: Date.now() - 60_000 }] })
      offered(onFirst(1))
      await until(() => called('delivery:release').includes('click-1'))
      // It answers now, as a slow door does
      open()
      await pause(500)
      expect(stand.calls.filter((c) => c.name === 'machines:runBegan')).toHaveLength(1)
      // The next second's pass tries it again
      await pass()
      await until(() => stand.calls.filter((c) => c.name === 'machines:runBegan').length === 2)
    },
  )

  test.skipIf(process.platform === 'win32')(
    'a reopening that fails after its own add-on was heard from counts as a try, says the app’s last line on the page alone, and is not tried without end',
    async () => {
      // Codex's own command, as a program of its own: it says that it began, waits to be let go, prints why it cannot go on, and fails
      const bin = mkdtempSync(path.join(os.tmpdir(), 'it-codex-bin-'))
      const folder = mkdtempSync(path.join(os.tmpdir(), 'it-held-'))
      made.push(bin, folder)
      writeFileSync(
        path.join(bin, 'codex'),
        `#!/bin/sh\ncat > /dev/null\nn=$(ls ${bin} | grep -c began)\ntouch ${bin}/began-$n\nwhile [ ! -f ${bin}/go-$n ]; do sleep 0.05; done\necho 'ERROR: Missing environment variable: \`KEY\`.' >&2\nexit 1\n`,
        { mode: 0o755 },
      )
      process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`
      await start('socket', {}, () => noteConversation({ harness: 'codex', id: 'thread-1' }, folder))
      stand.closed.add('thread-1')
      stand.watching.get('machines:me')!({ wanted: ['codex'], wakes: [{ harness: 'codex', since: Date.now() - 60_000 }] })
      const failures = () => stand.calls.filter((c) => c.name === 'machines:wakeFailed')
      const oneTry = async (n: number) => {
        offered(click(1))
        await until(() => existsSync(path.join(bin, `began-${n}`)))
        // The add-on inside the reopened app says its conversation is listening, as it does when any conversation begins
        await local('/session', { method: 'POST', body: { harness: 'codex', session: 'thread-1' } })
        writeFileSync(path.join(bin, `go-${n}`), '')
        await until(() => failures().length === n + 1)
        await settled()
      }
      await oneTry(0)
      expect(failures()[0]!.args).toEqual({
        for: { harness: 'codex', id: 'thread-1' },
        why: 'Codex exited with 1, and its last words were: ERROR: Missing environment variable: `KEY`.',
      })
      expect(said.some((line) => line.includes('(Codex exited with 1); try 1 of 4'))).toBe(true)
      // What the app printed is for the page, and is in no line of the log
      expect(said.join('\n')).not.toContain('Missing environment')
      // Nothing of it was forgotten because the app's own add-on had spoken: the next try is the second, after its pause
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(Date.now() + 11_000)
      await oneTry(1)
      expect(said.some((line) => line.includes('try 2 of 4'))).toBe(true)
      expect(said.filter((line) => line.includes('try 1 of 4'))).toHaveLength(1)
    },
  )

  test.skipIf(process.platform === 'win32')(
    'a reopening that fails because the app is signed out says so on the page in It’s own words, and the app’s words are in no line of the log',
    async () => {
      // Codex's own command, signed out: it reads what it was given, and fails as Codex does without its sign-in
      const bin = mkdtempSync(path.join(os.tmpdir(), 'it-codex-bin-'))
      const folder = mkdtempSync(path.join(os.tmpdir(), 'it-held-'))
      made.push(bin, folder)
      writeFileSync(
        path.join(bin, 'codex'),
        `#!/bin/sh\ncat > /dev/null\necho 'ERROR: unexpected status 401 Unauthorized: Missing bearer or basic authentication in header, cf-ray: 9a0b1c2d3e4f5a6b-IAD' >&2\nexit 1\n`,
        { mode: 0o755 },
      )
      process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`
      await start('socket', {}, () => noteConversation({ harness: 'codex', id: 'thread-1' }, folder))
      stand.closed.add('thread-1')
      stand.watching.get('machines:me')!({ wanted: ['codex'], wakes: [{ harness: 'codex', since: Date.now() - 60_000 }] })
      offered(click(1))
      const failures = () => stand.calls.filter((c) => c.name === 'machines:wakeFailed')
      await until(() => failures().length === 1)
      await settled()
      expect(failures()[0]!.args).toEqual({
        for: { harness: 'codex', id: 'thread-1' },
        why: 'Codex is signed out on this machine, so it could not run: open Codex and sign in',
      })
      expect(said.join('\n')).not.toMatch(/401 Unauthorized|Missing bearer|cf-ray/)
    },
  )

  test.skipIf(process.platform === 'win32')(
    'a conversation whose last reopened turn a person stopped is told so the next time it is reopened, also by a connector started after the stop',
    async () => {
      // Codex's own command, as a program of its own: it keeps what it was given, and ends well
      const bin = mkdtempSync(path.join(os.tmpdir(), 'it-codex-bin-'))
      const folder = mkdtempSync(path.join(os.tmpdir(), 'it-held-'))
      made.push(bin, folder)
      writeFileSync(path.join(bin, 'codex'), `#!/bin/sh\ncat > ${bin}/given-$(ls ${bin} | grep -c given)\nexit 0\n`, { mode: 0o755 })
      process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`
      // The connector before this one wrote down that the person had stopped thread-1's turn, and was then stopped itself
      await start('socket', {}, (home) => {
        noteConversation({ harness: 'codex', id: 'thread-1' }, folder)
        noteConversation({ harness: 'codex', id: 'thread-2' }, folder)
        writeFileSync(path.join(home, 'stopped.json'), JSON.stringify(['codex:thread-1']))
      })
      stand.closed.add('thread-1')
      stand.closed.add('thread-2')
      stand.watching.get('machines:me')!({ wanted: ['codex'], wakes: [{ harness: 'codex', since: Date.now() - 60_000 }] })
      offered(click(1))
      await until(() => existsSync(path.join(bin, 'given-0')) && readFileSync(path.join(bin, 'given-0'), 'utf8').length > 0)
      const first = readFileSync(path.join(bin, 'given-0'), 'utf8')
      expect(first).toContain('[action click-1]')
      expect(first).toContain('The person stopped this conversation’s last turn')
      // Told once: the note is gone from the file, and a conversation nobody stopped is told nothing of the kind
      await until(() => !existsSync(path.join(home, 'stopped.json')))
      offered(click(2))
      await until(() => existsSync(path.join(bin, 'given-1')) && readFileSync(path.join(bin, 'given-1'), 'utf8').length > 0)
      expect(readFileSync(path.join(bin, 'given-1'), 'utf8')).not.toContain('The person stopped this conversation’s last turn')
    },
  )

  test('a conversation reopened for a click is ended when this machine’s hold on the click is lost, the click is not handed over from here, and the conversation is told the next time that its turn was cut off', async () => {
    const bin = mkdtempSync(path.join(os.tmpdir(), 'it-codex-bin-'))
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-held-'))
    made.push(bin, folder)
    // Codex's own command, which takes what it is given and then works for a long while
    writeFileSync(path.join(bin, 'codex'), `#!/bin/sh\nn=$(ls ${bin} | grep -c given)\ncat > ${bin}/given-$n\necho $$ > ${bin}/pid-$n\nexec sleep 120\n`, {
      mode: 0o755,
    })
    process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`
    await start('socket', {}, () => noteConversation({ harness: 'codex', id: 'thread-1' }, folder))
    // The backend says, each time it is asked to keep the hold up, that the click is held here no more, and that it is another's by now
    stand.answer = (name, args) => (name === 'delivery:renew' ? [] : name === 'delivery:lost' ? args.ids : undefined)
    stand.closed.add('thread-1')
    stand.watching.get('machines:me')!({ wanted: ['codex'], wakes: [{ harness: 'codex', since: Date.now() - 60_000 }] })
    offered(click(1))
    await until(() => existsSync(path.join(bin, 'pid-0')) && readFileSync(path.join(bin, 'pid-0'), 'utf8').trim() !== '')
    const its = Number(readFileSync(path.join(bin, 'pid-0'), 'utf8'))
    const gone = () => {
      try {
        process.kill(its, 0)
        return false
      } catch {
        return true
      }
    }
    // At the next renewal the run is ended, and said to have been ended for that
    for (let n = 0; n < 400 && !gone(); n++) await new Promise((r) => setTimeout(r, 50))
    expect(gone()).toBe(true)
    await until(() => said.some((line) => line.includes('hold on what it was reopened for was lost')))
    await until(() => stand.calls.some((c) => c.name === 'machines:runEnded'))
    // It is not this machine's any more: not said to be handed over. Giving it back is asked, which It answers by doing nothing where the click is another's
    expect(called('delivery:handedOff')).toEqual([])
    await until(() => called('delivery:release').includes('click-1'))
    // The turn was cut off, and that is owed to the conversation: written down, and said when it is reopened for the same thing again
    expect(JSON.parse(readFileSync(path.join(home, 'cut-off.json'), 'utf8'))).toEqual(['codex:thread-1'])
    stand.answer = null
    offered()
    offered(click(1))
    await until(() => existsSync(path.join(bin, 'given-1')) && readFileSync(path.join(bin, 'given-1'), 'utf8').length > 0, 20_000)
    expect(readFileSync(path.join(bin, 'given-1'), 'utf8')).toContain('was cut off before it ended')
  }, 60_000)

  test('a click that its agent said was done, with `it ack`, while the conversation it was reopened for is still at work is not taken for a hold that was lost: the turn goes on', async () => {
    const bin = mkdtempSync(path.join(os.tmpdir(), 'it-codex-bin-'))
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-held-'))
    made.push(bin, folder)
    // Codex's own command, at work for longer than it takes the hold to be asked about
    writeFileSync(path.join(bin, 'codex'), `#!/bin/sh\ncat > ${bin}/given\necho $$ > ${bin}/pid\nsleep 13\necho done > ${bin}/finished\n`, { mode: 0o755 })
    process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`
    await start('socket', {}, () => noteConversation({ harness: 'codex', id: 'thread-1' }, folder))
    // As the backend answers once the click was handed over by the agent itself: held here no more, and nobody else's to deliver
    stand.answer = (name) => (name === 'delivery:renew' || name === 'delivery:lost' ? [] : undefined)
    stand.closed.add('thread-1')
    stand.watching.get('machines:me')!({ wanted: ['codex'], wakes: [{ harness: 'codex', since: Date.now() - 60_000 }] })
    offered(click(1))
    await until(() => existsSync(path.join(bin, 'finished')), 30_000)
    expect(called('delivery:lost')).toEqual(['click-1'])
    expect(said.filter((line) => line.includes('hold on what it was reopened for was lost'))).toEqual([])
    // Asked about once, and not kept up from then on: there is nothing of it left to keep
    expect(called('delivery:renew')).toEqual(['click-1'])
  }, 60_000)

  test('an answer about a hold that comes after its turn is over ends nothing of the turn that is running by then', async () => {
    const bin = mkdtempSync(path.join(os.tmpdir(), 'it-codex-bin-'))
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-held-'))
    made.push(bin, folder)
    // The first turn outlasts one asking about its hold and then ends; the second is at work for a long while
    writeFileSync(
      path.join(bin, 'codex'),
      `#!/bin/sh\nn=$(ls ${bin} | grep -c given)\ncat > ${bin}/given-$n\necho $$ > ${bin}/pid-$n\nif [ "$n" = 0 ]; then sleep 11; exit 0; fi\nexec sleep 120\n`,
      { mode: 0o755 },
    )
    process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`
    await start('socket', {}, () => noteConversation({ harness: 'codex', id: 'thread-1' }, folder))
    // The first asking about the hold is not answered until the test says so
    let answerLate: ((kept: string[]) => void) | null = null
    stand.answer = (name) => (name === 'delivery:renew' && !answerLate ? new Promise<string[]>((r) => (answerLate = r)) : undefined)
    stand.closed.add('thread-1')
    stand.watching.get('machines:me')!({ wanted: ['codex'], wakes: [{ harness: 'codex', since: Date.now() - 60_000 }] })
    offered(click(1))
    await until(() => answerLate !== null, 25_000)
    // The first turn ends by itself, and the conversation is reopened for something else
    await until(() => called('delivery:handedOff').includes('click-1'), 25_000)
    stand.answer = (name, args) => (name === 'delivery:lost' ? args.ids : undefined)
    offered({ ...click(2), session: click(1).session })
    await until(() => existsSync(path.join(bin, 'pid-1')) && readFileSync(path.join(bin, 'pid-1'), 'utf8').trim() !== '', 25_000)
    const second = Number(readFileSync(path.join(bin, 'pid-1'), 'utf8'))
    // Now the answer about the first turn's hold arrives: held no more, as it would be of a click that was handed over
    answerLate!([])
    await new Promise((r) => setTimeout(r, 1500))
    expect(() => process.kill(second, 0)).not.toThrow()
    expect(said.filter((line) => line.includes('hold on what it was reopened for was lost'))).toEqual([])
  }, 90_000)

  test('a connector that is stopping starts nothing that stood in line behind the turn it ends, and gives it back', async () => {
    const bin = mkdtempSync(path.join(os.tmpdir(), 'it-codex-bin-'))
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-held-'))
    made.push(bin, folder)
    writeFileSync(path.join(bin, 'codex'), `#!/bin/sh\nn=$(ls ${bin} | grep -c given)\ncat > ${bin}/given-$n\nexec sleep 120\n`, { mode: 0o755 })
    process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`
    await start('socket', {}, () => noteConversation({ harness: 'codex', id: 'thread-1' }, folder))
    stand.closed.add('thread-1')
    stand.watching.get('machines:me')!({ wanted: ['codex'], wakes: [{ harness: 'codex', since: Date.now() - 60_000 }] })
    offered(click(1))
    await until(() => existsSync(path.join(bin, 'given-0')) && readFileSync(path.join(bin, 'given-0'), 'utf8').length > 0)
    // Something else for the same conversation, done while it is at work: it stands in line behind the turn
    offered(click(1), { ...click(2), session: click(1).session })
    await new Promise((r) => setTimeout(r, 1500))
    await stop?.()
    stop = null
    // The turn that was running was ended and given back, and no second one was ever begun
    expect(existsSync(path.join(bin, 'given-1'))).toBe(false)
    expect(called('delivery:release')).toContain('click-1')
    expect(called('delivery:handedOff')).toEqual([])
    expect(JSON.parse(readFileSync(path.join(home, 'cut-off.json'), 'utf8'))).toEqual(['codex:thread-1'])
  }, 60_000)

  test('a conversation is not reopened where its run cannot be written down: the app is ended before it is given anything, and the page is told why', async () => {
    const bin = mkdtempSync(path.join(os.tmpdir(), 'it-codex-bin-'))
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-held-'))
    made.push(bin, folder)
    writeFileSync(path.join(bin, 'codex'), `#!/bin/sh\ncat > ${bin}/given\nexec sleep 120\n`, { mode: 0o755 })
    process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`
    await start('socket', {}, () => noteConversation({ harness: 'codex', id: 'thread-1' }, folder))
    // Where the note of runs is kept there is now a folder, so that no file can be given that name
    mkdirSync(path.join(home, 'runs.json', 'in-the-way'), { recursive: true })
    stand.closed.add('thread-1')
    stand.watching.get('machines:me')!({ wanted: ['codex'], wakes: [{ harness: 'codex', since: Date.now() - 60_000 }] })
    offered(click(1))
    await until(() => stand.calls.some((c) => c.name === 'machines:wakeFailed'), 25_000)
    expect(stand.calls.find((c) => c.name === 'machines:wakeFailed')!.args.why).toContain('could not be noted down')
    // It was given nothing: what it would have read is still unread, or it never got as far as reading
    expect(existsSync(path.join(bin, 'given')) ? readFileSync(path.join(bin, 'given'), 'utf8') : '').toBe('')
    expect(called('delivery:handedOff')).toEqual([])
  }, 60_000)

  test('a stop that It tells of is the stop of the run It names: one of the run before, heard late, does not end the run that has begun since', async () => {
    const bin = mkdtempSync(path.join(os.tmpdir(), 'it-codex-bin-'))
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-held-'))
    made.push(bin, folder)
    writeFileSync(path.join(bin, 'codex'), `#!/bin/sh\ncat > ${bin}/given\nexec sleep 120\n`, { mode: 0o755 })
    process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`
    await start('socket', {}, () => noteConversation({ harness: 'codex', id: 'thread-1' }, folder))
    stand.closed.add('thread-1')
    const me = (runs: unknown[]) => stand.watching.get('machines:me')!({ wanted: ['codex'], wakes: [{ harness: 'codex', since: Date.now() - 60_000 }], runs })
    me([])
    offered(click(1))
    await until(() => existsSync(path.join(bin, 'given')) && readFileSync(path.join(bin, 'given'), 'utf8').length > 0, 25_000)
    // It was told of the run by a name of its own
    const name = stand.calls.find((c) => c.name === 'machines:runBegan')!.args.run as string
    expect(name).toMatch(/^[0-9a-f-]{36}$/)
    const ended = () => stand.calls.filter((c) => c.name === 'machines:runEnded').map((c) => c.args.run)
    // What It says of a stopped run of another name, or of none, is not about this one
    me([{ harness: 'codex', sessionId: 'thread-1', stop: true, run: 'the-run-before' }])
    me([{ harness: 'codex', sessionId: 'thread-1', stop: true }])
    await new Promise((resolve) => setTimeout(resolve, 1500))
    expect(ended()).toEqual([])
    expect(said.some((line) => line.includes('was stopped by the person'))).toBe(false)
    // The stop of this very run ends it, and It is told that the run of that name is over
    me([{ harness: 'codex', sessionId: 'thread-1', stop: true, run: name }])
    await until(() => ended().length > 0, 25_000)
    expect(ended()).toEqual([name])
    await until(() => said.some((line) => line.includes('was stopped by the person')))
  }, 90_000)

  test.skipIf(process.platform === 'win32').each([false, true])(
    'a Stop whose notice cannot be saved keeps its evidence through a restart with run writes failing %s',
    async (failRun) => {
      const bin = mkdtempSync(path.join(os.tmpdir(), 'it-codex-bin-'))
      const folder = mkdtempSync(path.join(os.tmpdir(), 'it-held-'))
      made.push(bin, folder)
      const command = path.join(bin, 'codex')
      writeFileSync(command, `#!/bin/sh\ncat > ${bin}/given\nexec sleep 120\n`, { mode: 0o755 })
      process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`
      await start('socket', {}, () => noteConversation({ harness: 'codex', id: 'thread-1' }, folder))
      stand.closed.add('thread-1')
      const on = { wanted: ['codex'], wakes: [{ harness: 'codex', since: Date.now() - 60_000 }] }
      stand.watching.get('machines:me')!(on)
      offered(click(1))
      await until(() => existsSync(path.join(bin, 'given')) && readFileSync(path.join(bin, 'given'), 'utf8').length > 0)
      const run = stand.calls.find((c) => c.name === 'machines:runBegan')!.args.run
      stand.failedWrites.add('stopped.json')
      if (failRun) stand.failedWrites.add('runs.json')
      stand.watching.get('machines:me')!({ ...on, runs: [{ harness: 'codex', sessionId: 'thread-1', stop: true, run }] })
      // An answer that did not come in time, on a busy machine, is asked for again
      await until(async () => (await local<{ held: unknown[] }>('/runs'))?.held.length === 1)
      expect(stand.calls.filter((c) => c.name === 'machines:runEnded')).toEqual([])
      expect(readJson<Record<string, unknown>>(path.join(home, 'runs.json'))?.['codex:thread-1']).toMatchObject(failRun ? { unsure: true } : { stopped: true })
      const previousHome = home
      await stop?.()
      stop = null
      stand.failedWrites.clear()
      stand.calls.length = 0
      stand.watching.clear()
      writeFileSync(command, `#!/bin/sh\ncat > ${bin}/next\nexit 0\n`, { mode: 0o755 })
      await start('socket', {}, () => {}, previousHome)
      if (!failRun) {
        expect(readJson(path.join(home, 'stopped.json'))).toEqual(['codex:thread-1'])
        expect(existsSync(path.join(home, 'runs.json'))).toBe(false)
      }
      stand.watching.get('machines:me')!({ ...on, runs: [{ harness: 'codex', sessionId: 'thread-1', stop: true, run }] })
      expect((await local<{ held: unknown[] }>('/runs'))!.held).toEqual([])
      await until(() => stand.calls.some((c) => c.name === 'machines:runEnded' && c.args.run === run))
      offered({ ...click(1), id: 'click-after-stop' })
      await until(() => existsSync(path.join(bin, 'next')) && readFileSync(path.join(bin, 'next'), 'utf8').length > 0)
      const given = readFileSync(path.join(bin, 'next'), 'utf8')
      expect(given).toContain(WAS_STOPPED)
      expect(given).toContain('[action click-after-stop]')
      expect(given).not.toContain('[action click-1]')
    },
    30_000,
  )

  test.skipIf(process.platform !== 'linux').each([false, true])(
    'failed run and cutoff writes preserve the record, and restart holds it only while inspection still fails: %s',
    async (inspectionFails) => {
      const bin = mkdtempSync(path.join(os.tmpdir(), 'it-codex-bin-'))
      const folder = mkdtempSync(path.join(os.tmpdir(), 'it-held-'))
      made.push(bin, folder)
      writeFileSync(path.join(bin, 'codex'), `#!/bin/sh\ncat > ${bin}/given\nexec sleep 120\n`, { mode: 0o755 })
      process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`
      await start('socket', {}, () => noteConversation({ harness: 'codex', id: 'thread-1' }, folder))
      stand.closed.add('thread-1')
      const on = { wanted: ['codex'], wakes: [{ harness: 'codex', since: Date.now() - 60_000 }] }
      stand.watching.get('machines:me')!(on)
      offered(click(1))
      await until(() => existsSync(path.join(bin, 'given')) && readFileSync(path.join(bin, 'given'), 'utf8').length > 0)
      const file = path.join(home, 'runs.json')
      const original = readFileSync(file, 'utf8')
      const record = JSON.parse(original)['codex:thread-1'] as { pid: number; unsure: boolean }
      expect(record.unsure).toBe(true)
      const previousHome = home
      const read = fs.readdirSync
      try {
        stand.failedWrites.add('runs.json')
        stand.failedWrites.add('cut-off.json')
        fs.readdirSync = ((where: unknown, ...args: unknown[]) => {
          if (where === '/proc') throw Object.assign(new Error('inspection failed'), { code: 'EIO' })
          return (read as any)(where, ...args)
        }) as typeof fs.readdirSync
        syncBuiltinESMExports()
        await stop?.()
        stop = null
        expect(readFileSync(file, 'utf8')).toBe(original)
        stand.failedWrites.clear()
        stand.calls.length = 0
        stand.watching.clear()
        if (!inspectionFails) {
          fs.readdirSync = read
          syncBuiltinESMExports()
        }
        await start('socket', {}, () => {}, previousHome)
        if (inspectionFails) {
          expect((await local<{ held: { key: string }[] }>('/runs'))!.held.map((r) => r.key)).toEqual(['codex:thread-1'])
          expect(readJson<Record<string, unknown>>(file)?.['codex:thread-1']).toMatchObject({ unsure: true })
          stand.watching.get('machines:me')!(on)
          offered({ ...click(1), id: 'new-click' })
          await until(() => stand.calls.some((c) => c.name === 'machines:wakeFailed'))
          // Said on the page whole, with what to do: It keeps 300 characters of it
          const why = String(stand.calls.find((c) => c.name === 'machines:wakeFailed')!.args.why)
          expect(why.length).toBeLessThanOrEqual(300)
          expect(why).toMatch(/`it runs clear` there$/)
          expect(stand.calls.filter((c) => c.name === 'machines:runBegan')).toEqual([])
          expect(await local('/runs', { method: 'POST', body: { clear: true, of: ['codex:thread-1'] } })).toEqual({ cleared: 1 })
        } else {
          expect(existsSync(file)).toBe(false)
          expect(readJson(path.join(home, 'cut-off.json'))).toEqual(['codex:thread-1'])
        }
        expect((await local<{ held: unknown[] }>('/runs'))!.held).toEqual([])
      } finally {
        fs.readdirSync = read
        syncBuiltinESMExports()
        stand.failedWrites.clear()
        // The test ends the process whose inspection it made fail, by that process's own id.
        if (identity([record.pid]).has(record.pid)) process.kill(record.pid, 'SIGTERM')
        await until(() => !identity([record.pid]).has(record.pid))
      }
    },
    30_000,
  )

  test.each(['ended', 'gone', 'unknown'] as const)(
    'a run saved before a connector crash is held only when recovery answers unknown, rather than %s',
    async (outcome) => {
      const ended = vi.spyOn(wake, 'endTree').mockResolvedValue(outcome)
      try {
        await start('socket', {}, (home) => {
          writeFileSync(
            path.join(home, 'runs.json'),
            JSON.stringify({ 'codex:thread-1': { pid: 900_001, since: 'tick 1', told: SINCE_TOLD, run: 'interrupted-run', unsure: true } }),
          )
        })
        expect(ended).toHaveBeenCalledWith(900_001, 'tick 1', {
          harness: 'codex',
          session: 'thread-1',
          run: 'interrupted-run',
          told: SINCE_TOLD,
          boot: undefined,
        })
        expect((await local<{ held: unknown[] }>('/runs'))!.held).toHaveLength(outcome === 'unknown' ? 1 : 0)
        expect(existsSync(path.join(home, 'runs.json'))).toBe(outcome === 'unknown')
        if (outcome !== 'unknown') expect(readJson(path.join(home, 'cut-off.json'))).toEqual(['codex:thread-1'])
      } finally {
        ended.mockRestore()
      }
    },
  )

  test.skipIf(process.platform === 'win32')(
    'a look at a held run that finishes after the run was let go of, and another run of the conversation came to be held, leaves that other run held',
    async () => {
      const bin = mkdtempSync(path.join(os.tmpdir(), 'it-codex-bin-'))
      const folder = mkdtempSync(path.join(os.tmpdir(), 'it-held-'))
      made.push(bin, folder)
      // The second run leaves a command in its group that carries no mark of it, and is killed: what it left cannot be told to be its own.
      // The command writes its own number only once it has shed the marks, and the run waits for that, so that the run is never over while what it left still carries them and would rightly be ended with it.
      writeFileSync(
        path.join(bin, 'codex'),
        `#!/bin/sh\ncat > ${bin}/given\nenv -u IT_RUN -u IT_HARNESS -u IT_SESSION sh -c 'echo $$ > ${bin}/pid; exec sleep 120' &\nwhile [ ! -s ${bin}/pid ]; do sleep 0.01; done\nkill -KILL $$\n`,
        { mode: 0o755 },
      )
      process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`
      // The look at the first run waits for this test to say how it came out
      let answerFirst: (outcome: 'gone') => void = () => {}
      let looked = 0
      const ended = vi.spyOn(wake, 'endTree').mockImplementation(async (_pid, _since, of) => {
        if (of?.run !== 'the-first-run') return 'unknown'
        if (++looked === 1) return 'unknown'
        return new Promise((resolve) => {
          answerFirst = resolve
        })
      })
      const now = Date.now
      let clock: ReturnType<typeof vi.spyOn> | null = null
      try {
        await start('socket', {}, (home) => {
          noteConversation({ harness: 'codex', id: 'thread-1' }, folder)
          writeFileSync(
            path.join(home, 'runs.json'),
            JSON.stringify({ 'codex:thread-1': { pid: 2 ** 22 + 9, since: 'tick 1', told: SINCE_TOLD, run: 'the-first-run', unsure: true } }),
          )
        })
        expect((await local<{ held: unknown[] }>('/runs'))!.held).toHaveLength(1)
        // A minute on, the first run is looked at again, and the look takes its time
        clock = vi.spyOn(Date, 'now').mockImplementation(() => now() + 61_000)
        await until(() => looked === 2)
        clock.mockRestore()
        clock = null
        // Meanwhile the person lets it go, and the conversation is reopened, and that run cannot be checked on either
        expect(await local('/runs', { method: 'POST', body: { clear: true, of: ['codex:thread-1'] } })).toEqual({ cleared: 1 })
        stand.closed.add('thread-1')
        const on = { wanted: ['codex'], wakes: [{ harness: 'codex', since: now() - 60_000 }] }
        stand.watching.get('machines:me')!(on)
        offered(click(1))
        await until(() => existsSync(path.join(bin, 'pid')) && readFileSync(path.join(bin, 'pid'), 'utf8').trim() !== '')
        const second = stand.calls.find((c) => c.name === 'machines:runBegan')!.args.run
        await until(async () => ((await local<{ held: { key: string }[] }>('/runs'))?.held.length ?? 0) === 1)
        // The look at the first run comes out now, as having found nothing of it
        answerFirst('gone')
        await new Promise((r) => setTimeout(r, 500))
        const held = readJson<Record<string, { run?: string; unsure?: boolean }>>(path.join(home, 'runs.json'))?.['codex:thread-1']
        expect(held).toMatchObject({ run: second, unsure: true })
        expect((await local<{ held: unknown[] }>('/runs'))!.held).toHaveLength(1)
      } finally {
        clock?.mockRestore()
        ended.mockRestore()
        const pid = Number(readFileSync(path.join(bin, 'pid'), 'utf8'))
        if (identity([pid]).has(pid)) process.kill(pid, 'SIGKILL')
      }
    },
    30_000,
  )

  test('a held run whose agent is gone is said to It to be over, so the page says why each click waits and not that the agent works, and is let go of once a later look finds nothing of it', async () => {
    let outcome: 'unknown' | 'gone' = 'unknown'
    const ended = vi.spyOn(wake, 'endTree').mockImplementation(async () => outcome)
    const now = Date.now
    try {
      // The agent's own process is gone (no process can have this number), and something that may be its is not known to be
      await start('socket', {}, (home) => {
        writeFileSync(
          path.join(home, 'runs.json'),
          JSON.stringify({
            'codex:thread-1': { pid: 2 ** 22 + 7, since: 'tick 1', told: SINCE_TOLD, run: 'the-held-run', unsure: true, cgroup: '/it.service' },
          }),
        )
      })
      expect(ended).toHaveBeenCalledWith(2 ** 22 + 7, 'tick 1', expect.objectContaining({ run: 'the-held-run', cgroup: '/it.service' }))
      expect((await local<{ held: unknown[] }>('/runs'))!.held).toHaveLength(1)
      expect((await local<{ heldRuns?: number }>('/health'))!.heldRuns).toBe(1)
      // It still has it down as running, as it does after a service that died is started again
      stand.watching.get('machines:me')!({ wanted: ['codex'], runs: [{ harness: 'codex', sessionId: 'thread-1', run: 'the-held-run' }] })
      await until(() => stand.calls.some((c) => c.name === 'machines:runEnded' && c.args.run === 'the-held-run'))
      expect((await local<{ held: unknown[] }>('/runs'))!.held).toHaveLength(1)
      // A minute on, it is looked at again, and nothing of it is left by now
      outcome = 'gone'
      const clock = vi.spyOn(Date, 'now').mockImplementation(() => now() + 61_000)
      try {
        await until(async () => (await local<{ held: unknown[] }>('/runs'))!.held.length === 0)
      } finally {
        clock.mockRestore()
      }
      expect(existsSync(path.join(home, 'runs.json'))).toBe(false)
      expect(readJson(path.join(home, 'cut-off.json'))).toEqual(['codex:thread-1'])
    } finally {
      ended.mockRestore()
    }
  })

  test.skipIf(process.platform === 'win32')(
    'a reopened agent that is killed in the middle of its turn has the turn that tries its click again told that the one before was cut off',
    async () => {
      const bin = mkdtempSync(path.join(os.tmpdir(), 'it-codex-bin-'))
      const folder = mkdtempSync(path.join(os.tmpdir(), 'it-held-'))
      made.push(bin, folder)
      // The first turn is killed as it works, as the system does to a program when memory runs out
      writeFileSync(path.join(bin, 'codex'), `#!/bin/sh\nn=$(ls ${bin} | grep -c given)\ncat > ${bin}/given-$n\n[ "$n" = 0 ] && kill -KILL $$\nexit 0\n`, {
        mode: 0o755,
      })
      process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`
      await start('socket', {}, () => noteConversation({ harness: 'codex', id: 'thread-1' }, folder))
      stand.closed.add('thread-1')
      stand.watching.get('machines:me')!({ wanted: ['codex'], wakes: [{ harness: 'codex', since: Date.now() - 60_000 }] })
      offered(click(1))
      await until(() => said.some((line) => line.includes('Codex exited with SIGKILL')))
      expect(readJson(path.join(home, 'cut-off.json'))).toEqual(['codex:thread-1'])
      expect(readFileSync(path.join(bin, 'given-0'), 'utf8')).not.toContain(WAS_CUT_OFF)
      // Tried again a few seconds on, the turn is told
      await until(() => existsSync(path.join(bin, 'given-1')) && readFileSync(path.join(bin, 'given-1'), 'utf8').length > 0, 30_000)
      expect(readFileSync(path.join(bin, 'given-1'), 'utf8')).toContain(WAS_CUT_OFF)
      await until(() => !existsSync(path.join(home, 'cut-off.json')))
    },
    45_000,
  )

  test.skipIf(process.platform === 'win32')(
    'a reopened agent that is killed with a command of its still running has that command ended, and the turn that tries its click again is told that nothing the turn before had started is running any more',
    async () => {
      const bin = mkdtempSync(path.join(os.tmpdir(), 'it-codex-bin-'))
      const folder = mkdtempSync(path.join(os.tmpdir(), 'it-held-'))
      made.push(bin, folder)
      // The first turn starts a command that outlasts it, and is killed while the command runs
      writeFileSync(
        path.join(bin, 'codex'),
        `#!/bin/sh\nn=$(ls ${bin} | grep -c given)\ncat > ${bin}/given-$n\nif [ "$n" = 0 ]; then\n  sleep 120 &\n  echo $! > ${bin}/pid\n  kill -KILL $$\nfi\nexit 0\n`,
        { mode: 0o755 },
      )
      process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`
      try {
        await start('socket', {}, () => noteConversation({ harness: 'codex', id: 'thread-1' }, folder))
        stand.closed.add('thread-1')
        stand.watching.get('machines:me')!({ wanted: ['codex'], wakes: [{ harness: 'codex', since: Date.now() - 60_000 }] })
        offered(click(1))
        await until(() => said.some((line) => line.includes('Codex exited with SIGKILL')))
        // What the killed turn left running was ended before it was answered for
        const left = Number(readFileSync(path.join(bin, 'pid'), 'utf8'))
        expect(identity([left]).has(left)).toBe(false)
        expect(readJson(path.join(home, 'cut-off.json'))).toEqual(['codex:thread-1'])
        // Tried again a few seconds on, the turn is told both that the one before was cut off and what became of what it had started
        await until(() => existsSync(path.join(bin, 'given-1')) && readFileSync(path.join(bin, 'given-1'), 'utf8').length > 0, 30_000)
        const given = readFileSync(path.join(bin, 'given-1'), 'utf8')
        expect(given).toContain(`${WAS_CUT_OFF} ${LEFT_ENDED}`)
        expect(given).not.toContain(LEFT_MAY_RUN)
        await until(() => !existsSync(path.join(home, 'cut-off.json')))
      } finally {
        const pid = existsSync(path.join(bin, 'pid')) ? Number(readFileSync(path.join(bin, 'pid'), 'utf8')) : 0
        if (pid && identity([pid]).has(pid)) process.kill(pid, 'SIGKILL')
      }
    },
    45_000,
  )

  test('a turn whose run a person let go of, while It could not tell what was left of it, has the turn after it told that what it started may still be running', async () => {
    const bin = mkdtempSync(path.join(os.tmpdir(), 'it-codex-bin-'))
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-held-'))
    made.push(bin, folder)
    writeFileSync(path.join(bin, 'codex'), `#!/bin/sh\ncat > ${bin}/given\nexit 0\n`, { mode: 0o755 })
    process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`
    // Nothing can be told of what the run from before left
    const ended = vi.spyOn(wake, 'endTree').mockImplementation(async () => 'unknown')
    try {
      await start('socket', {}, (home) => {
        noteConversation({ harness: 'codex', id: 'thread-1' }, folder)
        writeFileSync(
          path.join(home, 'runs.json'),
          JSON.stringify({ 'codex:thread-1': { pid: 2 ** 22 + 7, since: 'tick 1', told: SINCE_TOLD, run: 'the-held-run', unsure: true } }),
        )
      })
      expect((await local<{ held: unknown[] }>('/runs'))!.held).toHaveLength(1)
      // The person lets it go, and the word of that is written down with the word that the turn was cut off
      expect(await local('/runs', { method: 'POST', body: { clear: true, of: ['codex:thread-1'] } })).toEqual({ cleared: 1 })
      expect(readJson(path.join(home, 'cut-off.json'))).toEqual([{ key: 'codex:thread-1', left: 'unknown' }])
      stand.closed.add('thread-1')
      stand.watching.get('machines:me')!({ wanted: ['codex'], wakes: [{ harness: 'codex', since: Date.now() - 60_000 }] })
      offered(click(1))
      await until(() => existsSync(path.join(bin, 'given')) && readFileSync(path.join(bin, 'given'), 'utf8').length > 0, 40_000)
      const given = readFileSync(path.join(bin, 'given'), 'utf8')
      expect(given).toContain(`${WAS_CUT_OFF} ${LEFT_MAY_RUN}`)
      expect(given).not.toContain(LEFT_ENDED)
      await until(() => !existsSync(path.join(home, 'cut-off.json')))
    } finally {
      ended.mockRestore()
    }
  }, 90_000)

  test('what a connector before wrote down of what a cut-off turn may have left running is read by the next one, and said to the conversation', async () => {
    const bin = mkdtempSync(path.join(os.tmpdir(), 'it-codex-bin-'))
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-held-'))
    made.push(bin, folder)
    writeFileSync(path.join(bin, 'codex'), `#!/bin/sh\ncat > ${bin}/given-$IT_SESSION\nexit 0\n`, { mode: 0o755 })
    process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`
    await start('socket', {}, (home) => {
      noteConversation({ harness: 'codex', id: 'thread-1' }, folder)
      noteConversation({ harness: 'codex', id: 'thread-2' }, folder)
      writeFileSync(path.join(home, 'cut-off.json'), JSON.stringify(['codex:thread-1', { key: 'codex:thread-2', left: 'unknown' }]))
    })
    stand.closed.add('thread-1')
    stand.closed.add('thread-2')
    stand.watching.get('machines:me')!({ wanted: ['codex'], wakes: [{ harness: 'codex', since: Date.now() - 60_000 }] })
    offered(click(1), click(2))
    const told = (id: string) => path.join(bin, `given-${id}`)
    await until(() => ['thread-1', 'thread-2'].every((id) => existsSync(told(id)) && readFileSync(told(id), 'utf8').length > 0), 40_000)
    expect(readFileSync(told('thread-1'), 'utf8')).toContain(`${WAS_CUT_OFF} ${LEFT_ENDED}`)
    expect(readFileSync(told('thread-2'), 'utf8')).toContain(`${WAS_CUT_OFF} ${LEFT_MAY_RUN}`)
  }, 90_000)

  test('a held run whose agent may still be there is still said to be running, also where its note told a process’s start another way', async () => {
    await start('socket', {}, (home) => {
      // This very process, as a note from before told processes: whether it is the run's agent cannot be said
      writeFileSync(
        path.join(home, 'runs.json'),
        JSON.stringify({ 'codex:thread-1': { pid: process.pid, since: 'Thu Oct  8 09:00:00 2026', told: 2, run: 'a-run-from-before', unsure: true } }),
      )
    })
    expect((await local<{ held: unknown[] }>('/runs'))!.held).toHaveLength(1)
    stand.watching.get('machines:me')!({ wanted: ['codex'], runs: [{ harness: 'codex', sessionId: 'thread-1', run: 'a-run-from-before' }] })
    await new Promise((r) => setTimeout(r, 2500))
    expect(stand.calls.filter((c) => c.name === 'machines:runEnded')).toEqual([])
    expect(await local('/runs', { method: 'POST', body: { clear: true, of: ['codex:thread-1'] } })).toEqual({ cleared: 1 })
  })

  test('a held run that a person stopped just before It was told it was over is told, the next time, that it was stopped', async () => {
    const ended = vi.spyOn(wake, 'endTree').mockResolvedValue('unknown')
    try {
      await start('socket', {}, (home) => {
        writeFileSync(
          path.join(home, 'runs.json'),
          JSON.stringify({ 'codex:thread-1': { pid: 2 ** 22 + 11, since: 'tick 1', told: SINCE_TOLD, run: 'a-held-run', unsure: true } }),
        )
      })
      // The stop reached It after the connector last heard, and goes with the run as It takes the run away
      stand.answer = (name) => (name === 'machines:runEnded' ? { stopped: true } : undefined)
      stand.watching.get('machines:me')!({ wanted: ['codex'], runs: [{ harness: 'codex', sessionId: 'thread-1', run: 'a-held-run' }] })
      await until(() => stand.calls.some((c) => c.name === 'machines:runEnded' && c.args.run === 'a-held-run'))
      await until(() => JSON.stringify(readJson(path.join(home, 'stopped.json'))) === JSON.stringify(['codex:thread-1']))
    } finally {
      stand.answer = null
      ended.mockRestore()
    }
  })

  test('an uncertain legacy run without a run mark stays held when its leader is gone', async () => {
    await start('socket', {}, (home) => {
      writeFileSync(
        path.join(home, 'runs.json'),
        JSON.stringify({
          'codex:thread-1': { pid: process.pid, since: 'Thu Jan  1 00:00:00 1970', told: SINCE_TOLD, unsure: true, boot: wake.bootId() },
        }),
      )
    })
    expect((await local<{ held: { key: string }[] }>('/runs'))!.held.map((run) => run.key)).toEqual(['codex:thread-1'])
    expect(readJson<Record<string, unknown>>(path.join(home, 'runs.json'))?.['codex:thread-1']).toMatchObject({ unsure: true })
    expect(await local('/runs', { method: 'POST', body: { clear: true, of: ['codex:thread-1'] } })).toEqual({ cleared: 1 })
    expect((await local<{ held: unknown[] }>('/runs'))!.held).toEqual([])
  })

  test.skipIf(process.platform === 'win32')('recovery leaves a legacy run alive when its conservative checkpoint cannot be saved', async () => {
    const leader = spawn('sleep', ['300'], { detached: true, stdio: 'ignore' })
    const exited = new Promise((resolve) => leader.once('exit', resolve))
    const record = { 'codex:thread-1': { pid: leader.pid!, since: identity([leader.pid!]).get(leader.pid!)!, told: SINCE_TOLD } }
    try {
      await start('socket', {}, (home) => {
        writeFileSync(path.join(home, 'runs.json'), JSON.stringify(record))
        stand.failedWrites.add('runs.json')
      })
      expect(identity([leader.pid!]).has(leader.pid!)).toBe(true)
      expect(readJson(path.join(home, 'runs.json'))).toEqual(record)
      expect((await local<{ held: unknown[] }>('/runs'))!.held).toHaveLength(1)
    } finally {
      stand.failedWrites.clear()
      if (identity([leader.pid!]).has(leader.pid!)) leader.kill('SIGKILL')
      await exited
    }
  })

  test.skipIf(process.platform !== 'linux')('a known reboot releases uncertainty while keeping the Stop notice', async () => {
    await start('socket', {}, (home) => {
      writeFileSync(
        path.join(home, 'runs.json'),
        JSON.stringify({
          'codex:thread-1': {
            pid: process.pid,
            since: identity([process.pid]).get(process.pid),
            told: SINCE_TOLD,
            boot: '00000000-0000-4000-8000-000000000000',
            unsure: true,
            stopped: true,
          },
        }),
      )
    })
    expect((await local<{ held: unknown[] }>('/runs'))!.held).toEqual([])
    expect(existsSync(path.join(home, 'runs.json'))).toBe(false)
    expect(readJson(path.join(home, 'stopped.json'))).toEqual(['codex:thread-1'])
  })

  test('a conversation that a connector which died left running is ended, with what it had started, before anything is handed out, and is told that its turn was cut off', async () => {
    const bin = mkdtempSync(path.join(os.tmpdir(), 'it-codex-bin-'))
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-held-'))
    made.push(bin, folder)
    writeFileSync(path.join(bin, 'codex'), `#!/bin/sh\ncat > ${bin}/given-$(ls ${bin} | grep -c given)\nexit 0\n`, { mode: 0o755 })
    process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`
    // What the connector before left: an agent in a group of its own, in the middle of a command of its own
    const mark = path.join(folder, 'its-command.pid')
    const left = spawn('sh', ['-c', `sh -c 'echo $$ > "${mark}"; exec sleep 300' & wait`], { detached: true, stdio: 'ignore' })
    left.unref()
    await until(() => existsSync(mark) && readFileSync(mark, 'utf8').trim() !== '')
    const its = Number(readFileSync(mark, 'utf8'))
    const alive = (pid: number) => {
      try {
        process.kill(pid, 0)
        return true
      } catch {
        return false
      }
    }
    // And a note of a process that is long gone, whose number another may have by now: nothing is done about that one
    await start('socket', {}, (home) => {
      noteConversation({ harness: 'codex', id: 'thread-1' }, folder)
      writeFileSync(
        path.join(home, 'runs.json'),
        JSON.stringify({
          'codex:thread-1': { pid: left.pid, since: identity([left.pid!]).get(left.pid!), told: SINCE_TOLD },
          'codex:thread-2': { pid: process.pid, since: 'Thu Jan  1 00:00:00 1970', told: SINCE_TOLD },
        }),
      )
    })
    // By the time it is up, both the agent and its command are gone, and this program, whose number the other note held, is not
    expect([alive(left.pid!), alive(its), alive(process.pid)]).toEqual([false, false, true])
    expect(existsSync(path.join(home, 'runs.json'))).toBe(false)
    // The first recovery checkpoint still names every run that has not been examined.
    expect(Object.keys(stand.savedRuns[0]!)).toEqual(['codex:thread-1', 'codex:thread-2'])
    expect(said.some((line) => /^a codex conversation \([0-9a-f]{8}\) was still running from before this started/.test(line))).toBe(true)
    // Reopened for the same thing, it is told that its turn was cut off
    stand.closed.add('thread-1')
    stand.watching.get('machines:me')!({ wanted: ['codex'], wakes: [{ harness: 'codex', since: Date.now() - 60_000 }] })
    offered(click(1))
    await until(() => existsSync(path.join(bin, 'given-0')) && readFileSync(path.join(bin, 'given-0'), 'utf8').length > 0)
    expect(readFileSync(path.join(bin, 'given-0'), 'utf8')).toContain('was cut off before it ended')
    // Told, it is owed the note no more. The other conversation, whose run was noted and is gone, is still owed it:
    // a run that was never said to be over did not end as a turn ends
    await until(() => JSON.stringify(readJson(path.join(home, 'cut-off.json'))) === JSON.stringify(['codex:thread-2']))
  }, 30_000)

  test('two things done for one conversation, under the id it had before it was cleared and the one it has now, are handed over one after the other', async () => {
    const bin = mkdtempSync(path.join(os.tmpdir(), 'it-codex-bin-'))
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-held-'))
    made.push(bin, folder)
    // Codex's own command, which takes a while over each turn and notes when each began and ended
    writeFileSync(
      path.join(bin, 'codex'),
      `#!/bin/sh\nn=$(ls ${bin} | grep -c began)\ncat > /dev/null\ntouch ${bin}/began-$n\nsleep 1.5\ntouch ${bin}/ended-$n\nexit 0\n`,
      { mode: 0o755 },
    )
    process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`
    await start('socket', {}, (home) => {
      noteConversation({ harness: 'codex', id: 'thread-new' }, folder)
      writeFileSync(path.join(home, 'aliases.json'), JSON.stringify({ 'codex:thread-old': 'codex:thread-new' }))
    })
    stand.closed.add('thread-new')
    stand.closed.add('thread-old')
    stand.watching.get('machines:me')!({ wanted: ['codex'], wakes: [{ harness: 'codex', since: Date.now() - 60_000 }] })
    const under = (id: string, session: string) => ({ ...click(1), id, session: { harness: 'codex', id: session } })
    offered(under('click-old', 'thread-old'), under('click-new', 'thread-new'))
    await until(() => existsSync(path.join(bin, 'began-0')), 20_000)
    // While the first is being handed over, the second is not so much as asked for: it stays with It until that hand-over is over
    const claimed = () => called('delivery:claim').filter((id) => id === 'click-old' || id === 'click-new')
    expect(claimed()).toHaveLength(1)
    // It has the first down as handed over by now, and offers only the other
    const other = claimed()[0] === 'click-old' ? under('click-new', 'thread-new') : under('click-old', 'thread-old')
    offered(other)
    await new Promise((r) => setTimeout(r, 800))
    expect(claimed()).toHaveLength(1)
    await until(() => existsSync(path.join(bin, 'ended-0')), 20_000)
    await until(() => existsSync(path.join(bin, 'began-1')), 30_000)
    expect(claimed().sort()).toEqual(['click-new', 'click-old'])
  }, 90_000)

  test('a machine whose clock is behind It’s reopens a conversation as soon as one whose clock is right, and does not wait out the difference', async () => {
    const bin = mkdtempSync(path.join(os.tmpdir(), 'it-codex-bin-'))
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-held-'))
    made.push(bin, folder)
    writeFileSync(path.join(bin, 'codex'), `#!/bin/sh\ncat > ${bin}/given\nexit 0\n`, { mode: 0o755 })
    process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`
    await start('socket', {}, () => noteConversation({ harness: 'codex', id: 'thread-1' }, folder))
    stand.closed.add('thread-1')
    stand.watching.get('machines:me')!({ wanted: ['codex'], wakes: [{ harness: 'codex', since: Date.now() - 60_000 }] })
    // By It's clock the click was made a moment ago, which by this machine's is three quarters of a minute from now
    const began = Date.now()
    offered({ ...click(1), at: began + 45_000 })
    await until(() => existsSync(path.join(bin, 'given')) && readFileSync(path.join(bin, 'given'), 'utf8').length > 0, 20_000)
    expect(Date.now() - began).toBeLessThan(15_000)
  }, 60_000)

  test('a run that a person stopped while no connector was there to hear is told, the next time, that it was stopped, and not that it was cut off', async () => {
    const bin = mkdtempSync(path.join(os.tmpdir(), 'it-codex-bin-'))
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-held-'))
    made.push(bin, folder)
    writeFileSync(path.join(bin, 'codex'), `#!/bin/sh\ncat > ${bin}/given\nexit 0\n`, { mode: 0o755 })
    process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`
    // The connector before died with a run noted, which is gone by now
    await start('socket', {}, (home) => {
      noteConversation({ harness: 'codex', id: 'thread-1' }, folder)
      writeFileSync(path.join(home, 'runs.json'), JSON.stringify({ 'codex:thread-1': { pid: 2 ** 22 - 3, since: 'tick 1', told: SINCE_TOLD } }))
    })
    expect(readJson(path.join(home, 'cut-off.json'))).toEqual(['codex:thread-1'])
    // It still has the run down, and as one a person asked to have stopped: they pressed Stop while this machine's connector was away
    stand.closed.add('thread-1')
    stand.watching.get('machines:me')!({
      wanted: ['codex'],
      wakes: [{ harness: 'codex', since: Date.now() - 60_000 }],
      runs: [{ harness: 'codex', sessionId: 'thread-1', stop: true, run: 'the-run-before' }],
    })
    await until(() => JSON.stringify(readJson(path.join(home, 'stopped.json'))) === JSON.stringify(['codex:thread-1']))
    expect(existsSync(path.join(home, 'cut-off.json'))).toBe(false)
    // And It is told that the run is over, by its name
    await until(() => stand.calls.some((c) => c.name === 'machines:runEnded' && c.args.run === 'the-run-before'))
    // The next thing done reopens the conversation, which is told that its last turn was stopped
    offered(click(1))
    await until(() => existsSync(path.join(bin, 'given')) && readFileSync(path.join(bin, 'given'), 'utf8').length > 0, 40_000)
    const given = readFileSync(path.join(bin, 'given'), 'utf8')
    expect(given).toContain(WAS_STOPPED)
    expect(given).not.toContain('was cut off before it ended')
  }, 90_000)

  test('a run from before stays noted, and its conversation held, for as long as the word that its turn was cut off cannot be written down', async () => {
    const bin = mkdtempSync(path.join(os.tmpdir(), 'it-codex-bin-'))
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-held-'))
    made.push(bin, folder)
    writeFileSync(path.join(bin, 'codex'), `#!/bin/sh\ncat > ${bin}/given\nexit 0\n`, { mode: 0o755 })
    process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`
    // A note of a run that is long gone, and a folder where the word of cut-off turns is kept, so that no file can be given that name
    await start('socket', {}, (home) => {
      noteConversation({ harness: 'codex', id: 'thread-1' }, folder)
      writeFileSync(
        path.join(home, 'runs.json'),
        JSON.stringify({ 'codex:thread-1': { pid: 2 ** 22 - 3, since: 'Thu Jan  1 00:00:00 1970', told: SINCE_TOLD } }),
      )
      mkdirSync(path.join(home, 'cut-off.json', 'in-the-way'), { recursive: true })
    })
    // The run is gone, and the note of it is all that says a turn was cut off: it is kept, and the conversation is held
    type Held = { held: { key: string }[] }
    expect(Object.keys(readJson<Record<string, unknown>>(path.join(home, 'runs.json')) ?? {})).toEqual(['codex:thread-1'])
    expect((await local<Held>('/runs'))?.held.map((r) => r.key)).toEqual(['codex:thread-1'])
    // A person cannot let it go either while that is so, and is told
    expect(await local('/runs', { method: 'POST', body: { clear: true, of: ['codex:thread-1'] } })).toEqual({ cleared: 0, unkept: true })
    expect((await local<Held>('/runs'))?.held.length).toBe(1)
    expect(existsSync(path.join(home, 'runs.json'))).toBe(true)
    // Once the word can be written, the next thing done for the conversation settles it, and its agent is told
    rmSync(path.join(home, 'cut-off.json'), { recursive: true, force: true })
    stand.closed.add('thread-1')
    stand.watching.get('machines:me')!({ wanted: ['codex'], wakes: [{ harness: 'codex', since: Date.now() - 60_000 }] })
    offered(click(1))
    await until(() => existsSync(path.join(bin, 'given')) && readFileSync(path.join(bin, 'given'), 'utf8').length > 0, 40_000)
    expect(readFileSync(path.join(bin, 'given'), 'utf8')).toContain('was cut off before it ended')
    // It was not let go of by the person after all, and It found nothing of it left: it is not said that something may still be running
    expect(readFileSync(path.join(bin, 'given'), 'utf8')).toContain(LEFT_ENDED)
    expect(readFileSync(path.join(bin, 'given'), 'utf8')).not.toContain(LEFT_MAY_RUN)
    expect((await local<Held>('/runs'))?.held).toEqual([])
  }, 90_000)

  test('a clear that was cut short after its word was written, and whose run a later look then found nothing of, has the turn told that nothing is still running', async () => {
    const bin = mkdtempSync(path.join(os.tmpdir(), 'it-codex-bin-'))
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-held-'))
    made.push(bin, folder)
    writeFileSync(path.join(bin, 'codex'), `#!/bin/sh\ncat > ${bin}/given\nexit 0\n`, { mode: 0o755 })
    process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`
    // The connector before wrote down that the run was let go of, and stopped before it could let go of the note of the run
    await start('socket', {}, (home) => {
      noteConversation({ harness: 'codex', id: 'thread-1' }, folder)
      writeFileSync(
        path.join(home, 'runs.json'),
        JSON.stringify({ 'codex:thread-1': { pid: 2 ** 22 + 7, since: 'tick 1', told: SINCE_TOLD, run: 'the-held-run', unsure: true } }),
      )
      writeFileSync(path.join(home, 'cut-off.json'), JSON.stringify([{ key: 'codex:thread-1', left: 'unknown' }]))
    })
    stand.closed.add('thread-1')
    stand.watching.get('machines:me')!({ wanted: ['codex'], wakes: [{ harness: 'codex', since: Date.now() - 60_000 }] })
    offered(click(1))
    await until(() => existsSync(path.join(bin, 'given')) && readFileSync(path.join(bin, 'given'), 'utf8').length > 0, 40_000)
    // Nothing of the run was there to be found, so it is not said that something may still be running
    const given = readFileSync(path.join(bin, 'given'), 'utf8')
    expect(given).toContain(`${WAS_CUT_OFF} ${LEFT_ENDED}`)
    expect(given).not.toContain(LEFT_MAY_RUN)
  }, 90_000)

  test('where the note of which conversations were running cannot be read, it is kept aside and no conversation is reopened until a person has taken it away', async () => {
    const bin = mkdtempSync(path.join(os.tmpdir(), 'it-codex-bin-'))
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-held-'))
    made.push(bin, folder)
    writeFileSync(path.join(bin, 'codex'), `#!/bin/sh\ncat > ${bin}/given\nexit 0\n`, { mode: 0o755 })
    process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`
    // A note with one line that is not as this program writes it: none of it is gone by
    await start('socket', {}, (home) => {
      noteConversation({ harness: 'codex', id: 'thread-1' }, folder)
      writeFileSync(path.join(home, 'runs.json'), JSON.stringify({ 'codex:thread-9': { pid: 'not a number' } }))
    })
    expect([existsSync(path.join(home, 'runs.json')), existsSync(path.join(home, 'runs.json.unreadable'))]).toEqual([false, true])
    expect(said.some((line) => line.includes('could not read its own note of which conversations were running'))).toBe(true)
    stand.closed.add('thread-1')
    stand.watching.get('machines:me')!({ wanted: ['codex'], wakes: [{ harness: 'codex', since: Date.now() - 60_000 }] })
    offered(click(1))
    await until(() => stand.calls.some((c) => c.name === 'machines:wakeFailed'), 25_000)
    expect(stand.calls.find((c) => c.name === 'machines:wakeFailed')!.args.why).toContain('run `it runs clear`')
    expect(existsSync(path.join(bin, 'given'))).toBe(false)
    // It says so when asked, and deleting the file alone changes nothing: the hold is this connector's own
    expect((await local<{ unread: boolean; held: unknown[] }>('/runs'))?.unread).toBe(true)
    rmSync(path.join(home, 'runs.json.unreadable'), { force: true })
    expect((await local<{ unread: boolean }>('/runs'))?.unread).toBe(true)
    // A word that names nothing the person was shown lets go of nothing
    expect(await local<{ cleared: number }>('/runs', { method: 'POST', body: { clear: true, of: [], unread: false } })).toEqual({ cleared: 0 })
    expect((await local<{ unread: boolean }>('/runs'))?.unread).toBe(true)
    // Let go of at the person's word, the conversation is reopened for what was waiting, and It is asked to give back what was set aside for it meanwhile
    const unparked = () => stand.calls.filter((c) => c.name === 'delivery:unpark').map((c) => c.args)
    const asked = unparked().length
    expect(await local<{ cleared: number }>('/runs', { method: 'POST', body: { clear: true, of: [], unread: true } })).toEqual({ cleared: 1 })
    expect((await local<{ unread: boolean }>('/runs'))?.unread).toBe(false)
    await until(() => unparked().length > asked)
    expect(unparked().at(-1)).toEqual({ for: { harness: 'codex', id: 'thread-1' } })
    offered()
    offered(click(1))
    await until(() => existsSync(path.join(bin, 'given')) && readFileSync(path.join(bin, 'given'), 'utf8').length > 0, 40_000)
  }, 90_000)

  test('a conversation is not reopened where reopening was switched off, or It could not be told of the run, while it was being got ready: nothing is started, and nothing is said to have been stopped', async () => {
    const bin = mkdtempSync(path.join(os.tmpdir(), 'it-codex-bin-'))
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-held-'))
    made.push(bin, folder)
    writeFileSync(path.join(bin, 'codex'), `#!/bin/sh\ncat > ${bin}/given\nexit 0\n`, { mode: 0o755 })
    process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`
    await start('socket', {}, () => noteConversation({ harness: 'codex', id: 'thread-1' }, folder))
    stand.closed.add('thread-1')
    const on = { wanted: ['codex'], wakes: [{ harness: 'codex', since: Date.now() - 60_000 }] }
    stand.watching.get('machines:me')!(on)
    // The person switches reopening off while It is being told that the run begins
    let told = 0
    stand.answer = (name) => {
      if (name !== 'machines:runBegan') return undefined
      told++
      stand.watching.get('machines:me')!({ wanted: ['codex'], wakes: [] })
      return null
    }
    offered(click(1))
    await until(() => told === 1 && called('delivery:release').includes('click-1'))
    await new Promise((r) => setTimeout(r, 500))
    expect(existsSync(path.join(bin, 'given'))).toBe(false)
    expect([called('delivery:handedOff'), stand.calls.filter((c) => c.name === 'machines:wakeFailed').length]).toEqual([[], 0])
    expect(existsSync(path.join(home, 'stopped.json'))).toBe(false)
    expect(existsSync(path.join(home, 'cut-off.json'))).toBe(false)
    // Switched on again, and It cannot be told that the run begins: it is not started, and the page is told why
    stand.answer = (name) => (name === 'machines:runBegan' ? Promise.reject(new Error('no answer')) : undefined)
    stand.watching.get('machines:me')!(on)
    offered()
    offered(click(1))
    await until(() => stand.calls.some((c) => c.name === 'machines:wakeFailed'), 25_000)
    expect(stand.calls.find((c) => c.name === 'machines:wakeFailed')!.args.why).toContain('could not be told that the conversation was being reopened')
    expect(existsSync(path.join(bin, 'given'))).toBe(false)
  }, 60_000)

  test('a conversation is not reopened for something the person stopped while it was being got ready: It is told which clicks the run is for, and says so', async () => {
    const bin = mkdtempSync(path.join(os.tmpdir(), 'it-codex-bin-'))
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-held-'))
    made.push(bin, folder)
    writeFileSync(path.join(bin, 'codex'), `#!/bin/sh\ncat > ${bin}/given\nexit 0\n`, { mode: 0o755 })
    process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`
    await start('socket', {}, () => noteConversation({ harness: 'codex', id: 'thread-1' }, folder))
    stand.closed.add('thread-1')
    stand.watching.get('machines:me')!({ wanted: ['codex'], wakes: [{ harness: 'codex', since: Date.now() - 60_000 }] })
    stand.answer = (name) => (name === 'machines:runBegan' ? { stopped: true } : undefined)
    offered(click(1))
    await until(() => stand.calls.some((c) => c.name === 'machines:runBegan') && called('delivery:release').includes('click-1'))
    expect(stand.calls.find((c) => c.name === 'machines:runBegan')!.args.ids).toEqual(['click-1'])
    await new Promise((r) => setTimeout(r, 500))
    // Nothing was started, nothing is said to have failed, and nothing is noted as a turn that was stopped or cut off
    expect(existsSync(path.join(bin, 'given'))).toBe(false)
    expect([called('delivery:handedOff'), stand.calls.filter((c) => c.name === 'machines:wakeFailed').length]).toEqual([[], 0])
    expect(existsSync(path.join(home, 'stopped.json'))).toBe(false)
    expect(existsSync(path.join(home, 'cut-off.json'))).toBe(false)
  }, 60_000)

  test('a machine that joined an It of a version it does not fit hands nothing over and reopens nothing, can still be stopped, and goes on by itself once the two fit', async () => {
    // The It this machine joined, as its door says which version it speaks
    let speaks = PROTOCOL_VERSION + 1
    const door = http.createServer((req, res) =>
      req.url === '/cli/config'
        ? res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ protocol: speaks }))
        : res.writeHead(404).end(),
    )
    await new Promise<void>((r) => door.listen(0, '127.0.0.1', r))
    try {
      const at = `http://127.0.0.1:${(door.address() as { port: number }).port}`
      // That It has moved since this machine joined it: the address it joined at answers nobody, and
      // the machine has been told the new one, which is where it asks whether the two fit
      process.env.IT_URL = at
      await start('socket', {}, (home) => writeFileSync(path.join(home, 'machine.json'), JSON.stringify({ at: 'http://127.0.0.1:9' })))
      expect(said.some((line) => line.includes('versions that do not work together') && line.includes('Nothing done on a page is handed to an agent'))).toBe(
        true,
      )
      expect((await local<{ ok: boolean; unfit?: string }>('/health'))?.unfit).toContain('versions that do not work together')
      // It is told with the machine's report, so that the site says it beside the machine and on its pages
      const reported = () => stand.calls.filter((c) => c.name === 'machines:report').map((c) => c.args.paused)
      await until(() => reported().includes('unfit'))
      // Something is done on a page whose conversation is open and listening: it is left where it is
      await local('/session', { method: 'POST', body: { harness: 'codex', session: 'thread-1' } })
      offered(click(1))
      await new Promise((r) => setTimeout(r, 2500))
      expect(called('delivery:claim')).toEqual([])
      // The It it joined is updated, or this machine is: asked again within the minute, and the click is taken
      speaks = PROTOCOL_VERSION
      await until(() => called('delivery:claim').includes('click-1'), 75_000)
      expect(said.some((line) => line.includes('fit again'))).toBe(true)
      expect((await local<{ ok: boolean; unfit?: string }>('/health'))?.unfit).toBeUndefined()
      await until(() => reported().at(-1) === '')
    } finally {
      delete process.env.IT_URL
      await new Promise((r) => door.close(r))
    }
  }, 120_000)

  test('the note of a stop is let go once a turn begins in that conversation which It did not start: the person is in it themselves, and what they stopped is no longer its last turn', async () => {
    await start('socket', {}, (home) => writeFileSync(path.join(home, 'stopped.json'), JSON.stringify(['codex:thread-1', 'codex:thread-2'])))
    const noted = () => JSON.parse(readFileSync(path.join(home, 'stopped.json'), 'utf8'))
    // An add-on that says only that its conversation is there, or that a turn has ended, lets go of nothing
    await local('/session', { method: 'POST', body: { harness: 'codex', session: 'thread-1' } })
    await local('/session', { method: 'POST', body: { harness: 'codex', session: 'thread-1', busy: false } })
    expect(noted()).toEqual(['codex:thread-1', 'codex:thread-2'])
    // A turn begins there, in a conversation the person opened: its note goes, and the other's stays
    await local('/session', { method: 'POST', body: { harness: 'codex', session: 'thread-1', busy: true } })
    expect(noted()).toEqual(['codex:thread-2'])
    await local('/session', { method: 'POST', body: { harness: 'codex', session: 'thread-2', busy: true } })
    expect(existsSync(path.join(home, 'stopped.json'))).toBe(false)
  })

  test('only the latest 200 stopped conversations are kept, including after a restart', async () => {
    const keys = Array.from({ length: 205 }, (_, n) => `codex:stopped-${n}`)
    await start('socket', {}, (home) => writeFileSync(path.join(home, 'stopped.json'), JSON.stringify(keys.slice(0, 200))))
    stand.watching.get('machines:me')!({
      wanted: ['codex'],
      runs: keys.slice(200).map((key) => ({ harness: 'codex', sessionId: key.slice(6), stop: true })),
    })
    expect(readJson(path.join(home, 'stopped.json'))).toEqual(keys.slice(5))
    const previousHome = home
    await stop?.()
    stop = null
    stand.watching.clear()
    await start('socket', {}, () => {}, previousHome)
    await local('/session', { method: 'POST', body: { harness: 'codex', session: 'stopped-204', busy: true } })
    expect(readJson(path.join(home, 'stopped.json'))).toEqual(keys.slice(5, -1))
  })

  test('asked to stop, the connector tells It that its machine is going, so that its pages wait for the machine at once', async () => {
    await start()
    expect(stand.calls.some((c) => c.name === 'machines:report')).toBe(true)
    expect(stand.calls.some((c) => c.name === 'machines:stopping')).toBe(false)
    await stop?.()
    stop = null
    expect(stand.calls.filter((c) => c.name === 'machines:stopping')).toHaveLength(1)
    expect(said.at(-1)).toBe('stopped')
  })

  test('once it has told It that its machine is going, a connector reports nothing more, whatever it was still waiting for: a report would say that the machine is there again', async () => {
    standIn(true)
    // What the newest version is, asked some seconds after it starts, is answered only once the connector has stopped
    let answer: (version: string) => void = () => {}
    stand.latest = new Promise((resolve) => (answer = resolve))
    await start()
    await pass(21)
    await stop?.()
    stop = null
    answer('99.0.0')
    await settled()
    expect(said.some((line) => line.startsWith('It 99.0.0 is out'))).toBe(true)
    const names = stand.calls.map((c) => c.name)
    expect(names).toContain('machines:report')
    expect(names.slice(names.indexOf('machines:stopping'))).not.toContain('machines:report')
  })

  test('a connector whose machine It no longer knows stops by itself, takes away what it wrote for the add-ons, and tells the service that ran it why it stopped (#426)', async () => {
    // It refuses this machine a token, and says that it is revoked, as it does one that was revoked on the site
    stand.answer = async (name) => {
      if (name === 'machines:report') throw saidGone()
    }
    home = mkdtempSync(path.join(os.tmpdir(), 'it-connector-'))
    made.push(home)
    process.env.IT_HOME = home
    const had = { SIGTERM: new Set(process.listeners('SIGTERM')), SIGINT: new Set(process.listeners('SIGINT')) }
    try {
      // Nobody asks it to stop: it ends by itself, and says that the machine is not one of It's machines any more
      expect(await runConnector((line) => said.push(line), 0)).toBe(true)
    } finally {
      for (const sig of ['SIGTERM', 'SIGINT'] as const) for (const l of process.listeners(sig)) if (!had[sig].has(l)) process.removeListener(sig, l)
    }
    expect(said).toContain("this machine is not one of It's machines any more; stopping")
    expect(said.at(-1)).toBe('stopped')
    // It ended well, and left nothing by which an add-on would take it to be running
    expect(process.exitCode).toBe(0)
    expect(existsSync(infoFile())).toBe(false)
    expect(existsSync(path.join(home, 'connector.lock'))).toBe(false)
    expect(stand.calls.some((c) => c.name === 'machines:stopping')).toBe(false)
  })

  test('a connector that It refuses as nobody, without saying that its machine was revoked or that It holds no record of it, stops, and does not tell the service that its machine is gone', async () => {
    // The key this machine holds is not the one It has for it, which is no word that the machine was revoked
    stand.answer = async (name) => {
      if (name === 'machines:report') throw refusedOnly()
    }
    home = mkdtempSync(path.join(os.tmpdir(), 'it-connector-'))
    made.push(home)
    process.env.IT_HOME = home
    const had = { SIGTERM: new Set(process.listeners('SIGTERM')), SIGINT: new Set(process.listeners('SIGINT')) }
    try {
      // It can do nothing as this machine, so it stops by itself, and the service that ran it is not told to end
      expect(await runConnector((line) => said.push(line), 0)).toBe(false)
    } finally {
      for (const sig of ['SIGTERM', 'SIGINT'] as const) for (const l of process.listeners(sig)) if (!had[sig].has(l)) process.removeListener(sig, l)
    }
    // It does not say what It did not say
    expect(said).not.toContain("this machine is not one of It's machines any more; stopping")
    expect(said).toContain('It would not take this machine for one of its machines, and did not say that it was revoked; stopping')
    expect(said.at(-1)).toBe('stopped')
    expect(process.exitCode).toBe(0)
    expect(existsSync(infoFile())).toBe(false)
  })

  test('a reopened agent that does not stop when it is asked to is ended, with the command it left running, before a connector whose machine was revoked says that it has stopped for that (#426)', async () => {
    const bin = mkdtempSync(path.join(os.tmpdir(), 'it-codex-bin-'))
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-held-'))
    made.push(bin, folder)
    // The agent notes that it was asked to stop and works on, and so does a command of its own, which does not hear the asking at all
    writeFileSync(
      path.join(bin, 'codex'),
      [
        '#!/bin/sh',
        `cat > ${bin}/given`,
        `trap 'echo asked >> ${bin}/asked' TERM`,
        `sh -c 'trap "" TERM; while :; do sleep 1; done' &`,
        `echo $! > ${bin}/command`,
        `echo $$ > ${bin}/agent`,
        'while :; do sleep 1; done',
        '',
      ].join('\n'),
      { mode: 0o755 },
    )
    process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`
    const pidIn = (name: string) => (existsSync(path.join(bin, name)) ? Number(readFileSync(path.join(bin, name), 'utf8')) : 0)
    const there = (pid: number) => pid > 0 && identity([pid]).has(pid)
    try {
      await start('socket', {}, () => noteConversation({ harness: 'codex', id: 'thread-1' }, folder))
      stand.closed.add('thread-1')
      stand.watching.get('machines:me')!({ wanted: ['codex'], wakes: [{ harness: 'codex', since: Date.now() - 60_000 }] })
      offered(click(1))
      await until(() => there(pidIn('agent')) && there(pidIn('command')), 30_000)
      const [agent, command] = [pidIn('agent'), pidIn('command')]
      // The machine is revoked while the agent works: It says so to the live connection, as it does when that asks for its next token
      stand.notKnown!(saidGone())
      // The connector stops by itself, and says that its machine is gone only once nothing it started is left
      expect(await ran).toBe(true)
      expect([there(agent), there(command)]).toEqual([false, false])
      // The agent was asked first, and went on: it was ended for that, as a run that a person stops is
      expect(existsSync(path.join(bin, 'asked'))).toBe(true)
      expect(said).toContain("this machine is not one of It's machines any more; stopping")
      expect(said.at(-1)).toBe('stopped')
    } finally {
      for (const pid of [pidIn('agent'), pidIn('command')]) if (there(pid)) process.kill(pid, 'SIGKILL')
    }
  }, 60_000)

  test('a connector that was asked to stop does not say that its machine is gone', async () => {
    stand.found = CONNECTED
    home = mkdtempSync(path.join(os.tmpdir(), 'it-connector-'))
    made.push(home)
    process.env.IT_HOME = home
    const had = { SIGTERM: new Set(process.listeners('SIGTERM')), SIGINT: new Set(process.listeners('SIGINT')) }
    const running = runConnector((line) => said.push(line), 0)
    const stopper = () => process.listeners('SIGTERM').find((l) => !had.SIGTERM.has(l)) as ((signal: string) => void) | undefined
    try {
      await until(() => existsSync(infoFile()) && stopper() !== undefined)
      stopper()!('SIGTERM')
      expect(await running).toBe(false)
    } finally {
      for (const sig of ['SIGTERM', 'SIGINT'] as const) for (const l of process.listeners(sig)) if (!had[sig].has(l)) process.removeListener(sig, l)
    }
  })

  /**
   * An app whose command runs until the test lets it end, with a conversation of its that is closed
   * and that It reopens. The add-on is a person's window, or the run's own: the test speaks for it.
   */
  const runsOf = async (harness: string, ids: string[]) => {
    const bin = mkdtempSync(path.join(os.tmpdir(), 'it-runs-bin-'))
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-held-'))
    made.push(bin, folder)
    const command = { 'claude-code': 'claude', opencode: 'opencode', hermes: 'hermes', pi: 'pi' }[harness]!
    writeFileSync(
      path.join(bin, command),
      `#!/bin/sh\ncat > ${bin}/given.$$\necho "$@" > ${bin}/args.$$\nmv ${bin}/given.$$ ${bin}/run-$(ls ${bin} | grep -c '^run-')\nwhile [ ! -e ${bin}/end-$$ ] && [ ! -e ${bin}/end ]; do sleep 0.05; done\n`,
      { mode: 0o755 },
    )
    process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`
    for (const key of ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME']) {
      process.env[key] = path.join(folder, key)
      mkdirSync(path.join(folder, key, 'opencode'), { recursive: true })
    }
    await start('socket', { wanted: [harness], found: [{ id: harness, version: '9.0.0', addon: 'connected' }] }, () => {
      for (const id of ids) noteConversation({ harness, id }, folder)
    })
    const me = (runs: unknown[] = []) => stand.watching.get('machines:me')!({ wanted: [harness], wakes: [{ harness, since: Date.now() - 60_000 }], runs })
    me()
    const given = () => readdirSync(bin).flatMap((f) => (/^run-\d+$/.test(f) ? [readFileSync(path.join(bin, f), 'utf8')] : []))
    /** The runs begun so far, once each has been given what it was reopened for. */
    const runs = () => given().length
    const pids = () => readdirSync(bin).flatMap((f) => (f.startsWith('args.') ? [{ pid: f.slice(5), args: readFileSync(path.join(bin, f), 'utf8') }] : []))
    const its = {
      bin,
      me,
      runs,
      given,
      /** Lets the run of one conversation end, or every run from now on. */
      end: (id?: string) => {
        if (id === undefined) return writeFileSync(path.join(bin, 'end'), '')
        for (const { pid, args } of pids()) if (args.includes(id)) writeFileSync(path.join(bin, `end-${pid}`), '')
      },
      over: (n: number) => until(() => said.filter((line) => line.includes('ended its reopened run')).length >= n, 20_000),
      press: (n: number, id = ids[0]!) => offered({ ...click(n), at: Date.now(), session: { harness, id } }),
      /** A copy of the add-on says its word for a conversation, as it does every second, and is given what is there for it. */
      asks: async (copy: string, id = ids[0]!, since?: number, there?: { ms: number; at: number; run: string }) =>
        (
          await local<{ clicks: { id: string; text: string; brief: string }[] }>(`/clicks?harness=${harness}&session=${id}`, {
            method: 'POST',
            body: {
              instance: copy,
              ...(there ? { there } : {}),
              addon: {
                api: 1,
                version: ADDONS[harness]!.build,
                delivery: true,
                idle: harness === 'claude-code' || harness === 'pi',
                ...(since ? { since } : {}),
              },
            },
          })
        )?.clicks ?? [],
      speaks: async (copy: string, id?: string, since?: number, there?: { ms: number; at: number; run: string }) =>
        (await its.asks(copy, id, since, there)).map((c) => c.id),
      /** The name of the latest run with It, which the run's own add-on says it is. */
      run: () => stand.calls.findLast((c) => c.name === 'machines:runBegan')!.args.run as string,
    }
    return its
  }
  const IDS: Record<string, string[]> = {
    opencode: ['ses_one', 'ses_two'],
    hermes: ['20261225_101010_abcd', '20261225_101011_abcd'],
    'claude-code': ['11111111-2222-4333-8444-555555555555'],
    pi: ['aaaaaaaa-2222-4333-8444-555555555555'],
  }
  /** What a window's add-on says of its being in a conversation, from the moment this is called on. */
  const comes = (run = '') => {
    const [on, at] = [performance.now(), Date.now()]
    return () => ({ ms: Math.round(performance.now() - on), at, run })
  }
  /** Says a word for a copy again and again, as an add-on does for as long as its app is open, until told to stop. What it was given is kept. */
  const keepsSpeaking = (say: () => Promise<string[]>) => {
    const got: string[] = []
    let on = true
    const over = (async () => {
      while (on) {
        got.push(...(await say()))
        await pause(300)
      }
    })()
    return {
      got,
      stop: () => {
        on = false
        return over
      },
    }
  }

  describe.skipIf(process.platform === 'win32')('what a run of It’s own leaves behind', () => {
    test.each(['opencode', 'hermes', 'claude-code', 'pi'])(
      'a click on a page of %s two seconds after the run it was last reopened for is over is reopened for then, and not half a minute later',
      async (harness) => {
        const app = await runsOf(harness, IDS[harness]!)
        app.press(1)
        await until(() => app.runs() === 1, 20_000)
        offered()
        // The add-on inside the run speaks for as long as the run goes on, and is gone with it
        await app.speaks('the-run', undefined, Date.now())
        await pause(500)
        await app.speaks('the-run', undefined, Date.now())
        app.end()
        await app.over(1)
        await pause(2000)
        const at = performance.now()
        app.press(2)
        // Left to what the run had said, it would be twenty seconds or thirty
        await until(() => app.runs() === 2, 15_000)
        expect(performance.now() - at).toBeLessThan(12_000)
        expect(app.given()[1]).toContain('[action click-2]')
      },
      60_000,
    )

    test.each(['opencode', 'hermes', 'claude-code'])(
      'a conversation of %s that a person opens while It runs it is not run a second time once that run is over, and their window is given the click once',
      async (harness) => {
        const app = await runsOf(harness, IDS[harness]!)
        app.press(1)
        await until(() => app.runs() === 1, 20_000)
        offered()
        const run = keepsSpeaking(() => app.speaks('the-run'))
        await pause(400)
        const window = keepsSpeaking(() => app.speaks('a-window'))
        await pause(600)
        await run.stop()
        app.end()
        await app.over(1)
        app.press(2)
        await until(() => window.got.includes('click-2'))
        offered()
        // Longer than an add-on that is gone is waited for
        await pause(5000)
        await window.stop()
        expect(app.runs()).toBe(1)
        expect(called('delivery:claim').filter((id) => id === 'click-2')).toHaveLength(1)
        expect(called('delivery:release')).toEqual([])
      },
      60_000,
    )

    test.each(['opencode', 'hermes'])(
      'a window of %s that a person opened while It ran its conversation holds back reopening after that run as any window does, also where it says nothing for a while',
      async (harness) => {
        const app = await runsOf(harness, IDS[harness]!)
        app.press(1)
        await until(() => app.runs() === 1, 20_000)
        offered()
        const run = keepsSpeaking(() => app.speaks('the-run', undefined, Date.now()))
        await pause(400)
        const window = keepsSpeaking(() => app.speaks('a-window', undefined, Date.now()))
        await pause(600)
        await run.stop()
        app.end()
        await app.over(1)
        // The computer is so busy, or the window so stopped, that it is not heard from now
        await window.stop()
        app.press(2)
        await pause(10_000)
        expect(app.runs()).toBe(1)
      },
      60_000,
    )

    test('an add-on that says its conversation’s new id in the very moment the run is over has it noted: a click on a page made under the old id reaches it, and nothing is run beside it', async () => {
      const app = await runsOf('hermes', IDS.hermes!)
      const [was, id] = IDS.hermes as [string, string]
      app.press(1)
      await until(() => app.runs() === 1, 20_000)
      offered()
      await app.speaks('a-window')
      app.end()
      await app.over(1)
      const addon = { api: 1, version: ADDONS.hermes!.build, delivery: true, idle: false }
      await local('/session', { method: 'POST', body: { harness: 'hermes', session: id, was, instance: 'a-window', addon } })
      await pause(700)
      const window = keepsSpeaking(() => app.speaks('a-window', id))
      app.press(2, was)
      await until(() => window.got.includes('click-2'))
      await pause(4000)
      await window.stop()
      expect(app.runs()).toBe(1)
    }, 60_000)

    test.each(['claude-code', 'pi'])(
      'a run of %s that was begun beside a window which had only been silent for a while is ended as soon as the window speaks, and the window is given the click, told that some of it may be done',
      async (harness) => {
        const app = await runsOf(harness, IDS[harness]!)
        const there = comes()
        const window = keepsSpeaking(() => app.speaks('a-window', undefined, undefined, there()))
        await pause(700)
        await window.stop()
        app.press(1)
        // Kept for the window at first, and given back as the window says nothing
        await until(() => app.runs() === 1, 20_000)
        const back = called('delivery:release').length
        const its = comes(app.run())
        await app.speaks('the-run', undefined, undefined, its())
        await pause(1000)
        await app.speaks('the-run', undefined, undefined, its())
        expect(called('delivery:release')).toHaveLength(back)
        offered()
        // The window goes on
        const at = performance.now()
        await app.speaks('a-window', undefined, undefined, there())
        await app.over(1)
        expect(performance.now() - at).toBeLessThan(5000)
        await until(() => called('delivery:release').length > back)
        expect(called('delivery:handedOff')).toEqual([])
        app.press(1)
        const texts: string[] = []
        const briefs: string[] = []
        const again = keepsSpeaking(async () => {
          const got = await app.asks('a-window', undefined, undefined, there())
          texts.push(...got.map((c) => c.text))
          briefs.push(...got.map((c) => c.brief))
          if (got.length) await local('/ack', { method: 'POST', body: { ids: got.map((c) => c.id) } })
          return got.map((c) => c.id)
        })
        await until(() => again.got.length > 0)
        offered()
        expect(again.got).toEqual(['click-1'])
        expect(texts[0]).toContain('[action click-1]')
        expect(texts[0]).toContain(WAS_CUT_OFF)
        // An idle Claude Code is given the short line alone
        const { WAS_CUT_OFF_BRIEF } = await import('./src/wake')
        expect(briefs[0]).toContain(WAS_CUT_OFF_BRIEF)
        // Told once: the next click is given as any is
        app.press(2)
        await until(() => again.got.includes('click-2'))
        expect(texts[1]).not.toContain(WAS_CUT_OFF)
        expect(briefs[1]).not.toContain(WAS_CUT_OFF_BRIEF)
        await again.stop()
        expect(app.runs()).toBe(1)
      },
      60_000,
    )

    /** A copy of the add-on has a request held open for a conversation, until it is told that there is something, or its app is gone (`gone`). What it was told is kept. */
    const holds = (copy: string, harness: string, there: { ms: number; at: number; run: string }, id = IDS[harness]![0]!) => {
      const addon = { api: 1, version: ADDONS[harness]!.build, delivery: true, idle: harness === 'claude-code' || harness === 'pi' }
      const body = JSON.stringify({ harness, instance: copy, addon, wait: 25_000, talks: [{ session: id, there }] })
      const { where, proof } = reach(JSON.parse(readFileSync(infoFile(), 'utf8')), 'POST', '/ring', body)
      const told: { rang?: string[]; over: boolean } = { over: false }
      const req = http.request({ ...where, path: '/ring', method: 'POST', agent: false, headers: { ...proof, 'content-type': 'application/json' } }, (res) => {
        let text = ''
        res.on('data', (piece) => (text += piece)).on('end', () => Object.assign(told, { over: true, rang: JSON.parse(text).rang }))
      })
      req.on('error', () => (told.over = true))
      req.end(body)
      return { told, gone: () => req.destroy() }
    }

    test.each(['claude-code', 'pi'])(
      'a run of %s beside a window gives way to it as well where the window’s first word is a request it has held open, which is answered once all that the run had is there again',
      async (harness) => {
        const app = await runsOf(harness, IDS[harness]!)
        const there = comes()
        await app.speaks('a-window', undefined, undefined, there())
        app.press(1)
        await until(() => app.runs() === 1, 20_000)
        const back = called('delivery:release').length
        offered()
        const window = holds('a-window', harness, there())
        await app.over(1)
        await until(() => called('delivery:release').length > back)
        // A later click is offered before the one the run had: the window is told of neither
        const session = { harness, id: IDS[harness]![0]! }
        const [one, two] = [1, 2].map((n) => ({ ...click(n), at: Date.now() - 10 + n, session }))
        offered(two!)
        await pause(700)
        const early = window.told.over ? holds('a-window', harness, there()) : window
        await pause(300)
        expect(early.told.rang ?? []).toEqual([])
        offered(one!, two!)
        await until(() => early.told.over)
        expect(early.told.rang).toEqual(IDS[harness])
        const got: string[] = []
        await until(async () => got.push(...(await app.speaks('a-window', undefined, undefined, there())).filter((id) => !got.includes(id))) > 1)
        expect(got).toEqual(['click-1', 'click-2'])
        expect(app.runs()).toBe(1)
      },
      60_000,
    )

    test('a window that has a request held open is told of nothing while a run gives way to it, also not of what the run’s own add-on was given and never took', async () => {
      const { app, there } = await besideWindow()
      const command = path.join(app.bin, 'pi')
      expect(existsSync(command)).toBe(true)
      app.press(2)
      const its = comes(app.run())
      await until(async () => (await app.speaks('the-run', undefined, undefined, its())).includes('click-2'))
      offered()
      // By now it is no longer the run's own to take before any other
      await pause(3200)
      const window = holds('a-window', 'pi', there())
      await until(() => said.some((line) => line.includes('is open after all')))
      expect(called('delivery:release')).not.toContain('click-2')
      expect(window.told).toEqual({ over: false })
      await app.over(1)
      await until(() => called('delivery:release').includes('click-2'))
      expect(window.told).toEqual({ over: false })
      window.gone()
    }, 60_000)

    test('a run whose own add-on has a request held open as it ends is seen to be gone: what is done after is run for within seconds', async () => {
      const app = await runsOf('opencode', IDS.opencode!)
      app.press(1)
      await until(() => app.runs() === 1, 20_000)
      offered()
      const its = comes(app.run())
      await app.speaks('the-run', undefined, Date.now(), its())
      const held = holds('the-run', 'opencode', its())
      await pause(1500)
      expect(held.told.over).toBe(false)
      app.end()
      held.gone()
      await app.over(1)
      app.press(2)
      const at = performance.now()
      await until(() => app.runs() === 2, 20_000)
      expect(performance.now() - at).toBeLessThan(6000)
    }, 60_000)

    test('a window opened in a run, which has only had a request held open since, is known to be there once the run is over: nothing is run beside it, and it is told of what is done then', async () => {
      const app = await runsOf('pi', IDS.pi!)
      app.press(1)
      await until(() => app.runs() === 1, 20_000)
      offered()
      const its = comes(app.run())
      await app.speaks('the-run', undefined, undefined, its())
      const there = comes()
      const window = holds('a-window', 'pi', there())
      await pause(1500)
      expect(window.told.over).toBe(false)
      expect(said.filter((line) => line.includes('is open after all'))).toEqual([])
      app.end()
      await app.over(1)
      app.press(2)
      await until(() => window.told.over)
      // Asked for once more where the end of the run alone had it look
      await until(async () => (await app.speaks('a-window', undefined, undefined, there())).includes('click-2'))
      await pause(4000)
      expect(app.runs()).toBe(1)
    }, 60_000)

    test('what a run’s own add-on was told of as the run ended goes to a window that is there at once, and is not kept for the run’s own first', async () => {
      const app = await runsOf('pi', IDS.pi!)
      app.press(1)
      await until(() => app.runs() === 1, 20_000)
      offered()
      const its = comes(app.run())
      await app.speaks('the-run', undefined, undefined, its())
      const run = holds('the-run', 'pi', its())
      await pause(300)
      const window = holds('a-window', 'pi', comes()())
      await pause(300)
      app.press(2)
      await until(() => run.told.over)
      const at = performance.now()
      expect(run.told.rang).toEqual(IDS.pi)
      expect(window.told.over).toBe(false)
      app.end()
      await until(() => window.told.over)
      expect(performance.now() - at).toBeLessThan(2700)
      expect(window.told.rang).toEqual(IDS.pi)
      expect(app.runs()).toBe(1)
    }, 60_000)

    /** A run is going in a conversation where a window was before it began, and has been silent since. */
    const besideWindow = async (harness = 'pi') => {
      const app = await runsOf(harness, IDS[harness]!)
      const there = comes()
      await app.speaks('a-window', undefined, undefined, there())
      app.press(1)
      await until(() => app.runs() === 1, 20_000)
      offered()
      const back = called('delivery:release').length
      return { app, there, back }
    }
    /** That run goes on, and does what it was reopened for. */
    const goesOn = async ({ app, back }: Awaited<ReturnType<typeof besideWindow>>) => {
      await pause(1500)
      expect(said.filter((line) => line.includes('is open after all'))).toEqual([])
      expect(called('delivery:release')).toHaveLength(back)
      app.end()
      await app.over(1)
      await until(() => called('delivery:handedOff').includes('click-1'))
    }

    test.each(['claude-code', 'pi'])(
      'a window of %s that comes back to a conversation from another while It runs it ends nothing: the run was right',
      async (harness) => {
        const its = await besideWindow(harness)
        // It went to another conversation, and has come back since the run began
        await its.app.speaks('a-window', 'another-conversation', undefined, comes()())
        const again = comes()
        await pause(300)
        await its.app.speaks('a-window', undefined, undefined, again())
        await goesOn(its)
      },
      60_000,
    )

    test('a window whose add-on does not say since when it has the conversation open, or of which that is so by one clock alone, ends nothing', async () => {
      const its = await besideWindow()
      await its.app.speaks('a-window')
      await its.app.speaks('a-window', undefined, undefined, { ...its.there(), at: Date.now() })
      await its.app.speaks('a-window', undefined, undefined, { ...its.there(), ms: 0 })
      // Nor does a run of It's own that says it was there
      await its.app.speaks('another-run', undefined, undefined, { ...its.there(), run: 'another' })
      await goesOn(its)
    }, 60_000)

    test('a run that has taken a further click is not ended for a window, since that click would be lost with it', async () => {
      const its = await besideWindow()
      its.app.press(2)
      const own = comes(its.app.run())
      await until(async () => (await its.app.speaks('the-run', undefined, undefined, own())).includes('click-2'))
      offered()
      await local('/ack', { method: 'POST', body: { ids: ['click-2'] } })
      await its.app.speaks('a-window', undefined, undefined, its.there())
      await goesOn(its)
    }, 60_000)

    test('a window that said nothing for a quarter of an hour, and one that the connector before this one had heard, end a run beside them as any does', async () => {
      const its = await besideWindow()
      const [now, wall, real] = [performance.now.bind(performance), Date.now, performance.now]
      try {
        performance.now = () => now() + 15 * 60_000
        Date.now = () => wall() + 15 * 60_000
        await its.app.speaks('a-window', undefined, undefined, { ...its.there(), at: wall() - 60_000 })
        await its.app.over(1)
      } finally {
        performance.now = real
        Date.now = wall
      }
      expect(said.filter((line) => line.includes('is open after all'))).toHaveLength(1)
      // The connector is replaced while the window is silent, and the next one runs its conversation
      await stop?.()
      stop = null
      stand.watching.clear()
      said.length = 0
      await start('socket', { wanted: ['pi'], found: [{ id: 'pi', version: '9.0.0', addon: 'connected' }] }, () => {}, home)
      its.app.me()
      its.app.press(1)
      await until(() => its.app.runs() === 2, 30_000)
      offered()
      await its.app.speaks('a-window', undefined, undefined, its.there())
      await its.app.over(1)
      expect(said.filter((line) => line.includes('is open after all'))).toHaveLength(1)
    }, 90_000)

    test('everything a run that gives way had goes back, and the window is given nothing until all of it is offered again, oldest first', async () => {
      const its = await besideWindow()
      const session = { harness: 'pi', id: IDS.pi![0]! }
      const [one, two, three] = [1, 2, 3].map((n) => ({ ...click(n), at: Date.now() - 10 + n, session }))
      // A second click was given to the run's add-on, which has not said that it has it
      offered(two!)
      const own = comes(its.app.run())
      await until(async () => (await its.app.speaks('the-run', undefined, undefined, own())).includes('click-2'))
      offered()
      const asks = () => its.app.speaks('a-window', undefined, undefined, its.there())
      expect(await asks()).toEqual([])
      // Its word that it has it comes as it is being ended, and a third click is made
      await local('/ack', { method: 'POST', body: { ids: ['click-2'] } })
      offered(three!)
      expect(await asks()).toEqual([])
      await its.app.over(1)
      await until(() => ['click-1', 'click-2'].every((id) => called('delivery:release').slice(its.back).includes(id)))
      expect(called('delivery:handedOff')).toEqual([])
      // Offered again one after the other
      offered(two!, three!)
      await pause(700)
      expect(await asks()).toEqual([])
      offered(one!, two!, three!)
      const got: string[] = []
      await until(async () => got.push(...(await asks()).filter((id) => !got.includes(id))) > 2)
      expect(got).toEqual(['click-1', 'click-2', 'click-3'])
      expect(its.app.runs()).toBe(1)
    }, 60_000)

    test('a window whose last turn was stopped has the run give way as well: what the run had waits with what to do said on its page, and comes with the next message, with word of the run', async () => {
      const { app, there } = await besideWindow('claude-code')
      const heldFor = (why: string) => stand.calls.filter((c) => c.name === 'delivery:holdBack' && c.args.why === why).flatMap((c) => c.args.ids as string[])
      const asks = async (refuses?: string) =>
        (
          await local<{ clicks: { id: string; text: string }[] }>(`/clicks?harness=claude-code&session=${IDS['claude-code']![0]}`, {
            method: 'POST',
            body: {
              instance: 'a-window',
              there: there(),
              addon: { api: 1, version: ADDONS['claude-code']!.build, delivery: true, idle: true },
              ...(refuses ? { refuses } : {}),
            },
          })
        )?.clicks ?? []
      expect(await asks('stopped')).toEqual([])
      await app.over(1)
      await until(() => called('delivery:release').includes('click-1'))
      const session = { harness: 'claude-code', id: IDS['claude-code']![0]! }
      const [one, two] = [1, 2].map((n) => ({ ...click(n), at: Date.now() - 10 + n, session }))
      offered(one!, two!)
      await until(async () => {
        expect(await asks('stopped')).toEqual([])
        return heldFor(CLAUDE_STOPPED).length === 2
      })
      expect(heldFor(CLAUDE_STOPPED)).toEqual(['click-1', 'click-2'])
      const got: { id: string; text: string }[] = []
      await until(async () => got.push(...(await asks()).filter((c) => !got.some((g) => g.id === c.id))) > 1)
      expect(got.map((c) => c.id)).toEqual(['click-1', 'click-2'])
      expect(got.some((c) => c.text.includes(WAS_CUT_OFF))).toBe(true)
      expect(called('delivery:handedOff')).toEqual([])
      expect(app.runs()).toBe(1)
    }, 60_000)

    test('a window that goes on under a new id as the run gives way to it, by /clear, is given what is done in the conversation from before once it goes back to that one', async () => {
      const app = await runsOf('claude-code', IDS['claude-code']!)
      // A run that does not end when it is asked to: it is ended by force, a second later
      const command = path.join(app.bin, 'claude')
      writeFileSync(command, readFileSync(command, 'utf8').replace('#!/bin/sh\n', "#!/bin/sh\ntrap '' TERM INT HUP\n"), { mode: 0o755 })
      const there = comes()
      await app.speaks('a-window', undefined, undefined, there())
      app.press(1)
      await until(() => app.runs() === 1, 20_000)
      offered()
      await app.speaks('a-window', undefined, undefined, there())
      expect(said.filter((line) => line.includes('is open after all'))).toHaveLength(1)
      const [old, next] = [IDS['claude-code']![0]!, '22222222-2222-4333-8444-555555555555']
      const addon = { api: 1, version: ADDONS['claude-code']!.build, delivery: true, idle: true }
      await local('/session', { method: 'POST', body: { harness: 'claude-code', session: next, was: old, instance: 'a-window', addon, there: there() } })
      expect(said.filter((line) => line.includes('ended its reopened run'))).toEqual([])
      // It goes on there while the run ends, and until all that the run had is given back
      const cleared = keepsSpeaking(() => app.speaks('a-window', next, undefined, there()))
      await app.over(1)
      await until(() => called('delivery:release').includes('click-1'))
      await pause(1000)
      await cleared.stop()
      const [now, real] = [performance.now.bind(performance), performance.now]
      try {
        performance.now = () => now() + 16_000
        const again = comes()
        const back = keepsSpeaking(() => app.speaks('a-window', undefined, undefined, again()))
        await pause(500)
        app.press(2)
        await until(() => back.got.includes('click-2'), 8000)
        await back.stop()
      } finally {
        performance.now = real
      }
      expect(app.runs()).toBe(1)
    }, 60_000)

    test('a window that a person opened in a run whose own add-on never spoke goes on as listening once the run is over: what is done in that very moment is kept for it', async () => {
      const app = await runsOf('pi', IDS.pi!)
      app.press(1)
      await until(() => app.runs() === 1, 20_000)
      offered()
      const there = comes()
      await app.speaks('a-window', undefined, undefined, there())
      app.end()
      await app.over(1)
      app.press(2)
      // Its next word comes a while after, as on a busy computer
      await pause(2000)
      expect(await app.speaks('a-window', undefined, undefined, there())).toEqual(['click-2'])
      expect(app.runs()).toBe(1)
    }, 60_000)

    test('a window of OpenCode that is first heard from in a run whose own add-on never spoke is known for a window by its own word, and nothing is run beside it once it is silent', async () => {
      const app = await runsOf('opencode', IDS.opencode!)
      app.press(1)
      await until(() => app.runs() === 1, 20_000)
      offered()
      await app.speaks('a-window', undefined, Date.now(), comes()())
      app.end()
      await app.over(1)
      app.press(2)
      await pause(9000)
      expect(app.runs()).toBe(1)
    }, 60_000)

    test('an OpenCode that a person opens in the very second the run is over, which names no conversation yet, holds back reopening for as long as it is open', async () => {
      const app = await runsOf('opencode', IDS.opencode!)
      app.press(1)
      await until(() => app.runs() === 1, 20_000)
      offered()
      await app.speaks('the-run', undefined, Date.now())
      app.end()
      await app.over(1)
      const open = keepsSpeaking(async () => {
        const addon = { api: 1, version: ADDONS.opencode!.build, delivery: true, idle: false, since: Date.now() }
        await local('/addon', { method: 'POST', body: { harness: 'opencode', instance: 'a-window', addon } })
        return []
      })
      app.press(2)
      await pause(6000)
      expect(app.runs()).toBe(1)
      await open.stop()
    }, 60_000)

    test('an OpenCode that was open before the run, and is heard from in its conversation only then, is not taken for the run’s own, however long it is silent after', async () => {
      const app = await runsOf('opencode', IDS.opencode!)
      const before = Date.now()
      app.press(1)
      await until(() => app.runs() === 1, 20_000)
      offered()
      // It says that it began before the run did, as one on a computer that was asleep meanwhile
      await app.speaks('a-window', undefined, before - 5000)
      app.end()
      await app.over(1)
      app.press(2)
      await pause(6000)
      expect(app.runs()).toBe(1)
    }, 60_000)

    test('an app that the run left running, as a server its agent started, holds back reopening for as long as its add-on speaks', async () => {
      const app = await runsOf('opencode', IDS.opencode!)
      app.press(1)
      await until(() => app.runs() === 1, 20_000)
      offered()
      const left = keepsSpeaking(() => app.speaks('left-running'))
      await pause(500)
      app.end()
      await app.over(1)
      await pause(4000)
      app.press(2)
      await until(() => left.got.includes('click-2'))
      await pause(4000)
      expect(app.runs()).toBe(1)
      await left.stop()
    }, 60_000)

    test('two runs of one app at once: the end of one takes back nothing of the other, and both conversations are reopened soon after the last is over', async () => {
      const [one, two] = IDS.opencode as [string, string]
      const app = await runsOf('opencode', [one, two])
      offered(
        { ...click(1), at: Date.now(), session: { harness: 'opencode', id: one } },
        { ...click(2), at: Date.now(), session: { harness: 'opencode', id: two } },
      )
      await until(() => app.runs() === 2, 20_000)
      offered()
      await app.speaks('run-one', one)
      const other = keepsSpeaking(() => app.speaks('run-two', two))
      app.end(one)
      await app.over(1)
      app.press(3, one)
      await pause(5000)
      expect(app.runs()).toBe(2)
      await other.stop()
      app.end()
      await app.over(2)
      await until(() => app.runs() === 3, 15_000)
      expect(app.given()[2]).toContain('[action click-3]')
    }, 60_000)

    test('clicks made during a run that its add-on never took come back as it ends, and go together, each once and in order, to the next', async () => {
      const app = await runsOf('opencode', IDS.opencode!)
      app.press(1)
      await until(() => app.runs() === 1, 20_000)
      await app.speaks('the-run')
      const session = { harness: 'opencode', id: IDS.opencode![0]! }
      const waiting = [
        { ...click(2), at: Date.now() - 2, session },
        { ...click(3), at: Date.now() - 1, session },
      ]
      offered(...waiting)
      await until(() => called('delivery:claim').includes('click-3'))
      offered()
      app.end()
      await app.over(1)
      // At once, and not once an add-on that has stopped asking has been waited for
      await until(() => called('delivery:release').includes('click-3'), 2500)
      expect(called('delivery:release').sort()).toEqual(['click-2', 'click-3'])
      offered(...waiting)
      await until(() => app.runs() === 2, 15_000)
      offered()
      const text = app.given()[1]!
      expect(text.indexOf('[action click-2]')).toBeGreaterThan(-1)
      expect(text.indexOf('[action click-3]')).toBeGreaterThan(text.indexOf('[action click-2]'))
      await until(() => called('delivery:handedOff').includes('click-3'))
      expect(app.runs()).toBe(2)
      expect(called('delivery:handedOff').filter((id) => id === 'click-2')).toHaveLength(1)
    }, 60_000)

    test('what was kept for the add-on of a run that the person stops goes back to It, which gives it to nobody, and what they do two seconds later is reopened for', async () => {
      const app = await runsOf('opencode', IDS.opencode!)
      app.press(1)
      await until(() => app.runs() === 1, 20_000)
      await app.speaks('the-run')
      app.press(2)
      await until(() => called('delivery:claim').includes('click-2'))
      offered()
      const run = stand.calls.find((c) => c.name === 'machines:runBegan')!.args.run
      app.me([{ harness: 'opencode', sessionId: IDS.opencode![0], stop: true, run }])
      await app.over(1)
      await until(() => called('delivery:release').includes('click-2'), 2500)
      await pause(2000)
      app.end()
      app.press(3)
      await until(() => app.runs() === 2, 15_000)
      expect(app.given()[1]).toContain('[action click-3]')
      expect(app.given()[1]).not.toContain('[action click-2]')
      expect(app.given()[1]).toContain(WAS_STOPPED)
    }, 60_000)

    test('a connector that takes the place of another takes no add-on it hears from for that of a run it did not begin', async () => {
      const app = await runsOf('opencode', IDS.opencode!)
      const was = home
      app.press(1)
      await until(() => app.runs() === 1, 20_000)
      offered()
      await app.speaks('the-run')
      await stop?.()
      stop = null
      stand.watching.clear()
      await start('socket', { wanted: ['opencode'], found: [{ id: 'opencode', version: '9.0.0', addon: 'connected' }] }, () => {}, was)
      app.me()
      await app.speaks('the-run')
      app.press(2)
      await pause(6000)
      expect(app.runs()).toBe(1)
    }, 60_000)
  })

  test('a click whose reopening failed is put in Codex’s queue at once when its conversation is opened, without waiting out the pause', async () => {
    await start()
    stand.closed.add('thread-1')
    stand.watching.get('machines:me')!({ wanted: ['codex'], wakes: [{ harness: 'codex', since: Date.now() - 60_000 }] })
    offered(click(1))
    await until(() => stand.calls.some((c) => c.name === 'delivery:release'))
    await settled()
    expect(stand.codex).toEqual([])
    // The person opens the conversation in Codex. The click is still on offer, and the pause before the next reopening has ten seconds to run.
    stand.closed.clear()
    stand.unknown.clear()
    stand.profiles = true
    offered(click(1))
    await until(() => stand.codex.length === 1)
    expect(stand.codex[0]!.args).toContain('--thread=thread-1')
  })

  // Claude Code wrote of the conversation a moment ago: which is a window at work, or one that was just closed
  test.skipIf(process.platform === 'win32').each([
    ['is reopened for at once where Claude Code has taken away its note of having it open', 'closed', true],
    ['waits until it is quiet where that note is there', 'open', false],
    ['waits until it is quiet where Claude Code keeps no notes', 'unknown', false],
    ['waits until it is quiet where its note went before that, taken away by another Claude Code', 'lost', false],
    ['waits until it is quiet where its note went just then and what it wrote last is a turn’s and not a closing', 'at work', false],
    ['waits until it is quiet where it was closed with `claude -p`, which a script may carry on in a moment', 'a step', false],
  ] as const)(
    'a click for a Claude Code conversation that was written to a moment ago %s',
    async (_, notes, atOnce) => {
      const bin = mkdtempSync(path.join(os.tmpdir(), 'it-claude-bin-'))
      const folder = mkdtempSync(path.join(os.tmpdir(), 'it-held-'))
      made.push(bin, folder)
      writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\ncat > ${bin}/given\n`, { mode: 0o755 })
      process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`
      await start('socket', { wanted: ['claude-code'], found: [{ id: 'claude-code', version: '2.1.400', addon: 'connected' }] }, () =>
        noteConversation({ harness: 'claude-code', id: CLAUDE_ID }, folder),
      )
      stand.watching.get('machines:me')!({ wanted: ['claude-code'], wakes: [{ harness: 'claude-code', since: Date.now() - 60_000 }] })
      const claude = process.env.CLAUDE_CONFIG_DIR!
      mkdirSync(path.join(claude, 'projects', 'here'), { recursive: true })
      writeFileSync(
        path.join(claude, 'projects', 'here', `${CLAUDE_ID}.jsonl`),
        `{"type":"user","entrypoint":"${notes === 'a step' ? 'sdk-cli' : 'cli'}"}\n{"type":"${notes === 'at work' ? 'assistant' : 'cost-state'}"}\n`,
      )
      if (notes !== 'unknown') {
        mkdirSync(path.join(claude, 'sessions'))
        const sessionId = notes === 'open' ? CLAUDE_ID : randomUUID()
        writeFileSync(path.join(claude, 'sessions', '1.json'), JSON.stringify({ pid: 1, sessionId, startedAt: Date.now(), kind: 'interactive' }))
        if (notes === 'lost') utimesSync(path.join(claude, 'sessions'), new Date(), new Date(Date.now() - 5000))
      }
      offered(blocked(1))
      if (atOnce) return until(() => existsSync(path.join(bin, 'given')), 8000)
      await pause(8000)
      expect(existsSync(path.join(bin, 'given'))).toBe(false)
    },
    40_000,
  )

  test('what this machine gave up on for a conversation is tried again when that conversation is heard from, and It is asked to give back what was set aside', async () => {
    await start()
    stand.closed.add('thread-1')
    stand.watching.get('machines:me')!({ wanted: ['codex'], wakes: [{ harness: 'codex', since: Date.now() - 60_000 }] })
    // Its reopening comes to nothing (this machine was never told its folder), and the pause before the next try has begun
    offered(click(1))
    await until(() => stand.calls.some((c) => c.name === 'delivery:release'))
    await settled()
    const tries = () => stand.calls.filter((c) => c.name === 'machines:wakeFailed').length
    expect(tries()).toBe(1)
    // The person opens the conversation in Codex, and a hook of its turn says so
    stand.calls.length = 0
    await local('/session', { method: 'POST', body: { harness: 'codex', session: 'thread-1' } })
    await until(() => stand.calls.some((c) => c.name === 'delivery:unpark'))
    expect(stand.calls.find((c) => c.name === 'delivery:unpark')!.args).toEqual({ for: { harness: 'codex', id: 'thread-1' } })
    // And the click, still on offer, is tried at once: no pause is waited out
    offered(click(1))
    await until(() => tries() === 1 || stand.codex.length === 1)
    expect(tries() + stand.codex.length).toBe(1)
  })

  test('one whose claim is answered after the waiter began is given back, and never reaches Codex', async () => {
    await start()
    let answerClaim: (ids: string[]) => void = () => {}
    stand.answer = (name) => (name === 'delivery:claim' ? new Promise<string[]>((r) => (answerClaim = r)) : undefined)
    offered(click(7))
    await until(() => called('delivery:claim').includes('click-7'))
    expect(await waitingFor(7)).toMatchObject({ ok: true })
    answerClaim(['click-7'])
    await until(() => called('delivery:release').includes('click-7'))
    await settled()
    expect(stand.codex).toEqual([])
  })

  test('one that Codex’s command already has is given to the waiter as well, and a refusal by the command is then no failure', async () => {
    await start()
    offered(click(5))
    await until(() => stand.codex.length === 1)
    // The command has been started and has not answered: the waiter is given the click itself
    expect((await waitingFor(5))?.clicks?.map((c) => c.id)).toEqual(['click-5'])
    stand.codex[0]!.end(Object.assign(new Error('refused'), { code: 1 }))
    await settled()
    // Nothing is given back or set aside from here: the waiter has it, and says so to It itself
    expect(called('delivery:release')).toEqual([])
    expect(called('delivery:park')).toEqual([])
  })

  const turn = (n: number, busy: boolean) => local('/session', { method: 'POST', body: { harness: 'codex', session: `thread-${n}`, busy } })

  test.each([-60_000, 60_000])('a first observation is fresh for a running Codex turn when the host clock differs by %i milliseconds', async (skew) => {
    await start()
    await turn(6, true)
    offered({ ...click(6), at: Date.now() + skew })
    await until(() => called('delivery:claim').includes('click-6'))
    expect(stand.codex).toEqual([])
    expect((await local<{ clicks: { id: string }[] }>('/clicks?harness=codex&session=thread-6'))?.clicks.map((c) => c.id)).toEqual(['click-6'])
  })

  test('new clicks stay fresh after the observation table fills with clicks taken elsewhere', async () => {
    standIn()
    await start()
    // An unconnected app leaves the observations here without this connector confirming any.
    const elsewhere = Array.from({ length: 5000 }, (_, n) => ({ ...click(n + 100), session: { harness: 'other', id: 'elsewhere' } }))
    offered(...elsewhere)
    await pass()
    offered()
    await pass()
    expect(called('delivery:handedOff')).toEqual([])
    await turn(6, true)
    offered(click(6))
    await until(() => called('delivery:claim').includes('click-6'))
    expect(stand.codex).toEqual([])
    expect((await local<{ clicks: { id: string }[] }>('/clicks?harness=codex&session=thread-6'))?.clicks.map((c) => c.id)).toEqual(['click-6'])
  })

  test('repeated offers keep their first observation after the local wall clock is corrected backwards', async () => {
    await start()
    await turn(6, true)
    const first = { ...click(6), at: Date.now() + 60_000 }
    const elapsed = performance.now()
    // The first claim loses a race, so the same click is offered again later.
    stand.answer = (name) => (name === 'delivery:claim' ? [] : undefined)
    offered(first)
    await until(() => called('delivery:claim').includes('click-6'))
    await settled()
    stand.answer = null
    const wall = vi.spyOn(Date, 'now').mockReturnValue(Date.now() - 120_000)
    const monotonic = vi.spyOn(performance, 'now').mockReturnValue(elapsed + 9_000)
    try {
      offered(first)
      await until(() => stand.codex.length === 1)
      expect((await local<{ clicks: { id: string }[] }>('/clicks?harness=codex&session=thread-6'))?.clicks).toEqual([])
    } finally {
      wall.mockRestore()
      monotonic.mockRestore()
    }
  })

  test.each([
    { harness: 'codex', id: 'thread-6' },
    { harness: 'pi', id: 'thread-7' },
  ])('a pending click gets a fresh hook window when its page moves from $harness:$id to another conversation', async (session) => {
    standIn()
    await start()
    await turn(7, true)
    stand.closed.add('thread-6')
    const first = { ...click(6), session }
    const elapsed = performance.now()
    offered(first)
    await pass()
    expect(called('delivery:claim')).toEqual([])
    // The same click is offered to the new owner after its old hook window has expired.
    const monotonic = vi.spyOn(performance, 'now').mockReturnValue(elapsed + 9_000)
    try {
      offered({ ...first, session: { harness: 'codex', id: 'thread-7' } })
      await until(() => called('delivery:claim').includes('click-6'))
      expect((await local<{ clicks: { id: string }[] }>('/clicks?harness=codex&session=thread-7'))?.clicks.map((c) => c.id)).toEqual(['click-6'])
      expect(stand.codex).toEqual([])
    } finally {
      monotonic.mockRestore()
    }
  })

  /** The first observation happened before the routing pass, which now runs past its hook window. */
  const offeredEarlier = (...clicks: ReturnType<typeof click>[]) => {
    const time = vi.spyOn(performance, 'now').mockReturnValue(performance.now() - 9_000)
    offered(...clicks)
    time.mockRestore()
  }
  /** Offers a click, lets Codex's command take it, and waits until It has been told so. */
  const takenByTheQueue = async (n: number) => {
    const commands = stand.codex.length
    offeredEarlier(click(n))
    await until(() => stand.codex.length === commands + 1)
    stand.codex[commands]!.end()
    await until(() => called('delivery:handedOff').includes(`click-${n}`))
    // It has stopped having the click down as waiting, so only the connector can still give it to anyone
    offered()
  }

  test('a Codex turn that ended with no hook to say so, its Codex closed in the middle of it, is not taken for running', async () => {
    await start()
    // A hook says a turn has begun, and none ever says that it ended: the person interrupted it and quit Codex
    await turn(1, true)
    stand.closed.add('thread-1')
    stand.watching.get('machines:me')!({ wanted: ['codex'], wakes: [{ harness: 'codex', since: Date.now() - 60_000 }] })
    offered(click(1))
    // The click goes the way of a closed conversation at once, which here ends at its folder not
    // being known. Kept for the hook of a turn that is not running, that came a minute later.
    await until(() => stand.calls.some((c) => c.name === 'machines:wakeFailed'), 5000)
    expect(stand.codex).toEqual([])
  })

  const holdsBack = () => stand.calls.filter((c) => c.name === 'delivery:holdBack').map((c) => c.args)

  test('a click for an open Codex conversation whose last turn was interrupted is not put in Codex’s queue, and its page says what brings it on', async () => {
    await start()
    // No hook was ever heard from the conversation, as where the person has not approved them: Codex's own file says the turn was interrupted
    codexKept(8, 'task_started', 'turn_aborted')
    offered(click(8))
    await until(() => holdsBack().length === 1)
    expect(holdsBack()).toEqual([{ ids: ['click-8'], why: CODEX_INTERRUPTED }])
    expect(CODEX_INTERRUPTED).toContain('send it a message there')
    expect(CODEX_INTERRUPTED.length).toBeLessThanOrEqual(300)
    await until(() => said.some((line) => line.includes('its last turn was interrupted')))
    // Looked at again, it is still not Codex's, nor anybody's: nothing says that the agent has it
    offered({ ...click(8), heldBack: CODEX_INTERRUPTED })
    await settled()
    expect(stand.codex).toEqual([])
    expect(called('delivery:claim')).toEqual([])
    expect(called('delivery:handedOff')).toEqual([])
    expect(holdsBack().length).toBe(1)
    // The person's next message begins a turn, which Codex writes down: its queue takes the click behind that turn, and the page is told it waits no more
    codexKept(8, 'task_started', 'turn_aborted', 'task_started')
    offered({ ...click(8), heldBack: CODEX_INTERRUPTED })
    await until(() => stand.codex.length === 1)
    expect(holdsBack()[1]).toEqual({ ids: ['click-8'], why: null })
  })

  describe('a Claude Code that takes nothing from its add-on until the person has sent it something', () => {
    const session = { harness: 'claude-code', id: CLAUDE_ID }
    const made = (n: number) => ({ ...click(n), at: Date.now() - 100 + n, session })
    const asks = async (refuses?: string, instance = 'a-window') =>
      (
        await local<{ clicks: { id: string }[] }>(`/clicks?harness=claude-code&session=${CLAUDE_ID}`, {
          method: 'POST',
          body: { instance, addon: { api: 1, version: ADDONS['claude-code']!.build, delivery: true, idle: true }, ...(refuses ? { refuses } : {}) },
        })
      )?.clicks.map((c) => c.id)
    const begin = () => start('socket', { wanted: ['claude-code'], found: [{ id: 'claude-code', version: '2.1.400', addon: 'connected' }] })

    test('has the click it was given back at It, whose page says to send it a message, and is given everything once and in order after that', async () => {
      await begin()
      await asks()
      offered(made(1))
      await until(async () => (await asks())?.includes('click-1') === true)
      // Its app refused it
      expect(await asks('stopped')).toEqual([])
      await until(() => called('delivery:release').includes('click-1'))
      expect(called('delivery:handedOff')).toEqual([])
      offered(made(1))
      await until(async () => {
        await asks('stopped')
        return holdsBack().length === 1
      })
      expect(holdsBack()).toEqual([{ ids: ['click-1'], why: CLAUDE_STOPPED }])
      expect(CLAUDE_STOPPED).toContain('send it a message there')
      expect(CLAUDE_STOPPED.length).toBeLessThanOrEqual(300)
      await until(() => said.some((line) => line.includes('its last turn was stopped')))
      // A second one is not taken either: its page says the same at once
      const claims = called('delivery:claim').length
      offered({ ...made(1), heldBack: CLAUDE_STOPPED }, made(2))
      await until(async () => {
        await asks('stopped')
        return holdsBack().length === 2
      })
      expect(holdsBack()[1]).toEqual({ ids: ['click-2'], why: CLAUDE_STOPPED })
      expect(called('delivery:claim')).toHaveLength(claims)
      // The person has sent it something
      const got: string[] = []
      await until(async () => {
        for (const id of (await asks()) ?? []) if (!got.includes(id)) got.push(id)
        return got.length === 2
      })
      expect(got).toEqual(['click-1', 'click-2'])
      expect(called('delivery:release')).toEqual(['click-1'])
    }, 30_000)

    test('is given nothing after a click that was given back until that one is offered again', async () => {
      await begin()
      await asks()
      offered(made(1))
      await until(async () => (await asks())?.includes('click-1') === true)
      await asks('stopped')
      await until(() => called('delivery:release').includes('click-1'))
      // The person's turn begins at once, and what It offers has yet to show the first again
      offered(made(2))
      for (let i = 0; i < 3; i++) {
        expect(await asks()).toEqual([])
        await pause(200)
      }
      offered(made(1), made(2))
      const got: string[] = []
      await until(async () => {
        for (const id of (await asks()) ?? []) if (!got.includes(id)) got.push(id)
        return got.length === 2
      })
      expect(got).toEqual(['click-1', 'click-2'])
    }, 30_000)

    test('is given nothing after a click that It could not be given back, until it has taken it and offers it again', async () => {
      await begin()
      await asks()
      offered(made(1))
      await until(async () => (await asks())?.includes('click-1') === true)
      let fails = true
      stand.answer = (name) => {
        if (name === 'delivery:release' && fails) throw new Error('It did not answer in time, so whether that went through is not known.')
        return undefined
      }
      await asks('stopped')
      offered(made(2))
      // They send it something at once, and the line to It is still gone for longer than one that was taken back is waited for
      const end = performance.now() + 6500
      while (performance.now() < end) {
        expect(await asks()).toEqual([])
        await pause(300)
      }
      fails = false
      const tries = called('delivery:release').length
      expect(tries).toBeGreaterThan(3)
      await until(() => called('delivery:release').length > tries)
      expect(await asks()).toEqual([])
      offered(made(1), made(2))
      const got: string[] = []
      await until(async () => {
        for (const id of (await asks()) ?? []) if (!got.includes(id)) got.push(id)
        return got.length === 2
      })
      expect(got).toEqual(['click-1', 'click-2'])
      const told = called('delivery:release').length
      await pause(1500)
      expect(called('delivery:release')).toHaveLength(told)
    }, 30_000)

    test('is given them in a second window it is open in, which was not stopped, and what that one is being given is not taken back', async () => {
      await begin()
      await asks()
      offered(made(1))
      await until(async () => (await asks(undefined, 'another'))?.includes('click-1') === true)
      expect(await asks('stopped')).toEqual([])
      offered(made(1), made(2))
      await until(async () => {
        await asks('stopped')
        return (await asks(undefined, 'another'))?.includes('click-2') === true
      })
      expect(called('delivery:release')).toEqual([])
      expect(holdsBack()).toEqual([])
    }, 30_000)

    test('is given nothing itself while a second window it is open in takes them, though it asks first', async () => {
      await begin()
      await asks(undefined, 'another')
      await asks('stopped')
      offered(made(1))
      await until(async () => {
        expect(await asks('stopped')).toEqual([])
        return called('delivery:claim').includes('click-1')
      })
      await pause(50)
      expect(await asks('stopped')).toEqual([])
      expect(await asks(undefined, 'another')).toEqual(['click-1'])
    }, 30_000)

    test('is given them in a second window whose add-on asks for nothing and has a request held open, however long the first goes on saying that it takes none', async () => {
      await begin()
      await asks(undefined, 'another')
      const addon = { api: 1, version: ADDONS['claude-code']!.build, delivery: true, idle: true }
      const rang: string[] = []
      void local<{ rang?: string[] }>('/ring', {
        method: 'POST',
        body: { harness: 'claude-code', instance: 'another', addon, wait: 25_000, talks: [{ session: CLAUDE_ID }] },
        timeoutMs: 30_000,
      }).then((got) => rang.push(...(got?.rang ?? [])))
      // Longer than an add-on that asks every second counts as listening after its last word
      for (const end = performance.now() + 6500; performance.now() < end; await pause(500)) expect(await asks('stopped')).toEqual([])
      offered(made(1))
      await until(async () => {
        expect(await asks('stopped')).toEqual([])
        return rang.length > 0
      })
      expect(rang).toEqual([CLAUDE_ID])
      expect(await asks(undefined, 'another')).toEqual(['click-1'])
      expect(holdsBack()).toEqual([])
      expect(called('delivery:release')).toEqual([])
    }, 30_000)

    test('is not said to refuse by a word this connector does not know, nor once its window is gone', async () => {
      await begin()
      await asks()
      offered(made(1))
      await until(async () => (await asks('a word of a later add-on'))?.includes('click-1') === true)
      expect(called('delivery:release')).toEqual([])
      await asks('stopped')
      offered({ ...made(2), heldBack: CLAUDE_STOPPED })
      await asks('stopped')
      await pause(300)
      expect(holdsBack().filter((h) => h.why === null)).toEqual([])
      // Closed, it is heard from no more: whatever becomes of the click, its page does not go on saying to send a message there
      await until(() => holdsBack().some((h) => h.why === null && h.ids.includes('click-2')), 9000)
    }, 30_000)
  })

  test('one made in a Codex turn that a hook said was running, and that was interrupted since, waits for the next turn and is handed to its hook', async () => {
    await start()
    await turn(8, true)
    // The person presses Esc: no hook says so, and Codex's own file does
    codexKept(8, 'task_started', 'turn_aborted')
    offered(click(8))
    await until(() => holdsBack().length === 1)
    expect(holdsBack()).toEqual([{ ids: ['click-8'], why: CODEX_INTERRUPTED }])
    await settled()
    // Not claimed for a hook of the turn that is over, which would keep it a minute and then give it to the queue
    expect(called('delivery:claim')).toEqual([])
    expect(stand.codex).toEqual([])
    // Their next message there begins a turn, as its first hook says before Codex has written of it
    await new Promise((r) => setTimeout(r, 30))
    await turn(8, true)
    offered({ ...click(8), heldBack: CODEX_INTERRUPTED })
    await until(() => called('delivery:claim').includes('click-8'))
    expect((await local<{ clicks: { id: string }[] }>('/clicks?harness=codex&session=thread-8'))?.clicks.map((c) => c.id)).toEqual(['click-8'])
    expect(stand.codex).toEqual([])
  })

  test('a click that stood in line for Codex’s queue while the person interrupted the turn is not put in it, and its page says what brings it on', async () => {
    await start()
    codexKept(8, 'task_started', 'task_complete')
    // The first click is with Codex's command, and the second stands in line behind it
    offered(click(8))
    await until(() => stand.codex.length === 1)
    const second = { ...click(9), session: { harness: 'codex', id: 'thread-8' } }
    offered(click(8), second)
    await settled()
    expect(stand.codex.length).toBe(1)
    // The person presses Esc before the second has its turn in line
    codexKept(8, 'task_started', 'task_complete', 'task_started', 'turn_aborted')
    stand.codex[0]!.end()
    await until(() => called('delivery:handedOff').includes('click-8'))
    offered(second)
    await until(() => holdsBack().length === 1)
    expect(holdsBack()).toEqual([{ ids: ['click-9'], why: CODEX_INTERRUPTED }])
    await settled()
    expect(stand.codex.length).toBe(1)
    expect(called('delivery:handedOff')).not.toContain('click-9')
  })

  test('a Codex turn that ended by itself, or one that is running, still has its click put in Codex’s queue or kept for its hook', async () => {
    await start()
    codexKept(8, 'task_started', 'turn_aborted', 'task_started', 'task_complete')
    offered(click(8))
    await until(() => stand.codex.length === 1)
    await turn(6, true)
    codexKept(6, 'turn_aborted', 'task_started')
    offered(click(8), click(6))
    await until(() => called('delivery:claim').includes('click-6'))
    expect(holdsBack()).toEqual([])
  })

  test('more than one answer can carry is given to a waiter over several askings, each click once and none lost', async () => {
    standIn()
    await start()
    expect(await turn(6, true)).toEqual({ ok: true })
    // Thirty-four clicks that each carry as much as a click may, taken by Codex’s queue behind the turn that is running
    const carried = JSON.stringify('x'.repeat(31_000))
    const ids: string[] = []
    // A failed wait says how far the hand-over got.
    const sofar = (step: string, i: number) => (err: unknown) => {
      throw new Error(
        `${step} of click ${i} did not come about: ${JSON.stringify({
          codex: stand.codex.length,
          claimed: called('delivery:claim').length,
          released: called('delivery:release').length,
          handedOff: called('delivery:handedOff').length,
          calls: [...new Set(stand.calls.map((c) => c.name))],
          said: said.slice(-12),
        })}`,
        { cause: err },
      )
    }
    for (let i = 0; i < 34; i++) {
      const commands = stand.codex.length
      ids.push(`click-big-${i}`)
      offeredEarlier({ ...click(6), id: ids[i]!, payload: carried })
      await until(() => stand.codex.length === commands + 1, 30_000).catch(sofar('Codex’s command', i))
      // A claimed click is no longer on offer from the backend. Withdraw it before the
      // command ends, so a timer cannot submit the stale offer again after confirmation.
      offered()
      stand.codex[commands]!.end()
      await until(() => called('delivery:handedOff').includes(ids[i]!), 30_000).catch(sofar('telling It', i))
      // Exercise the timer between hand-overs, even when the runner finishes them quickly.
      await pass()
      expect(stand.codex.length).toBe(commands + 1)
    }
    // Together they are over a megabyte, which is more than a waiter reads of one answer
    expect(ids.length * carried.length).toBeGreaterThan(1_000_000)
    const given: string[] = []
    for (let asked = 0; asked < 5 && given.length < ids.length; asked++) {
      const answer = await waitingFor(6)
      // Each answer is one the waiter can read: none is refused for its size
      expect(answer?.ok).toBe(true)
      given.push(...(answer?.clicks ?? []).map((c) => c.id))
    }
    expect(given.length).toBe(ids.length)
    expect([...given].sort()).toEqual([...ids].sort())
    // More than one asking was needed, and a further one is given nothing a second time
    expect((await waitingFor(6))?.clicks).toBeUndefined()
  }, 240_000)

  test('what is done between two waits of a conversation never heard from is left for its next wait, and one that is heard from is not held up for a waiter that has gone', async () => {
    await start()
    const ended = (n: number) => local('/waiting', { method: 'POST', body: { id: `waiter-${n}`, done: true } })
    // Its agent waited and was given nothing, and the wait ended: it is thinking, and waits again in a moment.
    // No hook has ever said anything of this conversation, as of one that was open before It's add-on was there
    expect(await waitingFor(7)).toMatchObject({ ok: true })
    await ended(7)
    const commands = stand.codex.length
    offered(click(7))
    // Codex's own command would be started at once for a conversation with nothing to do
    await new Promise((r) => setTimeout(r, 900))
    expect(stand.codex.length).toBe(commands)
    expect(called('delivery:claim')).not.toContain('click-7')
    // A conversation whose add-on is heard from: its wait ended, and what is done next goes the usual way, at once
    await turn(8, false)
    expect(await waitingFor(8)).toMatchObject({ ok: true })
    await ended(8)
    offered(click(7), click(8))
    await until(() => stand.codex.length === commands + 1)
    expect(called('delivery:claim')).toContain('click-8')
    expect(called('delivery:claim')).not.toContain('click-7')
  })

  test('one that Codex’s queue took while the conversation’s turn was running is given to a waiter that begins in that turn, and only once', async () => {
    await start()
    expect(await turn(6, true)).toEqual({ ok: true })
    await takenByTheQueue(6)
    // Codex hands the click over only when the turn is done, and the turn is now waiting for the click
    expect((await waitingFor(6))?.clicks?.map((c) => c.id)).toEqual(['click-6'])
    expect((await waitingFor(6))?.clicks).toBeUndefined()
    // It was told once, by the queue, that the click was handed over
    expect(called('delivery:handedOff')).toEqual(['click-6'])
  })

  test('an unreadable recovery record is kept aside once and does not stop click delivery', async () => {
    await start('socket', {}, (folder) => writeFileSync(path.join(folder, 'delivery-recovery.json'), '{broken'))
    expect(readFileSync(path.join(home, 'delivery-recovery.json.unreadable'), 'utf8')).toBe('{broken')
    expect(said.filter((line) => line.includes('recovery record could not be read'))).toHaveLength(1)
    await takenByTheQueue(6)
    expect(called('delivery:handedOff')).toEqual(['click-6'])
    expect(said.filter((line) => line.includes('recovery record could not be read'))).toHaveLength(1)
  })

  test('a failed waiter cleanup save does not prevent connector startup or its next answer', async () => {
    standIn()
    stand.failedWrites.add('delivery-recovery.json')
    await start('socket', {}, (folder) => {
      const expired = { ...click(6), at: Date.now() - WAKE_BACK_MS }
      writeFileSync(
        path.join(folder, 'delivery-recovery.json'),
        JSON.stringify({
          version: 1,
          waiters: [[expired.id, { click: expired, key: 'codex:thread-6' }]],
          marks: [],
          accepted: [],
          returning: [],
        }),
      )
    })
    await pass(2)
    expect(await local('/waiting', { method: 'POST', body: { id: 'finished', done: true } })).toEqual({ ok: true })
    expect(said.filter((line) => line.includes('could not save waiter cleanup'))).toHaveLength(1)
    stand.failedWrites.clear()
    await pass()
    expect(readJson<{ waiters: unknown[] }>(path.join(home, 'delivery-recovery.json'))!.waiters).toEqual([])
  })

  test('a failed waiter cleanup save leaves lease renewal and confirmation running', async () => {
    standIn()
    let now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    try {
      await start()
      stand.answer = (name) => {
        if (name === 'delivery:handedOff') throw new Error('offline')
      }
      await turn(7, true)
      await takenByTheQueue(7)
      await turn(6, true)
      offered({ ...click(6), at: now })
      await until(async () => (await local<{ held: number }>('/health'))?.held === 1)
      offered()
      await pass()
      stand.calls.length = 0
      stand.answer = null
      stand.closed.add('thread-7')
      stand.failedWrites.add('delivery-recovery.json')
      now += 11_000
      await pass(2)
      expect(called('delivery:renew')).toContain('click-6')
      expect(called('delivery:handedOff')).toContain('click-7')
      expect(said.filter((line) => line.includes('could not save waiter cleanup'))).toHaveLength(1)
      stand.failedWrites.clear()
      await pass()
      expect(readJson<{ waiters: unknown[] }>(path.join(home, 'delivery-recovery.json'))!.waiters).toEqual([])
    } finally {
      stand.failedWrites.clear()
      clock.mockRestore()
    }
  })

  test('a failed save of a printed waiter receipt still answers and retries its cleanup', async () => {
    await start()
    await turn(6, true)
    await takenByTheQueue(6)
    expect((await waitingFor(6))?.clicks?.map((c) => c.id)).toEqual(['click-6'])
    stand.failedWrites.add('delivery-recovery.json')
    const done = () => local('/waiting', { method: 'POST', body: { id: 'waiter-6', got: ['click-6'], done: true } })
    expect(await done()).toEqual({ ok: true })
    expect(await done()).toEqual({ ok: true })
    expect(said.filter((line) => line.includes('could not save waiter cleanup'))).toHaveLength(1)
    stand.failedWrites.clear()
    expect(await done()).toEqual({ ok: true })
    expect(readJson<{ waiters: unknown[] }>(path.join(home, 'delivery-recovery.json'))!.waiters).toEqual([])
  })

  test('closing Codex without an ending hook removes copies made for its running turn', async () => {
    await start()
    await turn(6, true)
    await takenByTheQueue(6)
    stand.closed.add('thread-6')
    expect((await waitingFor(6, true))?.clicks).toBeUndefined()
    expect(readJson<{ waiters: unknown[] }>(path.join(home, 'delivery-recovery.json'))!.waiters).toEqual([])
    expect(called('delivery:handedOff')).toEqual(['click-6'])
  })

  test('a live copy is removed when its quiet turn and its remembered session have both expired', async () => {
    standIn()
    await start()
    await turn(6, true)
    await takenByTheQueue(6)
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3_600_001)
    try {
      // Both timers become due before the queued recovery write runs. The session is gone,
      // but this connector made the copy itself and knows the turn it was kept behind.
      vi.advanceTimersByTime(60_000)
      await settled()
      expect((await waitingFor(6, true))?.clicks).toBeUndefined()
      expect(readJson<{ waiters: unknown[] }>(path.join(home, 'delivery-recovery.json'))!.waiters).toEqual([])
    } finally {
      clock.mockRestore()
    }
  })

  test('asking again for an unanswered copy keeps its first receipt without rewriting the record', async () => {
    await start()
    await turn(6, true)
    await takenByTheQueue(6)
    expect((await waitingFor(6, true))?.clicks?.map((c) => c.id)).toEqual(['click-6'])
    const file = path.join(home, 'delivery-recovery.json')
    const before = readFileSync(file, 'utf8')
    const blocked = `${file}.${process.pid}.tmp`
    mkdirSync(blocked)
    try {
      expect((await waitingFor(6, true))?.clicks?.map((c) => c.id)).toEqual(['click-6'])
      expect(readFileSync(file, 'utf8')).toBe(before)
    } finally {
      rmSync(blocked, { recursive: true })
    }
  })

  test.each(['/session', '/marked', '/waiting'])('a nearly full restored record still answers %s and keeps its receipts', async (endpoint) => {
    await start('socket', {}, (folder) => {
      const old = { ...click(1), id: 'old', at: Date.now() - 20_000, payload: '' }
      const record = {
        version: 1,
        accepted: [],
        returning: [],
        targets: [],
        marks: [['codex:thread-6', [{ id: 'mark', texts: ['Private text'], at: Date.now() }]]],
        waiters: [
          ['old', { key: 'codex:thread-1', click: old }],
          ['click-6', { key: 'codex:thread-6', click: click(6) }],
        ],
      }
      old.payload = 'x'.repeat(16_000_000 - Buffer.byteLength(JSON.stringify(record)) - 1)
      writeFileSync(path.join(folder, 'delivery-recovery.json'), JSON.stringify(record))
    })
    const body =
      endpoint === '/session'
        ? { harness: 'codex', session: 'longer-thread-6', was: 'thread-6' }
        : endpoint === '/marked'
          ? { harness: 'codex', session: 'thread-6', taken: ['not-this-mark'] }
          : { id: 'waiter-6', session: { harness: 'codex', id: 'thread-6' } }
    expect(await local(endpoint, { method: 'POST', body })).toMatchObject({ ok: true })
    const kept = readJson<{ waiters: [string, unknown][]; marks: unknown[] }>(path.join(home, 'delivery-recovery.json'))!
    expect(kept.marks).toHaveLength(1)
    if (endpoint !== '/marked') expect(kept.waiters.map(([id]) => id)).toEqual(['click-6'])
  })

  test('a slow recovery save leaves the add-on answer free to meet its 300 millisecond deadline', async () => {
    standIn(true)
    await start('socket', {}, (folder) =>
      writeFileSync(
        path.join(folder, 'delivery-recovery.json'),
        JSON.stringify({
          version: 1,
          accepted: [],
          returning: [],
          marks: [],
          waiters: [['large', { key: 'codex:other', click: { ...click(6), id: 'large', payload: 'x'.repeat(15_000_000) } }]],
        }),
      ),
    )
    // The pass that the click begins is over before the add-on asks: its asking is then what begins the next
    offered({ ...click(8), session: { harness: 'pi', id: 'thread-8' } })
    await settled()
    const write = files.writePrivateAsync
    let resume = () => {}
    const blocked = new Promise<void>((resolve) => {
      resume = resolve
    })
    let began = false
    const saving = vi.spyOn(files, 'writePrivateAsync').mockImplementation(async (...args) => {
      began = true
      await blocked
      await write(...args)
    })
    try {
      let answered = false
      const asking = local<{ clicks: unknown[] }>('/clicks?harness=pi&session=thread-8').finally(() => {
        answered = true
      })
      await until(() => began)
      expect(called('delivery:claim')).toEqual([])
      expect(answered).toBe(false)
      vi.advanceTimersByTime(300)
      expect((await asking)?.clicks).toEqual([])
      // The claim is not sent until its receipt has actually reached the disk.
      expect(called('delivery:claim')).toEqual([])
      resume()
      await until(() => called('delivery:claim').includes('click-8'))
    } finally {
      resume()
      saving.mockRestore()
    }
  })

  test('a waiter copy and its receipt survive consecutive connector restarts', async () => {
    await start()
    await turn(6, true)
    await takenByTheQueue(6)
    expect((await waitingFor(6, true))?.clicks?.map((c) => c.id)).toEqual(['click-6'])
    const restart = async () => {
      const previous = home
      await stop!()
      stop = null
      await start('socket', {}, (folder) => {
        for (const name of ['delivery-recovery.json', 'aliases.json', 'heard.json']) {
          if (existsSync(path.join(previous, name))) writeFileSync(path.join(folder, name), readFileSync(path.join(previous, name)))
        }
      })
    }
    await restart()
    expect((await waitingFor(6))?.clicks?.map((c) => c.id)).toEqual(['click-6'])
    await waitingFor(6)
    await restart()
    expect((await waitingFor(6))?.clicks).toBeUndefined()
  })

  test.each(['codex', 't3'])('restored copies at one conversation limit do not block another %s queue', async (via) => {
    if (via === 't3') {
      stand.t3.running = true
      stand.t3.threads.set('thread-6', 't3-6')
      stand.t3.threads.set('thread-7', 't3-7')
    }
    await start('socket', {}, (folder) => {
      const waiters = Array.from({ length: 200 }, (_, n) => {
        const id = `old-${n}`
        return [id, { click: { ...click(6), id }, key: 'codex:thread-6' }]
      })
      writeFileSync(path.join(folder, 'delivery-recovery.json'), JSON.stringify({ version: 1, waiters, marks: [], accepted: [], returning: [] }))
    })
    await turn(7, true)
    offeredEarlier(click(6), click(7))
    // Codex's command is ended as soon as it is started, for each click in its turn
    let ended = 0
    const handedOver = (id: string) =>
      until(() => {
        while (via === 'codex' && ended < stand.codex.length) stand.codex[ended++]!.end()
        return called('delivery:handedOff').includes(id)
      })
    await handedOver('click-7')
    // The copy kept for click 7 takes the place of the oldest restored one, which leaves
    // conversation 6 one short of its limit: its click follows on the connector's next pass,
    // a moment later. That is waited for, with every save it makes, so that what is looked at
    // below is how things stand once the connector has nothing more to do.
    await handedOver('click-6')
    await settled()
    // Click 6 is the older and is looked at first in every pass. That it was claimed second
    // says it was held back while its conversation was at its limit, and that click 7 did
    // not wait behind it.
    expect(called('delivery:claim')).toEqual(['click-7', 'click-6'])
    expect(via === 't3' ? stand.t3.sent.map((m) => m.thread) : stand.codex.map((c) => c.args.find((a) => a.startsWith('--thread=')))).toEqual(
      via === 't3' ? ['t3-7', 't3-6'] : ['--thread=thread-7', '--thread=thread-6'],
    )
    const kept = readJson<{ waiters: [string, unknown][] }>(path.join(home, 'delivery-recovery.json'))!.waiters.map(([id]) => id)
    expect(kept).toHaveLength(200)
    expect(kept.filter((id) => !id.startsWith('old-'))).toEqual(['click-7'])
    expect((await waitingFor(7))?.clicks?.map((c) => c.id)).toEqual(['click-7'])
  })

  test.each(['confirmed', 'unconfirmed', 'pending'] as const)('an expired restored copy leaves its %s click on the existing restart path', async (state) => {
    standIn()
    const expired = { ...click(6), at: Date.now() - WAKE_BACK_MS - 1 }
    stand.answer = (name) => {
      if (name === 'delivery:giveBackBatch') return { back: state === 'pending' ? [expired.id] : [], done: true }
      if (name === 'delivery:recover') return [{ id: expired.id, click: expired }]
      return undefined
    }
    await start('socket', {}, (folder) => {
      writeFileSync(
        path.join(folder, 'delivery-recovery.json'),
        JSON.stringify({
          version: 1,
          waiters: [[expired.id, { click: expired, key: 'codex:thread-6' }]],
          marks: [],
          accepted: state === 'unconfirmed' ? [expired.id] : [],
          returning: state === 'confirmed' ? [] : [expired.id],
        }),
      )
      // Before durable copies, a queued receipt was recovered from the journal alone.
      const event = state === 'confirmed' ? 'confirmed' : state === 'unconfirmed' ? 'queued' : 'queueing'
      writeFileSync(path.join(folder, 'journal.jsonl'), `${JSON.stringify({ event, id: expired.id })}\n`)
    })
    await pass(3)
    expect(readJson<{ waiters: unknown[] }>(path.join(home, 'delivery-recovery.json'))!.waiters).toEqual([])
    if (state === 'pending') {
      await until(() => stand.codex.length === 1)
      stand.codex[0]!.end()
      await until(() => called('delivery:handedOff').includes(expired.id))
      expect(called('delivery:claim')).toEqual([expired.id])
    } else {
      expect(stand.codex).toHaveLength(0)
      expect(called('delivery:claim')).toEqual([])
      expect(called('delivery:handedOff')).toEqual(state === 'unconfirmed' ? [expired.id] : [])
    }
    expect((await waitingFor(6))?.clicks).toBeUndefined()
    expect(called('delivery:release')).toEqual([])
    expect(called('delivery:park')).toEqual([])
  })

  test('an unexpired restored copy is kept until its age limit, even without another restart', async () => {
    standIn()
    let now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    try {
      const kept = { ...click(6), at: now - WAKE_BACK_MS + 1000 }
      await start('socket', {}, (folder) =>
        writeFileSync(
          path.join(folder, 'delivery-recovery.json'),
          JSON.stringify({
            version: 1,
            waiters: [[kept.id, { click: kept, key: 'codex:thread-6' }]],
            marks: [],
            accepted: [],
            returning: [],
          }),
        ),
      )
      expect((await waitingFor(6, true))?.clicks?.map((c) => c.id)).toEqual([kept.id])
      now += 1000
      await pass()
      expect(readJson<{ waiters: unknown[] }>(path.join(home, 'delivery-recovery.json'))!.waiters).toEqual([])
      expect((await waitingFor(6))?.clicks).toBeUndefined()
    } finally {
      clock.mockRestore()
    }
  })

  test('a returned click cannot be overtaken after more than three seconds without visibility', async () => {
    standIn()
    stand.answer = (name) => (name === 'delivery:giveBackBatch' ? { back: ['click-left'], done: true } : undefined)
    await start()
    offered(click(6))
    await settled()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5000)
    try {
      await pass(5)
      expect(called('delivery:claim')).toEqual([])
    } finally {
      clock.mockRestore()
    }
    offered({ ...click(6), id: 'click-left', at: Date.now() - 20_000 }, click(6))
    await pass()
    await until(() => stand.codex.length === 1)
    expect(called('delivery:claim')[0]).toBe('click-left')
  })

  test('a failed legacy release stays unresolved until it succeeds', async () => {
    standIn()
    let failed = true
    stand.answer = (name) => {
      if (name === 'delivery:giveBackBatch' || name === 'delivery:giveBack') throw new Error(`Could not find public function for '${name}'.`)
      if (name === 'delivery:release' && failed) throw new Error('offline')
      return undefined
    }
    await start('socket', {}, (folder) => writeFileSync(path.join(folder, 'journal.jsonl'), `${JSON.stringify({ event: 'claimed', id: 'click-left' })}\n`))
    offered(click(6))
    await pass(5)
    expect(called('delivery:claim')).toEqual([])
    failed = false
    await pass(5)
    expect(called('delivery:claim')).toEqual([])
    offered({ ...click(6), id: 'click-left', at: Date.now() - 20_000 }, click(6))
    await pass()
    await until(() => stand.codex.length === 1)
    expect(called('delivery:claim')[0]).toBe('click-left')
  })

  test('recovery fetches an older click omitted by the inbox and lets unrelated conversations progress', async () => {
    standIn()
    let reachable = false
    stand.answer = (name) => {
      if (name === 'delivery:giveBackBatch')
        return { back: ['click-left'], done: true, routes: [{ id: 'click-left', session: { harness: 'codex', id: 'thread-6' } }] }
      if (name === 'delivery:recover') {
        if (!reachable) throw new Error('offline')
        return [{ id: 'click-left', click: { ...click(6), id: 'click-left', at: Date.now() - 20_000 } }]
      }
      return undefined
    }
    await start()
    offered(click(6), click(7))
    await pass()
    await until(() => stand.codex.length === 1)
    expect(called('delivery:claim')).toEqual(['click-7'])
    reachable = true
    await pass()
    await until(() => stand.codex.length === 2)
    expect(called('delivery:claim')[1]).toBe('click-left')
    stand.codex[1]!.end()
    await pass()
    await until(() => called('delivery:claim').includes('click-6'))
  })

  test('a returned click intentionally excluded from subscriptions never holds another conversation', async () => {
    stand.answer = (name) =>
      name === 'delivery:giveBackBatch'
        ? { back: ['disconnected'], done: true }
        : name === 'delivery:recover'
          ? [{ id: 'disconnected', click: { ...click(9), id: 'disconnected', session: { harness: 'opencode', id: 'closed' } } }]
          : undefined
    await start()
    offered(click(6))
    await until(() => stand.codex.length === 1)
    expect(called('delivery:claim')).toEqual(['click-6'])
    expect(recoveryClaims().returning).not.toContain('disconnected')
    expect(recoveryClaims().targets.some(([id]) => id === 'disconnected')).toBe(false)
  })

  test.each([false, true])('a refused recovered claim drops its stale snapshot, including when cleanup fails: %s', async (diskFails) => {
    standIn()
    let available = false
    let blocked: string | undefined
    stand.answer = (name, args) => {
      if (name === 'delivery:giveBackBatch') return { back: ['stale'], done: true }
      if (name === 'delivery:recover') return [{ id: 'stale', click: { ...click(6), id: 'stale' } }]
      if (name === 'delivery:claim' && args.ids.includes('stale') && !available) {
        if (diskFails && !blocked) {
          blocked = `${path.join(home, 'delivery-recovery.json')}.${process.pid}.tmp`
          mkdirSync(blocked)
        }
        return []
      }
      return undefined
    }
    await start('socket', { wanted: ['pi'] })
    await pass()
    wants(['codex'])
    await pass()
    expect(called('delivery:claim')).toEqual(['stale'])
    await pass(5)
    expect(called('delivery:claim')).toEqual(['stale'])
    if (blocked) {
      expect(recoveryClaims().returning).toEqual(['stale'])
      rmSync(blocked, { recursive: true })
      blocked = undefined
      await pass()
    }
    expect(recoveryClaims().returning).toEqual([])
    available = true
    offered({ ...click(6), id: 'stale', name: 'offered again' })
    await pass()
    await until(() => stand.codex.length === 1)
    expect(stand.codex[0]!.args.join(' ')).toContain('offered again')
  })

  test('a legacy pending result is not delivered until the inbox proves it is no longer parked', async () => {
    standIn()
    const parked = { ...click(6), id: 'parked' }
    stand.answer = (name) => {
      if (name === 'delivery:giveBackBatch') return { back: ['parked'], done: true, routes: [{ id: 'parked', session: parked.session }] }
      if (name === 'delivery:recover') throw new Error('Could not find public function for delivery:recover')
      // Older get answers omit parkedBy. A pending result alone is not permission to deliver.
      if (name === 'delivery:get') return { ...parked, delivery: 'pending' }
      return undefined
    }
    await start()
    await pass(5)
    expect(stand.codex).toHaveLength(0)
    expect(called('delivery:claim')).toEqual([])
    offered(click(7))
    await pass()
    await until(() => stand.codex.length === 1)
    expect(called('delivery:claim')).toEqual(['click-7'])
    // Reopening or reviving the conversation makes its click visible in the real inbox.
    offered(parked, click(7))
    await pass()
    await until(() => stand.codex.length === 2)
    expect(called('delivery:claim')).toEqual(['click-7', 'parked'])
  })

  test('an accepted queue receipt still prevents resubmission after its backend confirmation was lost', async () => {
    await start()
    await turn(6, true)
    stand.answer = (name) => {
      if (name === 'delivery:handedOff') throw new Error('offline')
      return undefined
    }
    offeredEarlier(click(6))
    await until(() => stand.codex.length === 1)
    stand.codex[0]!.end()
    await until(() => called('delivery:handedOff').includes('click-6'))
    const previous = home
    await stop!()
    stop = null
    stand.answer = (name) => (name === 'delivery:giveBackBatch' ? { back: ['click-6'], done: true } : undefined)
    await start('socket', {}, (folder) => {
      writeFileSync(path.join(folder, 'delivery-recovery.json'), readFileSync(path.join(previous, 'delivery-recovery.json')))
    })
    offered(click(6))
    await until(() => called('delivery:handedOff').length >= 2)
    expect(stand.codex).toHaveLength(1)
    expect((await waitingFor(6))?.clicks?.map((c) => c.id)).toEqual(['click-6'])
  })

  test.each(['codex', 't3'] as const)('a successful %s handoff is still confirmed when its durable receipt cannot be saved', async (via) => {
    standIn()
    const t3 = await import('./src/t3')
    const send = t3.t3Send
    const temporary = () => `${path.join(home, 'delivery-recovery.json')}.${process.pid}.tmp`
    const sending = vi.spyOn(t3, 't3Send').mockImplementation(async (...args) => {
      const result = await send(...args)
      mkdirSync(temporary())
      return result
    })
    let reachable = false
    stand.answer = (name) => {
      if (name === 'delivery:handedOff' && !reachable) throw new Error('offline')
      return undefined
    }
    try {
      if (via === 't3') {
        stand.t3.running = true
        stand.t3.threads.set('thread-6', 't3-6')
      }
      await start()
      await turn(6, true)
      const clicks = via === 't3' ? [click(6), { ...click(7), session: click(6).session }] : [click(6)]
      const ids = clicks.map((c) => c.id)
      offeredEarlier(...clicks)
      for (let i = 0; i < 5 && stand.codex.length + stand.t3.sent.length === 0; i++) await pass()
      expect(stand.codex.length + stand.t3.sent.length).toBe(1)
      if (via === 'codex') {
        mkdirSync(temporary())
        stand.codex[0]!.end()
      }
      offered()
      await pass(2)
      expect([...new Set(called('delivery:handedOff'))]).toEqual(ids)
      expect(called('delivery:release')).toEqual([])
      expect(recoveryClaims().returning).toEqual(ids)
      rmSync(temporary(), { recursive: true })
      reachable = true
      await pass(2)
      expect(recoveryClaims().returning).toEqual([])
      expect(recoveryClaims().targets).toEqual([])
      offered(...clicks)
      await pass(2)
      expect(stand.codex.length + stand.t3.sent.length).toBe(1)
      expect(called('delivery:claim')).toEqual(ids)
      expect(called('delivery:release')).toEqual([])
      expect((await waitingFor(6))?.clicks?.map((c) => c.id)).toEqual(ids)
    } finally {
      sending.mockRestore()
      rmSync(temporary(), { recursive: true, force: true })
    }
  })

  test('a restored accepted receipt is reconciled even when the backend already removed the click from its inbox', async () => {
    standIn()
    await start('socket', {}, (folder) =>
      writeFileSync(
        path.join(folder, 'delivery-recovery.json'),
        JSON.stringify({ version: 1, waiters: [], marks: [], accepted: ['accepted'], returning: ['accepted'] }),
      ),
    )
    stand.answer = (name) => (name === 'delivery:recover' ? [{ id: 'accepted', click: null }] : undefined)
    offered()
    await pass()
    expect(called('delivery:handedOff')).toContain('accepted')
    expect(JSON.parse(readFileSync(path.join(home, 'delivery-recovery.json'), 'utf8')).accepted).toEqual([])
    expect(stand.codex).toHaveLength(0)
  })

  test('outstanding queue commands reserve durable receipt space before another app can accept a click', async () => {
    stand.answer = (name) => {
      if (name === 'delivery:handedOff') throw new Error('offline')
      return undefined
    }
    await start('socket', {}, (folder) =>
      writeFileSync(
        path.join(folder, 'delivery-recovery.json'),
        JSON.stringify({ version: 1, waiters: [], marks: [], accepted: Array.from({ length: 199 }, (_, n) => `accepted-${n}`), returning: [] }),
      ),
    )
    offered(click(1), click(2), click(3))
    await until(() => stand.codex.length > 0)
    await settled()
    expect(stand.codex).toHaveLength(1)
    stand.codex[0]!.end()
    await until(() => called('delivery:handedOff').includes('click-1'))
    expect(JSON.parse(readFileSync(path.join(home, 'delivery-recovery.json'), 'utf8')).accepted).toHaveLength(200)
    expect(stand.codex).toHaveLength(1)
  })

  test('a queue is never used when its waiter recovery copy could not be persisted', async () => {
    await start()
    await turn(6, true)
    const file = path.join(home, 'delivery-recovery.json')
    rmSync(file, { force: true })
    mkdirSync(file)
    offered(click(6))
    await settled()
    await settled()
    expect(stand.codex).toHaveLength(0)
    expect(called('delivery:claim')).toEqual([])
    rmSync(file, { recursive: true })
  })

  test('a connector started anew has It give back what this machine still holds, and takes nothing that was done after until it is offered that again', async () => {
    // The connector before this one claimed a click and ended before it had handed it over: It
    // holds that click back until its lease runs out, and offers the next one meanwhile
    stand.answer = (name) => (name === 'delivery:giveBackBatch' ? { back: ['click-left'], done: true } : undefined)
    await start()
    offered(click(6))
    await until(() => stand.calls.some((c) => c.name === 'delivery:giveBackBatch'))
    await new Promise((r) => setTimeout(r, 600))
    expect(called('delivery:claim')).toEqual([])
    // It offers the earlier one again, and they go in the order they were made
    offered({ ...click(6), id: 'click-left', at: Date.now() - 20_000 }, click(6))
    await until(() => stand.codex.length === 1)
    expect(called('delivery:claim')[0]).toBe('click-left')
  })

  test('where It cannot be asked for them yet, nothing is taken, and it is asked again', async () => {
    let refuses = true
    stand.answer = (name) => {
      if (name !== 'delivery:giveBackBatch') return undefined
      if (refuses) throw new Error('It did not answer in time, so whether that went through is not known.')
      return { back: [], done: true }
    }
    await start()
    offered(click(6))
    await until(() => stand.calls.filter((c) => c.name === 'delivery:giveBackBatch').length >= 2, 10_000)
    expect(called('delivery:claim')).toEqual([])
    expect(stand.codex).toEqual([])
    refuses = false
    await until(() => stand.codex.length === 1, 10_000)
    expect(called('delivery:claim')).toEqual(['click-6'])
  }, 30_000)

  test('recovery finishes every batch before routing, including empty batches and a later batch that cannot yet be read', async () => {
    standIn(true)
    let batches = 0
    let readable = false
    stand.answer = (name) => {
      if (name !== 'delivery:giveBackBatch') return undefined
      batches++
      if (batches === 1) return { back: ['click-left'], done: false }
      // Stopped clicks fill a batch but none goes back to waiting.
      if (batches === 2) return { back: [], done: false }
      if (!readable) throw new Error('The next recovery batch could not be read.')
      return { back: [], done: true }
    }
    await start()
    offered({ ...click(6), id: 'click-left', at: Date.now() - 20_000 }, click(6))
    await pass(3)
    expect(batches).toBeGreaterThan(2)
    // Even after the old initial-retry deadline, an incomplete batch sequence is not complete.
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 40_000)
    try {
      await pass(2)
      expect(called('delivery:claim')).toEqual([])
      expect(stand.codex).toEqual([])
      readable = true
      await pass(2)
      await until(() => stand.codex.length === 1)
      expect(called('delivery:claim')[0]).toBe('click-left')
    } finally {
      clock.mockRestore()
    }
  })

  test('an unanswered first recovery batch still blocks routing after old leases expire', async () => {
    standIn(true)
    let readable = false
    stand.answer = (name) => {
      if (name !== 'delivery:giveBackBatch') return undefined
      if (!readable) throw new Error('Recovery is temporarily unavailable.')
      return { back: [], done: true }
    }
    await start()
    offered(click(6))
    await pass(2)
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 90_000)
    try {
      await pass(2)
      expect(called('delivery:claim')).toEqual([])
      expect(stand.codex).toEqual([])
      readable = true
      await pass(2)
      await until(() => stand.codex.length === 1)
      expect(called('delivery:claim')).toEqual(['click-6'])
    } finally {
      clock.mockRestore()
    }
  })

  test('an It from before it could be asked that is asked to give back each click the journal names, a record that was cut short among them or not', async () => {
    stand.answer = (name) => {
      if (name === 'delivery:giveBackBatch') throw new Error(`Could not find public function for '${name}'.`)
      return undefined
    }
    await start('socket', {}, (folder) =>
      writeFileSync(
        path.join(folder, 'journal.jsonl'),
        [
          `${JSON.stringify({ t: Date.now() - 5000, event: 'claimed', id: 'click-done' })}\n`,
          `${JSON.stringify({ t: Date.now() - 4000, event: 'acked', id: 'click-done' })}\n`,
          // A record that a crash cut short, with nothing to end its line: it is passed over, and says nothing of what was written after it
          '{"t":17,"event":"cla',
          `\n${JSON.stringify({ t: Date.now() - 2000, event: 'claimed', id: 'click-left' })}\n`,
        ].join(''),
      ),
    )
    offered(click(6))
    await until(() => called('delivery:release').includes('click-left'))
    expect(called('delivery:release')).toEqual(['click-left'])
    expect(stand.calls.some((c) => c.name === 'delivery:giveBack')).toBe(false)
    expect(called('delivery:claim')).toEqual([])
    offered({ ...click(6), id: 'click-left', at: Date.now() - 20_000 }, click(6))
    await until(() => stand.codex.length === 1)
    expect(called('delivery:claim')[0]).toBe('click-left')
  })

  test('a click made while Codex’s queue holds an earlier one behind the running turn follows it into the queue, and is not given to the turn’s next hook ahead of it', async () => {
    await start()
    expect(await turn(6, true)).toEqual({ ok: true })
    await takenByTheQueue(6)
    const commands = stand.codex.length
    // Made this moment, which by itself would have it kept for the turn's next hook
    offered({ ...click(6), id: 'click-6-later', at: Date.now() })
    await until(() => stand.codex.length === commands + 1)
    expect(called('delivery:claim')).toContain('click-6-later')
    // The hook that comes next is handed nothing: the earlier click is read first, when the turn is done, and this one after it
    expect((await local<{ clicks: { id: string }[] }>('/clicks?harness=codex&session=thread-6'))?.clicks).toEqual([])
  })

  test('nor is it given to the next hook while the earlier one has only its place in line for the queue, and nothing has been asked for it yet', async () => {
    await start()
    expect(await turn(6, true)).toEqual({ ok: true })
    // The earlier click's claim is not answered yet: it is in neither of Codex's hands nor behind the turn
    let answerClaim: (ids: string[]) => void = () => {}
    stand.answer = (name, args) => (name === 'delivery:claim' && args.ids.includes('click-6') ? new Promise<string[]>((r) => (answerClaim = r)) : undefined)
    offeredEarlier(click(6))
    await until(() => called('delivery:claim').includes('click-6'))
    offered(click(6), { ...click(6), id: 'click-6-later', at: Date.now() })
    await new Promise((r) => setTimeout(r, 300))
    expect((await local<{ clicks: { id: string }[] }>('/clicks?harness=codex&session=thread-6'))?.clicks).toEqual([])
    expect(called('delivery:claim')).not.toContain('click-6-later')
    answerClaim(['click-6'])
    await until(() => stand.codex.length === 1)
  })

  test('an older click’s reserved queue place still precedes a new hook click after the conversation changes its id', async () => {
    await start()
    await turn(6, true)
    let answerClaim: (ids: string[]) => void = () => {}
    stand.answer = (name, args) => (name === 'delivery:claim' && args.ids.includes('click-6') ? new Promise<string[]>((r) => (answerClaim = r)) : undefined)
    offeredEarlier(click(6))
    await until(() => called('delivery:claim').includes('click-6'))
    try {
      expect(await local('/session', { method: 'POST', body: { harness: 'codex', session: 'thread-60', was: 'thread-6', busy: true } })).toEqual({ ok: true })
      offered({ ...click(60), at: Date.now() })
      const hook = await local<{ clicks: { id: string }[] }>('/clicks?harness=codex&session=thread-60')
      expect(hook?.clicks).toEqual([])
      expect(called('delivery:claim')).not.toContain('click-60')
      // The running turn ends before the old claim answers, so the queued click uses a mark.
      await turn(60, false)
    } finally {
      answerClaim(['click-6'])
    }
    await until(() => stand.codex.length === 1)
    expect(stand.codex[0]!.args).toContain('--thread=thread-60')
    expect((await local<{ texts: string[] }>('/marked', { method: 'POST', body: { harness: 'codex', session: 'thread-60' } }))?.texts[0]).toContain('click-6')
    stand.codex[0]!.end()
    await until(() => stand.codex.length === 2)
    expect(called('delivery:claim')).toEqual(['click-6', 'click-60'])
  })

  test('a queued click is not repeated to a waiter when a new turn also changes the conversation id', async () => {
    await start()
    await turn(6, true)
    await takenByTheQueue(6)
    await turn(7, true)
    await takenByTheQueue(7)
    // Codex has advanced the queued click into a turn and reports the new conversation id with it.
    expect(await local('/session', { method: 'POST', body: { harness: 'codex', session: 'thread-60', was: 'thread-6', busy: true } })).toEqual({ ok: true })
    expect((await waitingFor(60))?.clicks).toBeUndefined()
    expect(readJson<{ waiters: [string, unknown][] }>(path.join(home, 'delivery-recovery.json'))!.waiters.map(([id]) => id)).toEqual(['click-7'])
    // Another conversation is still in its earlier turn, so its waiter can still have its queued click.
    expect((await waitingFor(7))?.clicks?.map((c) => c.id)).toEqual(['click-7'])
    expect(called('delivery:handedOff')).toEqual(['click-6', 'click-7'])
  })

  test.each([false, true])('a turn begun while Codex is taking a click keeps its waiter copy, unless already printed: %s', async (printedEarly) => {
    standIn()
    await start()
    await turn(6, false)
    offered(click(6))
    await until(() => stand.codex.length === 1)
    // The queue command has started against an idle conversation. A new turn starts before
    // it accepts the click, which now waits behind that turn in Codex's queue.
    await turn(6, true)
    if (printedEarly) {
      expect((await waitingFor(6))?.clicks?.map((c) => c.id)).toEqual(['click-6'])
      expect((await waitingFor(6))?.clicks).toBeUndefined()
    }
    stand.codex[0]!.end()
    await until(() => called('delivery:handedOff').includes('click-6'))
    offered()
    await settled()
    expect(readJson<{ waiters: [string, unknown][] }>(path.join(home, 'delivery-recovery.json'))!.waiters.map(([id]) => id)).toEqual(
      printedEarly ? [] : ['click-6'],
    )
    expect((await waitingFor(6))?.clicks?.map((c) => c.id)).toEqual(printedEarly ? undefined : ['click-6'])
  })

  test('a waiter that says it has a click while Codex’s command for it is still to answer is not given it again once the command has', async () => {
    await start()
    expect(await turn(6, true)).toEqual({ ok: true })
    offeredEarlier(click(6))
    await until(() => stand.codex.length === 1)
    // Codex's command has been started and has not answered: the waiter of the running turn is given the click meanwhile
    expect((await waitingFor(6))?.clicks?.map((c) => c.id)).toEqual(['click-6'])
    // It prints it and says so, and only then does the command answer
    expect((await waitingFor(6))?.clicks).toBeUndefined()
    stand.codex[0]!.end()
    await until(() => called('delivery:handedOff').includes('click-6'))
    offered()
    // The next wait of the turn, by another waiter and well after, is given nothing of it
    const next = () =>
      local<{ ok: boolean; clicks?: { id: string }[] }>('/waiting', {
        method: 'POST',
        body: { id: 'waiter-6-next', session: { harness: 'codex', id: 'thread-6' } },
      })
    expect((await next())?.clicks).toBeUndefined()
    await new Promise((r) => setTimeout(r, 10_200))
    expect((await next())?.clicks).toBeUndefined()
  }, 30_000)

  test('a waiter that an answer never reached is given the click again when it next asks, and no more once it says that it has it', async () => {
    await start()
    expect(await turn(6, true)).toEqual({ ok: true })
    await takenByTheQueue(6)
    // The answer that carried the click is lost on its way. The wait has printed nothing, and asks again two seconds on
    expect((await waitingFor(6, true))?.clicks?.map((c) => c.id)).toEqual(['click-6'])
    expect((await waitingFor(6))?.clicks?.map((c) => c.id)).toEqual(['click-6'])
    // It has printed it now, and says so with its next asking
    expect((await waitingFor(6))?.clicks).toBeUndefined()
    expect(called('delivery:handedOff')).toEqual(['click-6'])
  })

  test('a waiter that went away without saying it had the click leaves it for the next wait of that turn, though not at once', async () => {
    await start()
    expect(await turn(6, true)).toEqual({ ok: true })
    await takenByTheQueue(6)
    const next = () =>
      local<{ ok: boolean; clicks?: { id: string }[] }>('/waiting', {
        method: 'POST',
        body: { id: 'waiter-6-next', session: { harness: 'codex', id: 'thread-6' } },
      })
    expect((await waitingFor(6, true))?.clicks?.map((c) => c.id)).toEqual(['click-6'])
    // The first may be printing it this moment, so another wait is not given it yet
    expect((await next())?.clicks).toBeUndefined()
    // Ten seconds on the first has not said that it has it: it never did, or is gone
    await new Promise((r) => setTimeout(r, 10_200))
    expect((await next())?.clicks?.map((c) => c.id)).toEqual(['click-6'])
  }, 30_000)

  test('one that Codex’s queue took is not given to a waiter once the turn has ended or another has begun, nor when no turn was running', async () => {
    await start()
    // The turn ends: Codex now starts one with the click, and the agent has it from Codex
    await turn(4, true)
    await takenByTheQueue(4)
    await turn(4, false)
    expect((await waitingFor(4))?.clicks).toBeUndefined()
    // Another turn begins, which is the one Codex started with the click
    await turn(2, true)
    await takenByTheQueue(2)
    await turn(2, true)
    expect((await waitingFor(2))?.clicks).toBeUndefined()
    // The conversation was not working, so Codex started a turn with the click at once
    await takenByTheQueue(1)
    expect((await waitingFor(1))?.clicks).toBeUndefined()
  })
})

describe.skipIf(process.platform === 'win32')('an agent app that is not connected', () => {
  const click = (harness: string, n: number) => ({
    id: `click-${n}`,
    artifact: `page-${n}`,
    title: 'A page',
    name: 'approve',
    payload: '{}',
    at: Date.now() - 10_000 + n,
    attended: true,
    session: { harness, id: `conversation-${n}` },
  })
  const offered = (...clicks: ReturnType<typeof click>[]) => stand.watching.get('delivery:inboxPage')!(clicks)
  const called = (name: string) => stand.calls.filter((c) => c.name === name).flatMap((c) => c.args.ids ?? [c.args.id])
  const session = (harness: string, n: number, more: Record<string, unknown> = {}) =>
    local('/session', { method: 'POST', body: { harness, session: `conversation-${n}`, ...more } })
  const clicksFor = (harness: string, n: number) => local<{ clicks: { id: string }[] }>(`/clicks?harness=${harness}&session=conversation-${n}`)

  test('inbox discovery advances without new clicks and keeps its cursor through listener changes', async () => {
    standIn()
    await start()
    const cursor = () => (stand.asking.get('delivery:inboxPage') as { after: { harness: string; id: string }[] }).after
    const first = stand.watching.get('delivery:inboxPage')!
    first({ clicks: [], after: [{ harness: 'codex', id: 'thread-12' }] })
    await pass()
    expect(cursor()).toEqual([{ harness: 'codex', id: 'thread-12' }])
    // A late answer from the old subscription cannot rewind the next page.
    first({ clicks: [], after: [{ harness: 'codex', id: 'thread-01' }] })
    await pass()
    expect(cursor()).toEqual([{ harness: 'codex', id: 'thread-12' }])
    stand.watching.get('delivery:inboxPage')!({ clicks: [], after: [{ harness: 'codex', id: 'thread-24' }] })
    await session('pi', 5)
    expect(cursor()).toEqual([{ harness: 'codex', id: 'thread-24' }])
    // A subscription that has no answer yet leaves its place unchanged.
    await session('pi', 6)
    expect(cursor()).toEqual([{ harness: 'codex', id: 'thread-24' }])
    stand.watching.get('delivery:inboxPage')!({ clicks: [], after: [{ harness: 'codex', id: '' }] })
    await pass()
    expect(cursor()).toEqual([{ harness: 'codex', id: '' }])
    // Even after rollover recreates the original arguments, its old callback stays obsolete.
    stand.watching.get('delivery:inboxPage')!({ clicks: [], after: [{ harness: 'codex', id: 'thread-36' }] })
    first({ clicks: [], after: [{ harness: 'codex', id: 'thread-01' }] })
    await pass()
    expect(cursor()).toEqual([{ harness: 'codex', id: 'thread-36' }])
  })

  test('with none connected, Codex’s own command is never run for a click, and the connector asks It for no click of Codex’s queue', async () => {
    standIn()
    // Codex is on the machine, with nothing of It's in it, and the person chose no app
    await start('socket', { wanted: [], found: [{ id: 'codex', version: '1.0.0', addon: 'not_connected' }] })
    expect(inboxAsked()).toEqual({ listening: [], queues: [], after: [] })
    // Should a click for a Codex conversation be offered all the same, it is left where it is:
    // when it is offered, and at each pass the connector makes afterwards
    offered(click('codex', 1))
    await settled()
    await pass(2)
    expect(stand.codex).toEqual([])
    expect(called('delivery:claim')).toEqual([])
  })

  test('before It has said which apps the person chose, none is taken to be connected', async () => {
    standIn()
    await start('socket', { wanted: ['codex'] })
    expect(inboxAsked()).toEqual({ listening: [], queues: ['codex'], after: [{ harness: 'codex', id: '' }] })
    await stop?.()
    stop = null
    stand.watching.clear()
    stand.asking.clear()
    // The same machine, with It not yet heard from
    home = mkdtempSync(path.join(os.tmpdir(), 'it-connector-'))
    process.env.IT_HOME = home
    const had = new Set(process.listeners('SIGTERM'))
    const running = runConnector((line) => said.push(line))
    await until(() => existsSync(infoFile()) && stand.watching.has('delivery:inboxPage'))
    stop = async () => {
      ;(process.listeners('SIGTERM').find((l) => !had.has(l)) as (signal: string) => void)('SIGTERM')
      await running
    }
    expect(inboxAsked()).toEqual({ listening: [], queues: [], after: [] })
    offered(click('codex', 2))
    await settled()
    await pass(2)
    expect(stand.codex).toEqual([])
    expect(called('delivery:claim')).toEqual([])
  })

  test('an app the person chose is not run either while It’s add-on is not in it: one that is too old, or has the add-on switched off', async () => {
    standIn()
    for (const addon of ['too_old', 'not_connected', 'unavailable', 'error']) {
      await start('socket', { wanted: ['codex'], found: [{ id: 'codex', version: '1.0.0', addon }] })
      expect([addon, inboxAsked()]).toEqual([addon, { listening: [], queues: [], after: [] }])
      offered(click('codex', 3))
      await settled()
      await pass(2)
      expect([addon, stand.codex.length, called('delivery:claim')]).toEqual([addon, 0, []])
      await stop?.()
      stop = null
    }
    // One whose hooks the person has still to approve is connected, and its queue is how a click reaches it until they have
    await start('socket', { wanted: ['codex'], found: [{ id: 'codex', version: '1.0.0', addon: 'needs_approval' }] })
    offered(click('codex', 4))
    await until(() => stand.codex.length === 1)
  })

  test('Codex’s hooks, found waiting for the person’s yes, have the machine looked at again within seconds of being trusted, before any hook of It’s has run', async () => {
    standIn()
    await start('socket', { wanted: ['codex'], found: [{ id: 'codex', version: '1.0.0', addon: 'needs_approval' }] })
    const reportedOfCodex = () =>
      stand.calls
        .filter((c) => c.name === 'machines:report')
        .map((c) => (c.args.harnesses as { id: string; addon: string }[]).find((h) => h.id === 'codex')?.addon)
    await until(() => reportedOfCodex().length > 0)
    // Still waiting: nothing is looked at again for it
    stand.found = [{ id: 'codex', version: '1.0.0', addon: 'connected' }]
    await pass(4)
    await settled()
    expect(new Set(reportedOfCodex())).toEqual(new Set(['needs_approval']))
    // The person has chosen "Trust all and continue", which Codex notes in its settings, and Codex has run no hook of It’s yet
    stand.codexPending = false
    await pass(3)
    await until(() => reportedOfCodex().at(-1) === 'connected')
  })

  test('an add-on that speaks after its app was found waiting for the person’s yes has the machine looked at again at once, and what is found then is reported', async () => {
    standIn()
    await start('socket', { wanted: ['codex'], found: [{ id: 'codex', version: '1.0.0', addon: 'needs_approval' }] })
    const reportedOfCodex = () =>
      stand.calls
        .filter((c) => c.name === 'machines:report')
        .map((c) => (c.args.harnesses as { id: string; addon: string }[]).find((h) => h.id === 'codex')?.addon)
    await until(() => reportedOfCodex().length > 0)
    expect(new Set(reportedOfCodex())).toEqual(new Set(['needs_approval']))
    // The person has said yes since, at the app's own asking, and the app now runs the add-on's hooks: the first of them is heard
    stand.found = [{ id: 'codex', version: '1.0.0', addon: 'connected' }]
    expect(await session('codex', 9)).toEqual({ ok: true })
    await until(() => reportedOfCodex().at(-1) === 'connected')
    // Found connected, it has no more looks made for it: what it says next is not answered with one
    const reports = reportedOfCodex().length
    stand.found = [{ id: 'codex', version: '1.0.0', addon: 'error' }]
    expect(await session('codex', 9)).toEqual({ ok: true })
    await settled()
    await pass(2)
    expect(
      reportedOfCodex()
        .slice(reports)
        .filter((addon) => addon !== 'connected'),
    ).toEqual([])
  })

  test('an add-on that asks from an app the person did not choose is answered and given nothing, and its conversation is not listened for', async () => {
    standIn()
    await start('socket', { wanted: ['codex'] })
    expect(await session('pi', 5)).toEqual({ ok: true })
    expect(await clicksFor('pi', 5)).toEqual({ clicks: [] })
    expect((await local<{ sessions: string[] }>('/health'))?.sessions).toEqual([])
    expect(inboxAsked()).toEqual({ listening: [], queues: ['codex'], after: [{ harness: 'codex', id: '' }] })
    offered(click('pi', 5))
    await settled()
    await pass(2)
    expect(called('delivery:claim')).toEqual([])
    // It is said once, by the app's own name and nothing of the conversation's
    expect(said.filter((line) => line.includes('is not connected here'))).toEqual([
      'a pi conversation asked for its clicks, and that app is not connected here; it is given none',
    ])
    // Chosen, the same add-on is listened for and given its click
    wants(['codex', 'pi'])
    expect(await session('pi', 5)).toEqual({ ok: true })
    expect(inboxAsked()).toEqual({
      listening: [{ harness: 'pi', id: 'conversation-5' }],
      queues: ['codex'],
      after: [{ harness: 'codex', id: '' }],
    })
    offered(click('pi', 5))
    await until(() => called('delivery:claim').includes('click-5'))
    expect((await clicksFor('pi', 5))?.clicks.map((c) => c.id)).toEqual(['click-5'])
  })

  test.each(['current', 'earlier', 'incapable'])('a click already held follows a session move reported by a %s build', async (build) => {
    await start()
    await session('pi', 6)
    offered(click('pi', 6))
    await until(() => called('delivery:claim').includes('click-6'))
    // Given, and waiting to go in with a command's result when the person clears the conversation
    expect((await clicksFor('pi', 6))?.clicks.map((c) => c.id)).toEqual(['click-6'])
    const runtime = { instance: 'loaded-pi', addon: { api: 1, version: ADDONS.pi!.build, delivery: true, idle: true } }
    expect(
      await session('pi', 60, {
        was: 'conversation-6',
        ...runtime,
        // An earlier build that speaks this delivery API listens as the current one does. One whose app lacks what it needs does not
        addon: { ...runtime.addon, version: build === 'current' ? runtime.addon.version : 'old-build', delivery: build !== 'incapable' },
      }),
    ).toMatchObject({ ok: build !== 'incapable' })
    // After the current build loads, the held click is immediately available under the new id.
    const answer = await local<{ clicks: { id: string }[] }>('/clicks', {
      method: 'POST',
      body: { harness: 'pi', session: 'conversation-60', ...runtime },
    })
    expect(answer?.clicks.map((c) => c.id)).toEqual(['click-6'])
    expect(called('delivery:release')).toEqual([])
  })

  test('what a connector that has stopped was still in the middle of is written down nowhere: its notes are no longer its own', async () => {
    await start()
    await session('pi', 6)
    // The claim of a click is on its way to It when the connector is stopped
    let answerClaim: (ids: string[]) => void = () => {}
    stand.answer = (name) => (name === 'delivery:claim' ? new Promise<string[]>((r) => (answerClaim = r)) : undefined)
    offered(click('pi', 6))
    await until(() => called('delivery:claim').includes('click-6'))
    const folder = home
    await stop?.()
    stop = null
    // The service clears what the connector had noted, as it does when everything is erased
    rmSync(path.join(folder, 'journal.jsonl'), { force: true })
    // The answer comes after all, and what the connector does with it then leaves no note behind
    answerClaim(['click-6'])
    await new Promise((r) => setTimeout(r, 300))
    expect(existsSync(path.join(folder, 'journal.jsonl'))).toBe(false)
  })

  test('a click held for an add-on goes back to waiting when the person disconnects its app, and Codex’s command is not run for one that stood in line', async () => {
    await start()
    await session('pi', 6)
    offered(click('pi', 6))
    await until(() => called('delivery:claim').includes('click-6'))
    expect((await local<{ held: number }>('/health'))?.held).toBe(1)
    // Three of Codex's commands may run at once, so a fourth click stands in line behind them
    offered(click('pi', 6), click('codex', 10), click('codex', 11), click('codex', 12), click('codex', 13))
    await until(() => stand.codex.length === 3)
    wants([])
    await until(() => called('delivery:release').includes('click-6'))
    expect((await local<{ held: number }>('/health'))?.held).toBe(0)
    expect(inboxAsked()).toEqual({ listening: [], queues: [], after: [] })
    expect((await clicksFor('pi', 6))?.clicks).toEqual([])
    // A place comes free for the click that stood in line, and Codex is not run for it
    stand.codex[0]!.end()
    await settled()
    expect(stand.codex.length).toBe(3)
    expect(called('delivery:claim')).not.toContain('click-13')
  })

  test('a click that was being claimed for an add-on when the person disconnected its app is not handed to the add-on that was asking, and goes back to waiting', async () => {
    await start()
    // The click is there before its conversation is heard from, so nothing is done with it yet
    offered(click('pi', 8))
    await settled()
    expect(called('delivery:claim')).toEqual([])
    let answerClaim: (ids: string[]) => void = () => {}
    stand.answer = (name) => (name === 'delivery:claim' ? new Promise<string[]>((r) => (answerClaim = r)) : undefined)
    // The add-on asks, and its asking is what has the click claimed for it
    const asking = clicksFor('pi', 8)
    await until(() => called('delivery:claim').includes('click-8'))
    // While It is still answering the claim, the person disconnects the app
    wants(['codex'])
    answerClaim(['click-8'])
    expect((await asking)?.clicks).toEqual([])
    await until(() => called('delivery:release').includes('click-8'))
    expect((await local<{ held: number }>('/health'))?.held).toBe(0)
    expect((await clicksFor('pi', 8))?.clicks).toEqual([])
  })

  test('a click already kept for an add-on is not handed to it when the person disconnects its app while the add-on’s asking is being answered', async () => {
    // Every wait of the connector's is a stand-in here: no pass of its own runs unless the test
    // says, and an asking is answered when the test has the moment it is given go by
    standIn(true)
    await start()
    // One click is kept for a conversation that is listening, and another waits for a conversation not heard from yet
    await session('pi', 20)
    offered(click('pi', 20))
    await until(() => called('delivery:claim').includes('click-20'))
    offered(click('pi', 20), click('pi', 21))
    await settled()
    let answerClaim: (ids: string[]) => void = () => {}
    stand.answer = (name) => (name === 'delivery:claim' ? new Promise<string[]>((r) => (answerClaim = r)) : undefined)
    // The second conversation is heard from, and the first one's add-on asks: answering it begins
    // with a pass that claims the second click, and It is slow to answer that
    await session('pi', 21)
    let answered = false
    const asking = clicksFor('pi', 20).finally(() => (answered = true))
    await until(() => called('delivery:claim').includes('click-21'))
    // The person disconnects the app, and then the moment the add-on's asking is given goes by with It still not heard from
    wants(['codex'])
    await settled()
    expect(answered).toBe(false)
    vi.advanceTimersByTime(300)
    expect((await asking)?.clicks).toEqual([])
    // The click that was being claimed goes back when It answers, and the one that was kept at the connector's next pass
    answerClaim(['click-21'])
    await settled()
    expect(called('delivery:release')).toEqual(['click-21'])
    await pass()
    expect(called('delivery:release').sort()).toEqual(['click-20', 'click-21'])
    expect((await local<{ held: number }>('/health'))?.held).toBe(0)
  })

  test('a click that was being claimed for a running Codex turn’s next hook when the person disconnected Codex is not handed to that hook', async () => {
    await start()
    // A turn is running, and the click is fresh: it is kept for the turn's next hook, which asks as an add-on does
    await session('codex', 9, { busy: true })
    let answerClaim: (ids: string[]) => void = () => {}
    stand.answer = (name) => (name === 'delivery:claim' ? new Promise<string[]>((r) => (answerClaim = r)) : undefined)
    offered({ ...click('codex', 9), at: Date.now() })
    await until(() => called('delivery:claim').includes('click-9'))
    wants(['pi'])
    answerClaim(['click-9'])
    await until(() => called('delivery:release').includes('click-9'))
    expect((await clicksFor('codex', 9))?.clicks).toEqual([])
    expect((await local<{ held: number }>('/health'))?.held).toBe(0)
    expect(stand.codex).toEqual([])
  })

  test('a click that was being claimed for Codex’s own queue when the person disconnected Codex is given back, and Codex’s command is never run for it', async () => {
    await start()
    let answerClaim: (ids: string[]) => void = () => {}
    stand.answer = (name) => (name === 'delivery:claim' ? new Promise<string[]>((r) => (answerClaim = r)) : undefined)
    offered(click('codex', 14))
    await until(() => called('delivery:claim').includes('click-14'))
    wants(['pi'])
    answerClaim(['click-14'])
    await until(() => called('delivery:release').includes('click-14'))
    await settled()
    expect(stand.codex).toEqual([])
  })

  test('a click whose keeping was being renewed when the person disconnected its app goes back to waiting, and is handed to nothing', async () => {
    await start()
    await session('pi', 15)
    offered(click('pi', 15))
    await until(() => called('delivery:claim').includes('click-15'))
    // The add-on has asked and been given it, and goes on asking, so the click is kept and its keeping renewed
    expect((await clicksFor('pi', 15))?.clicks.map((c) => c.id)).toEqual(['click-15'])
    let answerRenewal: (ids: string[]) => void = () => {}
    stand.answer = (name) => (name === 'delivery:renew' ? new Promise<string[]>((r) => (answerRenewal = r)) : undefined)
    const asking = setInterval(() => void session('pi', 15), 500)
    try {
      await until(() => called('delivery:renew').includes('click-15'), 25_000)
      wants(['codex'])
      answerRenewal(['click-15'])
      await until(() => called('delivery:release').includes('click-15'))
      expect((await local<{ held: number }>('/health'))?.held).toBe(0)
      expect((await clicksFor('pi', 15))?.clicks).toEqual([])
    } finally {
      clearInterval(asking)
    }
  }, 40_000)

  test('an agent that waits for a click still gets it there, connected or not', async () => {
    await start('socket', { wanted: [] })
    const waiting = await local<{ ok: boolean; sessions?: { harness: string; id: string }[] }>('/waiting', {
      method: 'POST',
      body: { id: 'waiter-7', session: { harness: 'codex', id: 'conversation-7' } },
    })
    expect(waiting).toEqual({ ok: true, sessions: [{ harness: 'codex', id: 'conversation-7' }] })
    expect(await local('/waiting', { method: 'POST', body: { id: 'waiter-8', slug: 'page-8' } })).toEqual({ ok: true })
  })
})

describe.skipIf(process.platform === 'win32')('what the connector writes down when something goes wrong', () => {
  const session = { harness: 'pi', id: 'conversation-1' }
  const offer = () =>
    stand.watching.get('delivery:inboxPage')!([
      { id: 'click-1', artifact: 'plan', title: 'A page', name: 'approve', payload: '{}', at: Date.now() - 1000, attended: true, session },
    ])
  /** The line the connector writes when asking It for a click fails with this error. */
  const written = async (err: unknown) => {
    await start()
    await local('/session', { method: 'POST', body: { harness: 'pi', session: 'conversation-1' } })
    stand.answer = (name) => (name === 'delivery:claim' ? Promise.reject(err) : undefined)
    offer()
    await until(() => said.some((line) => line.startsWith('delivery: ')))
    const line = said.find((line) => line.startsWith('delivery: '))!
    await stop?.()
    stop = null
    said.length = 0
    return line
  }

  test('a refusal’s code, a system’s code and a kind of error are written as they are', async () => {
    expect(await written(Object.assign(new Error('no'), { data: { code: 'rate_limited' } }))).toBe('delivery: rate_limited')
    expect(await written(Object.assign(new Error('no'), { code: 'ECONNREFUSED' }))).toBe('delivery: ECONNREFUSED')
    expect(await written(new TypeError('/home/chris/plans could not be read'))).toBe('delivery: TypeError')
  })

  test('a code or a name that is not one word is not written: it could repeat a folder’s name or what a person typed', async () => {
    expect(await written(Object.assign(new Error('no'), { code: '/home/chris/My Plans' }))).toBe('delivery: Error')
    expect(await written(Object.assign(new Error('no'), { code: 'a b', name: 'Chris’s plan failed' }))).toBe('delivery: error')
    expect(await written(Object.assign(new Error('no'), { data: '{"code":"not_found","message":"C:\\Users\\Chris"}' }))).toBe('delivery: not_found')
    expect(await written('the plan for Chris')).toBe('delivery: error')
  })
})

describe.skipIf(process.platform === 'win32')('what a caller wrote as the thing it asks for', () => {
  const PRIVATE = 'PRIVATE-NAME-of-a-plan'
  /** Sends a request by the bytes, with the connector's token, and gives the status it was answered with. */
  const asked = (info: ConnectorInfo, first: string, body = '') =>
    new Promise<number>((resolve, reject) => {
      const socket = net.connect({ path: info.socket! })
      let got = ''
      socket
        .on('data', (piece) => (got += piece))
        .on('error', reject)
        .on('close', () => resolve(Number(got.split(' ')[1])))
      socket.write(
        `${first} HTTP/1.1\r\nHost: local\r\nConnection: close\r\nx-it-token: ${info.token}\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
      )
    })

  test('is answered as no address when it is none, and is written into the log by neither that answer nor a fault', async () => {
    const info = await start()
    // Something that is no address at all, with a name in it that must go nowhere
    expect(await asked(info, `GET http://[${PRIVATE}`)).toBe(400)
    expect(await asked(info, `GET /${PRIVATE}?name=${PRIVATE}`)).toBe(404)
    // And a fault of the connector's own, on the way to answering a request that names the same thing: where it keeps the ids a conversation had cannot be written
    mkdirSync(path.join(home, 'aliases.json'))
    expect(await asked(info, `POST /session?name=${PRIVATE}`, JSON.stringify({ harness: 'pi', session: 'now', was: 'before' }))).toBe(500)
    const fault = said.find((line) => line.startsWith('a request to the connector failed'))
    expect(fault).toMatch(/^a request to the connector failed \(POST \/session: [A-Za-z][A-Za-z0-9_]*\)$/)
    expect(said.join('\n')).not.toContain(PRIVATE)
    expect(said.filter((line) => line.startsWith('a request to the connector failed'))).toHaveLength(1)
  })
})

describe.skipIf(process.platform === 'win32')('a click claimed for an add-on that is not the one to be given it after all', () => {
  test('one whose claim is answered after the waiter began is given back, and is not kept for the add-on', async () => {
    await start()
    const session = { harness: 'pi', id: 'conversation-1' }
    // The add-on is listening: it has just asked
    expect(await local('/session', { method: 'POST', body: { harness: 'pi', session: 'conversation-1' } })).toEqual({ ok: true })
    let answerClaim: (ids: string[]) => void = () => {}
    stand.answer = (name) => (name === 'delivery:claim' ? new Promise<string[]>((r) => (answerClaim = r)) : undefined)
    stand.watching.get('delivery:inboxPage')!([
      { id: 'click-9', artifact: 'plan', title: 'A page', name: 'approve', payload: '{}', at: Date.now() - 1000, attended: true, session },
    ])
    const asked = (name: string) => stand.calls.filter((c) => c.name === name).flatMap((c) => c.args.ids ?? [c.args.id])
    await until(() => asked('delivery:claim').includes('click-9'))
    expect(await local('/waiting', { method: 'POST', body: { id: 'waiter-9', session } })).toMatchObject({ ok: true })
    answerClaim(['click-9'])
    await until(() => asked('delivery:release').includes('click-9'))
    expect((await local<{ held: number }>('/health'))?.held).toBe(0)
  })

  test('a receipt for a click that is held here and has been given to nobody yet is not taken: it is an old one, from whoever had the click before it was claimed afresh', async () => {
    await start()
    const session = { harness: 'pi', id: 'conversation-1' }
    expect(await local('/session', { method: 'POST', body: { harness: 'pi', session: 'conversation-1' } })).toEqual({ ok: true })
    stand.watching.get('delivery:inboxPage')!([
      { id: 'click-5', artifact: 'plan', title: 'A page', name: 'approve', payload: '{}', at: Date.now() - 1000, attended: true, session },
    ])
    const asked = (name: string) => stand.calls.filter((c) => c.name === name).flatMap((c) => c.args.ids ?? [c.args.id])
    for (let n = 0; n < 100 && (await local<{ held: number }>('/health'))?.held !== 1; n++) await new Promise((r) => setTimeout(r, 30))
    // Held for the conversation, which has not asked for it yet: a receipt that names it is not this hand-over's
    expect(await local('/ack', { method: 'POST', body: { ids: ['click-5'] } })).toEqual({ ok: true, acked: 0 })
    expect((await local<{ held: number }>('/health'))?.held).toBe(1)
    expect(asked('delivery:handedOff')).toEqual([])
    // Given out to its conversation, its receipt is taken
    expect((await local<{ clicks: { id: string }[] }>('/clicks?harness=pi&session=conversation-1'))?.clicks.map((c) => c.id)).toEqual(['click-5'])
    expect(await local('/ack', { method: 'POST', body: { ids: ['click-5'] } })).toEqual({ ok: true, acked: 1 })
    await until(() => asked('delivery:handedOff').includes('click-5'))
  })

  test('a click held for a conversation is held no longer than It gives it, though this machine’s clock is set back meanwhile', async () => {
    await start()
    const session = { harness: 'pi', id: 'conversation-1' }
    expect(await local('/session', { method: 'POST', body: { harness: 'pi', session: 'conversation-1' } })).toEqual({ ok: true })
    stand.watching.get('delivery:inboxPage')!([
      { id: 'click-5', artifact: 'plan', title: 'A page', name: 'approve', payload: '{}', at: Date.now() - 1000, attended: true, session },
    ])
    for (let n = 0; n < 100 && (await local<{ held: number }>('/health'))?.held !== 1; n++) await new Promise((r) => setTimeout(r, 30))
    expect((await local<{ held: number }>('/health'))?.held).toBe(1)
    // From here It cannot be reached to make the hold good again, and gives the click to another machine when its half minute
    // is over: it is no longer among what It offers this one
    stand.answer = (name) => (name === 'delivery:renew' ? Promise.reject(new Error('no answer')) : undefined)
    stand.watching.get('delivery:inboxPage')!([])
    expect((await local<{ held: number }>('/health'))?.held).toBe(1)
    const began = Date.now()
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      // The machine's clock is set back a minute, which a pass of the connector sees, and then more than half a minute goes by
      vi.setSystemTime(began - 60_000)
      await new Promise((r) => setTimeout(r, 1500))
      vi.setSystemTime(began - 60_000 + 31_000)
      await until(
        () =>
          said.some(
            (line) =>
              line.includes('click click-5 is not this machine’s to deliver any more') ||
              line.includes("click click-5 is not this machine's to deliver any more"),
          ),
        10_000,
      )
      // By its own clock the hold had most of a minute left. It is not believed: nothing is given to the add-on that asks
      expect((await local<{ held: number }>('/health'))?.held).toBe(0)
      expect((await local<{ clicks: { id: string }[] }>('/clicks?harness=pi&session=conversation-1'))?.clicks).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  }, 30_000)

  test('an add-on that went away while its asking was being answered is counted as given nothing: the click claimed for it meanwhile is not written down as handed over, and is handed to it when it asks again', async () => {
    // No pass but those the click and the askings begin
    standIn()
    const info = await start()
    const session = { harness: 'pi', id: 'conversation-1' }
    const click = { id: 'click-1', artifact: 'plan', title: 'A page', name: 'approve', payload: '{}', at: Date.now() - 1000, attended: true, session }
    const asked = (name: string) => stand.calls.filter((c) => c.name === name).flatMap((c) => c.args.ids ?? [c.args.id])
    /** What the connector wrote down of the click, in the order it wrote it. */
    const journal = () =>
      (existsSync(path.join(home, 'journal.jsonl')) ? readFileSync(path.join(home, 'journal.jsonl'), 'utf8') : '')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { event: string; id: string })
        .filter((line) => line.id === 'click-1')
        .map((line) => line.event)
    // The click is there before its conversation is heard from, so nothing is done with it yet
    stand.watching.get('delivery:inboxPage')!([click])
    await settled()
    let answerClaim: (ids: string[]) => void = () => {}
    stand.answer = (name) => (name === 'delivery:claim' ? new Promise<string[]>((r) => (answerClaim = r)) : undefined)
    // The add-on asks, by the bytes, on a connection of its own, and its asking is what has the click claimed for it
    const asking = net.connect({ path: info.socket! })
    asking.on('error', () => {})
    let answered = ''
    asking.on('data', (piece) => (answered += piece))
    asking.write(`GET /clicks?harness=pi&session=conversation-1 HTTP/1.1\r\nHost: local\r\nx-it-token: ${info.token}\r\n\r\n`)
    await until(() => asked('delivery:claim').includes('click-1'))
    // It goes away while It is still answering the claim, and the connector has heard that it has before the claim is answered
    asking.destroy()
    await local('/health')
    await local('/health')
    answerClaim(['click-1'])
    await until(async () => (await local<{ held: number }>('/health'))?.held === 1)
    // Whatever was to be done for that asking is done by the time another has been answered
    await local('/health')
    expect([journal(), answered]).toEqual([['claimed'], ''])
    // Asked again by an add-on that is there, the click is handed over, and that is written down
    stand.answer = null
    expect((await local<{ clicks: { id: string }[] }>('/clicks?harness=pi&session=conversation-1'))?.clicks.map((c) => c.id)).toEqual(['click-1'])
    expect(journal()).toEqual(['claimed', 'served'])
  })
})

describe.skipIf(process.platform === 'win32')('receipts, by which what this machine says of one taking of a click is told from what it says of another', () => {
  const RECEIPT = /^[A-Za-z0-9_-]{16,64}$/
  const pi = { harness: 'pi', id: 'conversation-1' }
  /** A click for the Pi conversation, which its add-on asks for, or with a thread named, for a Codex conversation that some Codex has open. */
  const click = (n: number, thread?: number) => ({
    id: `click-${n}`,
    artifact: `page-${n}`,
    title: 'A page',
    name: 'approve',
    payload: '{"plan":"B"}',
    at: Date.now() - 10_000 + n,
    attended: true,
    session: thread === undefined ? pi : { harness: 'codex', id: `thread-${thread}` },
  })
  const offered = (...clicks: ReturnType<typeof click>[]) => stand.watching.get('delivery:inboxPage')!(clicks)
  /** What It was told with each call of a function, in order. */
  const told = (name: string) => stand.calls.filter((c) => c.name === name).map((c) => c.args)
  const listening = () => local('/session', { method: 'POST', body: { harness: 'pi', session: pi.id } })
  /** The add-on asks for its clicks, as one of this build does, or as one loaded from a build before receipts. */
  const asks = (receipts = true) => local<{ clicks: { id: string; receipt?: string }[] }>(`/clicks?harness=pi&session=${pi.id}${receipts ? '&receipts=1' : ''}`)
  const ack = (ids: string[], receipts?: (string | null)[]) =>
    local<{ acked: number }>('/ack', { method: 'POST', body: { ids, ...(receipts ? { receipts } : {}) } }).then((r) => r?.acked)
  const held = async () => (await local<{ held: number }>('/health'))?.held
  /** It has said at its door whether it takes receipts, and the connector has heard it. */
  const doorAnswered = async () => {
    await until(() => stand.doorAnswered > 0)
    await settled()
  }
  const kept = () => readJson<{ returning: string[]; accepted: string[]; receipts?: [string, string][] }>(path.join(home, 'delivery-recovery.json'))!
  /** Everything the connector wrote where a receipt is never to be: its log and its journal. */
  const written = () => `${said.join('\n')}\n${existsSync(path.join(home, 'journal.jsonl')) ? readFileSync(path.join(home, 'journal.jsonl'), 'utf8') : ''}`

  test('a click is taken under a receipt, given to its add-on with it, and received and told to It by it alone', async () => {
    await start()
    await doorAnswered()
    await listening()
    offered(click(1))
    await until(async () => (await held()) === 1)
    const [taken] = told('delivery:claim')
    expect(taken).toMatchObject({ ids: ['click-1'], for: pi })
    expect(taken.receipt).toMatch(RECEIPT)
    // Kept before It was asked, so that the taking is known whatever becomes of the answer
    expect(kept().receipts).toEqual([['click-1', taken.receipt]])
    // The add-on is given the click with the receipt of the taking it is held by
    expect((await asks())?.clicks.map((c) => [c.id, c.receipt])).toEqual([['click-1', taken.receipt]])
    // Named with no receipt, or with another, it is not received: that is a word of some other taking
    expect(await ack(['click-1'])).toBe(0)
    expect(await ack(['click-1'], ['a-receipt-of-another-taking'])).toBe(0)
    expect(await ack(['click-1'], [null])).toBe(0)
    expect(await held()).toBe(1)
    expect(told('delivery:handedOff')).toEqual([])
    expect(await ack(['click-1'], [taken.receipt])).toBe(1)
    await until(() => told('delivery:handedOff').length === 1)
    expect(told('delivery:handedOff')).toEqual([{ id: 'click-1', route: 'addon', receipt: taken.receipt }])
    // Once It has been told, the receipt is kept no longer, and it was never written to the log or the journal
    await until(() => kept().receipts?.length === 0)
    expect(written()).not.toContain(taken.receipt)
  })

  test('a click given back and taken again is not received by the receipt of the taking before, and is by the one it is held by now', async () => {
    await start()
    await doorAnswered()
    await listening()
    offered(click(1))
    await until(async () => (await held()) === 1)
    const first = (await asks())!.clicks[0]!.receipt!
    // The person disconnects Pi: what was held for it goes back, by the receipt it was taken under
    wants(['codex'])
    await until(() => told('delivery:release').length === 1)
    expect(told('delivery:release')).toEqual([{ id: 'click-1', receipt: first }])
    // And connects it again: the click is taken afresh, under another receipt, and given out under that
    wants(['codex', 'pi'])
    await listening()
    offered(click(1))
    await until(async () => (await held()) === 1)
    const second = (await asks())!.clicks[0]!.receipt!
    expect(second).toMatch(RECEIPT)
    expect(second).not.toBe(first)
    expect(told('delivery:claim').map((c) => c.receipt)).toEqual([first, second])
    // The word of the first taking arrives now, late: it is not this taking's, and the click stays held
    expect(await ack(['click-1'], [first])).toBe(0)
    expect(await held()).toBe(1)
    expect(told('delivery:handedOff')).toEqual([])
    expect(await ack(['click-1'], [second])).toBe(1)
    await until(() => told('delivery:handedOff').length === 1)
    expect(told('delivery:handedOff')[0]).toEqual({ id: 'click-1', route: 'addon', receipt: second })
    expect(written()).not.toContain(first)
    expect(written()).not.toContain(second)
  })

  test('an add-on loaded from a build before receipts is given none and is believed by a click’s id, for a click given to it in this taking and no other', async () => {
    await start()
    await doorAnswered()
    await listening()
    offered(click(1), click(2))
    await until(async () => (await held()) === 2)
    // It asks as it always did, and is given the clicks as it always was. Only the first two fit one answer
    const got = (await asks(false))!.clicks
    expect(got.map((c) => c.id)).toEqual(['click-1', 'click-2'])
    expect(got.every((c) => !('receipt' in c))).toBe(true)
    expect(await ack(['click-1'])).toBe(1)
    await until(() => told('delivery:handedOff').length === 1)
    // It is told by the receipt this machine holds the click by, whatever the add-on said it by
    expect(told('delivery:handedOff')[0]).toMatchObject({ id: 'click-1', route: 'addon', receipt: told('delivery:claim')[0]!.receipt })
    // A click that was given out under its receipt, to an add-on that asks for them, is not received on its id alone
    offered(click(2), click(3))
    await until(async () => (await held()) === 2)
    const third = (await asks())!.clicks.find((c) => c.id === 'click-3')!
    expect(third.receipt).toMatch(RECEIPT)
    expect(await ack(['click-3'])).toBe(0)
    expect(await ack(['click-3'], [third.receipt!])).toBe(1)
  })

  test('an It from before receipts is told of every taking by the click’s id alone, as it always was, and the add-on is still believed by the receipt it was given', async () => {
    stand.takes = false
    standIn()
    await start()
    await doorAnswered()
    await listening()
    offered(click(1), click(2, 2))
    await until(async () => (await held()) === 1)
    const given = (await asks())!.clicks[0]!
    expect(given.receipt).toMatch(RECEIPT)
    expect(await ack(['click-1'], ['a-receipt-of-another-taking'])).toBe(0)
    expect(await ack(['click-1'], [given.receipt!])).toBe(1)
    await until(() => told('delivery:handedOff').length === 1)
    // Codex's queue refuses the other click until it is set aside
    let now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    try {
      for (let n = 1; n <= 4; n++) {
        if (n > 1) {
          now += 601_000
          await pass()
        }
        await until(() => stand.codex.length === n)
        stand.codex[n - 1]!.end(new Error('declined'))
        await settled()
      }
      await until(() => told('delivery:park').length === 1)
    } finally {
      clock.mockRestore()
    }
    // Nothing It was told carries a receipt: an It that does not take one would refuse the whole call
    for (const name of ['delivery:claim', 'delivery:release', 'delivery:renew', 'delivery:handedOff', 'delivery:park', 'delivery:lost'])
      for (const args of told(name)) expect([name, Object.keys(args).filter((k) => k.startsWith('receipt'))]).toEqual([name, []])
    expect(told('delivery:claim').length).toBeGreaterThanOrEqual(5)
    expect(kept().receipts).toEqual([])
  })

  test('a waiter that tells It by receipt is given a click its add-on was given with the receipt it is held by, and one from before receipts is given it as it always was and has It told for it', async () => {
    await start()
    await doorAnswered()
    await listening()
    offered(click(1), click(2))
    await until(async () => (await held()) === 2)
    const given = (await asks())!.clicks
    expect(given.map((c) => c.id)).toEqual(['click-1', 'click-2'])
    // One of this version, waiting on the first click's page, says that it tells It by receipt, and is given the click with its receipt
    const answer = await local<{ clicks?: { id: string; receipt?: string }[] }>('/waiting', {
      method: 'POST',
      body: { id: 'waiter', slug: 'page-1', receipts: true },
    })
    expect(answer?.clicks?.map((c) => [c.id, c.receipt])).toEqual([['click-1', given[0]!.receipt]])
    expect(await held()).toBe(1)
    // An `it wait` still running from before an update, on the second click's page, says no such
    // thing. It is given the click all the same, with no receipt: withheld, the click would wait
    // behind the very turn that is waiting for it, which its add-on cannot hand it to
    const old = await local<{ clicks?: { id: string; receipt?: string }[] }>('/waiting', { method: 'POST', body: { id: 'old-waiter', slug: 'page-2' } })
    expect(old?.clicks?.map((c) => [c.id, 'receipt' in c])).toEqual([['click-2', false]])
    expect(await held()).toBe(0)
    // What it tells It of the click itself, with no receipt, It refuses. So once it says it has
    // printed it, this machine tells It for it, by the receipt it holds the click by, and not before
    expect(told('delivery:handedOff')).toEqual([])
    await local('/waiting', { method: 'POST', body: { id: 'old-waiter', slug: 'page-2', got: ['click-2'] } })
    await until(() => told('delivery:handedOff').length === 1)
    expect(told('delivery:handedOff')).toEqual([{ id: 'click-2', route: 'waiter', receipt: given[1]!.receipt }])
    // And only for the waiter that was given it, once
    await local('/waiting', { method: 'POST', body: { id: 'old-waiter', slug: 'page-2', got: ['click-2', 'click-1'], done: true } })
    await local('/waiting', { method: 'POST', body: { id: 'another-old-waiter', slug: 'page-1', got: ['click-1'] } })
    await settled()
    expect(told('delivery:handedOff')).toHaveLength(1)
    for (const c of given) expect(written()).not.toContain(c.receipt)
  })

  test('a waiter from before receipts that says late that it printed a click has nothing told for it once the click was taken again for another conversation', async () => {
    await start()
    await doorAnswered()
    await listening()
    offered(click(1))
    await until(async () => (await held()) === 1)
    const first = (await asks())!.clicks[0]!.receipt!
    // An `it wait` still running from before an update, waiting for its conversation's clicks, is given the click its add-on was given
    const old = await local<{ clicks?: { id: string }[] }>('/waiting', { method: 'POST', body: { id: 'old-waiter', slug: null, session: pi } })
    expect(old?.clicks?.map((c) => c.id)).toEqual(['click-1'])
    expect(await held()).toBe(0)
    // Before it says that it printed the click, the page is taken over by another conversation
    // on this machine, and the click is taken anew for that one, under another receipt
    const other = { harness: 'pi', id: 'conversation-2' }
    await local('/session', { method: 'POST', body: { harness: 'pi', session: other.id } })
    offered({ ...click(1), session: other })
    await until(async () => (await held()) === 1)
    const takings = told('delivery:claim')
    expect(takings.map((c) => [c.ids, c.for])).toEqual([
      [['click-1'], pi],
      [['click-1'], other],
    ])
    expect(takings[1]!.receipt).toMatch(RECEIPT)
    expect(takings[1]!.receipt).not.toBe(first)
    // Now the waiter says so. It was given the click under the first taking, and the later one
    // has handed nothing over: It is told nothing for the waiter, and the click stays held
    await local('/waiting', { method: 'POST', body: { id: 'old-waiter', slug: null, session: pi, got: ['click-1'] } })
    await settled()
    expect(told('delivery:handedOff')).toEqual([])
    expect(await held()).toBe(1)
    // The conversation the click is held for is given it under the later receipt, and its word is what It is told
    const given = (await local<{ clicks: { id: string; receipt?: string }[] }>(`/clicks?harness=pi&session=${other.id}&receipts=1`))!.clicks
    expect(given.map((c) => [c.id, c.receipt])).toEqual([['click-1', takings[1]!.receipt]])
    expect(await ack(['click-1'], [given[0]!.receipt!])).toBe(1)
    await until(() => told('delivery:handedOff').length === 1)
    expect(told('delivery:handedOff')).toEqual([{ id: 'click-1', route: 'addon', receipt: takings[1]!.receipt }])
    expect(written()).not.toContain(first)
    expect(written()).not.toContain(takings[1]!.receipt)
  })

  test('a connector that starts again tells It by the kept receipt what the one before handed over, and by none where the record is from before receipts', async () => {
    standIn()
    await start()
    await doorAnswered()
    // Codex's queue takes the click, and It cannot be told so before the connector ends
    stand.answer = (name) => (name === 'delivery:handedOff' ? Promise.reject(new Error('offline')) : undefined)
    offered(click(1, 1))
    await until(() => stand.codex.length === 1)
    stand.codex[0]!.end()
    await until(() => told('delivery:handedOff').length >= 1)
    const receipt = told('delivery:claim')[0]!.receipt as string
    expect(receipt).toMatch(RECEIPT)
    await settled()
    expect(kept()).toMatchObject({ accepted: ['click-1'], receipts: [['click-1', receipt]] })
    const folder = home
    await stop!()
    stop = null
    stand.calls.length = 0
    stand.answer = null
    // The one that starts gives back what this machine held, and tells It of the hand-over by the receipt that was kept
    await start('socket', {}, () => {}, folder)
    await until(() => told('delivery:handedOff').length === 1)
    expect(told('delivery:handedOff')).toEqual([{ id: 'click-1', route: 'queue', receipt }])
    await until(() => kept().accepted.length === 0)
    expect(kept().receipts).toEqual([])
    expect(written()).not.toContain(receipt)
    // A record that 0.1.45 left, of a click handed over and not confirmed, names no receipt: It is told with none, as that connector took it
    await stop!()
    stop = null
    stand.calls.length = 0
    await start('socket', {}, (folder) => {
      writeFileSync(
        path.join(folder, 'delivery-recovery.json'),
        JSON.stringify({ version: 1, waiters: [], marks: [], accepted: ['click-9'], returning: ['click-9'], targets: [['click-9', 'codex:thread-9']] }),
      )
      writeFileSync(path.join(folder, 'journal.jsonl'), `${JSON.stringify({ event: 'queued', id: 'click-9' })}\n`)
    })
    await until(() => told('delivery:handedOff').length === 1)
    expect(told('delivery:handedOff')).toEqual([{ id: 'click-9', route: 'queue' }])
  })

  describe('setting aside, and a conversation that is heard from again', () => {
    let now = 0
    let clock: { mockRestore: () => void } | undefined
    beforeEach(() => {
      now = Date.now()
      clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    })
    afterEach(() => clock?.mockRestore())
    /** Codex's queue refuses the click each time it is tried, as often as it is tried before it is given up on. */
    const refusedFourTimes = async () => {
      const from = stand.codex.length
      for (let n = 1; n <= 4; n++) {
        if (n > 1) {
          now += 601_000
          await pass()
        }
        await until(() => stand.codex.length === from + n)
        stand.codex[from + n - 1]!.end(new Error('declined'))
        await settled()
      }
    }
    /** Whether the click is tried again within the longest pause between its tries. */
    const triedAgain = async () => {
      const from = stand.codex.length
      for (let i = 0; i < 3 && stand.codex.length === from; i++) {
        now += 601_000
        await pass()
        await settled()
      }
      return stand.codex.length > from
    }

    test('a click is set aside by the receipt of the taking that gave up on it, and one It answers `again` for is not set aside here and is tried afresh at once', async () => {
      standIn()
      await start()
      await doorAnswered()
      // It says `again`: the click's conversation was heard from again since the taking was made, and nothing is set aside
      let answer: boolean | 'again' = 'again'
      stand.answer = (name) => (name === 'delivery:park' ? answer : undefined)
      offered(click(1, 1))
      await refusedFourTimes()
      await until(() => told('delivery:park').length === 1)
      const takings = told('delivery:claim').map((c) => c.receipt)
      expect(takings).toHaveLength(4)
      expect(new Set(takings).size).toBe(4)
      expect(told('delivery:park')[0]).toEqual({ id: 'click-1', receipt: takings[3], for: click(1, 1).session, all: true })
      await settled()
      // Offered again, it is tried at once, with none of its tries counted against it: four more before it is given up on again
      const tried = stand.codex.length
      offered(click(1, 1))
      await until(() => stand.codex.length === tried + 1)
      stand.codex[tried]!.end(new Error('declined'))
      await settled()
      expect(told('delivery:park')).toHaveLength(1)
      answer = true
      for (let n = 2; n <= 4; n++) {
        now += 601_000
        await pass()
        await until(() => stand.codex.length === tried + n)
        stand.codex[tried + n - 1]!.end(new Error('declined'))
        await settled()
      }
      await until(() => told('delivery:park').length === 2)
      await settled()
      // Set aside now, by the receipt of the last taking: on offer again as it was, it is not tried
      expect(told('delivery:park')[1]).toMatchObject({ id: 'click-1', receipt: told('delivery:claim').at(-1)!.receipt })
      offered(click(1, 1))
      expect(await triedAgain()).toBe(false)
      for (const taken of told('delivery:claim')) expect(written()).not.toContain(taken.receipt)
    })

    test('a setting aside that It is still being told of when the conversation is heard from again leaves nothing set aside on this machine, and It is told the conversation is back', async () => {
      standIn()
      await start()
      await doorAnswered()
      // It takes its time to answer the setting aside
      let answerPark!: (set: boolean) => void
      stand.answer = (name) => (name === 'delivery:park' ? new Promise<boolean>((r) => (answerPark = r)) : undefined)
      offered(click(1, 1))
      await refusedFourTimes()
      await until(() => told('delivery:park').length === 1)
      // Meanwhile the person opens the conversation: its hooks are heard from, and It is asked to give back what was set aside
      expect(await local('/session', { method: 'POST', body: { harness: 'codex', session: 'thread-1', busy: false } })).toEqual({ ok: true })
      await until(() => told('delivery:unpark').length === 1)
      expect(told('delivery:unpark')[0]).toEqual({ for: { harness: 'codex', id: 'thread-1' } })
      // The answer to the setting aside arrives after that, and says it was set aside
      answerPark(true)
      await settled()
      // It is not taken for set aside here: offered again, it is tried at once
      const tried = stand.codex.length
      offered(click(1, 1))
      await until(() => stand.codex.length === tried + 1)
    })

    test('It is told that a conversation is back until it has answered, and no more once it has', async () => {
      standIn()
      await start()
      await doorAnswered()
      let refusals = 2
      stand.answer = (name) => (name === 'delivery:unpark' && refusals-- > 0 ? Promise.reject(new Error('offline')) : undefined)
      await listening()
      await until(() => told('delivery:unpark').length === 1)
      // It could not be reached. It is asked again with a pass a second later, and again two seconds after that, and not with the passes between
      await pass()
      expect(told('delivery:unpark')).toHaveLength(1)
      now += 1100
      await pass()
      await until(() => told('delivery:unpark').length === 2)
      now += 1100
      await pass()
      expect(told('delivery:unpark')).toHaveLength(2)
      now += 1100
      await pass()
      await until(() => told('delivery:unpark').length === 3)
      expect(told('delivery:unpark')).toEqual([{ for: pi }, { for: pi }, { for: pi }])
      // It answered: it is asked no more
      for (let i = 0; i < 5; i++) {
        now += 70_000
        await pass()
      }
      expect(told('delivery:unpark')).toHaveLength(3)
    })
  })
})

describe.skipIf(process.platform === 'win32')('a click for a Codex conversation, where T3 Code is running', () => {
  const click = (n: number, thread = n) => ({
    id: `click-${n}`,
    artifact: `page-${n}`,
    title: 'A page',
    name: 'approve',
    payload: '{"plan":"B"}',
    at: Date.now() - 10_000 + n,
    attended: true,
    session: { harness: 'codex', id: `thread-${thread}` },
  })
  const offered = (...clicks: ReturnType<typeof click>[]) => stand.watching.get('delivery:inboxPage')!(clicks)
  const called = (name: string) => stand.calls.filter((c) => c.name === name).flatMap((c) => c.args.ids ?? [c.args.id])
  const turn = (n: number, busy: boolean) => local('/session', { method: 'POST', body: { harness: 'codex', session: `thread-${n}`, busy } })
  /**
   * T3 Code is running, and It answers as it does: a click it has been told was handed over is
   * given to no machine again, whatever a list of what is waiting still says for a moment.
   */
  const withT3Code = () => {
    stand.t3.running = true
    const handed = new Set<string>()
    stand.answer = (name, args) => {
      if (name === 'delivery:handedOff') handed.add(args.id)
      if (name === 'delivery:claim') return (args.ids as string[]).filter((id) => !handed.has(id))
      return undefined
    }
  }
  /** What each waiter has been given, which it says with its next asking, as `it wait` does once it has printed it. */
  const printed = new Map<number, string[]>()
  beforeEach(() => printed.clear())
  const waitingFor = async (n: number, page?: number) => {
    const answer = await local<{ ok: boolean; clicks?: { id: string }[] }>('/waiting', {
      method: 'POST',
      body: {
        id: `waiter-${n}`,
        session: { harness: 'codex', id: `thread-${n}` },
        ...(page === undefined ? {} : { slug: `page-${page}` }),
        ...(printed.has(n) ? { got: printed.get(n) } : {}),
      },
    })
    if (answer?.clicks?.length) printed.set(n, [...(printed.get(n) ?? []), ...answer.clicks.map((c) => c.id)])
    return answer
  }

  test.each([false, true])('an attended ninth click is delivered after timer turns exhaust their budget, while discovery advances: %s', async (rotate) => {
    withT3Code()
    standIn()
    stand.t3.threads.set('thread-30', 't3-thread-budget')
    await start()
    for (let n = 1; n <= 3; n++) {
      offered({ ...click(n, 30), attended: false })
      await until(() => called('delivery:handedOff').includes(`click-${n}`))
    }
    expect(stand.t3.sent).toHaveLength(3)
    const timers = Array.from({ length: 8 }, (_, i) => ({ ...click(10 + i, 30), attended: false }))
    offered(...timers)
    await pass(2)
    expect(stand.t3.sent).toHaveLength(3)
    const attended = click(18, 30)
    const answer = stand.answer!
    let resume: (() => void) | undefined
    stand.answer = (name, args) => {
      if (rotate && name === 'delivery:claim' && args.ids[0] === timers[0]!.id && !resume)
        return new Promise((resolve) => {
          resume = () => resolve(answer(name, args) ?? args.ids)
        })
      return answer(name, args)
    }
    stand.watching.get('delivery:inboxPage')!({ clicks: [...timers, attended], after: [{ harness: 'codex', id: 'thread-30' }] })
    if (rotate) {
      await until(() => resume !== undefined)
      await pass()
      offered()
      resume!()
    }
    await pass(2)
    expect(stand.t3.sent).toHaveLength(4)
    const sent = stand.t3.sent[3]!.text
    expect([...sent.matchAll(/\[action ([^\]]+)\]/g)].map((m) => m[1])).toEqual([...timers.slice(0, 7), attended].map((c) => c.id))
    for (const c of [...timers.slice(0, 7), attended]) expect(sent).toContain(`[action ${c.id}]`)
    expect(sent).not.toContain(`[action ${timers[7]!.id}]`)
    expect(called('delivery:handedOff')).toContain(attended.id)
    expect(called('delivery:handedOff')).not.toContain(timers[7]!.id)
    offered(timers[7]!)
    await pass(2)
    expect(stand.t3.sent).toHaveLength(4)
  })

  test('clicks that were to be put to a thread of a T3 Code that had just ended are not tried again until it is back, and then go at once, each once and in their order', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    withT3Code()
    stand.t3.threads.set('thread-1', 't3-thread-a')
    await start()
    stand.t3.gone = true
    offered(click(1))
    for (let i = 0; i < 5 && stand.t3.whats.length < 1; i++) await pass()
    // A later one for the same conversation comes meanwhile
    offered(click(1), { ...click(2), session: click(1).session })
    await pass(120)
    expect(stand.t3.whats).toEqual(['line click-1'])
    expect(called('delivery:handedOff')).toEqual([])
    // T3 Code is back, which its address says before anything is put to it
    stand.t3.gone = false
    await pass(5)
    expect(stand.t3.whats).toHaveLength(1)
    stand.t3.tookAt = performance.now()
    await pass(3)
    await until(() => called('delivery:handedOff').includes('click-1') && called('delivery:handedOff').includes('click-2'))
    const put = stand.t3.sent.flatMap((s) => [...s.text.matchAll(/\[action ([^\]]+)\]/g)].map((m) => m[1]))
    expect(put).toEqual(['click-1', 'click-2'])
    expect(stand.t3.sent.every((s) => s.thread === 't3-thread-a')).toBe(true)
  })

  /** How often the log says a thing by its code. */
  const saidOften = (code: string) => said.filter((line) => line.includes(`(${code})`)).length

  test('a T3 Code that does not let It in yet is asked once for all that wait, a little later each time, and their clicks go as soon as it does, each once and in order', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    withT3Code()
    for (const n of [1, 2, 3]) stand.t3.threads.set(`thread-${n}`, `t3-thread-${n}`)
    await start()
    stand.t3.shut = true
    const all = [click(1), click(2), click(3), { ...click(4), session: click(1).session }]
    offered(...all)
    for (let i = 0; i < 5 && !saidOften('t3_not_yet'); i++) await pass()
    await pass(2)
    const tried = stand.t3.whats.length
    // After 5, 15, 30 and 60 seconds, and after 60 more
    await pass(115)
    expect(stand.t3.letsInAsked).toBeGreaterThanOrEqual(3)
    expect(stand.t3.letsInAsked).toBeLessThanOrEqual(4)
    // The question alone is asked again, and none of the clicks
    expect(stand.t3.whats).toHaveLength(tried)
    expect([saidOften('t3_not_yet'), saidOften('t3_let_in')]).toEqual([1, 0])
    stand.t3.shut = false
    for (let i = 0; i < 70 && called('delivery:handedOff').length < 4; i++) await pass()
    const put = stand.t3.sent.flatMap((s) => [...s.text.matchAll(/\[action ([^\]]+)\]/g)].map((m) => m[1]))
    expect([...put].sort()).toEqual(['click-1', 'click-2', 'click-3', 'click-4'])
    expect(put.indexOf('click-1')).toBeLessThan(put.indexOf('click-4'))
    expect([saidOften('t3_not_yet'), saidOften('t3_let_in')]).toEqual([1, 1])
    // With nothing waiting, nothing is asked
    const asked = stand.t3.letsInAsked
    offered()
    await pass(200)
    expect(stand.t3.letsInAsked).toBe(asked)
  }, 60_000)

  test('a T3 Code that never lets It in is asked once a minute for as long as something waits, the log says so once, and each conversation is tried every ten minutes all the same', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    withT3Code()
    for (const n of [1, 2, 3]) stand.t3.threads.set(`thread-${n}`, `t3-thread-${n}`)
    await start()
    stand.t3.shut = true
    offered(click(1), click(2), click(3))
    for (let i = 0; i < 5 && !saidOften('t3_not_yet'); i++) await pass()
    await pass(120)
    for (let tenMinutes = 0; tenMinutes < 3; tenMinutes++) {
      const before = stand.t3.letsInAsked
      await pass(600)
      // What is asked takes a pass or more to be heard, and the minute runs from then
      expect(stand.t3.letsInAsked - before).toBeGreaterThanOrEqual(7)
      expect(stand.t3.letsInAsked - before).toBeLessThanOrEqual(10)
    }
    expect(stand.t3.whats.length).toBeGreaterThanOrEqual(9)
    expect(stand.t3.whats.length).toBeLessThanOrEqual(15)
    expect([saidOften('t3_not_yet'), saidOften('t3_let_in')]).toEqual([1, 0])
    // However long that was, what waits goes with the next asking. A pass here is shorter than an answer takes, so a few more go by than a minute has
    stand.t3.shut = false
    const handed = () => new Set(called('delivery:handedOff')).size
    for (let i = 0; i < 90 && handed() < 3; i++) {
      await pass()
      await pause(2)
    }
    expect(handed()).toBe(3)
  }, 120_000)

  test('a click for a conversation that has not been tried is tried at once, whatever is thought of T3 Code, and once it is taken those that wait go too', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    withT3Code()
    for (const n of [1, 2]) stand.t3.threads.set(`thread-${n}`, `t3-thread-${n}`)
    await start()
    stand.t3.shut = true
    offered(click(1))
    for (let i = 0; i < 5 && !saidOften('t3_not_yet'); i++) await pass()
    // Until an asking has just been answered, with a minute to go to the next
    await pass(130)
    const asked = stand.t3.letsInAsked
    for (let i = 0; i < 90 && stand.t3.letsInAsked === asked; i++) await pass()
    await pass(15)
    expect(stand.t3.letsInAsked).toBe(asked + 1)
    stand.t3.shut = false
    offered(click(1), click(2))
    for (let i = 0; i < 10 && new Set(called('delivery:handedOff')).size < 2; i++) {
      await pass()
      await pause(5)
    }
    expect(new Set(called('delivery:handedOff')).size).toBe(2)
  }, 60_000)

  /** What can be wrong with finding out that T3 Code is there again: how it failed to take the first click, and what is then made of it. */
  const never = () => new Promise<never>(() => {})
  const MISTAKEN: [string, 'gone' | 'shut', () => void][] = [
    [
      'T3 Code is never seen to be back',
      'gone',
      () => {
        stand.t3.unseen = true
      },
    ],
    [
      'the question whether it lets It in is answered no for ever',
      'shut',
      () => {
        stand.t3.letsIn = async () => T3_NOT_YET
      },
    ],
    [
      'that question is never answered',
      'shut',
      () => {
        stand.t3.letsIn = never
      },
    ],
    [
      'that question fails',
      'shut',
      () => {
        stand.t3.letsIn = () => Promise.reject(new Error('no'))
      },
    ],
    [
      'it is answered with nonsense',
      'shut',
      () => {
        stand.t3.letsIn = async () => ({ yes: 'no' })
      },
    ],
    [
      'it is answered that T3 Code has ended, though it runs',
      'shut',
      () => {
        stand.t3.letsIn = async () => T3_ENDED
      },
    ],
    [
      'it is answered yes long before T3 Code takes a message',
      'shut',
      () => {
        stand.t3.letsIn = async () => null
      },
    ],
    [
      'T3 Code is updated meanwhile, and is at another address',
      'shut',
      () => {
        stand.t3.letsIn = never
        stand.t3.origin = 'http://127.0.0.1:2'
      },
    ],
  ]
  /** The first click has failed, something is mistaken, and T3 Code takes messages again half a minute later. */
  const failedAndBack = async (how: 'gone' | 'shut', mistake: () => void) => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    withT3Code()
    for (const n of [1, 2]) stand.t3.threads.set(`thread-${n}`, `t3-thread-${n}`)
    await start()
    stand.t3[how] = true
    offered(click(1))
    for (let i = 0; i < 5 && stand.t3.whats.length < 1; i++) await pass()
    mistake()
    await pass(30)
    expect(called('delivery:handedOff')).toEqual([])
    stand.t3[how] = false
    stand.t3.tookAt = performance.now()
  }
  /** After how many seconds more a click has been handed over. */
  const secondsTo = async (id: string, most: number) => {
    let seconds = 0
    for (; seconds < most && !called('delivery:handedOff').includes(id); seconds++) await pass()
    return seconds
  }

  test.each(MISTAKEN)(
    'where %s, a click that was not sent goes after the ten minutes, as one always has',
    async (_, how, mistake) => {
      await failedAndBack(how, mistake)
      // The thirty seconds before count as well. A pass is shorter than an answer takes, so a few more go by
      expect(await secondsTo('click-1', 700)).toBeLessThan(600)
      expect(called('delivery:handedOff')).toEqual(['click-1'])
      expect(stand.t3.sent).toHaveLength(1)
    },
    60_000,
  )

  test.each(MISTAKEN)(
    'and where %s, a click for another conversation goes at once, as it always has',
    async (_, how, mistake) => {
      await failedAndBack(how, mistake)
      offered(click(1), click(2))
      expect(await secondsTo('click-2', 60)).toBeLessThan(10)
    },
    60_000,
  )

  test('a click that was cut off as it was tried early waits no longer than the ten minutes it was waiting already, and at least a minute', async () => {
    await failedAndBack('gone', () => {
      stand.t3.losing = true
    })
    // It goes at once, and T3 Code takes it, but its answer is lost
    for (let i = 0; i < 15 && !stand.t3.sent.length; i++) await pass()
    expect(stand.t3.sent).toHaveLength(1)
    stand.t3.losing = false
    const seconds = await secondsTo('click-1', 700)
    expect(seconds).toBeGreaterThan(300)
    expect(seconds).toBeLessThan(600)
    // The same message, which stands there once
    expect(new Set(stand.t3.whats)).toEqual(new Set(['line click-1']))
    expect(stand.t3.sent).toHaveLength(1)
  }, 60_000)

  /** What is written down of the messages T3 Code has not been heard to answer. */
  const unansweredNote = () => readJson<Record<string, { ids: string[]; name: string; refused: number }>>(path.join(home, 't3-unanswered.json'))
  const again = async () => {
    const folder = home
    await stop?.()
    stop = null
    stand.t3.lost.clear()
    stand.t3.refusals.clear()
    await start('socket', {}, undefined, folder)
  }

  test('a message is written down before it is sent, and no longer than until T3 Code has answered', async () => {
    withT3Code()
    stand.t3.threads.set('thread-1', 't3-thread-1')
    stand.t3.refusals.set('line click-1', 2)
    await start()
    let send = () => {}
    stand.t3.sendAfter = new Promise<void>((resolve) => {
      send = resolve
    })
    offered(click(1))
    await until(() => stand.t3.whats.length === 1)
    expect(unansweredNote()).toEqual({ 'click-1': { ids: ['click-1'], name: 'line click-1', refused: 2, at: expect.any(Number) } })
    send()
    await until(() => called('delivery:handedOff').includes('click-1'))
    expect(unansweredNote()).toBeNull()
    // Nor where T3 Code refuses it, or nothing was sent
    stand.t3.threads.set('thread-2', 't3-thread-2')
    stand.t3.threads.set('thread-3', 't3-thread-3')
    stand.t3.refusing = 'T3 Code refused the message'
    offered(click(2))
    await until(() => stand.t3.refused.length === 1)
    await until(() => unansweredNote() === null)
    stand.t3.refusing = null
    stand.t3.gone = true
    offered(click(3))
    await until(() => stand.t3.whats.length === 3)
    await until(() => unansweredNote() === null)
  })

  test('a connector started again sends a message T3 Code may have as the same one, with the same clicks, also where T3 Code had ended at its first try, and what came meanwhile by itself', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    withT3Code()
    stand.t3.threads.set('thread-1', 't3-thread-1')
    const [a, b, c] = [click(1), click(2, 1), click(3, 1)]
    await start()
    stand.t3.refusals.set('line click-1 click-2', 1)
    stand.t3.losing = true
    offered(a, b)
    for (let i = 0; i < 10 && !stand.t3.sent.length; i++) await pass()
    const name = stand.t3.whats[0]!
    const took = stand.t3.sent.length
    expect(unansweredNote()).toMatchObject({ 'click-1': { ids: ['click-1', 'click-2'], name, refused: 1 }, 'click-2': { name } })
    stand.t3.losing = false
    stand.t3.gone = true
    await again()
    expect(stand.t3.refusals.get(name)).toBe(1)
    offered(a, b, c)
    for (let i = 0; i < 10 && stand.t3.whats.length < 2; i++) await pass()
    expect(unansweredNote()).toMatchObject({ 'click-1': { name } })
    // T3 Code is back, and knows the message it took
    stand.t3.lost.add(name)
    stand.t3.gone = false
    stand.t3.tookAt = performance.now()
    for (let i = 0; i < 700 && called('delivery:handedOff').length < 3; i++) {
      await pass()
      offered(...[a, b, c].filter((x) => !called('delivery:handedOff').includes(x.id)))
    }
    expect(new Set(stand.t3.whats)).toEqual(new Set([name, 'line click-3']))
    // What stands in the thread: the first message once, and the later click after it
    expect(stand.t3.sent).toHaveLength(took + 1)
    expect(stand.t3.sent.at(-1)!.text).toContain('[action click-3]')
    expect(stand.t3.sent.at(-1)!.text).not.toContain('click-1')
    expect(unansweredNote()).toBeNull()
  }, 60_000)

  test('nor does it send such a message without a click that was in it while that one may still come on offer', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    withT3Code()
    stand.t3.threads.set('thread-1', 't3-thread-1')
    const [a, b] = [click(1), click(2, 1)]
    const message = { ids: ['click-1', 'click-2'], name: 'line click-1 click-2', refused: 0, at: Date.now() }
    await start('socket', {}, (folder) => writeFileSync(path.join(folder, 't3-unanswered.json'), JSON.stringify({ 'click-1': message, 'click-2': message })))
    // The connector before it held both a moment ago, and the hold on the second ends later
    offered(a)
    await pass(20)
    expect(stand.t3.whats).toEqual([])
    offered(a, b)
    for (let i = 0; i < 10 && !stand.t3.sent.length; i++) await pass()
    expect(stand.t3.whats).toEqual(['line click-1 click-2'])
    expect(stand.t3.sent[0]!.text).toContain('[action click-2]')
  }, 60_000)

  test('nor longer where the clock was ahead as it was sent, and has been put right since', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    withT3Code()
    stand.t3.threads.set('thread-1', 't3-thread-1')
    const message = { ids: ['click-1', 'click-2'], name: 'line click-1 click-2', refused: 0, at: Date.now() + 2 * 3_600_000 }
    await start('socket', {}, (folder) => writeFileSync(path.join(folder, 't3-unanswered.json'), JSON.stringify({ 'click-1': message, 'click-2': message })))
    offered(click(1))
    for (let i = 0; i < 60 && !stand.t3.sent.length; i++) await pass()
    expect(stand.t3.whats).toEqual(['line click-1 click-2'])
  }, 60_000)

  test('and in the end its thread is read for it: where it stands there, nothing is sent again, also not the click that comes later, and where that cannot be said it goes under its name', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    withT3Code()
    for (const n of [1, 3]) stand.t3.threads.set(`thread-${n}`, `t3-thread-${n}`)
    const note = (a: number, b: number) => ({ ids: [`click-${a}`, `click-${b}`], name: `line click-${a} click-${b}`, refused: 0, at: Date.now() })
    await start('socket', {}, (folder) =>
      writeFileSync(
        path.join(folder, 't3-unanswered.json'),
        JSON.stringify({ 'click-1': note(1, 2), 'click-2': note(1, 2), 'click-3': note(3, 4), 'click-4': note(3, 4), 'click-5': { ids: 7 }, 'click-6': null }),
      ),
    )
    stand.t3.stands.add('line click-1 click-2')
    offered(click(1), click(3))
    await pass(35)
    expect(stand.t3.whats).toEqual([])
    for (let i = 0; i < 40 && called('delivery:handedOff').length < 2; i++) await pass()
    expect([...called('delivery:handedOff')].sort()).toEqual(['click-1', 'click-3'])
    expect(stand.t3.whats).toEqual(['line click-3 click-4'])
    // The one that comes later was in the message that stands there
    await again()
    offered(click(2, 1), click(4, 3))
    for (let i = 0; i < 40 && called('delivery:handedOff').length < 4; i++) await pass()
    expect([...called('delivery:handedOff')].sort()).toEqual(['click-1', 'click-2', 'click-3', 'click-4'])
    expect(stand.t3.whats).toEqual(['line click-3 click-4', 'line click-4'])
    expect(unansweredNote()).toBeNull()
  }, 60_000)

  test('a clock set back an hour while a click waits does not have it wait an hour more', async () => {
    await failedAndBack('gone', () => vi.setSystemTime(Date.now() - 3_600_000))
    expect(await secondsTo('click-1', 60)).toBeLessThan(15)
  }, 60_000)

  test('a T3 Code that says yes and then takes no connection, as one of another protocol version does, is tried with no more than three clicks a minute, however many wait', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    withT3Code()
    const all = Array.from({ length: 12 }, (_, n) => click(n + 1))
    for (const c of all) stand.t3.threads.set(c.session!.id, `t3-${c.session!.id}`)
    await start()
    stand.t3.noConnection = true
    offered(...all)
    await pass(180)
    for (let tenMinutes = 0; tenMinutes < 2; tenMinutes++) {
      const before = stand.t3.whats.length
      const claims = called('delivery:claim').length
      await pass(600)
      // As many as are put to threads at the same time, each minute, and each of the twelve once in ten minutes: the others wait for
      // what becomes of those, and are not claimed for nothing
      expect(stand.t3.whats.length - before).toBeLessThanOrEqual(33 + 12)
      expect(called('delivery:claim').length - claims).toBeLessThanOrEqual(33 + 12)
    }
    expect([saidOften('t3_not_yet'), saidOften('t3_let_in')]).toEqual([1, 0])
    stand.t3.noConnection = false
    await pass(70)
    expect(new Set(called('delivery:handedOff')).size).toBe(12)
    expect(stand.t3.sent).toHaveLength(12)
  }, 300_000)

  test('tries that sent nothing use up none of the turns that may be started: every conversation’s click goes within seconds of T3 Code’s return, where as many had been tried in vain as may be started at once', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    withT3Code()
    const all = Array.from({ length: 26 }, (_, n) => click(n + 1))
    for (const c of all) stand.t3.threads.set(c.session!.id, `t3-${c.session!.id}`)
    await start()
    stand.t3.gone = true
    offered(...all)
    for (let i = 0; i < 40 && stand.t3.whats.length < 26; i++) await pass()
    expect(new Set(stand.t3.whats).size).toBe(26)
    // The last of them has been noted as well before T3 Code is seen to be back
    await until(() => said.filter((line) => line.includes('was not put to')).length === 26)
    stand.t3.gone = false
    stand.t3.tookAt = performance.now()
    await pass(25)
    expect(new Set(called('delivery:handedOff')).size).toBe(26)
    expect(stand.t3.sent).toHaveLength(26)
    expect(said.filter((line) => line.includes('as often as it may be'))).toEqual([])
  }, 120_000)

  test('nor of the few that may be started for what a page did by itself, which T3 Code ending four times would otherwise have used up', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    withT3Code()
    stand.t3.threads.set('thread-1', 't3-thread-a')
    await start()
    stand.t3.gone = true
    offered({ ...click(1), attended: false })
    for (let times = 1; times <= 4; times++) {
      for (let i = 0; i < 15 && stand.t3.whats.length < times; i++) await pass()
      expect(stand.t3.whats).toHaveLength(times)
      await until(() => said.filter((line) => line.includes('was not put to')).length === times)
      // It took a connection, and had ended again by the time the click was put to it
      stand.t3.tookAt = performance.now()
    }
    stand.t3.gone = false
    await pass(5)
    expect(stand.t3.sent).toHaveLength(1)
  }, 120_000)

  test('a click that T3 Code may have had already is left alone for as long as ever where T3 Code has ended by its next try', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    withT3Code()
    stand.t3.threads.set('thread-1', 't3-thread-a')
    await start()
    // T3 Code takes it, and is cut off before it answers
    stand.t3.losing = true
    offered(click(1))
    for (let i = 0; i < 5 && stand.t3.lost.size < 1; i++) await pass()
    stand.t3.losing = false
    // By the next try T3 Code has ended, so this time nothing is sent
    stand.t3.gone = true
    await pass(601)
    await until(() => stand.t3.whats.length === 2)
    // Whatever it makes of that try it has made by now: T3 Code is seen to be back only after it
    await until(() => said.some((line) => /click-1 was (not taken by .* try 2 of|not put to)/.test(line)))
    stand.t3.gone = false
    stand.t3.tookAt = performance.now()
    await pass(300)
    expect(stand.t3.whats).toHaveLength(2)
    await pass(290)
    for (let i = 0; i < 30 && stand.t3.whats.length < 3; i++) await pass()
    await until(() => called('delivery:handedOff').includes('click-1'))
    // Under the name it had, which T3 Code takes for the message it has
    expect(stand.t3.whats).toEqual(['line click-1', 'line click-1', 'line click-1'])
    expect(stand.t3.sent).toHaveLength(1)
  })

  test('a T3 Code that is back and refuses the click, as another one that has no such thread does, is asked again only after as long as ever', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    withT3Code()
    stand.t3.threads.set('thread-1', 't3-thread-a')
    await start()
    stand.t3.gone = true
    offered(click(1))
    for (let i = 0; i < 5 && stand.t3.whats.length < 1; i++) await pass()
    await until(() => said.some((line) => line.includes('click-1 was not put to')))
    stand.t3.gone = false
    stand.t3.refusing = 'T3 Code refused the message'
    stand.t3.tookAt = performance.now()
    await pass(3)
    await until(() => stand.t3.refused.length === 1)
    stand.t3.tookAt = performance.now()
    await pass(300)
    expect(stand.t3.refused).toHaveLength(1)
    expect(stand.codex).toEqual([])
  })

  test('a message T3 Code took but did not answer is sent again with the clicks it carried and no others, so it lands once, and a click that came meanwhile goes on its own', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    withT3Code()
    stand.t3.threads.set('thread-1', 't3-thread-a')
    await start()
    // T3 Code takes the first click, and its answer never arrives
    stand.t3.losing = true
    offered(click(1))
    for (let i = 0; i < 5 && stand.t3.lost.size < 1; i++) await pass()
    expect(stand.t3.sent).toEqual([{ thread: 't3-thread-a', text: '[It] "A page" (page-1): approve, with details [action click-1]' }])
    // Another click for the same conversation comes while the first waits to be sent again
    stand.t3.losing = false
    offered(click(1), { ...click(2), session: click(1).session })
    await pass(601)
    await until(() => called('delivery:handedOff').includes('click-1') && called('delivery:handedOff').includes('click-2'))
    // The first went again as it was, which T3 Code took for the message it had, and the second went by itself
    expect(stand.t3.whats).toEqual(['line click-1', 'line click-1', 'line click-2'])
    expect(stand.t3.sent.map((s) => s.text)).toEqual([
      '[It] "A page" (page-1): approve, with details [action click-1]',
      '[It] "A page" (page-2): approve, with details [action click-2]',
    ])
  })

  test('a message T3 Code took but did not answer, some of whose clicks can no longer go with it, is sent again under its own name with the rest, and the others then go under names of their own', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    withT3Code()
    stand.t3.threads.set('thread-1', 't3-thread-a')
    await start()
    // Three clicks go in one message, which T3 Code takes, and its answer never arrives
    stand.t3.losing = true
    offered(click(1), click(2, 1), click(3, 1))
    for (let i = 0; i < 5 && stand.t3.lost.size < 1; i++) await pass()
    expect(stand.t3.whats).toEqual(['line click-1 click-2 click-3'])
    // The second is no longer there to go with the others when the message is sent again
    stand.t3.losing = false
    offered(click(1), click(3, 1))
    await pass(601)
    await until(() => called('delivery:handedOff').includes('click-1') && called('delivery:handedOff').includes('click-3'))
    // It went under the name it had, which T3 Code took for the message it had, and nothing more stands in the thread
    expect(stand.t3.whats).toEqual(['line click-1 click-2 click-3', 'line click-1 click-2 click-3'])
    expect(stand.t3.sent).toHaveLength(1)
    // The one that could not go then goes under a name of its own, since T3 Code may not have had it
    offered(click(2, 1))
    await pass(2)
    await until(() => called('delivery:handedOff').includes('click-2'))
    expect(stand.t3.whats.at(-1)).toBe('line click-2')
  })

  test('one whose conversation is held in a thread is put to the thread, though some Codex has the conversation open, and Codex’s queue is not used', async () => {
    withT3Code()
    stand.t3.threads.set('thread-1', 't3-thread-a')
    await start()
    offered(click(1))
    await until(() => stand.t3.sent.length >= 1)
    await until(() => called('delivery:handedOff').includes('click-1'))
    // What stands in the thread is one short line: the page, what was done, and the id the rest is read by
    expect(stand.t3.sent[0]).toEqual({ thread: 't3-thread-a', text: '[It] "A page" (page-1): approve, with details [action click-1]' })
    // The Codex that T3 Code holds has the conversation open, and its queue would have taken it
    expect(stand.closed.has('thread-1')).toBe(false)
    expect(stand.codex).toEqual([])
    // And it was put to the thread once, however long the list of what is waiting goes on naming it
    await pause(2500)
    expect(stand.t3.sent.length).toBe(1)
  })

  test('one whose conversation is held in a thread is put to the thread though its last turn was interrupted, and its page is not told to send a message there', async () => {
    withT3Code()
    stand.t3.threads.set('thread-1', 't3-thread-a')
    await start()
    // The person pressed Esc in the thread's last turn, and some Codex has the conversation open
    codexKept(1, 'task_started', 'turn_aborted')
    offered(click(1))
    await until(() => called('delivery:handedOff').includes('click-1'))
    // T3 Code starts a turn for what it is given, so nothing waits for the person's next message
    expect(stand.t3.sent).toEqual([{ thread: 't3-thread-a', text: '[It] "A page" (page-1): approve, with details [action click-1]' }])
    expect(stand.calls.filter((c) => c.name === 'delivery:holdBack')).toEqual([])
    expect(stand.codex).toEqual([])
  })

  test('what a person typed above a page stands in the thread as they typed it, with none of It’s words to the agent, and is kept off Codex’s command line', async () => {
    withT3Code()
    stand.t3.threads.set('thread-6', 't3-thread-f')
    await start()
    const typed = (n: number) => ({ ...click(n), name: 'it:message', payload: '{"text":"Make the board bigger"}' })
    offered(typed(6))
    await until(() => stand.t3.sent.length >= 1)
    expect(stand.t3.sent[0]!.text).toBe('[It] "A page" (page-6), typed above it: Make the board bigger [action click-6]')
    // In Codex's queue the line is an argument of a command, which others on the machine can read
    offered(typed(7))
    await until(() => stand.codex.length === 1)
    expect(stand.codex[0]!.args).toContain('--message=[It] "A page" (page-7), typed above it: read it with `it action click-7` [action click-7]')
    expect(JSON.stringify(stand.codex[0]!.args)).not.toContain('bigger')
  })

  test.each(['queue', 't3'])('a long action with attachment details stays readable through the %s fallback', async (via) => {
    if (via === 't3') {
      withT3Code()
      stand.t3.threads.set('thread-8', 't3-thread-h')
    }
    await start()
    const long = {
      ...click(8),
      name: 'it:message',
      payload: JSON.stringify({ text: 'x'.repeat(5000) }),
      files: [{ name: 'photo.png', type: 'image/png', bytes: 100 }],
    }
    offered(long)
    await until(() => (via === 't3' ? stand.t3.sent.length === 1 : stand.codex.length === 1))
    const text = via === 't3' ? stand.t3.sent[0]!.text : stand.codex[0]!.args.join(' ')
    expect(text).toContain('it action click-8')
    expect(text).toContain('[action click-8]')
    expect(text).not.toContain('--save')
  })

  /** The conversation's hooks are heard from, as they are once a turn of it has run with It's add-on there. */
  const heard = (n: number) => turn(n, false)
  /** What a hook of the conversation is handed when it asks what the marks put into it stand for: the words, and the names it says afterwards that it has them by. */
  const asksBehind = (n: number, more: Record<string, unknown> = {}) =>
    local<{ texts: string[]; marks: string[] }>('/marked', { method: 'POST', body: { harness: 'codex', session: `thread-${n}`, ...more } })
  const behindMarks = async (n: number) => (await asksBehind(n))?.texts
  /** The hook says that the agent has what it was handed. */
  const hasThem = async (n: number) =>
    local('/marked', { method: 'POST', body: { harness: 'codex', session: `thread-${n}`, taken: (await asksBehind(n))?.marks } })
  const inFull = (n: number, name = 'approve {"plan":"B"}') =>
    `[It] The page "A page" (page-${n}) sent this just after someone used it: ${name} [action click-${n}]`

  test.each(['codex', 't3-codex', 't3-claude'])('a full mark record uses the normal short line through %s without losing older marks', async (via) => {
    const harness = via === 't3-claude' ? 'claude-code' : 'codex'
    if (via !== 'codex') {
      withT3Code()
      stand.t3.threads.set('thread-9', 't3-thread-9')
    }
    const marks = Array.from({ length: 200 }, (_, n) => ({
      id: `old-mark-${n}`,
      texts: [`Saved text ${n}`],
      at: Date.now(),
      fallback: { via: 'codex', text: 'Saved short line' },
      retry: { attempts: 4, nextAt: null },
    }))
    await start('socket', { wanted: ['codex', 'claude-code'], found: [...CONNECTED, { id: 'claude-code', addon: 'connected' }] }, (folder) => {
      writeFileSync(path.join(folder, 'heard.json'), JSON.stringify({ [`${harness}:thread-9`]: 1 }))
      writeFileSync(
        path.join(folder, 'delivery-recovery.json'),
        JSON.stringify({
          version: 1,
          waiters: [],
          marks: [['codex:thread-6', marks]],
          accepted: [],
          returning: [],
        }),
      )
    })
    offered({ ...click(9), session: { harness, id: 'thread-9' }, name: 'it:message', payload: '{"text":"Make the board bigger"}' })
    if (via === 'codex') {
      await until(() => stand.codex.length === 1)
      expect(stand.codex[0]!.args).toContain('--message=[It] "A page" (page-9), typed above it: read it with `it action click-9` [action click-9]')
      expect(JSON.stringify(stand.codex[0]!.args)).not.toContain('bigger')
      stand.codex[0]!.end()
    } else {
      await until(() => stand.t3.sent.length === 1)
      expect(stand.t3.sent[0]).toEqual({ thread: 't3-thread-9', text: '[It] "A page" (page-9), typed above it: Make the board bigger [action click-9]' })
    }
    await until(() => called('delivery:handedOff').includes('click-9'))
    expect(readJson<{ marks: unknown }>(path.join(home, 'delivery-recovery.json'))!.marks).toEqual([['codex:thread-6', marks]])
    expect(await behindMarks(6)).toEqual(marks.flatMap((m) => m.texts))
  })

  test('a conversation whose hooks are heard from is given the mark alone in its thread, and its hook is handed what the mark stands for, once', async () => {
    withT3Code()
    stand.t3.threads.set('thread-8', 't3-thread-h')
    await start()
    await heard(8)
    offered(click(8))
    await until(() => stand.t3.sent.length >= 1)
    expect(stand.t3.sent[0]).toEqual({ thread: 't3-thread-h', text: MARK })
    await until(() => called('delivery:handedOff').includes('click-8'))
    // The hook that runs as the turn begins asks, and is given the click in full
    expect(await behindMarks(8)).toEqual([inFull(8)])
    // Its answer may be lost on the way, or the hook may die with it unread: asked again, it is given again
    expect(await behindMarks(8)).toEqual([inFull(8)])
    // A turn the person began with a message of their own is not handed it: the mark's own turn is still to come
    expect((await asksBehind(8, { own: true }))?.texts).toEqual([])
    // Once the hook has said that the agent has it, it is let go of
    await hasThem(8)
    expect(await behindMarks(8)).toEqual([])
    // Another conversation's hook is given nothing of it
    offered({ ...click(8), id: 'click-8-next' })
    await until(() => stand.t3.sent.length >= 2)
    expect(await behindMarks(1)).toEqual([])
    expect((await behindMarks(8))?.length).toBe(1)
    expect(stand.codex).toEqual([])
  })

  test('an accepted mark survives restart without being submitted again and only its own receipt removes it', async () => {
    await start()
    await heard(9)
    offered(click(9))
    await until(() => stand.codex.length === 1)
    stand.codex[0]!.end()
    await until(() => called('delivery:handedOff').includes('click-9'))
    const before = await asksBehind(9)
    const previous = home
    await stop!()
    stop = null
    await start('socket', {}, (folder) => {
      for (const name of ['delivery-recovery.json', 'heard.json']) {
        if (existsSync(path.join(previous, name))) writeFileSync(path.join(folder, name), readFileSync(path.join(previous, name)))
      }
    })
    expect(await asksBehind(9)).toEqual(before)
    wants([])
    expect((await asksBehind(9))?.texts).toEqual([])
    wants(['codex'])
    await local('/session', { method: 'POST', body: { harness: 'codex', session: 'thread-99', was: 'thread-9' } })
    expect(await asksBehind(99)).toEqual(before)
    expect(await asksBehind(1, { taken: before!.marks })).toEqual({ ok: true })
    expect(await asksBehind(9)).toEqual(before)
    expect(stand.codex).toHaveLength(1)
    await asksBehind(9, { taken: before!.marks })
    expect((await asksBehind(9))?.texts).toEqual([])
  })

  test.each(['codex', 't3'] as const)('a restored %s mark sends its short-line fallback after settings and recovery answer', async (via) => {
    standIn(true)
    if (via === 't3') {
      withT3Code()
      stand.t3.threads.set('thread-9', 't3-thread-nine')
    }
    await start()
    await heard(9)
    offered({ ...click(9), name: 'it:message', payload: '{"text":"Private fallback message"}' })
    for (let i = 0; i < 5 && stand.codex.length + stand.t3.sent.length < 1; i++) await pass()
    if (via === 'codex') stand.codex[0]!.end()
    await until(() => called('delivery:handedOff').includes('click-9'))
    offered()
    const previous = home
    await stop!()
    stop = null
    let reconciled = false
    stand.answer = (name) => {
      if (name === 'delivery:giveBackBatch' && !reconciled) throw new Error('offline')
      return undefined
    }
    await start('socket', { deferSettings: true }, (folder) => {
      for (const name of ['delivery-recovery.json', 'heard.json']) writeFileSync(path.join(folder, name), readFileSync(path.join(previous, name)))
    })
    await pass(25)
    expect(stand.codex.length + stand.t3.sent.length).toBe(1)
    wants(['codex'])
    await pass(25)
    expect(stand.codex.length + stand.t3.sent.length).toBe(1)
    reconciled = true
    await pass(25)
    await until(() => stand.codex.length + stand.t3.sent.length === 2)
    if (via === 'codex') {
      expect(stand.codex[1]!.args).toContain('--message=[It] "A page" (page-9), typed above it: read it with `it action click-9` [action click-9]')
      expect(JSON.stringify(stand.codex)).not.toContain('Private fallback message')
      stand.codex[1]!.end()
    } else {
      expect(stand.t3.sent[1]).toEqual({ thread: 't3-thread-nine', text: '[It] "A page" (page-9), typed above it: Private fallback message [action click-9]' })
      expect(stand.codex).toEqual([])
    }
    await until(async () => (await behindMarks(9))?.length === 0)
  })

  const savedMark = () =>
    readJson<{ marks: [string, { retry?: { attempts: number; nextAt: number | null } }[]][] }>(path.join(home, 'delivery-recovery.json'))!.marks[0]![1][0]!
  const restartMarks = async () => {
    const previous = home
    await stop!()
    stop = null
    await start('socket', {}, (folder) => {
      for (const name of ['delivery-recovery.json', 'heard.json']) writeFileSync(path.join(folder, name), readFileSync(path.join(previous, name)))
    })
    await pass()
  }

  test.each(['codex', 't3'] as const)('a %s mark keeps its backoff and retry limit across consecutive restarts', async (via) => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    if (via === 't3') {
      withT3Code()
      stand.t3.threads.set('thread-9', 't3-thread-nine')
    }
    await start()
    await heard(9)
    offered(click(9))
    for (let i = 0; i < 5 && stand.codex.length + stand.t3.sent.length < 1; i++) await pass()
    if (via === 'codex') stand.codex[0]!.end()
    await until(() => called('delivery:handedOff').includes('click-9'))
    offered()
    stand.t3.refusing = 'offline'
    const attempts = () => (via === 'codex' ? stand.codex.length - 1 : stand.t3.refused.length)
    await pass(20)
    for (let n = 1; n <= 4; n++) {
      expect(attempts()).toBe(n)
      if (via === 'codex') stand.codex[n]!.end(new Error('declined'))
      await settled()
      const retry = savedMark().retry!
      expect(retry.attempts).toBe(n)
      if (n === 4) expect(retry.nextAt).toBeNull()
      else expect(retry.nextAt).toBe(Date.now() + [20_000, 60_000, 300_000][n - 1]!)
      await restartMarks()
      expect(savedMark().retry).toEqual(retry)
      expect(attempts()).toBe(n)
      if (n < 4) {
        await vi.advanceTimersByTimeAsync(retry.nextAt! - Date.now() - 1)
        expect(attempts()).toBe(n)
        await vi.advanceTimersByTimeAsync(1)
        await settled()
      }
    }
    await pass(600)
    expect(attempts()).toBe(4)
    expect(await behindMarks(9)).toEqual([inFull(9)])
    await hasThem(9)
    expect(await behindMarks(9)).toEqual([])
  })

  test('an interrupted fallback attempt is already counted when the connector restarts', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    await start()
    await heard(9)
    offered(click(9))
    await pass()
    stand.codex[0]!.end()
    await until(() => called('delivery:handedOff').includes('click-9'))
    offered()
    await pass(20)
    expect(stand.codex).toHaveLength(2)
    const retry = savedMark().retry!
    expect(retry).toEqual({ attempts: 1, nextAt: Date.now() + 20_000 })
    await restartMarks()
    // A late answer from the stopped connector cannot change the restored progress.
    stand.codex[1]!.end(new Error('declined'))
    await settled()
    expect(savedMark().retry).toEqual(retry)
    await vi.advanceTimersByTimeAsync(retry.nextAt! - Date.now() - 1)
    expect(stand.codex).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1)
    await settled()
    expect(stand.codex).toHaveLength(3)
    expect(savedMark().retry?.attempts).toBe(2)
  })

  test('a fallback waits for durable progress and retries after a failed atomic write', async () => {
    standIn(true)
    await start()
    await heard(9)
    offered(click(9))
    await pass()
    stand.codex[0]!.end()
    await until(() => called('delivery:handedOff').includes('click-9'))
    offered()
    // Confirmation now flushes its receipt asynchronously. Finish it before making
    // the next atomic save fail, rather than racing its temporary file.
    await settled()
    const file = path.join(home, 'delivery-recovery.json')
    const before = readFileSync(file, 'utf8')
    const blocked = `${file}.${process.pid}.tmp`
    mkdirSync(blocked)
    await pass(20)
    expect(stand.codex).toHaveLength(1)
    expect(readFileSync(file, 'utf8')).toBe(before)
    rmSync(blocked, { recursive: true })
    await pass(20)
    expect(stand.codex).toHaveLength(2)
    expect(savedMark().retry?.attempts).toBe(1)
    stand.codex[1]!.end(new Error('declined'))
    await settled()
    await pass(20)
    expect(stand.codex).toHaveLength(3)
    expect(savedMark().retry?.attempts).toBe(2)
  })

  test.each(['acknowledged', 'disconnected', 'closed', 'erased'] as const)('a restored mark is not sent after it is %s', async (state) => {
    standIn(true)
    await start('socket', {}, (folder) =>
      writeFileSync(
        path.join(folder, 'delivery-recovery.json'),
        JSON.stringify({
          version: 1,
          waiters: [],
          accepted: [],
          returning: [],
          marks: [
            [
              'codex:thread-9',
              [
                {
                  id: 'restored-mark',
                  texts: ['Private text'],
                  at: Date.now(),
                  fallback: { via: 'codex', text: '[It] safe short line' },
                },
              ],
            ],
          ],
        }),
      ),
    )
    if (state === 'acknowledged') await asksBehind(9, { taken: ['restored-mark'] })
    if (state === 'disconnected') wants([])
    if (state === 'closed') stand.closed.add('thread-9')
    if (state === 'erased') {
      eraseDeliveryRecovery()
      await stop!()
      stop = null
    }
    await pass(25)
    expect(stand.codex).toEqual([])
    if (state === 'erased') expect(existsSync(path.join(home, 'delivery-recovery.json'))).toBe(false)
    else if (state !== 'acknowledged') expect(readJson<{ marks: unknown[] }>(path.join(home, 'delivery-recovery.json'))?.marks).toHaveLength(1)
  })

  test('the mark goes into Codex’s queue as well, and what a person typed is handed over behind it and kept off the command line', async () => {
    await start()
    await heard(9)
    offered({ ...click(9), name: 'it:message', payload: '{"text":"Make the board bigger"}' })
    await until(() => stand.codex.length === 1)
    expect(stand.codex[0]!.args).toContain(`--message=${MARK}`)
    expect(JSON.stringify(stand.codex[0]!.args)).not.toContain('bigger')
    const behind = await behindMarks(9)
    expect(behind?.length).toBe(1)
    expect(behind![0]).toContain('The user typed this to you in the box above the page "A page" (page-9)')
    expect(behind![0]).toContain('"Make the board bigger"')
  })

  test('a conversation that was heard from before the connector was started anew is given the mark as well', async () => {
    withT3Code()
    stand.t3.threads.set('thread-10', 't3-thread-j')
    await start('socket', {}, (home) => writeFileSync(path.join(home, 'heard.json'), JSON.stringify({ 'codex:thread-10': 1 })))
    offered(click(10))
    await until(() => stand.t3.sent.length >= 1)
    expect(stand.t3.sent[0]).toEqual({ thread: 't3-thread-j', text: MARK })
  })

  test.each([false, true])('an unanswered Codex mark retries in its recorded profile unless that profile has gone: %s', async (gone) => {
    standIn(true)
    await start()
    const profile = path.join(home, 'conversation-profile')
    mkdirSync(profile)
    await noteConversation({ harness: 'codex', id: 'thread-11' }, home, { version: 1, paths: { CODEX_HOME: profile } })
    const held = vi.spyOn(wake, 'codexHolder').mockImplementation((_thread, folder) => (folder === profile ? 'elsewhere' : false))
    try {
      await heard(11)
      offered(click(11))
      await pass(2)
      expect(stand.codex).toHaveLength(1)
      expect(stand.codex[0]!.args).toContain(`--message=${MARK}`)
      stand.codex[0]!.end()
      await until(() => called('delivery:handedOff').includes('click-11'))
      offered()
      if (gone) rmSync(profile, { recursive: true })
      await pass(21)
      expect(stand.codex).toHaveLength(gone ? 1 : 2)
      if (!gone) {
        expect(stand.codex[1]!.env?.CODEX_HOME).toBe(profile)
        expect(stand.codex[1]!.args).toContain('--message=[It] "A page" (page-11): approve, with details [action click-11]')
      }
    } finally {
      held.mockRestore()
    }
  })

  test('a mark that no hook asks about is followed by the short line, so that the agent is told after all, and the conversation is given no mark again', async () => {
    withT3Code()
    stand.t3.threads.set('thread-11', 't3-thread-k')
    standIn(true)
    await start()
    await heard(11)
    offered(click(11))
    for (let i = 0; i < 5 && stand.t3.sent.length < 1; i++) await pass()
    expect(stand.t3.sent).toEqual([{ thread: 't3-thread-k', text: MARK }])
    await until(() => called('delivery:handedOff').includes('click-11'))
    offered()
    // For as long as a hook is given to ask, nothing more is put to the thread
    await pass(18)
    expect(stand.t3.sent.length).toBe(1)
    await pass(3)
    await until(() => stand.t3.sent.length === 2)
    expect(stand.t3.sent[1]).toEqual({ thread: 't3-thread-k', text: '[It] "A page" (page-11): approve, with details [action click-11]' })
    expect(said.some((line) => /was given a mark and none of its hooks said it had what the mark stood for/.test(line))).toBe(true)
    // What the mark stood for is no longer kept for a hook that comes late: the agent has it in the line
    expect(await behindMarks(11)).toEqual([])
    // And the next thing done goes as the short line at once
    offered({ ...click(11), id: 'click-11-next' })
    for (let i = 0; i < 5 && stand.t3.sent.length < 3; i++) await pass()
    expect(stand.t3.sent[2]).toEqual({ thread: 't3-thread-k', text: '[It] "A page" (page-11): approve, with details [action click-11-next]' })
  })

  test('a conversation that let a mark time out keeps receiving the short line after its id changes', async () => {
    withT3Code()
    stand.t3.threads.set('thread-11', 't3-thread-k')
    standIn(true)
    await start()
    await heard(11)
    offered(click(11))
    for (let i = 0; i < 5 && stand.t3.sent.length < 1; i++) await pass()
    expect(stand.t3.sent).toEqual([{ thread: 't3-thread-k', text: MARK }])
    await until(() => called('delivery:handedOff').includes('click-11'))
    offered()
    await pass(21)
    await until(() => stand.t3.sent.length === 2)
    expect(stand.t3.sent[1]!.text).toContain('[action click-11]')
    expect(await behindMarks(11)).toEqual([])

    expect(await local('/session', { method: 'POST', body: { harness: 'codex', session: 'thread-110', was: 'thread-11' } })).toEqual({ ok: true })
    stand.t3.threads.set('thread-110', 't3-thread-k')
    offered(click(110))
    // The next click goes as the short line without another mark or another wait for a hook.
    for (let i = 0; i < 5 && stand.t3.sent.length < 3; i++) await pass()
    await until(() => stand.t3.sent.length === 3)
    expect(stand.t3.sent[2]).toEqual({ thread: 't3-thread-k', text: '[It] "A page" (page-110): approve, with details [action click-110]' })
    expect(await behindMarks(110)).toEqual([])
  })

  test('once the person has disconnected the app, no hook of it is handed what a mark stood for, and no short line follows the mark', async () => {
    withT3Code()
    stand.t3.threads.set('thread-13', 't3-thread-m')
    standIn(true)
    await start()
    await heard(13)
    offered(click(13))
    for (let i = 0; i < 5 && stand.t3.sent.length < 1; i++) await pass()
    expect(stand.t3.sent).toEqual([{ thread: 't3-thread-m', text: MARK }])
    await until(() => called('delivery:handedOff').includes('click-13'))
    offered()
    expect(await behindMarks(13)).toEqual([inFull(13)])
    // The person disconnects Codex before any hook has said that it has it
    stand.watching.get('machines:me')!({ wanted: [] })
    await settled()
    expect(await behindMarks(13)).toEqual([])
    await pass(25)
    expect(stand.t3.sent.length).toBe(1)
    // Connected again, the next hook of the conversation is handed it after all
    stand.watching.get('machines:me')!({ wanted: ['codex'] })
    await settled()
    expect(await behindMarks(13)).toEqual([inFull(13)])
  })

  test('a mark goes with its conversation to the id it carries on under, and is still followed by the short line there', async () => {
    withT3Code()
    stand.t3.threads.set('thread-14', 't3-thread-n')
    standIn(true)
    await start()
    await heard(14)
    offered(click(14))
    for (let i = 0; i < 5 && stand.t3.sent.length < 1; i++) await pass()
    expect(stand.t3.sent).toEqual([{ thread: 't3-thread-n', text: MARK }])
    await until(() => called('delivery:handedOff').includes('click-14'))
    offered()
    // The conversation is cleared before any hook has asked: it carries on under another id
    expect(await local('/session', { method: 'POST', body: { harness: 'codex', session: 'thread-140', was: 'thread-14' } })).toEqual({ ok: true })
    expect(await behindMarks(140)).toEqual([inFull(14)])
    // No hook says that it has it, so the short line follows as it would have
    await pass(21)
    await until(() => stand.t3.sent.length === 2)
    expect(stand.t3.sent[1]!.text).toContain('[action click-14]')
    expect(await behindMarks(140)).toEqual([])
  })

  test('where the short line is not taken either, it is tried again, and what the mark stood for is kept for a hook all the while', async () => {
    withT3Code()
    stand.t3.threads.set('thread-12', 't3-thread-l')
    standIn(true)
    await start()
    await heard(12)
    offered(click(12))
    for (let i = 0; i < 5 && stand.t3.sent.length < 1; i++) await pass()
    expect(stand.t3.sent).toEqual([{ thread: 't3-thread-l', text: MARK }])
    await until(() => called('delivery:handedOff').includes('click-12'))
    offered()
    // T3 Code goes away before any hook has asked, and the short line is refused
    stand.t3.refusing = 'T3 Code could not be reached'
    await pass(21)
    await until(() => stand.t3.refused.length === 1)
    expect(stand.t3.refused[0]!.text).toBe('[It] "A page" (page-12): approve, with details [action click-12]')
    // Nothing was lost by that: a hook that runs now is still handed the click
    expect(await behindMarks(12)).toEqual([inFull(12)])
    // It is tried again, and once T3 Code takes the line the agent has it there
    await pass(21)
    await until(() => stand.t3.refused.length === 2)
    stand.t3.refusing = null
    await pass(61)
    await until(() => stand.t3.sent.length === 2)
    expect(stand.t3.sent[1]!.text).toBe('[It] "A page" (page-12): approve, with details [action click-12]')
    expect(await behindMarks(12)).toEqual([])
    // The short line is named the same each time it is sent, so T3 Code lets it land once, and not as the mark is
    const [mark, ...lines] = stand.t3.whats
    expect(mark).toBe('mark click-12')
    expect(lines.length).toBe(3)
    expect(new Set(lines).size).toBe(1)
    expect(lines[0]).not.toBe(mark)
  })

  test('one whose conversation is in no thread goes into Codex’s queue, once T3 Code has said so, and T3 Code is not asked again for the next', async () => {
    withT3Code()
    await start()
    offered(click(2))
    await until(() => stand.codex.length === 1)
    expect(stand.codex[0]!.args).toContain('--thread=thread-2')
    // The same short line as a thread is given
    expect(stand.codex[0]!.args).toContain('--message=[It] "A page" (page-2): approve, with details [action click-2]')
    expect(stand.t3.asked.map((a) => a.ids)).toEqual([['thread-2']])
    expect(stand.t3.sent).toEqual([])
    stand.codex[0]!.end()
    await until(() => called('delivery:handedOff').includes('click-2'))
    offered({ ...click(2), id: 'click-2-again' })
    await until(() => stand.codex.length === 2)
    expect(stand.t3.asked.length).toBe(1)
  })

  test('a search that read every thread and found none uses the fallback route, and another begins only after six hours', async () => {
    withT3Code()
    stand.t3.slow = true
    await start()
    offered(click(3))
    await until(() => stand.t3.asked.length === 1)
    stand.t3.asked[0]!.answer(null)
    await until(() => stand.codex.length === 1)
    stand.codex[0]!.end()
    await until(() => called('delivery:handedOff').includes('click-3'))
    offered({ ...click(3), id: 'before-next-search' })
    await until(() => stand.codex.length === 2)
    expect(stand.t3.asked).toHaveLength(1)
    stand.codex[1]!.end()
    await until(() => called('delivery:handedOff').includes('before-next-search'))
    offered()
    const wall = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 6 * 3_600_000 + 1000)
    try {
      offered({ ...click(3), id: 'after-search-limit' })
      await until(() => stand.t3.asked.length === 2)
      stand.t3.asked[1]!.answer('t3-thread-c')
      await until(() => stand.t3.sent.length === 1)
      expect(stand.t3.sent[0]!.thread).toBe('t3-thread-c')
      expect(stand.codex).toHaveLength(2)
    } finally {
      wall.mockRestore()
    }
  })

  test('a search that used its reads while its click waits is followed at once by the next, and the click waits no longer than its own five seconds', async () => {
    withT3Code()
    stand.t3.slow = true
    await start()
    offered(click(3))
    await until(() => stand.t3.asked.length === 1)
    stand.t3.asked[0]!.answer({ status: 'limited' })
    await until(() => stand.t3.asked.length === 2)
    expect(stand.codex).toEqual([])
    // Past its five seconds the click goes the way it would without T3 Code, though the search goes on
    const wall = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 6_000)
    try {
      await until(() => stand.codex.length === 1)
      expect(stand.t3.asked).toHaveLength(2)
      stand.t3.asked[1]!.answer({ status: 'limited' })
      stand.codex[0]!.end()
      await until(() => called('delivery:handedOff').includes('click-3'))
      offered()
      // With no click to ask for the thread, no other search begins
      await pause(1500)
      expect(stand.t3.asked).toHaveLength(2)
      expect(stand.t3.sent).toEqual([])
    } finally {
      wall.mockRestore()
    }
  })

  /**
   * A click for a closed Claude Code conversation, with Auto-wake on for Claude Code on this
   * machine. Its reopening fails for want of the conversation's folder, which this machine was
   * never told, and that it was tried is what shows the click went that way.
   */
  const closedClaude = async (...ns: number[]) => {
    await start('socket', { wanted: ['claude-code'], found: [...CONNECTED, { id: 'claude-code', version: '2.1.300', addon: 'connected' }] })
    stand.watching.get('machines:me')!({ wanted: ['claude-code'], wakes: [{ harness: 'claude-code', since: Date.now() - 60_000 }] })
    const clicks = (ns.length ? ns : [9]).map((n) => ({
      ...click(n),
      session: { harness: 'claude-code', id: `11111111-2222-4333-8444-${String(n).padStart(12, '0')}` },
    }))
    offered(...clicks)
    return clicks
  }
  /** The conversations a reopening was tried for, by their ids. */
  const reopenedFor = () =>
    stand.calls
      .filter((c) => c.name === 'machines:wakeFailed' || c.name === 'machines:runBegan')
      .map((c) => (c.args.for as { id: string } | undefined)?.id ?? '?')
  const holdsBack = () => stand.calls.filter((c) => c.name === 'delivery:holdBack').map((c) => c.args)
  /** The clock, which only the test moves on while it is held. */
  const heldClock = () => {
    let now = Date.now()
    const wall = vi.spyOn(Date, 'now').mockImplementation(() => now)
    return {
      on: (ms: number) => {
        now += ms
      },
      restore: () => wall.mockRestore(),
    }
  }

  test('a click for a closed Claude Code conversation on a machine whose T3 Code has thousands of threads is reopened fifteen seconds after it first asked, though the searches go on, with no second click (#348)', async () => {
    withT3Code()
    stand.t3.slow = true
    const clock = heldClock()
    try {
      const [claude] = await closedClaude()
      await until(() => stand.t3.asked.length === 1)
      // Each search reads so many threads and stops, and the next begins by itself, as on a workspace of thousands
      let answered = 0
      const goOn = setInterval(() => {
        while (answered < stand.t3.asked.length) stand.t3.asked[answered++]!.answer({ status: 'limited' })
      }, 20)
      try {
        await until(() => stand.t3.asked.length >= 3)
        // For the five seconds a click waits for T3 Code it waits as any click does. Past them, where
        // it would be reopened, its page says why it waits, and that nothing failed
        await pause(1100)
        expect(holdsBack()).toEqual([])
        clock.on(5_500)
        await until(() => holdsBack().some((h) => h.why === T3_CHECKING))
        expect(holdsBack()).toEqual([{ ids: ['click-9'], why: T3_CHECKING }])
        offered({ ...claude!, heldBack: T3_CHECKING } as ReturnType<typeof click>)
        clock.on(8_500)
        await pause(1500)
        expect(reopenedFor()).toEqual([])
        expect(said.filter((line) => line.includes('(t3_undecided,'))).toHaveLength(1)
        // Past fifteen seconds it goes the way it would without T3 Code, and the page no longer says that It is checking
        clock.on(1_500)
        await until(() => reopenedFor().length > 0, 5000)
        expect(reopenedFor()).toEqual([claude!.session.id])
        await until(() => holdsBack().some((h) => h.why === null))
        expect(said.filter((line) => line.includes('(t3_wait_over,'))).toHaveLength(1)
        expect(said.find((line) => line.includes('(t3_wait_over,'))).toMatch(/threads read\)$/)
        expect(stand.t3.sent).toEqual([])
      } finally {
        clearInterval(goOn)
      }
    } finally {
      clock.restore()
    }
  }, 30_000)

  test.each([
    ['answers nothing at all', () => {}],
    ['fails every time it is asked', (asked: (typeof stand.t3.asked)[number]) => asked.answer(undefined, false)],
    ['fails on every thread', (asked: (typeof stand.t3.asked)[number]) => asked.answer(new Error('refused'))],
  ] as const)(
    'a click for a closed Claude Code conversation whose T3 Code %s is reopened fifteen seconds after it first asked, and not before',
    async (_, answer) => {
      withT3Code()
      stand.t3.slow = true
      const clock = heldClock()
      let answered = 0
      const goOn = setInterval(() => {
        while (answered < stand.t3.asked.length) answer(stand.t3.asked[answered++]!)
      }, 20)
      try {
        const [claude] = await closedClaude()
        await until(() => stand.t3.asked.length >= 1)
        // A pass past the five seconds it waits for T3 Code as any click does, and then the rest
        clock.on(5_500)
        await pause(1100)
        clock.on(4_500)
        await pause(2000)
        expect(reopenedFor()).toEqual([])
        clock.on(5_500)
        await until(() => reopenedFor().length > 0, 5000)
        expect(reopenedFor()).toEqual([claude!.session.id])
      } finally {
        clearInterval(goOn)
        clock.restore()
      }
    },
    30_000,
  )

  test('a click whose reopening failed after its wait for T3 Code comes back and is reopened again without a second wait, its page not told again that It is checking', async () => {
    withT3Code()
    stand.t3.slow = true
    const clock = heldClock()
    try {
      const [claude] = await closedClaude()
      await until(() => stand.t3.asked.length >= 1)
      clock.on(6_000)
      await until(() => holdsBack().some((h) => h.why === T3_CHECKING))
      clock.on(10_000)
      await until(() => reopenedFor().length === 1, 5000)
      // It was away while its reopening ran, and is offered again once that has failed
      offered()
      await pause(1100)
      offered(claude!)
      await pause(1100)
      // Its next try is due ten seconds after the last, and is not held back for T3 Code again
      clock.on(10_500)
      await until(() => reopenedFor().length === 2, 8000)
      expect(said.filter((line) => line.includes('(t3_undecided,'))).toHaveLength(1)
      expect(holdsBack().filter((h) => h.why === T3_CHECKING)).toHaveLength(1)
      // Telling the page that It is checking writes no line of anything else in the log
      expect(said.some((line) => line.includes('without It’s add-on'))).toBe(false)
    } finally {
      clock.restore()
    }
  }, 30_000)

  test('a click that waited longer than that for another reason, as while Auto-wake was off, is still given ten seconds for T3 Code once it could be reopened', async () => {
    withT3Code()
    stand.t3.slow = true
    const clock = heldClock()
    try {
      await start('socket', { wanted: ['claude-code'], found: [...CONNECTED, { id: 'claude-code', version: '2.1.300', addon: 'connected' }] })
      // Auto-wake is off for Claude Code on this machine
      stand.watching.get('machines:me')!({ wanted: ['claude-code'], wakes: [] })
      const claude = { ...click(9), session: { harness: 'claude-code', id: '11111111-2222-4333-8444-000000000009' } }
      offered(claude)
      await until(() => stand.t3.asked.length >= 1)
      for (let i = 0; i < 6; i++) {
        clock.on(10_000)
        await pause(1100)
      }
      expect(reopenedFor()).toEqual([])
      // A minute later the person turns it on, and T3 Code has still not said
      stand.watching.get('machines:me')!({ wanted: ['claude-code'], wakes: [{ harness: 'claude-code', since: Date.now() - 120_000 }] })
      await until(() => holdsBack().some((h) => h.why === T3_CHECKING), 5000)
      clock.on(9_000)
      await pause(1500)
      expect(reopenedFor()).toEqual([])
      clock.on(1_500)
      await until(() => reopenedFor().length === 1, 5000)
    } finally {
      clock.restore()
    }
  }, 30_000)

  test('a click for a conversation that was open without It’s add-on is given ten seconds for T3 Code once that is no longer so, however long that took', async () => {
    withT3Code()
    stand.t3.slow = true
    const clock = heldClock()
    try {
      const [claude] = await closedClaude()
      // It published its page while It's add-on did not run in it, so it is not reopened. Its
      // folder is gone, so that its reopening, once that is tried, fails at once and says so
      const gone = path.join(home, 'gone')
      await noteConversation(claude!.session, gone, undefined, false)
      await until(() => stand.t3.asked.length >= 1)
      for (let i = 0; i < 6; i++) {
        clock.on(10_000)
        await pause(1500)
      }
      await until(() => holdsBack().length > 0, 20_000)
      expect(reopenedFor()).toEqual([])
      expect(holdsBack().some((h) => h.why === T3_CHECKING)).toBe(false)
      // Then it is: its add-on was heard in it, and T3 Code has still not said
      await noteConversation(claude!.session, gone, undefined, true)
      // Each pass also looks for Claude Code conversations open at a keyboard, which takes longer on a busy machine
      await until(() => holdsBack().some((h) => h.why === T3_CHECKING), 20_000)
      clock.on(9_000)
      await pause(3000)
      expect(reopenedFor()).toEqual([])
      clock.on(1_500)
      await until(() => reopenedFor().length === 1, 20_000)
    } finally {
      clock.restore()
    }
  }, 90_000)

  test('clicks whose searches drop each other again and again, as large searches do where they hold more thread ids than they may together, are reopened within fifteen seconds all the same', async () => {
    const { T3_HELD_MOST } = await import('./src/t3')
    withT3Code()
    stand.t3.slow = true
    const clock = heldClock()
    let answered = 0
    // Each search goes on holding more than half of what all may hold, so each that goes on drops the other
    const goOn = setInterval(() => {
      while (answered < stand.t3.asked.length) {
        const asked = stand.t3.asked[answered++]!
        asked.search.held = Math.floor(T3_HELD_MOST / 2) + 1
        asked.answer(undefined)
      }
    }, 20)
    try {
      const clicks = await closedClaude(9, 10)
      await until(() => stand.t3.asked.length >= 6)
      // Begun again from nothing, over and over
      expect(new Set(stand.t3.asked.map((a) => a.search)).size).toBeGreaterThan(2)
      expect(reopenedFor()).toEqual([])
      clock.on(5_500)
      await pause(1100)
      clock.on(10_000)
      await until(() => reopenedFor().length >= 2, 6000)
      expect(new Set(reopenedFor())).toEqual(new Set(clicks.map((c) => c.session.id)))
    } finally {
      clearInterval(goOn)
      clock.restore()
    }
  }, 30_000)

  test('a click for a closed Claude Code conversation is reopened at once where every thread that works in its folder has been read and none holds it, while the search goes on over the rest', async () => {
    withT3Code()
    stand.t3.slow = true
    const clock = heldClock()
    try {
      const [claude] = await closedClaude()
      await until(() => stand.t3.asked.length === 1)
      stand.t3.asked[0]!.answer(undefined, true, true)
      // Well within the five seconds a click waits for T3 Code, and the fifteen it is kept from reopening
      await until(() => reopenedFor().length > 0, 5000)
      expect(reopenedFor()).toEqual([claude!.session.id])
      // The search goes on, for the clicks that come after, when its next pass is due
      clock.on(1000)
      await until(() => stand.t3.asked.length >= 2)
      expect(stand.t3.sent).toEqual([])
    } finally {
      clock.restore()
    }
  }, 30_000)

  test('a reopening that is waiting for its click to be claimed when a thread of T3 Code is found to hold the conversation gives the click back, and the click goes to the thread', async () => {
    withT3Code()
    stand.t3.slow = true
    const clock = heldClock()
    let claimed: (() => void) | undefined
    stand.answer = (name) => {
      // The reopening's claim is answered only once the test says
      if (name === 'delivery:claim' && !claimed) return new Promise<undefined>((r) => (claimed = () => r(undefined)))
      return undefined
    }
    try {
      const [claude] = await closedClaude()
      await until(() => stand.t3.asked.length === 1)
      // No thread in the conversation's folder holds it, so it is to be reopened, and the search goes on over the rest
      stand.t3.asked[0]!.answer(undefined, true, true)
      await until(() => claimed !== undefined)
      clock.on(1000)
      await until(() => stand.t3.asked.length === 2)
      // While the claim is being answered, the search finds the thread that holds it
      stand.t3.asked[1]!.answer('t3-thread-c')
      await until(() => existsSync(path.join(home, 't3-threads.json')))
      claimed!()
      await until(() => stand.t3.sent.length === 1, 8000)
      expect(stand.t3.sent[0]!.thread).toBe('t3-thread-c')
      expect(reopenedFor()).toEqual([])
      expect(called('delivery:release')).toContain(claude!.id)
    } finally {
      clock.restore()
    }
  }, 30_000)

  test('a reopening that is waiting for its click to be claimed when a listing finds a thread of the folder changed gives the click back, and does not run while T3 Code may name that thread', async () => {
    withT3Code()
    stand.t3.slow = true
    const clock = heldClock()
    let claimed: (() => void) | undefined
    stand.answer = (name) => {
      if (name === 'delivery:claim' && !claimed) return new Promise<undefined>((r) => (claimed = () => r(undefined)))
      return undefined
    }
    try {
      const [claude] = await closedClaude()
      await until(() => stand.t3.asked.length === 1)
      stand.t3.asked[0]!.answer(undefined, true, true)
      await until(() => claimed !== undefined)
      clock.on(1000)
      await until(() => stand.t3.asked.length === 2)
      // The next listing finds one of the folder's threads changed, and its pass has yet to answer
      stand.t3.asked[1]!.search.near = false
      claimed!()
      await until(() => called('delivery:release').includes(claude!.id))
      await pause(1500)
      expect(reopenedFor()).toEqual([])
      stand.t3.asked[1]!.answer('t3-thread-c')
      await until(() => stand.t3.sent.length === 1, 8000)
      expect(stand.t3.sent[0]!.thread).toBe('t3-thread-c')
      expect(reopenedFor()).toEqual([])
    } finally {
      clock.restore()
    }
  }, 30_000)

  test('a reopening whose start is being told to It when a thread of T3 Code is found to hold the conversation is not run, and the click goes to the thread', async () => {
    withT3Code()
    stand.t3.slow = true
    const clock = heldClock()
    let begun: (() => void) | undefined
    stand.answer = (name) => {
      // It is told that the run begins, and answers only once the test says
      if (name === 'machines:runBegan' && !begun) return new Promise<undefined>((r) => (begun = () => r(undefined)))
      return undefined
    }
    try {
      const [claude] = await closedClaude()
      // Its folder is known here, so the reopening goes as far as telling It that it begins
      noteConversation(claude!.session, home)
      await until(() => stand.t3.asked.length === 1)
      stand.t3.asked[0]!.answer(undefined, true, true)
      await until(() => begun !== undefined)
      clock.on(1000)
      await until(() => stand.t3.asked.length === 2)
      stand.t3.asked[1]!.answer('t3-thread-c')
      await until(() => existsSync(path.join(home, 't3-threads.json')))
      begun!()
      await until(() => stand.t3.sent.length === 1, 8000)
      expect(stand.t3.sent[0]!.thread).toBe('t3-thread-c')
      // Nothing was run: the app's own command would have failed here, and said so
      expect(said.filter((line) => line.includes('was not taken by the reopening'))).toEqual([])
    } finally {
      clock.restore()
    }
  }, 30_000)

  test('a click claimed for a reopening keeps the wait it began with when it first asked, though it is away from what is offered meanwhile', async () => {
    withT3Code()
    stand.t3.slow = true
    const clock = heldClock()
    let begun: (() => void) | undefined
    stand.answer = (name) => {
      if (name === 'machines:runBegan' && !begun) return new Promise<undefined>((r) => (begun = () => r(undefined)))
      return undefined
    }
    try {
      const [claude] = await closedClaude()
      noteConversation(claude!.session, home)
      await until(() => stand.t3.asked.length === 1)
      stand.t3.asked[0]!.answer(undefined, true, true)
      await until(() => begun !== undefined)
      // Claimed, it is no longer offered here, and a pass goes by
      offered()
      await pause(1200)
      // Long past its fifteen seconds, a listing finds a thread of the folder changed: its wait
      // is over all the same, and the run goes ahead, which fails here as Claude Code cannot run
      clock.on(16_000)
      stand.t3.asked[0]!.search.near = false
      begun!()
      await until(() => said.some((line) => line.includes('was not taken by the reopening')), 8000)
    } finally {
      clock.restore()
    }
  }, 30_000)

  test('a reopening kept from running at the last moment for T3 Code’s word counts nothing against the conversation, so a click no one was at the page for is reopened once T3 Code has said, however often that happened', async () => {
    withT3Code()
    stand.t3.slow = true
    const clock = heldClock()
    let begun: (() => void) | undefined
    let begins = 0
    stand.answer = (name) => {
      if (name !== 'machines:runBegan') return undefined
      begins++
      return new Promise<undefined>((r) => (begun = () => r(undefined)))
    }
    try {
      await start('socket', { wanted: ['claude-code'], found: [...CONNECTED, { id: 'claude-code', version: '2.1.300', addon: 'connected' }] })
      stand.watching.get('machines:me')!({ wanted: ['claude-code'], wakes: [{ harness: 'claude-code', since: Date.now() - 60_000 }] })
      // Made by a timer on the page, with nobody there: such a conversation is reopened three times in five minutes at most
      const claude = { ...click(9), attended: false, session: { harness: 'claude-code', id: '11111111-2222-4333-8444-000000000009' } }
      noteConversation(claude.session, home)
      // Held by the person in Claude Code's ordinary mode, which asks: a run of it in Auto, the starting value, is one the page says is raised
      const record = path.join(process.env.CLAUDE_CONFIG_DIR!, 'projects', home.replace(/[^A-Za-z0-9]/g, '-'))
      mkdirSync(record, { recursive: true })
      writeFileSync(
        path.join(record, `${claude.session.id}.jsonl`),
        `${JSON.stringify({ type: 'user', permissionMode: 'default', entrypoint: 'cli', timestamp: new Date(Date.now() - 3_600_000).toISOString(), message: { role: 'user', content: 'hello' } })}\n`,
      )
      // Quiet for an hour, as a closed conversation is: one written a moment ago is left alone
      const anHourAgo = new Date(Date.now() - 3_600_000)
      utimesSync(path.join(record, `${claude.session.id}.jsonl`), anHourAgo, anHourAgo)
      offered(claude)
      await until(() => stand.t3.asked.length === 1)
      stand.t3.asked[0]!.answer(undefined, true, true)
      const search = stand.t3.asked[0]!.search
      // Four times over, a listing finds a thread of the folder changed just as the run would begin
      for (let i = 1; i <= 4; i++) {
        await until(() => begins === i, 8000)
        search.near = false
        begun!()
        await pause(300)
        search.near = true
      }
      // None of those ran, so nothing was said of a mode it ran in, and no run of It's was noted in the conversation's record
      expect(stand.calls.filter((c) => c.name === 'machines:runNoted')).toEqual([])
      expect(existsSync(path.join(home, 'claude-runs.json'))).toBe(false)
      // And then T3 Code has said, and nothing stands in the way: it is reopened once more
      await until(() => begins === 5, 8000)
      begun!()
    } finally {
      clock.restore()
    }
  }, 60_000)

  test('a search whose next listing finds a thread of the conversation’s folder changed no longer lets a click past the wait, before that listing’s pass is over', async () => {
    withT3Code()
    stand.t3.slow = true
    const clock = heldClock()
    try {
      await closedClaude()
      await until(() => stand.t3.asked.length === 1)
      stand.t3.asked[0]!.answer(undefined, true, true)
      // Reopened at once, which fails here for want of its folder, and is tried again ten seconds later
      await until(() => reopenedFor().length === 1, 5000)
      clock.on(1000)
      await until(() => stand.t3.asked.length === 2)
      // The next pass is under way, and its listing has found a thread of the folder changed since it was read
      stand.t3.asked[1]!.search.near = false
      clock.on(10_500)
      await pause(2500)
      // The next try is due, and is kept from reopening while T3 Code may still name that thread, though the pass has not answered
      expect(reopenedFor()).toHaveLength(1)
      expect(holdsBack().some((h) => h.why === T3_CHECKING)).toBe(true)
      stand.t3.asked[1]!.answer('t3-thread-c')
      await until(() => stand.t3.sent.length === 1, 8000)
      expect(stand.t3.sent[0]!.thread).toBe('t3-thread-c')
      expect(reopenedFor()).toHaveLength(1)
    } finally {
      clock.restore()
    }
  }, 30_000)

  test('a click for a Claude Code conversation that a thread holds goes to the thread when T3 Code says so late within its wait, and is never reopened beside it', async () => {
    withT3Code()
    stand.t3.slow = true
    stand.answer = () => undefined
    const clock = heldClock()
    try {
      const [claude] = await closedClaude()
      await until(() => stand.t3.asked.length === 1)
      clock.on(12_000)
      await pause(1500)
      expect(reopenedFor()).toEqual([])
      stand.t3.asked[0]!.answer('t3-thread-c')
      await until(() => stand.t3.sent.length === 1)
      expect(stand.t3.sent[0]!.thread).toBe('t3-thread-c')
      // And the next click, long after, goes there too, without waiting
      offered({ ...claude!, id: 'click-9-later' })
      clock.on(60_000)
      await until(() => stand.t3.sent.length === 2)
      expect(reopenedFor()).toEqual([])
    } finally {
      clock.restore()
    }
  }, 30_000)

  test('a Claude Code conversation that a thread is noted to hold is never reopened, however long T3 Code goes on not taking its click', async () => {
    withT3Code()
    stand.t3.refusing = 'T3 Code refused the message'
    const clock = heldClock()
    try {
      await start('socket', { wanted: ['claude-code'], found: [...CONNECTED, { id: 'claude-code', version: '2.1.300', addon: 'connected' }] }, (home) =>
        writeFileSync(path.join(home, 't3-threads.json'), JSON.stringify({ 'claude-code:11111111-2222-4333-8444-000000000009': 't3-thread-c' })),
      )
      stand.watching.get('machines:me')!({ wanted: ['claude-code'], wakes: [{ harness: 'claude-code', since: Date.now() - 60_000 }] })
      offered({ ...click(9), session: { harness: 'claude-code', id: '11111111-2222-4333-8444-000000000009' } })
      await until(() => stand.t3.refused.length === 1)
      for (let i = 0; i < 4; i++) {
        clock.on(20_000)
        await pause(1100)
      }
      expect(reopenedFor()).toEqual([])
      expect(said.some((line) => line.includes('t3_wait_over'))).toBe(false)
      expect(holdsBack()).toEqual([])
    } finally {
      clock.restore()
    }
  }, 30_000)

  test('a search that used its reads after its click went another way is taken up by the next click, which waits for it, and goes to the thread it finds', async () => {
    withT3Code()
    stand.t3.slow = true
    await start()
    offered(click(3))
    await until(() => stand.t3.asked.length === 1)
    const wall = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 6_000)
    try {
      await until(() => stand.codex.length === 1)
      stand.t3.asked[0]!.answer({ status: 'limited' })
      stand.codex[0]!.end()
      await until(() => called('delivery:handedOff').includes('click-3'))
      offered({ ...click(3), id: 'next-click' })
      await until(() => stand.t3.asked.length === 2)
      expect(stand.t3.asked[1]!.ids).toEqual(['thread-3'])
      // It is given a wait of its own, and nothing else is tried in that time
      await pause(1500)
      expect(stand.codex).toHaveLength(1)
      stand.t3.asked[1]!.answer('t3-thread-c')
      await until(() => stand.t3.sent.length === 1)
      expect(stand.t3.sent[0]!.thread).toBe('t3-thread-c')
      expect(stand.codex).toHaveLength(1)
    } finally {
      wall.mockRestore()
    }
  })

  test('the searches of every conversation hold no more thread ids together than they may: the one that went on longest ago is dropped, and begins again from nothing without being taken for one with no thread', async () => {
    const { T3_HELD_MOST } = await import('./src/t3')
    // Two such searches fit together, and a third does not
    const each = Math.floor(T3_HELD_MOST / 2) - 1
    withT3Code()
    stand.t3.slow = true
    await start()
    const asks = (n: number) => stand.t3.asked.filter((asked) => asked.ids.includes(`thread-${n}`))
    offered(click(3), click(4), click(5))
    await until(() => [3, 4, 5].every((n) => asks(n).length === 1))
    const first = asks(3)[0]!.search
    // Each goes on, holding as many thread ids as a search part way through a large workspace
    for (const n of [3, 4, 5]) {
      asks(n)[0]!.search.held = each
      asks(n)[0]!.answer(undefined)
      await until(() => asks(n).length >= 2)
    }
    // The third went past the bound, and the search that went on longest ago was dropped:
    // its conversation is asked for again, in a search that begins from nothing
    await until(() => asks(3).length === 3)
    expect(asks(3)[1]!.search).toBe(first)
    expect(asks(3)[2]!.search).not.toBe(first)
    expect(asks(3)[2]!.search.held).toBeUndefined()
    // The others go on with what they hold
    expect(asks(4)[1]!.search).toBe(asks(4)[0]!.search)
    expect(asks(5)[1]!.search).toBe(asks(5)[0]!.search)
    // What the dropped search says in the end counts for nothing, and the new one finds the thread
    asks(3)[1]!.answer('t3-thread-stale')
    asks(3)[2]!.answer('t3-thread-c')
    await until(() => stand.t3.sent.length === 1)
    expect(stand.t3.sent.map((s) => s.thread)).toEqual(['t3-thread-c'])
    expect(stand.codex).toEqual([])
  })

  test('a search that used its reads just after its click’s wait ran out, before the click went another way, gives the click no second wait', async () => {
    standIn(true)
    withT3Code()
    stand.t3.slow = true
    await start()
    let now = Date.now()
    const wall = vi.spyOn(Date, 'now').mockImplementation(() => now)
    try {
      offered(click(3))
      await until(() => stand.t3.asked.length === 1)
      await settled()
      expect(stand.codex).toEqual([])
      // The wait runs out with no pass in between, and only then does the search say it used its reads
      now += 5_001
      stand.t3.asked[0]!.answer({ status: 'limited' })
      await settled()
      expect(stand.codex).toEqual([])
      // The very next pass sends the click the way it would go without T3 Code, while the clock
      // stands a moment past its wait. The conversation's next search begins with that pass, and
      // the click does not wait for it
      await vi.advanceTimersByTimeAsync(1000)
      await settled()
      await until(() => stand.codex.length === 1, 2000)
      expect(stand.codex[0]!.args).toContain('--thread=thread-3')
      expect(stand.t3.asked).toHaveLength(2)
      expect(stand.t3.sent).toEqual([])
    } finally {
      wall.mockRestore()
    }
  })

  test('an incomplete thread search continues before using another route, also with Auto-wake off', async () => {
    withT3Code()
    stand.t3.slow = true
    await start()
    offered(click(3))
    await until(() => stand.t3.asked.length === 1)
    stand.t3.asked[0]!.answer(undefined)
    await until(() => stand.t3.asked.length === 2)
    expect(stand.codex).toEqual([])
    stand.t3.asked[1]!.answer('t3-thread-c')
    await until(() => stand.t3.sent.length === 1)
    expect(stand.t3.sent[0]!.thread).toBe('t3-thread-c')
    expect(stand.codex).toEqual([])
    expect(stand.calls.some((c) => c.name === 'machines:runStarted')).toBe(false)
  })

  test.each(['unread', 'failed'] as const)('a persistently %s search backs off up to a minute and resets when a batch makes progress', async (failure) => {
    standIn(true)
    withT3Code()
    stand.t3.slow = true
    await start()
    let now = Date.now()
    const wall = vi.spyOn(Date, 'now').mockImplementation(() => now)
    try {
      offered(click(3))
      await until(() => stand.t3.asked.length === 1)
      // Continuation must obey its retry time even after the original click leaves the inbox.
      offered()
      await settled()
      const advance = async (ms: number) => {
        now += ms
        await vi.advanceTimersByTimeAsync(ms)
        offered()
        await settled()
      }
      const retry = async (delay: number, progressed = false) => {
        const count = stand.t3.asked.length
        stand.t3.asked.at(-1)!.answer(failure === 'failed' && !progressed ? new Error('unavailable') : undefined, progressed)
        await settled()
        await advance(delay - 1)
        expect(stand.t3.asked).toHaveLength(count)
        await advance(1)
        expect(stand.t3.asked).toHaveLength(count + 1)
      }
      for (const delay of [300, 600, 1200, 2400, 4800, 9600, 19_200, 38_400, 60_000, 60_000]) await retry(delay)
      // Finite batches continue quickly; a successful batch clears earlier failures.
      await retry(300, true)
      await retry(300, true)
      await retry(300)
      await retry(600)
      stand.t3.asked.at(-1)!.answer('t3-thread-c')
      await settled()
      // The pass it begins sees it before `advance` takes it out of what is offered
      offered({ ...click(3), id: 'after-recovery' })
      await settled()
      await advance(10)
      await until(() => stand.t3.sent.length === 1)
      expect(stand.t3.sent[0]!.thread).toBe('t3-thread-c')
      expect(stand.codex).toEqual([])
    } finally {
      wall.mockRestore()
    }
  })

  test('a long discovery backoff does not delay another conversation’s shorter routing timer', async () => {
    standIn(true)
    withT3Code()
    stand.t3.slow = true
    await start()
    let now = Date.now()
    let elapsed = 0
    const wall = vi.spyOn(Date, 'now').mockImplementation(() => now)
    const advance = async (ms: number) => {
      now += ms
      elapsed += ms
      await vi.advanceTimersByTimeAsync(ms)
      await settled()
    }
    try {
      offered(click(3))
      await until(() => stand.t3.asked.length === 1)
      offered()
      await settled()
      for (const delay of [300, 600, 1200, 2400, 4800, 9600, 19_200, 38_400]) {
        const asked = stand.t3.asked.length
        stand.t3.asked.at(-1)!.answer(undefined, false)
        await settled()
        await advance(delay + 10)
        expect(stand.t3.asked).toHaveLength(asked + 1)
      }
      // Move just past a heartbeat, so the new click's settle pass must run before the next
      // one-second fallback. The stalled search now asks for another pass a minute away.
      await advance(1000 - (elapsed % 1000))
      stand.t3.asked.at(-1)!.answer(undefined, false)
      await settled()
      offered({ ...click(4), at: now })
      await until(() => stand.t3.asked.at(-1)?.ids.includes('thread-4') === true)
      stand.t3.asked.at(-1)!.answer('t3-thread-d')
      await settled()
      await advance(10)
      expect(stand.t3.sent).toEqual([])
      await advance(300)
      expect(stand.t3.sent).toHaveLength(1)
      expect(stand.t3.sent[0]!.thread).toBe('t3-thread-d')
    } finally {
      wall.mockRestore()
    }
  })

  test('another incomplete batch does not restart the delivery wait', async () => {
    withT3Code()
    stand.t3.slow = true
    await start()
    offered(click(3))
    await until(() => stand.t3.asked.length === 1)
    stand.t3.asked[0]!.answer(undefined)
    await until(() => stand.t3.asked.length === 2)
    const wall = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 6_000)
    try {
      stand.t3.asked[1]!.answer(undefined)
      await until(() => stand.codex.length === 1)
    } finally {
      wall.mockRestore()
    }
  })

  test('an incomplete search finishes after its click left the inbox through the fallback route', async () => {
    withT3Code()
    stand.t3.slow = true
    await start()
    offered(click(3))
    await until(() => stand.t3.asked.length === 1)
    await until(() => stand.codex.length === 1, 12_000)
    stand.codex[0]!.end()
    await until(() => called('delivery:handedOff').includes('click-3'))
    offered()
    stand.t3.asked[0]!.answer(undefined)
    await until(() => stand.t3.asked.length === 2)
    stand.t3.asked[1]!.answer('t3-thread-c')
    await settled()
    offered({ ...click(3), id: 'click-after-search' })
    await until(() => stand.t3.sent.length === 1)
    expect(stand.codex.length).toBe(1)
    expect(stand.t3.sent[0]!.thread).toBe('t3-thread-c')
  }, 30_000)

  test('a T3 Code that does not say which thread holds a conversation is waited for only so long: the click then goes into Codex’s queue, and what T3 Code says in the end holds for the next', async () => {
    withT3Code()
    stand.t3.slow = true
    stand.t3.threads.set('thread-3', 't3-thread-c')
    await start()
    offered(click(3))
    await until(() => stand.t3.asked.length === 1)
    // For as long as it is given, nothing else is tried
    await pause(1500)
    expect(stand.codex).toEqual([])
    expect(called('delivery:claim')).not.toContain('click-3')
    // Past that the click is not kept from the Codex that has the conversation open
    await until(() => stand.codex.length === 1, 12_000)
    expect(stand.codex[0]!.args).toContain('--thread=thread-3')
    expect(stand.t3.sent).toEqual([])
    stand.codex[0]!.end()
    await until(() => called('delivery:handedOff').includes('click-3'))
    // T3 Code answers at last: the conversation is in a thread, and the next click goes there
    stand.t3.asked[0]!.answer('t3-thread-c')
    await settled()
    offered({ ...click(3), id: 'click-3-next' })
    await until(() => stand.t3.sent.length >= 1)
    expect(stand.t3.sent[0]).toMatchObject({ thread: 't3-thread-c' })
    expect(stand.t3.sent.length).toBe(1)
    expect(stand.codex.length).toBe(1)
    expect(stand.t3.asked.length).toBe(1)
  }, 30_000)

  test('every click that T3 Code took in one message while the thread’s turn was running is given to an agent that begins to wait in that turn, and each only once', async () => {
    withT3Code()
    stand.t3.threads.set('thread-4', 't3-thread-d')
    await start()
    expect(await turn(4, true)).toEqual({ ok: true })
    // Two things done on two pages of the one conversation, which go to the thread together
    const first = click(4)
    const second = { ...click(5, 4), id: 'click-5' }
    const time = vi.spyOn(performance, 'now').mockReturnValue(performance.now() - 9_000)
    offered(first, second)
    time.mockRestore()
    await until(() => stand.t3.sent.length >= 1)
    expect(stand.t3.sent[0]!.text).toBe(
      '[It] "A page" (page-4): approve, with details [action click-4]\n[It] "A page" (page-5): approve, with details [action click-5]',
    )
    await until(() => ['click-4', 'click-5'].every((id) => called('delivery:handedOff').includes(id)))
    offered()
    // The agent of the running turn waits for the second page: T3 Code holds its click behind this very turn
    expect((await waitingFor(4, 5))?.clicks?.map((c) => c.id)).toEqual(['click-5'])
    expect((await waitingFor(4, 5))?.clicks).toBeUndefined()
    // And one that waits for whatever its conversation has is given the other, once
    expect((await waitingFor(4))?.clicks?.map((c) => c.id)).toEqual(['click-4'])
    expect((await waitingFor(4))?.clicks).toBeUndefined()
  })

  test.each(['open', 'closed'] as const)(
    'a conversation T3 Code holds in a thread goes to that thread and nowhere else: while T3 Code is not running, its click waits, though Codex has the conversation %s, and goes to the thread once T3 Code is running again',
    async (state) => {
      withT3Code()
      stand.t3.threads.set('thread-1', 't3-thread-a')
      await start()
      if (state === 'closed') stand.closed.add('thread-1')
      stand.watching.get('machines:me')!({ wanted: ['codex'], wakes: [{ harness: 'codex', since: Date.now() - 60_000 }] })
      offered(click(1))
      await until(() => stand.t3.sent.length === 1)
      expect(stand.t3.sent[0]!.thread).toBe('t3-thread-a')
      await until(() => called('delivery:handedOff').includes('click-1'))
      // Written down, for the connector that comes next
      expect(JSON.parse(readFileSync(path.join(home, 't3-threads.json'), 'utf8'))).toEqual({ 'codex:thread-1': 't3-thread-a' })
      // T3 Code stops, and is seen to have stopped within a few seconds: the next click is neither
      // put into Codex's queue nor reopened, and waits
      stand.t3.running = false
      await pause(5200)
      offered({ ...click(1), id: 'click-1-later' })
      await pause(2500)
      expect(stand.codex).toEqual([])
      expect(called('delivery:claim')).not.toContain('click-1-later')
      expect(stand.calls.some((c) => c.name === 'machines:wakeFailed' || c.name === 'machines:runBegan')).toBe(false)
      expect(said.some((line) => line.includes('waits, since T3 Code is not running here'))).toBe(true)
      // And it goes to the thread once T3 Code is running again, which starts the thread's Codex itself
      stand.t3.running = true
      await until(() => stand.t3.sent.length === 2, 12_000)
      expect(stand.t3.sent[1]!.thread).toBe('t3-thread-a')
      expect(stand.codex).toEqual([])
    },
    40_000,
  )

  test('the thread a conversation is held in is known across a restart of the connector: its click waits while T3 Code is not running, and then goes to that thread without T3 Code being asked which', async () => {
    withT3Code()
    stand.t3.threads.set('thread-1', 't3-thread-a')
    await start()
    offered(click(1))
    await until(() => stand.t3.sent.length === 1)
    await until(() => called('delivery:handedOff').includes('click-1'))
    const previousHome = home
    await stop?.()
    stop = null
    stand.calls.length = 0
    stand.watching.clear()
    stand.t3.running = false
    stand.t3.threads.clear()
    stand.t3.asked.length = 0
    await start('socket', {}, () => {}, previousHome)
    offered({ ...click(1), id: 'click-1-after' })
    await pause(2500)
    expect(stand.codex).toEqual([])
    expect(called('delivery:claim')).toEqual([])
    stand.t3.running = true
    await until(() => stand.t3.sent.length === 2, 12_000)
    expect(stand.t3.sent[1]!.thread).toBe('t3-thread-a')
    expect(stand.t3.asked).toEqual([])
  }, 30_000)

  test('a conversation held in a thread whose message T3 Code would not take waits for the thread, and is not put into Codex’s queue', async () => {
    withT3Code()
    stand.t3.threads.set('thread-1', 't3-thread-a')
    stand.t3.refusing = 'T3 Code refused the message'
    await start()
    offered(click(1))
    await until(() => stand.t3.refused.length === 1)
    await pause(2500)
    expect(stand.codex).toEqual([])
    expect(called('delivery:handedOff')).toEqual([])
    expect(said.some((line) => line.includes('waits, since T3 Code did not take the last one'))).toBe(true)
  })

  test('a click for a conversation held in a thread is never set aside, however many times T3 Code would not take it, and goes to the thread once T3 Code takes it', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    withT3Code()
    stand.t3.threads.set('thread-1', 't3-thread-a')
    stand.t3.refusing = 'T3 Code could not be reached'
    await start()
    offered(click(1))
    // Each refusal keeps the conversation from T3 Code for ten minutes, and any other way would
    // have given up on the click after its fourth try. This one is tried a sixth time
    for (let n = 1; n <= 6; n++) {
      for (let i = 0; i < 700 && stand.t3.refused.length < n; i++) await pass()
      expect(stand.t3.refused).toHaveLength(n)
    }
    expect(stand.t3.refused.every((r) => r.thread === 't3-thread-a')).toBe(true)
    expect(called('delivery:park')).toEqual([])
    expect(stand.codex).toEqual([])
    // T3 Code takes messages again, and the click is put to its thread
    stand.t3.refusing = null
    for (let i = 0; i < 700 && !stand.t3.sent.length; i++) await pass()
    expect(stand.t3.sent).toHaveLength(1)
    expect(stand.t3.sent[0]!.thread).toBe('t3-thread-a')
    for (let i = 0; i < 5 && !called('delivery:handedOff').includes('click-1'); i++) await pass()
    expect(called('delivery:handedOff')).toContain('click-1')
  }, 120_000)

  test('a Claude Code conversation is not reopened while T3 Code is running and has yet to say which of its threads holds it, and is once T3 Code says that none does', async () => {
    withT3Code()
    stand.t3.slow = true
    await start('socket', { wanted: ['claude-code'], found: [...CONNECTED, { id: 'claude-code', version: '2.1.300', addon: 'connected' }] })
    stand.watching.get('machines:me')!({ wanted: ['claude-code'], wakes: [{ harness: 'claude-code', since: Date.now() - 60_000 }] })
    const claude = { ...click(9), session: { harness: 'claude-code', id: '11111111-2222-4333-8444-555555555555' } }
    offered(claude)
    await until(() => stand.t3.asked.length === 1)
    // Past the five seconds a click waits for T3 Code, it is still not reopened beside a thread that may hold it
    await pause(7000)
    expect(called('delivery:claim')).toEqual([])
    expect(stand.calls.some((c) => c.name === 'machines:wakeFailed' || c.name === 'machines:runBegan')).toBe(false)
    // T3 Code says that no thread holds it: it is reopened as any closed conversation is. This
    // machine was never told its folder, which is said, and stops it there
    stand.t3.asked[0]!.answer(null)
    await until(() => stand.calls.some((c) => c.name === 'machines:wakeFailed'), 10_000)
    expect(called('delivery:claim')).toContain('click-9')
    expect(stand.t3.sent).toEqual([])
  }, 30_000)

  test('a note of the threads that cannot be read is left as it is and said, and a Codex conversation then goes only to a thread T3 Code finds for it until the note is taken away', async () => {
    withT3Code()
    stand.t3.threads.set('thread-1', 't3-thread-a')
    await start('socket', {}, (home) => writeFileSync(path.join(home, 't3-threads.json'), 'not a note'))
    expect(said.some((line) => line.includes('t3-threads.json') && line.includes('record_unread'))).toBe(true)
    offered(click(1), click(2))
    await until(() => stand.t3.sent.length === 1)
    expect(stand.t3.sent[0]!.thread).toBe('t3-thread-a')
    // T3 Code has no thread of the second, which some Codex has open: it waits all the same
    await until(() => stand.t3.asked.length === 2)
    await pause(2500)
    expect(stand.codex).toEqual([])
    expect(readFileSync(path.join(home, 't3-threads.json'), 'utf8')).toBe('not a note')
    // Taken away, the note is read as empty, and the click goes into Codex's queue as before
    rmSync(path.join(home, 't3-threads.json'))
    await until(() => stand.codex.length === 1, 10_000)
    expect(stand.codex[0]!.args).toContain('--thread=thread-2')
  }, 30_000)
})

describe.skipIf(process.platform === 'win32')('a conversation held in a thread of T3 Code whose add-on is not heard from', () => {
  const CLAUDE = '11111111-2222-4333-8444-555555555555'
  /** The person has chosen Claude Code and Codex, and both have It's add-on in them. Auto-wake is off for both. */
  const BOTH = {
    wanted: ['claude-code', 'codex'],
    found: [
      { id: 'claude-code', version: '2.1.300', addon: 'connected' },
      { id: 'codex', version: '1.0.0', addon: 'connected' },
    ],
  }
  const click = (n: number, session: { harness: string; id: string } = { harness: 'claude-code', id: CLAUDE }) => ({
    id: `click-${n}`,
    artifact: `page-${n}`,
    title: 'A page',
    name: 'approve',
    payload: '{"plan":"B"}',
    // Made now, after the connector began to ask for its conversation, unless a test says otherwise
    at: Date.now() + n,
    attended: true,
    session,
  })
  const asked = () =>
    stand.asking.get('delivery:inboxPage') as {
      listening: { harness: string; id: string }[]
      held?: { harness: string; id: string; since: number }[]
      queues: string[]
    }
  /** The conversations the connector asks the backend for the clicks of, whether as here or as held in a thread. */
  const listened = () => [...asked().listening, ...(asked().held ?? [])].map((s) => `${s.harness}:${s.id}`).sort()
  /**
   * The backend answers as it does: with what is waiting for the conversations and queues the
   * connector asks for, and nothing else, and for a conversation held in a thread only what was
   * made after since when the connector has asked for it that way.
   */
  const backend = (...clicks: ReturnType<typeof click>[]) =>
    stand.watching.get('delivery:inboxPage')!({
      clicks: clicks.filter(
        (c) =>
          asked().listening.some((s) => s.harness === c.session.harness && s.id === c.session.id) ||
          (asked().held ?? []).some((s) => s.harness === c.session.harness && s.id === c.session.id && c.at > s.since) ||
          asked().queues.includes(c.session.harness),
      ),
      after: [],
    })
  const called = (name: string) => stand.calls.filter((c) => c.name === name).flatMap((c) => c.args.ids ?? [c.args.id])
  /** It neither put anything into Codex's queue nor reopened anything. */
  const noOtherWay = () => {
    expect(stand.codex).toEqual([])
    expect(stand.calls.some((c) => c.name === 'machines:wakeFailed' || c.name === 'machines:runBegan')).toBe(false)
  }
  /** T3 Code is running, and It answers as it does: a click it has been told was handed over is given to no machine again. */
  const withT3Code = () => {
    stand.t3.running = true
    const handed = new Set<string>()
    stand.answer = (name, args) => {
      if (name === 'delivery:handedOff') handed.add(args.id)
      if (name === 'delivery:claim') return (args.ids as string[]).filter((id) => !handed.has(id))
      return undefined
    }
  }
  /** What a connector from before wrote down: the threads its conversations are held in, and the ids they had before. */
  const noted =
    (threads: Record<string, string>, aliases?: Record<string, string>) =>
    (folder: string): void => {
      writeFileSync(path.join(folder, 't3-threads.json'), JSON.stringify(threads))
      if (aliases) writeFileSync(path.join(folder, 'aliases.json'), JSON.stringify(aliases))
    }
  const live = async () => (await local<{ sessions: string[] }>('/health'))?.sessions

  test('a Claude Code conversation goes to its thread once T3 Code has let it go and its add-on has been quiet past the time it is watched for, and is never said to be listening', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    withT3Code()
    await start('socket', BOTH, noted({ [`claude-code:${CLAUDE}`]: 't3-thread-c' }))
    // The add-on asks while T3 Code holds the conversation's Claude Code
    await local(`/clicks?harness=claude-code&session=${CLAUDE}`)
    expect(await live()).toEqual([`claude-code:${CLAUDE}`])
    // T3 Code lets it go, and its add-on is heard from no more for a minute and a half
    await pass(95)
    expect(await live()).toEqual([])
    expect(listened()).toContain(`claude-code:${CLAUDE}`)
    // Auto-wake is off for Claude Code, so its clicks are not asked for as reopenings
    expect(asked().queues).not.toContain('claude-code')
    backend(click(1))
    for (let i = 0; i < 10 && !stand.t3.sent.length; i++) await pass()
    // Its hooks were heard from, so what stands in the thread is a mark that a hook reads the click by
    expect(stand.t3.sent.map((s) => s.thread)).toEqual(['t3-thread-c'])
    for (let i = 0; i < 5 && !called('delivery:handedOff').includes('click-1'); i++) await pass()
    expect(called('delivery:handedOff')).toContain('click-1')
    noOtherWay()
  }, 30_000)

  test('a connector that starts anew asks for what the one before it noted, and the click goes to its thread without T3 Code being asked which', async () => {
    withT3Code()
    await start('socket', BOTH, noted({ [`claude-code:${CLAUDE}`]: 't3-thread-c' }))
    expect(listened()).toEqual([`claude-code:${CLAUDE}`])
    expect(await live()).toEqual([])
    backend(click(1))
    await until(() => stand.t3.sent.length === 1)
    expect(stand.t3.sent[0]!.thread).toBe('t3-thread-c')
    expect(stand.t3.asked).toEqual([])
    noOtherWay()
  })

  test('while T3 Code is not running the click waits, and goes to its thread once T3 Code is running again', async () => {
    withT3Code()
    stand.t3.running = false
    await start('socket', BOTH, noted({ [`claude-code:${CLAUDE}`]: 't3-thread-c' }))
    backend(click(1))
    await pause(2500)
    expect(stand.t3.sent).toEqual([])
    expect(called('delivery:claim')).toEqual([])
    expect(said.some((line) => line.includes('waits, since T3 Code is not running here'))).toBe(true)
    stand.t3.running = true
    await until(() => stand.t3.sent.length === 1, 12_000)
    expect(stand.t3.sent[0]!.thread).toBe('t3-thread-c')
    noOtherWay()
  }, 30_000)

  /** An agent in the conversation waits with `it wait`, as each of its askings says, every two seconds. */
  const waits = (n: number) =>
    local<{ ok: boolean; clicks?: { id: string }[] }>('/waiting', {
      method: 'POST',
      body: { id: `waiter-${n}`, session: { harness: 'claude-code', id: CLAUDE } },
    })
  /** And its wait ends, and says so, as one does that printed what it was given, ran out of time or was stopped. */
  const waitEnds = (n: number) => local('/waiting', { method: 'POST', body: { id: `waiter-${n}`, done: true } })

  test('a click for a conversation held in a thread goes to the thread within seconds, and not two minutes later, where T3 Code says the thread runs no turn, though an `it wait` of the conversation has just ended', async () => {
    withT3Code()
    await start('socket', BOTH, noted({ [`claude-code:${CLAUDE}`]: 't3-thread-c' }))
    expect(await waits(1)).toMatchObject({ ok: true })
    await waitEnds(1)
    backend(click(1))
    // Not two minutes later, when the wait would be taken to be over, but within a few seconds: T3 Code is taken at its word a few seconds after the wait ended
    await until(() => stand.t3.sent.length === 1, 20_000)
    expect(stand.t3.sent[0]!.thread).toBe('t3-thread-c')
    expect(stand.t3.turnsAsked).toContain('t3-thread-c')
    await until(() => called('delivery:handedOff').includes('click-1'))
    noOtherWay()
  })

  test('a click for a conversation held in a thread goes to the thread within seconds, and not two minutes later, where T3 Code says the thread runs no turn, though an `it wait` of the conversation was killed and never said that it ended', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    withT3Code()
    await start('socket', BOTH, noted({ [`claude-code:${CLAUDE}`]: 't3-thread-c' }))
    expect(await waits(1)).toMatchObject({ ok: true })
    // It asks no more, and says nothing: it is no longer waiting, but it was seen a moment ago
    await pass(6)
    backend(click(1))
    for (let i = 0; i < 10 && !stand.t3.sent.length; i++) await pass()
    expect(stand.t3.sent.map((s) => s.thread)).toEqual(['t3-thread-c'])
    noOtherWay()
  }, 30_000)

  test('a second click is left for the agent’s next wait, and not put to the thread, where the first click started a turn there a moment after T3 Code said the thread runs none', async () => {
    withT3Code()
    await start('socket', BOTH, noted({ [`claude-code:${CLAUDE}`]: 't3-thread-c' }))
    expect(await waits(1)).toMatchObject({ ok: true })
    await waitEnds(1)
    backend(click(1))
    await until(() => stand.t3.sent.length === 1, 20_000)
    // T3 Code starts a turn for the first click, and the second comes while what it said before is a moment old
    stand.t3.busy.add('t3-thread-c')
    backend(click(2))
    await pause(2500)
    // It stays where the turn's agent takes it with its next `it wait`
    expect(stand.t3.sent).toHaveLength(1)
    expect(called('delivery:claim')).not.toContain('click-2')
    expect(stand.t3.turnsAsked.length).toBeGreaterThan(1)
  })

  test('a click is not put to the thread on what T3 Code said of it where the answer came seconds after it was asked', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    withT3Code()
    await start('socket', BOTH, noted({ [`claude-code:${CLAUDE}`]: 't3-thread-c' }))
    expect(await waits(1)).toMatchObject({ ok: true })
    await waitEnds(1)
    await pass(4)
    let answer = () => {}
    stand.t3.turnAfter = new Promise((resolve) => (answer = resolve))
    backend(click(1))
    for (let i = 0; i < 5 && !stand.t3.turnsAsked.length; i++) await pass()
    // The thread ran no turn when T3 Code was asked, and runs one by the time its answer is here, three seconds later
    await pass(3)
    stand.t3.busy.add('t3-thread-c')
    stand.t3.turnAfter = null
    answer()
    await pass(3)
    expect(stand.t3.sent).toEqual([])
    expect(stand.t3.turnsAsked.length).toBeGreaterThan(1)
  }, 30_000)

  test('a click for a conversation held in a thread is left for two minutes for an `it wait` of its page that has ended, though T3 Code says the thread runs no turn', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    withT3Code()
    await start('socket', BOTH, noted({ [`claude-code:${CLAUDE}`]: 't3-thread-c' }))
    // Another conversation may be the one waiting for the page, and may wait for it again
    expect(await local('/waiting', { method: 'POST', body: { id: 'waiter-1', slug: 'page-1' } })).toMatchObject({ ok: true })
    await waitEnds(1)
    backend(click(1))
    await pass(10)
    expect(stand.t3.sent).toEqual([])
    expect(called('delivery:claim')).toEqual([])
  }, 30_000)

  test('a click for a conversation held in a thread is left for an `it wait` that is still asking, and T3 Code is not asked about the thread', async () => {
    withT3Code()
    await start('socket', BOTH, noted({ [`claude-code:${CLAUDE}`]: 't3-thread-c' }))
    expect(await waits(1)).toMatchObject({ ok: true })
    backend(click(1))
    await pause(1500)
    expect(await waits(1)).toMatchObject({ ok: true })
    await pause(1500)
    expect(stand.t3.sent).toEqual([])
    expect(called('delivery:claim')).toEqual([])
    expect(stand.t3.turnsAsked).toEqual([])
    noOtherWay()
  })

  test('a click for a conversation held in a thread that is running a turn is left for the agent’s next wait after one has ended, and goes to the thread once T3 Code says that the turn is over', async () => {
    withT3Code()
    stand.t3.busy.add('t3-thread-c')
    await start('socket', BOTH, noted({ [`claude-code:${CLAUDE}`]: 't3-thread-c' }))
    expect(await waits(1)).toMatchObject({ ok: true })
    await waitEnds(1)
    backend(click(1))
    // Put to the thread now, it would stand behind the very turn that is about to wait for it
    await until(() => stand.t3.turnsAsked.includes('t3-thread-c'))
    await pause(2500)
    expect(stand.t3.sent).toEqual([])
    expect(called('delivery:claim')).toEqual([])
    // The agent waits again, and the click is still there for it to take
    expect(await waits(2)).toMatchObject({ ok: true })
    await pause(1000)
    expect(called('delivery:claim')).toEqual([])
    await waitEnds(2)
    // Its turn is over, and nothing is coming back to wait: the click goes to the thread, which starts a turn for it
    stand.t3.busy.delete('t3-thread-c')
    await until(() => stand.t3.sent.length === 1, 20_000)
    expect(stand.t3.sent[0]!.thread).toBe('t3-thread-c')
    noOtherWay()
  })

  test('a click for a conversation held in a thread is left for the agent’s next wait after one has ended, where T3 Code cannot say whether the thread is running a turn', async () => {
    withT3Code()
    stand.t3.turnUnknown = true
    await start('socket', BOTH, noted({ [`claude-code:${CLAUDE}`]: 't3-thread-c' }))
    expect(await waits(1)).toMatchObject({ ok: true })
    await waitEnds(1)
    backend(click(1))
    await until(() => stand.t3.turnsAsked.includes('t3-thread-c'))
    await pause(2500)
    expect(stand.t3.sent).toEqual([])
    expect(called('delivery:claim')).toEqual([])
    noOtherWay()
  })

  /** The person has chosen Claude Code and Codex, and each app has It's add-on turned off. */
  const OFF = {
    wanted: ['claude-code', 'codex'],
    found: [
      { id: 'claude-code', version: '2.1.322', addon: 'disabled' },
      { id: 'codex', version: '0.167.0', addon: 'disabled' },
    ],
  }

  test('a Claude Code conversation goes to its thread through T3 Code while Claude Code has It’s add-on turned off', async () => {
    withT3Code()
    await start('socket', OFF, noted({ [`claude-code:${CLAUDE}`]: 't3-thread-c' }))
    expect(listened()).toEqual([`claude-code:${CLAUDE}`])
    backend(click(1))
    await until(() => stand.t3.sent.length === 1)
    expect(stand.t3.sent[0]!.thread).toBe('t3-thread-c')
    await until(() => called('delivery:handedOff').includes('click-1'))
    noOtherWay()
  })

  test('a Claude Code conversation whose last turn was stopped goes to its thread through T3 Code, as the person’s own message there, and its page is not told to send one', async () => {
    withT3Code()
    await start(
      'socket',
      { wanted: ['claude-code'], found: [{ id: 'claude-code', version: '2.1.400', addon: 'connected' }] },
      noted({ [`claude-code:${CLAUDE}`]: 't3-thread-c' }),
    )
    const asks = () =>
      local(`/clicks?harness=claude-code&session=${CLAUDE}`, {
        method: 'POST',
        body: { instance: 'its', addon: { api: 1, version: ADDONS['claude-code']!.build, delivery: true, idle: true }, refuses: 'stopped' },
      })
    await asks()
    backend(click(1))
    await until(async () => {
      await asks()
      return stand.t3.sent.length === 1
    }, 20_000)
    expect(stand.t3.sent[0]!.thread).toBe('t3-thread-c')
    await until(() => called('delivery:handedOff').includes('click-1'))
    expect(stand.calls.filter((c) => c.name === 'delivery:holdBack' && c.args.why !== null)).toEqual([])
  }, 30_000)

  test('a Codex conversation goes to its thread through T3 Code while Codex has It’s add-on turned off, and never into Codex’s queue', async () => {
    withT3Code()
    await start('socket', OFF, noted({ 'codex:thread-1': 't3-thread-a' }))
    expect(listened()).toEqual(['codex:thread-1'])
    // Codex's queue is the app's own command, which an add-on turned off does not let It use
    expect(asked().queues).not.toContain('codex')
    backend(click(1, { harness: 'codex', id: 'thread-1' }))
    await until(() => stand.t3.sent.length === 1)
    expect(stand.t3.sent[0]!.thread).toBe('t3-thread-a')
    noOtherWay()
  })

  test('a Codex conversation whose last turn was interrupted goes to its thread through T3 Code while Codex has It’s add-on turned off, and its page is not told to send a message there', async () => {
    withT3Code()
    await start('socket', OFF, noted({ 'codex:thread-1': 't3-thread-a' }))
    codexKept(1, 'task_started', 'turn_aborted')
    backend(click(1, { harness: 'codex', id: 'thread-1' }))
    await until(() => called('delivery:handedOff').includes('click-1'))
    expect(stand.t3.sent.map((s) => s.thread)).toEqual(['t3-thread-a'])
    expect(stand.calls.filter((c) => c.name === 'delivery:holdBack')).toEqual([])
    noOtherWay()
  })

  test('a Codex conversation that no thread holds, whose last turn was interrupted while Codex has It’s add-on turned off, is neither put in Codex’s queue nor said to wait for a message there', async () => {
    withT3Code()
    await start('socket', OFF)
    // Some Codex has it open, and the person pressed Esc in its last turn
    codexKept(1, 'task_started', 'turn_aborted')
    // Offered all the same, as a backend that sent it would: an add-on turned off gives It no way to it
    stand.watching.get('delivery:inboxPage')!({ clicks: [click(1, { harness: 'codex', id: 'thread-1' })], after: [] })
    await pause(2500)
    expect(stand.t3.sent).toEqual([])
    expect(called('delivery:claim')).toEqual([])
    // Codex's queue would keep it until a message, and the page saying so would ask for one: neither is so while the add-on is off
    expect(stand.calls.filter((c) => c.name === 'delivery:holdBack' && c.args.why === CODEX_INTERRUPTED)).toEqual([])
    noOtherWay()
  })

  test('a conversation T3 Code is first found to hold while its app has It’s add-on turned off goes to that thread, and is not reopened outside it', async () => {
    withT3Code()
    stand.t3.threads.set(CLAUDE, 't3-thread-c')
    await start('socket', OFF)
    // As a click comes once `it create` has found the thread, which is noted then
    stand.watching.get('machines:me')!({ wanted: OFF.wanted, wakes: [{ harness: 'claude-code', since: Date.now() - 60_000 }] })
    stand.watching.get('delivery:inboxPage')!({ clicks: [click(1)], after: [] })
    await until(() => stand.t3.sent.length === 1)
    expect(stand.t3.sent[0]!.thread).toBe('t3-thread-c')
    noOtherWay()
  })

  test('an app the person has not chosen is not handed a click through T3 Code, whatever its add-on', async () => {
    withT3Code()
    await start('socket', { ...OFF, wanted: ['codex'] }, noted({ [`claude-code:${CLAUDE}`]: 't3-thread-c' }))
    expect(listened()).toEqual([])
    stand.watching.get('delivery:inboxPage')!({ clicks: [click(1)], after: [] })
    await pause(2500)
    expect(stand.t3.sent).toEqual([])
    expect(called('delivery:claim')).toEqual([])
  })

  test('nothing is asked for a conversation of an app the person has not chosen, and its click is left where it is', async () => {
    withT3Code()
    await start('socket', { ...BOTH, wanted: ['codex'] }, noted({ [`claude-code:${CLAUDE}`]: 't3-thread-c' }))
    expect(listened()).toEqual([])
    backend(click(1))
    await pause(2500)
    expect(stand.t3.sent).toEqual([])
    expect(called('delivery:claim')).toEqual([])
  })

  test.each([
    ['the id it has now', 'claude-code:now'],
    ['an id it had before it was cleared', 'claude-code:before'],
  ])('one noted under %s is asked for under every id it is known by, and a click for a page made under either goes to its thread', async (_, key) => {
    withT3Code()
    await start('socket', BOTH, noted({ [key]: 't3-thread-c' }, { 'claude-code:before': 'claude-code:now' }))
    expect(listened()).toEqual(['claude-code:before', 'claude-code:now'])
    backend(click(1, { harness: 'claude-code', id: 'before' }), click(2, { harness: 'claude-code', id: 'now' }))
    await until(() => stand.t3.sent.flatMap((s) => [...s.text.matchAll(/\[action ([^\]]+)\]/g)].map((m) => m[1])).length === 2)
    expect(stand.t3.sent.every((s) => s.thread === 't3-thread-c')).toBe(true)
    noOtherWay()
  })

  test('one whose thread T3 Code no longer takes messages for keeps being asked for, and its click waits for the thread rather than go into Codex’s queue or be set aside', async () => {
    withT3Code()
    // The thread was archived or deleted in T3 Code, which then refuses what is put to it
    stand.t3.refusing = 'T3 Code has no such thread'
    await start('socket', BOTH, noted({ 'codex:thread-1': 't3-thread-gone' }))
    backend(click(1, { harness: 'codex', id: 'thread-1' }))
    await until(() => stand.t3.refused.length === 1)
    await pause(2500)
    expect(stand.t3.refused.map((r) => r.thread)).toEqual(['t3-thread-gone'])
    expect(listened()).toEqual(['codex:thread-1'])
    expect(said.some((line) => line.includes('waits, since T3 Code did not take the last one'))).toBe(true)
    for (const name of ['delivery:handedOff', 'delivery:park']) expect(called(name)).toEqual([])
    noOtherWay()
  })

  test('a Codex conversation noted under the oldest of more ids than the latest few is held to its thread, and its click waits for T3 Code rather than go into Codex’s queue', async () => {
    withT3Code()
    stand.t3.running = false
    // Noted under the id it had first, and cleared six times since: every earlier id leads to the one it has now
    const before = Array.from({ length: 6 }, (_, n) => `codex:old-${n}`)
    await start('socket', BOTH, noted({ 'codex:old-0': 't3-thread-c' }, Object.fromEntries(before.map((k) => [k, 'codex:thread-now']))))
    expect(listened()).toContain('codex:old-0')
    // Codex has the conversation open, so Codex's queue would take the click, and Auto-wake is off
    backend(click(1, { harness: 'codex', id: 'old-0' }))
    await pause(2500)
    expect(stand.t3.sent).toEqual([])
    expect(called('delivery:claim')).toEqual([])
    expect(said.some((line) => line.includes('waits, since T3 Code is not running here'))).toBe(true)
    noOtherWay()
    stand.t3.running = true
    await until(() => stand.t3.sent.length === 1, 12_000)
    expect(stand.t3.sent[0]!.thread).toBe('t3-thread-c')
    noOtherWay()
  }, 30_000)

  test.each([
    ['the id it has now', 'claude-code:now'],
    ['the oldest id it had', 'claude-code:before-0'],
  ])(
    'one noted under %s with seven earlier ids is asked for under all of them, and a click on a page made under the oldest goes to its thread',
    async (_, key) => {
      withT3Code()
      const before = Array.from({ length: 7 }, (_, n) => `claude-code:before-${n}`)
      await start('socket', BOTH, noted({ [key]: 't3-thread-c' }, Object.fromEntries(before.map((k) => [k, 'claude-code:now']))))
      expect(listened()).toEqual([...before, 'claude-code:now'])
      backend(click(1, { harness: 'claude-code', id: 'before-0' }))
      await until(() => stand.t3.sent.length === 1)
      expect(stand.t3.sent[0]!.thread).toBe('t3-thread-c')
      noOtherWay()
    },
  )

  test('only what was made after the connector first asked for the conversation this way is asked for, so a click that waited weeks from before stays for it wait, and one made after goes to its thread', async () => {
    withT3Code()
    const began = Date.now()
    await start('socket', BOTH, noted({ [`claude-code:${CLAUDE}`]: 't3-thread-c' }))
    const since = asked().held?.[0]?.since ?? 0
    expect(asked().held).toEqual([{ harness: 'claude-code', id: CLAUDE, since }])
    expect(since).toBeGreaterThanOrEqual(began)
    expect(since).toBeLessThanOrEqual(Date.now())
    // Made three weeks ago, and waiting for the conversation since
    const old = { ...click(1), at: Date.now() - 21 * 86_400_000 }
    const made = click(2)
    backend(old, made)
    await until(() => stand.t3.sent.length === 1)
    expect(stand.t3.sent[0]!.text).toContain('[action click-2]')
    await pause(1500)
    expect(stand.t3.sent).toHaveLength(1)
    // The old one is neither claimed, handed over nor set aside: it waits where it is, for `it wait` and the site
    for (const name of ['delivery:claim', 'delivery:handedOff', 'delivery:park', 'delivery:release']) expect(called(name)).not.toContain('click-1')
    noOtherWay()
  })

  test('on a machine whose clock is ahead of It’s, since when is counted by It’s clock, so that a click It received just after is not taken for one from before', async () => {
    withT3Code()
    // This machine's clock is 45 seconds fast
    stand.fast = 45_000
    const began = Date.now() - stand.fast
    await start('socket', BOTH, noted({ [`claude-code:${CLAUDE}`]: 't3-thread-c' }))
    const since = asked().held![0]!.since
    expect(since).toBeGreaterThanOrEqual(began)
    expect(since).toBeLessThanOrEqual(Date.now() - stand.fast)
    // Received by It a second after the connector began to ask for the conversation this way
    await pause(1000)
    backend({ ...click(1), at: Date.now() - stand.fast })
    await until(() => stand.t3.sent.length === 1)
    expect(stand.t3.sent[0]!.text).toContain('[action click-1]')
    noOtherWay()
  })

  test('one that a command of its own is found in a thread for is counted from when the command asked, so that what was done meanwhile on the page it had shown goes to the thread', async () => {
    withT3Code()
    await start('socket', BOTH)
    let settle = () => {}
    stand.t3.runsAfter = new Promise<void>((resolve) => {
      settle = resolve
    })
    const before = { ...click(1), at: Date.now() - 1000 }
    const asking = local<{ thread: string }>(`/route?harness=claude-code&session=${CLAUDE}`, { timeoutMs: 6000 })
    await until(() => stand.t3.runsAsked.length === 1)
    await pause(20)
    // The page is shown and pressed while T3 Code is still being asked
    const pressed = { ...click(2), at: Date.now() }
    await pause(300)
    stand.t3.threads.set(CLAUDE, 't3-thread-c')
    settle()
    expect(await asking).toMatchObject({ thread: 'held' })
    await until(() => asked().held?.length === 1)
    backend(before, pressed)
    await until(() => stand.t3.sent.length === 1)
    expect(stand.t3.sent[0]).toMatchObject({ thread: 't3-thread-c', text: expect.stringContaining('[action click-2]') })
    expect(stand.t3.sent[0]!.text).not.toContain('click-1')
    // Written down as well, so that a restart does not count it afresh
    const since = asked().held![0]!.since
    expect(since).toBeLessThan(pressed.at)
    expect(JSON.parse(readFileSync(path.join(home, 't3-asked.json'), 'utf8'))).toEqual({ [`claude-code:${CLAUDE}`]: since })
    noOtherWay()
  })

  test('it is counted from when the command asked also where this connector was too busy to hear it at once, and where the thread was noted a moment before', async () => {
    withT3Code()
    await start('socket', BOTH)
    stand.t3.threads.set(CLAUDE, 't3-thread-c')
    const way = () => local<{ thread: string }>(`/route?harness=claude-code&session=${CLAUDE}`, { timeoutMs: 6000 })
    const heard = way()
    const pressed = { ...click(1), at: Date.now() + 5 }
    // Nothing else runs in this program for a while
    for (const until = performance.now() + 400; performance.now() < until; );
    expect(await heard).toMatchObject({ thread: 'held' })
    await until(() => asked().held?.length === 1)
    expect(asked().held![0]!.since).toBeLessThan(pressed.at)
    // Asked again, it is not counted from later, nor does what it was before come back
    const { since } = asked().held![0]!
    expect(await way()).toMatchObject({ thread: 'held' })
    await pause(1200)
    expect(asked().held![0]!.since).toBe(since)
    backend({ ...click(2), at: since - 1 }, pressed)
    await until(() => stand.t3.sent.length === 1)
    expect(stand.t3.sent[0]!.text).toContain('[action click-1]')
    expect(stand.t3.sent[0]!.text).not.toContain('click-2')
    noOtherWay()
  })

  test('where two of its commands ask at once, it is counted from the first, though the second is answered long before', async () => {
    withT3Code()
    await start('socket', BOTH)
    const answers: (() => void)[] = []
    const ask = async () => {
      stand.t3.runsAfter = new Promise<void>((resolve) => answers.push(resolve))
      const said = local<{ thread: string }>(`/route?harness=claude-code&session=${CLAUDE}`, { timeoutMs: 6000 })
      await until(() => stand.t3.runsAsked.length === answers.length)
      await pause(20)
      return { said }
    }
    const first = await ask()
    // The page of the first is pressed before the second asks
    const pressed = { ...click(1), at: Date.now() }
    await pause(100)
    const second = await ask()
    stand.t3.threads.set(CLAUDE, 't3-thread-c')
    answers[1]!()
    expect(await second.said).toMatchObject({ thread: 'held' })
    await until(() => asked().held?.length === 1)
    await pause(1200)
    answers[0]!()
    expect(await first.said).toMatchObject({ thread: 'held' })
    backend(pressed)
    await until(() => stand.t3.sent.length === 1)
    expect(stand.t3.sent[0]).toMatchObject({ thread: 't3-thread-c', text: expect.stringContaining('[action click-1]') })
    noOtherWay()
  })

  test('since when a conversation has been asked for this way is kept across a restart, and counted afresh only for one that is noted anew', async () => {
    withT3Code()
    await start('socket', BOTH, noted({ [`claude-code:${CLAUDE}`]: 't3-thread-c' }))
    const since = asked().held![0]!.since
    expect(JSON.parse(readFileSync(path.join(home, 't3-asked.json'), 'utf8'))).toEqual({ [`claude-code:${CLAUDE}`]: since })
    await stop?.()
    stop = null
    await pause(20)
    await start('socket', BOTH, noted({ [`claude-code:${CLAUDE}`]: 't3-thread-c', 'codex:thread-new': 't3-thread-x' }), home)
    expect(asked().held).toEqual([
      { harness: 'claude-code', id: CLAUDE, since },
      { harness: 'codex', id: 'thread-new', since: expect.any(Number) },
    ])
    expect(asked().held![1]!.since).toBeGreaterThan(since)
  })

  test.each([
    ['says it does not take them', false],
    ['cannot be asked', undefined],
  ])(
    'where It %s, none is asked for this way and no click for one is offered, until It says it takes them',
    async (_, takes) => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
      withT3Code()
      stand.takes = takes
      await start('socket', BOTH, noted({ [`claude-code:${CLAUDE}`]: 't3-thread-c' }))
      expect(asked().held).toBeUndefined()
      expect(listened()).toEqual([])
      backend({ ...click(1), at: Date.now() - 21 * 86_400_000 }, click(2))
      await pause(1500)
      expect(stand.t3.sent).toEqual([])
      expect(called('delivery:claim')).toEqual([])
      // Since when is counted from the start where It cannot be asked, and not where it has said it does not take them
      const counted = readJson<Record<string, number>>(path.join(home, 't3-asked.json')) ?? {}
      expect(Object.keys(counted)).toEqual(takes === false ? [] : [`claude-code:${CLAUDE}`])
      // It is brought up to date, and says so at its door, which is asked again every minute
      stand.takes = true
      await pass(60)
      expect(listened()).toEqual([`claude-code:${CLAUDE}`])
      backend(click(3))
      await until(() => stand.t3.sent.length === 1)
      expect(stand.t3.sent[0]!.text).toContain('[action click-3]')
      noOtherWay()
    },
    30_000,
  )

  test('a click offered while the conversation listened, before It could first be asked whether it takes them, is still asked for once It has said it does and the add-on has gone quiet', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    withT3Code()
    stand.t3.running = false
    // It's door cannot be asked as the connector starts
    stand.takes = undefined
    await start('socket', BOTH, noted({ [`claude-code:${CLAUDE}`]: 't3-thread-c' }))
    await local(`/clicks?harness=claude-code&session=${CLAUDE}`)
    expect(asked().listening).toEqual([{ harness: 'claude-code', id: CLAUDE }])
    // A click is offered while the conversation listens, and waits, since T3 Code is not running
    await pass(10)
    const waiting = click(1)
    backend(waiting)
    await pass(5)
    expect(stand.t3.sent).toEqual([])
    expect(called('delivery:claim')).toEqual([])
    // It says it takes them when its door is asked again a minute in, and the add-on is heard
    // from no more: past the time it is watched for, the conversation is asked for this way
    stand.takes = true
    await pass(80)
    expect(await live()).toEqual([])
    expect(asked().held).toEqual([{ harness: 'claude-code', id: CLAUDE, since: expect.any(Number) }])
    expect(asked().held![0]!.since).toBeLessThan(waiting.at)
    stand.t3.running = true
    for (let i = 0; i < 10 && !stand.t3.sent.length; i++) {
      backend(waiting)
      await pass()
    }
    // Its hooks were heard from, so what stands in the thread is a mark that a hook reads the click by
    expect(stand.t3.sent.map((s) => s.thread)).toEqual(['t3-thread-c'])
    for (let i = 0; i < 5 && !called('delivery:handedOff').includes('click-1'); i++) await pass()
    expect(called('delivery:handedOff')).toContain('click-1')
    noOtherWay()
  }, 30_000)

  test('more of them than there is room for are asked for in turn, all of them in time, without watching anew with every pass, and one whose click waits for its thread keeps its place', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    withT3Code()
    stand.t3.running = false
    const ids = Array.from({ length: 70 }, (_, n) => `conversation-${String(n).padStart(2, '0')}`)
    await start('socket', BOTH, noted(Object.fromEntries(ids.map((id) => [`claude-code:${id}`, `t3-${id}`]))))
    // One conversation is here and listening, and keeps its place in front of them
    await local('/clicks?harness=codex&session=thread-here')
    const everAsked = new Set<string>()
    let watched = 0
    let last = ''
    for (let i = 0; i < 90; i++) {
      const now = JSON.stringify(asked())
      if (now !== last) {
        watched++
        last = now
        expect(listened().length).toBeLessThanOrEqual(40)
        for (const k of listened()) everAsked.add(k)
        // The one that is here is in every subscription, and not only in one of them
        expect(listened()).toContain('codex:thread-here')
        backend()
      }
      await pass()
    }
    expect(ids.every((id) => everAsked.has(`claude-code:${id}`))).toBe(true)
    // Turned once every five seconds at the most, and not with each of the ninety passes
    expect(watched).toBeLessThanOrEqual(90 / 5 + 3)
    // A click for one of them is offered while T3 Code is not running: it waits, and its
    // conversation is asked for through the turns that follow, until T3 Code is running again
    const late = ids.find((id) => listened().includes(`claude-code:${id}`))!
    const waiting = click(1, { harness: 'claude-code', id: late })
    backend(waiting)
    for (let i = 0; i < 30; i++) {
      await pass()
      expect(listened()).toContain(`claude-code:${late}`)
      backend(waiting)
    }
    expect(stand.t3.sent).toEqual([])
    stand.t3.running = true
    for (let i = 0; i < 10 && !stand.t3.sent.length; i++) {
      await pass()
      backend(waiting)
    }
    expect(stand.t3.sent).toEqual([{ thread: `t3-${late}`, text: '[It] "A page" (page-1): approve, with details [action click-1]' }])
    noOtherWay()
  }, 60_000)

  /** Seventy of them, of which forty are asked for at once, and the one whose turn comes last. */
  const seventy = Array.from({ length: 70 }, (_, n) => `conversation-${String(n).padStart(2, '0')}`)
  const manyHeld = noted(Object.fromEntries(seventy.map((id) => [`claude-code:${id}`, `t3-${id}`])))
  const last = { harness: 'claude-code', id: 'conversation-69' }
  /** It names the conversations its newest waiting clicks are for, as it does by itself when one is made. */
  const names = (...clicks: ReturnType<typeof click>[]) => stand.watching.get('delivery:waitingIn')!(clicks.map((c) => ({ ...c.session, made: c.at })))
  const heldAsked = () => (asked().held ?? []).map((s) => s.id)

  test('one that It says has a new click is asked for at once, before its turn, and its click goes to its thread once', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    withT3Code()
    await start('socket', BOTH, manyHeld)
    backend()
    expect(heldAsked()).toEqual(seventy.slice(0, 40))
    const made = click(1, last)
    names(made)
    // At once, with no second passing, and still no more than forty: the last of the turn makes room
    await until(() => heldAsked().includes(last.id))
    expect(heldAsked()).toEqual([...seventy.slice(0, 39), last.id])
    backend(made)
    // Named again meanwhile, and once more after it was handed over
    names(made)
    for (let i = 0; i < 10 && !called('delivery:handedOff').includes('click-1'); i++) await pass()
    names(made)
    names()
    backend()
    await pass(3)
    expect(stand.t3.sent.map((s) => s.thread)).toEqual([`t3-${last.id}`])
    expect(called('delivery:handedOff').filter((id) => id === 'click-1')).toHaveLength(1)
    noOtherWay()
  }, 60_000)

  test('the turns go on as they would, also for the ones that made room, whatever It names meanwhile', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    withT3Code()
    /** After how many seconds each of them was first asked for. */
    const first = async (named: (second: number) => void) => {
      const at = new Map<string, number>()
      let before = ''
      for (let second = 0; second < 40; second++) {
        named(second)
        const now = JSON.stringify(asked())
        for (const id of heldAsked()) if (!at.has(id)) at.set(id, second)
        expect(listened().length).toBeLessThanOrEqual(40)
        if (now !== before) backend()
        before = now
        await pass()
      }
      return at
    }
    await start('socket', BOTH, manyHeld)
    const at = await first((second) => {
      // A new click for another one every other second, none of which is offered: they were taken by somebody else
      if (second % 2 === 0) names(click(second, { harness: 'claude-code', id: seventy[40 + (second % 30)]! }))
    })
    expect([...at.keys()].sort()).toEqual(seventy)
    // Two turns of five seconds take in all seventy without a name, and one more is what making room may cost
    expect(Math.max(...at.values())).toBeLessThanOrEqual(12)
  }, 60_000)

  test.each<[string, (second: number, ids: string[]) => void]>([
    ['it names none', () => {}],
    [
      'it names others every second, whose clicks are never offered',
      (second, ids) =>
        names(...Array.from({ length: 24 }, (_, n) => click(second * 24 + n, { harness: 'claude-code', id: ids[(second * 24 + n * 7) % 200]! }))),
    ],
    [
      'it names the same ones for ever, each time for a newer click',
      (second, ids) => names(...ids.slice(-24).map((id, n) => click(second * 24 + n, { harness: 'claude-code', id }))),
    ],
    [
      'it answers with nonsense',
      (second) =>
        stand.watching.get('delivery:waitingIn')!(
          [null, 'conversation-001', [{ made: 'soon' }], [null], [{ harness: 'claude-code', id: 7, made: Number.NaN }]][second % 5],
        ),
    ],
  ])(
    'of 200 conversations, each is asked for no later than in turn alone, where %s',
    async (_, named) => {
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
      withT3Code()
      const ids = Array.from({ length: 200 }, (_, n) => `conversation-${String(n).padStart(3, '0')}`)
      await start('socket', BOTH, noted(Object.fromEntries(ids.map((id) => [`claude-code:${id}`, `t3-${id}`]))))
      /** When each was last asked for, and the longest any went without. */
      const last = new Map(ids.map((id) => [id, 0]))
      let longest = 0
      for (let second = 0; second < 90; second++) {
        named(second, ids)
        backend()
        for (const id of heldAsked()) last.set(id, second)
        longest = Math.max(longest, ...[...last.values()].map((at) => second - at))
        await pass()
      }
      // Five turns of forty, five seconds each: twenty seconds after its own, each has its next
      expect(longest).toBeLessThanOrEqual(20)
    },
    60_000,
  )

  test('nor does the backend begin anew with every name while it owes an answer, so that the turns go on where it is slow', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    withT3Code()
    await start('socket', BOTH, manyHeld)
    backend()
    let asking = JSON.stringify(asked())
    let changed = 0
    for (let second = 0; second < 8; second++) {
      names(click(second, { harness: 'claude-code', id: seventy[40 + second]! }))
      await pass()
      const now = JSON.stringify(asked())
      if (now !== asking) changed++
      asking = now
    }
    expect(changed).toBeLessThanOrEqual(2)
  }, 60_000)

  test('more of them than half the places are asked for one after another, as the clicks of the first are offered', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    withT3Code()
    await start('socket', BOTH, manyHeld)
    backend()
    const clicks = Array.from({ length: 24 }, (_, n) => click(n, { harness: 'claude-code', id: seventy[46 + n]! }))
    names(...clicks)
    await until(() => heldAsked().filter((id) => id >= seventy[46]!).length === 20)
    const asked = new Set<string>()
    for (let i = 0; i < 4; i++) {
      for (const id of heldAsked()) asked.add(id)
      backend(...clicks)
      await pass()
    }
    expect([...asked].sort()).toEqual(expect.arrayContaining(seventy.slice(46)))
  }, 60_000)

  test('a second click made within a second after the first was handed over is asked for at once as well', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    withT3Code()
    // Two hundred, so that its own turn does not come within the seconds this takes
    const many = Array.from({ length: 200 }, (_, n) => `conversation-${String(n).padStart(3, '0')}`)
    const last = { harness: 'claude-code', id: many[199]! }
    await start('socket', BOTH, noted(Object.fromEntries(many.map((id) => [`claude-code:${id}`, `t3-${id}`]))))
    backend()
    // One change of the database reaches both that are watched at once, the names first, as Convex's client calls them in the order they were asked in
    const change = (...waiting: ReturnType<typeof click>[]) => {
      const inbox = stand.watching.get('delivery:inboxPage')!
      const then = heldAsked()
      names(...waiting)
      inbox(waiting.filter((c) => then.includes(c.session!.id)))
    }
    const settle = async (...waiting: ReturnType<typeof click>[]) => {
      await pause(50)
      stand.watching.get('delivery:inboxPage')!(waiting.filter((c) => heldAsked().includes(c.session!.id)))
    }
    const one = click(1, last)
    change(one)
    await until(() => heldAsked().includes(last.id))
    await settle(one)
    for (let i = 0; i < 10 && !stand.t3.sent.length; i++) {
      await pass()
      if (!stand.t3.sent.length) await settle(one)
    }
    expect(stand.t3.sent.length).toBe(1)
    change()
    await pause(100)
    const two = { ...click(2, last), at: Date.now() + 5 }
    change(two)
    await settle(two)
    // Within three seconds, where its turn comes in five and with four hundred in forty-five
    for (let i = 0; i < 3; i++) {
      await pass()
      await settle(two)
    }
    expect(heldAsked()).toContain(last.id)
    expect(stand.t3.sent.length).toBe(2)
  }, 60_000)

  test('one named keeps its place until the very click it was named for is offered, whatever the inbox says before that: nothing yet, or what it knew from before', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    withT3Code()
    const many = Array.from({ length: 200 }, (_, n) => `conversation-${String(n).padStart(3, '0')}`)
    await start('socket', BOTH, noted(Object.fromEntries(many.map((id) => [`claude-code:${id}`, `t3-${id}`]))))
    backend()
    // Two changes at once, on a line so slow that nothing is heard of the clicks themselves for three seconds
    const clicks = [click(1, { harness: 'claude-code', id: many[198]! }), click(2, { harness: 'claude-code', id: many[199]! })]
    names(clicks[0]!)
    names(...clicks)
    await until(() => heldAsked().includes(many[199]!))
    for (let i = 0; i < 3; i++) {
      // An answer from before the clicks, as the client gives out what it had where the same was watched a moment ago
      backend()
      await pass()
      expect(heldAsked()).toEqual(expect.arrayContaining([many[198], many[199]]))
    }
    backend(...clicks)
    for (let i = 0; i < 5 && stand.t3.sent.length < 2; i++) await pass()
    expect(stand.t3.sent.map((s) => s.thread).sort()).toEqual([`t3-${many[198]}`, `t3-${many[199]}`])
  }, 60_000)

  test('one named whose click is never offered gives its place back after the time of a turn, and takes it again only for a newer click', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    withT3Code()
    const many = Array.from({ length: 200 }, (_, n) => `conversation-${String(n).padStart(3, '0')}`)
    await start('socket', BOTH, noted(Object.fromEntries(many.map((id) => [`claude-code:${id}`, `t3-${id}`]))))
    backend()
    const never = click(1, { harness: 'claude-code', id: many[199]! })
    names(never)
    await until(() => heldAsked().includes(many[199]!))
    for (let i = 0; i < 7; i++) {
      backend()
      await pass()
    }
    expect(heldAsked()).not.toContain(many[199])
    names(never)
    await pause(100)
    expect(heldAsked()).not.toContain(many[199])
    names({ ...never, id: 'click-2', at: never.at + 1 })
    await until(() => heldAsked().includes(many[199]!))
  }, 60_000)

  test('those named while T3 Code has ended are tried once each, and all of them go as soon as it is back', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    withT3Code()
    stand.t3.gone = true
    await start('socket', BOTH, manyHeld)
    backend()
    const clicks = Array.from({ length: 8 }, (_, n) => click(n + 1, { harness: 'claude-code', id: seventy[62 + n]! }))
    names(...clicks)
    await until(() => heldAsked().filter((id) => id >= seventy[62]!).length === 8)
    backend(...clicks)
    const wait = async () => {
      await pass()
      backend(...clicks)
    }
    for (let i = 0; i < 12; i++) await wait()
    expect(stand.t3.sent).toEqual([])
    expect(stand.t3.whats).toHaveLength(8)
    stand.t3.gone = false
    stand.t3.tookAt = performance.now()
    for (let i = 0; i < 10 && stand.t3.sent.length < 8; i++) {
      await pass()
      backend(...clicks.filter((c) => !called('delivery:handedOff').includes(c.id)))
    }
    expect(stand.t3.sent.map((s) => s.thread).sort()).toEqual(clicks.map((c) => `t3-${c.session.id}`))
  }, 60_000)

  test('nothing is asked about new clicks where all of them have a place, or where It does not say that it names them', async () => {
    await start('socket', BOTH, noted(Object.fromEntries(seventy.slice(0, 40).map((id) => [`claude-code:${id}`, `t3-${id}`]))))
    expect(heldAsked()).toHaveLength(40)
    expect(stand.watching.has('delivery:waitingIn')).toBe(false)
  })

  test.each(['claude-code', 'codex'])(
    'a %s conversation is neither put into Codex’s queue nor reopened, though Auto-wake is on for it, while T3 Code is not running',
    async (harness) => {
      withT3Code()
      stand.t3.running = false
      const id = harness === 'codex' ? 'thread-1' : CLAUDE
      stand.closed.add('thread-1')
      await start('socket', BOTH, noted({ [`${harness}:${id}`]: 't3-thread-c' }))
      stand.watching.get('machines:me')!({ wanted: BOTH.wanted, wakes: BOTH.wanted.map((h) => ({ harness: h, since: Date.now() - 60_000 })) })
      expect(listened()).toEqual([`${harness}:${id}`])
      backend(click(1, { harness, id }))
      await pause(3000)
      expect(called('delivery:claim')).toEqual([])
      noOtherWay()
      stand.t3.running = true
      await until(() => stand.t3.sent.length === 1, 12_000)
      expect(stand.t3.sent[0]!.thread).toBe('t3-thread-c')
      noOtherWay()
    },
    30_000,
  )
})

describe.skipIf(process.platform === 'win32')('a thread of T3 Code that is switched to another agent app', () => {
  const claude = { harness: 'claude-code', id: 'claude-in-the-thread' }
  const codex = { harness: 'codex', id: 'codex-in-the-thread' }
  /** The person has chosen Claude Code and Codex, and both have It's add-on in them. */
  const BOTH = {
    wanted: ['claude-code', 'codex'],
    found: [
      { id: 'claude-code', version: '1.0.0', addon: 'connected' },
      { id: 'codex', version: '1.0.0', addon: 'connected' },
    ],
  }
  /** What the connector told It carries on as what. */
  const carried = () => stand.calls.filter((c) => c.name === 'artifacts:carryOn').map((c) => c.args)
  /** It answers as the backend does, with how many pages went. */
  const handing = (pages: number) => {
    stand.answer = (name) => (name === 'artifacts:carryOn' ? { moved: pages } : undefined)
  }
  const codexTurn = (busy: boolean, id = codex.id) => local('/session', { method: 'POST', body: { harness: 'codex', session: id, busy } })
  /** Claude Code's add-on asks for its clicks, as it does every second while its program runs. */
  const claudeAsks = (id = claude.id) => local<{ clicks: { id: string }[] }>(`/clicks?harness=claude-code&session=${id}`)
  const click = (session: { harness: string; id: string }) => ({
    id: 'click-1',
    artifact: 'board',
    title: 'Board',
    name: 'approve',
    payload: '{}',
    at: Date.now() - 10_000,
    attended: true,
    session,
  })
  /** The time that passes for the connector, which goes by the system's clock. */
  const realNow = Date.now.bind(Date)
  let ahead = 0
  const later = (ms: number) => {
    ahead += ms
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + ahead)
  }
  afterEach(() => {
    ahead = 0
    vi.restoreAllMocks()
  })

  test('a switch from Claude Code to Codex in one thread hands the Claude conversation’s pages, and what waits here for it, to the Codex conversation', async () => {
    stand.t3.running = true
    const mark = { id: 'mark-1', texts: ['[It] The page "Board" (board) sent this just after someone used it: approve [action click-0]'], at: Date.now() }
    await start('socket', BOTH, (folder) =>
      writeFileSync(
        path.join(folder, 'delivery-recovery.json'),
        JSON.stringify({ version: 1, waiters: [], marks: [[`claude-code:${claude.id}`, [mark]]], accepted: [], returning: [] }),
      ),
    )
    handing(1)
    stand.t3.runs.set('t3-thread', { now: codex, before: [claude] })
    // The Codex conversation's first hook, as the first turn after the switch begins
    expect(await codexTurn(true)).toEqual({ ok: true })
    await until(() => carried().length === 1)
    expect(carried()).toEqual([{ from: claude, to: codex }])
    await until(() => said.some((line) => line.includes('carries on as a codex conversation')))
    // What a mark put into the thread for the Claude conversation stands for is handed to the Codex conversation's hook
    expect((await local<{ texts: string[] }>('/marked', { method: 'POST', body: { harness: 'codex', session: codex.id } }))?.texts).toEqual(mark.texts)
    // The click that waited on the page is offered for the Codex conversation from then on, and the running turn's next hook is handed it
    stand.watching.get('delivery:inboxPage')!([click(codex)])
    await until(() => stand.calls.some((c) => c.name === 'delivery:claim'))
    expect((await local<{ clicks: { id: string }[] }>(`/clicks?harness=codex&session=${codex.id}`))?.clicks.map((c) => c.id)).toEqual(['click-1'])
    // Heard from again, nothing more is asked of T3 Code for a minute, and nothing more is told to It
    await codexTurn(false)
    await settled()
    expect([stand.t3.looked.length, carried().length]).toEqual([1, 1])
  })

  test('a conversation that is in use keeps its pages until it is quiet, and switched back and forth the pages follow the thread', async () => {
    stand.t3.running = true
    await start('socket', BOTH)
    handing(2)
    // Claude Code's program is still running when the Codex conversation is first heard from
    await claudeAsks()
    stand.t3.runs.set('t3-thread', { now: codex, before: [claude] })
    await codexTurn(true)
    await until(() => stand.t3.looked.some((l) => l.harness === 'codex'))
    await settled()
    expect(carried()).toEqual([])
    // Once it has gone quiet, the next hook of the Codex conversation has its pages handed over
    later(25_000)
    await codexTurn(false)
    await until(() => carried().length === 1)
    expect(carried()).toEqual([{ from: claude, to: codex }])
    // Switched back to Claude Code, the thread runs the first conversation again, and its pages go back to it
    stand.t3.runs.set('t3-thread', { now: claude, before: [codex] })
    later(10_000)
    await claudeAsks()
    await until(() => carried().length === 2)
    expect(carried()[1]).toEqual({ from: codex, to: claude })
    // And switched to Codex once more, they go to Codex once more
    stand.t3.runs.set('t3-thread', { now: codex, before: [claude] })
    later(65_000)
    await codexTurn(true)
    await until(() => carried().length === 3)
    expect(carried()[2]).toEqual({ from: claude, to: codex })
  })

  test('switched from Codex to Claude Code and back to the same Codex conversation within a minute, a short returning turn takes the pages back', async () => {
    stand.t3.running = true
    await start('socket', BOTH)
    handing(1)
    stand.t3.runs.set('t3-thread', { now: codex, before: [claude] })
    await codexTurn(true)
    await until(() => carried().length === 1)
    await codexTurn(false)
    // Switched to Claude Code a few seconds after that turn: the pages go to the Claude conversation
    stand.t3.runs.set('t3-thread', { now: claude, before: [codex] })
    later(10_000)
    await claudeAsks()
    await until(() => carried().length === 2)
    expect(carried()[1]).toEqual({ from: codex, to: claude })
    // And back to the same Codex conversation, well within a minute of its last look, for one short turn
    stand.t3.runs.set('t3-thread', { now: codex, before: [claude] })
    later(10_000)
    await codexTurn(true)
    await codexTurn(false)
    await until(() => carried().length === 3)
    expect(carried()[2]).toEqual({ from: claude, to: codex })
  })

  test('where the first look cannot see the new conversation yet and nothing more is heard from it, its pages go when the connector looks again by itself', async () => {
    stand.t3.running = true
    standIn(true)
    await start('socket', BOTH)
    handing(1)
    // T3 Code has switched the thread to Codex, and has not yet been told the Codex conversation's id
    stand.t3.runs.set('t3-thread', { now: { harness: 'codex', id: 'not-told-yet' }, before: [claude] })
    expect(await codexTurn(true)).toEqual({ ok: true })
    await until(() => stand.t3.looked.length === 1)
    await settled()
    // The turn is over before the next look is due, and its last hook is the last thing heard
    await codexTurn(false)
    await settled()
    expect([stand.t3.looked.length, carried()]).toEqual([1, []])
    stand.t3.runs.set('t3-thread', { now: codex, before: [claude] })
    vi.advanceTimersByTime(20_000)
    await until(() => carried().length === 1)
    expect(carried()).toEqual([{ from: claude, to: codex }])
    expect(stand.t3.looked).toHaveLength(2)
    // Followed, the conversation is not looked for again until it is heard from
    vi.advanceTimersByTime(70_000)
    await settled()
    expect(stand.t3.looked).toHaveLength(2)
  })

  test('an earlier conversation still in use when the new one is first heard from hands its pages over at the look the connector has again by itself', async () => {
    stand.t3.running = true
    standIn(true)
    await start('socket', BOTH)
    handing(1)
    await claudeAsks()
    stand.t3.runs.set('t3-thread', { now: codex, before: [claude] })
    await codexTurn(true)
    await until(() => stand.t3.looked.some((l) => l.harness === 'codex'))
    await settled()
    expect(carried()).toEqual([])
    // Claude Code's program has gone and asks no more, and nothing is heard from Codex either
    later(25_000)
    vi.advanceTimersByTime(20_000)
    await until(() => carried().length === 1)
    expect(carried()).toEqual([{ from: claude, to: codex }])
  })

  test('a conversation in no thread is looked for again by the connector itself three times at most, and not at all once the connector has stopped', async () => {
    stand.t3.running = true
    standIn(true)
    await start('socket', BOTH)
    await codexTurn(true, 'in-no-thread')
    await until(() => stand.t3.looked.length === 1)
    await settled()
    for (let i = 0; i < 6; i++) {
      vi.advanceTimersByTime(20_000)
      await settled()
    }
    expect(stand.t3.looked).toHaveLength(4)
    // Another is to be looked for again when the connector stops: it is not
    await codexTurn(true, 'another-in-no-thread')
    await until(() => stand.t3.looked.length === 5)
    await settled()
    await stop!()
    stop = null
    vi.advanceTimersByTime(60_000)
    await settled()
    expect(stand.t3.looked).toHaveLength(5)
  })

  test('a conversation of another thread, in the same folder or not, is handed nothing, and nor is one the thread no longer runs', async () => {
    stand.t3.running = true
    await start('socket', BOTH)
    handing(1)
    const neighbour = { harness: 'codex', id: 'codex-next-door' }
    const neighboursClaude = { harness: 'claude-code', id: 'claude-next-door' }
    stand.t3.runs.set('t3-thread', { now: codex, before: [claude] })
    stand.t3.runs.set('t3-next-door', { now: neighbour, before: [neighboursClaude] })
    await codexTurn(true, neighbour.id)
    await until(() => carried().length === 1)
    expect(carried()).toEqual([{ from: neighboursClaude, to: neighbour }])
    // The Claude conversation the first thread ran before, heard from again outside T3 Code, runs in no thread: nothing goes to it
    await claudeAsks()
    await until(() => stand.t3.looked.some((l) => l.harness === 'claude-code'))
    await settled()
    expect(carried()).toEqual([{ from: neighboursClaude, to: neighbour }])
    // Asked by every id It knows the conversation by, and of no thread in particular
    expect(stand.t3.looked).toEqual([
      { harness: 'codex', ids: [neighbour.id] },
      { harness: 'claude-code', ids: [claude.id] },
    ])
    // A click for the conversation, while no turn of it runs, goes to the thread found for it, with no search for one
    await codexTurn(false, neighbour.id)
    stand.watching.get('delivery:inboxPage')!([click(neighbour)])
    await until(() => stand.t3.sent.length === 1)
    expect([stand.t3.sent[0]!.thread, stand.t3.asked]).toEqual(['t3-next-door', []])
  })

  test('a search for a conversation’s thread that is under way when the thread is found to run the conversation ends there, and the click goes to that thread', async () => {
    stand.t3.running = true
    stand.t3.slow = true
    await start('socket', BOTH)
    handing(0)
    // A click for a Codex conversation that has not been heard from begins a search for its thread
    stand.watching.get('delivery:inboxPage')!([click(codex)])
    await until(() => stand.t3.asked.length === 1)
    // Its hook is heard from before the search says anything, and T3 Code says which thread runs it
    stand.t3.runs.set('t3-thread', { now: codex, before: [] })
    await codexTurn(false)
    await until(() => stand.t3.looked.length === 1)
    // The click goes to that thread without waiting for the search
    await until(() => stand.t3.sent.length === 1)
    expect(stand.t3.sent[0]!.thread).toBe('t3-thread')
    // What the search says in the end counts for nothing, and no other search begins
    stand.t3.asked[0]!.answer({ status: 'limited' })
    await settled()
    stand.watching.get('delivery:inboxPage')!([{ ...click(codex), id: 'click-2' }])
    await until(() => stand.t3.sent.length === 2)
    expect(stand.t3.sent[1]!.thread).toBe('t3-thread')
    expect(stand.t3.asked).toHaveLength(1)
    expect(stand.codex).toEqual([])
  })

  test('where T3 Code is not running nothing is asked of it and nothing changes hands, and a click on a page that went goes where the page went', async () => {
    await start('socket', BOTH)
    handing(1)
    stand.t3.runs.set('t3-thread', { now: codex, before: [claude] })
    await codexTurn(true)
    await codexTurn(false)
    await claudeAsks()
    await settled()
    expect([stand.t3.looked, carried()]).toEqual([[], []])
    // The pages handed over while T3 Code was running are the Codex conversation's still: a click
    // on one goes to Codex, here through its own queue, since some Codex has the conversation open
    stand.watching.get('delivery:inboxPage')!([click(codex)])
    await until(() => stand.codex.length === 1)
    expect(stand.codex[0]!.args).toContain(`--thread=${codex.id}`)
    expect(carried()).toEqual([])
  })
})

describe.skipIf(process.platform === 'win32')('whether a conversation that was handed a click is at work, as It is told', () => {
  const CLAUDE = { harness: 'claude-code', id: 'conversation-1' }
  const APPS = { wanted: ['claude-code', 'codex', 'pi'], found: [...CONNECTED, { id: 'claude-code', version: '2.1.300', addon: 'connected' }] }
  const click = (n: number, session = CLAUDE, ago = 1000) => ({
    id: `click-${n}`,
    artifact: 'plan',
    title: 'A page',
    name: 'approve',
    payload: '{}',
    at: Date.now() - ago,
    attended: true,
    session,
  })
  const offered = (...clicks: ReturnType<typeof click>[]) => stand.watching.get('delivery:inboxPage')!(clicks)
  /** What It was told of turns, in the order it was told. */
  const told = () => stand.calls.filter((c) => c.name === 'turns:say').map((c) => c.args)
  /** Claude Code's add-on asks for its conversation's clicks, saying whether a turn is running where it says so at all. */
  const asks = (turn?: boolean, id = CLAUDE.id) =>
    local<{ clicks: { id: string }[] }>(`/clicks?harness=claude-code&session=${id}`, { method: 'POST', body: turn === undefined ? {} : { turn } })
  /** A click is offered to a conversation of Claude Code that is listening, given to its add-on, and reported as handed over. */
  const handed = async (n: number, receipt: Record<string, unknown>, turn?: boolean) => {
    offered(click(n))
    await until(async () => ((await asks(turn))?.clicks ?? []).some((c) => c.id === `click-${n}`))
    expect(await local('/ack', { method: 'POST', body: { ids: [`click-${n}`], ...receipt } })).toEqual({ ok: true, acked: 1 })
  }
  const RUNNING = { for: CLAUDE, running: true }
  const ENDED = { for: CLAUDE, running: false }

  test('a connector that starts says that none of this machine’s turns is known any more, and tells of every turn a conversation is heard to run, though it was handed nothing', async () => {
    standIn()
    await start('socket', APPS)
    await pass()
    expect(told()).toEqual([{}])
    // Its turns come and go, as Claude Code's add-on says with everything it asks, and Codex's hooks say
    for (const turn of [false, true, true, false, true, false]) {
      await asks(turn)
      await pass()
    }
    const codex = { harness: 'codex', id: 'thread-1' }
    for (const busy of [true, false, true]) {
      await local('/session', { method: 'POST', body: { harness: 'codex', session: 'thread-1', busy } })
      await pass()
    }
    await pass(2)
    expect(told()).toEqual([{}, RUNNING, ENDED, RUNNING, ENDED, { for: codex, running: true }, { for: codex, running: false }, { for: codex, running: true }])
  })

  test('a conversation heard to run a turn that was handed nothing is told under its own id and the ids it had before it was cleared, and what was told is taken back when its add-on goes quiet', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    try {
      await start('socket', APPS)
      await asks(false, 'before-0')
      await local('/session', { method: 'POST', body: { harness: 'claude-code', session: 'before-1', was: 'before-0' } })
      await local('/session', { method: 'POST', body: { harness: 'claude-code', session: 'before-2', was: 'before-1' } })
      await local('/session', { method: 'POST', body: { harness: 'claude-code', session: CLAUDE.id, was: 'before-2' } })
      await asks(true)
      await pass(3)
      const before = (id: string) => ({ harness: 'claude-code', id })
      // The two latest of its earlier ids, and not the first, which is told of no more
      expect(told().slice(1)).toEqual([RUNNING, { for: before('before-2'), running: true }, { for: before('before-1'), running: true }])
      // Claude Code is closed in the middle of the turn: nothing more is said, and once that has gone on for a while It is told that the turn is not known any more
      vi.setSystemTime(Date.now() + 12_000)
      await pass(2)
      expect(told().length).toBe(4)
      vi.setSystemTime(Date.now() + 10_000)
      await pass(2)
      expect(told().slice(4)).toEqual([{ for: CLAUDE }, { for: before('before-2') }, { for: before('before-1') }])
    } finally {
      vi.useRealTimers()
    }
  })

  test('no more conversations are told of than are listened for, so that It has room for every turn said to be running', async () => {
    standIn()
    await start('socket', APPS)
    for (let n = 0; n < LISTENING_MOST + 5; n++) await asks(true, `many-${n}`)
    await pass(3)
    const running = told().filter((said) => said.running === true)
    expect(running.length).toBe(LISTENING_MOST)
    // A click handed to one more conversation then has nothing more told: it is delivered all the same
    offered(click(1, { harness: 'claude-code', id: 'one-more' }))
    await until(async () => ((await asks(true, 'one-more'))?.clicks ?? []).some((c) => c.id === 'click-1'))
    expect(await local('/ack', { method: 'POST', body: { ids: ['click-1'], woke: false, turn: true } })).toEqual({ ok: true, acked: 1 })
    await pass(3)
    expect(told().filter((said) => said.running === true).length).toBe(LISTENING_MOST)
    expect(stand.calls.filter((c) => c.name === 'delivery:handedOff').map((c) => c.args.id)).toContain('click-1')
  })

  test('no more ids are told of in all than It keeps records for, however the conversations came to be watched', async () => {
    standIn()
    await start('socket', APPS)
    // Thirty-nine conversations, each heard under its own id and two it had before it was cleared, and then a fortieth: 120 ids, well within the room
    for (let n = 0; n < 40; n++) {
      await asks(false, `a-${n}`)
      await local('/session', { method: 'POST', body: { harness: 'claude-code', session: `b-${n}`, was: `a-${n}` } })
      await local('/session', { method: 'POST', body: { harness: 'claude-code', session: `c-${n}`, was: `b-${n}` } })
      await asks(true, `c-${n}`)
    }
    await pass(3)
    expect(told().filter((said) => said.running === true).length).toBe(120)
    // Clicks handed to each of them for pages made under ids it had before, two more each: 200 in all, which is all the room there is
    let n = 0
    for (let k = 0; k < 40; k++)
      for (const old of [`old-${k}-1`, `old-${k}-2`]) {
        await local('/session', { method: 'POST', body: { harness: 'claude-code', session: `c-${k}`, was: old } })
        offered(click(++n, { harness: 'claude-code', id: old }))
        await until(async () => ((await asks(true, `c-${k}`))?.clicks ?? []).some((c) => c.id === `click-${n}`))
        await local('/ack', { method: 'POST', body: { ids: [`click-${n}`], woke: false, turn: true } })
      }
    await pass(3)
    const running = () =>
      new Set(
        told()
          .filter((said) => said.running === true)
          .map((said) => said.for.id),
      )
    expect(running().size).toBe(200)
    // Two of them come to be one, as a conversation heard under another's id is: thirty-nine watches, with all 200 ids still told
    await local('/session', { method: 'POST', body: { harness: 'claude-code', session: 'c-1', was: 'c-0' } })
    await pass(2)
    // A forty-first conversation begins a turn: there is no room left for it, and nothing it would take is pushed out
    await asks(true, 'fresh')
    await pass(3)
    expect([running().size, running().has('fresh')]).toEqual([200, false])
  }, 60_000)

  test('a turn It was told of with no answer coming back, which may have been taken, is taken back when it ends though no retry got through', async () => {
    standIn()
    await start('socket', APPS)
    // It takes what it is told and its answer is lost on the way back
    let lose = true
    stand.answer = (name, args) => (name === 'turns:say' && args.running === true && lose ? Promise.reject(new Error('the connection dropped')) : undefined)
    await asks(true)
    await until(() => told().some((said) => said.running === true))
    lose = false
    // The turn ends before the next pass could tell it again
    await asks(false)
    await pass(2)
    expect(
      told()
        .filter((said) => said.for?.id === CLAUDE.id)
        .at(-1),
    ).toEqual(ENDED)
  })

  test('a turn that ended is told before turns that began, where It could not be told of either at once', async () => {
    standIn()
    await start('socket', APPS)
    const other = { harness: 'claude-code', id: 'conversation-2' }
    // It takes nothing of the other conversation for a while, as when a machine has told it of too much at once, and then nothing at all
    let refusing: 'other' | 'all' | null = 'other'
    stand.answer = (name, args) =>
      name === 'turns:say' && (refusing === 'all' || (refusing === 'other' && args.for?.id === other.id))
        ? Promise.reject(new Error('rate_limited'))
        : undefined
    await asks(true, other.id)
    await pass()
    await asks(true)
    await until(() => told().some((said) => said.for?.id === CLAUDE.id && said.running === true))
    refusing = 'all'
    await asks(false)
    await pass()
    const from = stand.calls.length
    refusing = null
    await pass(2)
    const after = stand.calls
      .slice(from)
      .filter((c) => c.name === 'turns:say')
      .map((c) => c.args)
    expect(after).toEqual([ENDED, { for: other, running: true }])
  })

  test('a Codex turn the person interrupted, whose Codex stays open, is told as ended though no hook says so', async () => {
    standIn()
    await start('socket', APPS)
    const codex = { harness: 'codex', id: 'thread-1' }
    // Some Codex holds the conversation, as its terminal does while it is open, and its hook says a turn began
    await local('/session', { method: 'POST', body: { harness: 'codex', session: 'thread-1', busy: true, begins: true } })
    await until(() => told().length === 2)
    expect(told()[1]).toEqual({ for: codex, running: true })
    await pass(2)
    expect(told().length).toBe(2)
    // The person presses Escape: Codex writes that the turn was aborted, and runs no hook
    await new Promise((r) => setTimeout(r, 30))
    codexKept(1, 'task_started', 'turn_aborted')
    await pass(3)
    expect(told()[2]).toEqual({ for: codex, running: false })
    // A hook of the turn that was interrupted runs after all, as one after a command can, a moment after Codex wrote of the interruption: it begins no turn
    await new Promise((r) => setTimeout(r, 30))
    await local('/clicks?harness=codex&session=thread-1', { method: 'POST', body: { harness: 'codex', session: 'thread-1', busy: true } })
    await pass(3)
    expect(told().length).toBe(3)
    // The person's next message begins one, before Codex has written of it
    await new Promise((r) => setTimeout(r, 30))
    await local('/session', { method: 'POST', body: { harness: 'codex', session: 'thread-1', busy: true, begins: true } })
    await until(() => told().length === 4)
    expect(told()[3]).toEqual({ for: codex, running: true })
  })

  test('a click that starts a turn has It told that the turn is running, and that it ended only when it has, after which the conversation is watched no more', async () => {
    standIn()
    await start('socket', APPS)
    await asks(false)
    // Taken as a prompt: the add-on says with its receipt that the conversation is at work
    await handed(1, { woke: true, turn: true }, false)
    await until(() => told().length === 2)
    expect(told()).toEqual([{}, RUNNING])
    // It goes on working, and nothing more is told for as long as it does
    for (let n = 0; n < 5; n++) {
      await asks(true)
      await pass()
    }
    expect(told()).toEqual([{}, RUNNING])
    await asks(false)
    await until(() => told().length === 3)
    expect(told()).toEqual([{}, RUNNING, ENDED])
    // The hand-over was confirmed to It before the turn's end was told
    const order = stand.calls.map((c) => (c.name === 'delivery:handedOff' ? 'handed' : c.name === 'turns:say' && c.args.running === false ? 'ended' : ''))
    expect(order.indexOf('handed')).toBeGreaterThan(-1)
    expect(order.indexOf('handed')).toBeLessThan(order.indexOf('ended'))
    // A turn the person begins themselves afterwards is told as well: the page shows every turn of its conversation
    for (const turn of [true, true, false]) {
      await asks(turn)
      await pass()
    }
    expect(told()).toEqual([{}, RUNNING, ENDED, RUNNING, ENDED])
  })

  test('a click that joins a running turn has that turn told as running, and one handed over before the turn is seen to begin has it told once it does', async () => {
    standIn()
    await start('socket', APPS)
    await asks(true)
    await handed(1, { woke: false, turn: true }, true)
    await until(() => told().length === 2)
    await asks(false)
    await until(() => told().length === 3)
    expect(told()).toEqual([{}, RUNNING, ENDED])
    // An add-on that says the turn is running only once it has begun: nothing is told until it says so, and the conversation is watched meanwhile
    await handed(2, { woke: true }, false)
    await pass(2)
    await asks(false)
    await pass()
    expect(told().length).toBe(3)
    await asks(true)
    await until(() => told().length === 4)
    await asks(false)
    await until(() => told().length === 5)
    expect(told().slice(3)).toEqual([RUNNING, ENDED])
  })

  test('that a turn ended is not told while the hand-over to its conversation has yet to be confirmed to It', async () => {
    standIn()
    await start('socket', APPS)
    await asks(false)
    // It cannot be told that the click was handed over, and is asked again with every pass
    let refuse = true
    stand.answer = (name) => (name === 'delivery:handedOff' && refuse ? Promise.reject(new Error('no answer')) : undefined)
    await handed(1, { woke: true, turn: true }, false)
    await until(() => told().length === 2)
    // The turn is over long before It hears of the hand-over
    await asks(false)
    await pass(3)
    expect(told()).toEqual([{}, RUNNING])
    expect(stand.calls.filter((c) => c.name === 'delivery:handedOff').length).toBeGreaterThan(1)
    refuse = false
    await pass(2)
    await until(() => told().length === 3)
    expect(told()).toEqual([{}, RUNNING, ENDED])
    const last = stand.calls.map((c) => c.name)
    expect(last.lastIndexOf('delivery:handedOff')).toBeLessThan(last.lastIndexOf('turns:say'))
  })

  test('nothing is told before It has heard that none of this machine’s turns is known, and what It could not be told is told with a later pass', async () => {
    standIn()
    let refusals = 2
    stand.answer = (name) => (name === 'turns:say' && refusals-- > 0 ? Promise.reject(new Error('no answer')) : undefined)
    await start('socket', APPS)
    await asks(false)
    await handed(1, { woke: true, turn: true }, false)
    await pass(3)
    await until(() => told().length === 4)
    expect(told()).toEqual([{}, {}, {}, RUNNING])
    expect(said.filter((line) => line.includes('turn'))).toEqual(['could not tell It how a conversation’s turn stands (Error); trying again'])
  })

  test('an add-on that stops saying whether a turn is running, in the middle of one, has what It was told taken back', async () => {
    await start('socket', APPS)
    await asks(false)
    await handed(1, { woke: true, turn: true }, false)
    await until(() => told().length === 2)
    // Claude Code is closed in the middle of the turn, or its machine sleeps: nothing more is said
    const began = Date.now()
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(began + 15_000)
      await pause(1500)
      expect(told()).toEqual([{}, RUNNING])
      vi.setSystemTime(began + 25_000)
      await until(() => told().length === 3)
      // Neither running nor ended: not known any more
      expect(told()).toEqual([{}, RUNNING, { for: CLAUDE }])
      // And an add-on that speaks again later, in a turn, has that turn told afresh
      await asks(true)
      await until(() => told().length === 4)
      expect(told()[3]).toEqual(RUNNING)
    } finally {
      vi.useRealTimers()
    }
  }, 30_000)

  test('a conversation whose add-on says nothing of turns is told of in no way, though it was handed a click', async () => {
    standIn()
    await start('socket', APPS)
    // Claude Code's add-on from before it said so, and an app whose add-on never says when it is busy
    await asks()
    await handed(1, { woke: true })
    expect(await local('/session', { method: 'POST', body: { harness: 'pi', session: 'conversation-9' } })).toEqual({ ok: true })
    offered(click(2, { harness: 'pi', id: 'conversation-9' }))
    await until(async () => ((await local<{ clicks: { id: string }[] }>('/clicks?harness=pi&session=conversation-9'))?.clicks ?? []).length === 1)
    expect(await local('/ack', { method: 'POST', body: { ids: ['click-2'], woke: true } })).toEqual({ ok: true, acked: 1 })
    await pass(3)
    expect(
      stand.calls
        .filter((c) => c.name === 'delivery:handedOff')
        .map((c) => c.args.id)
        .sort(),
    ).toEqual(['click-1', 'click-2'])
    expect(told()).toEqual([{}])
  })

  test('a Codex conversation is known by what its hooks say: a click its turn takes with a hook is that turn’s, and the turn’s end is told when its last hook says so', async () => {
    standIn()
    await start('socket', APPS)
    const codex = { harness: 'codex', id: 'thread-1' }
    const hook = (pathname: string, busy: boolean) =>
      local<{ clicks?: { id: string }[] }>(pathname, { method: 'POST', body: { harness: 'codex', session: 'thread-1', busy } })
    // A turn is running, and a click made a moment ago is kept for its next hook
    await hook('/session', true)
    offered(click(1, codex))
    await until(async () => ((await hook('/clicks?harness=codex&session=thread-1', true))?.clicks ?? []).length === 1)
    expect(await local('/ack', { method: 'POST', body: { ids: ['click-1'], woke: false } })).toEqual({ ok: true, acked: 1 })
    await until(() => told().length === 2)
    await hook('/clicks?harness=codex&session=thread-1', true)
    await pass()
    expect(told()).toEqual([{}, { for: codex, running: true }])
    // Its Stop hook hands nothing more over, and says the turn is done
    await hook('/session', false)
    await until(() => told().length === 3)
    expect(told()[2]).toEqual({ for: codex, running: false })
  })

  test('a click that Codex’s queue takes behind a running turn is watched through that turn and into its own, which begins when that one is done', async () => {
    standIn()
    await start('socket', APPS)
    const codex = { harness: 'codex', id: 'thread-1' }
    const busy = (on: boolean) => local('/session', { method: 'POST', body: { harness: 'codex', session: 'thread-1', busy: on } })
    await busy(true)
    await busy(false)
    await pass(2)
    // That turn was told from its beginning to its end, as every turn is
    expect(told()).toEqual([{}, { for: codex, running: true }, { for: codex, running: false }])
    const at = told().length
    // Put into Codex's own queue while the conversation is not working, and a turn of the person's own begins before
    // Codex has taken it: the queue holds it until that turn is done
    offered(click(1, codex))
    await until(() => stand.codex.length === 1)
    await busy(true)
    stand.codex[0]!.end()
    await until(() => told().length === at + 1)
    expect(told().slice(at)).toEqual([{ for: codex, running: true }])
    // The turn it stood behind ends, and its own begins at once: nothing says that the agent finished in between
    await busy(false)
    await busy(true)
    await pass(2)
    expect(told().slice(at)).toEqual([{ for: codex, running: true }])
    await busy(false)
    await until(() => told().length === at + 2)
    expect(told()[at + 1]).toEqual({ for: codex, running: false })
    // And a turn after that is told as one of its own
    await busy(true)
    await pass()
    await busy(false)
    await pass(2)
    expect(told().slice(at + 2)).toEqual([
      { for: codex, running: true },
      { for: codex, running: false },
    ])
  })

  test('a click that Codex’s queue took behind a turn, whose own turn has not begun a pass after that turn ended, is no longer said to be at work, and is said to be again once it begins', async () => {
    standIn()
    await start('socket', APPS)
    const codex = { harness: 'codex', id: 'thread-1' }
    const busy = (on: boolean) => local('/session', { method: 'POST', body: { harness: 'codex', session: 'thread-1', busy: on } })
    await busy(true)
    await busy(false)
    await pass(2)
    const at = told().length
    offered(click(1, codex))
    await until(() => stand.codex.length === 1)
    await busy(true)
    stand.codex[0]!.end()
    await until(() => told().length === at + 1)
    // The turn it stood behind ends, and Codex does not begin the next: what It was told is taken back, and nothing says the turn of the click ended
    await busy(false)
    await pass(2)
    expect(told().length).toBe(at + 2)
    expect(told()[at + 1]).toEqual({ for: codex })
    // Its own turn begins after all, and is told from its beginning to its end
    await busy(true)
    await until(() => told().length === at + 3)
    await busy(false)
    await until(() => told().length === at + 4)
    expect(told().slice(at + 2)).toEqual([
      { for: codex, running: true },
      { for: codex, running: false },
    ])
  })

  test('a Codex turn that runs no hook for a long while is not said to have ended: what It was told of it is taken back as no longer known', async () => {
    await start('socket', APPS)
    const codex = { harness: 'codex', id: 'thread-1' }
    const hook = (pathname: string, busy: boolean) =>
      local<{ clicks?: { id: string }[] }>(pathname, { method: 'POST', body: { harness: 'codex', session: 'thread-1', busy } })
    await hook('/session', true)
    offered(click(1, codex))
    await until(async () => ((await hook('/clicks?harness=codex&session=thread-1', true))?.clicks ?? []).length === 1)
    expect(await local('/ack', { method: 'POST', body: { ids: ['click-1'], woke: false } })).toEqual({ ok: true, acked: 1 })
    await until(() => told().length === 2)
    // One command of the turn runs for longer than a turn is taken to be running for with no hook
    const began = Date.now()
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(began + 31 * 60_000)
      await until(() => told().length === 3)
      expect(told()[2]).toEqual({ for: codex })
      expect(told().some((said) => said.running === false)).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  }, 30_000)

  test('a turn that began and ended before its receipt came is told to It as ended, once the hand-over is confirmed, though It was never told that it ran', async () => {
    standIn()
    await start('socket', APPS)
    await asks(false)
    await handed(1, { woke: true, turn: false, turnOver: true }, false)
    await until(() => told().length === 2)
    expect(told()).toEqual([{}, { ...ENDED, untold: true }])
    const order = stand.calls.map((c) => (c.name === 'delivery:handedOff' ? 'handed' : c.name === 'turns:say' && c.args.running === false ? 'ended' : ''))
    expect(order.indexOf('handed')).toBeGreaterThan(-1)
    expect(order.indexOf('handed')).toBeLessThan(order.indexOf('ended'))
    // And a later turn is told as one of its own, and nothing of the click's is told again
    for (const turn of [true, false]) {
      await asks(turn)
      await pass()
    }
    expect(told().slice(2)).toEqual([RUNNING, ENDED])
  })

  test('a newer short turn in the same conversation is reported after an older ending awaiting its reply', async () => {
    standIn()
    await start('socket', APPS)
    await asks(false)
    let release!: () => void
    let entered!: () => void
    const waiting = new Promise<void>((done) => (entered = done))
    const reply = new Promise<null>((done) => (release = () => done(null)))
    let endings = 0
    stand.answer = (name, args) => {
      if (name !== 'turns:say' || args.running !== false) return undefined
      if (++endings !== 1) return undefined
      entered()
      return reply
    }
    await handed(1, { woke: true, turn: false, turnOver: true }, false)
    await waiting
    // The first ending cannot finish until this second short turn has been handed over.
    await handed(2, { woke: true, turn: false, turnOver: true }, false)
    await settled()
    expect(endings).toBe(1)
    release()
    await settled()
    await pass()
    expect(told()).toEqual([{}, { ...ENDED, untold: true }, { ...ENDED, untold: true }])
    // A later turn with no click is told as a turn of its own, from its beginning to its end: the watch had ended cleanly
    await asks(true)
    await pass()
    await asks(false)
    await pass()
    expect(endings).toBe(3)
    expect(told().slice(3)).toEqual([RUNNING, ENDED])
  })

  test('a conversation that carries on under another id after /clear is watched under the new one, and its turn’s end is told under the id its page knows', async () => {
    standIn()
    await start('socket', APPS)
    await asks(false)
    await handed(1, { woke: true, turn: true }, false)
    await until(() => told().length === 2)
    expect(told()[1]).toEqual(RUNNING)
    // /clear: the add-on says the id it carries on under, and says everything after that under it
    expect(await local('/session', { method: 'POST', body: { harness: 'claude-code', session: 'sess-after-clear', was: CLAUDE.id } })).toMatchObject({
      ok: true,
    })
    for (let n = 0; n < 3; n++) {
      await asks(true, 'sess-after-clear')
      await pass()
    }
    expect(told().length).toBe(2)
    await asks(false, 'sess-after-clear')
    await until(() => told().length === 3)
    expect(told()[2]).toEqual(ENDED)
  })

  test('a conversation that comes to be heard under the id of another that is watched, while It is being told that it runs, has its ending told as well as the other’s', async () => {
    standIn()
    await start('socket', APPS)
    const other = { harness: 'claude-code', id: 'conversation-2' }
    await asks(false)
    await asks(false, other.id)
    // The other conversation is at work on a click of its own, and It has been told so
    offered(click(2, other))
    await until(async () => ((await asks(true, other.id))?.clicks ?? []).some((c) => c.id === 'click-2'))
    expect(await local('/ack', { method: 'POST', body: { ids: ['click-2'], woke: false, turn: true } })).toEqual({ ok: true, acked: 1 })
    await until(() => told().length === 2)
    expect(told()[1]).toEqual({ for: other, running: true })
    // It takes its time to answer that the first conversation runs
    let answer!: () => void
    stand.answer = (name, args) =>
      name === 'turns:say' && args.for?.id === CLAUDE.id && args.running === true ? new Promise<null>((done) => (answer = () => done(null))) : undefined
    await handed(1, { woke: true, turn: true }, false)
    await until(() => told().length === 3)
    expect(told()[2]).toEqual(RUNNING)
    // Meanwhile the first carries on under the other's id, and that conversation's turn ends
    expect(await local('/session', { method: 'POST', body: { harness: 'claude-code', session: other.id, was: CLAUDE.id } })).toMatchObject({ ok: true })
    await asks(false, other.id)
    await pass()
    answer()
    await until(() => told().filter((said) => said.running === false).length === 2)
    expect(
      told()
        .filter((said) => said.running === false)
        .map((said) => said.for.id)
        .sort(),
    ).toEqual([CLAUDE.id, other.id])
  })

  test('a conversation merged into another that is merged into a third, while It is being told that the first runs, has its ending told with theirs', async () => {
    standIn()
    await start('socket', APPS)
    const second = { harness: 'claude-code', id: 'conversation-2' }
    const third = { harness: 'claude-code', id: 'conversation-3' }
    for (const c of [CLAUDE, second, third]) await asks(false, c.id)
    // The second and the third are at work on clicks of their own, and It has been told so
    for (const [n, c] of [
      [2, second],
      [3, third],
    ] as const) {
      offered(click(n, c))
      await until(async () => ((await asks(true, c.id))?.clicks ?? []).some((got) => got.id === `click-${n}`))
      expect(await local('/ack', { method: 'POST', body: { ids: [`click-${n}`], woke: false, turn: true } })).toEqual({ ok: true, acked: 1 })
    }
    await until(() => told().length === 3)
    // It takes its time to answer that the first runs
    let answer!: () => void
    stand.answer = (name, args) =>
      name === 'turns:say' && args.for?.id === CLAUDE.id && args.running === true ? new Promise<null>((done) => (answer = () => done(null))) : undefined
    await handed(1, { woke: true, turn: true }, false)
    await until(() => told().length === 4)
    // Meanwhile the first carries on under the second's id, and that one under the third's, whose turn then ends
    expect(await local('/session', { method: 'POST', body: { harness: 'claude-code', session: second.id, was: CLAUDE.id } })).toMatchObject({ ok: true })
    expect(await local('/session', { method: 'POST', body: { harness: 'claude-code', session: third.id, was: second.id } })).toMatchObject({ ok: true })
    await asks(false, third.id)
    await pass()
    answer()
    await until(() => told().filter((said) => said.running === false).length === 3)
    expect(
      told()
        .filter((said) => said.running === false)
        .map((said) => said.for.id)
        .sort(),
    ).toEqual([CLAUDE.id, second.id, third.id])
  })

  test('a conversation merged into another while It is being told that its short turn ended leaves the other’s own short turn to be told as ended', async () => {
    standIn()
    await start('socket', APPS)
    const other = { harness: 'claude-code', id: 'conversation-2' }
    await asks(false)
    await asks(false, other.id)
    // It takes its time to answer that the first conversation's turn, which was over before its receipt, has ended
    let answer!: () => void
    stand.answer = (name, args) =>
      name === 'turns:say' && args.for?.id === CLAUDE.id && args.running === false ? new Promise<null>((done) => (answer = () => done(null))) : undefined
    await handed(1, { woke: true, turn: false, turnOver: true }, false)
    await until(() => told().some((said) => said.for?.id === CLAUDE.id && said.running === false))
    // The other's turn was over before its receipt as well, and nothing has been told of it yet
    offered(click(2, other))
    await until(async () => ((await asks(false, other.id))?.clicks ?? []).some((got) => got.id === 'click-2'))
    expect(await local('/ack', { method: 'POST', body: { ids: ['click-2'], woke: true, turn: false, turnOver: true } })).toEqual({ ok: true, acked: 1 })
    expect(await local('/session', { method: 'POST', body: { harness: 'claude-code', session: other.id, was: CLAUDE.id } })).toMatchObject({ ok: true })
    await pass()
    answer()
    await until(() => told().some((said) => said.for?.id === other.id && said.running === false))
    expect(told().find((said) => said.for?.id === other.id && said.running === false)).toMatchObject({ untold: true })
  })

  test('a short turn merged into a watch whose ending awaits its reply keeps its own ending to report', async () => {
    standIn()
    await start('socket', APPS)
    const other = { harness: 'claude-code', id: 'conversation-2' }
    await asks(false)
    await asks(false, other.id)
    let release!: () => void
    let entered!: () => void
    const waiting = new Promise<void>((done) => (entered = done))
    const reply = new Promise<null>((done) => (release = () => done(null)))
    let held = false
    stand.answer = (name, args) => {
      if (name !== 'turns:say' || args.for?.id !== CLAUDE.id || args.running !== false || held) return undefined
      held = true
      entered()
      return reply
    }
    await handed(1, { woke: true, turn: false, turnOver: true }, false)
    await waiting
    // The other short turn ends, then merges into the watch whose ending is still in flight.
    offered(click(2, other))
    await until(async () => ((await asks(false, other.id))?.clicks ?? []).some((got) => got.id === 'click-2'))
    expect(await local('/ack', { method: 'POST', body: { ids: ['click-2'], woke: true, turn: false, turnOver: true } })).toEqual({ ok: true, acked: 1 })
    expect(await local('/session', { method: 'POST', body: { harness: 'claude-code', session: CLAUDE.id, was: other.id } })).toMatchObject({ ok: true })
    await pass()
    expect(told()).toEqual([{}, { ...ENDED, untold: true }])
    release()
    await settled()
    await pass()
    expect(told()).toContainEqual({ for: other, running: false, untold: true })
    const reported = told().length
    // Both watches have been let go: a later turn without a click is told as a turn of its own, under both ids its pages know it by, and nothing of the endings is told again
    await asks(true)
    await pass()
    await asks(false)
    await pass()
    expect(told().slice(reported)).toEqual([RUNNING, { for: other, running: true }, ENDED, { for: other, running: false }])
  })

  test.each([false, undefined])('an older or unknown backend gets no new reports, capability %s', async (takes) => {
    standIn()
    stand.takes = takes
    stand.answer = (name) => (['turns:say', 'machines:notLoaded'].includes(name) ? Promise.reject(new Error('Server Error')) : undefined)
    await start('socket', APPS)
    await asks(false)
    await handed(1, { woke: true, turn: true }, false)
    await asks(true)
    await pass(3)
    expect(told()).toEqual([])
    expect(stand.calls.filter((c) => c.name === 'machines:notLoaded')).toEqual([])
    expect(said.filter((line) => line.includes('turn'))).toEqual([])
  })
})

describe('the way a click goes when no add-on is there to take it', () => {
  /** The way, and what was asked to find it, in the order it was asked. */
  const way = (has: { inT3: boolean; codexOpen: boolean; reopens: boolean }) => {
    const asked: string[] = []
    const says = (name: keyof typeof has) => () => {
      asked.push(name)
      return has[name]
    }
    return { way: wayOf({ inT3: says('inT3'), codexOpen: says('codexOpen'), reopens: says('reopens') }), asked }
  }

  test('a conversation held in a thread of T3 Code goes to the thread, also while T3 Code still holds its Codex', () => {
    // Codex's queue would take it, and start the turn inside the Codex that T3 Code holds: the
    // page changed and the thread showed nothing. So Codex is not even asked.
    expect(way({ inT3: true, codexOpen: true, reopens: true })).toEqual({ way: 't3', asked: ['inT3'] })
  })

  test('one that is in no thread of T3 Code and that some Codex has open goes into Codex’s queue', () => {
    expect(way({ inT3: false, codexOpen: true, reopens: true })).toEqual({ way: 'queue', asked: ['inT3', 'codexOpen'] })
  })

  test('one that nothing has open is reopened, where reopening is switched on', () => {
    expect(way({ inT3: false, codexOpen: false, reopens: true })).toEqual({ way: 'reopen', asked: ['inT3', 'codexOpen', 'reopens'] })
  })

  test('and otherwise it goes no way: it waits, in view', () => {
    expect(way({ inT3: false, codexOpen: false, reopens: false }).way).toBeUndefined()
  })
})

describe.skipIf(process.platform !== 'win32')('a closed conversation reopened on Windows, in a job of its own', () => {
  const click = (n: number, harness = 'codex', id = 'thread-1') => ({
    id: `click-${n}`,
    artifact: `page-${n}`,
    title: 'A page',
    name: 'approve',
    payload: '{"plan":"B"}',
    at: Date.now() - 10_000 + n,
    attended: true,
    session: { harness, id },
  })
  const offered = (...clicks: ReturnType<typeof click>[]) => stand.watching.get('delivery:inboxPage')!(clicks)
  const me = (harness: string, runs: unknown[] = []) =>
    stand.watching.get('machines:me')!({ wanted: [harness], wakes: [{ harness, since: Date.now() - 60_000 }], runs })
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }
  /**
   * That the programs of a job that It has just ended are gone. Windows counts a program out of its job
   * once nothing of it runs any more, and answers for its number until it has cleared the rest away: a
   * few milliseconds later, or some tenths of a second where every processor is busy.
   */
  const haveGone = (...of: number[]) => until(() => !of.some(alive), 5_000)
  /**
   * A stand-in for an agent app's script, which Node runs: it keeps what it is given, and then
   * ends at once or works on. Working on, it starts a program of its own apart from it, as a
   * command an agent leaves running is, which only the run's job is there to end. Each file it
   * writes gets its name once it is whole, since it is read as soon as it is there.
   */
  const agent = (folder: string, mode: 'done' | 'wait') => `const fs = require('fs')
const path = require('path')
const folder = ${JSON.stringify(folder)}
const n = fs.readdirSync(folder).filter((name) => name.startsWith('given-')).length
let input = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (piece) => { input += piece })
process.stdin.on('end', () => {
  let left = null
  if (${JSON.stringify(mode)} === 'wait') {
    left = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', detached: true, windowsHide: true })
    left.unref()
  }
  fs.writeFileSync(path.join(folder, 'pids-' + n + '.part'), JSON.stringify({ own: process.pid, left: left && left.pid }))
  fs.renameSync(path.join(folder, 'pids-' + n + '.part'), path.join(folder, 'pids-' + n + '.json'))
  fs.writeFileSync(path.join(folder, 'given-' + n + '.part'), input)
  fs.renameSync(path.join(folder, 'given-' + n + '.part'), path.join(folder, 'given-' + n))
  if (left) setInterval(() => {}, 1000)
  else process.exit(0)
})
`
  /** What npm writes on Windows for a package's command that is a script for Node. */
  const npmScript = (target: string) =>
    `@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n  SET PATHEXT=%PATHEXT:;.JS;=;%\r\n)\r\n\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${target}" %*\r\n`
  /** Folders of this test's own, removed after it once Windows lets go of them, and the programs it left, ended first. */
  const folders: string[] = []
  const pids: number[] = []
  afterEach(async () => {
    for (const pid of pids.splice(0))
      try {
        process.kill(pid)
      } catch {}
    for (const folder of folders.splice(0))
      await until(() => {
        try {
          rmSync(folder, { recursive: true, force: true })
          return true
        } catch {
          return false
        }
      }, 15_000)
    // Cut off, it would have the file's own clean-up left out as well, and the next test would find what this one left
  }, 60_000)
  /**
   * An app as npm installs it on Windows, in a folder that is the whole of the PATH beside Node's:
   * a command script, and the script it starts, which is the stand-in. Nothing else on the
   * machine is found by that name, a real Codex among them.
   */
  function installed(app: 'codex' | 'pi', mode: 'done' | 'wait') {
    const bin = mkdtempSync(path.join(os.tmpdir(), 'it-win-bin-'))
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-win-held-'))
    folders.push(bin, folder)
    const target = app === 'codex' ? path.join('node_modules', '@openai', 'codex', 'bin', 'codex.js') : path.join('node_modules', 'pi', 'dist', 'cli.js')
    mkdirSync(path.dirname(path.join(bin, target)), { recursive: true })
    writeFileSync(path.join(bin, target), agent(folder, mode))
    writeFileSync(path.join(bin, `${app}.cmd`), npmScript(target))
    process.env.PATH = `${bin}${path.delimiter}${path.dirname(process.execPath)}`
    return { bin, folder, given: (n: number) => path.join(folder, `given-${n}`), pids: (n: number) => path.join(folder, `pids-${n}.json`) }
  }
  const begun = () => stand.calls.filter((c) => c.name === 'machines:runBegan').map((c) => c.args.run as string)
  const ended = () => stand.calls.filter((c) => c.name === 'machines:runEnded').map((c) => c.args.run as string)

  test('is started through the keeper, noted by the job that is named by its run, given the click, and let go of when it ends', async () => {
    const at = installed('codex', 'done')
    await start('port', {}, () => noteConversation({ harness: 'codex', id: 'thread-1' }, at.folder))
    stand.closed.add('thread-1')
    me('codex')
    offered(click(1))
    await until(() => existsSync(at.given(0)), 90_000)
    expect(readFileSync(at.given(0), 'utf8')).toContain('[action click-1]')
    const name = begun()[0]!
    expect(name).toMatch(/^[0-9a-f-]{36}$/)
    // Noted before it was given anything, by its job, and never by when its process began
    expect(stand.savedRuns.some((runs) => (runs['codex:thread-1'] as { since?: string; run?: string } | undefined)?.since === 'job')).toBe(true)
    expect(stand.savedRuns.map((runs) => (runs['codex:thread-1'] as { run?: string } | undefined)?.run).filter(Boolean)).toContain(name)
    await until(() => ended().includes(name), 90_000)
    await until(() => !existsSync(path.join(home, 'runs.json')))
    expect(said.some((line) => line.includes('could not be checked on or ended'))).toBe(false)
  }, 180_000)

  test('that the person stops is ended with what it started, at once, and is held for nothing after', async () => {
    const at = installed('codex', 'wait')
    await start('port', {}, () => noteConversation({ harness: 'codex', id: 'thread-1' }, at.folder))
    stand.closed.add('thread-1')
    me('codex')
    offered(click(1))
    await until(() => existsSync(at.pids(0)), 90_000)
    const { own, left } = JSON.parse(readFileSync(at.pids(0), 'utf8')) as { own: number; left: number }
    pids.push(own, left)
    expect([alive(own), alive(left)]).toEqual([true, true])
    const name = begun()[0]!
    me('codex', [{ harness: 'codex', sessionId: 'thread-1', stop: true, run: name }])
    await until(() => ended().includes(name), 90_000)
    await haveGone(own, left)
    await until(() => said.some((line) => line.includes('was stopped by the person')))
    await until(() => !existsSync(path.join(home, 'runs.json')))
    expect(said.some((line) => line.includes('could not be checked on or ended'))).toBe(false)
  }, 180_000)

  test('that is at work when its machine is revoked is ended with what it started before the connector says that it has stopped for that (#426)', async () => {
    const at = installed('codex', 'wait')
    await start('port', {}, () => noteConversation({ harness: 'codex', id: 'thread-1' }, at.folder))
    stand.closed.add('thread-1')
    me('codex')
    offered(click(1))
    await until(() => existsSync(at.pids(0)), 90_000)
    const { own, left } = JSON.parse(readFileSync(at.pids(0), 'utf8')) as { own: number; left: number }
    pids.push(own, left)
    expect([alive(own), alive(left)]).toEqual([true, true])
    // It says to the live connection that the machine is revoked, as it does when that asks for its next token
    stand.notKnown!(saidGone())
    // The connector says that its machine is gone only once the run's job has been ended and has answered for it
    expect(await ran).toBe(true)
    await haveGone(own, left)
    expect(said).toContain("this machine is not one of It's machines any more; stopping")
    expect(said.at(-1)).toBe('stopped')
  }, 180_000)

  test('that a connector which died left noted is found by its job when the next one starts, ended with what it started if it is there, and told that its turn was cut off', async () => {
    const at = installed('codex', 'wait')
    // What the connector before left: a keeper whose job is still there, since the program that
    // started it is, and a run whose job is long gone
    const run = randomUUID()
    const codex = [process.execPath, path.join(at.bin, 'node_modules', '@openai', 'codex', 'bin', 'codex.js')]
    const started = wake.keeper(codex, run, { ...process.env, PWD: at.folder })
    if (typeof started === 'string') throw new Error(started)
    const serviceJs = path.join(at.folder, 'service.js')
    writeFileSync(
      serviceJs,
      "const { spawn } = require('child_process')\nconst how = JSON.parse(require('fs').readFileSync(process.argv[2], 'utf8'))\nconst k = spawn(how.file, how.args, { cwd: how.cwd, env: { ...how.env, IT_JOB_PARENT: String(process.pid) }, stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true })\nk.stdin.end('what it was reopened for')\nsetInterval(() => {}, 1000)\n",
    )
    const howFile = path.join(at.folder, 'how.json')
    writeFileSync(howFile, JSON.stringify({ ...started, cwd: at.folder }))
    const before = spawn(process.execPath, [serviceJs, howFile], { stdio: 'ignore', windowsHide: true })
    pids.push(before.pid!)
    await until(() => existsSync(at.pids(0)), 90_000)
    const { own, left } = JSON.parse(readFileSync(at.pids(0), 'utf8')) as { own: number; left: number }
    pids.push(own, left)
    await start('port', {}, (home) => {
      noteConversation({ harness: 'codex', id: 'thread-1' }, at.folder)
      writeFileSync(
        path.join(home, 'runs.json'),
        JSON.stringify({
          'codex:thread-1': { pid: before.pid, since: 'job', told: SINCE_TOLD, run, unsure: true },
          'codex:thread-2': { pid: 2_000_000_000, since: 'job', told: SINCE_TOLD, run: randomUUID(), unsure: true },
        }),
      )
    })
    // By the time it is up, the run that was there is ended with what it started, and neither is held
    await haveGone(own, left)
    expect(existsSync(path.join(home, 'runs.json'))).toBe(false)
    expect(said.some((line) => /^a codex conversation \([0-9a-f]{8}\) was still running from before this started/.test(line))).toBe(true)
    expect(said.some((line) => line.includes('could not be checked on or ended'))).toBe(false)
    // It is told so, for the workspace of an app that tells nothing of its turns
    await until(() => stand.calls.some((c) => c.name === 'turns:say' && c.args.cut === true), 90_000)
    expect(stand.calls.filter((c) => c.name === 'turns:say' && c.args.cut).map((c) => c.args)).toEqual([
      { for: { harness: 'codex', id: 'thread-1' }, cut: true },
      { for: { harness: 'codex', id: 'thread-2' }, cut: true },
    ])
    // Reopened for something, it is told that its turn was cut off
    stand.closed.add('thread-1')
    me('codex')
    offered(click(1))
    await until(() => existsSync(at.given(1)), 90_000)
    const given = readFileSync(at.given(1), 'utf8')
    expect(given).toContain('was cut off before it ended')
    pids.push(...Object.values(JSON.parse(readFileSync(at.pids(1), 'utf8')) as Record<string, number>).filter(Boolean))
  }, 180_000)

  test('of an app that npm installed as a command script is started through the script’s own program, and never the script', async () => {
    const id = randomUUID()
    const at = installed('pi', 'done')
    await start('port', { wanted: ['pi'], found: [{ id: 'pi', version: '1.0.0', addon: 'connected' }] }, () =>
      noteConversation({ harness: 'pi', id }, at.folder),
    )
    me('pi')
    offered(click(1, 'pi', id))
    await until(() => existsSync(at.given(0)), 90_000)
    expect(readFileSync(at.given(0), 'utf8')).toContain('[action click-1]')
    await until(() => ended().length > 0, 90_000)
  }, 180_000)

  test('that ends is closed, and where a window has it open too, whose add-on has a request held open for it (`/ring`), that add-on is had to ask, which makes it known again', async () => {
    const id = randomUUID()
    const at = installed('pi', 'wait')
    await start('port', { wanted: ['pi'], found: [{ id: 'pi', version: '1.0.0', addon: 'connected' }] }, () =>
      noteConversation({ harness: 'pi', id }, at.folder),
    )
    me('pi')
    offered(click(1, 'pi', id))
    await until(() => existsSync(at.pids(0)), 90_000)
    pids.push(...Object.values(JSON.parse(readFileSync(at.pids(0), 'utf8')) as Record<string, number>))
    const window = { harness: 'pi', instance: 'window', addon: { api: 1, version: ADDONS.pi!.build, delivery: true, idle: true } }
    const known = () => local<{ sessions: string[] }>('/health').then((h) => h?.sessions)
    await local(`/clicks?harness=pi&session=${id}&receipts=1`, { method: 'POST', body: window })
    let rang: unknown
    const held = local<{ rang: string[] }>('/ring', { method: 'POST', body: { ...window, wait: 25_000, talks: [{ session: id }] }, timeoutMs: 30_000 }).then(
      (got) => (rang = got),
    )
    expect(await known()).toEqual([`pi:${id}`])
    expect(rang).toBeUndefined()
    me('pi', [{ harness: 'pi', sessionId: id, stop: true, run: begun()[0] }])
    await until(() => rang !== undefined, 20_000)
    expect(await held).toEqual({ ok: true, rang: [id] })
    expect(await known()).toEqual([])
    // It asks again every second. The first may come within the half second in which it could be the last word of the run's own add-on
    await until(async () => {
      await local(`/clicks?harness=pi&session=${id}&receipts=1`, { method: 'POST', body: window })
      return (await known())?.includes(`pi:${id}`) === true
    }, 10_000)
  }, 180_000)
})

describe('how what is done on a conversation’s pages would reach it, as the connector answers `it create` and `it status`', () => {
  const claude = '11111111-2222-4333-8444-555555555555'
  const way = (harness: string, session: string) => local<Route>(`/route?harness=${harness}&session=${session}`, { timeoutMs: 6000 })
  const click = (n: number) => ({
    id: `click-${n}`,
    artifact: `page-${n}`,
    title: 'A page',
    name: 'approve',
    payload: '{}',
    at: Date.now() - 10_000 + n,
    attended: true,
    session: { harness: 'codex', id: `thread-${n}` },
  })
  const offered = (...clicks: ReturnType<typeof click>[]) => stand.watching.get('delivery:inboxPage')!(clicks)

  test('a conversation whose add-on is listening is said to be listening, and one that is not is said not to be', async () => {
    await start()
    expect(await way('codex', 'thread-1')).toEqual({ connected: true, chosen: true, listening: true, runtime: 'inactive', thread: 'none' })
    await local('/session', { method: 'POST', body: { harness: 'codex', session: 'thread-1' } })
    expect(await way('codex', 'thread-1')).toMatchObject({ connected: true, listening: true, thread: 'none' })
    // An app the person has not connected here is said to be not connected
    expect(await way('opencode', 'ses_abc')).toMatchObject({ connected: false, chosen: false, listening: false, thread: 'none' })
  })

  test('an open idle Codex queue makes arrivals automatic after a minute without a hook', async () => {
    await start()
    await local('/session', { method: 'POST', body: { harness: 'codex', session: 'thread-1', busy: false } })
    const real = Date.now
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => real() + 60_000)
    try {
      const route = await way('codex', 'thread-1')
      expect(route).toMatchObject({ listening: true })
      expect(arrives({ session: { harness: 'codex', id: 'thread-1' }, addonHere: undefined, route: route! })).toMatchObject({ byItself: true, via: 'addon' })
    } finally {
      clock.mockRestore()
    }
  })

  test('Codex remains reachable after five seconds without a hook', async () => {
    await start()
    await local('/session', { method: 'POST', body: { harness: 'codex', session: 'thread-1', busy: true } })
    const real = Date.now
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => real() + 10_000)
    try {
      expect(await way('codex', 'thread-1')).toMatchObject({ listening: true })
      stand.unknown.add('thread-1')
      expect(await way('codex', 'thread-1')).toMatchObject({ listening: true })
      stand.closed.add('thread-1')
      stand.unknown.delete('thread-1')
      expect(await way('codex', 'thread-1')).toMatchObject({ listening: false })
    } finally {
      clock.mockRestore()
    }
  })

  test('a Claude Code conversation that a thread of T3 Code holds is said to be held there, and the thread is noted as a click’s look notes it', async () => {
    stand.t3.running = true
    stand.t3.threads.set(claude, 't3-thread-a')
    await start('socket', { wanted: ['claude-code'], found: [...CONNECTED, { id: 'claude-code', version: '2.1.300', addon: 'connected' }] })
    expect(await way('claude-code', claude)).toEqual({ connected: true, chosen: true, listening: false, runtime: 'inactive', thread: 'held' })
    // Only whether a thread runs it now is asked, and the whole workspace is never searched for it
    expect(stand.t3.runsAsked).toEqual([[claude]])
    expect(stand.t3.asked).toEqual([])
    await until(() => existsSync(path.join(home, 't3-threads.json')))
    expect(JSON.parse(readFileSync(path.join(home, 't3-threads.json'), 'utf8'))).toEqual({ [`claude-code:${claude}`]: 't3-thread-a' })
    // Noted, it is not asked about again
    expect(await way('claude-code', claude)).toMatchObject({ thread: 'held' })
    expect(stand.t3.runsAsked).toHaveLength(1)
  })

  test('one that no running thread of T3 Code runs is said to be in none, and noted nowhere, and one T3 Code could not say of is said to be unknown', async () => {
    stand.t3.running = true
    await start('socket', { wanted: ['claude-code'], found: [...CONNECTED, { id: 'claude-code', version: '2.1.300', addon: 'connected' }] })
    expect(await way('claude-code', claude)).toMatchObject({ thread: 'none' })
    expect(existsSync(path.join(home, 't3-threads.json'))).toBe(false)
    // In none for now is not in none for good: it is asked again the next time
    expect(await way('claude-code', claude)).toMatchObject({ thread: 'none' })
    expect(stand.t3.runsAsked).toEqual([[claude], [claude]])
    stand.t3.runsUnknown = true
    expect(await way('claude-code', '22222222-2222-4333-8444-555555555555')).toMatchObject({ thread: 'unknown' })
  })

  test('a thread found to run the conversation ends a search a click began, so that the search ending in none cannot keep its clicks from that thread', async () => {
    stand.t3.running = true
    stand.t3.slow = true
    await start()
    offered(click(1))
    await until(() => stand.t3.asked.length === 1)
    // T3 Code has the conversation's id by now, and says that a running thread runs it
    stand.t3.threads.set('thread-1', 't3-thread-a')
    expect(await way('codex', 'thread-1')).toMatchObject({ thread: 'held' })
    // The search the click began ends, having read that thread before T3 Code had the id: it says none
    stand.t3.asked[0]!.answer(null)
    offered(click(1), { ...click(2), session: { harness: 'codex', id: 'thread-1' } })
    await until(() => stand.t3.sent.some((m) => m.text.includes('click-2')))
    expect(stand.t3.sent.every((m) => m.thread === 't3-thread-a')).toBe(true)
  })

  /** On Windows Codex is started only as a program the PATH finds, and the stand-in for running it never runs this one. */
  const codexOnPath = () => {
    if (process.platform !== 'win32') return
    const bin = mkdtempSync(path.join(os.tmpdir(), 'it-codex-'))
    made.push(bin)
    writeFileSync(path.join(bin, 'codex.exe'), '')
    process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`
  }

  test('what is done on a page while /route is still asking waits for what T3 Code says: it goes to the thread that runs the conversation, though a search from before found none, and where none does it goes the way it would', async () => {
    codexOnPath()
    stand.t3.running = true
    await start()
    // Two conversations that were in no thread when each had its first click, which went into Codex's queue
    offered(click(1), click(2))
    await until(() => stand.codex.length === 2)
    for (const c of stand.codex) c.end()
    await until(() => ['click-1', 'click-2'].every((id) => stand.calls.some((c) => c.name === 'delivery:handedOff' && c.args.id === id)))
    let settle = () => {}
    stand.t3.runsAfter = new Promise<void>((resolve) => {
      settle = resolve
    })
    // A thread runs the first by now, and each makes a page, which is shown while T3 Code is asked
    const asking = [way('codex', 'thread-1'), way('codex', 'thread-2')]
    await until(() => stand.t3.runsAsked.length === 2)
    offered({ ...click(3), session: { harness: 'codex', id: 'thread-1' } }, { ...click(4), session: { harness: 'codex', id: 'thread-2' } })
    await pause(1500)
    expect([stand.codex.length, stand.t3.sent.length]).toEqual([2, 0])
    stand.t3.threads.set('thread-1', 't3-thread-a')
    settle()
    expect(await Promise.all(asking)).toMatchObject([{ thread: 'held' }, { thread: 'none' }])
    await until(() => stand.t3.sent.length === 1 && stand.codex.length === 3)
    expect(stand.t3.sent[0]).toMatchObject({ thread: 't3-thread-a', text: expect.stringContaining('click-3') })
    expect(stand.codex[2]!.args).toContain('--thread=thread-2')
    stand.codex[2]!.end()
  })

  test('and is held no longer than ten seconds, however many commands ask one after another, of a T3 Code that never answers', async () => {
    codexOnPath()
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    stand.t3.running = true
    await start()
    offered(click(1))
    await until(() => stand.codex.length === 1)
    stand.codex[0]!.end()
    await until(() => stand.calls.some((c) => c.name === 'delivery:handedOff'))
    stand.t3.runsAfter = new Promise<void>(() => {})
    void way('codex', 'thread-1')
    await until(() => stand.t3.runsAsked.length === 1)
    offered({ ...click(2), session: { harness: 'codex', id: 'thread-1' } })
    for (let second = 0; second < 8; second++) {
      await pass()
      void way('codex', 'thread-1')
    }
    expect(stand.codex).toHaveLength(1)
    for (let second = 0; second < 5 && stand.codex.length < 2; second++) await pass()
    expect(stand.codex[1]!.args).toContain('--thread=thread-1')
    stand.codex[1]!.end()
  })

  test('a thread that a click’s search found while /route was asking stays the conversation’s thread, and is the one written down, where /route then finds another', async () => {
    stand.t3.running = true
    stand.t3.slow = true
    let settle = () => {}
    stand.t3.runsAfter = new Promise<void>((resolve) => {
      settle = resolve
    })
    await start()
    offered(click(1))
    await until(() => stand.t3.asked.length === 1)
    const asking = way('codex', 'thread-1')
    await until(() => stand.t3.runsAsked.length === 1)
    // The click's search finds the conversation in one thread while /route is still asking
    stand.t3.asked[0]!.answer('t3-thread-a')
    await until(() => stand.t3.sent.some((m) => m.text.includes('click-1')))
    // and /route is then told that another runs it
    stand.t3.threads.set('thread-1', 't3-thread-b')
    settle()
    expect(await asking).toMatchObject({ thread: 'held' })
    // What is written down, which its clicks go by once this connector has stopped, is the thread they go to now
    expect(JSON.parse(readFileSync(path.join(home, 't3-threads.json'), 'utf8'))).toEqual({ 'codex:thread-1': 't3-thread-a' })
    offered({ ...click(2), session: { harness: 'codex', id: 'thread-1' } })
    await until(() => stand.t3.sent.some((m) => m.text.includes('click-2')))
    expect(stand.t3.sent.every((m) => m.thread === 't3-thread-a')).toBe(true)
  })

  test.each(['signal', 'update restart'] as const)('%s shutdown kills an in-flight discovery child before the connector returns', async (how) => {
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-claude-'))
    made.push(folder)
    mkdirSync(path.join(folder, 'sessions'))
    writeFileSync(
      path.join(folder, 'sessions', '1.json'),
      JSON.stringify({ pid: 1, sessionId: claude, startedAt: Date.now() - 60_000, kind: 'interactive', entrypoint: 'cli' }),
    )
    stand.claudeFolders.push(folder)
    stand.claudeRealProcesses = true
    stand.scan = { started: () => {}, completed: () => {}, delay: 60_000, timeout: 60_000 }
    await start('socket', { wanted: ['claude-code'], found: [...CONNECTED, { id: 'claude-code', version: '2.1.300', addon: 'connected' }] })
    const real = Date.now
    const ahead = vi.spyOn(Date, 'now').mockImplementation(() => real() + 60_000)
    try {
      stand.watching.get('machines:me')!({ wanted: ['claude-code'], wakes: [{ harness: 'claude-code', since: real() - 60_000 }] })
      offered({ ...click(1), session: { harness: 'claude-code', id: claude } })
      await until(() => stand.scan?.child?.pid !== undefined)
      const child = stand.scan!.child!
      expect(() => process.kill(child.pid!, 0)).not.toThrow()
      if (how === 'update restart') {
        stand.fetched = { from: '0.1.0', to: '9.9.9', program: path.join(os.tmpdir(), 'it-new', 'it.exe') }
        stand.restartWay = 'launcher'
        stand.watching.get('machines:me')!({ wanted: ['claude-code'], upgrade: { state: 'asked', version: '9.9.9' } })
        await until(() => said.includes('stopped'))
      }
      await stop!()
      stop = null
      expect(() => process.kill(child.pid!, 0)).toThrow()
      if (how === 'update restart') expect(process.exitCode).toBe(75)
    } finally {
      ahead.mockRestore()
      process.exitCode = undefined
      const child = stand.scan?.child
      if (child && child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL')
        await new Promise<void>((resolve) => child.once('close', () => resolve()))
      }
    }
  })

  test('a slow process scan leaves local requests responsive and shares its in-flight result with the banner', async () => {
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-claude-'))
    made.push(folder)
    mkdirSync(path.join(folder, 'sessions'))
    writeFileSync(
      path.join(folder, 'sessions', '1.json'),
      JSON.stringify({ pid: 1, sessionId: claude, startedAt: Date.now() - 60_000, kind: 'interactive', entrypoint: 'cli' }),
    )
    stand.claudeFolders.push(folder)
    stand.claudeRealProcesses = true
    await start('socket', { wanted: ['claude-code'], found: [...CONNECTED, { id: 'claude-code', version: '2.1.300', addon: 'connected' }] })
    const real = Date.now
    const ahead = vi.spyOn(Date, 'now').mockImplementation(() => real() + 60_000)
    let completed = false
    let started = false
    let began = 0
    let health: Promise<unknown> | undefined
    const checking = () => {
      started = true
      began = performance.now()
      health = new Promise((resolve) => setTimeout(() => void local('/health').then(resolve), 50))
    }
    stand.scan = {
      started: checking,
      completed: () => {
        completed = true
      },
      delay: 1800,
    }
    try {
      stand.watching.get('machines:me')!({ wanted: ['claude-code'], wakes: [{ harness: 'claude-code', since: real() - 60_000 }] })
      offered({ ...click(1), session: { harness: 'claude-code', id: claude } })
      await until(() => started)
      expect(await health).not.toBeNull()
      expect(performance.now() - began).toBeLessThan(1500)
      expect(started).toBe(true)
      expect(completed).toBe(false)
      // Another local request triggers banner discovery while routing is still awaiting its scan.
      await local('/session', { method: 'POST', body: { harness: 'claude-code', session: '22222222-2222-4333-8444-555555555555' } })
      expect(stand.claudeScans).toBe(1)
      expect(completed).toBe(false)
      await until(() => completed, 4000)
      expect(stand.claudeScans).toBe(1)
    } finally {
      if (started) await until(() => completed, 4000)
      ahead.mockRestore()
    }
  })

  test('a hundred clicks share one process scan, and a later routing pass refreshes it', async () => {
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-claude-'))
    made.push(folder)
    mkdirSync(path.join(folder, 'sessions'))
    writeFileSync(
      path.join(folder, 'sessions', '1.json'),
      JSON.stringify({ pid: 1, sessionId: claude, startedAt: Date.now() - 60_000, kind: 'interactive', entrypoint: 'cli' }),
    )
    stand.claudeFolders.push(folder)
    await start('socket', { wanted: ['claude-code'], found: [...CONNECTED, { id: 'claude-code', version: '2.1.300', addon: 'connected' }] })
    const real = Date.now
    const ahead = vi.spyOn(Date, 'now').mockImplementation(() => real() + 60_000)
    try {
      stand.watching.get('machines:me')!({ wanted: ['claude-code'], wakes: [{ harness: 'claude-code', since: real() - 60_000 }] })
      const session = { harness: 'claude-code', id: claude }
      // An open conversation without the add-on must be held, for every click in the backlog.
      const clicks = Array.from({ length: 100 }, (_, n) => ({ ...click(n + 1), session }))
      offered(...clicks)
      await until(() => stand.calls.filter((c) => c.name === 'delivery:holdBack').flatMap((c) => c.args.ids).length === 100)
      expect(stand.claudeScans).toBe(1)
      expect(stand.calls.filter((c) => c.name === 'delivery:holdBack').every((c) => c.args.why === OPEN_WITHOUT_ADDON)).toBe(true)
      // The next pass after the short cache window must read the processes again.
      await until(() => stand.claudeScans > 1, 4000)
    } finally {
      ahead.mockRestore()
    }
  })

  test.each([false, true])(
    'a Claude Code conversation open at the person’s keyboard that its add-on has not been heard from in is told to It, and is taken back once it is heard from, with past contact %s',
    async (heard) => {
      // A Claude Code folder in which Claude Code says it has a conversation open, in this very process, opened a minute ago
      const folder = mkdtempSync(path.join(os.tmpdir(), 'it-claude-'))
      mkdirSync(path.join(folder, 'sessions'))
      const opened = '33333333-2222-4333-8444-555555555555'
      const since = Date.now() - 60_000
      writeFileSync(
        path.join(folder, 'sessions', `${process.pid}.json`),
        JSON.stringify({ pid: process.pid, sessionId: opened, startedAt: since, kind: 'interactive', entrypoint: 'cli' }),
      )
      stand.claudeFolders.push(folder)
      const told = () => stand.calls.filter((c) => c.name === 'machines:notLoaded').map((c) => c.args.conversations)
      try {
        await start('socket', { wanted: ['claude-code'], found: [...CONNECTED, { id: 'claude-code', version: '2.1.300', addon: 'connected' }] }, (home) => {
          if (heard) writeFileSync(path.join(home, 'heard.json'), JSON.stringify({ [`claude-code:${opened}`]: 1 }))
        })
        // While the connector has only just started, which the add-ons of open conversations are given to reach it, It is
        // told that there are none, which takes back whatever a connector that ran before said
        await new Promise((r) => setTimeout(r, 6000))
        expect(told()).toEqual([[]])
        // Half a minute on, the conversation has not been heard from, and It is told of it by its id and when it was opened
        const real = Date.now
        const ahead = vi.spyOn(Date, 'now').mockImplementation(() => real() + 60_000)
        try {
          await until(() => told().length === 2, 10_000)
          expect(told()[1]).toEqual([{ harness: 'claude-code', sessionId: opened, since }])
          // The notice may go by a look at Windows' processes a few minutes old, which nothing that decides a click does
          expect(stand.claudeKept[0]).toBe(KEPT_FOR_NOTICE_MS)
          // An upgraded conversation can have pages without the published-without-addon marker,
          // and can even have been heard by an older connector. Live detection must protect it.
          expect(conversationFolder({ harness: 'claude-code', id: opened })).toBeUndefined()
          stand.watching.get('machines:me')!({ wanted: ['claude-code'], wakes: [{ harness: 'claude-code', since: real() - 60_000 }] })
          offered({ ...click(1), session: { harness: 'claude-code', id: opened } })
          await until(() => stand.calls.some((c) => c.name === 'delivery:holdBack'), 3000)
          expect(stand.calls.filter((c) => c.name === 'delivery:holdBack').map((c) => c.args)).toEqual([{ ids: ['click-1'], why: OPEN_WITHOUT_ADDON }])
          expect(stand.calls.some((c) => c.name === 'machines:runBegan')).toBe(false)
          expect(stand.claudeKept).toContain(undefined)
          // Said once, and not again while nothing changes
          await new Promise((r) => setTimeout(r, 5500))
          expect(told()).toHaveLength(2)
          // Its add-on is heard from, as after /reload-plugins: It is told at once that none is left
          await local('/session', { method: 'POST', body: { harness: 'claude-code', session: opened } })
          await until(() => told().length === 3, 3000)
          expect(told()[2]).toEqual([])
        } finally {
          ahead.mockRestore()
        }
      } finally {
        rmSync(folder, { recursive: true, force: true })
      }
    },
    40_000,
  )

  describe('the thread of T3 Code that a command says it runs in', () => {
    const asked = (harness: string, session: string, thread: string) =>
      local<Route>(`/route?harness=${harness}&session=${session}&thread=${encodeURIComponent(thread)}`, { timeoutMs: 6000 })
    const claudeConnected = { wanted: ['claude-code'], found: [...CONNECTED, { id: 'claude-code', version: '2.1.300', addon: 'connected' }] }
    const noted = () => (existsSync(path.join(home, 't3-threads.json')) ? JSON.parse(readFileSync(path.join(home, 't3-threads.json'), 'utf8')) : {})
    const other = '22222222-2222-4333-8444-555555555555'

    test('is read, and noted where T3 Code says it runs the conversation, even where the running threads could not all be read', async () => {
      stand.t3.running = true
      stand.t3.threads.set(claude, 't3-thread-a')
      // More threads are running than are read, so that the running threads alone would not tell
      stand.t3.runsUnknown = true
      await start('socket', claudeConnected)
      expect(await asked('claude-code', claude, 't3-thread-a')).toMatchObject({ thread: 'held' })
      expect(stand.t3.claimsAsked).toEqual([{ thread: 't3-thread-a', harness: 'claude-code', ids: [claude] }])
      await until(() => existsSync(path.join(home, 't3-threads.json')))
      expect(noted()).toEqual({ [`claude-code:${claude}`]: 't3-thread-a' })
      // Noted, the conversation's clicks go to that thread while T3 Code is closed: they wait for it, and its conversation is not reopened
      stand.t3.running = false
      stand.watching.get('machines:me')!({ wanted: ['claude-code'], wakes: [{ harness: 'claude-code', since: Date.now() - 60_000 }] })
      offered({ ...click(1), session: { harness: 'claude-code', id: claude } })
      await new Promise((r) => setTimeout(r, 3000))
      expect(stand.calls.filter((c) => c.name === 'machines:wakeFailed' || c.name === 'machines:runBegan')).toEqual([])
      stand.t3.running = true
      await until(() => stand.t3.sent.some((m) => m.text.includes('click-1')), 10_000)
      expect(stand.t3.sent.every((m) => m.thread === 't3-thread-a')).toBe(true)
    }, 30_000)

    test('that runs another conversation is noted for neither, sends neither conversation’s clicks to it, and leaves a conversation no thread holds to be reopened', async () => {
      stand.t3.running = true
      // The thread named holds another conversation, and none holds this one
      stand.t3.threads.set(other, 't3-thread-b')
      await start('socket', claudeConnected)
      expect(await asked('claude-code', claude, 't3-thread-b')).toMatchObject({ thread: 'none' })
      expect(stand.t3.claimsAsked).toEqual([{ thread: 't3-thread-b', harness: 'claude-code', ids: [claude] }])
      // The running threads are read as they are without a claim, and say what they say
      expect(stand.t3.runsAsked).toEqual([[claude]])
      expect(existsSync(path.join(home, 't3-threads.json'))).toBe(false)
      expect(said.some((line) => line.includes('t3_claim_unborne'))).toBe(true)
      // A click for this conversation is not put to the thread that was named, and once T3 Code is closed it is reopened, as without the claim
      stand.watching.get('machines:me')!({ wanted: ['claude-code'], wakes: [{ harness: 'claude-code', since: Date.now() - 60_000 }] })
      stand.t3.running = false
      offered({ ...click(1), session: { harness: 'claude-code', id: claude } })
      await until(
        () => stand.calls.some((c) => (c.name === 'machines:wakeFailed' || c.name === 'machines:runBegan') && (c.args.for as { id?: string })?.id === claude),
        15_000,
      )
      expect(stand.t3.sent).toEqual([])
      // And the other conversation's click still goes where T3 Code says, to its own thread
      stand.t3.running = true
      offered({ ...click(2), session: { harness: 'claude-code', id: other } })
      await until(() => stand.t3.sent.some((m) => m.text.includes('click-2')), 10_000)
      expect(stand.t3.sent).toEqual([expect.objectContaining({ thread: 't3-thread-b' })])
    }, 40_000)

    test('that cannot be read, or that names nothing T3 Code has, counts for nothing, and the running threads say', async () => {
      stand.t3.running = true
      stand.t3.claimsUnread = true
      stand.t3.threads.set(claude, 't3-thread-a')
      await start('socket', claudeConnected)
      // The thread named is the right one, but T3 Code cannot be asked about it: the running threads find it all the same
      expect(await asked('claude-code', claude, 't3-thread-a')).toMatchObject({ thread: 'held' })
      expect(stand.t3.runsAsked).toEqual([[claude]])
      expect(noted()).toEqual({ [`claude-code:${claude}`]: 't3-thread-a' })
      // A thread T3 Code does not have, for a conversation the running threads cannot tell of, is said to be unknown, and nothing is noted
      stand.t3.claimsUnread = false
      stand.t3.runsUnknown = true
      expect(await asked('claude-code', other, 'no-such-thread')).toMatchObject({ thread: 'unknown' })
      expect(noted()).toEqual({ [`claude-code:${claude}`]: 't3-thread-a' })
    })

    test('that T3 Code is slow to answer for takes none of the time the running threads are given, nor holds up what they find', async () => {
      stand.t3.running = true
      stand.t3.threads.set(claude, 't3-thread-a')
      let answer = () => {}
      stand.t3.claimAfter = new Promise<void>((resolve) => {
        answer = resolve
      })
      await start('socket', claudeConnected)
      // The running threads are read while the thread named has still to be answered for, and their answer is not held up by it
      expect(await asked('claude-code', claude, 'a-stale-thread')).toMatchObject({ thread: 'held' })
      expect(stand.t3.runsAsked).toEqual([[claude]])
      expect(noted()).toEqual({ [`claude-code:${claude}`]: 't3-thread-a' })
      answer()
      // Answered at last, and not borne out, it changes nothing
      await until(() => said.some((line) => line.includes('t3_claim_unborne')))
      expect(noted()).toEqual({ [`claude-code:${claude}`]: 't3-thread-a' })
    })

    test('borne out after the running threads found none, is still the answer', async () => {
      stand.t3.running = true
      stand.t3.threads.set(claude, 't3-thread-a')
      stand.t3.runsUnknown = true
      let answer = () => {}
      stand.t3.claimAfter = new Promise<void>((resolve) => {
        answer = resolve
      })
      await start('socket', claudeConnected)
      const asking = asked('claude-code', claude, 't3-thread-a')
      await until(() => stand.t3.runsAsked.length === 1)
      await new Promise((r) => setTimeout(r, 300))
      answer()
      expect(await asking).toMatchObject({ thread: 'held' })
      expect(noted()).toEqual({ [`claude-code:${claude}`]: 't3-thread-a' })
      expect(said.some((line) => line.includes('t3_claim_borne'))).toBe(true)
    })

    test('is not read where T3 Code is not running, and nothing is noted', async () => {
      stand.t3.threads.set(claude, 't3-thread-a')
      await start('socket', claudeConnected)
      expect(await asked('claude-code', claude, 't3-thread-a')).toMatchObject({ thread: 'none' })
      expect(stand.t3.claimsAsked).toEqual([])
      expect(stand.t3.runsAsked).toEqual([])
      expect(existsSync(path.join(home, 't3-threads.json'))).toBe(false)
    })

    test('changes nothing of a conversation already noted, and is not read for an app T3 Code is not asked of, or where it can be no thread’s id', async () => {
      stand.t3.running = true
      stand.t3.threads.set(claude, 't3-thread-b')
      await start('socket', claudeConnected, (home) =>
        writeFileSync(path.join(home, 't3-threads.json'), JSON.stringify({ [`claude-code:${claude}`]: 't3-thread-a' })),
      )
      // Already noted under another thread: held, as noted, and the thread named is not read
      expect(await asked('claude-code', claude, 't3-thread-b')).toMatchObject({ thread: 'held' })
      expect(await asked('pi', 'pi-1', 't3-thread-b')).toMatchObject({ thread: 'none' })
      expect(stand.t3.claimsAsked).toEqual([])
      expect(noted()).toEqual({ [`claude-code:${claude}`]: 't3-thread-a' })
      // A value with a space or a line in it, or one too long to be an id, is no claim: the running threads alone are read
      for (const thread of ['two words', 'a\nline', 'x'.repeat(1001)]) expect(await asked('claude-code', other, thread)).toMatchObject({ thread: 'none' })
      expect(stand.t3.claimsAsked).toEqual([])
      expect(stand.t3.runsAsked).toEqual([[other], [other], [other]])
    })
  })

  test('where T3 Code is not running, a conversation is held in no thread and nothing is asked', async () => {
    await start('socket', { wanted: ['claude-code'], found: [...CONNECTED, { id: 'claude-code', version: '2.1.300', addon: 'connected' }] })
    expect(await way('claude-code', claude)).toMatchObject({ thread: 'none' })
    expect(stand.t3.asked).toEqual([])
    expect(stand.t3.runsAsked).toEqual([])
  })

  test('one in the note of threads is held there without asking, and where that note cannot be read it is unknown', async () => {
    stand.t3.running = true
    await start('socket', { wanted: ['claude-code'], found: [...CONNECTED, { id: 'claude-code', version: '2.1.300', addon: 'connected' }] }, (home) =>
      writeFileSync(path.join(home, 't3-threads.json'), JSON.stringify({ [`claude-code:${claude}`]: 't3-thread-a' })),
    )
    expect(await way('claude-code', claude)).toMatchObject({ thread: 'held' })
    expect(stand.t3.asked).toEqual([])
    expect(stand.t3.runsAsked).toEqual([])
    await stop?.()
    stop = null
    await start('socket', { wanted: ['claude-code'], found: [...CONNECTED, { id: 'claude-code', version: '2.1.300', addon: 'connected' }] }, (home) =>
      writeFileSync(path.join(home, 't3-threads.json'), 'not a note'),
    )
    expect(await way('claude-code', claude)).toMatchObject({ thread: 'unknown' })
  })

  test('a conversation that a thread of T3 Code holds is said to arrive there with the add-on turned off, and not once the person has not chosen its app', async () => {
    stand.t3.running = true
    stand.t3.threads.set(claude, 't3-thread-a')
    const session = { harness: 'claude-code', id: claude }
    const found = [{ id: 'claude-code', version: '2.1.322', addon: 'disabled' }]
    await start('socket', { wanted: ['claude-code'], found })
    const off = await way('claude-code', claude)
    expect(off).toMatchObject({ connected: false, chosen: true, thread: 'held' })
    expect(arrives({ session, addonHere: false, route: off! })).toMatchObject({ byItself: true, via: 't3' })
    stand.watching.get('machines:me')!({ wanted: [] })
    await until(async () => (await way('claude-code', claude))?.chosen === false)
    expect(arrives({ session, addonHere: false, route: (await way('claude-code', claude))! })).toMatchObject({ byItself: false })
  })
})

describe('an agent app that has It’s add-on turned off', () => {
  const OFF = [{ id: 'claude-code', version: '2.1.322', addon: 'disabled' }]
  const me = (over: Record<string, unknown>) => stand.watching.get('machines:me')!({ wanted: ['claude-code'], ...over })
  const turning = () => stand.calls.filter((c) => c.name === 'machines:turningOn').map((c) => c.args)

  test('is said in the log by a code, once, and not with every look', async () => {
    await start('socket', { wanted: ['claude-code'], found: OFF })
    await until(() => said.some((line) => line.includes('addon_disabled')))
    // Each change of what is wanted has the machine looked at again
    me({ wanted: ['claude-code', 'codex'] })
    me({ wanted: ['claude-code'] })
    await pause(300)
    const lines = said.filter((line) => line.includes('addon_disabled'))
    expect(lines).toEqual([
      'Claude Code: addon_disabled: the app has It’s add-on turned off, so none of its conversations is handed a click but through T3 Code; It turns it on again only when the person asks, under Machines or with it setup',
    ])
  })

  test('is found on again once a conversation new to the connector speaks through the add-on, and then the route says its app is connected', async () => {
    await start('socket', { wanted: ['claude-code'], found: OFF })
    await until(() => said.some((line) => line.includes('addon_disabled')))
    const route = (session: string) => local<{ connected: boolean }>(`/route?harness=claude-code&session=${session}`)
    expect((await route('conversation-1'))?.connected).toBe(false)
    // The person turns It's add-on on again with Claude Code's own command, and a conversation loads it and asks for its clicks
    stand.found = [{ id: 'claude-code', version: '2.1.322', addon: 'connected' }]
    await local('/clicks?harness=claude-code&session=conversation-1')
    await until(async () => (await route('conversation-1'))?.connected === true, 10_000)
    // It tells It so, and says it in the log by a code, once
    await until(() =>
      stand.calls.some(
        (c) => c.name === 'machines:report' && c.args.harnesses?.some((h: { id: string; addon: string }) => h.id === 'claude-code' && h.addon === 'connected'),
      ),
    )
    expect(said.filter((line) => line.includes('addon_enabled'))).toEqual(['Claude Code: addon_enabled: the app has It’s add-on on again'])
    // It turned nothing on itself
    expect(stand.turnedOn).toEqual([])
  })

  test('is looked for again by conversations new to the connector, no oftener than every fifteen seconds and with none forgotten, and never by one already heard from', async () => {
    await start('socket', { wanted: ['claude-code'], found: OFF })
    await until(() => said.some((line) => line.includes('addon_disabled')))
    // Whatever looks the start and the person's choice of apps take are over
    await pause(500)
    const before = stand.detecting
    const ask = (session: string) => local(`/clicks?harness=claude-code&session=${session}`)
    // A conversation new to the connector is a reason to look again; a second one a moment later is one too, kept for when the fifteen seconds allow
    await ask('old-1')
    await until(() => stand.detecting === before + 1, 5_000)
    await pause(2000)
    await ask('old-2')
    // Both go on asking every second, as a conversation that loaded the add-on before it was turned off does
    for (let n = 0; n < 16; n++) {
      await ask('old-1')
      await ask('old-2')
      await pause(1000)
    }
    expect(stand.detecting).toBe(before + 2)
  }, 40_000)

  test('is turned back on when the person asks on the site, which is told how it went once the machine has been looked at again', async () => {
    await start('socket', { wanted: ['claude-code'], found: OFF })
    me({ turnOn: [{ harness: 'claude-code', at: Date.now(), state: 'asked' }] })
    await until(() => turning().some((t) => t.state === 'done'))
    expect(stand.turnedOn).toEqual(['claude-code'])
    expect(turning()).toEqual([
      { harness: 'claude-code', state: 'working' },
      { harness: 'claude-code', state: 'done' },
    ])
    // The site had the app as it is now before it was told this was over
    const reported = stand.calls.findIndex((c) => c.name === 'machines:report' && c.args.harnesses.some((h: { addon: string }) => h.addon === 'connected'))
    expect(reported).toBeGreaterThan(-1)
    expect(reported).toBeLessThan(stand.calls.findIndex((c) => c.name === 'machines:turningOn' && c.args.state === 'done'))
    expect(said).toContain('Claude Code: It’s add-on was turned back on, as asked on the site')
    // The same asking, heard again while it is at work or after, is not done twice
    me({ turnOn: [{ harness: 'claude-code', at: Date.now(), state: 'working' }] })
    await pause(200)
    expect(stand.turnedOn).toEqual(['claude-code'])
  })

  test('that a connector which stopped had begun to turn back on is done by the connector that starts next', async () => {
    await start('socket', { wanted: ['claude-code'], found: OFF })
    me({ turnOn: [{ harness: 'claude-code', at: Date.now() - 30_000, state: 'working' }] })
    await until(() => turning().some((t) => t.state === 'done'))
    expect(stand.turnedOn).toEqual(['claude-code'])
    // What it says of its own work as it goes is not taken for another's
    me({ turnOn: [{ harness: 'claude-code', at: Date.now(), state: 'working' }] })
    await pause(200)
    expect(stand.turnedOn).toEqual(['claude-code'])
  })

  test('is not turned on where It does not take the machine’s word that it is at work on the asking', async () => {
    await start('socket', { wanted: ['claude-code'], found: OFF })
    for (const answer of [false, null]) {
      stand.answer = (name) => (name === 'machines:turningOn' ? answer : undefined)
      me({ turnOn: [{ harness: 'claude-code', at: Date.now(), state: 'asked' }] })
      await until(() => turning().length > 0)
      await pause(200)
      expect(stand.turnedOn).toEqual([])
      expect(turning()).toEqual([{ harness: 'claude-code', state: 'working' }])
      stand.calls.length = 0
    }
    // Asked again once It answers, it is done
    stand.answer = null
    me({ turnOn: [{ harness: 'claude-code', at: Date.now(), state: 'asked' }] })
    await until(() => turning().some((t) => t.state === 'done'))
    expect(stand.turnedOn).toEqual(['claude-code'])
  })

  test('whose first answer from It was lost on the way is asked again a moment later, and the app’s command is run once', async () => {
    await start('socket', { wanted: ['claude-code'], found: OFF })
    // It takes the machine's word, and its answer never arrives
    let lost = 0
    stand.answer = (name) => {
      if (name !== 'machines:turningOn' || lost++ > 0) return undefined
      throw new Error('no connection')
    }
    const asked = performance.now()
    me({ turnOn: [{ harness: 'claude-code', at: Date.now(), state: 'asked' }] })
    await until(() => turning().some((t) => t.state === 'done'), 10_000)
    // Not in five minutes, when It would take the asking to have been cut short, but in a moment
    expect(performance.now() - asked).toBeLessThan(5000)
    expect(turning()).toEqual([
      { harness: 'claude-code', state: 'working' },
      { harness: 'claude-code', state: 'working' },
      { harness: 'claude-code', state: 'done' },
    ])
    // It still has it down as being turned on when its subscription says so, and that is not done again
    me({ turnOn: [{ harness: 'claude-code', at: Date.now(), state: 'working' }] })
    await pause(1500)
    expect(stand.turnedOn).toEqual(['claude-code'])
  })

  test('whose answers from It are all lost is asked again only while the asking is taken to be at work, and nothing is turned on', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    await start('socket', { wanted: ['claude-code'], found: OFF })
    stand.answer = (name) => {
      if (name === 'machines:turningOn') throw new Error('no connection')
      return undefined
    }
    const at = Date.now()
    me({ turnOn: [{ harness: 'claude-code', at, state: 'asked' }] })
    await pass(TURN_ON_MS / 1000)
    const asked = turning().length
    // A few times, each after a longer wait, and not once a second
    expect(asked).toBeGreaterThan(3)
    expect(asked).toBeLessThan(15)
    // Heard of again with each of It's reports, as asked still or as at work where a claim reached It, it is not begun again
    for (let report = 0; report < 5; report++) {
      me({ turnOn: [{ harness: 'claude-code', at, state: 'asked' }] })
      me({ turnOn: [{ harness: 'claude-code', at: at + 1000, state: 'working' }] })
      await pass(30)
    }
    expect(turning().length).toBe(asked)
    expect(stand.turnedOn).toEqual([])
    // Asked afresh by the person, once It answers again, it is done
    stand.answer = null
    me({ turnOn: [{ harness: 'claude-code', at: Date.now(), state: 'asked' }] })
    await pass(2)
    expect(stand.turnedOn).toEqual(['claude-code'])
  })

  test('that the machine could not turn back on says why to the site, and only a code in the log', async () => {
    const why = 'Claude Code refused to turn It’s add-on back on. Run `claude plugin enable it-bridge@it` in a terminal on that machine to see why.'
    stand.turnOnAnswer = { ok: false, why, code: 'refused' }
    await start('socket', { wanted: ['claude-code'], found: OFF })
    me({ turnOn: [{ harness: 'claude-code', at: Date.now(), state: 'asked' }] })
    await until(() => turning().some((t) => t.state === 'failed'))
    expect(turning().at(-1)).toEqual({ harness: 'claude-code', state: 'failed', why })
    expect(said).toContain('Claude Code: turn_on_failed: refused')
    expect(said.join('\n')).not.toContain('claude plugin enable')
  })

  test('is not turned on for an app the person has not chosen on this machine', async () => {
    await start('socket', { wanted: ['codex'], found: OFF })
    stand.watching.get('machines:me')!({ wanted: ['codex'], turnOn: [{ harness: 'claude-code', at: Date.now(), state: 'asked' }] })
    await until(() => turning().some((t) => t.state === 'failed'))
    expect(stand.turnedOn).toEqual([])
    expect(turning().at(-1)).toMatchObject({ harness: 'claude-code', state: 'failed', why: expect.stringContaining('not connected on this machine') })
  })
})

describe.skipIf(process.platform === 'win32')('a workspace started from It’s site', () => {
  const KEY = 'wtrip0000000000000000'
  const offer = (...clicks: Record<string, unknown>[]) => stand.watching.get('delivery:inboxPage')!(clicks)
  /** A start as It offers it: the workspace's own, for no conversation, with what the machine needs to begin it. */
  const startClick = (
    folder: string,
    over: { id?: string; key?: string; harness?: string; via?: 't3'; mode?: string; model?: string; effort?: string } = {},
  ) => ({
    id: over.id ?? 'start-1',
    artifact: `.${over.key ?? KEY}`,
    title: '',
    name: 'it:start',
    payload: JSON.stringify({
      workspace: over.key ?? KEY,
      harness: over.harness ?? 'codex',
      ...(over.via ? { via: over.via } : {}),
      folder,
      ...(over.mode ? { mode: over.mode } : {}),
      ...(over.model ? { model: over.model } : {}),
      ...(over.effort ? { effort: over.effort } : {}),
      prompt: 'Plan a week in Lisbon',
    }),
    at: Date.now(),
    attended: true,
    session: null,
    workspace: over.key ?? KEY,
  })
  const calls = (name: string) => stand.calls.filter((c) => c.name === name).map((c) => c.args)
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }
  /**
   * A stand-in for an agent app's own command: it notes where it ran, with what words, what of
   * It's it was given in its environment and on its input, and its process, and then works for as
   * long as the test says (`seconds`) before it ends with `code`.
   */
  const standInApp = (name: string, seconds = 0, code = 0) => {
    const bin = mkdtempSync(path.join(os.tmpdir(), 'it-app-bin-'))
    made.push(bin)
    writeFileSync(
      path.join(bin, name),
      [
        '#!/bin/sh',
        `n=$(ls ${bin} | grep -c given)`,
        `pwd > ${bin}/cwd-$n`,
        `echo "$@" > ${bin}/args-$n`,
        `echo "workspace=$IT_WORKSPACE for=$IT_WORKSPACE_FOR session=$IT_WORKSPACE_SESSION it=$IT_SESSION" > ${bin}/env-$n`,
        `cat > ${bin}/given-$n`,
        `echo $$ > ${bin}/pid-$n`,
        seconds ? `sleep ${seconds}` : ':',
        `exit ${code}`,
        '',
      ].join('\n'),
      { mode: 0o755 },
    )
    process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`
    const read = (what: string, n = 0) => (existsSync(path.join(bin, `${what}-${n}`)) ? readFileSync(path.join(bin, `${what}-${n}`), 'utf8') : '')
    return { bin, read, started: (n = 0) => read('pid', n).trim() !== '' }
  }
  // As the other runs' tests do: the processes the connector looks through on Linux are this test's own
  const readdir = fs.readdirSync
  beforeEach(() => {
    if (process.platform !== 'linux') return
    fs.readdirSync = ((where: unknown, ...args: unknown[]) => {
      const listed = (readdir as (...a: unknown[]) => (string | fs.Dirent)[])(where, ...args)
      if (where !== '/proc') return listed
      const parents = new Map<string, string>()
      for (const name of readdir('/proc')) {
        if (!/^\d+$/.test(name)) continue
        try {
          const stat = readFileSync(`/proc/${name}/stat`, 'utf8')
          parents.set(name, stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]!)
        } catch {}
      }
      const tree = new Set([String(process.pid)])
      for (let grew = true; grew; ) {
        grew = false
        for (const [pid, parent] of parents)
          if (!tree.has(pid) && tree.has(parent)) {
            tree.add(pid)
            grew = true
          }
      }
      return listed.filter((entry) => {
        const name = typeof entry === 'string' ? entry : entry.name
        return !/^\d+$/.test(name) || tree.has(name)
      })
    }) as typeof fs.readdirSync
    syncBuiltinESMExports()
  })
  afterEach(() => {
    fs.readdirSync = readdir
    syncBuiltinESMExports()
  })

  test('waits for no look at the agent apps before the connector listens, and reports what it can start from that look alone', async () => {
    // Every app's own command is slow to answer, as on a busy machine where It gives each a minute
    let answer: () => void = () => {}
    stand.detectHeld = new Promise((resolve) => (answer = resolve))
    stand.found = CONNECTED
    home = mkdtempSync(path.join(os.tmpdir(), 'it-connector-'))
    made.push(home)
    process.env.IT_HOME = home
    const had = new Set(process.listeners('SIGTERM'))
    const running = runConnector((line) => said.push(line), 0)
    // Listening, and answering add-ons, while the look is still under way
    await until(() => existsSync(infoFile()), 10_000)
    expect((await local<{ ok: boolean }>('/health'))?.ok).toBe(true)
    expect(stand.detecting).toBe(1)
    answer()
    await until(() => stand.watching.has('machines:me'))
    stand.watching.get('machines:me')!({ wanted: ['codex', 'pi'] })
    // What it can start came from the looks it takes anyway, as it starts and as the person's choice of apps arrives: none was taken for it.
    // The report made once the choice has arrived is waited for, and not the first that comes, which may be from before it
    const lastStarts = () => calls('machines:report').findLast((r) => Array.isArray(r.starts))?.starts
    await until(() => JSON.stringify(lastStarts()) === JSON.stringify(['codex', 'pi']), 10_000)
    await pause(1500)
    expect(stand.detecting).toBe(2)
    const stopper = process.listeners('SIGTERM').find((l) => !had.has(l)) as (signal: string) => void
    stopper('SIGTERM')
    await running
  })

  test('is asked for, and what the machine can start is reported, only where It takes workspaces', async () => {
    stand.takes = false
    await start()
    await settled()
    expect(stand.asking.get('delivery:inboxPage')).not.toHaveProperty('workspaces')
    expect(calls('machines:report').every((r) => !('starts' in r))).toBe(true)
    await stop?.()
    stop = null
    stand.takes = true
    stand.calls.length = 0
    stand.watching.clear()
    await start()
    await until(() => stand.asking.get('delivery:inboxPage')?.workspaces !== undefined)
    expect(stand.asking.get('delivery:inboxPage').workspaces).toEqual({ after: '' })
    // Codex and Pi, connected here at versions It starts
    await until(() => calls('machines:report').some((r) => Array.isArray(r.starts) && r.starts.length > 0))
    expect(calls('machines:report').findLast((r) => Array.isArray(r.starts))!.starts).toEqual(['codex', 'pi'])
  })

  /** Writes Codex's list of its models where the connector's Codex keeps it. */
  const codexList = (...slugs: string[]) =>
    writeFileSync(
      path.join(process.env.CODEX_HOME!, 'models_cache.json'),
      JSON.stringify({
        models: slugs.map((slug, priority) => ({
          slug,
          display_name: slug.toUpperCase(),
          visibility: 'list',
          priority,
          supported_reasoning_levels: [{ effort: 'high' }],
        })),
      }),
    )

  const PI_SAYS = { offer: { models: [{ id: 'local/llama', label: 'Llama' }], efforts: ['high'] } }

  test('what each start offers to choose is reported once, as each app says it, and again only when it changes', async () => {
    stand.models = { pi: PI_SAYS }
    await start('socket', { wanted: ['codex', 'pi'] }, () => codexList('gpt-6.2-sol'))
    // Said as soon as the look has found what this machine can start, and Pi has answered: never Codex's alone, which would take Pi's away
    await until(() => calls('workspaces:models').length > 0)
    const codex = { models: [{ id: 'gpt-6.2-sol', label: 'GPT-6.2-SOL', efforts: ['high'] }], efforts: ['high'] }
    expect(calls('workspaces:models')).toEqual([{ startModels: { codex, pi: PI_SAYS.offer }, asked: true }])
    const told = calls('workspaces:models').length
    // Another report, after another look, with nothing changed in what is offered: nothing more is said, and Pi, which is not started any more, is not told of
    const reported = calls('machines:report').length
    codexList('gpt-6.2-sol')
    wants(['codex', 'pi', 'claude-code'])
    await until(() => calls('machines:report').length > reported)
    await pause(300)
    expect(calls('workspaces:models')).toHaveLength(told)
    expect(stand.modelsAsked).toEqual(['pi'])
    // Codex's list changes, and with the next report it is said again
    codexList('gpt-6.2-sol', 'gpt-6-luna')
    wants(['codex', 'pi'])
    await until(() => calls('workspaces:models').length > told)
    expect(
      calls('workspaces:models')
        .at(-1)
        .startModels.codex.models.map((m: { id: string }) => m.id),
    ).toEqual(['gpt-6.2-sol', 'gpt-6-luna'])
  })

  test('where Codex’s list is missing or cannot be read, or an app does not answer, that is what is said, and no model is made up', async () => {
    stand.models = { pi: { why: 'late' } }
    await start('socket', { wanted: ['codex', 'pi'] }, () => writeFileSync(path.join(process.env.CODEX_HOME!, 'models_cache.json'), '{ not json'))
    await until(() => calls('workspaces:models').length > 0)
    await pause(300)
    const none = { models: [], efforts: [] }
    expect(calls('workspaces:models')).toEqual([{ startModels: { codex: { ...none, why: 'failed' }, pi: { ...none, why: 'late' } }, asked: true }])
    // With no list there at all, as before Codex is first run, it has none
    rmSync(path.join(process.env.CODEX_HOME!, 'models_cache.json'))
    wants(['codex', 'pi', 'claude-code'])
    await until(() => calls('workspaces:models').at(-1)!.startModels.codex.why === 'none')
    expect(calls('machines:report').findLast((r) => Array.isArray(r.starts))!.starts).toEqual(['codex', 'pi'])
  })

  test('an It from before it took all this is told what it takes, in the form it takes', async () => {
    stand.takes = Object.values(TAKES).filter((t) => t !== TAKES.machineModels)
    stand.models = { pi: PI_SAYS }
    await start('socket', { wanted: ['codex', 'pi'] }, () => codexList('gpt-6.2-sol'))
    await until(() => calls('workspaces:models').length > 0)
    expect(calls('workspaces:models')).toEqual([
      { startModels: { codex: { models: [{ id: 'gpt-6.2-sol', label: 'GPT-6.2-SOL', efforts: ['high'] }], efforts: ['high'] } } },
    ])
    expect(stand.modelsAsked).toEqual([])
  })

  test('and is told nothing where that would only say that there is nothing: it keeps what it has', async () => {
    stand.takes = Object.values(TAKES).filter((t) => t !== TAKES.machineModels)
    stand.t3.running = true
    await start('socket', { wanted: ['codex', 'claude-code'] }, () => codexList('gpt-6.2-sol'))
    await until(() => calls('machines:report').some((r) => r.starts?.includes('t3:claude-code')))
    await pause(500)
    expect(calls('workspaces:models')).toEqual([])
  })

  test('a thread of T3 Code offers what T3 Code says and never what the app itself does, and where T3 Code does not say, that', async () => {
    stand.t3.running = true
    await start('socket', { wanted: ['codex', 'claude-code'] }, () => codexList('gpt-6.2-sol'))
    await until(() => calls('workspaces:models').some((c) => c.startModels['t3:codex']))
    const none = { models: [], efforts: [] }
    const last = calls('workspaces:models').at(-1)!.startModels
    expect([last['t3:codex'], last['t3:claude-code']]).toEqual([
      { ...none, why: 'failed' },
      { ...none, why: 'failed' },
    ])
    expect(last.codex.models).toHaveLength(1)
  })

  test('the models T3 Code names for its threads are told as it names them, and an app it has none for has none', async () => {
    stand.t3.running = true
    const theirs = { models: [{ id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol (T3)' }], efforts: [] }
    stand.t3.offers = { offers: { codex: theirs } }
    await start('socket', { wanted: ['codex', 'claude-code'] }, () => codexList('gpt-6-luna'))
    await until(() => calls('workspaces:models').some((c) => c.startModels['t3:codex']))
    const last = calls('workspaces:models').at(-1)!.startModels
    expect([last['t3:codex'], last['t3:claude-code']]).toEqual([theirs, { models: [], efforts: [], why: 'none' }])
  })

  test('is run with the model and the effort chosen for it, and with neither where none was', async () => {
    const app = standInApp('codex')
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-folder-'))
    made.push(folder)
    await start('socket', { wanted: ['codex'] })
    await until(() => stand.asking.get('delivery:inboxPage')?.workspaces !== undefined)
    offer(startClick(folder, { model: 'gpt-6.2-sol', effort: 'high' }))
    await until(() => calls('workspaces:ended').length > 0, 20_000)
    expect(app.read('args')).toContain('-m gpt-6.2-sol -c model_reasoning_effort="high" -')
    // Said in the log only as chosen, never by name
    expect(said.join('\n')).toContain('with the model and effort chosen')
    expect(said.join('\n')).not.toContain('gpt-6.2-sol')
    offer(startClick(folder, { id: 'start-2', key: 'wplainplainplain0002' }))
    await until(() => calls('workspaces:ended').length > 1, 20_000)
    expect(app.read('args', 1)).not.toContain(' -m ')
    expect(app.read('args', 1)).not.toContain('model_reasoning_effort')
  }, 30_000)

  test('is claimed, begun, handed over and run with the app’s own command in its folder, the note on its input, and ended well', async () => {
    const app = standInApp('codex')
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-folder-'))
    made.push(folder)
    await start('socket', { wanted: ['codex'] })
    await until(() => stand.asking.get('delivery:inboxPage')?.workspaces !== undefined)
    offer(startClick(folder))
    await until(() => calls('workspaces:ended').length > 0, 20_000)
    // In this order, and the app only once It has the start down as handed over
    const order = stand.calls.map((c) => c.name).filter((n) => ['delivery:claim', 'workspaces:began', 'delivery:handedOff', 'workspaces:ended'].includes(n))
    expect(order).toEqual(['delivery:claim', 'workspaces:began', 'delivery:handedOff', 'workspaces:ended'])
    // Claimed for no conversation, since none is known
    expect(calls('delivery:claim')[0]).toEqual({ ids: ['start-1'] })
    const run = calls('workspaces:began')[0]!.run as string
    expect(calls('workspaces:began')[0]).toEqual({ key: KEY, run })
    expect(calls('delivery:handedOff')[0]).toEqual({ id: 'start-1', route: 'start' })
    expect(calls('workspaces:ended')[0]).toEqual({ key: KEY, run, outcome: 'ok', code: 0 })
    // Codex's own command, in the folder, with what It tells a started agent and the person's words on its input
    // By where each really is: macOS keeps its temporary folder behind a link, and a shell names the folder it is in by the link
    expect(realpathOf(app.read('cwd').trim())).toBe(realpathOf(folder))
    expect(app.read('args')).toMatch(/^exec --skip-git-repo-check /)
    expect(app.read('env').trim()).toBe(`workspace=${KEY} for=codex session= it=`)
    expect(app.read('given')).toContain('[It] The user started you from It')
    expect(app.read('given')).toContain('Plan a week in Lisbon')
    // Noted while it ran, and no longer; said in the journal, and in the log by ids and codes
    expect(existsSync(path.join(home, 'runs.json'))).toBe(false)
    const journal = readFileSync(path.join(home, 'journal.jsonl'), 'utf8')
    for (const event of ['start-claimed', 'start-began', 'start-handed', 'start-ran', 'start-ended']) expect(journal).toContain(`"event":"${event}"`)
    expect(said.join('\n')).not.toContain('Lisbon')
    expect(said.join('\n')).not.toContain(folder)
    // Its folder is the first this machine offers from now on
    await until(() => calls('workspaces:folders').some((f) => f.folders.some((x: { path: string }) => x.path === folder)))
  }, 30_000)

  test('with files is started with its agent told of them, and of how to write each out', async () => {
    const app = standInApp('codex')
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-folder-'))
    made.push(folder)
    await start('socket', { wanted: ['codex'] })
    await until(() => stand.asking.get('delivery:inboxPage')?.workspaces !== undefined)
    offer({ ...startClick(folder), files: [{ name: 'brief.pdf', type: 'application/pdf', bytes: 2048 }] })
    await until(() => calls('workspaces:ended').length > 0, 20_000)
    expect(app.read('given')).toContain('They sent a file with what they asked: "brief.pdf" (application/pdf')
    expect(app.read('given')).toContain('`it save start-1 <file>`')
  }, 30_000)

  test('of Claude Code is bound to the conversation It chooses for it before the app is started, and runs as that conversation', async () => {
    const app = standInApp('claude')
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-folder-'))
    made.push(folder)
    const { claudeSessionFor } = await import('./src/start')
    const session = claudeSessionFor(KEY)
    await start('socket', { wanted: ['claude-code'], found: [{ id: 'claude-code', version: '2.1.400', addon: 'connected' }] })
    await until(() => stand.asking.get('delivery:inboxPage')?.workspaces !== undefined)
    offer(startClick(folder, { harness: 'claude-code' }))
    await until(() => calls('workspaces:ended').length > 0, 20_000)
    const order = stand.calls.map((c) => c.name).filter((n) => ['workspaces:bind', 'workspaces:began'].includes(n))
    expect(order).toEqual(['workspaces:bind', 'workspaces:began'])
    expect(calls('workspaces:bind')[0]).toEqual({ key: KEY, harness: 'claude-code', conversation: session })
    expect(app.read('args')).toContain(`--print --session-id ${session}`)
    expect(app.read('env').trim()).toBe(`workspace=${KEY} for=claude-code session=${session} it=${session}`)
  }, 30_000)

  /** What It was told of the mode each run really had, in the order it was told. */
  const modesSaid = () => calls('machines:runNoted').map(({ for: of, why, mode, instead }) => ({ id: of.id, why, mode, instead }))
  /** A stand-in for an app's command, whose lines are given: `$n` is which run of it this is, from 0, and its arguments are kept. */
  const scripted = (name: string, ...lines: string[]) => {
    const bin = mkdtempSync(path.join(os.tmpdir(), 'it-app-bin-'))
    made.push(bin)
    const script = ['#!/bin/sh', `n=$(ls ${bin} | grep -c args)`, `echo "$@" > ${bin}/args-$n`, 'cat > /dev/null', ...lines, '']
    writeFileSync(path.join(bin, name), script.join('\n'), { mode: 0o755 })
    process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`
    return (n: number) => (existsSync(path.join(bin, `args-${n}`)) ? readFileSync(path.join(bin, `args-${n}`), 'utf8') : '')
  }
  /** What a stand-in for Claude Code does to begin its turn in Manual without a word: it writes the turn down in that mode, as Claude Code does. */
  const inManual = (
    folder: string,
    session: string,
    content = describeStart({ prompt: 'Plan a week in Lisbon', workspace: KEY, folder, app: 'claude-code' }),
  ) => {
    const row = {
      type: 'user',
      permissionMode: 'default',
      entrypoint: 'sdk-cli',
      timestamp: new Date(Date.now() + 60_000).toISOString(),
      message: { role: 'user', content },
    }
    const written = path.join(folder, `${session}.json`)
    writeFileSync(written, `${JSON.stringify(row)}\n`)
    const kept = `"$CLAUDE_CONFIG_DIR/projects/${folder.replace(/[^A-Za-z0-9]/g, '-')}"`
    return `mkdir -p ${kept}; cat ${written} > ${kept}/${session}.jsonl`
  }
  /** What a stand-in for Claude Code does as root: it refuses Bypass Permissions, and starts nothing. */
  const AS_ROOT =
    'case "$*" in *bypassPermissions*) echo "--dangerously-skip-permissions cannot be used with root/sudo privileges for security reasons"; exit 1;; esac'
  /** Something typed to a workspace whose conversation is closed, which reopens it. */
  const typedTo = (harness: string, conversation: string) => ({
    id: 'typed-1',
    artifact: `.${KEY}`,
    title: '',
    name: 'it:message',
    payload: '{"text":"Make it cheaper"}',
    at: Date.now() - 1000,
    attended: true,
    session: { harness, id: conversation },
    workspace: KEY,
  })
  const CLAUDE_ONLY = { wanted: ['claude-code'], found: [{ id: 'claude-code', version: '2.1.400', addon: 'connected' }] }

  test('of a Codex whose version could not be read says that Approve for me runs as Ask for approval', async () => {
    standInApp('codex')
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-folder-'))
    made.push(folder)
    await start('socket', { wanted: ['codex'], found: [{ id: 'codex', addon: 'connected' }] })
    await until(() => stand.asking.get('delivery:inboxPage')?.workspaces !== undefined)
    offer(startClick(folder, { mode: 'approve-for-me' }))
    await until(() => calls('workspaces:ended').length > 0, 20_000)
    expect(modesSaid()).toEqual([{ id: KEY, why: 'unreviewed', mode: 'approve-for-me', instead: 'ask' }])
    expect(calls('machines:runNoted')[0]!.run).toBe(calls('workspaces:began')[0]!.run)
  }, 30_000)

  test('of a Codex whose version could not be read, and whose requirements forbid Ask for approval too, names the mode chosen as the one refused', async () => {
    scripted('codex', 'if [ $n -lt 1 ]; then echo "this value cannot be used because requirements do not allow it"; exit 1; fi')
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-folder-'))
    made.push(folder)
    await start('socket', { wanted: ['codex'], found: [{ id: 'codex', addon: 'connected' }] })
    await until(() => stand.asking.get('delivery:inboxPage')?.workspaces !== undefined)
    offer(startClick(folder, { mode: 'approve-for-me' }))
    await until(() => calls('workspaces:ended').length > 0, 20_000)
    expect(modesSaid()).toEqual([
      { id: KEY, why: 'unreviewed', mode: 'approve-for-me', instead: 'ask' },
      { id: KEY, why: 'refused', mode: 'approve-for-me', instead: 'read-only' },
    ])
  }, 30_000)

  test('of a Codex whose requirements forbid the mode chosen, and the one below it, says which it runs in', async () => {
    const args = scripted('codex', 'if [ $n -lt 2 ]; then echo "this value cannot be used because requirements do not allow it"; exit 1; fi')
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-folder-'))
    made.push(folder)
    await start('socket', { wanted: ['codex'], found: [{ id: 'codex', version: '0.170.0', addon: 'connected' }] })
    await until(() => stand.asking.get('delivery:inboxPage')?.workspaces !== undefined)
    offer(startClick(folder, { mode: 'full-access' }))
    await until(() => calls('workspaces:ended').length > 0, 20_000)
    expect(calls('workspaces:ended')[0]).toMatchObject({ outcome: 'ok' })
    expect(args(2)).toContain('sandbox_mode="workspace-write"')
    // The mode the person chose is the one named each time, whatever was tried between
    expect(modesSaid()).toEqual([
      { id: KEY, why: 'refused', mode: 'full-access', instead: 'approve-for-me' },
      { id: KEY, why: 'refused', mode: 'full-access', instead: 'ask' },
    ])
  }, 30_000)

  test('of a Claude Code that refuses Bypass Permissions as root says which mode it runs in, and the start after it says so before it begins', async () => {
    const args = scripted('claude', AS_ROOT)
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-folder-'))
    made.push(folder)
    const { claudeSessionFor } = await import('./src/start')
    await start('socket', CLAUDE_ONLY)
    await until(() => stand.asking.get('delivery:inboxPage')?.workspaces !== undefined)
    offer(startClick(folder, { harness: 'claude-code', mode: 'bypassPermissions' }))
    await until(() => calls('workspaces:ended').length > 0, 20_000)
    expect([args(0), args(1)]).toEqual([expect.stringContaining('--permission-mode bypassPermissions'), expect.stringContaining('--permission-mode auto')])
    const refused = { why: 'refused', mode: 'bypassPermissions', instead: 'auto' }
    expect(modesSaid()).toEqual([{ id: claudeSessionFor(KEY), ...refused }])
    // Known by now to be refused here, it is not tried again, and is said all the same
    const next = 'wnext0000000000000002'
    offer(startClick(folder, { id: 'start-2', key: next, harness: 'claude-code', mode: 'bypassPermissions' }))
    await until(() => calls('workspaces:ended').length > 1, 20_000)
    expect(args(2)).toContain('--permission-mode auto')
    expect(modesSaid()[1]).toEqual({ id: claudeSessionFor(next), ...refused })
  }, 30_000)

  test('of a Claude Code that begins in Manual without a word, where Auto is not offered, says so, and the start after it asks for the mode below', async () => {
    const folder = realpathOf(mkdtempSync(path.join(os.tmpdir(), 'it-folder-')))
    made.push(folder)
    const { claudeSessionFor } = await import('./src/start')
    const session = claudeSessionFor(KEY)
    const args = scripted('claude', `if [ $n = 0 ]; then ${inManual(folder, session)}; sleep 2; fi`)
    await start('socket', CLAUDE_ONLY)
    await until(() => stand.asking.get('delivery:inboxPage')?.workspaces !== undefined)
    offer(startClick(folder, { harness: 'claude-code', mode: 'auto' }))
    // Said while the run goes on
    await until(() => modesSaid().length > 0, 20_000)
    expect(calls('workspaces:ended')).toEqual([])
    expect(modesSaid()).toEqual([{ id: session, why: 'refused', mode: 'auto', instead: 'default' }])
    await until(() => calls('workspaces:ended').length > 0, 20_000)
    offer(startClick(folder, { id: 'start-2', key: 'wnext0000000000000002', harness: 'claude-code', mode: 'auto' }))
    await until(() => calls('workspaces:ended').length > 1, 20_000)
    expect(args(1)).toContain('--permission-mode acceptEdits')
    expect(modesSaid()[1]).toMatchObject({ why: 'refused', mode: 'auto', instead: 'acceptEdits' })
  }, 40_000)

  test('of Claude Code with one model, which begins in Manual where Auto was asked for, has Auto asked for all the same with another model', async () => {
    const folder = realpathOf(mkdtempSync(path.join(os.tmpdir(), 'it-folder-')))
    made.push(folder)
    const { claudeSessionFor } = await import('./src/start')
    const other = '11111111-2222-4333-8444-000000000005'
    const args = scripted(
      'claude',
      `if [ $n = 0 ]; then ${inManual(folder, claudeSessionFor(KEY))}; fi`,
      `if [ $n = 4 ]; then ${inManual(folder, other, `${WOKEN_MARK} …`)}; fi`,
    )
    await start('socket', CLAUDE_ONLY, () => noteConversation({ harness: 'claude-code', id: other }, folder))
    await until(() => stand.asking.get('delivery:inboxPage')?.workspaces !== undefined)
    const models = ['haiku', 'opus', undefined, 'haiku']
    for (const [n, model] of models.entries()) {
      offer(
        startClick(folder, { id: `start-${n}`, key: n ? `wnext000000000000000${n}` : KEY, harness: 'claude-code', mode: 'auto', ...(model ? { model } : {}) }),
      )
      await until(() => calls('workspaces:ended').length > n, 20_000)
    }
    expect(models.map((_, n) => /--permission-mode (\S+)/.exec(args(n))?.[1])).toEqual(['auto', 'auto', 'auto', 'acceptEdits'])
    // Said of the starts with that model alone
    expect(modesSaid()).toEqual([
      { id: claudeSessionFor(KEY), why: 'refused', mode: 'auto', instead: 'default' },
      { id: claudeSessionFor('wnext0000000000000003'), why: 'refused', mode: 'auto', instead: 'acceptEdits' },
    ])
    // Nor is what is seen of a conversation It reopens, whose model It does not know, taken to hold for a start that names none
    offer(typedTo('claude-code', other))
    await until(() => calls('machines:runEnded').length > 0, 20_000)
    expect(modesSaid()[2]).toEqual({ id: other, why: 'refused', mode: 'auto', instead: 'default' })
    offer(startClick(folder, { id: 'start-5', key: 'wnext0000000000000005', harness: 'claude-code', mode: 'auto' }))
    await until(() => calls('workspaces:ended').length > 4, 20_000)
    expect(args(5)).toContain('--permission-mode auto')
    expect(modesSaid()).toHaveLength(3)
  }, 60_000)

  test('of a Claude Code that refuses Bypass Permissions as root, and then begins in Manual where Auto was asked for, names the mode chosen each time', async () => {
    const folder = realpathOf(mkdtempSync(path.join(os.tmpdir(), 'it-folder-')))
    made.push(folder)
    const { claudeSessionFor } = await import('./src/start')
    const session = claudeSessionFor(KEY)
    scripted('claude', AS_ROOT, inManual(folder, session))
    await start('socket', CLAUDE_ONLY)
    await until(() => stand.asking.get('delivery:inboxPage')?.workspaces !== undefined)
    offer(startClick(folder, { harness: 'claude-code', mode: 'bypassPermissions' }))
    await until(() => calls('workspaces:ended').length > 0, 20_000)
    expect(modesSaid()).toEqual([
      { id: session, why: 'refused', mode: 'bypassPermissions', instead: 'auto' },
      { id: session, why: 'refused', mode: 'bypassPermissions', instead: 'default' },
    ])
  }, 30_000)

  test('whose conversation is reopened in a mode two below the one chosen, by a Claude Code that refuses the first as root and gives Manual for the second, names the mode chosen each time', async () => {
    const folder = realpathOf(mkdtempSync(path.join(os.tmpdir(), 'it-folder-')))
    made.push(folder)
    const session = '11111111-2222-4333-8444-000000000005'
    const args = scripted('claude', AS_ROOT, inManual(folder, session, `${WOKEN_MARK} …`))
    stand.answer = (name) => (name === 'machines:runBegan' ? { stopped: false, mode: 'bypassPermissions' } : undefined)
    await start('socket', CLAUDE_ONLY, () => noteConversation({ harness: 'claude-code', id: session }, folder))
    await until(() => stand.asking.get('delivery:inboxPage')?.workspaces !== undefined)
    offer(typedTo('claude-code', session))
    await until(() => calls('machines:runEnded').length > 0, 20_000)
    expect(args(1)).toContain('--permission-mode auto')
    expect(modesSaid()).toEqual([
      { id: session, why: 'refused', mode: 'bypassPermissions', instead: 'auto' },
      { id: session, why: 'refused', mode: 'bypassPermissions', instead: 'default' },
    ])
  }, 30_000)

  test('whose conversation is reopened by a Codex whose requirements forbid the mode chosen, and the one below it, names the mode chosen each time', async () => {
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-folder-'))
    made.push(folder)
    scripted('codex', 'if [ $n -lt 2 ]; then echo "this value cannot be used because requirements do not allow it"; exit 1; fi')
    stand.answer = (name) => (name === 'machines:runBegan' ? { stopped: false, mode: 'full-access' } : undefined)
    await start('socket', { wanted: ['codex'], found: [{ id: 'codex', version: '0.170.0', addon: 'connected' }] }, () =>
      noteConversation({ harness: 'codex', id: 'thread-5' }, folder),
    )
    stand.closed.add('thread-5')
    await until(() => stand.asking.get('delivery:inboxPage')?.workspaces !== undefined)
    offer(typedTo('codex', 'thread-5'))
    await until(() => calls('machines:runEnded').length > 0, 20_000)
    expect(modesSaid()).toEqual([
      { id: 'thread-5', why: 'refused', mode: 'full-access', instead: 'approve-for-me' },
      { id: 'thread-5', why: 'refused', mode: 'full-access', instead: 'ask' },
    ])
  }, 30_000)

  test('whose conversation is reopened by a Codex whose version could not be read, and whose requirements forbid Ask for approval too, names the mode chosen as the one refused', async () => {
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-folder-'))
    made.push(folder)
    scripted('codex', 'if [ $n -lt 1 ]; then echo "this value cannot be used because requirements do not allow it"; exit 1; fi')
    stand.answer = (name) => (name === 'machines:runBegan' ? { stopped: false, mode: 'approve-for-me' } : undefined)
    await start('socket', { wanted: ['codex'], found: [{ id: 'codex', addon: 'connected' }] }, () =>
      noteConversation({ harness: 'codex', id: 'thread-5' }, folder),
    )
    stand.closed.add('thread-5')
    await until(() => stand.asking.get('delivery:inboxPage')?.workspaces !== undefined)
    offer(typedTo('codex', 'thread-5'))
    await until(() => calls('machines:runEnded').length > 0, 20_000)
    expect(modesSaid()).toEqual([
      { id: 'thread-5', why: 'unreviewed', mode: 'approve-for-me', instead: 'ask' },
      { id: 'thread-5', why: 'refused', mode: 'approve-for-me', instead: 'read-only' },
    ])
  }, 30_000)

  test('that runs in the mode chosen says nothing of its mode', async () => {
    standInApp('codex')
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-folder-'))
    made.push(folder)
    await start('socket', { wanted: ['codex'], found: [{ id: 'codex', version: '0.170.0', addon: 'connected' }] })
    await until(() => stand.asking.get('delivery:inboxPage')?.workspaces !== undefined)
    offer(startClick(folder, { mode: 'full-access' }))
    await until(() => calls('workspaces:ended').length > 0, 20_000)
    expect(modesSaid()).toEqual([])
  }, 30_000)

  test('that its time limit ends is noted as cut off, so that its conversation is told so when it is next reopened', async () => {
    stand.startQuiet = 300
    standInApp('claude', 30)
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-folder-'))
    made.push(folder)
    const { claudeSessionFor } = await import('./src/start')
    await start('socket', CLAUDE_ONLY)
    await until(() => stand.asking.get('delivery:inboxPage')?.workspaces !== undefined)
    offer(startClick(folder, { harness: 'claude-code' }))
    await until(() => calls('workspaces:ended').length > 0, 20_000)
    expect(calls('workspaces:ended')[0]).toMatchObject({ outcome: 'failed', failure: 'timed_out' })
    expect(readJson(path.join(home, 'cut-off.json'))).toEqual([`claude-code:${claudeSessionFor(KEY)}`])
  }, 30_000)

  test('of Claude Code that has ended leaves its conversation closed: the first click on the page it made reopens it, and does not wait until its file has been quiet', async () => {
    const app = standInApp('claude', 1)
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-folder-'))
    made.push(folder)
    const { claudeSessionFor } = await import('./src/start')
    const session = claudeSessionFor(KEY)
    await start('socket', { wanted: ['claude-code'], found: [{ id: 'claude-code', version: '2.1.400', addon: 'connected' }] })
    stand.watching.get('machines:me')!({ wanted: ['claude-code'], wakes: [{ harness: 'claude-code', since: Date.now() - 60_000 }] })
    await until(() => stand.asking.get('delivery:inboxPage')?.workspaces !== undefined)
    offer(startClick(folder, { harness: 'claude-code' }))
    await until(() => app.started(), 20_000)
    offer()
    // What Claude Code writes of the conversation as it works, and the add-on inside it, which asks for clicks until the run is over
    const projects = path.join(process.env.CLAUDE_CONFIG_DIR!, 'projects', 'here')
    mkdirSync(projects, { recursive: true })
    writeFileSync(path.join(projects, `${session}.jsonl`), '{"type":"user"}\n')
    const addon = { api: 1, version: ADDONS['claude-code']!.build, delivery: true, idle: true }
    await local(`/clicks?harness=claude-code&session=${session}`, { method: 'POST', body: { instance: 'the-run', addon } })
    await until(() => calls('workspaces:ended').length > 0, 20_000)
    const at = performance.now()
    offer({
      id: 'click-1',
      artifact: 'page-1',
      title: 'A page',
      name: 'pick',
      payload: '{}',
      at: Date.now(),
      attended: true,
      session: { harness: 'claude-code', id: session },
    })
    await until(() => app.read('given', 1).length > 0, 25_000)
    expect(performance.now() - at).toBeLessThan(12_000)
    expect(app.read('args', 1)).toContain(`--resume ${session}`)
    expect(app.read('given', 1)).toContain('[action click-1]')
  }, 60_000)

  test('in a folder that is not there yet is started there, the folder made with every folder above it that was missing', async () => {
    const app = standInApp('codex')
    const parent = mkdtempSync(path.join(os.tmpdir(), 'it-folder-'))
    made.push(parent)
    const folder = path.join(parent, 'new', 'project')
    await start('socket', { wanted: ['codex'] })
    await until(() => stand.asking.get('delivery:inboxPage')?.workspaces !== undefined)
    offer(startClick(folder))
    await until(() => calls('workspaces:ended').length > 0, 20_000)
    expect(calls('workspaces:ended')[0]).toMatchObject({ key: KEY, outcome: 'ok' })
    expect(fs.statSync(folder).isDirectory()).toBe(true)
    // By where each really is: macOS keeps its temporary folder behind a link, and a shell names the folder it is in by the link
    expect(realpathOf(app.read('cwd').trim())).toBe(realpathOf(folder))
    // Said in the log by the workspace's id, and never by the folder
    expect(said.some((line) => line.includes('folder was made'))).toBe(true)
    expect(said.join('\n')).not.toContain(folder)
  }, 30_000)

  test('where something that is no folder is at its folder’s path, or its folder’s path is not one It takes, is ended as failed and makes no folder', async () => {
    const app = standInApp('codex')
    const parent = mkdtempSync(path.join(os.tmpdir(), 'it-folder-'))
    made.push(parent)
    const file = path.join(parent, 'a-file')
    writeFileSync(file, 'not a folder')
    await start('socket', { wanted: ['codex'] })
    await until(() => stand.asking.get('delivery:inboxPage')?.workspaces !== undefined)
    offer(startClick(file))
    await until(() => calls('workspaces:ended').length > 0, 20_000)
    expect(calls('workspaces:ended')[0]).toMatchObject({ key: KEY, outcome: 'failed', failure: 'folder_gone' })
    expect(readFileSync(file, 'utf8')).toBe('not a folder')
    expect(app.started()).toBe(false)
    offer(startClick(path.join(parent, 'never', 'x'.repeat(5000)), { id: 'start-2', key: 'wother000000000000000' }))
    await until(() => calls('workspaces:ended').length > 1, 20_000)
    expect(calls('workspaces:ended')[1]).toMatchObject({ key: 'wother000000000000000', outcome: 'failed', failure: 'invalid' })
    expect(existsSync(path.join(parent, 'never'))).toBe(false)
  }, 30_000)

  test('of an app too old to start is refused before any folder is made for it', async () => {
    const app = standInApp('codex')
    const parent = mkdtempSync(path.join(os.tmpdir(), 'it-folder-'))
    made.push(parent)
    await start('socket', { wanted: ['codex'], found: [...CONNECTED.filter((h) => h.id !== 'codex'), { id: 'codex', version: '0.1.0', addon: 'connected' }] })
    await until(() => stand.asking.get('delivery:inboxPage')?.workspaces !== undefined)
    offer(startClick(path.join(parent, 'never', 'made')))
    await until(() => calls('workspaces:ended').length > 0, 20_000)
    expect(calls('workspaces:ended')[0]).toMatchObject({ key: KEY, outcome: 'failed', failure: 'too_old' })
    expect(existsSync(path.join(parent, 'never'))).toBe(false)
    expect(app.started()).toBe(false)
  }, 30_000)

  test('that its app refuses, or whose folder is gone, is ended as failed with why, so that it is never offered again', async () => {
    standInApp('codex')
    await start('socket', { wanted: ['codex'] })
    await until(() => stand.asking.get('delivery:inboxPage')?.workspaces !== undefined)
    offer(startClick('/no/such/folder/anywhere'))
    await until(() => calls('workspaces:ended').length > 0, 20_000)
    expect(calls('workspaces:ended')[0]).toMatchObject({ key: KEY, outcome: 'failed', failure: 'folder_gone' })
    // And one whose app ends badly is said to have, by a code
    const app = standInApp('codex', 0, 3)
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-folder-'))
    made.push(folder)
    offer(startClick(folder, { id: 'start-2', key: 'wother000000000000000' }))
    await until(() => calls('workspaces:ended').length > 1, 20_000)
    expect(app.started()).toBe(true)
    // With the app's own exit code
    expect(calls('workspaces:ended')[1]).toMatchObject({ key: 'wother000000000000000', outcome: 'failed', failure: 'exited', code: 3 })
  }, 30_000)

  test('whose app the person disconnects between the claim and the run is ended as failed, and the app is never started', async () => {
    const app = standInApp('codex')
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-folder-'))
    made.push(folder)
    let claimed: (() => void) | null = null
    stand.answer = (name, args) => (name === 'delivery:claim' ? new Promise((r) => (claimed = () => r(args.ids))) : undefined)
    await start('socket', { wanted: ['codex'] })
    await until(() => stand.asking.get('delivery:inboxPage')?.workspaces !== undefined)
    offer(startClick(folder))
    await until(() => claimed !== null)
    wants(['pi'])
    claimed!()
    await until(() => calls('workspaces:ended').length > 0, 20_000)
    expect(calls('workspaces:ended')[0]).toMatchObject({ key: KEY, outcome: 'failed', failure: 'unsupported' })
    expect(calls('workspaces:began')).toEqual([])
    expect(app.started()).toBe(false)
  }, 30_000)

  test('offered again while its run goes on is not started a second time, nor taken', async () => {
    const app = standInApp('codex', 120)
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-folder-'))
    made.push(folder)
    await start('socket', { wanted: ['codex'] })
    await until(() => stand.asking.get('delivery:inboxPage')?.workspaces !== undefined)
    offer(startClick(folder))
    await until(() => app.started(), 20_000)
    offer(startClick(folder), startClick(folder, { id: 'start-again' }))
    await pause(1500)
    expect(app.started(1)).toBe(false)
    expect(calls('delivery:claim').flatMap((c) => c.ids)).toEqual(['start-1'])
  }, 30_000)

  test('is ended as a reopened run is when the person stops it, and its ending is said to be the stop', async () => {
    const app = standInApp('codex', 120)
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-folder-'))
    made.push(folder)
    await start('socket', { wanted: ['codex'] })
    await until(() => stand.asking.get('delivery:inboxPage')?.workspaces !== undefined)
    offer(startClick(folder))
    await until(() => app.started(), 20_000)
    const run = calls('workspaces:began')[0]!.run as string
    const pid = Number(app.read('pid'))
    // A stop of another run is not this one's; the stop of this run, under the workspace's id, ends it
    stand.watching.get('machines:me')!({ wanted: ['codex'], runs: [{ harness: 'codex', sessionId: KEY, stop: true, run: 'another-run' }] })
    await pause(500)
    expect(alive(pid)).toBe(true)
    stand.watching.get('machines:me')!({ wanted: ['codex'], runs: [{ harness: 'codex', sessionId: KEY, stop: true, run }] })
    await until(() => calls('workspaces:ended').length > 0, 20_000)
    expect(calls('workspaces:ended')[0]).toEqual({ key: KEY, run, outcome: 'stopped' })
    expect(alive(pid)).toBe(false)
    // It is not told this run is over the way a run left from before is, as the other run It named is: its own ending says so
    expect(calls('machines:runEnded').map((r) => r.run)).toEqual(['another-run'])
  }, 30_000)

  test('ends with the service, and It is told before the connector goes', async () => {
    const app = standInApp('codex', 120)
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-folder-'))
    made.push(folder)
    await start('socket', { wanted: ['codex'] })
    await until(() => stand.asking.get('delivery:inboxPage')?.workspaces !== undefined)
    offer(startClick(folder))
    await until(() => app.started(), 20_000)
    const pid = Number(app.read('pid'))
    await stop?.()
    stop = null
    expect(alive(pid)).toBe(false)
    expect(calls('workspaces:ended')).toMatchObject([{ key: KEY, outcome: 'ok' }])
  }, 30_000)

  for (const [what, takes] of [
    ['is said to have been cut off before it is said to have ended', true],
    ['is said only to have ended to an It that does not take the word that it was cut off', false],
  ] as const)
    test(`a run in a known conversation that ends with the service ${what}`, async () => {
      const app = standInApp('codex', 120)
      const folder = mkdtempSync(path.join(os.tmpdir(), 'it-folder-'))
      made.push(folder)
      if (!takes) stand.takes = Object.values(TAKES).filter((t) => t !== TAKES.turnCut)
      await start('socket', { wanted: ['codex'] })
      await until(() => stand.asking.get('delivery:inboxPage')?.workspaces !== undefined)
      offer(startClick(folder))
      await until(() => app.started(), 20_000)
      await local('/heard', { method: 'POST', body: { workspace: KEY, harness: 'codex', session: 'thread-9' } })
      await stop?.()
      stop = null
      const told = stand.calls.filter((c) => c.name === 'workspaces:ended' || (c.name === 'turns:say' && c.args.cut))
      expect(told.map((c) => c.name)).toEqual(takes ? ['turns:say', 'workspaces:ended'] : ['workspaces:ended'])
      if (takes) expect(told[0]!.args).toEqual({ for: { harness: 'codex', id: 'thread-9' }, cut: true })
      // Its conversation is owed the word either way, and It is owed none any more
      expect(JSON.parse(readFileSync(path.join(home, 'cut-off.json'), 'utf8'))).toEqual(['codex:thread-9'])
    }, 30_000)

  test('a conversation that the connector before this one could not say was cut off is said to be as this one starts, once', async () => {
    await start('socket', { wanted: ['codex'] }, (home) =>
      writeFileSync(path.join(home, 'cut-off.json'), JSON.stringify(['codex:thread-1', { key: 'codex:thread-2', untold: true }])),
    )
    const cut = () => calls('turns:say').filter((c) => c.cut)
    await until(() => cut().length > 0, 20_000)
    await until(() => JSON.stringify(readJson(path.join(home, 'cut-off.json'))) === JSON.stringify(['codex:thread-1', 'codex:thread-2']))
    expect(cut()).toEqual([{ for: { harness: 'codex', id: 'thread-2' }, cut: true }])
  }, 30_000)

  test('a run of a workspace that a connector which died left running is ended as the connector starts, and It is told it is over', async () => {
    standInApp('codex')
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-folder-'))
    made.push(folder)
    const left = spawn('sh', ['-c', 'exec sleep 300'], { detached: true, stdio: 'ignore', env: { ...process.env, IT_WORKSPACE: KEY, IT_RUN: 'run-before' } })
    left.unref()
    await until(() => identity([left.pid!]).get(left.pid!) !== undefined)
    await start('socket', { wanted: ['codex'] }, (home) =>
      writeFileSync(
        path.join(home, 'runs.json'),
        JSON.stringify({
          [`codex:${KEY}`]: {
            pid: left.pid,
            since: identity([left.pid!]).get(left.pid!),
            told: SINCE_TOLD,
            run: 'run-before',
            workspace: KEY,
            click: 'start-1',
          },
        }),
      ),
    )
    expect(alive(left.pid!)).toBe(false)
    await until(() => calls('workspaces:ended').length > 0, 20_000)
    expect(calls('workspaces:ended')[0]).toEqual({ key: KEY, run: 'run-before', outcome: 'ok' })
    // Said by its workspace to have been cut off, and first: its conversation was not known here
    const told = stand.calls.filter((c) => c.name === 'workspaces:ended' || (c.name === 'turns:say' && c.args.cut))
    expect(told[0]).toMatchObject({ name: 'turns:say', args: { for: { harness: 'codex', id: KEY }, cut: true } })
    // No conversation is owed a word for it: none was known
    expect(existsSync(path.join(home, 'cut-off.json')) ? readFileSync(path.join(home, 'cut-off.json'), 'utf8') : '').not.toContain(KEY)
  }, 30_000)

  test('a start that was handed over and never ran before a crash is ended as cut off where the app names its own conversation, and never started', async () => {
    const app = standInApp('codex')
    await start('socket', { wanted: ['codex'] }, (home) =>
      writeFileSync(
        path.join(home, 'journal.jsonl'),
        [
          { t: 1, event: 'start-claimed', id: 'start-1', workspace: KEY },
          { t: 2, event: 'start-began', id: 'start-1', workspace: KEY, run: 'run-1', harness: 'codex' },
          { t: 3, event: 'start-handed', id: 'start-1' },
        ]
          .map((e) => JSON.stringify(e))
          .join('\n'),
      ),
    )
    await until(() => calls('workspaces:ended').length > 0, 10_000)
    expect(calls('workspaces:ended')[0]).toEqual({ key: KEY, run: 'run-1', outcome: 'failed', failure: 'cut_off' })
    expect(app.started()).toBe(false)
    expect(calls('workspaces:began')).toEqual([])
  }, 30_000)

  test('a Claude Code start that was handed over and never ran before a crash is begun again under the conversation It named, once', async () => {
    const app = standInApp('claude')
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-folder-'))
    made.push(folder)
    const { claudeSessionFor } = await import('./src/start')
    const click = startClick(folder, { harness: 'claude-code' })
    stand.answer = (name) => (name === 'delivery:get' ? { ...click, delivery: 'handed_off' } : undefined)
    await start('socket', { wanted: ['claude-code'], found: [{ id: 'claude-code', version: '2.1.400', addon: 'connected' }] }, (home) =>
      writeFileSync(
        path.join(home, 'journal.jsonl'),
        [
          { t: 2, event: 'start-began', id: 'start-1', workspace: KEY, run: 'run-1', harness: 'claude-code' },
          { t: 3, event: 'start-handed', id: 'start-1' },
        ]
          .map((e) => JSON.stringify(e))
          .join('\n'),
      ),
    )
    await until(() => calls('workspaces:ended').length > 0, 20_000)
    expect(app.read('args')).toContain(`--session-id ${claudeSessionFor(KEY)}`)
    expect(app.started(1)).toBe(false)
    expect(calls('workspaces:began')).toHaveLength(1)
    expect(calls('workspaces:ended')[0]).toMatchObject({ key: KEY, outcome: 'ok' })
    // And the next connector finds nothing left to do for it
    expect(readFileSync(path.join(home, 'journal.jsonl'), 'utf8')).toContain('"event":"start-ended"')
  }, 30_000)

  test('a run whose ending the journal has and It was never told of is told as the next connector starts, once', async () => {
    await start('socket', { wanted: ['codex'] }, (home) =>
      writeFileSync(
        path.join(home, 'journal.jsonl'),
        `${JSON.stringify({ t: 1, event: 'start-ran', id: 'start-1', workspace: KEY, run: 'run-1', outcome: 'failed', failure: 'exited', code: '3' })}\n`,
      ),
    )
    await until(() => calls('workspaces:ended').length > 0, 10_000)
    expect(calls('workspaces:ended')[0]).toEqual({ key: KEY, run: 'run-1', outcome: 'failed', failure: 'exited', code: 3 })
    await until(() => readFileSync(path.join(home, 'journal.jsonl'), 'utf8').includes('"event":"start-ended"'))
    await pause(1500)
    expect(calls('workspaces:ended')).toHaveLength(1)
  }, 30_000)

  test('what is typed to a workspace reopens its conversation where Auto-wake is off, in the words for that, and never beside its own run', async () => {
    const app = standInApp('codex', 2)
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-folder-'))
    made.push(folder)
    await start('socket', { wanted: ['codex'] }, () => {
      noteConversation({ harness: 'codex', id: 'thread-5' }, folder)
      noteConversation({ harness: 'codex', id: 'thread-9' }, folder)
    })
    stand.closed.add('thread-5')
    stand.closed.add('thread-9')
    await until(() => stand.asking.get('delivery:inboxPage')?.workspaces !== undefined)
    // Started, and its agent says through `it` which conversation it is: what is typed to that conversation waits for the run
    offer(startClick(folder, { key: 'wnine000000000000000' }))
    await until(() => app.started(), 20_000)
    await local('/heard', { method: 'POST', body: { workspace: 'wnine000000000000000', harness: 'codex', session: 'thread-9' } })
    const typed = (id: string, thread: string, key: string) => ({
      id,
      artifact: `.${key}`,
      title: '',
      name: 'it:message',
      payload: '{"text":"Make it cheaper"}',
      at: Date.now() - 1000,
      attended: true,
      session: { harness: 'codex', id: thread },
      workspace: key,
    })
    offer(typed('typed-9', 'thread-9', 'wnine000000000000000'))
    await pause(1200)
    expect(app.started(1)).toBe(false)
    await until(() => calls('workspaces:ended').length > 0, 20_000)
    // Another workspace's conversation, closed, with Auto-wake off for Codex, is reopened for what was typed to it
    offer(typed('typed-5', 'thread-5', KEY))
    await until(() => app.read('given', 1).length > 0, 20_000)
    expect(app.read('args', 1)).toContain('thread-5')
    expect(app.read('given', 1)).toContain('typed this to you in It')
    expect(app.read('given', 1)).toContain('Make it cheaper')
    // And so does what the small page of a call its agent made sent, in the words for that
    offer({
      id: 'answer-5',
      artifact: `.${KEY}`,
      title: '',
      name: 'may',
      payload: JSON.stringify({ week: 19 }),
      at: Date.now() - 1000,
      attended: true,
      session: { harness: 'codex', id: 'thread-5' },
      workspace: KEY,
      call: { sentence: 'Which week suits you?' },
    })
    await until(() => app.read('given', 2).length > 0, 20_000)
    expect(app.read('given', 2)).toContain(
      'The small page of your call in It, in the workspace this conversation is, sent this just after someone used it: may {"week":19}',
    )
    expect(app.read('given', 2)).toContain('The call was "Which week suits you?", and it is closed now.')
  }, 40_000)

  test('as a thread of T3 Code is launched there, bound to the conversation T3 Code begins in it, and that conversation’s clicks go to the thread', async () => {
    const parent = mkdtempSync(path.join(os.tmpdir(), 'it-folder-'))
    made.push(parent)
    // In a folder that is not there yet, which is made for it
    const folder = path.join(parent, 'a', 'trip')
    stand.t3.running = true
    stand.t3.conversations.set('thread-launched', { harness: 'codex', id: 'thread-77' })
    await start('socket', { wanted: ['codex'] })
    await until(() => stand.asking.get('delivery:inboxPage')?.workspaces !== undefined)
    // What the machine can start includes Codex in T3 Code
    await until(() => calls('machines:report').some((r) => Array.isArray(r.starts) && r.starts.includes('t3:codex')))
    offer(startClick(folder, { via: 't3', mode: 'ask' }))
    await until(() => calls('workspaces:bind').length > 0, 20_000)
    expect(stand.t3.launches[0]).toMatchObject({ harness: 'codex', folder, workspace: KEY, mode: 'ask', title: 'Plan a week in Lisbon' })
    expect(String(stand.t3.launches[0]!.text)).toContain('[It] The user started you from It')
    expect(fs.statSync(folder).isDirectory()).toBe(true)
    expect(calls('workspaces:ended')[0]).toMatchObject({ key: KEY, outcome: 'ok' })
    expect(calls('workspaces:bind')[0]).toEqual({ key: KEY, harness: 'codex', conversation: 'thread-77' })
    await until(() => readJson<Record<string, string>>(path.join(home, 't3-threads.json'))?.['codex:thread-77'] === 'thread-launched')
    await until(() => !existsSync(path.join(home, 't3-launched.json')))
    // A stop It names by the workspace's id, as it may in the moment before it has the conversation, still goes to the thread
    stand.watching.get('machines:me')!({ wanted: ['codex'], stops: [] })
    stand.watching.get('machines:me')!({ wanted: ['codex'], stops: [{ harness: 'codex', sessionId: KEY, at: Date.now() }] })
    await until(() => stand.t3.stops.length > 0)
    expect(stand.t3.stops[0]!.thread).toBe('thread-launched')
  }, 30_000)

  test('as a thread of T3 Code whose app takes a while to begin is bound within a second or two of its conversation being there', async () => {
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-folder-'))
    made.push(folder)
    stand.t3.running = true
    await start('socket', { wanted: ['codex'] })
    await until(() => stand.asking.get('delivery:inboxPage')?.workspaces !== undefined)
    offer(startClick(folder, { via: 't3' }))
    await until(() => calls('workspaces:ended').length > 0, 20_000)
    // Handed over, it is no longer offered: left on offer here, it would be taken again every second, which It itself never gives twice
    offer()
    await pause(8000)
    expect(calls('workspaces:bind')).toEqual([])
    const at = performance.now()
    stand.t3.conversations.set('thread-launched', { harness: 'codex', id: 'thread-78' })
    await until(() => calls('workspaces:bind').length > 0, 20_000)
    expect(performance.now() - at).toBeLessThan(4000)
    // Once, and it is looked for no more
    await pause(2500)
    expect(calls('workspaces:bind')).toEqual([{ key: KEY, harness: 'codex', conversation: 'thread-78' }])
  }, 60_000)

  test('as a thread of T3 Code that gives no session is asked after less and less often from the start, since each look runs T3 Code’s own command again', async () => {
    stand.t3.running = true
    stand.t3.refusal = 'its own command ended with code 1'
    await start('socket', { wanted: ['codex'] }, (home) =>
      writeFileSync(path.join(home, 't3-launched.json'), JSON.stringify({ [KEY]: { harness: 'codex', thread: 'thread-launched', at: Date.now() } })),
    )
    // Looked for at once, and one, three and seven seconds after
    await pause(3800)
    stand.t3.conversations.set('thread-launched', { harness: 'codex', id: 'thread-80' })
    await pause(2200)
    expect(calls('workspaces:bind')).toEqual([])
    await until(() => calls('workspaces:bind').length > 0, 6000)
  }, 60_000)

  test('as a thread of T3 Code that was launched long ago is asked after seldom, and at once when a command of its agent’s shows that the thread runs its conversation', async () => {
    stand.t3.running = true
    await start('socket', { wanted: ['codex'] }, (home) =>
      writeFileSync(
        path.join(home, 't3-launched.json'),
        JSON.stringify({ [KEY]: { harness: 'codex', thread: 'thread-launched', at: Date.now() - 10 * 60_000 } }),
      ),
    )
    // Looked for at once, and one, three and seven seconds after: the next look is eight seconds away
    await pause(7500)
    stand.t3.conversations.set('thread-launched', { harness: 'codex', id: 'thread-79' })
    stand.t3.threads.set('thread-79', 'thread-launched')
    await pause(1500)
    expect(calls('workspaces:bind')).toEqual([])
    expect(await local('/route?harness=codex&session=thread-79')).toMatchObject({ thread: 'held' })
    await until(() => calls('workspaces:bind').length > 0, 2000)
    expect(calls('workspaces:bind')).toEqual([{ key: KEY, harness: 'codex', conversation: 'thread-79' }])
  }, 60_000)

  test('as a thread of T3 Code that is bound while its agent’s first command still asks the way: what was done on the page it shows is counted from the command, and T3 Code is asked nothing twice', async () => {
    stand.t3.running = true
    let settle = () => {}
    stand.t3.runsAfter = new Promise<void>((resolve) => {
      settle = resolve
    })
    await start('socket', { wanted: ['codex'] }, (home) =>
      writeFileSync(path.join(home, 't3-launched.json'), JSON.stringify({ [KEY]: { harness: 'codex', thread: 'thread-launched', at: Date.now() } })),
    )
    const asking = local('/route?harness=codex&session=thread-81', { timeoutMs: 8000 })
    await until(() => stand.t3.runsAsked.length === 1)
    await pause(20)
    const pressed = Date.now()
    // The look every second finds the conversation first, and it is counted from then
    stand.t3.conversations.set('thread-launched', { harness: 'codex', id: 'thread-81' })
    const held = () =>
      (stand.asking.get('delivery:inboxPage') as { held?: { id: string; since: number }[] } | undefined)?.held?.find((s) => s.id === 'thread-81')
    await until(() => held() !== undefined)
    expect(held()!.since).toBeGreaterThan(pressed)
    // Then the command has its answer
    stand.t3.threads.set('thread-81', 'thread-launched')
    settle()
    expect(await asking).toMatchObject({ thread: 'held' })
    await until(() => held()!.since < pressed)
    const asked = [stand.t3.runsAsked.length, stand.t3.conversationsAsked]
    expect(await local('/route?harness=codex&session=thread-81')).toMatchObject({ thread: 'held' })
    await pause(2500)
    expect([stand.t3.runsAsked.length, stand.t3.conversationsAsked]).toEqual(asked)
    expect(asked[0]).toBe(1)
    expect(calls('workspaces:bind')).toHaveLength(1)
  }, 30_000)

  test('as a thread of T3 Code whose launch T3 Code took without answering is asked after, stopped where the person stopped it meanwhile, and only then ended', async () => {
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-folder-'))
    made.push(folder)
    stand.t3.running = true
    // Every answer to the launch and to its retries is lost, until It asks again later
    let answering = false
    stand.t3.launchAnswer = () => (answering ? { thread: 'thread-late', resumed: true } : { failure: 't3_unanswered', why: 'T3 Code did not answer in time' })
    const click = startClick(folder, { via: 't3' })
    stand.answer = (name) => (name === 'delivery:get' ? { ...click, delivery: 'handed_off' } : undefined)
    await start('socket', { wanted: ['codex'] })
    await until(() => stand.asking.get('delivery:inboxPage')?.workspaces !== undefined)
    offer(click)
    // Kept as a launch that may have happened, and the start is not ended
    await until(() => said.some((line) => line.includes('was not answered, and is asked after')), 40_000).catch((err) => {
      throw new Error(`${err.message}: ${said.join(' | ')}`)
    })
    expect(readJson<Record<string, { thread: string | null; maybe?: unknown }>>(path.join(home, 't3-launched.json'))?.[KEY]).toMatchObject({
      thread: null,
      maybe: { click: 'start-1' },
    })
    expect(calls('workspaces:ended')).toEqual([])
    // The person stops the workspace meanwhile
    const run = calls('workspaces:began')[0]!.run as string
    stand.watching.get('machines:me')!({ wanted: ['codex'], runs: [{ harness: 'codex', sessionId: KEY, stop: true, run }] })
    await pause(200)
    // T3 Code answers the launch asked again, with the thread it had made
    answering = true
    await until(() => calls('workspaces:ended').length > 0, 30_000)
    expect(stand.t3.stops.map((s) => s.thread)).toEqual(['thread-late'])
    expect(calls('workspaces:ended')[0]).toMatchObject({ key: KEY, run, outcome: 'stopped' })
  }, 90_000)

  /** The journal of a connector that stopped after it handed a start over and before T3 Code was asked to launch its thread. */
  const handedToT3 = (home: string) =>
    writeFileSync(
      path.join(home, 'journal.jsonl'),
      [
        { t: 2, event: 'start-began', id: 'start-1', workspace: KEY, run: 'run-1', harness: 'codex', via: 't3' },
        { t: 3, event: 'start-handed', id: 'start-1' },
      ]
        .map((e) => JSON.stringify(e))
        .join('\n'),
    )

  test('as a thread of T3 Code whose launch is asked for again, in a folder that is not named by a whole path, is ended as invalid, with nothing launched and no folder made', async () => {
    const folder = `not-whole-${randomUUID()}`
    // Were it made after all, it would be made where these tests run, and is taken away with the rest
    made.push(path.resolve(folder))
    stand.t3.running = true
    const click = startClick(folder, { via: 't3' })
    stand.answer = (name) => (name === 'delivery:get' ? { ...click, delivery: 'handed_off' } : undefined)
    await start('socket', { wanted: ['codex'] }, handedToT3)
    await until(() => calls('workspaces:ended').length > 0, 20_000)
    expect(calls('workspaces:ended')[0]).toMatchObject({ key: KEY, run: 'run-1', outcome: 'failed', failure: 'invalid' })
    expect(stand.t3.launches).toEqual([])
    expect(existsSync(folder)).toBe(false)
  }, 30_000)

  test('as a thread of T3 Code whose launch is asked for again after It stopped is asked for with the model, the effort and the folder chosen, as it was the first time', async () => {
    const parent = mkdtempSync(path.join(os.tmpdir(), 'it-folder-'))
    made.push(parent)
    const folder = path.join(parent, 'trip')
    stand.t3.running = true
    const click = startClick(folder, { via: 't3', mode: 'ask', model: 'gpt-6.2-sol', effort: 'high' })
    stand.answer = (name) => (name === 'delivery:get' ? { ...click, delivery: 'handed_off' } : undefined)
    // Handed over, and never launched: the connector before this one stopped in between
    await start('socket', { wanted: ['codex'] }, handedToT3)
    await until(() => calls('workspaces:ended').length > 0, 20_000)
    expect(calls('workspaces:ended')[0]).toMatchObject({ key: KEY, run: 'run-1', outcome: 'ok' })
    expect(existsSync(folder)).toBe(true)
    // And word for word what a start that was never cut short is launched with
    offer(startClick(folder, { id: 'start-2', via: 't3', mode: 'ask', model: 'gpt-6.2-sol', effort: 'high' }))
    await until(() => stand.t3.launches.length > 1, 20_000)
    const [again, first] = stand.t3.launches.map(({ folderReady, ...said }) => ({ ...said, folderReady: typeof folderReady }))
    expect(again).toMatchObject({ model: 'gpt-6.2-sol', effort: 'high', folderReady: 'function' })
    expect(again).toEqual(first)
  }, 40_000)

  test('as a thread of T3 Code that T3 Code will not launch, or with no T3 Code running, is ended as failed with why', async () => {
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-folder-'))
    made.push(folder)
    stand.t3.running = true
    stand.t3.launchAnswer = { failure: 't3_no_project', why: 'the folder is not a project in T3 Code' }
    await start('socket', { wanted: ['codex'] })
    await until(() => stand.asking.get('delivery:inboxPage')?.workspaces !== undefined)
    offer(startClick(folder, { via: 't3' }))
    await until(() => calls('workspaces:ended').length > 0, 20_000)
    expect(calls('workspaces:ended')[0]).toMatchObject({ key: KEY, outcome: 'failed', failure: 't3_no_project' })
    stand.t3.running = false
    offer(startClick(folder, { via: 't3', id: 'start-2', key: 'wother000000000000000' }))
    await until(() => calls('workspaces:ended').length > 1, 20_000)
    expect(calls('workspaces:ended')[1]).toMatchObject({ key: 'wother000000000000000', outcome: 'failed', failure: 't3_unreachable' })
  }, 30_000)

  test('a stop of a workspace whose thread T3 Code launched, before It knows its conversation, is put to that thread by the workspace’s id', async () => {
    stand.t3.running = true
    await start('socket', { wanted: ['codex'] }, (home) =>
      writeFileSync(path.join(home, 't3-launched.json'), JSON.stringify({ [KEY]: { harness: 'codex', thread: 'thread-launched', at: Date.now() } })),
    )
    stand.watching.get('machines:me')!({ wanted: ['codex'], stops: [] })
    await pause(300)
    stand.watching.get('machines:me')!({ wanted: ['codex'], stops: [{ harness: 'codex', sessionId: KEY, at: 5 }] })
    await until(() => stand.t3.stops.length > 0)
    expect(stand.t3.stops).toEqual([{ thread: 'thread-launched', what: `codex:${KEY}:5` }])
    // Heard again, the same stop is not put twice
    stand.watching.get('machines:me')!({ wanted: ['codex'], stops: [{ harness: 'codex', sessionId: KEY, at: 5 }] })
    await pause(300)
    expect(stand.t3.stops).toHaveLength(1)
  }, 30_000)

  test('a workspace the person stopped while T3 Code was launching its thread has the thread stopped once it is there', async () => {
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-folder-'))
    made.push(folder)
    stand.t3.running = true
    let launch = () => {}
    stand.t3.launchAfter = new Promise<void>((resolve) => {
      launch = resolve
    })
    await start('socket', { wanted: ['codex'] })
    await until(() => stand.asking.get('delivery:inboxPage')?.workspaces !== undefined)
    offer(startClick(folder, { via: 't3' }))
    await until(() => stand.t3.launches.length > 0, 20_000)
    const run = String(calls('workspaces:began')[0]!.run)
    stand.watching.get('machines:me')!({ wanted: ['codex'], runs: [{ harness: 'codex', sessionId: KEY, run, stop: true }], stops: [] })
    await pause(300)
    expect(stand.t3.stops).toEqual([])
    launch()
    await until(() => stand.t3.stops.length > 0, 20_000)
    expect(stand.t3.stops).toEqual([{ thread: 'thread-launched', what: `${KEY}:launch` }])
  }, 30_000)

  test('a start that T3 Code refused is ended as failed with the code for that', async () => {
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-folder-'))
    made.push(folder)
    stand.t3.running = true
    stand.t3.launchAnswer = { failure: 't3_refused', why: 'T3 Code refused the launch' }
    await start('socket', { wanted: ['codex'] })
    await until(() => stand.asking.get('delivery:inboxPage')?.workspaces !== undefined)
    offer(startClick(folder, { via: 't3' }))
    await until(() => calls('workspaces:ended').length > 0, 20_000)
    expect(calls('workspaces:ended')[0]).toMatchObject({ key: KEY, outcome: 'failed', failure: 't3_refused' })
  }, 30_000)

  test('a stop for a thread of T3 Code is kept until T3 Code takes it, and one asked while no connector ran is put to the thread if it is recent', async () => {
    stand.t3.running = false
    await start('socket', { wanted: ['codex'] }, (home) =>
      writeFileSync(path.join(home, 't3-threads.json'), JSON.stringify({ 'codex:thread-77': 'thread-launched', 'codex:thread-78': 'thread-old' })),
    )
    // Asked while no connector ran: the one of a minute ago is put to its thread, the one of an hour ago is not
    stand.watching.get('machines:me')!({
      wanted: ['codex'],
      stops: [
        { harness: 'codex', sessionId: 'thread-77', at: Date.now() - 60_000 },
        { harness: 'codex', sessionId: 'thread-78', at: Date.now() - 3_600_000 },
      ],
    })
    // T3 Code is not there for a moment: nothing is lost, and the stop is put to the thread once it is
    await pause(1500)
    expect(stand.t3.stops).toEqual([])
    stand.t3.running = true
    await until(() => stand.t3.stops.length > 0, 15_000)
    await pause(1500)
    expect(stand.t3.stops.map((s) => s.thread)).toEqual(['thread-launched'])
  }, 30_000)

  test('a stop asked of a conversation that a thread of T3 Code holds is put to the thread, and none from before this connector', async () => {
    stand.t3.running = true
    await start('socket', { wanted: ['codex'] }, (home) =>
      writeFileSync(path.join(home, 't3-threads.json'), JSON.stringify({ 'codex:thread-77': 'thread-launched' })),
    )
    stand.watching.get('machines:me')!({ wanted: ['codex'], stops: [{ harness: 'codex', sessionId: 'thread-77', at: 1 }] })
    await pause(300)
    expect(stand.t3.stops).toEqual([])
    stand.watching.get('machines:me')!({ wanted: ['codex'], stops: [{ harness: 'codex', sessionId: 'thread-77', at: 2 }] })
    await until(() => stand.t3.stops.length > 0)
    expect(stand.t3.stops[0]!.thread).toBe('thread-launched')
  }, 30_000)

  test('what the person did on a page of a workspace reopens its conversation where Auto-wake is off, and what the page sent by itself does not', async () => {
    const app = standInApp('codex', 1)
    const folder = mkdtempSync(path.join(os.tmpdir(), 'it-folder-'))
    made.push(folder)
    await start('socket', { wanted: ['codex'] }, () => noteConversation({ harness: 'codex', id: 'thread-5' }, folder))
    stand.closed.add('thread-5')
    await until(() => stand.asking.get('delivery:inboxPage')?.workspaces !== undefined)
    const pressed = (id: string, attended: boolean, inWorkspace?: string) => ({
      id,
      artifact: 'garden-plan',
      title: 'Garden plan',
      name: 'pick-bed',
      payload: '{"bed":2}',
      at: Date.now() - 1000,
      attended,
      session: { harness: 'codex', id: 'thread-5' },
      version: 1,
      ...(inWorkspace ? { inWorkspace } : {}),
    })
    // Sent by the page itself, with no sign of anyone at it, and Auto-wake off: it waits
    offer(pressed('by-itself-5', false))
    // And so does what the small page of a call made for the workspace itself sent by itself
    offer({
      id: 'answer-by-itself-5',
      artifact: `.${KEY}`,
      title: '',
      name: 'may',
      payload: '{}',
      at: Date.now() - 1000,
      attended: false,
      session: { harness: 'codex', id: 'thread-5' },
      workspace: KEY,
      call: { sentence: 'Which week suits you?' },
    })
    await pause(1500)
    expect(app.started()).toBe(false)
    // Done by the person on the workspace's page: its conversation is reopened, in the words for a page's action
    offer(pressed('pressed-5', true, KEY))
    await until(() => app.read('given').length > 0, 20_000)
    expect(app.read('args')).toContain('thread-5')
    expect(app.read('given')).toContain('pick-bed')
    expect(app.read('given')).not.toContain('typed this to you in It')
    expect(app.read('given')).not.toContain(KEY)
  }, 40_000)
})

/** A folder as the system names it, through any link on the way, as a program run in it finds itself. */
const realpathOf = (folder: string) => fs.realpathSync(folder)

describe('an add-on that has the connector hold a request open until there is something for it (`/ring`)', () => {
  const RECEIPT = /^[A-Za-z0-9_-]{16,64}$/
  const click = (n: number, session = 'conversation-1') => ({
    id: `click-${n}`,
    artifact: 'plan',
    title: 'A page',
    name: 'approve',
    payload: '{"plan":"B"}',
    at: Date.now() - 1000 + n,
    attended: true,
    session: { harness: 'pi', id: session },
  })
  const offered = (...clicks: ReturnType<typeof click>[]) => stand.watching.get('delivery:inboxPage')!(clicks)
  const claimed = () => stand.calls.filter((c) => c.name === 'delivery:claim').flatMap((c) => c.args.ids as string[])
  const addon = { api: 1, version: ADDONS.pi!.build, delivery: true, idle: true }
  /** One question of an add-on's, on a connection of its own, which it can hang up on. */
  const asks = (info: ConnectorInfo, pathname: string, said: Record<string, unknown>) => {
    const body = JSON.stringify(said)
    const { where, proof } = reach(info, 'POST', pathname, body)
    let over = false
    let req!: http.ClientRequest
    const answer = new Promise<{ status: number; said: any } | null>((resolve) => {
      req = http.request({ ...where, path: pathname, method: 'POST', agent: false, headers: { ...proof, 'content-type': 'application/json' } }, (res) => {
        let text = ''
        res.on('data', (piece) => (text += piece)).on('end', () => resolve({ status: res.statusCode ?? 0, said: JSON.parse(text) }))
      })
      req.on('error', () => resolve(null))
      req.end(body)
    })
    void answer.then(() => (over = true))
    return { answer, over: () => over, hangUp: () => req.destroy() }
  }
  const ring = (info: ConnectorInfo, sessions: string[], more: Record<string, unknown> = {}) =>
    asks(info, '/ring', { harness: 'pi', instance: 'one', addon, wait: 20_000, talks: sessions.map((session) => ({ session })), ...more })
  const clicksOf = async (info: ConnectorInfo, session = 'conversation-1', instance = 'one') =>
    (await asks(info, `/clicks?harness=pi&session=${session}&receipts=1`, { instance, addon }).answer)?.said as {
      clicks: { id: string; receipt?: string }[]
      ring?: boolean
    }
  const listening = async () => (await local<{ sessions: string[] }>('/health'))?.sessions ?? []
  /** Whatever was sent before this has been dealt with by the time another request is answered. */
  const dealtWith = async () => {
    await local('/health')
    await local('/health')
  }

  for (const over of ['socket', 'port'] as const)
    test(`over its ${over} it is told that it may, hears of a click as it is taken for it, and is given the click when it asks`, async () => {
      const info = await start(over)
      expect((await asks(info, '/addon', { harness: 'pi', instance: 'one', addon }).answer)?.said).toMatchObject({ ok: true, ring: true })
      expect(await clicksOf(info)).toEqual({ clicks: [], ring: true, turns: true })
      const held = ring(info, ['conversation-1'])
      await dealtWith()
      expect(held.over()).toBe(false)
      offered(click(1))
      // The answer names the conversation and carries nothing of the click: an app that stopped with it open was given nothing
      expect(await held.answer).toEqual({ status: 200, said: { ok: true, rang: ['conversation-1'] } })
      const given = (await clicksOf(info)).clicks
      expect(given.map((c) => c.id)).toEqual(['click-1'])
      expect(given[0]!.receipt).toMatch(RECEIPT)
      // Until it says that it has the click there is something for it, and a request is not held open
      expect((await ring(info, ['conversation-1']).answer)?.said).toEqual({ ok: true, rang: ['conversation-1'] })
      await local('/ack', { method: 'POST', body: { ids: ['click-1'], receipts: [given[0]!.receipt] } })
      const next = ring(info, ['conversation-1'])
      await dealtWith()
      expect(next.over()).toBe(false)
    })

  test('one request is held for all its conversations, and names those there is something for', async () => {
    const info = await start()
    for (const session of ['conversation-1', 'conversation-2', 'conversation-3']) await clicksOf(info, session)
    const held = ring(info, ['conversation-1', 'conversation-2', 'conversation-3'])
    await dealtWith()
    offered(click(2, 'conversation-2'))
    expect((await held.answer)?.said).toEqual({ ok: true, rang: ['conversation-2'] })
  })

  test('it is answered that nothing came once it was held for as long as it asked, and at once where it asked to wait for nothing', async () => {
    const info = await start()
    await clicksOf(info)
    const began = performance.now()
    expect((await ring(info, ['conversation-1'], { wait: 300 }).answer)?.said).toEqual({ ok: true, rang: [] })
    expect(performance.now() - began).toBeGreaterThan(250)
    for (const wait of [0, -1, 'long', undefined]) expect((await ring(info, ['conversation-1'], { wait }).answer)?.said).toEqual({ ok: true, rang: [] })
  })

  test('its conversation is listening for as long as it is held, and for a moment after the app has gone', async () => {
    const info = await start()
    await clicksOf(info)
    const held = ring(info, ['conversation-1'])
    await dealtWith()
    const began = Date.now()
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      // Most of a minute goes by with nothing asked
      vi.setSystemTime(began + 40_000)
      expect(await listening()).toEqual(['pi:conversation-1'])
      expect(held.over()).toBe(false)
      held.hangUp()
      await dealtWith()
      expect(await listening()).toEqual(['pi:conversation-1'])
      vi.setSystemTime(began + 46_000)
      expect(await listening()).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  test('a click for an app that was stopped where it stands goes back to waiting: it was told, and asked for nothing', async () => {
    const info = await start()
    await clicksOf(info)
    const held = ring(info, ['conversation-1'])
    await dealtWith()
    offered(click(1))
    expect((await held.answer)?.said).toEqual({ ok: true, rang: ['conversation-1'] })
    await until(() => stand.calls.some((c) => c.name === 'delivery:release' && c.args.id === 'click-1'), 12_000)
    expect((await local<{ held: number }>('/health'))?.held).toBe(0)
    expect(await listening()).toEqual([])
    // Whatever kept it from coming, none is held for it again: it asks every second for as long as it runs. Any other goes on as it was
    expect((await clicksOf(info)).ring).toBe(false)
    expect((await asks(info, '/addon', { harness: 'pi', instance: 'one', addon }).answer)?.said.ring).toBe(false)
    expect((await ring(info, ['conversation-1']).answer)?.said).toEqual({ ok: false })
    expect((await clicksOf(info, 'conversation-2', 'two')).ring).toBe(true)
  }, 20_000)

  test('an app that cannot hang up has its request ended by one that waits for nothing, and by asking about the conversation, which leaves another program’s alone', async () => {
    const info = await start()
    await clicksOf(info)
    await clicksOf(info, 'conversation-2', 'two')
    const other = ring(info, ['conversation-2'], { instance: 'two' })
    for (const ends of [() => ring(info, ['conversation-1'], { wait: 0 }).answer, () => clicksOf(info)]) {
      const held = ring(info, ['conversation-1'])
      await dealtWith()
      expect(held.over()).toBe(false)
      await ends()
      expect((await held.answer)?.said).toEqual({ ok: true, rang: [] })
    }
    await dealtWith()
    expect(other.over()).toBe(false)
  })

  test('a window that ends its request just as a click comes does not keep the click from the other window', async () => {
    const info = await start()
    for (const window of ['one', 'two']) await clicksOf(info, 'conversation-1', window)
    offered(click(1))
    await until(() => claimed().includes('click-1'))
    expect((await ring(info, ['conversation-1'], { wait: 0 }).answer)?.said).toEqual({ ok: true, rang: [] })
    expect((await ring(info, ['conversation-1'], { instance: 'two' }).answer)?.said).toEqual({ ok: true, rang: ['conversation-1'] })
    expect((await clicksOf(info, 'conversation-1', 'two')).clicks.map((c) => c.id)).toEqual(['click-1'])
  })

  test('of two windows with the same conversation open, one is told of a click, and the other only once that one has stopped asking', async () => {
    const info = await start()
    for (const window of ['one', 'two']) await clicksOf(info, 'conversation-1', window)
    const one = ring(info, ['conversation-1'])
    await dealtWith()
    let two = ring(info, ['conversation-1'], { instance: 'two' })
    await dealtWith()
    offered(click(1))
    expect((await one.answer)?.said).toEqual({ ok: true, rang: ['conversation-1'] })
    // Told in the same moment, both would ask, and both would be given it. An agent that is slow to
    // take it has it offered again every second, and it stays that window's meanwhile
    let given: { id: string; receipt?: string }[] = []
    for (let i = 0; i < 4; i++) {
      given = (await clicksOf(info)).clicks
      expect(given.map((c) => c.id)).toEqual(['click-1'])
      await new Promise((r) => setTimeout(r, 900))
    }
    // Another that comes meanwhile is that window's too
    offered(click(1), click(2))
    await until(() => claimed().includes('click-2'))
    await dealtWith()
    expect(two.over()).toBe(false)
    // Nor is it given any where it asks all the same, as one that asks every second does
    expect((await clicksOf(info, 'conversation-1', 'two')).clicks).toEqual([])
    two = ring(info, ['conversation-1'], { instance: 'two' })
    await dealtWith()
    expect(two.over()).toBe(false)
    given = (await clicksOf(info)).clicks
    await local('/ack', { method: 'POST', body: { ids: given.map((c) => c.id), receipts: given.map((c) => c.receipt) } })
    const again = ring(info, ['conversation-1'])
    await dealtWith()
    // The one that was not told last time is the first now. It takes nothing, as one stopped where it stands does
    const began = performance.now()
    offered(click(3))
    expect((await two.answer)?.said).toEqual({ ok: true, rang: ['conversation-1'] })
    await dealtWith()
    expect(again.over()).toBe(false)
    expect((await again.answer)?.said).toEqual({ ok: true, rang: ['conversation-1'] })
    expect(performance.now() - began).toBeGreaterThan(2900)
    expect((await clicksOf(info)).clicks.map((c) => c.id)).toEqual(['click-3'])
  }, 30_000)

  test('a window that goes on asking and hands over nothing keeps a click from the other for ten seconds and no longer, and one it takes just before then is given to no other', async () => {
    const info = await start()
    const talks = ['conversation-1', 'conversation-2']
    for (const window of ['one', 'two']) for (const talk of talks) await clicksOf(info, talk, window)
    const first = ring(info, talks)
    await dealtWith()
    const second = ring(info, talks, { instance: 'two' })
    await dealtWith()
    const ids = async (talk: string, window: string) => (await clicksOf(info, talk, window)).clicks.map((c) => c.id)
    const began = performance.now()
    const gone = () => performance.now() - began
    // The first waits for the person at a question in one conversation, and is slow to take the click in the other
    const offers = [click(1), click(2, 'conversation-2')]
    offered(...offers)
    expect((await first.answer)?.said.ok).toBe(true)
    let taken = false
    while (!second.over() && gone() < 20_000) {
      // What comes meanwhile for the one that waits does not begin the ten seconds anew
      if (gone() > offers.length * 2000 && offers.length < 5) {
        offers.push(click(offers.length + 1))
        offered(...offers)
      }
      await clicksOf(info)
      if (!taken) {
        const { clicks } = await clicksOf(info, 'conversation-2')
        if (clicks.length && gone() > 9_400) {
          await local('/ack', { method: 'POST', body: { ids: clicks.map((c) => c.id), receipts: clicks.map((c) => c.receipt) } })
          expect(gone()).toBeLessThan(10_000)
          taken = true
        }
      }
      await new Promise((r) => setTimeout(r, 200))
    }
    expect(gone()).toBeGreaterThan(10_000)
    expect(gone()).toBeLessThan(14_000)
    expect((await second.answer)?.said).toEqual({ ok: true, rang: ['conversation-1'] })
    expect([taken, await ids('conversation-2', 'two')]).toEqual([true, []])
    const got = await ids('conversation-1', 'two')
    expect(got[0]).toBe('click-1')
    // It is the other's now, and the first is given nothing that comes after it either
    expect(await ids('conversation-1', 'one')).toEqual([])
    await until(async () => (await ids('conversation-1', 'two')).join() === 'click-1,click-3,click-4,click-5', 10_000)
  }, 60_000)

  test('past so many requests held open the next is refused, whose add-on then asks every second as before, and is held once there is room', async () => {
    const info = await start()
    const held: ReturnType<typeof ring>[] = []
    // Not all at once: a system lets only so many wait to be connected
    for (let n = 0; n < 500; n++) {
      held.push(ring(info, [], { instance: `app-${n}`, wait: 25_000 }))
      if (n % 50 === 49) await dealtWith()
    }
    await until(async () => (await ring(info, [], { instance: 'one-more', wait: 1 }).answer)?.said.ok === false, 20_000)
    expect(held.some((h) => h.over())).toBe(false)
    for (const h of held) h.hangUp()
    await until(async () => (await ring(info, [], { instance: 'one-more', wait: 1 }).answer)?.said.ok === true, 20_000)
  }, 60_000)

  test('more of them than are asked for at once are asked for in turn, and the one at work, which asks every second, always', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    const info = await start()
    const idle = Array.from({ length: 60 }, (_, n) => `idle-${String(n).padStart(2, '0')}`)
    for (const id of idle) await clicksOf(info, id)
    const held = ring(info, idle)
    await dealtWith()
    const listened = () => (stand.asking.get('delivery:inboxPage') as { listening: { id: string }[] }).listening.map((s) => s.id)
    const everAsked = new Set<string>()
    for (let i = 0; i < 8; i++) {
      vi.setSystemTime(Date.now() + 10)
      await clicksOf(info, 'at-work', 'two')
      await pass()
      offered()
      expect(listened()).toHaveLength(40)
      expect(listened()).toContain('at-work')
      for (const id of listened()) everAsked.add(id)
    }
    expect([held.over(), idle.filter((id) => !everAsked.has(id))]).toEqual([false, []])
  }, 60_000)

  test('a conversation this connector has not heard from is named at once, so that it is asked for as by an add-on that finds a connector that has started again', async () => {
    const info = await start()
    expect((await ring(info, ['conversation-1']).answer)?.said).toEqual({ ok: true, rang: ['conversation-1'] })
    // Asking for its clicks is what makes it known, with its pages' earlier ids and all else
    await clicksOf(info)
    const held = ring(info, ['conversation-1'])
    await dealtWith()
    expect(held.over()).toBe(false)
  })

  test('one for an app that is not connected is held and not listened for, and is answered once the app is', async () => {
    const info = await start('socket', { wanted: ['codex'] })
    expect(await clicksOf(info)).toEqual({ clicks: [] })
    const held = ring(info, ['conversation-1'])
    await dealtWith()
    expect(held.over()).toBe(false)
    expect(await listening()).toEqual([])
    offered(click(1))
    await dealtWith()
    expect([claimed(), held.over()]).toEqual([[], false])
    wants(['codex', 'pi'])
    expect((await held.answer)?.said).toEqual({ ok: true, rang: ['conversation-1'] })
  })

  test('where the person disconnects the app meanwhile, its conversation is given nothing more', async () => {
    const info = await start()
    await clicksOf(info)
    const held = ring(info, ['conversation-1'])
    await dealtWith()
    wants(['codex'])
    offered(click(1))
    await dealtWith()
    expect([claimed(), held.over()]).toEqual([[], false])
    held.hangUp()
  })

  test('a connector that is stopping answers it that it holds none open, and does not wait for it', async () => {
    const info = await start()
    await clicksOf(info)
    const held = ring(info, ['conversation-1'])
    await dealtWith()
    const began = performance.now()
    await stop?.()
    stop = null
    expect((await held.answer)?.said).toEqual({ ok: false })
    expect(performance.now() - began).toBeLessThan(5000)
  })

  test('one that comes for more than fits into one answer, and is slow over the first of it, goes on being told', async () => {
    const info = await start()
    await clicksOf(info)
    const held = ring(info, ['conversation-1'])
    await dealtWith()
    const all = Array.from({ length: 9 }, (_, n) => click(n + 1))
    offered(...all)
    expect((await held.answer)?.said).toEqual({ ok: true, rang: ['conversation-1'] })
    await until(() => claimed().length === 9)
    // Eight at the most are given at once. Its agent is busy with them for longer than one that was told may stay away
    let given: { id: string; receipt?: string }[] = []
    for (const end = performance.now() + 5000; performance.now() < end; ) {
      const got = await clicksOf(info)
      expect(got.ring).toBe(true)
      given = got.clicks
      expect(given).toHaveLength(8)
      await new Promise((r) => setTimeout(r, 900))
    }
    await local('/ack', { method: 'POST', body: { ids: given.map((c) => c.id), receipts: given.map((c) => c.receipt) } })
    const last = await clicksOf(info)
    expect([last.clicks.map((c) => c.id), last.ring]).toEqual([['click-9'], true])
  }, 30_000)

  test('an add-on that says nothing of itself is refused, and one that cannot take clicks is held as an app that is open and no more', async () => {
    const info = await start()
    expect((await ring(info, ['conversation-1'], { addon: undefined }).answer)?.status).toBe(400)
    const held = ring(info, ['conversation-1'], { addon: { ...addon, delivery: false, missing: ['submit'] } })
    await dealtWith()
    expect(held.over()).toBe(false)
    expect(await listening()).toEqual([])
  })

  test('what a page sent in one go is there together when the add-on is told, though the second came while the first was being taken', async () => {
    // Nothing here waits for the connector's next second: none passes
    standIn()
    const info = await start()
    await clicksOf(info)
    const held = ring(info, ['conversation-1'])
    await dealtWith()
    let answerClaim: (ids: string[]) => void = () => {}
    stand.answer = (name, args) => (name === 'delivery:claim' && args.ids.includes('click-1') ? new Promise<string[]>((r) => (answerClaim = r)) : undefined)
    offered(click(1))
    await until(() => claimed().includes('click-1'))
    offered(click(1), click(2))
    await dealtWith()
    expect(held.over()).toBe(false)
    answerClaim(['click-1'])
    expect((await held.answer)?.said).toEqual({ ok: true, rang: ['conversation-1'] })
    expect((await clicksOf(info)).clicks.map((c) => c.id)).toEqual(['click-1', 'click-2'])
    expect(claimed()).toEqual(['click-1', 'click-2'])
  })

  test('an add-on from before it could ask this goes on asking every second, and is given its clicks as it was', async () => {
    const info = await start()
    expect(await local('/clicks?harness=pi&session=conversation-1')).toMatchObject({ clicks: [] })
    offered(click(1))
    await until(async () => ((await local<{ clicks: { id: string }[] }>('/clicks?harness=pi&session=conversation-1'))?.clicks.length ?? 0) === 1)
    expect((await local<{ clicks: { id: string }[] }>('/clicks?harness=pi&session=conversation-1'))?.clicks[0]).not.toHaveProperty('receipt')
    expect(info.version).toBe(VERSION)
  })
})
