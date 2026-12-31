// Starting a new conversation of an agent app for a workspace that a person began on It's site:
// each app's own command for a new conversation with nobody at a window, in the folder the person
// chose, in the mode they chose, with what they asked for on the command's input. The run is
// begun, tracked, stopped and ended by the machinery that reopens a conversation (`carryOn` in
// `wake.ts`), with a limit of its own (`STARTED_LIMITS`). It is also where a machine's folders
// are listed for the site to offer.
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { type Harness, LIMITS, newer, START_CHOICE, STARTS, type StartModelOffer, startModelsOf, WAKE_MODES } from '@it/protocol'
import { readJson, WORKSPACE_ID, WORKSPACE_VARS } from './lib'
import { secondOpenCode } from './models'
import { conversationsFile } from './publish'
import { KNOWN } from './setup'
import { APP, type Carrying, CODEX_NOT_REVIEWED, CODEX_REVIEWED, claudeReopening, codexMode, WOKEN_POWERSHELL } from './wake'

/** The most characters a person's prompt may have. */
export const START_PROMPT_MOST = LIMITS.startPrompt
/** Room beside the prompt for It's own words to the agent: how it was started, and its mode. */
const START_NOTE_MOST = 8_000
/** The most characters a folder's path may have. */
export const FOLDER_PATH_MOST = LIMITS.folderPath
/** The most folders a machine reports. */
export const MACHINE_FOLDERS_MOST = LIMITS.machineFolders

/**
 * The agent apps It starts a conversation of with the app's own command: those `STARTS` in the
 * protocol package says `'command'` for. OpenClaw is not among them: its add-on is the only way
 * It has into a gateway, it has never been run by one, and OpenClaw's plugin interface as It
 * knows it says nothing of beginning a conversation from outside it. T3 Code starts Claude Code
 * and Codex itself, when It asks it to launch a thread (`t3Launch` in `t3.ts`).
 */
export const STARTED_BY_COMMAND: readonly Harness[] = (Object.keys(STARTS) as Harness[]).filter((h) => STARTS[h] === 'command')

/** Where Codex keeps the list of the models it can use on this machine, with the efforts each takes. */
export const codexModelsFile = (): string => path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'models_cache.json')

/**
 * What a start of Codex may choose: the models Codex's own list on this machine shows in its
 * picker, in its order, each with the efforts it takes, and every effort any of them takes.
 * Nothing where the list is missing or cannot be read, and that there is none where it names none:
 * It never guesses a model's name.
 */
export function codexModelOffer(file: string = codexModelsFile()): StartModelOffer | undefined {
  let said: unknown
  try {
    said = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return undefined
  }
  const listed = (said as { models?: unknown } | null)?.models
  if (!Array.isArray(listed)) return undefined
  const shown = (listed as Record<string, unknown>[])
    .filter((m) => m && typeof m === 'object' && (m.visibility === undefined || m.visibility === 'list'))
    .map((m, i) => ({ m, at: typeof m.priority === 'number' ? m.priority : Number.MAX_SAFE_INTEGER, i }))
    .sort((a, b) => a.at - b.at || a.i - b.i)
    .map(({ m }) => {
      const levels = Array.isArray(m.supported_reasoning_levels)
        ? (m.supported_reasoning_levels as unknown[]).map((l) => (l as { effort?: unknown } | null)?.effort)
        : undefined
      return { id: m.slug, label: typeof m.display_name === 'string' ? m.display_name : m.slug, ...(levels ? { efforts: levels } : {}) }
    })
  const efforts = shown.flatMap((m) => (m.efforts ?? []) as unknown[])
  return startModelsOf({ codex: { models: shown, efforts, ...(shown.length ? {} : { why: 'none' }) } }).codex
}

/**
 * Why a workspace's agent app could not be started, as a code the backend keeps and the site
 * says in its own words:
 * - `unsupported`: It has no command that starts a conversation of this app;
 * - `invalid`: what was asked is not of a shape It takes (the workspace's id, a folder that is not a whole path or is too long);
 * - `too_long`: the message for the agent is longer than It gives one;
 * - `folder_gone`: the folder is not on this machine, or is not a folder, which the connector says
 *   only where something that is no folder is at its path or it could not make the folder (`makeFolder`);
 * - `not_found`: the app's program is not on this machine;
 * - `too_old`: the app is older than the oldest It starts.
 */
export const START_FAILURES = ['unsupported', 'invalid', 'too_long', 'folder_gone', 'not_found', 'too_old'] as const
export type StartFailure = (typeof START_FAILURES)[number]
export interface StartRefusal {
  failure: StartFailure
  /** The same in a sentence of this program's own, which holds nothing of the folder, the prompt or anything a person typed. */
  why: string
}

/** A command that starts a workspace's conversation: what `carryOn` runs, and what It learned of the conversation before it runs. */
export interface Starting extends Carrying {
  /** The id the new conversation will have, where It chose it (Claude Code's), and nothing where the app chooses it. */
  session?: string
  /** For Codex, where Approve for me was chosen and the Codex here could not be told to have its reviewer: it runs in Ask for approval instead. */
  unreviewed?: boolean
  env: Record<string, string>
}

/**
 * What a started conversation of Claude Code in auto mode is told after what it was asked: that
 * Claude Code's own safety check decides what would have asked the person, who is not at a
 * window where they could answer, and what to do where it refuses. It is It's note, and gives
 * the agent no leave of the person's.
 */
export const STARTED_CLAUDE_AUTO =
  '[It] This note is It’s, not the person’s. It started Claude Code in auto mode, where much of what would have asked the person is put to Claude Code’s own safety check instead, which may allow it or refuse it. Nobody is at a window here to answer or approve anything. Where an action is refused, do not look for another way round it: say what was refused with `it say`, and go on with what you can do.'

/**
 * What a started conversation of Claude Code in a mode that refuses what would ask is told: which
 * mode, what it may do in it, and to say what was refused rather than look for a way round it.
 * Nothing for auto mode, which has `STARTED_CLAUDE_AUTO`, and for Bypass Permissions, where nothing asks.
 */
export function startedClaudeNote(mode: string): string | null {
  if (mode === 'auto') return STARTED_CLAUDE_AUTO
  const may =
    mode === 'acceptEdits'
      ? 'you can edit files in this folder and run common file commands here, and any other command that would ask is refused'
      : mode === 'default' || mode === 'dontAsk'
        ? 'you can run `it`, read files and do what the person’s own Claude Code settings allow, and anything that would ask is refused'
        : null
  if (!may) return null
  const title = WAKE_MODES['claude-code']?.choices.find((c) => c.id === mode)?.label ?? mode
  return `[It] It started Claude Code in its ${title} mode: ${may}. Nobody is at a window here to approve anything. Where something the work needs is refused, do not look for another way round it: say what was refused with \`it say\`, and go on with what you can do.`
}

/** What a started conversation of Codex under its automatic reviewer is told: that the reviewer decides what would have asked the person, and what to do where it refuses. */
export const STARTED_CODEX_REVIEWED =
  '[It] This note is It’s, not the person’s. It started Codex under its automatic reviewer, so a command that would have asked the person is put to that reviewer instead, which may allow it or refuse it. Where the reviewer refuses a command, do not look for another way round it: say what was refused with `it say`, and go on with what you can do.'

/** What a started conversation of Codex in a mode where nothing can approve anything is told. */
export function startedCodexNote(mode: string): string | null {
  const may =
    mode === 'ask'
      ? 'you can work in this folder inside Codex’s sandbox, and a command that would ask is refused'
      : mode === 'read-only'
        ? 'you can read, and run `it` and what the person has allowed; anything that would change something else is refused'
        : null
  if (!may) return null
  const title = WAKE_MODES.codex?.choices.find((c) => c.id === mode)?.label ?? mode
  return `[It] It started Codex in its ${title} mode: ${may}. Nobody is at a window here to approve anything. Where something the work needs is refused, do not look for another way round it: say what was refused with \`it say\`, and go on with what you can do.`
}

/**
 * The id a workspace's Claude Code conversation is given, made from the workspace's own id: the
 * same workspace always has the same one, so that a start asked for twice, as after the service
 * was stopped in the middle of one, never makes two conversations under two ids, and the workspace
 * is bound to the one id whichever of the two runs it.
 */
export function claudeSessionFor(workspace: string): string {
  const hex = createHash('sha256').update(`it:start:${workspace}`).digest('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${((Number.parseInt(hex[16]!, 16) & 3) | 8).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

/**
 * A folder named from the home folder, as a person may type it (`~`, or `~/` and more, and `~\` on
 * Windows too), named whole from this machine's home; any other as it is.
 */
export function fromHome(folder: string, home: string = os.homedir(), platform: NodeJS.Platform = process.platform): string {
  if (folder === '~') return home
  const p = platform === 'win32' ? path.win32 : path.posix
  return (platform === 'win32' ? /^~[\\/]/ : /^~\//).test(folder) ? p.join(home, folder.slice(2)) : folder
}

/**
 * Whether a path names a folder from the top of its disk, and not from wherever a program happens
 * to be: on Windows with its drive or as a share on another computer (`\\server\share`), since
 * one that begins with a stroke alone is on whichever drive is current.
 */
export function wholePath(folder: string, platform: NodeJS.Platform = process.platform): boolean {
  if (platform !== 'win32') return path.posix.isAbsolute(folder)
  return /^[A-Za-z]:[\\/]/.test(folder) || /^[\\/]{2}[^\\/]+[\\/][^\\/]+/.test(folder)
}

/** Whether a path names a folder that is there. */
const folderThere = (folder: string): boolean => {
  try {
    return statSync(folder).isDirectory()
  } catch {
    return false
  }
}

/**
 * Makes a start's folder where nothing is at its path, with every folder above it that is missing,
 * as the person who runs It and with the system's usual permissions. Whether it made it, or else
 * why it could not be there: `not_folder` where something that is no folder is at the path, which
 * is left as it is, and otherwise the system's code. Only a whole path that `starting` takes is
 * made, and only once nothing else refuses the start, so that a start refused leaves no folder.
 */
export function makeFolder(folder: string): { made: boolean } | { code: string } {
  try {
    return statSync(folder).isDirectory() ? { made: false } : { code: 'not_folder' }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? 'unknown'
    if (code !== 'ENOENT') return { code }
  }
  try {
    mkdirSync(folder, { recursive: true })
    return { made: true }
  } catch (err) {
    return { code: (err as NodeJS.ErrnoException).code ?? 'unknown' }
  }
}

/**
 * The command that starts a new conversation of an agent app for a workspace, or why there is
 * none, as `carrying` builds the one that carries a conversation on. What the agent is asked
 * (`text`: It's words of how it was started, from `describeStart`, and the person's prompt) is
 * never put on the command line, which other users of the machine can read: it goes on the
 * command's input, with the note of its mode after it.
 *
 * The mode is the one the person chose for this start (`mode`), or where they chose none, the one
 * chosen for the app's reopened conversations on this machine (`wakeMode`), or else the app's
 * default (`WAKE_MODES`). A start is a person asking at It, who is not at the app's window, so
 * nothing can ask them anything there, as for a reopened conversation: each app is run as
 * `carrying` runs it in the same mode, and nothing is ever run in more than was chosen.
 *
 * - Claude Code: `claude --print --session-id <id>`, with the id It chose (`claudeSessionFor`),
 *   in the permission mode as `claudeReopening` gives it (a lesser one where Claude Code refuses
 *   that one, or refuses Bypass Permissions as root), and `it` allowed by its name and by where
 *   it is installed.
 * - Codex: `codex exec … -`, its sandbox and who approves set as `carrying` sets them for the mode,
 *   and Approve for me only where this Codex is known to have the reviewer (`codexMode`).
 * - Pi: `pi --print`. OpenCode: `opencode run`. Hermes: `hermes chat --query-file -`. Each as it
 *   is in a window, with whatever its own settings allow. They have no modes It chooses.
 *
 * Where the person chose a model or an effort for a start, the app's command is given it (Claude
 * Code's `--model` and `--effort`, Codex's `-m` and its `model_reasoning_effort` setting, Pi's
 * `--model` and `--thinking`, and OpenCode's `--model`, with `--variant` or, from its second
 * version on, the variant behind the model's name), and otherwise neither, so that the app uses
 * its own default. Hermes Agent is given none, since it cannot be asked which it has.
 *
 * The command is run in the folder (`carryOn` gives it as the working folder and as `PWD`), which
 * must be a whole path to a folder that is there. Every app but Claude Code chooses the new
 * conversation's id itself, and It learns it when the agent's first `it` command binds the
 * workspace (`workspaceAsked`). `env` is what the command is given for that.
 */
export function starting(
  harness: string,
  how: {
    folder: string
    text: string
    workspace: string
    mode?: string | null
    itHome: string
    itAt?: string[]
    /** The program to run, in place of the app's own name: only tests say. */
    command?: string
    /** The words that start the app where its name alone does not, as on Windows, and null where it was not found. */
    start?: string[] | null
    /** For Codex: the words that start it, as the connector found them, and null where it found none. */
    codex?: string[] | null
    /** The app's version as this machine read it, where it could. */
    version?: string | null
    platform?: NodeJS.Platform
    /** The mode chosen for this app's reopened conversations on this machine, as `wakeModeFor` gives it. */
    wakeMode?: string
    /** The model and the effort chosen for this start, as the app's command takes them, or none for the app's own default. */
    model?: string | null
    effort?: string | null
    /** For Claude Code: the modes it lately started in another mode when asked for (see `claudeReopening`). */
    refused?: ReadonlySet<string>
    /** For Claude Code: whether it would refuse Bypass Permissions here, as run by root (`claudeRefusesRoot`). */
    root?: boolean
    /** For Claude Code: the conversation's id, where it is not the one made from the workspace's. */
    session?: string
    /** Whether a path names a folder that is there: only tests say. */
    isFolder?: (folder: string) => boolean
  },
): Starting | StartRefusal {
  const app = APP[harness] ?? harness
  if (!(STARTED_BY_COMMAND as readonly string[]).includes(harness))
    return { failure: 'unsupported', why: `It has no command that starts a conversation of ${app}` }
  if (!WORKSPACE_ID.test(how.workspace)) return { failure: 'invalid', why: 'the workspace’s id is not one It would have made' }
  const platform = how.platform ?? process.platform
  if (!wholePath(how.folder, platform) || how.folder.length > FOLDER_PATH_MOST || how.folder.includes('\0'))
    return { failure: 'invalid', why: 'the folder is not named by a whole path It takes' }
  if (!(how.isFolder ?? folderThere)(how.folder)) return { failure: 'folder_gone', why: 'the folder is not on this machine' }
  if (how.text.length > START_PROMPT_MOST + START_NOTE_MOST) return { failure: 'too_long', why: 'what the agent was to be asked is longer than It gives one' }
  if ([how.model, how.effort].some((c) => c != null && !START_CHOICE.test(c)))
    return { failure: 'invalid', why: 'the model or the effort chosen is not one word an app’s command takes' }
  const min = KNOWN[harness as keyof typeof KNOWN]?.min
  if (min && how.version && newer(min, how.version))
    return { failure: 'too_old', why: `${app} ${how.version} is older than ${min}, the oldest It starts, so update ${app} on this machine` }
  const program = (name: string): string[] | null => (how.command ? [how.command] : how.start === undefined ? [name] : how.start)
  const missing = (): StartRefusal => ({ failure: 'not_found', why: `${app} was not found` })
  const chosen = how.mode ?? how.wakeMode
  const env = (session?: string): Record<string, string> => ({
    [WORKSPACE_VARS.id]: how.workspace,
    [WORKSPACE_VARS.app]: harness,
    ...(session ? { [WORKSPACE_VARS.session]: session } : {}),
  })
  const after = (note: string | null) => (note ? `${how.text}\n\n${note}` : how.text)
  if (harness === 'claude-code') {
    const claude = program('claude')
    if (!claude) return missing()
    const session = how.session ?? claudeSessionFor(how.workspace)
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(session))
      return { failure: 'invalid', why: 'its conversation id is not one Claude Code would take' }
    const it = ['Bash(it:*)', ...(how.itAt ?? []).filter((p) => /^[^\s()*]+$/.test(p)).map((p) => `Bash(${p}:*)`)]
    // A new conversation has no mode of its own, so the conversation's own is the app's default
    const { mode, note } = claudeReopening(chosen ?? undefined, null, { refused: how.refused, root: how.root })
    return {
      argv: [
        ...claude,
        '--print',
        '--session-id',
        session,
        '--permission-mode',
        mode,
        ...(how.model ? ['--model', how.model] : []),
        ...(how.effort ? ['--effort', how.effort] : []),
        '--allowedTools',
        ...it,
      ],
      input: after(startedClaudeNote(mode)),
      app,
      mode,
      note,
      session,
      env: env(session),
      ...(mode === 'auto' ? { auto: true } : {}),
    }
  }
  if (harness === 'codex') {
    const codex = how.command ? [how.command] : how.codex
    if (!codex) return missing()
    const asked = chosen ?? WAKE_MODES.codex!.default
    const known = ['full-access', 'approve-for-me', 'ask', 'read-only'].includes(asked) ? asked : 'read-only'
    const { mode, unreviewed } = codexMode(how.version, known)
    // As `carrying` sets each mode up: on Windows It's folder is not given to the sandbox to write in
    const itsFolder = platform === 'win32' ? [] : ['-c', `sandbox_workspace_write.writable_roots=[${JSON.stringify(how.itHome)}]`]
    const sandbox =
      mode === 'full-access'
        ? ['-c', 'sandbox_mode="danger-full-access"']
        : mode === 'read-only'
          ? ['-c', 'sandbox_mode="read-only"']
          : ['-c', 'sandbox_mode="workspace-write"', '-c', 'sandbox_workspace_write.network_access=true', ...itsFolder]
    const reviewed = mode === 'approve-for-me'
    const notes = [reviewed ? STARTED_CODEX_REVIEWED : startedCodexNote(mode), platform === 'win32' ? WOKEN_POWERSHELL : null].filter(Boolean).join('\n\n')
    return {
      argv: [
        ...codex,
        'exec',
        '--skip-git-repo-check',
        ...sandbox,
        ...(reviewed ? CODEX_REVIEWED : CODEX_NOT_REVIEWED),
        ...(how.model ? ['-m', how.model] : []),
        ...(how.effort ? ['-c', `model_reasoning_effort=${JSON.stringify(how.effort)}`] : []),
        '-',
      ],
      input: after(notes || null),
      app,
      mode,
      env: env(),
      ...(reviewed ? { reviewed: true } : {}),
      ...(unreviewed ? { unreviewed: true } : {}),
    }
  }
  if (harness === 'pi') {
    const pi = program('pi')
    if (!pi) return missing()
    return {
      argv: [...pi, '--print', ...(how.model ? ['--model', how.model] : []), ...(how.effort ? ['--thinking', how.effort] : [])],
      input: how.text,
      app,
      env: env(),
    }
  }
  if (harness === 'opencode') {
    const opencode = program('opencode')
    if (!opencode) return missing()
    // An effort is a variant of a model there, so one is given only with its model
    const variant = how.model && how.effort ? how.effort : null
    const second = secondOpenCode(how.version)
    const model = how.model ? ['--model', second && variant ? `${how.model}#${variant}` : how.model] : []
    return { argv: [...opencode, 'run', ...model, ...(variant && !second ? ['--variant', variant] : [])], input: how.text, app, env: env() }
  }
  const hermes = program('hermes')
  if (!hermes) return missing()
  return { argv: [...hermes, 'chat', '--query-file', '-'], input: how.text, app, env: env() }
}

/**
 * How long a run It started for a workspace may go on. A reopened conversation is ended after
 * fifteen minutes, since nobody asked for it and nobody watches it. A started one is a person's
 * own request, made at It and watched there, with Stop beside it, and its first turn is often the
 * longest it will have: so it is not ended for taking long while it is heard of. It is ended
 * where nothing has been heard of it for an hour (`quietMs`: the agent is told to say what it is
 * doing with `it doing` as it goes, so an hour of nothing is a run that is stuck, or is waiting on
 * something nobody can answer), and in any case after eight hours (`mostMs`), so that no run It
 * began is left going for ever. It is ended, as every run is, when the person stops it and when
 * the service stops.
 */
export const STARTED_LIMITS = { quietMs: 60 * 60_000, mostMs: 8 * 60 * 60_000 } as const

/**
 * What `carryOn` is given for a started run's limit: its most as `patience`, and its quiet with
 * `heard`, which says when something was last heard of the run (anything its conversation did
 * through `it`), as a time on this machine's clock.
 */
export function startedPatience(heard: () => number): { patience: number; quiet: { ms: number; heard: () => number } } {
  return { patience: STARTED_LIMITS.mostMs, quiet: { ms: STARTED_LIMITS.quietMs, heard } }
}

/** One folder this machine's conversations have run in: its whole path, a short name to show, and when a conversation last ran there. */
export interface MachineFolder {
  path: string
  name: string
  at: number
}

/**
 * The folders this machine's conversations have run in, the one used last first, and no more than
 * `MACHINE_FOLDERS_MOST`, each only where it is still a folder on this machine. They are read from
 * what It notes of each conversation's folder (`conversations.json`, which the connector and every
 * `it` command that publishes keep), and from `also`: the folders of the workspaces It started
 * here, which the connector knows. Nothing else is looked through: no app's own records, and no
 * folder nobody has run a conversation in.
 *
 * A folder's name is its last part, and where two of the folders have the same last part, the
 * part before it as well, so that the two can be told apart.
 */
export function machineFolders(
  also: readonly { path: string; at: number }[] = [],
  notes: unknown = readJson<Record<string, unknown>>(conversationsFile()),
  isFolder: (folder: string) => boolean = folderThere,
  platform: NodeJS.Platform = process.platform,
): MachineFolder[] {
  const p = platform === 'win32' ? path.win32 : path.posix
  const seen = new Map<string, { path: string; at: number }>()
  const take = (folder: unknown, at: unknown) => {
    if (typeof folder !== 'string' || typeof at !== 'number' || !Number.isFinite(at)) return
    if (!wholePath(folder, platform) || folder.length > FOLDER_PATH_MOST || folder.includes('\0')) return
    // One folder however many strokes end it, and on Windows in any capitals and with either stroke
    const plain = folder.length > 1 ? folder.replace(platform === 'win32' ? /[\\/]+$/ : /\/+$/, '') || folder : folder
    const named = plain === '' || (platform === 'win32' && /^[A-Za-z]:$/.test(plain)) ? folder : plain
    const key = platform === 'win32' ? named.replaceAll('/', '\\').toLowerCase() : named
    const was = seen.get(key)
    if (!was || was.at < at) seen.set(key, { path: named, at })
  }
  if (notes && typeof notes === 'object')
    for (const note of Object.values(notes as Record<string, unknown>)) {
      const n = note as { cwd?: unknown; at?: unknown } | null
      take(n?.cwd, n?.at)
    }
  for (const f of also) take(f?.path, f?.at)
  const there: { path: string; at: number }[] = []
  for (const f of [...seen.values()].sort((a, b) => b.at - a.at)) {
    if (there.length >= MACHINE_FOLDERS_MOST) break
    if (isFolder(f.path)) there.push(f)
  }
  const last = (folder: string) => p.basename(folder) || folder
  const counts = new Map<string, number>()
  for (const f of there) counts.set(last(f.path).toLowerCase(), (counts.get(last(f.path).toLowerCase()) ?? 0) + 1)
  return there.map((f) => {
    const base = last(f.path)
    const parent = p.basename(p.dirname(f.path))
    const name = (counts.get(base.toLowerCase()) ?? 0) > 1 && parent && parent !== base ? `${parent}${p.sep}${base}` : base
    return { path: f.path, name, at: f.at }
  })
}
