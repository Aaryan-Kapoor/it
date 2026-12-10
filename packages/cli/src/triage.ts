// What `it triage` prints. Run by an agent, it is a guide to finding out why something in It does
// not work, with the facts of this installation filled in: triage/TRIAGE.md, which triage.mjs
// packs into the program. Run by a person at a terminal, it is a few sentences that say what
// triage is and what to say to their agent. The facts are gathered in main.ts, by the same means
// `it status` uses, and are said here. Nothing is read from the log, the settings or any key:
// the guide names where the agent looks, and the agent reads only what it needs, where it is.
import type { LoadedStatus } from './setup'
import { GUIDE } from './triage.generated'

/** Whether It is set up in this folder, or this machine joined an It on another computer, or neither, or whether this command may not look. */
export type SetUp = 'here' | 'joined' | 'not set up' | 'kept out'
/** What answers where It is asked whether it is running, as `it status` asks it. */
export type Found = 'it' | 'another program' | 'nothing' | 'not let ask'
/** The network setting, in one word: who It answers. */
export type NetworkSetting = 'off' | 'network' | 'tailnet' | 'internet'

/** The facts of this installation that triage gives an agent. A fact that could not be learned is null. */
export interface Installation {
  version: string
  installed: 'script' | 'source' | 'other'
  os: 'linux' | 'macos' | 'windows' | 'other'
  arch: 'x64' | 'arm64' | 'other'
  setUp: SetUp
  service: { registered: boolean; state: string } | null
  /** What answers at It's site, on this machine or at the It it joined. Null where that was not asked, as where It is not set up. */
  found: Found | null
  /** Whether the backend program answers at its own port, on the machine It runs on. */
  backend: boolean | null
  /** Whether the connector, which hands what is done on a page to the conversations here, answers. */
  connector: boolean | null
  network: NetworkSetting | null
  apps: { id: string; name: string; version?: string; addon: LoadedStatus['addon'] }[] | null
  /** A start of the background service that failed, as it is noted: its code, how many times, and whether it has stopped trying. */
  startup: { code: string; failures: number; paused: boolean } | null
  folder: string
  log: string
}

/** What a person at a terminal is told: what triage is, and the one thing to say to their agent. */
export const FOR_A_PERSON = [
  '`it triage` is for when something in It does not work. Your own agent reads how It stands on this machine, tells you what it found and what it would change, and changes nothing until you say yes. Where It itself needs fixing, it drafts a report for It’s public repository, which is filed only once you have read all of it and said yes.',
  '',
  'Say this to your agent: “Run `it triage` and follow what it prints.”',
  '',
  '`it triage --print` prints the guide your agent follows, to paste into any other agent.',
]

/** The one sentence added where a command ended with a problem It did not foresee. */
export const UNFORESEEN = 'If this keeps happening, your agent can look into it with you: say to it “Run `it triage` and follow what it prints.”'
/** The same, for an agent: beside the error in the JSON it reads. */
export const UNFORESEEN_TO_AGENT =
  'It did not foresee this problem. If it keeps happening, run `it triage`, which prints a guide to finding out why with the person.'
/** The one sentence added where a start of the background service has failed. */
export const START_FAILED = 'Your agent can look into why with you: say to it “Run `it triage` and follow what it prints.”'
/** What an agent reading `it status` is told where a start of the background service has failed. */
export const START_FAILED_TO_AGENT =
  'A start of the background service failed. Run `it triage`, which prints a guide to finding out why with the person, with the facts of this installation filled in.'

/**
 * Whether the log, as its last lines are given, ends with a start of the service that failed:
 * a line that says it could not start, and no start that went well after it.
 */
export function startFailedLast(lines: readonly string[]): boolean {
  for (let n = lines.length - 1; n >= 0; n--) {
    const line = lines[n]!
    // The service's own start, or on a machine that joined an It, the connector's, which is the whole of the service there
    if (/ (service|connector \S+) started \(pid \d+\)/.test(line)) return false
    if (/ could not start: [A-Za-z0-9_]+$/.test(line)) return true
  }
  return false
}

const SYSTEMS: Record<Installation['os'], string> = { linux: 'Linux', macos: 'macOS', windows: 'Windows', other: 'a system It does not name' }
const CHIPS: Record<Installation['arch'], string> = { x64: 'an x64 chip', arm64: 'an ARM chip', other: 'a chip It does not name' }
const INSTALLED: Record<Installation['installed'], string> = {
  script: 'installed by the install script into It’s own folder',
  source: 'run by Node or Bun from a checkout or a bundle',
  other: 'run from somewhere other than It’s own folder',
}
const ADDON: Record<LoadedStatus['addon'], string> = {
  connected: 'It’s add-on is connected',
  outdated: 'It’s add-on is connected, and the app still runs an earlier build of it until it is restarted',
  incompatible: 'It’s add-on is installed, and what the app has loaded of it cannot take clicks from this It',
  needs_approval: 'It’s add-on is installed, and waits for the person to approve it in the app',
  disabled: 'It’s add-on is turned off in the app',
  not_connected: 'not connected',
  too_old: 'this version of the app is too old for It’s add-on',
  unavailable: 'It’s add-on cannot be connected from this folder just now, and `it status` says why',
  error: 'whether It’s add-on is in the app could not be learned',
}
const times = (n: number) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`)

/** The facts, as plain lines, a sentence to the line. Each says what could not be learned where something could not. */
export function installationSaid(i: Installation): string[] {
  const lines = [`It ${i.version}, ${INSTALLED[i.installed]}, on ${SYSTEMS[i.os]} with ${CHIPS[i.arch]}.`]
  if (i.setUp === 'kept out') {
    lines.push(
      'This command runs as an account that may not look in It’s folder, so nothing more of It could be learned from here. Run `it triage` as the person’s own user.',
    )
    return lines
  }
  lines.push(
    i.setUp === 'here'
      ? 'It is set up on this machine, and runs here: its backend, its pages and its site are on this machine.'
      : i.setUp === 'joined'
        ? 'This machine joined an It that runs on another computer: the backend, the pages and the site are there, and this machine runs the connector alone.'
        : 'It is not set up in this folder: it has neither It’s settings nor a machine’s identity. If It was set up with `IT_HOME` naming another folder, run `it triage` again with it set. Otherwise `it setup` sets It up.',
  )
  lines.push(
    i.service === null
      ? 'Whether the background service is registered with the system could not be learned.'
      : i.service.registered
        ? `The background service is registered with the system to start by itself, and the system says its state is “${i.service.state}”.`
        : 'The background service is not registered with the system, so nothing starts It by itself.',
  )
  if (i.found !== null)
    lines.push(
      i.found === 'it'
        ? i.setUp === 'joined'
          ? 'The It this machine joined answers from here.'
          : 'It is running: its site answers on this machine.'
        : i.found === 'not let ask'
          ? 'Whether It is running could not be learned: this command was not let open a connection, as happens inside an agent app’s sandbox. Run it where it may.'
          : i.setUp === 'joined'
            ? i.found === 'another program'
              ? 'Another program, and not the It this machine joined, answers at that It’s address.'
              : 'The It this machine joined does not answer from here.'
            : i.found === 'another program'
              ? 'It is not running: another program answers at the port of It’s site.'
              : 'It is not running: nothing answers at the port of It’s site.',
    )
  if (i.setUp === 'here' && i.backend !== null)
    lines.push(i.backend ? 'Its backend program answers at its own port.' : 'Its backend program does not answer at its own port.')
  if (i.connector !== null)
    lines.push(
      i.connector
        ? 'The connector, which hands what is done on a page to the conversations on this machine, answers.'
        : 'The connector, which hands what is done on a page to the conversations on this machine, does not answer.',
    )
  if (i.setUp === 'here')
    lines.push(
      i.network === null
        ? 'The network setting could not be read.'
        : i.network === 'off'
          ? 'The network setting is off, so It answers this machine only.'
          : i.network === 'tailnet'
            ? 'The network setting is on, for the person’s tailnet only.'
            : i.network === 'internet'
              ? 'The network setting is on, for every address this machine has, the internet’s included.'
              : 'The network setting is on, for anyone on the network this machine is on.',
    )
  if (i.apps === null) lines.push('Which agent apps are on this machine could not be learned.')
  else if (!i.apps.length) lines.push('No agent app was found on this machine.')
  else for (const app of i.apps) lines.push(`${app.name}${app.version ? ` ${app.version}` : ''}: ${ADDON[app.addon]}.`)
  lines.push(
    i.startup === null
      ? 'No failed start of the background service is noted.'
      : `Starting the background service failed ${times(i.startup.failures)}, the last time with the code \`${i.startup.code}\`, and ${i.startup.paused ? 'it has stopped trying until something is changed' : 'it will try again by itself'}.`,
  )
  return lines
}

/** The guide with the facts of this installation filled in. What is put in is put in as it is: a `$` in it is only a `$`. */
export function guideFor(i: Installation): string {
  const fill: Record<string, string> = {
    '{{installation}}': installationSaid(i)
      .map((line) => `- ${line}`)
      .join('\n'),
    '{{folder}}': i.folder,
    '{{log}}': i.log,
    '{{version}}': i.version,
  }
  return Object.entries(fill).reduce((text, [mark, value]) => text.split(mark).join(value), GUIDE)
}
