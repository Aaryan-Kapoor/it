// What `it setup` puts into an agent app and takes out again. Each app's own commands are
// stand-ins that keep what the real ones keep (which plugin is installed, and from where), and
// every folder is a temporary one, so nothing here touches an app a person has. What it must
// get right: only what It put there is ever replaced or removed, it is removed from where it
// was put, and an add-on another It folder installed is left to that folder.
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs, {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { HARNESSES, type Harness } from '@it/protocol'
import { build } from 'esbuild'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { ADDONS, SKILL } from './src/addons.generated'
import { CODEX_RULES_MOST } from './src/codex-rules'
import { CODEX_RULE_FILE, CODEX_RULES, CODEX_RULES_REL, CODEX_SAVE_RULE, CODEX_SHUT_SAID } from './src/codex-settings'
import { shutIn, VERSION } from './src/lib'
import { keepOriginal, ORIGINAL_LIMIT, restoreAbsent } from './src/preserve'
import { startOf } from './src/serve/backend'
import {
  AFTER,
  addonHookCommand,
  afterHermes,
  alone,
  asLoaded,
  CODEX_RULE,
  CODEX_SHUT,
  claudeDesktopHere,
  codexGivesNetwork,
  codexLetsItOut,
  codexReopenedLetsItOut,
  codexRuleLetsItOut,
  codexRulesWarning,
  codexRunsApart,
  codexShutReopened,
  codexShutSaid,
  connect,
  detectAll,
  disconnect,
  holdsAddons,
  hookUnrunnable,
  MISSED_FOR_MS,
  newerProgramSeen,
  reconcile,
  refresh,
  shim,
  shortPath,
  stampFile,
  steadied,
  turnBackOn,
  unpack,
} from './src/setup'
import { carrying } from './src/wake'

const fake = vi.hoisted(() => ({ execFile: vi.fn(), randomBytes: undefined as ((size: number) => Buffer) | undefined }))
vi.mock('node:child_process', async (original) => ({ ...(await original<typeof import('node:child_process')>()), execFile: fake.execFile }))
// A test may say which bytes are drawn at random, to know the name a copy is written under
vi.mock('node:crypto', async (original) => {
  const real = await original<typeof import('node:crypto')>()
  return { ...real, randomBytes: (size: number) => fake.randomBytes?.(size) ?? real.randomBytes(size) }
})

let tmp: string
/** The person's own folder, where each app keeps its settings unless it is told otherwise. */
let person: string
/** Every command a stand-in app was given, and what it was told about where its settings are. */
let ran: { bin: string; args: string; env: NodeJS.ProcessEnv }[]
/** Commands a stand-in was given that the real app does not have, or that this file does not know. */
let unknown: string[]
/** What each stand-in app has installed, for each folder it has been told to keep its settings in. */
let kept: Record<string, Map<string, { from?: string; on?: boolean; version?: string; packages?: Set<string> }>>
/** A command a test has made fail, as `<app> <words>`. */
let failing: string[]
/** A command that is cut off at its time limit, as one does that hangs. */
let hanging: string[]
/** Exact replies used to exercise incomplete or changed app output. */
let replies: Map<string, string>

const VERSIONS: Record<string, string> = {
  claude: '2.1.287 (Claude Code)',
  codex: 'codex-cli 0.160.0',
  pi: '0.82.0',
  opencode: '1.18.32',
  openclaw: 'OpenClaw 2026.9.6',
  hermes: 'Hermes Agent v0.21.5',
}
const ID = 'it-bridge@it'

/** Where a stand-in app keeps its settings, going by what it was told and otherwise by the person's own folder. */
const folderOf = (bin: string, env: NodeJS.ProcessEnv = process.env): string =>
  ({
    claude: env.CLAUDE_CONFIG_DIR ?? path.join(person, '.claude'),
    codex: env.CODEX_HOME ?? path.join(person, '.codex'),
    pi: env.PI_CODING_AGENT_DIR ?? path.join(person, '.pi'),
    opencode: path.join(env.XDG_CONFIG_HOME ?? path.join(person, '.config'), 'opencode'),
    openclaw: env.OPENCLAW_STATE_DIR ?? path.join(env.OPENCLAW_HOME ?? person, '.openclaw'),
    hermes: env.HERMES_HOME ?? path.join(person, '.hermes'),
  })[bin]!

/** One command of a stand-in app. What it prints, as the real app prints it; it throws where the real one fails. */
function standIn(bin: string, words: string[], env: NodeJS.ProcessEnv): string {
  const said = words.join(' ')
  if (failing.includes(`${bin} ${said}`)) throw new Error('the stand-in was told to fail')
  if (hanging.includes(`${bin} ${said}`)) throw Object.assign(new Error('the stand-in was cut off'), { killed: true })
  if (replies.has(`${bin} ${said}`)) return replies.get(`${bin} ${said}`)!
  if (said === '--version') return VERSIONS[bin]!
  const folder = folderOf(bin, env)
  // An app makes its settings folder when it is first asked to keep something there
  mkdirSync(folder, { recursive: true })
  kept[bin] ??= new Map()
  const key = bin === 'openclaw' ? realpathSync.native(folder) : folder
  if (!kept[bin].has(key)) kept[bin].set(key, {})
  const has = kept[bin].get(key)!
  if (bin === 'claude') {
    // Claude Code keeps a copy of the plugin for each version its manifest names, and says where
    // the one it has is. It copies the plugin anew only where the version has changed, and
    // keeps the copy it had for whatever session loaded it
    const copyOf = (version: string) => path.join(folder, 'plugins/cache/it/it-bridge', version)
    const offered = () => JSON.parse(readFileSync(path.join(has.from!, 'it-bridge/.claude-plugin/plugin.json'), 'utf8')).version as string
    if (said === 'plugin marketplace list --json')
      return JSON.stringify(has.from ? [{ name: 'it', source: 'directory', path: has.from, installLocation: has.from }] : [])
    if (said === 'plugin list --json')
      return JSON.stringify(
        has.on === undefined ? [] : [{ id: ID, version: has.version ?? '0.1.0', scope: 'user', enabled: has.on, installPath: copyOf(has.version ?? '0.1.0') }],
      )
    if (said === `plugin uninstall ${ID}`) {
      if (has.on === undefined) throw new Error('not installed')
      rmSync(copyOf(has.version ?? '0.1.0'), { recursive: true, force: true })
      has.on = undefined
      has.version = undefined
      return ''
    }
    if (said === 'plugin marketplace remove it') {
      if (!has.from) throw new Error('no such marketplace')
      has.from = undefined
      return ''
    }
    if (words.length === 4 && said.startsWith('plugin marketplace add ')) {
      if (has.from) throw new Error('a marketplace of that name is there already')
      has.from = words[3]
      return ''
    }
    if (said === 'plugin marketplace update it') {
      if (!has.from) throw new Error('no such marketplace')
      return ''
    }
    if (said === `plugin install ${ID} --scope user`) {
      if (!has.from) throw new Error('no such marketplace')
      if (has.on !== undefined) throw new Error('already installed')
      has.version = offered()
      cpSync(path.join(has.from, 'it-bridge'), copyOf(has.version), { recursive: true })
      has.on = true
      return ''
    }
    // As Claude Code 2.1.322 answers: it refuses to turn on a plugin that is on already
    if (said === `plugin enable ${ID} --scope user`) {
      if (has.on === undefined) throw new Error(`Plugin "${ID}" is not installed`)
      if (has.on) throw new Error(`Plugin "${ID}" is already enabled at user scope`)
      has.on = true
      return '✔ Successfully enabled plugin: it-bridge (scope: user)'
    }
    // And updating a plugin leaves it on or off as it was
    if (said === `plugin update ${ID} --scope user`) {
      if (!has.from || has.on === undefined) throw new Error('not installed')
      if (offered() === has.version) return 'already at the latest version'
      has.version = offered()
      cpSync(path.join(has.from, 'it-bridge'), copyOf(has.version), { recursive: true })
      return 'updated'
    }
  }
  if (bin === 'codex') {
    // Codex installs from the marketplace's folder, and lists that folder as the plugin's source
    if (said === 'plugin marketplace list --json') return JSON.stringify({ marketplaces: has.from ? [{ name: 'it', root: has.from }] : [] })
    if (said === 'plugin list --marketplace it --json') {
      const entry = {
        pluginId: ID,
        name: 'it-bridge',
        marketplaceName: 'it',
        enabled: Boolean(has.on),
        installed: has.on !== undefined,
        source: { source: 'local', path: path.join(has.from ?? '', 'plugins/it-bridge') },
      }
      const there = has.from && has.on !== undefined
      return JSON.stringify({ installed: there ? [entry] : [], available: has.from && !there ? [entry] : [] })
    }
    if (said === 'plugin list --marketplace it') {
      if (!has.from) return 'No plugins found in marketplace `it`.'
      const source = path.join(has.from, 'plugins/it-bridge')
      // As Codex 0.167 lists one turned off in its settings (`enabled = false` under `[plugins."it-bridge@it"]`)
      const row =
        has.on === true
          ? `${ID}  installed, enabled  0.1.0    ${source}`
          : has.on === false
            ? `${ID}  installed, disabled  0.1.0    ${source}`
            : `${ID}  not installed           ${source}`
      return `Marketplace \`it\`\n${path.join(has.from, '.agents/plugins/marketplace.json')}\n\nPLUGIN        STATUS              VERSION  SOURCE\n${row}`
    }
    if (said === `plugin remove ${ID}`) {
      if (has.on === undefined) throw new Error('not installed')
      has.on = undefined
      return ''
    }
    if (said === 'plugin marketplace remove it') {
      if (!has.from) throw new Error('no such marketplace')
      has.from = undefined
      return ''
    }
    if (words.length === 4 && said.startsWith('plugin marketplace add ')) {
      if (has.from) throw new Error('a marketplace of that name is there already')
      has.from = words[3]
      return ''
    }
    if (said === `plugin add ${ID}`) {
      if (!has.from) throw new Error('no such marketplace')
      has.on = true
      return ''
    }
  }
  if (bin === 'pi') {
    // Pi knows a package by the folder it was installed from, and loads it from there
    has.packages ??= new Set()
    // As Pi lists them: each by the source its settings name, ` (filtered)` after one whose
    // settings choose which of its resources load, and the folder it loads from under it
    if (said === 'list') {
      if (!has.packages.size) return 'No packages installed.'
      const settings = JSON.parse(existsSync(path.join(folder, 'settings.json')) ? read(path.join(folder, 'settings.json')) : '{}') as { packages?: unknown[] }
      const filtered = (dir: string) =>
        (settings.packages ?? []).some((p) => typeof p === 'object' && p !== null && path.resolve(folder, (p as { source: string }).source) === dir)
      return ['User packages:', ...[...has.packages].flatMap((dir) => [`  ${dir}${filtered(dir) ? ' (filtered)' : ''}`, `    ${dir}`])].join('\n')
    }
    if (words.length === 2 && words[0] === 'install') {
      has.packages.add(words[1]!)
      return ''
    }
    if (words.length === 2 && words[0] === 'remove') {
      has.packages.delete(words[1]!)
      return ''
    }
  }
  if (bin === 'opencode' && said === 'debug paths') return `home ${person}\nconfig ${folder}`
  if (bin === 'openclaw') {
    // OpenClaw keeps a copy of the plugin among its extensions, and says where
    const root = path.join(folder, 'extensions/it-bridge')
    if (said === 'plugins inspect it-bridge --json') {
      if (!existsSync(root)) throw new Error('Plugin not found: it-bridge.')
      return JSON.stringify({ plugin: { id: 'it-bridge', enabled: has.on === true, status: 'loaded', rootDir: root } })
    }
    if (words.length === 5 && said.startsWith('plugins install ') && said.endsWith(' --force --accept-capabilities')) {
      rmSync(root, { recursive: true, force: true })
      cpSync(words[2]!, root, { recursive: true })
      return ''
    }
    if (said === 'plugins enable it-bridge --accept-capabilities') {
      has.on = true
      return ''
    }
    if (said === 'plugins uninstall it-bridge --force') {
      rmSync(root, { recursive: true, force: true })
      has.on = undefined
      return ''
    }
  }
  if (bin === 'hermes') {
    // Hermes loads a plugin from its own plugins folder once it is listed as enabled, and its
    // own command for removing one takes that folder away whole
    const plugin = path.join(folder, 'plugins/it-bridge')
    if (said === 'plugins list --json --no-bundled')
      return JSON.stringify(existsSync(path.join(plugin, 'plugin.yaml')) ? [{ name: 'it-bridge', status: has.on ? 'enabled' : 'disabled' }] : [])
    if (said === 'plugins enable it-bridge') {
      has.on = true
      return ''
    }
    if (said === 'plugins disable it-bridge') {
      has.on = false
      return ''
    }
    if (said === 'plugins remove it-bridge') {
      rmSync(plugin, { recursive: true, force: true })
      has.on = undefined
      return ''
    }
  }
  unknown.push(`${bin} ${said}`)
  throw new Error('no such command')
}

const sha = (text: string | Buffer) => createHash('sha256').update(text).digest('hex')
const read = (file: string) => readFileSync(file, 'utf8')
const put = (file: string, text: string) => {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, text)
}
/** Installed files, excluding separately asserted recovery folders, named with forward slashes. */
const under = (dir: string, base = dir): string[] =>
  existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true })
        .filter((e) => !e.name.endsWith('.it-recovery'))
        .flatMap((e) => (e.isDirectory() ? under(path.join(dir, e.name), base) : [path.relative(base, path.join(dir, e.name)).split(path.sep).join('/')]))
        .sort()
    : []
/** Every later command is run for this It folder. */
const useHome = (name: string) => {
  const dir = path.join(tmp, name)
  vi.stubEnv('IT_HOME', dir)
  return dir
}
/** Whether two names are one folder, as the system itself names it: Windows has a short and a long name for the same one. */
const sameFolder = (a: string | undefined, b: string) => {
  if (a === undefined) return false
  try {
    return realpathSync.native(a) === realpathSync.native(b)
  } catch {
    return path.resolve(a) === path.resolve(b)
  }
}
/** What this It folder has noted about an app's add-on. */
const noted = (id: Harness) =>
  JSON.parse(read(stampFile(id))) as {
    installs: { version: string; at: number; env: Record<string, string>; dir?: string; files?: { path: string; sha256: string; previousSha256?: string }[] }[]
  }
const statusOf = async (id: Harness) => (await detectAll()).find((h) => h.id === id)
const commands = (bin: string) => ran.filter((r) => r.bin === bin).map((r) => r.args)
const lines = () => {
  const said: string[] = []
  return { said, say: (line: string) => void said.push(line) }
}

/** Gives Claude Code's manifest of the add-on another version, as a build with other files has, and answers with the manifest as it was. */
const bumpClaude = (files: Record<string, string>): string => {
  const was = files['it-bridge/.claude-plugin/plugin.json']!
  files['it-bridge/.claude-plugin/plugin.json'] = was.replace(/"version": "([^"]+)"/, '"version": "$1x"')
  return was
}
/** The manifest a test gave another version, to be put back when the test ends. */
let manifestNow: string | undefined
/** The version Claude Code's manifest of the add-on names, which is the folder Claude Code keeps its copy in. */
const claudeVersion = (files = ADDONS['claude-code']!.files) => JSON.parse(files['it-bridge/.claude-plugin/plugin.json']!).version as string
/** The apps a second It folder can share a settings folder with, the name of the variable that says where that folder is, and where the add-on's note ends up in it. */
const SHARED: { id: Harness; bin: string; variable: string; note: (folder: string) => string }[] = [
  { id: 'claude-code', bin: 'claude', variable: 'CLAUDE_CONFIG_DIR', note: (f) => path.join(f, 'plugins/cache/it/it-bridge', claudeVersion(), 'it-home.json') },
  { id: 'codex', bin: 'codex', variable: 'CODEX_HOME', note: () => path.join(process.env.IT_HOME!, 'addons/codex/plugins/it-bridge/it-home.json') },
  { id: 'opencode', bin: 'opencode', variable: 'XDG_CONFIG_HOME', note: (f) => path.join(f, 'opencode/skills/it/it-home.json') },
  { id: 'hermes', bin: 'hermes', variable: 'HERMES_HOME', note: (f) => path.join(f, 'plugins/it-bridge/it-home.json') },
  { id: 'openclaw', bin: 'openclaw', variable: 'OPENCLAW_STATE_DIR', note: (f) => path.join(f, 'extensions/it-bridge/it-home.json') },
]

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'it-setup-test-')))
  person = path.join(tmp, 'person')
  mkdirSync(person)
  ran = []
  unknown = []
  kept = {}
  failing = []
  hanging = []
  replies = new Map()
  fake.randomBytes = undefined
  // Nothing may reach the folders of whoever runs the tests: every app's settings are looked for under the temporary folder
  vi.spyOn(os, 'homedir').mockReturnValue(person)
  for (const name of [
    'CLAUDE_CONFIG_DIR',
    'CODEX_HOME',
    'PI_CODING_AGENT_DIR',
    'XDG_CONFIG_HOME',
    'OPENCLAW_HOME',
    'OPENCLAW_STATE_DIR',
    'OPENCLAW_CONFIG_PATH',
  ])
    vi.stubEnv(name, undefined)
  vi.stubEnv('HERMES_HOME', path.join(person, '.hermes'))
  vi.stubEnv('IT_EXPERIMENTAL', 'openclaw')
  vi.stubEnv('IT_HARNESSES', undefined)
  useHome('it')
  fake.execFile.mockImplementation(
    (bin: string, given: string[], options: { env: NodeJS.ProcessEnv }, done: (err: Error | null, out: string, err2: string) => void) => {
      // On Windows each word is given in quotes, for the shell that starts the app to take off
      const args = process.platform === 'win32' ? given.map((word) => word.replace(/^"(.*)"$/, '$1')) : given
      ran.push({ bin, args: args.join(' '), env: options.env })
      // Real app commands reply on a later event-loop turn. A synchronous callback lets
      // hundreds of filesystem tests run without processing the worker's RPC replies,
      // long enough on Windows for Vitest to time out even though every test passes.
      setImmediate(() => {
        try {
          done(null, standIn(bin, args, options.env), '')
        } catch (err) {
          done(err as Error, '', (err as Error).message)
        }
      })
    },
  )
})
afterEach(() => {
  expect(unknown).toEqual([])
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  rmSync(tmp, { recursive: true, force: true })
})

test('a discovery pass shares plugin answers and a later pass observes installation changes and recovered failures', async () => {
  vi.stubEnv('IT_HARNESSES', 'claude-code')
  const oneLook = async (addon: string) => {
    ran = []
    expect(await detectAll()).toMatchObject([{ id: 'claude-code', addon }])
    expect(commands('claude').filter((args) => args === 'plugin list --json')).toEqual(['plugin list --json'])
  }
  await oneLook('not_connected')
  failing.push('claude plugin list --json')
  await oneLook('error')
  failing = []
  await connect('claude-code', () => {})
  await oneLook('connected')
  expect(await disconnect('claude-code', () => {})).toBe(true)
  await oneLook('not_connected')
})

describe('an add-on whose files It copies into an app’s folder', () => {
  test.each(
    ['file', 'directory'].flatMap((kind) =>
      ['record', 'publication'].flatMap((failure) => ['absent', 'file', 'directory'].map((destination) => ({ kind, failure, destination }))),
    ),
  )('preserves a user-owned $kind after $failure fails with the destination $destination', async ({ kind, failure, destination }) => {
    const folder = folderOf('opencode')
    const plugin = path.join(folder, 'plugins/it-bridge.js')
    const saved = `${plugin}.set-aside-by-it`
    const content = (name: string) => (kind === 'directory' ? path.join(name, 'nested/notes.txt') : name)
    put(content(plugin), "the person's own content")
    if (process.platform !== 'win32') chmodSync(plugin, kind === 'directory' ? 0o750 : 0o640)
    const before = lstatSync(plugin)
    const original = { renameSync: fs.renameSync, linkSync: fs.linkSync }
    let failed = false
    let recreated: fs.Stats | undefined
    const fail = () => {
      if (failed) return
      failed = true
      expect(existsSync(plugin)).toBe(false)
      expect(read(content(saved))).toBe("the person's own content")
      if (destination === 'file') put(plugin, 'a concurrent save')
      if (destination === 'directory') mkdirSync(plugin)
      if (destination !== 'absent') recreated = lstatSync(plugin)
      throw Object.assign(new Error(`${failure} failed`), { code: 'ENOSPC' })
    }
    fs.renameSync = (from, to) => {
      if (failure === 'record' && to === stampFile('opencode') && existsSync(saved)) fail()
      return original.renameSync(from, to)
    }
    fs.linkSync = (from, to) => {
      if (failure === 'publication' && to === plugin) fail()
      return original.linkSync(from, to)
    }
    syncBuiltinESMExports()
    try {
      expect(await connect('opencode', () => {})).toMatchObject({ addon: 'error', detail: expect.stringContaining(`${failure} failed`) })
    } finally {
      Object.assign(fs, original)
      syncBuiltinESMExports()
    }
    expect(failed).toBe(true)
    if (destination === 'absent') {
      expect(read(content(plugin))).toBe("the person's own content")
      expect(lstatSync(plugin).isDirectory()).toBe(kind === 'directory')
      expect(lstatSync(plugin).mode).toBe(before.mode)
      expect(lstatSync(plugin).ino).not.toBe(lstatSync(saved).ino)
      writeFileSync(content(plugin), 'a later save')
      expect(read(content(saved))).toBe("the person's own content")
    } else {
      expect(lstatSync(plugin).ino).toBe(recreated!.ino)
      if (destination === 'file') expect(read(plugin)).toBe('a concurrent save')
      else expect(readdirSync(plugin)).toEqual([])
      expect(read(content(saved))).toBe("the person's own content")
    }
    expect(noted('opencode').installs[0]!.files ?? []).toEqual([])
    expect(under(folder).some((file) => file.endsWith('.part') || file.endsWith('.link-check'))).toBe(false)
    expect(await disconnect('opencode', () => {})).toBe(true)
    expect(existsSync(plugin)).toBe(true)
  })

  test.each(['file', 'directory'])('leaves a user-owned %s in place when its filesystem cannot make hard links', async (kind) => {
    const folder = folderOf('opencode')
    const plugin = path.join(folder, 'plugins/it-bridge.js')
    const original = kind === 'directory' ? path.join(plugin, 'notes.txt') : plugin
    put(original, "the person's own content")
    const files = under(folder)
    const link = fs.linkSync
    fs.linkSync = () => {
      throw Object.assign(new Error('hard links are unsupported'), { code: 'ENOTSUP' })
    }
    syncBuiltinESMExports()
    try {
      expect(await connect('opencode', () => {})).toMatchObject({ addon: 'error', detail: expect.stringContaining('hard links are unsupported') })
    } finally {
      fs.linkSync = link
      syncBuiltinESMExports()
    }
    expect(read(original)).toBe("the person's own content")
    expect(under(folder)).toEqual(files)
    expect(noted('opencode').installs[0]!.files ?? []).toEqual([])
    expect(await disconnect('opencode', () => {})).toBe(true)
    expect(read(original)).toBe("the person's own content")
    expect(under(folder)).toEqual(files)
  })

  test.each([
    { id: 'opencode' as const, files: ['plugins/it-bridge.js', 'skills/it/SKILL.md'] },
    { id: 'hermes' as const, files: ['plugins/it-bridge/__init__.py', 'plugins/it-bridge/plugin.yaml', 'skills/it/SKILL.md'] },
  ])('keeps a file that was already in its place beside it under another name, and leaves that copy when it is removed ($id)', async ({ id, files }) => {
    const folder = folderOf(id)
    for (const rel of files) put(path.join(folder, rel), `the person's own ${rel}`)
    const { said, say } = lines()
    expect((await connect(id, say)).addon).toBe('connected')
    for (const rel of files) {
      // The add-on is in, and what was there is beside it, whole
      expect(read(path.join(folder, rel))).not.toContain("the person's own")
      expect(read(path.join(folder, `${rel}.set-aside-by-it`))).toBe(`the person's own ${rel}`)
    }
    // The person is told which files, and where each now is
    const told = said.find((line) => line.includes('set-aside-by-it'))!
    expect(told).toContain(`${files.length} files that It had not put there`)
    for (const rel of files) expect(told).toContain(path.join(folder, `${rel}.set-aside-by-it`))
    expect(await disconnect(id, say)).toBe(true)
    // Only what It put there is gone
    expect(under(folder)).toEqual(files.map((rel) => `${rel}.set-aside-by-it`).sort())
    expect(existsSync(stampFile(id))).toBe(false)
  })

  test('removing Hermes’s add-on leaves everything else the person keeps in the skill’s folder and in the plugin’s', async () => {
    const folder = folderOf('hermes')
    put(path.join(folder, 'skills/it/SKILL.md'), 'a skill of the person’s own')
    put(path.join(folder, 'skills/it/scripts/mine.py'), 'a helper of the person’s own')
    expect((await connect('hermes', () => {})).addon).toBe('connected')
    // The person adds something of their own to the plugin's folder afterwards
    put(path.join(folder, 'plugins/it-bridge/notes.txt'), 'notes')
    expect(await disconnect('hermes', () => {})).toBe(true)
    expect(under(folder)).toEqual(['plugins/it-bridge/notes.txt', 'skills/it/SKILL.md.set-aside-by-it', 'skills/it/scripts/mine.py'])
    expect(read(path.join(folder, 'skills/it/scripts/mine.py'))).toBe('a helper of the person’s own')
    // Hermes's own command for removing a plugin would have taken the notes with it, so the
    // plugin was switched off with Hermes's own command instead
    expect(commands('hermes')).toContain('plugins disable it-bridge')
    expect(commands('hermes')).not.toContain('plugins remove it-bridge')
  })

  test('Hermes is disabled and its unchanged copied files are removed without keeping recovery folders', async () => {
    const folder = folderOf('hermes')
    expect((await connect('hermes', () => {})).addon).toBe('connected')
    expect(under(folder)).toEqual([
      'plugins/it-bridge/LICENSE.md',
      'plugins/it-bridge/__init__.py',
      'plugins/it-bridge/it-home.json',
      'plugins/it-bridge/plugin.yaml',
      'skills/it/SKILL.md',
    ])
    // Python leaves this beside code it has run: it is nobody's file
    put(path.join(folder, 'plugins/it-bridge/__pycache__/__init__.cpython-312.pyc'), 'compiled')
    expect(await disconnect('hermes', () => {})).toBe(true)
    expect(commands('hermes')).toContain('plugins disable it-bridge')
    expect(commands('hermes')).not.toContain('plugins remove it-bridge')
    expect(under(folder)).toEqual(['plugins/it-bridge/__pycache__/__init__.cpython-312.pyc'])
    expect(existsSync(path.join(folder, 'skills/it'))).toBe(false)
    // Hermes's own skills folder is never removed
    expect(existsSync(path.join(folder, 'skills'))).toBe(true)
  })

  test('an add-on whose own file the person changed, the one the app loads it from, is left whole and is not said to be gone: the person is told to look at the file, and the note of the add-on is kept', async () => {
    const folder = folderOf('opencode')
    const plugin = path.join(folder, 'plugins/it-bridge.js')
    await connect('opencode', () => {})
    writeFileSync(plugin, `${read(plugin)}\n// the person's own change\n`)
    const { said, say } = lines()
    expect(await disconnect('opencode', say)).toBe(false)
    // OpenCode still loads the changed file, so the skill that tells an agent how to treat what arrives stays with it
    expect(under(folder)).toEqual(['plugins/it-bridge.js', 'skills/it/SKILL.md', 'skills/it/it-home.json'])
    expect(said).toContain(
      `OpenCode: the file that OpenCode loads the add-on from had been changed since It put it there, so the add-on was left in OpenCode as it is. Look at the file, and delete it or move it away to finish: ${plugin}`,
    )
    expect((await statusOf('opencode'))!.addon).toBe('connected')
    expect(noted('opencode').installs[0]!.files!.map((f) => f.path)).toContain(plugin)
    // Once the person has moved it away, the rest is taken out and the add-on is seen to be gone
    rmSync(plugin)
    expect(await disconnect('opencode', () => {})).toBe(true)
    expect(under(folder)).toEqual([])
    expect(existsSync(stampFile('opencode'))).toBe(false)
  })

  test('an add-on that a newer It installed is left alone by a connector that was running before it, and replaced by setup when a person runs it with this program: they went back to this one on purpose', async () => {
    await connect('opencode', () => {})
    // As a newer It left it: another add-on, with that It's version written beside it
    const kept = JSON.parse(read(stampFile('opencode'))) as { installs: { version: string; by?: string }[] }
    expect(kept.installs[0]!.by).toBe(VERSION)
    kept.installs[0] = { ...kept.installs[0]!, version: 'the-add-on-of-a-newer-it', by: '9.9.9' }
    writeFileSync(stampFile('opencode'), JSON.stringify(kept))
    // The connector, which goes on running for a moment after an update, does not put its own back
    await connect('opencode', () => {}, true)
    expect(noted('opencode').installs[0]!.version).toBe('the-add-on-of-a-newer-it')
    expect(newerProgramSeen()).toBe(true)
    // Setup, run by a person with this program, puts this program's add-on in, and says who did
    expect((await connect('opencode', () => {})).addon).toBe('connected')
    expect([noted('opencode').installs[0]!.version, (noted('opencode').installs[0] as { by?: string }).by]).toEqual([ADDONS.opencode!.version, VERSION])
  })

  test('a file of the add-on that the person changed, other than the one the app loads it from, is left where it is while the rest is taken out, and the add-on is not said to be gone', async () => {
    const folder = folderOf('opencode')
    const skill = path.join(folder, 'skills/it/SKILL.md')
    await connect('opencode', () => {})
    writeFileSync(skill, 'the person’s own words')
    const { said, say } = lines()
    expect(await disconnect('opencode', say)).toBe(false)
    expect(under(folder)).toEqual(['skills/it/SKILL.md'])
    expect(said).toContain(
      `OpenCode: one of the add-on’s files had been changed since It put it there, and was left where it is, so the add-on is not all gone from OpenCode. Look at it, and delete it or move it away to finish: ${skill}`,
    )
    expect((await statusOf('opencode'))!.addon).toBe('not_connected')
    // Asked for again, the add-on is put in whole, and the changed file is kept beside it
    expect((await connect('opencode', () => {})).addon).toBe('connected')
    expect(read(`${skill}.set-aside-by-it`)).toBe('the person’s own words')
    expect(await disconnect('opencode', () => {})).toBe(true)
    expect(under(folder)).toEqual(['skills/it/SKILL.md.set-aside-by-it'])
  })

  test('a file the person changed after It put it there is kept aside when a newer version of the add-on is installed', async () => {
    const folder = folderOf('opencode')
    const plugin = path.join(folder, 'plugins/it-bridge.js')
    /** Makes what is noted another version's, so that the add-on is installed again. */
    const ofAnother = () => {
      const installs = noted('opencode').installs.map((i) => ({ ...i, version: 'another-version', at: 1 }))
      writeFileSync(stampFile('opencode'), JSON.stringify({ installs }))
    }
    await connect('opencode', () => {})
    writeFileSync(plugin, `${read(plugin)}\n// the person's own change\n`)
    ofAnother()
    // The file as it is now is not what It put there: it is kept, and the add-on is whole beside it
    expect((await connect('opencode', () => {})).addon).toBe('connected')
    expect(read(`${plugin}.set-aside-by-it`)).toContain("the person's own change")
    expect(read(plugin)).not.toContain("the person's own change")
    expect(under(folder)).toEqual(['plugins/it-bridge.js', 'plugins/it-bridge.js.set-aside-by-it', 'skills/it/SKILL.md', 'skills/it/it-home.json'])
    // A second copy kept aside does not write over the first
    writeFileSync(plugin, 'changed again')
    ofAnother()
    await connect('opencode', () => {})
    expect(read(`${plugin}.set-aside-by-it`)).toContain("the person's own change")
    expect(read(`${plugin}.set-aside-by-it-2`)).toBe('changed again')
  })

  test('a newer version replaces and removes unchanged files without keeping recovery copies', async () => {
    const folder = folderOf('opencode')
    const plugin = path.join(folder, 'plugins/it-bridge.js')
    await connect('opencode', () => {})
    // As another version of the add-on left it: other words in the plugin, and a file this version does not have
    const gone = path.join(folder, 'plugins/it-other.js')
    put(plugin, 'another version')
    put(gone, 'a file of another version')
    const before = noted('opencode')
    const other = before.installs[0]!
    other.version = 'another-version'
    other.at = 1
    other.files = [
      ...other.files!.filter((f) => f.path !== plugin),
      { path: plugin, sha256: sha('another version') },
      { path: gone, sha256: sha('a file of another version') },
    ]
    writeFileSync(stampFile('opencode'), JSON.stringify(before))
    const { said, say } = lines()
    expect((await connect('opencode', say)).addon).toBe('connected')
    expect(under(folder)).toEqual(['plugins/it-bridge.js', 'skills/it/SKILL.md', 'skills/it/it-home.json'])
    expect(read(plugin)).toContain('The It add-on for OpenCode')
    expect(existsSync(`${plugin}.it-recovery`)).toBe(false)
    expect(existsSync(`${gone}.it-recovery`)).toBe(false)
    expect(said.join('\n')).not.toContain('it-recovery')
    expect(noted('opencode').installs.map((i) => i.version)).toEqual([ADDONS.opencode!.version])
  })

  test.each(
    (['opencode', 'hermes'] as const).flatMap((id) =>
      ['absent', 'companion file', 'redirected folder', 'unplaced record'].map((destination) => ({ id, destination })),
    ),
  )('a first $id install that stops during unpacking can disconnect only a confirmed empty place: $destination', async ({ id, destination }) => {
    const folder = folderOf(id)
    put(path.join(folder, 'personal.txt'), 'The person keeps this.')
    const skill = path.join(folder, 'skills/it/SKILL.md')
    const outside = path.join(tmp, 'other-skills')
    if (destination === 'companion file') put(skill, 'Keep this skill.')
    if (destination === 'redirected folder') {
      put(path.join(outside, 'it/SKILL.md'), 'Keep this linked skill.')
      symlinkSync(outside, path.join(folder, 'skills'), 'junction')
    }
    const source = id === 'opencode' ? 'plugins/it-bridge.js' : 'it-bridge/__init__.py'
    const target = path.join(process.env.IT_HOME!, 'addons', id, source)
    const original = fs.openSync
    fs.openSync = ((...args: Parameters<typeof fs.openSync>) => {
      if (String(args[0]).startsWith(`${target}.`) && String(args[0]).endsWith('.part')) throw new Error('the program stopped during unpacking')
      return original(...args)
    }) as typeof fs.openSync
    syncBuiltinESMExports()
    try {
      await expect(connect(id, () => {})).rejects.toThrow('the program stopped during unpacking')
    } finally {
      fs.openSync = original
      syncBuiltinESMExports()
    }
    expect(noted(id).installs[0]!.version).toBe('installing')
    expect(noted(id).installs[0]!.files).toBeUndefined()
    if (destination === 'unplaced record') put(stampFile(id), JSON.stringify({ installs: [{ version: 'installing', at: 0 }] }))
    const record = read(stampFile(id))
    ran = []
    expect(await disconnect(id, () => {})).toBe(destination === 'absent')
    expect(commands(id).filter((words) => /remove|disable|uninstall/.test(words))).toEqual([])
    expect(read(path.join(folder, 'personal.txt'))).toBe('The person keeps this.')
    if (destination === 'absent') {
      expect(existsSync(stampFile(id))).toBe(false)
      expect(holdsAddons()).toBe(false)
    } else {
      expect(read(stampFile(id))).toBe(record)
      if (destination === 'companion file') expect(read(skill)).toBe('Keep this skill.')
      if (destination === 'redirected folder') expect(read(skill)).toBe('Keep this linked skill.')
    }
  })

  test(
    'thirty successive updates of an unchanged owned file leave no recovery folders',
    async () => {
      const plugin = path.join(folderOf('opencode'), 'plugins/it-bridge.js')
      await connect('opencode', () => {})
      for (let release = 1; release <= 30; release++) {
        const text = `the installed plugin at release ${release}`
        writeFileSync(plugin, text)
        const before = noted('opencode')
        before.installs[0]!.version = `release-${release}`
        before.installs[0]!.files!.find((f) => f.path === plugin)!.sha256 = sha(text)
        writeFileSync(stampFile('opencode'), JSON.stringify(before))
        expect((await connect('opencode', () => {})).addon).toBe('connected')
        expect(existsSync(`${plugin}.it-recovery`)).toBe(false)
      }
      expect(await disconnect('opencode', () => {})).toBe(true)
      expect(existsSync(`${plugin}.it-recovery`)).toBe(false)
    },
    // Thirty is more updates than there are recovery slots, and each one writes, flushes and
    // renames files. On Windows a program that looks into every new file can keep a rename
    // waiting for a while, which It tries again for up to three seconds, so on CI's Windows
    // runners the thirty have taken from three seconds to past thirty
    process.platform === 'win32' ? 120_000 : 30_000,
  )

  test.each([false, true])('removal clears leftover owned originals and keeps a personal recovery edit when present is %s', async (edited) => {
    await connect('opencode', () => {})
    const plugin = path.join(folderOf('opencode'), 'plugins/it-bridge.js')
    const saved = keepOriginal(plugin)
    restoreAbsent(saved, plugin)
    mkdirSync(path.join(`${plugin}.it-recovery`, '2'))
    if (edited) writeFileSync(saved, 'the person saved this during an interrupted update')
    expect(await disconnect('opencode', () => {})).toBe(true)
    expect(existsSync(`${plugin}.it-recovery`)).toBe(edited)
    if (edited) expect(read(saved)).toBe('the person saved this during an interrupted update')
  })

  test('an update clears unchanged originals from failed attempts before reserving a recovery slot', async () => {
    await connect('opencode', () => {})
    const plugin = path.join(folderOf('opencode'), 'plugins/it-bridge.js')
    writeFileSync(plugin, 'the previous version')
    const before = noted('opencode')
    before.installs[0]!.version = 'previous-version'
    before.installs[0]!.files!.find((f) => f.path === plugin)!.sha256 = sha('the previous version')
    writeFileSync(stampFile('opencode'), JSON.stringify(before))
    for (let attempt = 0; attempt < ORIGINAL_LIMIT; attempt++) restoreAbsent(keepOriginal(plugin), plugin)
    expect((await connect('opencode', () => {})).addon).toBe('connected')
    expect(existsSync(`${plugin}.it-recovery`)).toBe(false)
    expect(await disconnect('opencode', () => {})).toBe(true)
    expect(existsSync(`${plugin}.it-recovery`)).toBe(false)
  })

  test('removal clears an empty recovery folder left before its ownership note was written', async () => {
    await connect('opencode', () => {})
    const plugin = path.join(folderOf('opencode'), 'plugins/it-bridge.js')
    mkdirSync(`${plugin}.it-recovery`)
    expect(await disconnect('opencode', () => {})).toBe(true)
    expect(existsSync(plugin)).toBe(false)
    expect(existsSync(`${plugin}.it-recovery`)).toBe(false)
  })

  test.each(['an earlier plugin', 'a personal edit'])('keeps ownership of an obsolete file recreated with %s during preservation', async (recreated) => {
    await connect('opencode', () => {})
    const file = path.join(folderOf('opencode'), 'plugins/obsolete.js')
    put(file, 'an earlier plugin')
    const before = noted('opencode')
    before.installs[0]!.version = 'another-version'
    before.installs[0]!.files!.push({ path: file, sha256: sha('an earlier plugin') })
    writeFileSync(stampFile('opencode'), JSON.stringify(before))
    const rename = fs.renameSync
    fs.renameSync = (from, to) => {
      rename(from, to)
      if (String(from) === file) writeFileSync(file, recreated)
    }
    syncBuiltinESMExports()
    const { said, say } = lines()
    try {
      expect(await connect('opencode', say)).toMatchObject({ addon: 'error', detail: expect.stringContaining('recreated') })
    } finally {
      fs.renameSync = rename
      syncBuiltinESMExports()
    }
    expect(read(file)).toBe(recreated)
    expect(read(`${file}.it-recovery/1/original`)).toBe('an earlier plugin')
    expect(noted('opencode').installs[0]!.files).toContainEqual({ path: file, sha256: sha('an earlier plugin') })
    expect(said.join('\n')).toContain(`${file}.it-recovery`)
    expect(await disconnect('opencode', () => {})).toBe(recreated === 'an earlier plugin')
    expect(existsSync(file)).toBe(recreated !== 'an earlier plugin')
  })

  test.each(['replace', 'obsolete', 'remove'])('keeps a last-moment external save during copied-file %s', async (operation) => {
    await connect('opencode', () => {})
    const folder = folderOf('opencode')
    const file = path.join(folder, operation === 'obsolete' ? 'plugins/old.js' : 'plugins/it-bridge.js')
    const before = noted('opencode')
    if (operation !== 'remove') {
      put(file, 'an earlier version')
      before.installs[0]!.version = 'another-version'
      before.installs[0]!.files = [...before.installs[0]!.files!.filter((f) => f.path !== file), { path: file, sha256: sha('an earlier version') }]
      writeFileSync(stampFile('opencode'), JSON.stringify(before))
    }
    const rename = fs.renameSync
    let saved = false
    fs.renameSync = (from, to) => {
      if (from === realpathSync(path.dirname(file)) + path.sep + path.basename(file)) {
        saved = true
        writeFileSync(file, 'the final external save')
      }
      return rename(from, to)
    }
    syncBuiltinESMExports()
    const { said, say } = lines()
    try {
      if (operation === 'remove') expect(await disconnect('opencode', say)).toBe(true)
      else expect((await connect('opencode', say)).addon).toBe('connected')
    } finally {
      fs.renameSync = rename
      syncBuiltinESMExports()
    }
    expect(saved).toBe(true)
    expect(read(`${file}.it-recovery/1/original`)).toBe('the final external save')
    expect(said.join('\n')).toContain(`${file}.it-recovery`)
    expect(said.join('\n')).not.toContain('the final external save')
  })

  test('leaves a file created in the Hermes folder just before its removal command', async () => {
    await connect('hermes', () => {})
    const file = path.join(folderOf('hermes'), 'plugins/it-bridge/new-notes.txt')
    const run = fake.execFile.getMockImplementation()!
    fake.execFile.mockImplementation((bin, args, ...rest) => {
      if (bin === 'hermes' && args.map((word: string) => word.replace(/^"(.*)"$/, '$1')).join(' ') === 'plugins disable it-bridge') put(file, 'new notes')
      return run(bin, args, ...rest)
    })
    expect(await disconnect('hermes', () => {})).toBe(true)
    expect(read(file)).toBe('new notes')
    expect(commands('hermes')).not.toContain('plugins remove it-bridge')
  })

  test('reports recovery counts without paths or contents in service logs', async () => {
    await connect('opencode', () => {})
    const { said, say } = lines()
    const file = path.join(folderOf('opencode'), 'plugins/it-bridge.js')
    const rename = fs.renameSync
    fs.renameSync = (from, to) => {
      if (from === file) writeFileSync(file, 'a last-moment personal save')
      return rename(from, to)
    }
    syncBuiltinESMExports()
    try {
      expect(await disconnect('opencode', say, {}, true)).toBe(true)
    } finally {
      fs.renameSync = rename
      syncBuiltinESMExports()
    }
    expect(said.join('\n')).toContain('originals were kept for recovery')
    expect(said.join('\n')).not.toContain(tmp)
  })

  test('Hermes is told to enable the add-on with its input closed, so that a question it asks there takes its answer no and does not wait', async () => {
    // Hermes 0.20.1 asks whether a plugin may replace its own tools as it enables one, and
    // waits while its input is open: setup then waited a minute and called the install failed
    const real = fake.execFile.getMockImplementation()!
    const closed: string[] = []
    fake.execFile.mockImplementation(
      (command: string, given: string[], options: { env: NodeJS.ProcessEnv }, done: (err: Error | null, out: string, err2: string) => void) => {
        real(command, given, options, done)
        const words = given.map((word) => word.replace(/^"(.*)"$/, '$1')).join(' ')
        return { stdin: { end: () => void closed.push(`${command} ${words}`) } }
      },
    )
    expect((await connect('hermes', () => {})).addon).toBe('connected')
    expect(closed).toContain('hermes plugins enable it-bridge')
    expect(closed.every((said) => said === 'hermes plugins enable it-bridge')).toBe(true)
  })

  test('an install that stops half way leaves a note of every file it wrote, and they are removed with it', async () => {
    const folder = folderOf('hermes')
    failing = ['hermes plugins enable it-bridge']
    expect((await connect('hermes', () => {})).addon).toBe('error')
    expect(noted('hermes').installs[0]!.version).toBe('installing')
    expect(
      noted('hermes')
        .installs[0]!.files!.map((f) => path.relative(folder, f.path).split(path.sep).join('/'))
        .sort(),
    ).toEqual(under(folder))
    failing = []
    expect(await disconnect('hermes', () => {})).toBe(true)
    expect(under(folder)).toEqual([])
  })

  test.each([
    ['cannot be read', 'not a note'],
    ['holds no list of installations', JSON.stringify({ version: 'some-version', at: 1 })],
  ])('an installation whose note %s stays untouched until its record is restored', async (_, note) => {
    const folder = folderOf('opencode')
    put(path.join(folder, 'plugins/it-bridge.js'), '// The It add-on for OpenCode, with words that are not this version’s')
    put(path.join(folder, 'skills/it/SKILL.md'), 'and here')
    put(path.join(folder, 'skills/it/more.md'), 'something the person keeps beside it')
    put(stampFile('opencode'), note)
    const before = under(folder)
    expect(await disconnect('opencode', () => {})).toBe(false)
    expect((await connect('opencode', () => {})).addon).toBe('error')
    expect(under(folder)).toEqual(before)
    expect(read(stampFile('opencode'))).toBe(note)
  })

  test('an install that is stopped the moment a file is in its place, before anything more can be written down, has a note of that file all the same, and it is taken out with the rest', async () => {
    const folder = folderOf('opencode')
    const skill = path.join(folder, 'skills/it/SKILL.md')
    // The program is stopped once the skill is where OpenCode finds it: nothing it would have
    // put in place after that, a note or a file, is put in place
    const real = { renameSync: fs.renameSync, linkSync: fs.linkSync }
    let stopped = false
    for (const method of ['renameSync', 'linkSync'] as const) {
      fs[method] = (from, to) => {
        if (stopped) throw new Error('the program was stopped before this')
        real[method](from, to)
        if (path.resolve(String(to)) === skill) stopped = true
      }
    }
    syncBuiltinESMExports()
    try {
      await connect('opencode', () => {}).catch(() => {})
    } finally {
      Object.assign(fs, real)
      syncBuiltinESMExports()
    }
    expect(stopped).toBe(true)
    expect(read(skill)).toBe(SKILL)
    expect(noted('opencode').installs[0]!.version).toBe('installing')
    // A program started afresh is asked to take the add-on out, and leaves nothing of it for an agent to find
    expect(await disconnect('opencode', () => {})).toBe(true)
    expect(under(folder)).toEqual([])
    expect(existsSync(stampFile('opencode'))).toBe(false)
  })

  test('a file of the person’s own that stood where an install was stopped before it reached that file is still theirs, and stays when the add-on is taken out', async () => {
    const folder = folderOf('opencode')
    const plugin = path.join(folder, 'plugins/it-bridge.js')
    const skill = path.join(folder, 'skills/it/SKILL.md')
    put(skill, 'a skill of the person’s own')
    // Stopped once the plugin is in its place, with the skill not yet come to
    const real = { renameSync: fs.renameSync, linkSync: fs.linkSync }
    let stopped = false
    for (const method of ['renameSync', 'linkSync'] as const) {
      fs[method] = (from, to) => {
        if (stopped) throw new Error('the program was stopped before this')
        real[method](from, to)
        if (path.resolve(String(to)) === plugin) stopped = true
      }
    }
    syncBuiltinESMExports()
    try {
      await connect('opencode', () => {}).catch(() => {})
    } finally {
      Object.assign(fs, real)
      syncBuiltinESMExports()
    }
    expect(stopped).toBe(true)
    expect(await disconnect('opencode', () => {})).toBe(true)
    expect(under(folder)).toEqual(['skills/it/SKILL.md'])
    expect(read(skill)).toBe('a skill of the person’s own')
  })

  const replacement = async () => {
    await connect('opencode', () => {})
    const plugin = path.join(folderOf('opencode'), 'plugins/it-bridge.js')
    const old = 'The previous It add-on for OpenCode.'
    put(plugin, old)
    const record = noted('opencode')
    record.installs[0]!.version = 'previous-version'
    record.installs[0]!.files!.find((f) => f.path === plugin)!.sha256 = sha(old)
    put(stampFile('opencode'), JSON.stringify(record))
    return { plugin, old }
  }
  const interruptReplacement = async (plugin: string, boundary: string) => {
    const original = { renameSync: fs.renameSync, linkSync: fs.linkSync }
    let stopped = false
    let fileWritten = false
    let noteWrites = 0
    for (const method of ['renameSync', 'linkSync'] as const) {
      fs[method] = (from, to) => {
        if (stopped) throw new Error('the program was stopped')
        const target = path.resolve(String(to))
        const isRecord = target === stampFile('opencode')
        const record = isRecord ? JSON.parse(read(String(from))) : undefined
        if (isRecord) noteWrites++
        const pending = record?.installs[0]?.files?.find((f: { path: string }) => f.path === plugin)?.previousSha256 !== undefined
        if (
          (boundary === 'before the first record' && isRecord && noteWrites === 1) ||
          (boundary === 'before the intent record' && pending) ||
          (boundary === 'before the replacement' && target === plugin) ||
          (boundary === 'before the completed record' && isRecord && record.installs[0].version !== 'installing')
        ) {
          stopped = true
          throw new Error('the program was stopped')
        }
        original[method](from, to)
        if (target === plugin) fileWritten = true
        if (
          (boundary === 'after the intent record' && pending) ||
          (boundary === 'after the replacement' && target === plugin) ||
          (boundary === 'after the file record' && isRecord && fileWritten && !pending)
        )
          stopped = true
      }
    }
    syncBuiltinESMExports()
    try {
      const result = await connect('opencode', () => {}).catch(() => undefined)
      expect(result?.addon).not.toBe('connected')
    } finally {
      Object.assign(fs, original)
      syncBuiltinESMExports()
    }
    expect(stopped).toBe(true)
  }

  test.each(
    [
      'before the first record',
      'before the intent record',
      'after the intent record',
      'before the replacement',
      'after the replacement',
      'after the file record',
      'before the completed record',
    ].flatMap((boundary) => ['reconnect', 'disconnect'].map((recovery) => ({ boundary, recovery }))),
  )('a replacement stopped $boundary retains ownership for $recovery', async ({ boundary, recovery }) => {
    const { plugin } = await replacement()
    await interruptReplacement(plugin, boundary)
    const record = noted('opencode').installs[0]!.files!.find((f) => f.path === plugin)!
    // Publication first preserves the old file. A stopped process may leave those bytes
    // only in the recovery folder, with the live name absent. They remain owned either way.
    const left = existsSync(plugin) ? plugin : path.join(`${plugin}.it-recovery`, '1', 'original')
    expect([record.sha256, record.previousSha256]).toContain(sha(read(left)))
    if (recovery === 'reconnect') {
      expect((await connect('opencode', () => {})).addon).toBe('connected')
      expect(noted('opencode').installs[0]!.files!.every((f) => f.previousSha256 === undefined)).toBe(true)
      expect(under(folderOf('opencode')).some((f) => f.includes('set-aside'))).toBe(false)
    }
    expect(await disconnect('opencode', () => {})).toBe(true)
    expect(under(folderOf('opencode'))).toEqual([])
  })

  test.each(['before the replacement', 'after the replacement'])('consecutive partial upgrades retain the bytes actually left %s', async (boundary) => {
    const { plugin } = await replacement()
    await interruptReplacement(plugin, boundary)
    const left = existsSync(plugin) ? sha(read(plugin)) : undefined
    const files = ADDONS.opencode!.files
    const previous = files['plugins/it-bridge.js']!
    files['plugins/it-bridge.js'] = `${previous}\n// The next version.\n`
    try {
      await interruptReplacement(plugin, 'before the replacement')
      expect(noted('opencode').installs[0]!.files!.find((f) => f.path === plugin)!.previousSha256).toBe(left)
      expect(await disconnect('opencode', () => {})).toBe(true)
      expect(under(folderOf('opencode'))).toEqual([])
    } finally {
      files['plugins/it-bridge.js'] = previous
    }
  })

  test('a file changed after an interrupted replacement stays with the person', async () => {
    const { plugin } = await replacement()
    await interruptReplacement(plugin, 'after the replacement')
    put(plugin, 'The person changed the plugin.')
    expect(await disconnect('opencode', () => {})).toBe(false)
    expect(read(plugin)).toBe('The person changed the plugin.')
    expect(existsSync(stampFile('opencode'))).toBe(true)
    expect((await connect('opencode', () => {})).addon).toBe('connected')
    expect(read(`${plugin}.set-aside-by-it`)).toBe('The person changed the plugin.')
  })

  test('a failed record removal does not report a completed disconnect or lose the remaining ownership', async () => {
    await connect('opencode', () => {})
    const original = fs.rmSync
    fs.rmSync = ((file: fs.PathLike, options?: fs.RmOptions) => {
      if (String(file) === stampFile('opencode')) throw new Error('the record could not be removed')
      original(file, options)
    }) as typeof fs.rmSync
    syncBuiltinESMExports()
    try {
      await expect(disconnect('opencode', () => {})).rejects.toThrow('the record could not be removed')
    } finally {
      fs.rmSync = original
      syncBuiltinESMExports()
    }
    expect(existsSync(stampFile('opencode'))).toBe(true)
    expect(await disconnect('opencode', () => {})).toBe(true)
    expect(existsSync(stampFile('opencode'))).toBe(false)
  })

  test('a failed record update during disconnect keeps both profiles recorded for retry', async () => {
    const folders = [path.join(tmp, 'profile-one'), path.join(tmp, 'profile-two')]
    for (const folder of folders) {
      vi.stubEnv('XDG_CONFIG_HOME', folder)
      await connect('opencode', () => {})
    }
    const original = fs.renameSync
    fs.renameSync = ((from: fs.PathLike, to: fs.PathLike) => {
      if (String(to) === stampFile('opencode')) throw new Error('the remaining installation could not be recorded')
      original(from, to)
    }) as typeof fs.renameSync
    syncBuiltinESMExports()
    try {
      await expect(disconnect('opencode', () => {})).rejects.toThrow('the remaining installation could not be recorded')
    } finally {
      fs.renameSync = original
      syncBuiltinESMExports()
    }
    expect(noted('opencode').installs).toHaveLength(2)
    expect(await disconnect('opencode', () => {})).toBe(true)
    for (const folder of folders) expect(under(folder)).toEqual([])
  })

  test('the note of an installation says where it was made and names every file written, with a checksum of each, and is the person’s alone to read', async () => {
    vi.stubEnv('XDG_CONFIG_HOME', path.join(tmp, 'settings'))
    const folder = folderOf('opencode')
    await connect('opencode', () => {})
    const [made] = noted('opencode').installs
    expect(made).toMatchObject({ version: ADDONS.opencode!.version, env: { XDG_CONFIG_HOME: path.join(tmp, 'settings') }, dir: folder })
    expect(made!.files!.map((f) => f.path).sort()).toEqual(under(folder).map((rel) => path.join(folder, rel)))
    for (const f of made!.files!) expect(f.sha256).toBe(sha(readFileSync(f.path)))
    if (process.platform !== 'win32') expect(statSync(stampFile('opencode')).mode & 0o777).toBe(0o600)
    // And the note holds its installations and nothing beside them
    expect(Object.keys(noted('opencode'))).toEqual(['installs'])
  })
})

/** A folder's permissions mean nothing to an administrator, and Windows keeps them another way. */
const permissionsHold = process.platform !== 'win32' && process.getuid?.() !== 0

describe('the skill, for the two apps whose add-on is a plugin of their own', () => {
  // A skill inside a plugin is listed to the agent as "it-bridge:it". Beside the person's own
  // skills it is listed as "it". So the plugin carries the hooks alone, and the skill is copied.
  const APPS = [
    { id: 'claude-code' as const, bin: 'claude', variable: 'CLAUDE_CONFIG_DIR', label: 'Claude Code' },
    { id: 'codex' as const, bin: 'codex', variable: 'CODEX_HOME', label: 'Codex' },
  ]
  test.each(APPS.flatMap((app) => [false, true].map((edited) => ({ ...app, edited }))))(
    'keeps a recreated companion skill on record after removing the plugin from $label, with a personal edit $edited',
    async ({ id, bin, edited }) => {
      await connect(id, () => {})
      const skill = path.join(folderOf(bin), 'skills/it/SKILL.md')
      const recreated = edited ? 'a personal edit' : SKILL
      const rename = fs.renameSync
      fs.renameSync = (from, to) => {
        rename(from, to)
        if (String(from) === skill) writeFileSync(skill, recreated)
      }
      syncBuiltinESMExports()
      const { said, say } = lines()
      try {
        expect(await disconnect(id, say)).toBe(false)
      } finally {
        fs.renameSync = rename
        syncBuiltinESMExports()
      }
      expect(read(skill)).toBe(recreated)
      expect(read(`${skill}.it-recovery/1/original`)).toBe(SKILL)
      expect(noted(id).installs[0]!.files).toContainEqual({ path: skill, sha256: sha(SKILL) })
      expect(said.join('\n')).toContain('not all gone')
      expect(kept[bin]!.get(folderOf(bin))!.on).toBeUndefined()
      expect(await disconnect(id, () => {})).toBe(!edited)
      expect(existsSync(skill)).toBe(edited)
      if (edited) {
        expect(read(skill)).toBe(recreated)
        rmSync(skill)
        expect(await disconnect(id, () => {})).toBe(true)
      }
      expect(existsSync(stampFile(id))).toBe(false)
    },
  )
  test.each(APPS)('$label is given the skill beside the person’s own skills, and it is taken out again with the add-on', async ({ id, bin }) => {
    const skill = path.join(folderOf(bin), 'skills/it/SKILL.md')
    expect((await connect(id, () => {})).addon).toMatch(/^(connected|needs_approval)$/)
    expect(read(skill)).toBe(SKILL)
    // It is noted as a file this program put there, by where it is and what it held, beside Codex's file of rules
    expect(noted(id).installs[0]!.files!.map((f) => f.path)).toEqual(id === 'codex' ? [skill, path.join(folderOf(bin), 'rules/it.rules')] : [skill])
    // Connected again, nothing is set aside and nothing is said of it: the file is its own, and as it left it
    const { said, say } = lines()
    await connect(id, say)
    expect(said.filter((line) => /set aside|kept beside|had not put there/.test(line))).toEqual([])
    expect(under(path.dirname(skill))).toEqual(['SKILL.md'])
    expect(await disconnect(id, () => {})).toBe(true)
    expect(existsSync(`${skill}.it-recovery`)).toBe(false)
    expect(existsSync(stampFile(id))).toBe(false)
  })
  test.each(APPS)('where $label is told to keep its settings elsewhere, the skill goes there', async ({ id, bin, variable }) => {
    const elsewhere = path.join(tmp, `settings-of-${bin}`)
    vi.stubEnv(variable, elsewhere)
    await connect(id, () => {})
    expect(read(path.join(elsewhere, 'skills/it/SKILL.md'))).toBe(SKILL)
    expect(existsSync(path.join(person, `.${bin}`, 'skills/it/SKILL.md'))).toBe(false)
    // And it is taken out from there, though the variable has gone since
    vi.stubEnv(variable, '')
    delete process.env[variable]
    expect(await disconnect(id, () => {})).toBe(true)
    expect(existsSync(path.join(elsewhere, 'skills/it'))).toBe(false)
  })
  test.each(APPS)(
    'a skill of that name the person had in $label is kept under another name, and what they keep beside it is left alone',
    async ({ id, bin, label }) => {
      const folder = path.join(folderOf(bin), 'skills/it')
      put(path.join(folder, 'SKILL.md'), 'a skill of the person’s own')
      put(path.join(folder, 'notes.md'), 'something the person keeps beside it')
      const { said, say } = lines()
      await connect(id, say)
      expect(read(path.join(folder, 'SKILL.md'))).toBe(SKILL)
      expect(read(path.join(folder, 'SKILL.md.set-aside-by-it'))).toBe('a skill of the person’s own')
      expect(said).toContain(
        `${label}: one file that It had not put there, or that had been changed since, was in the add-on’s place. Nothing was written over: it is kept beside the add-on, as ${path.join(folder, 'SKILL.md.set-aside-by-it')}`,
      )
      expect(await disconnect(id, () => {})).toBe(true)
      // Its own file is gone, and the person's two are where they were, in a folder that is therefore not taken away
      expect(under(folder)).toEqual(['SKILL.md.set-aside-by-it', 'notes.md'])
    },
  )
  test.each(APPS)('a skill the person has changed since is theirs, and stays when $label is disconnected', async ({ id, bin, label }) => {
    const skill = path.join(folderOf(bin), 'skills/it/SKILL.md')
    await connect(id, () => {})
    writeFileSync(skill, `${read(skill)}\nA line of the person’s own.\n`)
    const { said, say } = lines()
    expect(await disconnect(id, say)).toBe(false)
    expect(read(skill)).toContain('A line of the person’s own.')
    expect(said.join('\n')).toContain(
      `one of the add-on’s files had been changed since It put it there, and was left where it is, so the add-on is not all gone from ${label}`,
    )
    // The plugin itself was taken out by the app's own command
    expect((await statusOf(id))!.addon).toBe('not_connected')
  })
  test.each(APPS)(
    'the skill stays in $label for as long as the plugin does: it is not taken out while the app’s own command will not let the plugin go, or cannot say whether it has',
    async ({ id, bin, label }) => {
      const skill = path.join(folderOf(bin), 'skills/it/SKILL.md')
      await connect(id, () => {})
      // The app will not take the plugin out just now: its settings are in use, say
      failing = [`${bin} ${bin === 'claude' ? `plugin uninstall ${ID}` : `plugin remove ${ID}`}`]
      const { said, say } = lines()
      expect(await disconnect(id, say)).toBe(false)
      expect(kept[bin]!.get(folderOf(bin))!.on).toBe(true)
      expect(read(skill)).toBe(SKILL)
      expect(said).toContain(`${label}: removal has not been confirmed, so the companion files and installation note are kept for another try`)
      // Asked for again meanwhile, the add-on is whole and nothing has to be put back
      expect((await connect(id, () => {})).addon).toMatch(/^(connected|needs_approval)$/)
      expect(read(skill)).toBe(SKILL)
      // Nor is it taken out while the app cannot be asked whether the plugin is still there
      failing = [`${bin} ${bin === 'claude' ? 'plugin list --json' : 'plugin list --marketplace it'}`]
      expect(await disconnect(id, () => {})).toBe(false)
      expect(read(skill)).toBe(SKILL)
      // Once the plugin is seen to be gone, the skill goes with it
      failing = []
      expect(await disconnect(id, () => {})).toBe(true)
      expect(existsSync(skill)).toBe(false)
      expect(existsSync(`${skill}.it-recovery`)).toBe(false)
      expect(existsSync(stampFile(id))).toBe(false)
    },
  )
  test.each(APPS)(
    'a skill that is gone from $label while the plugin is still there, as an It from before left it after a removal that failed, is put back when $label is connected again',
    async ({ id, bin, label }) => {
      const skill = path.join(folderOf(bin), 'skills/it/SKILL.md')
      await connect(id, () => {})
      rmSync(skill)
      const { said, say } = lines()
      expect((await connect(id, say)).addon).toMatch(/^(connected|needs_approval)$/)
      expect(said).toEqual([`connecting ${label}`])
      expect(read(skill)).toBe(SKILL)
      // A skill the person has changed is theirs, and is no reason to put anything in again
      writeFileSync(skill, `${SKILL}\nA line of the person’s own.\n`)
      const again = lines()
      await connect(id, again.say)
      expect(again.said).toEqual([])
      expect(read(skill)).toContain('A line of the person’s own.')
    },
  )
  test.each(APPS)(
    'an add-on of $label that an It from before installed, with the skill inside the plugin, is replaced by one with the skill beside it',
    async ({ id, bin }) => {
      await connect(id, () => {})
      const skill = path.join(folderOf(bin), 'skills/it/SKILL.md')
      // As an It from before left its note: an add-on of another version, and no list of files, since it copied none
      rmSync(skill)
      const before = noted(id).installs[0]!
      writeFileSync(stampFile(id), JSON.stringify({ installs: [{ version: 'an-earlier-one', at: before.at, by: '0.1.10', env: before.env }] }))
      const { said, say } = lines()
      expect((await connect(id, say)).addon).toMatch(/^(connected|needs_approval)$/)
      expect(read(skill)).toBe(SKILL)
      expect(noted(id).installs).toHaveLength(1)
      expect(said.filter((line) => /set aside|kept beside|had not put there/.test(line))).toEqual([])
      // And one such installation that is only ever disconnected has no skill to take out, and is gone all the same
      rmSync(skill)
      writeFileSync(stampFile(id), JSON.stringify({ installs: [{ version: 'an-earlier-one', at: before.at, by: '0.1.10', env: before.env }] }))
      expect(await disconnect(id, () => {})).toBe(true)
      expect(existsSync(stampFile(id))).toBe(false)
    },
  )
})

describe('an app that does not say whether it has the add-on', () => {
  // What each app is asked, and what may never be run of it on the ground that it did not answer
  const ASKED = [
    { id: 'claude-code' as const, bin: 'claude', question: 'plugin list --json' },
    { id: 'codex' as const, bin: 'codex', question: 'plugin list --marketplace it' },
    { id: 'pi' as const, bin: 'pi', question: 'list' },
    { id: 'hermes' as const, bin: 'hermes', question: 'plugins list --json --no-bundled' },
    { id: 'openclaw' as const, bin: 'openclaw', question: 'plugins inspect it-bridge --json' },
    { id: 'opencode' as const, bin: 'opencode', question: 'debug paths' },
    // One that does not even say its version in time is there, and is no more known to be without the add-on
    ...(['claude-code', 'codex', 'pi', 'hermes', 'openclaw', 'opencode'] as const).map((id) => ({
      id,
      bin: id === 'claude-code' ? 'claude' : id,
      question: '--version',
    })),
  ]
  const changes = (bin: string) => commands(bin).filter((said) => /\b(?:install|uninstall|add|remove|enable|disable|update)\b/.test(said))
  const filesOf = (dir: string) => under(dir).map((file) => [file, read(path.join(dir, file))])

  test.each(ASKED)(
    '$id, cut off at `$question`, is not said to be without it, and nothing is put in, taken out or forgotten',
    async ({ id, bin, question }) => {
      vi.stubEnv('IT_HARNESSES', id)
      await connect(id, () => {})
      const [record, files, had] = [
        read(stampFile(id)),
        filesOf(folderOf(bin)),
        JSON.stringify([...(kept[bin]?.values() ?? [])].map((k) => ({ ...k, packages: [...(k.packages ?? [])] }))),
      ]
      const same = () => {
        expect(changes(bin)).toEqual([])
        expect(read(stampFile(id))).toBe(record)
        expect(filesOf(folderOf(bin))).toEqual(files)
        expect(JSON.stringify([...(kept[bin]?.values() ?? [])].map((k) => ({ ...k, packages: [...(k.packages ?? [])] })))).toBe(had)
      }
      hanging = [`${bin} ${question}`]
      ran = []
      const seen = await statusOf(id)
      expect(seen).toMatchObject({
        id,
        addon: 'no_answer',
        detail: expect.stringMatching(/did not answer in time when It asked whether it has It’s add-on\. .*Run `.+` to see why\.$/),
      })
      same()
      // What the connector does every half hour, and what `it setup` does: each leaves it as it is, and says why
      const inBackground = lines()
      expect(await reconcile([id], inBackground.say, true)).toEqual([])
      expect(inBackground.said).toEqual([expect.stringMatching(/: it did not answer when asked about its add-on, which was left as it is \(no_answer\)$/)])
      same()
      // A person who runs setup is told what to look at, where the app has a check of its own for that
      const byPerson = lines()
      await reconcile([id], byPerson.say)
      expect(byPerson.said).toEqual([
        expect.stringMatching(/did not answer in time when It asked whether it has It’s add-on|It could not (?:verify|inspect) .* Nothing was changed\. Run /),
      ])
      same()
      // Nor is it brought up to date, which is said and not passed over
      const refreshed = lines()
      expect(await refresh(refreshed.say)).toEqual([expect.objectContaining({ id, did: 'failed' })])
      expect(refreshed.said).toEqual([expect.stringMatching(/did not answer in time when It asked whether it has It’s add-on/)])
      same()
      // Turned back on from the site, it is not either
      expect(await turnBackOn(id)).toMatchObject({ ok: false, code: 'no_answer' })
      same()
      // Once it answers again, it is as it was
      hanging = []
      expect((await statusOf(id))!.addon).toMatch(/^(connected|needs_approval)$/)
    },
  )

  test('is not said to have kept It waiting where it answered at once with an error, and is left as it is all the same', async () => {
    vi.stubEnv('IT_HARNESSES', 'pi')
    await connect('pi', () => {})
    const record = read(stampFile('pi'))
    const answers = fake.execFile.getMockImplementation()!
    fake.execFile.mockImplementation((...args: unknown[]) => {
      // On Windows each word comes in quotation marks
      if ((args[1] as string[])[0]!.replaceAll('"', '') !== 'list') return answers(...args)
      ;(args.at(-1) as (err: Error | null, out: string, stderr: string) => void)(
        Object.assign(new Error('settings.json: a comma too many'), { code: 1 }),
        '',
        '',
      )
      return undefined
    })
    ran = []
    expect(await statusOf('pi')).toMatchObject({
      addon: 'error',
      detail: 'Pi did not say whether it has It’s add-on. It asks again within half an hour. Run `pi list` to see why.',
    })
    const { said, say } = lines()
    await reconcile(['pi'], say, true)
    expect(said).toEqual(['Pi: its add-on could not be looked at or installed'])
    // A person is told once, with what to run
    const byPerson = lines()
    await reconcile(['pi'], byPerson.say)
    expect(byPerson.said).toEqual(['Pi: Pi did not say whether it has It’s add-on. It asks again within half an hour. Run `pi list` to see why.'])
    expect(await turnBackOn('pi')).toMatchObject({ ok: false, code: 'refused' })
    expect(changes('pi')).toEqual([])
    expect(read(stampFile('pi'))).toBe(record)
  })

  test('goes on standing as it did where it has only just stopped answering, and is said not to answer some minutes later', () => {
    let now = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const missed = new Map<string, number>()
    const was = { id: 'pi' as const, version: '0.90.0', addon: 'connected' as const }
    const other = { id: 'codex' as const, version: '1.0.0', addon: 'connected' as const }
    const silent = { id: 'pi' as const, addon: 'no_answer' as const }
    expect(steadied([was, other], [silent, { ...other, addon: 'disabled' }], missed)).toEqual([was, { ...other, addon: 'disabled' }])
    // The second look of a slow start is the same slow moment
    now += 20_000
    expect(steadied([was, other], [silent, other], missed)).toEqual([was, other])
    now += MISSED_FOR_MS
    expect(steadied([was, other], [silent, other], missed)).toEqual([silent, other])
    // It answers, and the count begins anew
    expect(steadied([silent, other], [was, other], missed)).toEqual([was, other])
    expect(steadied([was, other], [silent, other], missed)).toEqual([was, other])
    // One of which nothing was known is said to be silent at once
    expect(steadied([], [silent], new Map())).toEqual([silent])
  })

  test('has the time it took written in the log, by its name and what it was asked, where it was long', async () => {
    vi.stubEnv('IT_HARNESSES', 'pi')
    let clock = 0
    vi.spyOn(performance, 'now').mockImplementation(() => clock)
    const answers = fake.execFile.getMockImplementation()!
    fake.execFile.mockImplementation((...args: unknown[]) => {
      if ((args[1] as string[]).join(' ').includes('list')) clock += 15_000
      return answers(...args)
    })
    const { said, say } = lines()
    await detectAll([], { say })
    expect(said).toEqual(['timing: look_pi_addon 15000ms'])
  })

  test('keeps no other app waiting: each is told of as soon as the look is through with it', async () => {
    vi.stubEnv('IT_HARNESSES', 'pi,opencode')
    const answers = fake.execFile.getMockImplementation()!
    // Pi's command answers only once the look has told of OpenCode, or never, and the test would end there
    let told!: () => void
    const opencode = new Promise<void>((resolve) => (told = resolve))
    fake.execFile.mockImplementation((...args: unknown[]) => {
      if ((args[1] as string[]).join(' ').includes('list')) {
        void opencode.then(() => answers(...args))
        return { on: () => {}, kill: () => {} }
      }
      return answers(...args)
    })
    const through: string[] = []
    const all = await detectAll([], {
      through: (h) => {
        through.push(h.id)
        if (h.id === 'opencode') told()
      },
    })
    expect(through).toEqual(['opencode', 'pi'])
    expect(all.map((h) => h.id).sort()).toEqual(['opencode', 'pi'])
  })
})

describe('the file of rules that lets `it` out of Codex’s sandbox', () => {
  // Codex's sandbox reaches nothing on this machine as Codex comes, so `it setup` writes a file of
  // rules of It's own beside Codex's, which lets `it` through. It is owned as the skill is, and a
  // file of that name that It did not write, or that was changed since, is the person's: it is
  // neither written over nor set aside, since a file set aside would no longer do what it did.
  const rulesIn = (folder: string) => path.join(folder, ...CODEX_RULES_REL.split('/'))
  const skillIn = (folder: string) => path.join(folder, 'skills/it/SKILL.md')
  const files = () => noted('codex').installs[0]!.files!

  test('connecting Codex writes it, notes it as It’s, and disconnecting takes it out again', async () => {
    const rules = rulesIn(folderOf('codex'))
    expect(codexRuleLetsItOut(folderOf('codex'))).toBe(false)
    expect((await connect('codex', () => {})).addon).toMatch(/^(connected|needs_approval)$/)
    expect(read(rules)).toBe(CODEX_RULES)
    expect(files()).toEqual([
      { path: skillIn(folderOf('codex')), sha256: sha(SKILL) },
      { path: rules, sha256: sha(CODEX_RULES) },
    ])
    expect(codexRuleLetsItOut(folderOf('codex'))).toBe(true)
    // Connected again, it is as it was, and nothing is said of it
    const { said, say } = lines()
    await connect('codex', say)
    expect(said.filter((line) => /set aside|kept beside|had not put there/.test(line))).toEqual([])
    expect(under(path.dirname(rules))).toEqual(['it.rules'])
    expect(await disconnect('codex', () => {})).toBe(true)
    expect(existsSync(rules)).toBe(false)
    expect(existsSync(`${rules}.it-recovery`)).toBe(false)
    // Codex's own rules folder stays, as Codex's other folders do
    expect(existsSync(path.dirname(rules))).toBe(true)
    expect(codexRuleLetsItOut(folderOf('codex'))).toBe(false)
  })

  test('where Codex is told to keep its settings elsewhere, it goes there, and is taken out from there', async () => {
    const elsewhere = path.join(tmp, 'settings-of-codex')
    vi.stubEnv('CODEX_HOME', elsewhere)
    await connect('codex', () => {})
    expect(read(rulesIn(elsewhere))).toBe(CODEX_RULES)
    expect(existsSync(rulesIn(path.join(person, '.codex')))).toBe(false)
    expect(codexRuleLetsItOut(elsewhere)).toBe(true)
    // Taken out from where it was put, though the variable has gone since
    vi.stubEnv('CODEX_HOME', '')
    delete process.env.CODEX_HOME
    expect(await disconnect('codex', () => {})).toBe(true)
    expect(existsSync(rulesIn(elsewhere))).toBe(false)
  })

  test.each([
    ['a file of rules of the person’s own', 'prefix_rule(pattern=["it", "status"], decision="allow")\n'],
    ['one that holds just what It would write', CODEX_RULES],
  ])('%s of that name is left as it is, is not noted as It’s, and stays when Codex is disconnected', async (_, theirs) => {
    const rules = rulesIn(folderOf('codex'))
    put(rules, theirs)
    const { said, say } = lines()
    expect((await connect('codex', say)).addon).toMatch(/^(connected|needs_approval)$/)
    expect(read(rules)).toBe(theirs)
    expect(under(path.dirname(rules))).toEqual(['it.rules'])
    expect(said.filter((line) => /set aside|kept beside|had not put there/.test(line))).toEqual([])
    expect(files().map((f) => f.path)).toEqual([skillIn(folderOf('codex'))])
    // Nor is it written over when Codex is connected again, or taken by an upgrade
    const record = noted('codex')
    Object.assign(record.installs[0]!, { version: 'previous-version', build: 'an-earlier-build' })
    put(stampFile('codex'), JSON.stringify(record))
    await refresh(() => {})
    expect(read(rules)).toBe(theirs)
    expect(files().map((f) => f.path)).toEqual([skillIn(folderOf('codex'))])
    expect(await disconnect('codex', () => {})).toBe(true)
    expect(read(rules)).toBe(theirs)
    expect(existsSync(stampFile('codex'))).toBe(false)
  })

  test('one It wrote that the person has changed since is theirs: it is not written over, and does not keep the add-on from being taken out', async () => {
    const rules = rulesIn(folderOf('codex'))
    await connect('codex', () => {})
    const changed = `${CODEX_RULES}prefix_rule(pattern=["git", "push"], decision="prompt")\n`
    writeFileSync(rules, changed)
    // Put in again, as an upgrade does, it is left as it is, and is no longer noted as It's
    const record = noted('codex')
    Object.assign(record.installs[0]!, { version: 'previous-version', build: 'an-earlier-build' })
    put(stampFile('codex'), JSON.stringify(record))
    await refresh(() => {})
    expect(read(rules)).toBe(changed)
    expect(files().map((f) => f.path)).toEqual([skillIn(folderOf('codex'))])
    expect(await disconnect('codex', () => {})).toBe(true)
    expect(read(rules)).toBe(changed)
    // And changed after the last connection, it is left on disconnecting without a word of the add-on not being gone
    rmSync(rules)
    await connect('codex', () => {})
    writeFileSync(rules, changed)
    const { said, say } = lines()
    expect(await disconnect('codex', say)).toBe(true)
    expect(read(rules)).toBe(changed)
    expect(said.join('\n')).not.toContain('not all gone')
    expect(existsSync(stampFile('codex'))).toBe(false)
  })

  // The rules are no part of the add-on's version, so each of these is with the version unchanged:
  // an It whose rules alone differ from the last one's has the same add-on, and must still write them
  const asIfWritten = (text: string | null) => {
    const rules = rulesIn(folderOf('codex'))
    const record = noted('codex')
    const others = record.installs[0]!.files!.filter((f) => f.path !== rules)
    if (text === null) rmSync(rules, { force: true })
    else writeFileSync(rules, text)
    record.installs[0]!.files = text === null ? others : [...others, { path: rules, sha256: sha(text) }]
    put(stampFile('codex'), JSON.stringify(record))
    expect(noted('codex').installs[0]).toMatchObject({ version: ADDONS.codex!.version, build: ADDONS.codex!.build })
  }
  test.each([
    ['rules as an earlier It wrote them', `${CODEX_RULE}\n`],
    ['the earlier 0.1.38 rules', readFileSync(new URL('./fixtures/codex-0138.rules', import.meta.url), 'utf8')],
    ['rules Codex will not load', 'prefix_rule(pattern=["it"], decision="alow")\n'],
  ])('with the add-on’s version unchanged, a file of It’s that holds %s is brought up to date, and Codex is to be started again', async (_, earlier) => {
    const rules = rulesIn(folderOf('codex'))
    await connect('codex', () => {})
    asIfWritten(earlier)
    expect(await refresh(() => {})).toEqual([{ id: 'codex', did: 'installed', restart: true }])
    expect(read(rules)).toBe(CODEX_RULES)
    expect(files()).toContainEqual({ path: rules, sha256: sha(CODEX_RULES) })
    expect(existsSync(`${rules}.it-recovery`)).toBe(false)
    expect(noted('codex').installs[0]).toMatchObject({ version: ADDONS.codex!.version, build: ADDONS.codex!.build })
    // And once it is as this It would have it, there is nothing to do
    expect(await refresh(() => {})).toEqual([])
    const { said, say } = lines()
    await connect('codex', say)
    expect(said).toEqual([])
  })
  test('an edited earlier rules file is preserved and explicitly needs the save prompt', async () => {
    const rules = rulesIn(folderOf('codex'))
    await connect('codex', () => {})
    const earlier = CODEX_RULES.replace(`${CODEX_SAVE_RULE}\n`, '')
    asIfWritten(earlier)
    const edited = `${earlier}# my changes\n`
    writeFileSync(rules, edited)
    const { said, say } = lines()
    await refresh(say)
    await connect('codex', say)
    expect(read(rules)).toBe(edited)
    expect(said.join('\n')).toContain('needs the `it save` prompt rule before saving is protected')
  })

  test('with the add-on’s version unchanged, an installation that an It from before noted only the skill for is given the rules, and Codex is to be started again', async () => {
    const rules = rulesIn(folderOf('codex'))
    await connect('codex', () => {})
    asIfWritten(null)
    expect(await refresh(() => {})).toEqual([{ id: 'codex', did: 'installed', restart: true }])
    expect(read(rules)).toBe(CODEX_RULES)
    expect(files()).toContainEqual({ path: rules, sha256: sha(CODEX_RULES) })
  })
  test('with the add-on’s version unchanged, a file of the person’s is no reason to put anything in again', async () => {
    const rules = rulesIn(folderOf('codex'))
    put(rules, 'prefix_rule(pattern=["it", "status"], decision="allow")\n')
    await connect('codex', () => {})
    expect(files().map((f) => f.path)).toEqual([skillIn(folderOf('codex'))])
    ran = []
    expect(await refresh(() => {})).toEqual([])
    expect(commands('codex').filter((words) => /\b(?:add|install|update|remove)\b/.test(words))).toEqual([])
    // Nor is one of It's that the person has changed since
    rmSync(rules)
    await refresh(() => {})
    expect(read(rules)).toBe(CODEX_RULES)
    writeFileSync(rules, `${CODEX_RULES}# mine\n`)
    expect(await refresh(() => {})).toEqual([])
    expect(read(rules)).toBe(`${CODEX_RULES}# mine\n`)
  })

  test.skipIf(process.platform === 'win32')('is never written through a link that leads out of Codex’s folder', async () => {
    const outside = path.join(tmp, 'outside')
    mkdirSync(outside)
    mkdirSync(folderOf('codex'), { recursive: true })
    symlinkSync(outside, path.join(folderOf('codex'), 'rules'))
    expect((await connect('codex', () => {})).addon).toMatch(/^(connected|needs_approval)$/)
    expect(readdirSync(outside)).toEqual([])
    expect(files().map((f) => f.path)).toEqual([skillIn(folderOf('codex'))])
  })
})

describe('what It writes and removes in an app’s folder', () => {
  test.skipIf(process.platform === 'win32')('is never written through a link, wherever one has been put in its way', async () => {
    const folder = folderOf('opencode')
    const plugin = path.join(folder, 'plugins/it-bridge.js')
    const skill = path.join(folder, 'skills/it/SKILL.md')
    const outside = path.join(tmp, 'outside.txt')
    const another = path.join(tmp, 'another.txt')
    put(outside, 'not the app’s')
    put(another, 'nor is this')
    mkdirSync(path.dirname(plugin), { recursive: true })
    mkdirSync(path.dirname(skill), { recursive: true })
    // One under a name that a copy on its way in might be given, and one where a file of the add-on goes
    symlinkSync(outside, `${plugin}.${process.pid}.part`)
    symlinkSync(another, skill)
    expect((await connect('opencode', () => {})).addon).toBe('connected')
    expect(read(outside)).toBe('not the app’s')
    expect(read(another)).toBe('nor is this')
    expect(lstatSync(plugin).isFile()).toBe(true)
    expect(lstatSync(skill).isFile()).toBe(true)
    // The link that was in the skill's place is kept beside it, as a file would be
    expect(lstatSync(`${skill}.set-aside-by-it`).isSymbolicLink()).toBe(true)
    expect(await disconnect('opencode', () => {})).toBe(true)
    expect(read(outside)).toBe('not the app’s')
    expect(read(another)).toBe('nor is this')
  })

  test.skipIf(process.platform === 'win32')(
    'is copied in under a name made new for it, and is not written at all when something has that name already',
    async () => {
      const folder = folderOf('opencode')
      const plugin = path.join(folder, 'plugins/it-bridge.js')
      const outside = path.join(tmp, 'outside.txt')
      put(outside, 'not the app’s')
      // The name is drawn at random. Were it ever one that is taken, by a link or by a file, the copy is not made.
      fake.randomBytes = (size) => Buffer.alloc(size, 0xab)
      const taken = `${plugin}.${'ab'.repeat(12)}.part`
      mkdirSync(path.dirname(plugin), { recursive: true })
      symlinkSync(outside, taken)
      expect((await connect('opencode', () => {})).addon).toBe('error')
      expect(read(outside)).toBe('not the app’s')
      expect(lstatSync(taken).isSymbolicLink()).toBe(true)
      expect(existsSync(plugin)).toBe(false)
      // With a name of its own the copy goes in, and none is left lying beside the file
      fake.randomBytes = undefined
      expect((await connect('opencode', () => {})).addon).toBe('connected')
      expect(under(folder).filter((rel) => rel !== 'plugins/it-bridge.js.abababababababababababab.part')).toEqual([
        'plugins/it-bridge.js',
        'skills/it/SKILL.md',
        'skills/it/it-home.json',
      ])
    },
  )

  test.skipIf(process.platform === 'win32')('goes into the app’s folder when that folder is itself a link to where the person keeps it', async () => {
    const folder = folderOf('opencode')
    const kept = path.join(tmp, 'kept-elsewhere')
    mkdirSync(kept)
    mkdirSync(path.dirname(folder), { recursive: true })
    symlinkSync(kept, folder, 'dir')
    expect((await connect('opencode', () => {})).addon).toBe('connected')
    expect(under(kept)).toEqual(['plugins/it-bridge.js', 'skills/it/SKILL.md', 'skills/it/it-home.json'])
    expect(await disconnect('opencode', () => {})).toBe(true)
    expect(under(kept)).toEqual([])
  })

  test.skipIf(process.platform === 'win32')(
    'is not written into a folder inside the app’s that is a link to somewhere else, and then none of the add-on is put in',
    async () => {
      const folder = folderOf('opencode')
      const outside = path.join(tmp, 'outside')
      mkdirSync(outside)
      mkdirSync(folder, { recursive: true })
      symlinkSync(outside, path.join(folder, 'skills'), 'dir')
      const status = await connect('opencode', () => {})
      expect(status.addon).toBe('error')
      expect(status.detail).toContain('is not inside')
      expect(under(outside)).toEqual([])
      expect(existsSync(path.join(folder, 'plugins/it-bridge.js'))).toBe(false)
      expect(noted('opencode').installs[0]!.files ?? []).toEqual([])
    },
  )

  test.skipIf(process.platform === 'win32')('is not removed from a folder of the add-on’s that has since been made a link to somewhere else', async () => {
    const folder = folderOf('opencode')
    await connect('opencode', () => {})
    const skill = path.join(folder, 'skills/it')
    const outside = path.join(tmp, 'outside')
    cpSync(skill, outside, { recursive: true })
    rmSync(skill, { recursive: true })
    symlinkSync(outside, skill, 'dir')
    const { said, say } = lines()
    expect(await disconnect('opencode', say)).toBe(true)
    expect(under(outside)).toEqual(['SKILL.md', 'it-home.json'])
    expect(lstatSync(skill).isSymbolicLink()).toBe(true)
    expect(existsSync(path.join(folder, 'plugins/it-bridge.js'))).toBe(false)
    expect(said).toContain(
      `OpenCode: 2 files that It has a note of putting there are not inside OpenCode’s own folder now, and were not touched: ${path.join(skill, 'SKILL.md')}, ${path.join(skill, 'it-home.json')}`,
    )
  })

  test('is never a file outside the app’s folder, whatever the note of the installation names and whatever that file holds', async () => {
    await connect('opencode', () => {})
    const folder = folderOf('opencode')
    const reached = path.join(tmp, 'reached.txt')
    const named = path.join(tmp, 'named.txt')
    put(reached, 'the person’s')
    put(named, 'the person’s')
    const before = noted('opencode')
    // One by a way that leads out of the folder, and one by its own address, each with the right checksum
    before.installs[0]!.files!.push({ path: `${folder}/../../../reached.txt`, sha256: sha('the person’s') }, { path: named, sha256: sha('the person’s') })
    writeFileSync(stampFile('opencode'), JSON.stringify(before))
    expect(await disconnect('opencode', () => {})).toBe(true)
    expect(read(reached)).toBe('the person’s')
    expect(read(named)).toBe('the person’s')
    expect(under(folder)).toEqual([])
  })

  test('does not include a file that was there already, though it holds the very words the add-on has: it is kept aside, and is still there when the add-on is gone', async () => {
    const skill = path.join(folderOf('opencode'), 'skills/it/SKILL.md')
    put(skill, ADDONS.opencode!.files['skills/it/SKILL.md']!)
    const { said, say } = lines()
    expect((await connect('opencode', say)).addon).toBe('connected')
    expect(said.join('\n')).toContain(`${skill}.set-aside-by-it`)
    expect(await disconnect('opencode', () => {})).toBe(true)
    expect(under(folderOf('opencode'))).toEqual(['skills/it/SKILL.md.set-aside-by-it'])
    expect(read(`${skill}.set-aside-by-it`)).toBe(ADDONS.opencode!.files['skills/it/SKILL.md'])
  })

  test.skipIf(!permissionsHold)(
    'is not left noted when it could not be written: an install that stops at its first file has a note of none, and its removal takes nothing away',
    async () => {
      const folder = folderOf('opencode')
      const skill = path.join(folder, 'skills/it/SKILL.md')
      put(skill, ADDONS.opencode!.files['skills/it/SKILL.md']!)
      // The plugins folder cannot be written to, so the first file of the add-on cannot be put in
      mkdirSync(path.join(folder, 'plugins'))
      chmodSync(path.join(folder, 'plugins'), 0o500)
      try {
        expect((await connect('opencode', () => {})).addon).toBe('error')
        expect(noted('opencode').installs[0]!.version).toBe('installing')
        expect(noted('opencode').installs[0]!.files ?? []).toEqual([])
        expect(await disconnect('opencode', () => {})).toBe(true)
        expect(read(skill)).toBe(ADDONS.opencode!.files['skills/it/SKILL.md'])
        expect(under(folder)).toEqual(['skills/it/SKILL.md'])
      } finally {
        chmodSync(path.join(folder, 'plugins'), 0o700)
      }
    },
  )

  test.skipIf(!permissionsHold)(
    'an install that stops part of the way still says where each file it kept aside is, and has a note of just the files it wrote',
    async () => {
      const folder = folderOf('opencode')
      const plugin = path.join(folder, 'plugins/it-bridge.js')
      put(plugin, 'the person’s own')
      // The skills folder cannot be written to, so the add-on's second file cannot be put in
      mkdirSync(path.join(folder, 'skills'))
      chmodSync(path.join(folder, 'skills'), 0o500)
      try {
        const { said, say } = lines()
        expect((await connect('opencode', say)).addon).toBe('error')
        expect(said.join('\n')).toContain(`kept beside the add-on, as ${plugin}.set-aside-by-it`)
        expect(noted('opencode').installs[0]!.files!.map((f) => f.path)).toEqual([plugin])
        expect(await disconnect('opencode', () => {})).toBe(true)
        expect(under(folder)).toEqual(['plugins/it-bridge.js.set-aside-by-it'])
      } finally {
        chmodSync(path.join(folder, 'skills'), 0o700)
      }
    },
  )

  test.skipIf(!permissionsHold)(
    'an add-on whose folder cannot be looked into is not taken to be gone: the note of it is kept, the person is told, and it is removed once the folder can be read',
    async () => {
      const folder = folderOf('opencode')
      await connect('opencode', () => {})
      chmodSync(folder, 0o000)
      const { said, say } = lines()
      try {
        expect(await disconnect('opencode', say)).toBe(false)
      } finally {
        chmodSync(folder, 0o700)
      }
      expect(existsSync(stampFile('opencode'))).toBe(true)
      expect(said.join('\n')).toContain(
        'OpenCode: 3 of the add-on’s files could not be looked at or taken out, so they were left as they are and the note of the add-on is kept',
      )
      expect(under(folder)).toEqual(['plugins/it-bridge.js', 'skills/it/SKILL.md', 'skills/it/it-home.json'])
      expect(await disconnect('opencode', () => {})).toBe(true)
      expect(under(folder)).toEqual([])
    },
  )

  test.skipIf(!permissionsHold)(
    'an add-on whose folder cannot be looked into is said by that folder, and not by a command that shows nothing wrong',
    async () => {
      const folder = folderOf('opencode')
      await connect('opencode', () => {})
      chmodSync(folder, 0o000)
      let seen: Awaited<ReturnType<typeof connect>> | undefined
      try {
        seen = await connect('opencode', () => {}).catch((err: Error) => ({ id: 'opencode' as const, addon: 'error' as const, detail: err.message }))
      } finally {
        chmodSync(folder, 0o700)
      }
      expect(seen).toMatchObject({ addon: 'error', detail: expect.stringContaining(folder) })
      expect(seen.detail).not.toContain('did not say')
      expect(noted('opencode').installs.length).toBe(1)
    },
  )

  test.skipIf(!permissionsHold)('a settings folder that cannot be reached is not taken to have been deleted', async () => {
    const closed = path.join(tmp, 'closed')
    vi.stubEnv('XDG_CONFIG_HOME', path.join(closed, 'settings'))
    await connect('opencode', () => {})
    chmodSync(closed, 0o000)
    const { said, say } = lines()
    try {
      expect(await disconnect('opencode', say)).toBe(false)
    } finally {
      chmodSync(closed, 0o700)
    }
    expect(said).toContain('OpenCode: the folder its add-on was put into could not be looked at, so the add-on was left as it is and the note of it is kept')
    expect(noted('opencode').installs.length).toBe(1)
    expect(await disconnect('opencode', () => {})).toBe(true)
  })

  test('Hermes’s own command, which takes the plugin’s folder away whole, is not used when the person keeps a file of their own where Python keeps what it has run', async () => {
    const folder = folderOf('hermes')
    await connect('hermes', () => {})
    const theirs = path.join(folder, 'plugins/it-bridge/__pycache__/notes.txt')
    put(theirs, 'the person’s own')
    put(path.join(folder, 'plugins/it-bridge/__pycache__/__init__.cpython-312.pyc'), 'compiled')
    expect(await disconnect('hermes', () => {})).toBe(true)
    expect(commands('hermes')).not.toContain('plugins remove it-bridge')
    expect(read(theirs)).toBe('the person’s own')
  })
})

describe('where an add-on was installed', () => {
  test.each(SHARED)('is where it is removed from, though the app has since been pointed at another folder ($id)', async ({ id, bin, variable }) => {
    const first = path.join(tmp, 'first')
    const second = path.join(tmp, 'second')
    vi.stubEnv(variable, first)
    expect((await connect(id, () => {})).addon).toMatch(/^(connected|needs_approval)$/)
    // The person points the app at another folder, which has things of its own under the same names
    vi.stubEnv(variable, second)
    const theirs = [
      path.join(folderOf(bin), 'plugins/it-bridge.js'),
      path.join(folderOf(bin), 'skills/it/SKILL.md'),
      path.join(folderOf(bin), 'plugins/it-bridge/__init__.py'),
    ]
    for (const file of theirs) put(file, 'in the other folder')
    ran = []
    expect(await disconnect(id, () => {})).toBe(true)
    // Every command that took the add-on out was told the folder it was put into
    expect(ran.filter((r) => r.args !== '--version').map((r) => r.env[variable])).toEqual(ran.filter((r) => r.args !== '--version').map(() => first))
    // The other folder is as it was, and nothing of the add-on is left in the first
    for (const file of theirs) expect(read(file)).toBe('in the other folder')
    vi.stubEnv(variable, first)
    expect((await statusOf(id))!.addon).toBe('not_connected')
    expect(under(folderOf(bin)).filter((rel) => rel.includes('it-bridge') || rel.includes('skills/it'))).toEqual([])
    expect(existsSync(stampFile(id))).toBe(false)
  })

  test('is not guessed for an installation whose note cannot be read, and so does not say it: a folder with no add-on of It’s in it is left as it is, and the note is kept', async () => {
    const first = path.join(tmp, 'first')
    vi.stubEnv('XDG_CONFIG_HOME', first)
    await connect('opencode', () => {})
    const installed = path.join(folderOf('opencode'), 'plugins/it-bridge.js')
    const saved = read(stampFile('opencode'))
    // The note is there and says nothing that can be read, and the add-on's own note of where it came from is gone
    put(stampFile('opencode'), 'not a note')
    rmSync(path.join(folderOf('opencode'), 'skills/it/it-home.json'))
    // OpenCode is pointed at another folder since, where the person keeps a plugin of their own under the same name
    vi.stubEnv('XDG_CONFIG_HOME', path.join(tmp, 'second'))
    const theirs = path.join(folderOf('opencode'), 'plugins/it-bridge.js')
    put(theirs, 'a plugin of the person’s own')
    const { said, say } = lines()
    expect(await disconnect('opencode', say)).toBe(false)
    expect(read(theirs)).toBe('a plugin of the person’s own')
    expect(under(path.join(tmp, 'second'))).toEqual(['opencode/plugins/it-bridge.js'])
    expect(existsSync(installed)).toBe(true)
    expect(existsSync(stampFile('opencode'))).toBe(true)
    expect(said).toContain(
      'The installation record for OpenCode could not be read. Restore its addons/opencode.json file from a backup, then run `it setup` again. No add-on was changed and the record is kept.',
    )
    vi.stubEnv('XDG_CONFIG_HOME', first)
    expect(await disconnect('opencode', () => {})).toBe(false)
    put(stampFile('opencode'), saved)
    expect(await disconnect('opencode', () => {})).toBe(true)
    expect(existsSync(installed)).toBe(false)
  })

  test('is not guessed for an installation whose note cannot be read in an app that removes its own add-ons: an app that has none where it keeps its settings now is asked to remove nothing', async () => {
    const first = path.join(tmp, 'first')
    vi.stubEnv('CLAUDE_CONFIG_DIR', first)
    await connect('claude-code', () => {})
    const saved = read(stampFile('claude-code'))
    put(stampFile('claude-code'), 'not a note')
    vi.stubEnv('CLAUDE_CONFIG_DIR', path.join(tmp, 'second'))
    ran = []
    expect(await disconnect('claude-code', () => {})).toBe(false)
    expect(commands('claude').filter((said) => /uninstall|remove/.test(said))).toEqual([])
    expect(kept.claude!.get(first)!.on).toBe(true)
    expect(existsSync(stampFile('claude-code'))).toBe(true)
    vi.stubEnv('CLAUDE_CONFIG_DIR', first)
    expect(await disconnect('claude-code', () => {})).toBe(false)
    put(stampFile('claude-code'), saved)
    expect(await disconnect('claude-code', () => {})).toBe(true)
    expect(kept.claude!.get(first)!.on).toBe(undefined)
  })

  test('is noted by its whole address, though the app was told it by one that depends on where the command was run', async () => {
    const whole = path.join(tmp, 'settings-of-claude')
    // As it is written from where the tests run, so that it leads into the temporary folder
    vi.stubEnv('CLAUDE_CONFIG_DIR', path.relative(process.cwd(), whole))
    await connect('claude-code', () => {})
    expect(noted('claude-code').installs[0]!.env).toEqual({ CLAUDE_CONFIG_DIR: whole })
    // Run from somewhere else afterwards, the removal still goes to where the add-on was put
    vi.spyOn(process, 'cwd').mockReturnValue(person)
    ran = []
    expect(await disconnect('claude-code', () => {})).toBe(true)
    expect(ran.filter((r) => r.args !== '--version').map((r) => r.env.CLAUDE_CONFIG_DIR)).toEqual(ran.filter((r) => r.args !== '--version').map(() => whole))
    expect(kept.claude!.get(whole)!.on).toBe(undefined)
  })

  test('is where Pi is told to remove its add-on from, though Pi has since been pointed at another folder', async () => {
    const first = path.join(tmp, 'first')
    vi.stubEnv('PI_CODING_AGENT_DIR', first)
    expect((await connect('pi', () => {})).addon).toBe('connected')
    vi.stubEnv('PI_CODING_AGENT_DIR', path.join(tmp, 'second'))
    ran = []
    expect(await disconnect('pi', () => {})).toBe(true)
    expect(ran.filter((r) => r.args !== '--version').map((r) => r.env.PI_CODING_AGENT_DIR)).toEqual([first, first])
    expect([...kept.pi!.get(first)!.packages!]).toEqual([])
  })

  test.each([
    ['claude-code', 'claude', 'unknown'],
    ['claude-code', 'claude', 'present'],
    ['codex', 'codex', 'unknown'],
    ['codex', 'codex', 'present'],
  ] as const)('keeps %s ownership until companion cleanup follows a temporarily %s report of %s', async (id, bin, state) => {
    await connect(id, () => {})
    const skill = path.join(folderOf(bin), 'skills/it/SKILL.md')
    const real = fake.execFile.getMockImplementation()!
    let removed = false
    let interrupted = false
    fake.execFile.mockImplementation(
      (command: string, given: string[], options: { env: NodeJS.ProcessEnv }, done: (err: Error | null, out: string, err2: string) => void) => {
        const words = given.map((word) => word.replace(/^"(.*)"$/, '$1')).join(' ')
        if (command === bin && /plugin (uninstall|remove) /.test(words)) removed = true
        if (removed && !interrupted && words.startsWith('plugin list')) {
          interrupted = true
          return state === 'unknown'
            ? done(new Error('briefly unavailable'), '', '')
            : done(null, bin === 'claude' ? JSON.stringify([{ id: ID, enabled: true }]) : `${ID}  installed, enabled`, '')
        }
        return real(command, given, options, done)
      },
    )
    expect(await disconnect(id, () => {})).toBe(false)
    expect(existsSync(skill)).toBe(true)
    expect(existsSync(stampFile(id))).toBe(true)
    fake.execFile.mockImplementation(real)
    expect(await disconnect(id, () => {})).toBe(true)
    expect(existsSync(skill)).toBe(false)
  })

  test('may have been deleted since, add-on and all: the app is then asked nothing about that folder, and the note of the installation goes', async () => {
    const first = path.join(tmp, 'first')
    vi.stubEnv('CLAUDE_CONFIG_DIR', first)
    await connect('claude-code', () => {})
    rmSync(first, { recursive: true })
    ran = []
    expect(await disconnect('claude-code', () => {})).toBe(true)
    // Asked about a folder that is gone, Claude Code would make it anew
    expect(commands('claude')).toEqual(['--version'])
    expect(existsSync(first)).toBe(false)
    expect(existsSync(stampFile('claude-code'))).toBe(false)
  })

  test('is noted for each folder an app has been connected in, and the add-on is removed from each', async () => {
    const first = path.join(tmp, 'first')
    const second = path.join(tmp, 'second')
    vi.stubEnv('CLAUDE_CONFIG_DIR', first)
    await connect('claude-code', () => {})
    vi.stubEnv('CLAUDE_CONFIG_DIR', second)
    // In the second folder nothing is installed yet, whatever was noted for the first
    expect((await statusOf('claude-code'))!.addon).toBe('not_connected')
    expect((await connect('claude-code', () => {})).addon).toBe('connected')
    expect(noted('claude-code').installs.map((i) => i.env)).toEqual([{ CLAUDE_CONFIG_DIR: first }, { CLAUDE_CONFIG_DIR: second }])
    expect(await disconnect('claude-code', () => {})).toBe(true)
    expect([...kept.claude!.values()].map((has) => has.on)).toEqual([undefined, undefined])
  })

  test('stays noted for a folder the add-on could not be removed from, when it has gone from another', async () => {
    const first = path.join(tmp, 'first')
    const second = path.join(tmp, 'second')
    vi.stubEnv('CLAUDE_CONFIG_DIR', first)
    await connect('claude-code', () => {})
    vi.stubEnv('CLAUDE_CONFIG_DIR', second)
    await connect('claude-code', () => {})
    // Claude Code will not take the plugin out of the first folder just now
    const real = fake.execFile.getMockImplementation()!
    fake.execFile.mockImplementation(
      (bin: string, given: string[], options: { env: NodeJS.ProcessEnv }, done: (err: Error | null, out: string, err2: string) => void) => {
        // On Windows each word is given in quotes, for the shell that starts the app to take off
        const words = (process.platform === 'win32' ? given.map((word) => word.replace(/^"(.*)"$/, '$1')) : given).join(' ')
        return words === `plugin uninstall ${ID}` && sameFolder(options.env.CLAUDE_CONFIG_DIR, first)
          ? done(new Error('busy'), '', 'busy')
          : real(bin, given, options, done)
      },
    )
    expect(await disconnect('claude-code', () => {})).toBe(false)
    expect(noted('claude-code').installs.map((i) => sameFolder(i.env?.CLAUDE_CONFIG_DIR, first))).toEqual([true])
    // The files the first folder's plugin is installed from are kept for as long as it is
    expect(existsSync(path.join(process.env.IT_HOME!, 'addons/claude-code/it-bridge'))).toBe(true)
    fake.execFile.mockImplementation(real)
    expect(await disconnect('claude-code', () => {})).toBe(true)
    expect(existsSync(stampFile('claude-code'))).toBe(false)
  })
})

// OpenClaw names a conversation `agent:main:main` in every folder it keeps its settings in, and
// the add-on in each asks the one connector by that name alone. Connected in two, each would be
// handed what was done on the other's pages.
describe('OpenClaw, which gives a conversation the same name in every folder it keeps its settings in', () => {
  const root = (folder: string) => path.join(folder, 'extensions/it-bridge')

  test('is connected in one of them only: asked for in a second, it is refused with how to move it, and nothing is put there', async () => {
    const first = path.join(tmp, 'first')
    const second = path.join(tmp, 'second')
    vi.stubEnv('OPENCLAW_STATE_DIR', first)
    expect((await connect('openclaw', () => {})).addon).toBe('connected')
    vi.stubEnv('OPENCLAW_STATE_DIR', second)
    const found = (await statusOf('openclaw'))!
    expect(found.addon).toBe('unavailable')
    // What is said of it may be shown on the site, and names no folder
    expect(found.detail).toMatch(/^It’s add-on is already in another folder that OpenClaw keeps its settings in, and it is connected in one only/)
    expect(found.detail).toMatch(/untick OpenClaw in `it setup`, which takes the add-on out of that folder, and then run `it setup` again from here\.$/)
    expect(found.detail).not.toContain(tmp)
    ran = []
    const { said, say } = lines()
    expect(await connect('openclaw', say)).toEqual(found)
    expect(said).toEqual([`OpenClaw: ${found.detail}`])
    expect(commands('openclaw').filter((words) => /install|enable/.test(words))).toEqual([])
    expect(existsSync(root(second))).toBe(false)
    expect(noted('openclaw').installs.map((i) => i.env)).toEqual([{ OPENCLAW_STATE_DIR: first }])
    // The first is as it was, and the connector's log is told the same without the folder being named
    expect(existsSync(root(first))).toBe(true)
    const log = lines()
    await connect('openclaw', log.say, true)
    expect(log.said).toEqual(['OpenClaw: its add-on is in another of its settings folders already, and was not put into this one'])
    // Taken out, which is done from wherever OpenClaw is pointed now, it is connected in the second
    expect(await disconnect('openclaw', () => {})).toBe(true)
    expect(existsSync(root(first))).toBe(false)
    expect((await connect('openclaw', () => {})).addon).toBe('connected')
    expect(noted('openclaw').installs.map((i) => i.env)).toEqual([{ OPENCLAW_STATE_DIR: second }])
  })

  test.each(['a trailing slash', 'a link', 'another spelling', 'another spelling after the clock moved backward'])(
    'a cleanup retried after a partial upgrade keeps the add-on when the older place names the retained folder by %s',
    async (spelling) => {
      const folder = path.join(tmp, 'profile')
      vi.stubEnv('OPENCLAW_STATE_DIR', folder)
      await connect('openclaw', () => {})
      const [current] = noted('openclaw').installs
      const alias = spelling === 'a trailing slash' ? `${folder}/` : spelling === 'a link' ? path.join(tmp, 'profile-link') : `${folder}/../profile`
      if (spelling === 'a link') symlinkSync(folder, alias, 'junction')
      // The older record survived a failed removal, and the retained record has the upgraded payload.
      const retained = { ...current, at: spelling.includes('backward') ? 500 : 2000, env: { OPENCLAW_STATE_DIR: alias } }
      put(stampFile('openclaw'), JSON.stringify({ installs: [{ ...current, version: 'older', at: 1000 }, retained] }))
      vi.stubEnv('OPENCLAW_STATE_DIR', alias)
      ran = []
      expect((await connect('openclaw', () => {}, true)).addon).toBe('connected')
      expect(commands('openclaw').filter((words) => /uninstall|install|enable/.test(words))).toEqual([])
      expect(existsSync(root(folder))).toBe(true)
      expect(noted('openclaw').installs).toEqual([retained])
      expect((await statusOf('openclaw'))!.addon).toBe('connected')
      vi.stubEnv('OPENCLAW_STATE_DIR', folder)
      expect((await connect('openclaw', () => {})).addon).toBe('connected')
      expect(noted('openclaw').installs).toEqual([retained])
    },
  )

  test.each(['the app cannot be asked', 'the folder cannot be resolved'])(
    'no add-on is removed when two recorded places cannot be compared because %s',
    async (closed) => {
      const first = path.join(tmp, 'first')
      const second = path.join(tmp, 'second')
      vi.stubEnv('OPENCLAW_STATE_DIR', first)
      await connect('openclaw', () => {})
      const [one] = noted('openclaw').installs
      rmSync(stampFile('openclaw'))
      vi.stubEnv('OPENCLAW_STATE_DIR', second)
      await connect('openclaw', () => {})
      const [two] = noted('openclaw').installs
      const installs = [
        { ...one, at: 1000 },
        { ...two, at: 2000 },
      ]
      put(stampFile('openclaw'), JSON.stringify({ installs }))
      if (closed === 'the app cannot be asked') failing = ['openclaw plugins inspect it-bridge --json']
      else
        vi.spyOn(fs.realpathSync, 'native').mockImplementation(() => {
          throw Object.assign(new Error('the folder cannot be looked at'), { code: 'EACCES' })
        })
      ran = []
      const result = await connect('openclaw', () => {}, true)
      expect(result.addon).toBe('error')
      expect(result.detail).toContain('no add-on was removed')
      expect(result.detail).toContain('A second profile may still receive and answer clicks')
      expect((await statusOf('openclaw'))!).toMatchObject({ addon: 'error', detail: result.detail })
      expect(commands('openclaw').filter((words) => /uninstall|install|enable/.test(words))).toEqual([])
      expect(existsSync(root(first))).toBe(true)
      expect(existsSync(root(second))).toBe(true)
      expect(noted('openclaw').installs).toEqual(installs)
    },
  )

  test.each(['older', 'newer'])('retires a confirmed absent %s profile without removing the remaining add-on', async (absent) => {
    const first = path.join(tmp, 'first')
    const second = path.join(tmp, 'second')
    vi.stubEnv('OPENCLAW_STATE_DIR', first)
    await connect('openclaw', () => {})
    const [one] = noted('openclaw').installs
    rmSync(stampFile('openclaw'))
    vi.stubEnv('OPENCLAW_STATE_DIR', second)
    await connect('openclaw', () => {})
    const [two] = noted('openclaw').installs
    const installs = [
      { ...one, at: 1000 },
      { ...two, at: 2000 },
    ]
    put(stampFile('openclaw'), JSON.stringify({ installs }))
    const gone = absent === 'older' ? first : second
    const retained = absent === 'older' ? second : first
    rmSync(root(gone), { recursive: true })
    expect(existsSync(gone)).toBe(true)
    vi.stubEnv('OPENCLAW_STATE_DIR', retained)
    ran = []
    expect((await connect('openclaw', () => {}, true)).addon).toBe('connected')
    expect(noted('openclaw').installs).toEqual([installs[absent === 'older' ? 1 : 0]])
    expect(commands('openclaw').filter((words) => /uninstall|install|enable/.test(words))).toEqual([])
    expect(existsSync(root(retained))).toBe(true)
    expect((await statusOf('openclaw'))!.addon).toBe('connected')
  })

  test('a missing optional OpenClaw config file is not proof that the installed profile is gone', async () => {
    const config = path.join(tmp, 'openclaw-custom.json')
    writeFileSync(config, '{}')
    vi.stubEnv('OPENCLAW_CONFIG_PATH', config)
    expect((await connect('openclaw', () => {})).addon).toBe('connected')
    rmSync(config)
    vi.stubEnv('OPENCLAW_STATE_DIR', path.join(tmp, 'second-state'))
    expect((await connect('openclaw', () => {})).addon).toBe('unavailable')
    expect(noted('openclaw').installs).toHaveLength(1)
    expect(existsSync(root(path.join(person, '.openclaw')))).toBe(true)
  })

  test.each([false, true])('a deleted default OpenClaw profile stays gone when connecting another, with an optional config override %s', async (config) => {
    if (config) vi.stubEnv('OPENCLAW_CONFIG_PATH', path.join(tmp, 'optional.json'))
    expect((await connect('openclaw', () => {})).addon).toBe('connected')
    const first = folderOf('openclaw')
    rmSync(first, { recursive: true })
    const second = path.join(tmp, 'second-state')
    vi.stubEnv('OPENCLAW_STATE_DIR', second)
    ran = []
    expect((await statusOf('openclaw'))!.addon).toBe('not_connected')
    expect((await connect('openclaw', () => {})).addon).toBe('connected')
    expect(existsSync(first)).toBe(false)
    expect(ran.filter((r) => folderOf(r.bin, r.env) === first)).toEqual([])
    expect(noted('openclaw').installs.map((i) => i.env?.OPENCLAW_STATE_DIR)).toEqual([second])
  })

  test.each([false, true])('a deleted default OpenClaw profile stays gone when disconnecting, with an optional config override %s', async (config) => {
    if (config) vi.stubEnv('OPENCLAW_CONFIG_PATH', path.join(tmp, 'optional.json'))
    expect((await connect('openclaw', () => {})).addon).toBe('connected')
    const first = folderOf('openclaw')
    rmSync(first, { recursive: true })
    ran = []
    expect(await disconnect('openclaw', () => {})).toBe(true)
    expect(commands('openclaw')).toEqual(['--version'])
    expect(existsSync(first)).toBe(false)
    expect(existsSync(stampFile('openclaw'))).toBe(false)
  })

  test('an OpenClaw record with no saved environment is not taken to mean the default profile', async () => {
    const state = path.join(tmp, 'explicit-state')
    vi.stubEnv('OPENCLAW_STATE_DIR', state)
    expect((await connect('openclaw', () => {})).addon).toBe('connected')
    writeFileSync(stampFile('openclaw'), 'unreadable')
    failing = ['openclaw plugins inspect it-bridge --json', 'openclaw plugins uninstall it-bridge --force']
    expect(existsSync(path.join(person, '.openclaw'))).toBe(false)
    expect(await disconnect('openclaw', () => {})).toBe(false)
    expect(readFileSync(stampFile('openclaw'), 'utf8')).toBe('unreadable')
    expect(existsSync(root(state))).toBe(true)
  })

  test.each([false, true])('a surviving OpenClaw home does not recreate a removed state directory with an explicit override %s', async (explicit) => {
    const home = path.join(tmp, 'openclaw-home')
    const first = explicit ? path.join(tmp, 'explicit-state') : path.join(home, '.openclaw')
    mkdirSync(home, { recursive: true })
    vi.stubEnv('OPENCLAW_HOME', home)
    if (explicit) vi.stubEnv('OPENCLAW_STATE_DIR', first)
    await connect('openclaw', () => {})
    rmSync(first, { recursive: true })
    vi.stubEnv('OPENCLAW_STATE_DIR', path.join(tmp, 'second-state'))
    ran = []
    expect((await connect('openclaw', () => {})).addon).toBe('connected')
    expect(existsSync(home)).toBe(true)
    expect(existsSync(first)).toBe(false)
    expect(ran.filter((r) => folderOf(r.bin, r.env) === first)).toEqual([])
    expect(noted('openclaw').installs).toHaveLength(1)
  })

  test('a folder it was connected in that has been deleted since does not stand in the way of another', async () => {
    const first = path.join(tmp, 'first')
    vi.stubEnv('OPENCLAW_STATE_DIR', first)
    await connect('openclaw', () => {})
    rmSync(first, { recursive: true })
    vi.stubEnv('OPENCLAW_STATE_DIR', path.join(tmp, 'second'))
    ran = []
    expect((await statusOf('openclaw'))!.addon).toBe('not_connected')
    expect((await connect('openclaw', () => {})).addon).toBe('connected')
    expect(existsSync(first)).toBe(false)
    expect(ran.filter((r) => r.env.OPENCLAW_STATE_DIR === first)).toEqual([])
    expect(noted('openclaw').installs).toHaveLength(1)
  })

  test.each([
    { background: false, from: 'retained' },
    { background: false, from: 'older' },
    { background: true, from: 'retained' },
    { background: true, from: 'older' },
  ])(
    'a failed removal is reported and retried from the $from profile with background logging $background until the other add-on is gone',
    async ({ background, from }) => {
      const first = path.join(tmp, 'first')
      const second = path.join(tmp, 'second')
      vi.stubEnv('IT_HARNESSES', 'openclaw')
      vi.stubEnv('OPENCLAW_STATE_DIR', first)
      await connect('openclaw', () => {})
      const [one] = noted('openclaw').installs
      rmSync(stampFile('openclaw'))
      vi.stubEnv('OPENCLAW_STATE_DIR', second)
      await connect('openclaw', () => {})
      const [two] = noted('openclaw').installs
      const installs = [
        { ...one, version: 'older', at: 1000 },
        { ...two, at: 2000 },
      ]
      put(stampFile('openclaw'), JSON.stringify({ installs }))
      vi.stubEnv('OPENCLAW_STATE_DIR', from === 'retained' ? second : first)
      failing = ['openclaw plugins uninstall it-bridge --force']
      const detail =
        'It has not finished taking its add-on out of the other OpenClaw profiles. A second profile may still receive and answer clicks on your OpenClaw pages, including new pages. Run `it setup` again to retry; the background service will retry as well.'
      const { said, say } = lines()
      ran = []
      expect(await connect('openclaw', say, background)).toMatchObject({ addon: 'error', detail })
      expect((await statusOf('openclaw'))!).toMatchObject({ addon: 'error', detail })
      expect(said).toContain(`OpenClaw: ${detail}`)
      expect(said.every((line) => !line.includes(tmp))).toBe(true)
      expect(existsSync(root(first))).toBe(true)
      expect(existsSync(root(second))).toBe(true)
      expect(noted('openclaw').installs).toEqual(installs)
      expect(commands('openclaw').filter((words) => /install|enable/.test(words) && !words.includes('uninstall'))).toEqual([])
      const attempted = () => commands('openclaw').filter((words) => words === 'plugins uninstall it-bridge --force').length
      expect(attempted()).toBe(1)
      await reconcile(['openclaw'], say, background)
      expect(attempted()).toBe(2)
      expect((await statusOf('openclaw'))!.addon).toBe('error')
      failing = []
      await reconcile(['openclaw'], say, background)
      expect(attempted()).toBe(3)
      expect(existsSync(root(first))).toBe(false)
      expect(existsSync(root(second))).toBe(true)
      expect(noted('openclaw').installs).toEqual([installs[1]])
      vi.stubEnv('OPENCLAW_STATE_DIR', second)
      const after = (await statusOf('openclaw'))!
      expect(after.addon).toBe('connected')
      expect(after.detail).toBeUndefined()
    },
  )

  test('where an It from before connected it in two, it is taken out of all but the one it was put into last, wherever setup is run from', async () => {
    const first = path.join(tmp, 'first')
    const second = path.join(tmp, 'second')
    // As an It from before left things: the add-on in both folders, and a note of each
    vi.stubEnv('OPENCLAW_STATE_DIR', first)
    await connect('openclaw', () => {})
    const [one] = noted('openclaw').installs
    rmSync(stampFile('openclaw'))
    vi.stubEnv('OPENCLAW_STATE_DIR', second)
    await connect('openclaw', () => {})
    const [two] = noted('openclaw').installs
    const installs = [
      { ...one, at: 2000 },
      { ...two, at: 1000 },
    ]
    put(stampFile('openclaw'), JSON.stringify({ installs }))

    // Run where OpenClaw is pointed at the first folder, which is the one that gives way
    vi.stubEnv('OPENCLAW_STATE_DIR', first)
    const { said, say } = lines()
    expect((await connect('openclaw', say)).addon).toBe('unavailable')
    expect(said[0]).toBe(
      'OpenClaw: It’s add-on was in more than one of the folders OpenClaw keeps its settings in, where each could be handed what was done on the other’s pages. It will try to take the add-on out of all but the one it was put into last.',
    )
    expect(existsSync(root(first))).toBe(false)
    expect(existsSync(root(second))).toBe(true)
    expect(noted('openclaw').installs.map((i) => i.env)).toEqual([{ OPENCLAW_STATE_DIR: second }])
    // And where it is pointed at the second, it is connected as before, with nothing put in again
    vi.stubEnv('OPENCLAW_STATE_DIR', second)
    ran = []
    expect((await connect('openclaw', () => {})).addon).toBe('connected')
    expect(commands('openclaw').filter((words) => /install|enable/.test(words))).toEqual([])
  })
})

describe('two It folders connected to one app', () => {
  test.each(SHARED)(
    'an add-on carries a note of the It folder that installed it, and the other folder neither replaces nor removes it ($id)',
    async ({ id, bin, variable, note }) => {
      const shared = path.join(tmp, 'shared')
      vi.stubEnv(variable, shared)
      const first = useHome('it-first')
      expect((await connect(id, () => {})).addon).toMatch(/^(connected|needs_approval)$/)
      const where = note(shared)
      expect(JSON.parse(read(where)).home).toBe(first)
      const before = under(shared)

      // A second It folder finds the app already connected to the first
      const second = useHome('it-second')
      const found = (await statusOf(id))!
      expect(found.addon).toBe('unavailable')
      // What is said of it may be shown on the site, and names no folder
      expect(found.detail).toMatch(/has It’s add-on from another It folder on this machine\. It stays with that folder until it is disconnected there\.$/)
      expect(found.detail).not.toContain(tmp)
      const { said, say } = lines()
      expect((await connect(id, say)).addon).toBe('unavailable')
      expect(said.join('\n')).toContain(`was installed from the It folder at ${first}, and was left as it is`)
      // The person is told the command that takes it out of the other folder
      expect(said.join('\n')).toMatch(
        /take it out of that one first: run `it setup --none` with IT_HOME set to that folder, which takes out every add-on that folder put in\.$/,
      )
      expect(await disconnect(id, say)).toBe(true)
      expect(JSON.parse(read(where)).home).toBe(first)
      expect(under(shared)).toEqual(before)
      expect(existsSync(path.join(second, 'addons', `${id}.json`))).toBe(false)

      // Only the folder that installed it takes it out
      useHome('it-first')
      expect((await statusOf(id))!.addon).toMatch(/^(connected|needs_approval)$/)
      expect(await disconnect(id, () => {})).toBe(true)
      expect((await statusOf(id))!.addon).toBe('not_connected')
      expect(under(folderOf(bin)).filter((rel) => rel.includes('it-bridge') || rel.includes('skills/it'))).toEqual([])
    },
  )

  test.each(SHARED.filter(({ id }) => id === 'opencode' || id === 'hermes'))(
    'an add-on whose It folder has no note of it any more is taken over, and the person is told that it now belongs to this folder ($id)',
    async ({ id, variable, note }) => {
      const shared = path.join(tmp, 'shared')
      vi.stubEnv(variable, shared)
      const first = useHome('it-first')
      await connect(id, () => {})
      // The first folder forgets the installation: its note is gone, as when the folder was emptied by hand
      rmSync(stampFile(id))
      const second = useHome('it-second')
      // Nobody's add-on is not this folder's connection
      expect((await statusOf(id))!.addon).toBe('not_connected')
      const { said, say } = lines()
      expect((await connect(id, say)).addon).toMatch(/^(connected|needs_approval)$/)
      expect(said.join('\n')).toContain(`came from the It folder at ${first}, which has no note of it any more. It now belongs to this It folder, at ${second}`)
      expect(JSON.parse(read(note(shared))).home).toBe(second)

      // The first folder, were it to have a note of the installation again, finds that the add-on is another folder's to remove
      useHome('it-first')
      put(stampFile(id), JSON.stringify({ installs: [{ version: 'some-version', at: 1 }] }))
      const again = lines()
      expect(await disconnect(id, again.say)).toBe(true)
      expect(again.said.join('\n')).toContain(`now belongs to the It folder at ${second}, and was left as it is`)
      useHome('it-second')
      expect((await statusOf(id))!.addon).toMatch(/^(connected|needs_approval)$/)
    },
  )

  test('a note in an add-on that names an It folder with no installation of it on record does not make the add-on that folder’s', async () => {
    const folder = folderOf('opencode')
    const plugin = path.join(folder, 'plugins/it-bridge.js')
    const note = path.join(folder, 'skills/it/it-home.json')
    await connect('opencode', () => {})
    // The note is changed to name a folder that has a file where its record would be, and nothing in it
    const named = path.join(tmp, 'names-no-installation')
    put(path.join(named, 'addons/opencode.json'), '{}')
    put(note, JSON.stringify({ home: named }))
    // Taken out, the add-on is removed by the folder that has it on record, which does not forget it while the changed note is there
    const { said, say } = lines()
    expect(await disconnect('opencode', say)).toBe(false)
    expect(existsSync(plugin)).toBe(false)
    expect(said.join('\n')).toContain(
      `was left where it is, so the add-on is not all gone from OpenCode. Look at it, and delete it or move it away to finish: ${note}`,
    )
    expect(existsSync(stampFile('opencode'))).toBe(true)
    // Asked for again, it is put back whole, and the person is told what became of the note
    const again = lines()
    expect((await connect('opencode', again.say)).addon).toBe('connected')
    expect(JSON.parse(read(note)).home).toBe(process.env.IT_HOME)
    expect(JSON.parse(read(`${note}.set-aside-by-it`)).home).toBe(named)
  })

  test.skipIf(!permissionsHold)('an add-on that names another It folder stays that folder’s when its record cannot be looked at', async () => {
    const shared = path.join(tmp, 'shared')
    vi.stubEnv('XDG_CONFIG_HOME', shared)
    const first = useHome('it-first')
    await connect('opencode', () => {})
    useHome('it-second')
    chmodSync(path.join(first, 'addons'), 0o000)
    try {
      expect((await statusOf('opencode'))!.addon).toBe('unavailable')
      expect((await connect('opencode', () => {})).addon).toBe('unavailable')
    } finally {
      chmodSync(path.join(first, 'addons'), 0o700)
    }
    expect(JSON.parse(read(path.join(shared, 'opencode/skills/it/it-home.json'))).home).toBe(first)
  })

  test('each keep an add-on of their own in one Pi, which knows an add-on by the folder it came from, and each removes only its own', async () => {
    const first = useHome('it-first')
    expect((await connect('pi', () => {})).addon).toBe('connected')
    const second = useHome('it-second')
    expect((await statusOf('pi'))!.addon).toBe('not_connected')
    expect((await connect('pi', () => {})).addon).toBe('connected')
    const packages = kept.pi!.get(folderOf('pi'))!.packages!
    expect([...packages]).toEqual([path.join(first, 'addons/pi'), path.join(second, 'addons/pi')])
    useHome('it-first')
    expect(await disconnect('pi', () => {})).toBe(true)
    expect([...packages]).toEqual([path.join(second, 'addons/pi')])
  })

  test.each(SHARED.filter(({ id }) => ['claude-code', 'codex', 'openclaw'].includes(id)))(
    'an unrecorded managed plugin stays unchanged when $id is connected again',
    async ({ id, bin }) => {
      await connect(id, () => {})
      const installed = under(folderOf(bin))
      rmSync(stampFile(id))
      ran = []
      const result = await connect(id, () => {})
      expect(result.addon).toBe('error')
      expect(result.detail).toContain('not owned')
      expect(commands(bin).filter((command) => /(?:uninstall|remove|add |install |enable)/.test(command))).toEqual([])
      expect(under(folderOf(bin))).toEqual(installed)
      expect(existsSync(stampFile(id))).toBe(false)
    },
  )
})

test('an app is said as the add-on it has loaded: an earlier build as outdated, one that cannot take clicks as incompatible, and anything else as it is installed', () => {
  const connected = { id: 'claude-code' as const, addon: 'connected' as const }
  const detail = 'What the connector said of it.'
  expect(asLoaded(connected)).toEqual(connected)
  expect(asLoaded({ ...connected, runtime: { state: 'active', version: 'b', detail } }).addon).toBe('connected')
  expect(asLoaded({ ...connected, runtime: { state: 'active', version: 'a', outdated: true, detail } }).addon).toBe('outdated')
  expect(asLoaded({ ...connected, runtime: { state: 'incompatible', version: 'a', detail } }).addon).toBe('incompatible')
  // What the app has loaded says nothing of an add-on that is not installed, or is waiting for the person's yes
  expect(asLoaded({ ...connected, addon: 'needs_approval', runtime: { state: 'incompatible', detail } }).addon).toBe('needs_approval')
  expect(asLoaded({ ...connected, addon: 'not_connected', runtime: { state: 'active', outdated: true, detail } }).addon).toBe('not_connected')
})

describe('what setup says became of each add-on, and bringing the add-ons up to date alone', () => {
  test('an add-on brought to another build of its code says that its app is to be restarted, and one put in again at the same build does not', async () => {
    await connect('pi', () => {})
    const told: unknown[] = []
    // Put in again at the same build, as where a file of it had gone: nothing the app runs is new
    const record = noted('pi')
    record.installs[0]!.version = 'previous-version'
    put(stampFile('pi'), JSON.stringify(record))
    await connect(
      'pi',
      () => {},
      false,
      (o) => told.push(o),
    )
    expect(told).toEqual([{ id: 'pi', did: 'installed' }])
    expect(noted('pi').installs[0]).toMatchObject({ version: ADDONS.pi!.version, build: ADDONS.pi!.build })
    // Installed before by an It whose build of the add-on was another, or that noted none
    for (const build of ['another-build', undefined]) {
      const before = noted('pi')
      before.installs[0]!.version = 'previous-version'
      if (build) (before.installs[0] as { build?: string }).build = build
      else delete (before.installs[0] as { build?: string }).build
      put(stampFile('pi'), JSON.stringify(before))
      told.length = 0
      await connect(
        'pi',
        () => {},
        false,
        (o) => told.push(o),
      )
      expect(told).toEqual([{ id: 'pi', did: 'installed', restart: true }])
    }
  })

  test('reconcile answers with what became of each add-on it put in or could not, and with nothing of one it left as it was', async () => {
    await connect('pi', () => {})
    expect(await reconcile(['pi'], () => {})).toEqual([])
    failing = ['codex plugin add it-bridge@it']
    const outcomes = await reconcile(['pi', 'codex'], () => {})
    expect(outcomes).toEqual([{ id: 'codex', did: 'failed', detail: expect.any(String) }])
  })

  test('refresh brings up to date only the add-ons this folder put into an app and that are in it now, and connects and disconnects nothing', async () => {
    await connect('pi', () => {})
    await connect('codex', () => {})
    // Both were put in by an earlier It, whose build of the add-ons was another
    for (const id of ['pi', 'codex'] as const) {
      const record = noted(id)
      Object.assign(record.installs[0]!, { version: 'previous-version', build: 'an-earlier-build' })
      put(stampFile(id), JSON.stringify(record))
    }
    // Codex's add-on was taken out with Codex's own command since: it is not put back by this
    kept.codex!.get(folderOf('codex'))!.on = undefined
    ran = []
    const outcomes = await refresh(() => {})
    expect(outcomes).toEqual([{ id: 'pi', did: 'installed', restart: true }])
    expect(noted('pi').installs[0]!.version).toBe(ADDONS.pi!.version)
    expect(noted('codex').installs[0]!.version).toBe('previous-version')
    expect(commands('codex').filter((words) => /\b(?:add|install|update|remove)\b/.test(words))).toEqual([])
    // An app this folder never put an add-on into is not looked at
    expect(commands('opencode')).toEqual([])
    // And once all is up to date, there is nothing to do
    expect(await refresh(() => {})).toEqual([])
  })

  test.each([
    ['is not JSON', '{broken'],
    ['lists an installation that is not as It wrote it', JSON.stringify({ installs: [{ version: 5, at: 0 }] })],
  ])('refresh says that an add-on whose record %s was not brought up to date, and brings the others up', async (_what, record) => {
    await connect('pi', () => {})
    await connect('codex', () => {})
    for (const id of ['pi', 'codex'] as const) {
      const was = noted(id)
      Object.assign(was.installs[0]!, { version: 'previous-version', build: 'an-earlier-build' })
      put(stampFile(id), JSON.stringify(was))
    }
    put(stampFile('codex'), record)
    ran = []
    const unread =
      'The installation record for Codex could not be read. Restore its addons/codex.json file from a backup, then run `it setup` again. No add-on was changed and the record is kept.'
    const { said, say } = lines()
    expect(await refresh(say)).toEqual([
      { id: 'codex', did: 'failed', detail: unread },
      { id: 'pi', did: 'installed', restart: true },
    ])
    expect(said).toContain(`Codex: ${unread}`)
    // Nothing of Codex's was changed, and the record is as it was found
    expect(commands('codex').filter((words) => /\b(?:add|install|update|remove)\b/.test(words))).toEqual([])
    expect(read(stampFile('codex'))).toBe(record)
    // It is said again each time, until the record can be read
    expect(await refresh(() => {})).toEqual([{ id: 'codex', did: 'failed', detail: unread }])
    // And for the service's log in fixed words, which name no file
    said.length = 0
    expect(await refresh(say, true)).toEqual([{ id: 'codex', did: 'failed', detail: 'record_unread' }])
    expect(said).toEqual(['Codex: its installation record could not be read, so the add-on and record were kept'])
  })

  test.each([
    ['is gone from the machine', () => failing.push('codex --version')],
    ['is too old for It', () => replies.set('codex --version', 'codex-cli 0.100.0')],
  ])('refresh says nothing of an app that %s, though its record cannot be read: nothing there would have been brought up to date', async (_what, make) => {
    await connect('codex', () => {})
    put(stampFile('codex'), '{broken')
    make()
    ran = []
    const { said, say } = lines()
    expect(await refresh(say)).toEqual([])
    expect(said).toEqual([])
    expect(commands('codex').filter((words) => /\b(?:add|install|update|remove)\b/.test(words))).toEqual([])
    // The record is kept as it was found, and is still said to be there
    expect(read(stampFile('codex'))).toBe('{broken')
    expect(holdsAddons()).toBe(true)
  })
})

describe('connecting several apps', () => {
  /** Holds one command of a stand-in app back until it is let go, and says when it has begun. */
  const holding = (bin: string, words: string) => {
    let begun!: () => void
    let letGo!: () => void
    const began = new Promise<void>((resolve) => {
      begun = resolve
    })
    const gone = new Promise<void>((resolve) => {
      letGo = resolve
    })
    const real = fake.execFile.getMockImplementation()!
    fake.execFile.mockImplementation((called: string, given: string[], ...rest: unknown[]) => {
      if (called !== bin || given.map((word) => word.replace(/^"(.*)"$/, '$1')).join(' ') !== words) return real(called, given, ...rest)
      begun()
      void gone.then(() => real(called, given, ...rest))
    })
    return { began, letGo }
  }

  test('an app that takes its time keeps none of the others waiting, one that fails spoils none, and what became of each is told in one order', async () => {
    failing = ['pi install '.concat(path.join(process.env.IT_HOME!, 'addons', 'pi'))]
    const slow = holding('claude', `plugin install ${ID} --scope user`)
    const { said, say } = lines()
    const settled: string[] = []
    const all = reconcile(['pi', 'hermes', 'codex', 'claude-code', 'opencode'], say, false, [], (h) => void settled.push(`${h.id} ${h.addon}`))
    await slow.began
    await vi.waitFor(() => expect(settled).toHaveLength(4), { timeout: 10_000 })
    // All but the slow one are in, and noted as such, while it is still at work
    expect(settled.sort()).toEqual(['codex needs_approval', 'hermes connected', 'opencode connected', 'pi error'])
    for (const id of ['codex', 'hermes', 'opencode'] as const) expect(noted(id).installs[0]!.version).toBe(ADDONS[id]!.version)
    expect(noted('claude-code').installs[0]!.version).toBe('installing')
    slow.letGo()
    expect(await all).toEqual([
      { id: 'claude-code', did: 'installed', restart: true },
      { id: 'codex', did: 'installed', restart: true },
      { id: 'hermes', did: 'installed', restart: true },
      { id: 'opencode', did: 'installed', restart: true },
      { id: 'pi', did: 'failed', detail: expect.any(String) },
    ])
    expect(noted('claude-code').installs[0]!.version).toBe(ADDONS['claude-code']!.version)
    // Every line says which app it is of, since they come as each app gets there
    for (const line of said) expect(line).toMatch(/Claude Code|Codex|Hermes Agent|OpenCode|\bPi\b/)
  }, 30_000)

  test('an app is asked each thing once until something was done to it, and one that was just connected is not asked again how it stands', async () => {
    vi.stubEnv('IT_HARNESSES', 'claude-code,codex,opencode')
    const settled: Awaited<ReturnType<typeof detectAll>> = []
    await reconcile(
      ['claude-code', 'codex', 'opencode'],
      () => {},
      false,
      [],
      (h) => void settled.push(h),
    )
    const from = (id: string) => path.join(process.env.IT_HOME!, 'addons', id)
    expect(commands('claude')).toEqual([
      '--version',
      'plugin list --json',
      'plugin marketplace list --json',
      // Asked once more right before one is added: see the test of one that comes in between
      'plugin marketplace list --json',
      `plugin marketplace add ${from('claude-code')}`,
      'plugin list --json',
      `plugin install ${ID} --scope user`,
      'plugin list --json',
    ])
    expect(commands('codex').slice(0, 2)).toEqual(['--version', 'plugin list --marketplace it'])
    expect(commands('codex').slice(2, 4).sort()).toEqual(['plugin list --marketplace it --json', 'plugin marketplace list --json'])
    expect(commands('codex').slice(4)).toEqual([
      'plugin marketplace list --json',
      `plugin marketplace add ${from('codex')}`,
      `plugin add ${ID}`,
      'plugin list --marketplace it',
    ])
    expect(commands('opencode')).toEqual(['--version', 'debug paths'])
    ran = []
    expect(await detectAll(settled)).toEqual([...settled].sort((a, b) => a.id.localeCompare(b.id)))
    expect(ran).toEqual([])
    // One that is not among them is looked at
    expect((await detectAll(settled.filter((h) => h.id !== 'opencode'))).map((h) => h.id)).toEqual(['claude-code', 'codex', 'opencode'])
    expect([...new Set(ran.map((r) => r.bin))]).toEqual(['opencode'])
  })

  test('one that does not say whether it has the add-on is left as it is while the others are connected, and is the only one asked again', async () => {
    vi.stubEnv('IT_HARNESSES', 'claude-code,pi,opencode')
    await connect('pi', () => {})
    const record = read(stampFile('pi'))
    const before = kept.pi
    hanging = ['pi list']
    ran = []
    const { said, say } = lines()
    const settled: Awaited<ReturnType<typeof detectAll>> = []
    // Nothing is told of what was done to it, as nothing was
    expect((await reconcile(['claude-code', 'pi', 'opencode'], say, true, [], (h) => void settled.push(h))).map((o) => [o.id, o.did])).toEqual([
      ['claude-code', 'installed'],
      ['opencode', 'installed'],
    ])
    expect(settled.map((h) => `${h.id} ${h.addon}`).sort()).toEqual(['claude-code connected', 'opencode connected', 'pi no_answer'])
    expect(said.filter((line) => line.startsWith('Pi'))).toEqual(['Pi: it did not answer when asked about its add-on, which was left as it is (no_answer)'])
    expect(commands('pi').filter((words) => /\b(?:install|remove)\b/.test(words))).toEqual([])
    expect([read(stampFile('pi')), kept.pi]).toEqual([record, before])
    // As `it setup` asks once more of those it has not seen connected: it has answered by then, and is as it was
    hanging = []
    ran = []
    expect((await detectAll(settled.filter((h) => h.addon === 'connected'))).map((h) => `${h.id} ${h.addon}`)).toEqual([
      'claude-code connected',
      'opencode connected',
      'pi connected',
    ])
    expect([...new Set(ran.map((r) => r.bin))]).toEqual(['pi'])
  })

  test('an app that will not stop when its time is up is ended, and said not to have been connected, with the others in', async () => {
    const real = fake.execFile.getMockImplementation()!
    const signals: unknown[] = []
    let asked!: () => void
    const stuck = new Promise<void>((resolve) => {
      asked = resolve
    })
    fake.execFile.mockImplementation(
      (bin: string, given: string[], options: { timeout: number }, done: (err: Error | null, out: string, err2: string) => void) => {
        if (bin !== 'claude' || !given.join(' ').includes('install')) return real(bin, given, options, done)
        asked()
        // As a program that takes no notice of being asked: it ends by nothing but the last word
        return {
          kill: (signal: unknown) => {
            signals.push(signal)
            setImmediate(() => done(Object.assign(new Error('Command failed'), { killed: true }), '', ''))
            return true
          },
        }
      },
    )
    vi.stubEnv('IT_HARNESSES', 'claude-code,opencode')
    const settled: string[] = []
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const all = reconcile(
        ['claude-code', 'opencode'],
        () => {},
        false,
        [],
        (h) => void settled.push(`${h.id} ${h.addon}`),
      )
      await stuck
      vi.advanceTimersByTime(60_000)
      expect(signals).toEqual([])
      vi.advanceTimersByTime(29_000)
      expect(signals).toEqual([])
      vi.advanceTimersByTime(1_000)
      expect((await all).map((o) => [o.id, o.did])).toEqual([
        ['claude-code', 'failed'],
        ['opencode', 'installed'],
      ])
      expect(signals).toEqual(['SIGKILL'])
      expect(settled.sort()).toEqual(['claude-code error', 'opencode connected'])
      // Nothing is left ticking for the commands that ended in their time
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  test.each([
    ['claude-code', 'claude'],
    ['codex', 'codex'],
  ] as const)('a marketplace of It’s name that comes into %s right after it was looked for is not added over', async (id, bin) => {
    const theirs = path.join(tmp, 'their-marketplace')
    put(path.join(theirs, 'it-bridge/.claude-plugin/plugin.json'), JSON.stringify({ name: 'it-bridge', version: 'theirs' }))
    const real = fake.execFile.getMockImplementation()!
    fake.execFile.mockImplementation((called: string, given: string[], options: object, done: (...answer: unknown[]) => void) =>
      real(called, given, options, (...answer: unknown[]) => {
        done(...answer)
        // The person adds one of their own the moment the first look for it was answered
        const words = given.map((word) => word.replace(/^"(.*)"$/, '$1')).join(' ')
        const has = kept[bin]?.get(folderOf(bin))
        if (called === bin && words === 'plugin marketplace list --json' && has && !has.from) has.from = theirs
      }),
    )
    await connect(id, () => {})
    expect(commands(bin).filter((words) => words.startsWith('plugin marketplace add'))).toEqual([])
    expect(kept[bin]!.get(folderOf(bin))!.from).toBe(theirs)
  })

  test('an answer that failed is asked for again, and each connecting asks afresh', async () => {
    // The first list fails, as under a load, and the next goes through
    const real = fake.execFile.getMockImplementation()!
    let lists = 0
    fake.execFile.mockImplementation((bin: string, given: string[], options: object, done: (err: Error | null, out: string, err2: string) => void) => {
      if (bin === 'claude' && given.map((word) => word.replace(/^"(.*)"$/, '$1')).join(' ') === 'plugin list --json' && ++lists === 1)
        return void setImmediate(() => done(new Error('busy'), '', 'busy'))
      return real(bin, given, options, done)
    })
    expect((await connect('claude-code', () => {})).addon).toBe('connected')
    // Turned off with Claude Code's own command since: seen by the next connecting, which leaves it so
    kept.claude!.get(folderOf('claude'))!.on = false
    expect((await connect('claude-code', () => {})).addon).toBe('disabled')
  })
})

describe('managed plugin and marketplace ownership', () => {
  const apps = [
    {
      id: 'claude-code' as const,
      bin: 'claude',
      manifest: '.claude-plugin/marketplace.json',
      list: 'plugin list --json',
      install: `plugin install ${ID} --scope user`,
      update: `plugin update ${ID} --scope user`,
      refresh: ['plugin marketplace update it', `plugin update ${ID} --scope user`],
    },
    {
      id: 'codex' as const,
      bin: 'codex',
      manifest: '.agents/plugins/marketplace.json',
      list: 'plugin list --marketplace it --json',
      install: `plugin add ${ID}`,
      update: `plugin add ${ID}`,
      refresh: [`plugin add ${ID}`],
    },
  ]
  const mutations = (bin: string) => commands(bin).filter((command) => /\b(?:uninstall|remove|add|install|enable|update)\b/.test(command))

  const managed = SHARED.filter(({ id }) => ['claude-code', 'codex', 'openclaw'].includes(id))

  const inspections = [
    ...apps.flatMap((app) => [
      { ...app, command: app.list, reads: app.bin === 'claude' ? 1 : 0 },
      { ...app, command: 'plugin marketplace list --json', reads: 0 },
    ]),
    { id: 'openclaw' as const, bin: 'openclaw', command: 'plugins inspect it-bridge --json', reads: 1 },
  ]
  test.each(inspections.flatMap((app) => [false, true].flatMap((forLog) => ['failure', 'malformed'].map((reply) => ({ ...app, forLog, reply })))))(
    '$bin keeps a no-op connection with background logging $forLog when an extra $command inspection would return $reply',
    async ({ id, bin, command, reads, forLog, reply }) => {
      const before = await connect(id, () => {})
      expect(before.addon).toMatch(/^(connected|needs_approval)$/)
      const record = read(stampFile(id))
      const previousReply = fake.execFile.getMockImplementation()!
      let inspections = 0
      fake.execFile.mockImplementation((...args: unknown[]) => {
        const [called, words] = args as [string, string[]]
        if (called === bin && words.map((word) => word.replace(/^"(.*)"$/, '$1')).join(' ') === command && ++inspections > reads) {
          if (reply === 'failure') failing.push(`${bin} ${command}`)
          else replies.set(`${bin} ${command}`, 'not JSON')
        }
        return previousReply(...args)
      })
      ran = []
      const output = lines()
      expect(await connect(id, output.say, forLog)).toEqual(before)
      expect(inspections).toBe(reads)
      expect(mutations(bin)).toEqual([])
      expect(output.said).toEqual([])
      expect(read(stampFile(id))).toBe(record)
    },
  )

  test.each(apps)('$bin still checks ownership when a missing skill requires installation at the carried version', async ({ id, bin }) => {
    await connect(id, () => {})
    const record = read(stampFile(id))
    const skill = path.join(folderOf(bin), 'skills/it/SKILL.md')
    rmSync(skill)
    failing = [`${bin} plugin marketplace list --json`]
    ran = []
    expect((await connect(id, () => {}, true)).addon).toBe('error')
    expect(commands(bin)).toContain('plugin marketplace list --json')
    expect(mutations(bin)).toEqual([])
    expect(existsSync(skill)).toBe(false)
    expect(read(stampFile(id))).toBe(record)
  })

  test.each(managed.flatMap((app) => ['reconnect', 'disconnect'].map((recovery) => ({ ...app, recovery }))))(
    '$bin can $recovery a legacy record without profile metadata when the current plugin proves ownership',
    async ({ id, bin, variable, recovery }) => {
      const profile = path.join(tmp, 'current-profile')
      vi.stubEnv(variable, profile)
      await connect(id, () => {})
      put(stampFile(id), JSON.stringify({ installs: [{ version: 'previous-version', at: 0 }] }))
      ran = []
      if (recovery === 'reconnect') {
        expect((await connect(id, () => {})).addon).toMatch(/^(connected|needs_approval)$/)
        expect(noted(id).installs[0]!.env).toEqual({ [variable]: profile })
      }
      expect(await disconnect(id, () => {})).toBe(true)
      expect(existsSync(stampFile(id))).toBe(false)
      expect(mutations(bin).some((words) => /uninstall|remove/.test(words))).toBe(true)
      expect(ran.filter((r) => r.bin === bin && r.args !== '--version').every((r) => r.env[variable] === profile)).toBe(true)
      expect((await statusOf(id))!.addon).toBe('not_connected')
    },
  )

  test.each(managed.flatMap((app) => ['missing', 'foreign'].map((proof) => ({ ...app, proof }))))(
    '$bin refuses a legacy record with a $proof ownership note',
    async ({ id, bin, note, proof }) => {
      await connect(id, () => {})
      const file = note(folderOf(bin))
      if (proof === 'missing') rmSync(file)
      else put(file, JSON.stringify({ home: path.join(tmp, 'another-it') }))
      const record = JSON.stringify({ installs: [{ version: 'previous-version', at: 0 }] })
      put(stampFile(id), record)
      const saved = under(folderOf(bin))
      ran = []
      expect((await connect(id, () => {})).addon).toBe('error')
      expect(await disconnect(id, () => {})).toBe(false)
      expect(mutations(bin)).toEqual([])
      expect(under(folderOf(bin))).toEqual(saved)
      expect(read(stampFile(id))).toBe(record)
    },
  )

  test.each(apps)('$bin retires obsolete packaged files before installing the refreshed source', async ({ id, bin, update: install, manifest }) => {
    const addon = ADDONS[id]!
    const obsolete = `${id === 'codex' ? 'plugins/it-bridge' : 'it-bridge'}/old-command/command.md`
    addon.files[obsolete] = 'The previous packaged command.'
    try {
      await connect(id, () => {})
    } finally {
      delete addon.files[obsolete]
    }
    const dir = path.join(process.env.IT_HOME!, 'addons', id)
    const record = noted(id)
    record.installs[0]!.version = 'previous-version'
    put(stampFile(id), JSON.stringify(record))
    put(path.join(dir, 'personal.txt'), 'The person added this file.')
    mkdirSync(path.join(dir, 'empty-old-folder'))
    const outside = path.join(tmp, 'unrelated')
    put(path.join(outside, 'keep.txt'), 'Keep the linked folder unchanged.')
    symlinkSync(outside, path.join(dir, 'old-linked-folder'), 'junction')
    const previousReply = fake.execFile.getMockImplementation()!
    let installed = false
    fake.execFile.mockImplementation((...args: unknown[]) => {
      const [called, words] = args as [string, string[]]
      if (called === bin && words.map((word) => word.replace(/^"(.*)"$/, '$1')).join(' ') === install) {
        installed = true
        expect(under(dir)).toEqual(Object.keys(addon.files).sort())
      }
      return previousReply(...args)
    })
    expect((await connect(id, () => {})).addon).toMatch(/^(connected|needs_approval)$/)
    expect(installed).toBe(true)
    expect(under(dir)).toEqual(Object.keys(addon.files).sort())
    expect(JSON.parse(read(path.join(dir, manifest))).name).toBe('it')
    const saved = readdirSync(path.dirname(dir)).find((name) => name.startsWith(`${id}.set-aside-by-it-`))!
    expect(saved).toBeDefined()
    const retired = path.join(path.dirname(dir), saved)
    expect(read(path.join(retired, obsolete))).toBe('The previous packaged command.')
    expect(read(path.join(retired, 'personal.txt'))).toBe('The person added this file.')
    expect(lstatSync(path.join(retired, 'old-linked-folder')).isSymbolicLink()).toBe(true)
    expect(read(path.join(outside, 'keep.txt'))).toBe('Keep the linked folder unchanged.')
    expect(existsSync(path.join(dir, 'empty-old-folder'))).toBe(false)
    unpack(id)
    expect(readdirSync(path.dirname(dir)).filter((name) => name.startsWith(`${id}.set-aside-by-it-`))).toEqual([saved])
    expect(await disconnect(id, () => {})).toBe(true)
  })

  test.each(apps.flatMap((app) => ['directory', 'link'].map((kind) => ({ ...app, kind }))))(
    '$bin retires a $kind when its path becomes a packaged file',
    async ({ id, bin, kind }) => {
      const addon = ADDONS[id]!
      const rel = `${id === 'codex' ? 'plugins/it-bridge' : 'it-bridge'}/changing-command`
      const previous = `${rel}/old.md`
      addon.files[previous] = 'The previous packaged command.'
      try {
        await connect(id, () => {})
        delete addon.files[previous]
        addon.files[rel] = 'The replacement packaged file.'
        // A build whose files have changed names another version in Claude Code's manifest
        if (id === 'claude-code') manifestNow = bumpClaude(addon.files)
        const dir = path.join(process.env.IT_HOME!, 'addons', id)
        const target = path.join(dir, rel)
        const outside = path.join(tmp, 'personal-files')
        if (kind === 'link') {
          put(path.join(outside, 'keep.txt'), 'The person owns this file.')
          rmSync(target, { recursive: true })
          symlinkSync(outside, target, 'junction')
        } else put(path.join(target, 'keep.txt'), 'The person owns this file.')
        const record = noted(id)
        record.installs[0]!.version = 'previous-version'
        put(stampFile(id), JSON.stringify(record))
        expect((await connect(id, () => {})).addon).toMatch(/^(connected|needs_approval)$/)
        expect(lstatSync(target).isFile()).toBe(true)
        expect(read(target)).toBe('The replacement packaged file.')
        expect(under(dir)).toEqual(Object.keys(addon.files).sort())
        const saved = readdirSync(path.dirname(dir)).find((name) => name.startsWith(`${id}.set-aside-by-it-`))!
        expect(saved).toBeDefined()
        const retired = path.join(path.dirname(dir), saved, rel)
        expect(read(path.join(retired, 'keep.txt'))).toBe('The person owns this file.')
        if (kind === 'link') {
          expect(lstatSync(retired).isSymbolicLink()).toBe(true)
          expect(under(outside)).toEqual(['keep.txt'])
        } else expect(read(path.join(retired, 'old.md'))).toBe('The previous packaged command.')
        const installed = bin === 'claude' ? path.join(folderOf(bin), 'plugins/cache/it/it-bridge', claudeVersion(), 'changing-command') : target
        expect(read(installed)).toBe('The replacement packaged file.')
        unpack(id)
        expect(readdirSync(path.dirname(dir)).filter((name) => name.startsWith(`${id}.set-aside-by-it-`))).toEqual([saved])
        expect(await disconnect(id, () => {})).toBe(true)
      } finally {
        delete addon.files[previous]
        delete addon.files[rel]
        if (manifestNow !== undefined) addon.files['it-bridge/.claude-plugin/plugin.json'] = manifestNow
        manifestNow = undefined
      }
    },
  )

  test.each(apps.flatMap((app) => ['before', 'after'].flatMap((boundary) => ['reconnect', 'disconnect'].map((recovery) => ({ ...app, boundary, recovery })))))(
    '$bin can $recovery when retiring an obsolete file stops $boundary its rename',
    async ({ id, bin, manifest, boundary, recovery }) => {
      await connect(id, () => {})
      const dir = path.join(process.env.IT_HOME!, 'addons', id)
      const note = path.join(dir, id === 'codex' ? 'plugins/it-bridge/it-home.json' : 'it-bridge/it-home.json')
      const before = { manifest: read(path.join(dir, manifest)), note: read(note) }
      const record = noted(id)
      record.installs[0]!.version = 'previous-version'
      put(stampFile(id), JSON.stringify(record))
      const obsolete = path.join(dir, 'obsolete.txt')
      put(obsolete, 'The previous package.')
      const original = fs.renameSync
      fs.renameSync = ((from, to) => {
        if (String(from) !== obsolete) return original(from, to)
        if (boundary === 'after') original(from, to)
        throw new Error('the program stopped while retiring a file')
      }) as typeof fs.renameSync
      syncBuiltinESMExports()
      ran = []
      try {
        await expect(connect(id, () => {})).rejects.toThrow('the program stopped while retiring a file')
      } finally {
        fs.renameSync = original
        syncBuiltinESMExports()
      }
      expect(read(path.join(dir, manifest))).toBe(before.manifest)
      expect(read(note)).toBe(before.note)
      expect(mutations(bin)).toEqual([])
      expect(noted(id).installs[0]!.version).toBe('installing')
      // Both recovery paths must still pass the ordinary ownership checks.
      if (recovery === 'disconnect') expect(await disconnect(id, () => {})).toBe(true)
      expect((await connect(id, () => {})).addon).toMatch(/^(connected|needs_approval)$/)
      expect(existsSync(obsolete)).toBe(false)
      expect(under(dir)).toEqual(Object.keys(ADDONS[id]!.files).sort())
      expect(await disconnect(id, () => {})).toBe(true)
    },
  )

  const interruptedUnpack = async (id: 'claude-code' | 'codex', rel: string, boundary: string) => {
    const target = path.join(process.env.IT_HOME!, 'addons', id, rel)
    const original = { open: fs.openSync, write: fs.writeFileSync, rename: fs.renameSync }
    let descriptor: number | undefined
    let stopped = false
    fs.openSync = ((...args: Parameters<typeof fs.openSync>) => {
      const fd = original.open(...args)
      if (String(args[0]).startsWith(`${target}.`) && String(args[0]).endsWith('.part')) descriptor = fd
      return fd
    }) as typeof fs.openSync
    fs.writeFileSync = ((file, data, ...options) => {
      if ((file === descriptor || String(file) === target) && boundary === 'during the write') {
        original.write(file, String(data).slice(0, 12), ...options)
        stopped = true
        throw new Error('the program stopped during unpacking')
      }
      return original.write(file, data, ...options)
    }) as typeof fs.writeFileSync
    fs.renameSync = ((from, to) => {
      const selected = String(to) === target
      if (selected && boundary === 'before the rename') {
        stopped = true
        throw new Error('the program stopped during unpacking')
      }
      original.rename(from, to)
      if (selected && boundary === 'after the rename') {
        stopped = true
        throw new Error('the program stopped during unpacking')
      }
    }) as typeof fs.renameSync
    syncBuiltinESMExports()
    try {
      await expect(connect(id, () => {})).rejects.toThrow('the program stopped during unpacking')
    } finally {
      fs.openSync = original.open
      fs.writeFileSync = original.write
      fs.renameSync = original.rename
      syncBuiltinESMExports()
    }
    expect(stopped).toBe(true)
  }

  test.each(
    apps.flatMap((app) =>
      [app.manifest, app.id === 'codex' ? 'plugins/it-bridge/it-home.json' : 'it-bridge/it-home.json'].flatMap((rel) =>
        ['during the write', 'before the rename', 'after the rename'].flatMap((boundary) =>
          ['reconnect', 'disconnect'].map((recovery) => ({ ...app, rel, boundary, recovery })),
        ),
      ),
    ),
  )('$bin can $recovery after unpacking $rel stops $boundary', async ({ id, bin, manifest, rel, boundary, recovery }) => {
    await connect(id, () => {})
    const dir = path.join(process.env.IT_HOME!, 'addons', id)
    const record = noted(id)
    record.installs[0]!.version = 'previous-version'
    put(stampFile(id), JSON.stringify(record))
    const note = path.join(dir, id === 'codex' ? 'plugins/it-bridge/it-home.json' : 'it-bridge/it-home.json')
    const target = path.join(dir, rel)
    const intended = read(target)
    put(target, JSON.stringify({ ...JSON.parse(intended), previousVersion: true }))
    const before = { manifest: read(path.join(dir, manifest)), note: read(note) }
    ran = []
    await interruptedUnpack(id, rel, boundary)
    expect(read(path.join(dir, manifest))).toBe(boundary === 'after the rename' && rel === manifest ? intended : before.manifest)
    expect(read(note)).toBe(boundary === 'after the rename' && target === note ? intended : before.note)
    expect(mutations(bin)).toEqual([])
    expect(kept[bin]!.get(folderOf(bin))).toMatchObject({ from: dir, on: true })
    expect(noted(id).installs[0]!.version).toBe('installing')
    if (recovery === 'reconnect') expect((await connect(id, () => {})).addon).toMatch(/^(connected|needs_approval)$/)
    expect(await disconnect(id, () => {})).toBe(true)
    expect(existsSync(stampFile(id))).toBe(false)
  })

  test.each(apps.flatMap((app) => ['foreign root', 'shared manifest'].map((replacement) => ({ ...app, replacement }))))(
    '$bin refuses a $replacement after unpacking was interrupted',
    async ({ id, bin, manifest, replacement }) => {
      await connect(id, () => {})
      const record = noted(id)
      record.installs[0]!.version = 'previous-version'
      put(stampFile(id), JSON.stringify(record))
      await interruptedUnpack(id, manifest, 'during the write')
      const dir = path.join(process.env.IT_HOME!, 'addons', id)
      const file = path.join(dir, manifest)
      if (replacement === 'foreign root') {
        const foreign = path.join(tmp, 'foreign-marketplace')
        put(path.join(foreign, manifest), read(file))
        kept[bin]!.get(folderOf(bin))!.from = foreign
      } else {
        const contents = JSON.parse(read(file))
        contents.plugins.push({ name: 'personal-plugin', source: './personal-plugin' })
        put(file, JSON.stringify(contents))
      }
      const saved = read(file)
      const savedRecord = read(stampFile(id))
      ran = []
      expect((await connect(id, () => {})).addon).toBe('error')
      expect(await disconnect(id, () => {})).toBe(false)
      expect(mutations(bin)).toEqual([])
      expect(read(file)).toBe(saved)
      expect(read(stampFile(id))).toBe(savedRecord)
    },
  )

  test.each(apps.flatMap((app) => ['missing', 'malformed'].map((manifestState) => ({ ...app, manifestState }))))(
    '$bin refuses a $manifestState manifest even with an installing record',
    async ({ id, bin, manifest, manifestState }) => {
      await connect(id, () => {})
      const record = noted(id)
      record.installs[0]!.version = 'installing'
      put(stampFile(id), JSON.stringify(record))
      const file = path.join(process.env.IT_HOME!, 'addons', id, manifest)
      if (manifestState === 'missing') rmSync(file)
      else put(file, '{')
      const savedRecord = read(stampFile(id))
      ran = []
      expect((await connect(id, () => {})).addon).toBe('error')
      expect(await disconnect(id, () => {})).toBe(false)
      expect(mutations(bin)).toEqual([])
      expect(read(stampFile(id))).toBe(savedRecord)
      if (manifestState === 'missing') expect(existsSync(file)).toBe(false)
      else expect(read(file)).toBe('{')
    },
  )

  test.each(apps.flatMap((app) => ['source folder', 'source parent', 'manifest folder'].map((replacement) => ({ ...app, replacement }))))(
    '$bin refuses a $replacement replaced with a link to another folder',
    async ({ id, bin, manifest, replacement }) => {
      await connect(id, () => {})
      const previous = noted(id)
      previous.installs[0]!.version = 'previous-version'
      put(stampFile(id), JSON.stringify(previous))
      const dir = path.join(process.env.IT_HOME!, 'addons', id)
      const file = path.join(dir, manifest)
      const saved = read(file)
      const savedRecord = read(stampFile(id))
      const target = replacement === 'source folder' ? dir : replacement === 'source parent' ? path.dirname(dir) : path.dirname(file)
      const foreign = path.join(tmp, 'foreign-marketplace')
      renameSync(target, foreign)
      symlinkSync(foreign, target, 'junction')
      ran = []
      expect((await connect(id, () => {})).addon).toBe('error')
      expect(await disconnect(id, () => {})).toBe(false)
      expect(mutations(bin)).toEqual([])
      expect(read(file)).toBe(saved)
      expect(read(stampFile(id))).toBe(savedRecord)
      expect(lstatSync(target).isSymbolicLink()).toBe(true)
    },
  )

  test.each(apps.flatMap((app) => [true, false].map((plugin) => ({ ...app, plugin }))))(
    '$bin leaves a foreign marketplace and its plugin=$plugin unchanged even if installation would fail',
    async ({ id, bin, plugin, install }) => {
      const foreign = path.join(tmp, 'foreign-marketplace')
      put(path.join(foreign, 'personal.txt'), 'The person owns this marketplace.')
      kept[bin] = new Map([[folderOf(bin), { from: foreign, on: plugin || undefined }]])
      failing = [`${bin} ${install}`]
      const result = await connect(id, () => {})
      expect(result.addon).toBe('error')
      expect(result.detail).toContain('not owned')
      expect(result.detail).toContain(`${bin} plugin marketplace remove it`)
      expect(mutations(bin)).toEqual([])
      expect(kept[bin]!.get(folderOf(bin))).toEqual({ from: foreign, on: plugin || undefined })
      expect(read(path.join(foreign, 'personal.txt'))).toBe('The person owns this marketplace.')
      expect(existsSync(stampFile(id))).toBe(false)
    },
  )

  test.each(apps)('$bin refuses an unrecorded plugin even when no marketplace is listed', async ({ id, bin, list }) => {
    const source = path.join(tmp, 'foreign-plugin')
    put(path.join(source, 'personal.txt'), 'The person owns this plugin.')
    replies.set(
      `${bin} ${list}`,
      JSON.stringify(
        bin === 'claude'
          ? [{ id: ID, enabled: true, scope: 'user', installPath: source }]
          : { installed: [{ pluginId: ID, installed: true, enabled: true, source: { source: 'local', path: source } }], available: [] },
      ),
    )
    const result = await connect(id, () => {})
    expect(result.addon).toBe('error')
    expect(result.detail).toContain(`${bin} plugin ${bin === 'claude' ? 'uninstall' : 'remove'} ${ID}`)
    expect(mutations(bin)).toEqual([])
    expect(read(path.join(source, 'personal.txt'))).toBe('The person owns this plugin.')
  })

  test.each(apps)('$bin preserves a foreign replacement even with an older installation on record', async ({ id, bin }) => {
    await connect(id, () => {})
    const previous = noted(id)
    previous.installs[0]!.version = 'previous-version'
    put(stampFile(id), JSON.stringify(previous))
    const saved = read(stampFile(id))
    const foreign = path.join(tmp, 'foreign-marketplace')
    put(path.join(foreign, 'personal.txt'), 'The person owns this replacement.')
    kept[bin]!.get(folderOf(bin))!.from = foreign
    ran = []
    expect((await connect(id, () => {})).addon).toBe('error')
    expect(await disconnect(id, () => {})).toBe(false)
    expect(mutations(bin)).toEqual([])
    expect(read(stampFile(id))).toBe(saved)
    expect(read(path.join(foreign, 'personal.txt'))).toBe('The person owns this replacement.')
  })

  test.each(apps)('$bin preserves a marketplace that offers another plugin before unpacking or removal', async ({ id, bin, manifest }) => {
    await connect(id, () => {})
    const previous = noted(id)
    previous.installs[0]!.version = 'previous-version'
    put(stampFile(id), JSON.stringify(previous))
    const file = path.join(process.env.IT_HOME!, 'addons', id, manifest)
    const contents = JSON.parse(read(file))
    contents.plugins.push({ name: 'personal-plugin', source: './personal-plugin' })
    put(file, JSON.stringify(contents))
    const saved = read(file)
    const record = read(stampFile(id))
    ran = []
    expect((await connect(id, () => {})).addon).toBe('error')
    expect(await disconnect(id, () => {})).toBe(false)
    expect(mutations(bin)).toEqual([])
    expect(read(file)).toBe(saved)
    expect(read(stampFile(id))).toBe(record)
  })

  test.each(apps)('$bin leaves other installed plugins in the marketplace alone even when its manifest no longer lists them', async ({ id, bin, list }) => {
    await connect(id, () => {})
    const previous = noted(id)
    previous.installs[0]!.version = 'previous-version'
    put(stampFile(id), JSON.stringify(previous))
    const response = JSON.parse(standIn(bin, list.split(' '), process.env))
    const other = bin === 'claude' ? { id: 'personal-plugin@it' } : { pluginId: 'personal-plugin@it' }
    if (bin === 'claude') response.push(other)
    else response.installed.push(other)
    replies.set(`${bin} ${list}`, JSON.stringify(response))
    ran = []
    expect((await connect(id, () => {})).addon).toBe('error')
    expect(await disconnect(id, () => {})).toBe(false)
    expect(mutations(bin)).toEqual([])
    expect(existsSync(stampFile(id))).toBe(true)
  })

  test.each(
    apps.flatMap((app) =>
      [app.list, 'plugin marketplace list --json'].flatMap((command) => ['not JSON', '{}', 'null'].map((reply) => ({ ...app, command, reply }))),
    ),
  )('$bin refuses an unknown $command reply of $reply before mutation', async ({ id, bin, command, reply }) => {
    replies.set(`${bin} ${command}`, reply)
    const result = await connect(id, () => {})
    expect(result.addon).toBe('error')
    expect(result.detail).toContain('then retry `it setup`')
    expect(mutations(bin)).toEqual([])
    expect(existsSync(stampFile(id))).toBe(false)
  })

  test.each(apps)('$bin retains a marketplace whose removal failed until a later disconnect confirms it is gone', async ({ id, bin }) => {
    await connect(id, () => {})
    failing = [`${bin} plugin marketplace remove it`]
    expect(await disconnect(id, () => {})).toBe(false)
    expect(existsSync(stampFile(id))).toBe(true)
    expect(existsSync(path.join(folderOf(bin), 'skills/it/SKILL.md'))).toBe(true)
    expect(kept[bin]!.get(folderOf(bin))!.from).toBeDefined()
    failing = []
    expect(await disconnect(id, () => {})).toBe(true)
    expect(existsSync(stampFile(id))).toBe(false)
    expect(kept[bin]!.get(folderOf(bin))!.from).toBeUndefined()
  })

  test.each(['not JSON', '{}', '{"plugin":null}', '{"plugin":[]}'])('OpenClaw refuses an unknown inspection reply of %s', async (reply) => {
    replies.set('openclaw plugins inspect it-bridge --json', reply)
    expect((await connect('openclaw', () => {})).addon).toBe('error')
    expect(mutations('openclaw')).toEqual([])
    expect(existsSync(stampFile('openclaw'))).toBe(false)
  })

  test.each([
    { installs: [null] },
    { installs: [{ version: 'old', at: 1, by: 42 }] },
    { installs: [{ version: 'installing', at: 1, files: [{ path: '/unknown', sha256: 42 }] }] },
  ])('a damaged ownership record is kept without granting ownership', async (record) => {
    put(stampFile('opencode'), JSON.stringify(record))
    expect(holdsAddons()).toBe(true)
    expect((await connect('opencode', () => {})).addon).toBe('error')
    expect(await disconnect('opencode', () => {})).toBe(false)
    expect(read(stampFile('opencode'))).toBe(JSON.stringify(record))
    expect(ran).toEqual([])
  })

  test.each(apps.flatMap((app) => ['marketplace', 'plugin'].map((step) => ({ ...app, step }))))(
    '$bin retains a first installation whose $step step failed, for retry and disconnect',
    async ({ id, bin, step, install }) => {
      failing = [`${bin} ${step === 'marketplace' ? `plugin marketplace add ${path.join(process.env.IT_HOME!, 'addons', id)}` : install}`]
      expect((await connect(id, () => {})).addon).toBe('error')
      expect(noted(id).installs[0]!.version).toBe('installing')
      failing = []
      expect((await connect(id, () => {})).addon).toMatch(/^(connected|needs_approval)$/)
      expect(await disconnect(id, () => {})).toBe(true)
      expect(existsSync(stampFile(id))).toBe(false)
    },
  )

  test.each(apps)('$bin brings an add-on up to date in place, and never takes it out of the app first', async ({ id, bin, refresh }) => {
    await connect(id, () => {})
    const before = { ...kept[bin]!.get(folderOf(bin))! }
    const record = noted(id)
    record.installs[0]!.version = 'previous-version'
    put(stampFile(id), JSON.stringify(record))
    const addon = ADDONS[id]!
    if (id === 'claude-code') manifestNow = bumpClaude(addon.files)
    try {
      ran = []
      expect((await connect(id, () => {})).addon).toMatch(/^(connected|needs_approval)$/)
      expect(mutations(bin)).toEqual(refresh)
      expect(kept[bin]!.get(folderOf(bin))).toMatchObject({ from: before.from, on: true })
      expect(noted(id).installs[0]!.version).toBe(addon.version)
      // Claude Code has the new build from its manifest's new version, and keeps the copy a running session loaded
      if (id === 'claude-code') {
        expect(kept[bin]!.get(folderOf(bin))!.version).toBe(claudeVersion())
        expect(existsSync(path.join(folderOf(bin), 'plugins/cache/it/it-bridge', before.version!))).toBe(true)
        expect(existsSync(path.join(folderOf(bin), 'plugins/cache/it/it-bridge', claudeVersion()))).toBe(true)
      }
    } finally {
      if (manifestNow !== undefined) addon.files['it-bridge/.claude-plugin/plugin.json'] = manifestNow
      manifestNow = undefined
    }
  })

  test.each(apps.flatMap((app) => app.refresh.map((command) => ({ ...app, command }))))(
    '$bin keeps the add-on it had, whole and listening, when `$command` fails while it is brought up to date, and tries again later',
    async ({ id, bin, command }) => {
      await connect(id, () => {})
      const skill = path.join(folderOf(bin), 'skills/it/SKILL.md')
      const before = { ...kept[bin]!.get(folderOf(bin))! }
      const record = noted(id)
      record.installs[0]!.version = 'previous-version'
      put(stampFile(id), JSON.stringify(record))
      failing = [`${bin} ${command}`]
      ran = []
      expect((await connect(id, () => {})).addon).toBe('error')
      expect(mutations(bin).filter((words) => /uninstall|remove/.test(words))).toEqual([])
      expect(kept[bin]!.get(folderOf(bin))).toEqual(before)
      expect((await statusOf(id))!.addon).toMatch(/^(connected|needs_approval)$/)
      expect(read(skill)).toBe(SKILL)
      // Noted as not finished, so that the next look installs it again
      expect(noted(id).installs[0]!.version).toBe('installing')
      failing = []
      expect((await connect(id, () => {})).addon).toMatch(/^(connected|needs_approval)$/)
      expect(noted(id).installs[0]!.version).toBe(ADDONS[id]!.version)
    },
  )

  test('Claude Code that says it has updated the add-on and still has the build it had is taken not to have, and keeps it', async () => {
    await connect('claude-code', () => {})
    const record = noted('claude-code')
    record.installs[0]!.version = 'previous-version'
    put(stampFile('claude-code'), JSON.stringify(record))
    const addon = ADDONS['claude-code']!
    manifestNow = bumpClaude(addon.files)
    // Its update says it is done and changes nothing, as one that will not copy the plugin anew would
    replies.set(`claude plugin update ${ID} --scope user`, 'updated')
    try {
      const result = await connect('claude-code', () => {})
      expect(result.addon).toBe('error')
      expect(result.detail).toContain('keeps the one it had')
      expect(noted('claude-code').installs[0]!.version).toBe('installing')
    } finally {
      addon.files['it-bridge/.claude-plugin/plugin.json'] = manifestNow
      manifestNow = undefined
    }
  })
})

describe('the lock one program holds while it changes what is installed', () => {
  const lock = () => path.join(process.env.IT_HOME!, 'addons', 'setup.lock')
  const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))
  /** A process number that no process has, and a process that lives: the one this one was started by. */
  const NOBODY = 999_999_999
  const ALIVE = process.ppid
  const beside = () => readdirSync(path.dirname(lock()))
  /** A lock as one is made on this machine, learnt by holding it for a moment. */
  const aLock = async () => {
    let made: Record<string, unknown> = {}
    await alone(async () => {
      made = JSON.parse(readFileSync(lock(), 'utf8'))
    })
    return made
  }
  /** The lock as a program that is gone left it, and as a program that lives holds it. */
  const leftBehind = (shape: Record<string, unknown>) => JSON.stringify({ ...shape, pid: NOBODY, started: 'never', holder: 'a'.repeat(16) })
  const heldByAnother = (shape: Record<string, unknown>, holder = 'b'.repeat(16)) =>
    JSON.stringify({ ...shape, pid: ALIVE, started: startOf(ALIVE) || '', holder })
  /** Work done under the lock that says how many were at it together, and waits to be let go. */
  const atWork = () => {
    const seen = { inside: 0, most: 0, done: 0 }
    const letGo: (() => void)[] = []
    const work = async () => {
      seen.most = Math.max(seen.most, ++seen.inside)
      await new Promise<void>((go) => letGo.push(go))
      seen.inside--
      seen.done++
    }
    return { seen, work, letGo }
  }

  test('names its holder from the moment it is there, is let go when the work is done, and leaves nothing beside it', async () => {
    let held = { pid: 0 }
    expect(
      await alone(async () => {
        held = JSON.parse(readFileSync(lock(), 'utf8'))
        return 'done'
      }),
    ).toBe('done')
    expect([held.pid, beside()]).toEqual([process.pid, []])
    // Let go as well when the work fails
    await expect(
      alone(async () => {
        throw new Error('the work failed')
      }),
    ).rejects.toThrow('the work failed')
    expect(beside()).toEqual([])
  })

  test('is given its name only once it is whole: it is written under another name first, and nothing is ever under its own name that names no holder', async () => {
    // Whom the lock named at the moment it was given its name, and whether anything had that name then
    const given: { pid: unknown; there: boolean }[] = []
    const real = fs.linkSync
    fs.linkSync = ((from: string, to: string) => {
      if (path.basename(to) === 'setup.lock') given.push({ pid: JSON.parse(readFileSync(from, 'utf8')).pid, there: existsSync(to) })
      return real(from, to)
    }) as typeof fs.linkSync
    syncBuiltinESMExports()
    try {
      await alone(async () => {})
    } finally {
      fs.linkSync = real
      syncBuiltinESMExports()
    }
    expect(given).toEqual([{ pid: process.pid, there: false }])
  })

  test('one left behind by a program that is gone is taken over, and nothing of the taking is left beside it', async () => {
    writeFileSync(lock(), leftBehind(await aLock()))
    let held = { pid: 0 }
    await alone(async () => {
      held = JSON.parse(readFileSync(lock(), 'utf8'))
    })
    expect([held.pid, beside()]).toEqual([process.pid, []])
  })

  test('a refused cleanup after losing a takeover still waits for the new holder', async () => {
    const shape = await aLock()
    const replacement = heldByAnother(shape)
    const claim = `${lock()}.after.${'a'.repeat(16)}`
    writeFileSync(lock(), leftBehind(shape))
    const link = fs.linkSync
    const remove = fs.rmSync
    let refused = false
    let worked = false
    fs.linkSync = ((from: string, to: string) => {
      link(from, to)
      // A contender replaced the old lock and cleared its claim just before this one
      // claimed that old lock. This claim no longer permits replacing the main lock.
      if (to === claim) writeFileSync(lock(), replacement)
    }) as typeof fs.linkSync
    fs.rmSync = ((file: string, opts: Parameters<typeof rmSync>[1]) => {
      if (file === claim) {
        refused = true
        throw Object.assign(new Error('Windows is still closing the stale claim'), { code: 'EPERM' })
      }
      return remove(file, opts)
    }) as typeof fs.rmSync
    syncBuiltinESMExports()
    try {
      await expect(
        alone(async () => {
          worked = true
        }, 0),
      ).rejects.toMatchObject({ code: 'busy' })
      expect([refused, worked, readFileSync(lock(), 'utf8'), existsSync(claim)]).toEqual([true, false, replacement, true])
    } finally {
      fs.linkSync = link
      fs.rmSync = remove
      syncBuiltinESMExports()
    }
    // The failed cleanup is harmless once the new holder leaves. The next holder removes it.
    rmSync(lock())
    await alone(async () => {
      worked = true
    })
    expect([worked, beside()]).toEqual([true, []])
  })

  test('one whose holder lives is that holder’s for as long as it takes: whoever waits for it gives up after the time it was given and says so, and the lock is as it was', async () => {
    const theirs = heldByAnother(await aLock())
    writeFileSync(lock(), theirs)
    // Held since long ago: how long a lock has been there says nothing of whether its holder is gone
    const longAgo = new Date(Date.now() - 3_600_000)
    utimesSync(lock(), longAgo, longAgo)
    let worked = false
    const refused = await alone(async () => {
      worked = true
    }, 700).then(
      () => undefined,
      (err: { code?: string; message?: string; hint?: string }) => ({ code: err.code, message: err.message, hint: err.hint }),
    )
    expect(refused).toEqual({
      code: 'busy',
      message: 'Another `it` is still changing It’s add-ons in the agent apps on this machine.',
      hint: 'Run this again when it has finished.',
    })
    expect([worked, readFileSync(lock(), 'utf8')]).toEqual([false, theirs])
    // Its holder lets it go, and the next to come has it
    rmSync(lock())
    await alone(async () => {
      worked = true
    }, 700)
    expect(worked).toBe(true)
  })

  test('while one program is in the middle of taking over a lock that was left behind, two more that come for it both wait, and the three have it one after another', async () => {
    const shape = await aLock()
    // A lock that was left, and a first program that has said, in the one way only one can, that it is the one to replace it
    const left = leftBehind(shape)
    const taking = heldByAnother(shape, 'c'.repeat(16))
    writeFileSync(lock(), left)
    writeFileSync(`${lock()}.after.${'a'.repeat(16)}`, taking)
    // Every try at making the lock, which is the one step by which it can be had
    let tries = 0
    const real = fs.linkSync
    fs.linkSync = ((from: string, to: string) => {
      if (to === lock()) tries++
      return real(from, to)
    }) as typeof fs.linkSync
    syncBuiltinESMExports()
    /** Waits until the lock has been tried for so many times more, by the two that wait for it. */
    const triedAgain = async (times: number) => {
      const from = tries
      await vi.waitFor(() => expect(tries - from).toBeGreaterThanOrEqual(times), { timeout: 20_000, interval: 20 })
    }
    try {
      const { seen, work, letGo } = atWork()
      const second = alone(work, 60_000)
      const third = alone(work, 60_000)
      // Each of the two comes for it again and again meanwhile, and neither has it
      await triedAgain(6)
      expect([seen.inside, readFileSync(lock(), 'utf8')]).toEqual([0, left])
      // The first puts its own lock in the place of the one that was left, and has it
      writeFileSync(`${lock()}.first`, taking)
      renameSync(`${lock()}.first`, lock())
      rmSync(`${lock()}.after.${'a'.repeat(16)}`)
      await triedAgain(6)
      expect([seen.inside, readFileSync(lock(), 'utf8')]).toEqual([0, taking])
      // And lets it go when its work is done: the other two have it, one and then the other
      rmSync(lock())
      await vi.waitFor(() => expect(letGo.length).toBe(1), { timeout: 20_000 })
      // The one that has not got it goes on trying, and still has not
      await triedAgain(3)
      expect([seen.inside, letGo.length]).toEqual([1, 1])
      letGo[0]!()
      await vi.waitFor(() => expect(letGo.length).toBe(2), { timeout: 20_000 })
      expect(seen.inside).toBe(1)
      letGo[1]!()
      await Promise.all([second, third])
      expect([seen.most, seen.done, beside()]).toEqual([1, 2, []])
    } finally {
      fs.linkSync = real
      syncBuiltinESMExports()
    }
  }, 120_000)

  test(
    'three programs that come at the same moment for a lock that was left behind have it one after another, and never two of them at once',
    async () => {
      const shape = await aLock()
      const scratch = mkdtempSync(path.join(os.tmpdir(), 'it-three-'))
      const script = path.join(scratch, 'contender.mjs')
      // What each of the three runs: it says that it is ready, waits for the word to go, and does its work under the lock
      await build({
        stdin: {
          contents: `
          import fs from 'node:fs'
          import { alone } from ${JSON.stringify(path.join(__dirname, 'src/setup'))}
          const [tally, go] = process.argv.slice(2)
          process.stdout.write('ready\\n')
          while (!fs.existsSync(go)) await new Promise((r) => setTimeout(r, 2))
          await alone(async () => {
            fs.appendFileSync(tally, 'in ' + process.pid + '\\n')
            await new Promise((r) => setTimeout(r, 40))
            fs.appendFileSync(tally, 'out ' + process.pid + '\\n')
          })
        `,
          resolveDir: __dirname,
          loader: 'ts',
        },
        bundle: true,
        platform: 'node',
        format: 'esm',
        target: 'node22',
        outfile: script,
        banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
        loader: { '.md': 'text', '.txt': 'text' },
        logLevel: 'silent',
      })
      // On Windows the three are given everything this test has: PowerShell, which is what says
      // there when a lock's holder was started, does not start in good time with less. And each
      // look at a holder starts it, so a round that takes moments elsewhere takes a while there.
      const ofTheSystem = process.platform === 'win32' ? process.env : {}
      const slow = process.platform === 'win32'
      // Every program this test starts, and what would end those of a round that are late
      const started: { child: ReturnType<typeof spawn>; ended: Promise<number | null> }[] = []
      let late: ReturnType<typeof setTimeout> | undefined
      try {
        for (let round = 0; round < 5; round++) {
          const [tally, go] = [path.join(scratch, `tally-${round}`), path.join(scratch, `go-${round}`)]
          writeFileSync(lock(), leftBehind(shape))
          const contenders = Array.from({ length: 3 }, () => {
            const child = spawn(process.execPath, [script, tally, go], {
              env: { ...ofTheSystem, PATH: process.env.PATH, IT_HOME: process.env.IT_HOME },
              stdio: ['ignore', 'pipe', 'pipe'],
            })
            let said = ''
            child.stdout.on('data', (piece: Buffer) => (said += piece))
            child.stderr.on('data', (piece: Buffer) => (said += piece))
            const contender = {
              child,
              ready: () => said.includes('ready'),
              said: () => said,
              ended: new Promise<number | null>((resolve) => {
                // Ended, with all it said read: what it said is looked at next
                child.once('close', (code) => resolve(code))
                // One that could not be started has ended too, and why is kept with what it said
                child.once('error', (err) => {
                  said += String(err)
                  resolve(null)
                })
              }),
            }
            started.push(contender)
            return contender
          })
          // All three are there before any of them comes for the lock. One that is not is shown with what it said in place of being ready
          await vi.waitFor(() => expect(contenders.map((c) => c.ready() || c.said())).toEqual([true, true, true]), { timeout: 30_000 })
          writeFileSync(go, '')
          // One that has not ended in a minute never will, or in three on Windows: said with what there is to go by, where the test's own time running out says nothing
          late = setTimeout(
            () => {
              for (const c of contenders) c.child.kill()
            },
            slow ? 180_000 : 60_000,
          )
          const endedAs = await Promise.all(contenders.map((c) => c.ended))
          clearTimeout(late)
          if (endedAs.includes(null))
            throw new Error(
              `round ${round}: not all three had ended in time. They said: ${JSON.stringify(contenders.map((c) => c.said()))}. The tally: ${JSON.stringify(existsSync(tally) ? readFileSync(tally, 'utf8') : null)}. Beside the lock: ${JSON.stringify(beside())}`,
            )
          expect([round, endedAs, contenders.map((c) => c.said().replace('ready\n', ''))]).toEqual([round, [0, 0, 0], ['', '', '']])
          // Each came in and went out again before the next came in
          const lines = readFileSync(tally, 'utf8').trim().split('\n')
          const pids = contenders.map((c) => String(c.child.pid)).sort()
          expect([
            round,
            lines.length,
            lines
              .filter((line) => line.startsWith('in '))
              .map((line) => line.slice(3))
              .sort(),
          ]).toEqual([round, 6, pids])
          for (let n = 0; n < lines.length; n += 2) expect([round, lines[n + 1]]).toEqual([round, lines[n]!.replace(/^in /, 'out ')])
          expect([round, beside()]).toEqual([round, []])
        }
      } finally {
        // A round that failed before its three had ended leaves them waiting for a word that
        // never comes, in a folder that is about to go. Whatever is still running is ended, and
        // is seen to have ended, before the folder is taken away
        clearTimeout(late)
        for (const { child } of started) if (child.exitCode === null && child.signalCode === null) child.kill()
        await Promise.all(started.map((c) => c.ended))
        rmSync(scratch, { recursive: true, force: true })
      }
    },
    process.platform === 'win32' ? 900_000 : 120_000,
  )

  test('many that want it at the same moment each have it by themselves, one after another', async () => {
    let inside = 0
    let most = 0
    const order: number[] = []
    await Promise.all(
      Array.from({ length: 6 }, (_, n) =>
        alone(async () => {
          most = Math.max(most, ++inside)
          await pause(20)
          order.push(n)
          inside--
        }),
      ),
    )
    expect([most, order.length, existsSync(lock())]).toEqual([1, 6, false])
  }, 30_000)
})

describe('what the connector writes down about installing and removing', () => {
  test('names no folder and no file, whatever was kept aside, left behind or belongs to another It folder', async () => {
    vi.stubEnv('IT_HARNESSES', 'opencode,claude-code')
    const folder = folderOf('opencode')
    const plugin = path.join(folder, 'plugins/it-bridge.js')
    put(plugin, 'the person’s own')
    const { said, say } = lines()
    await reconcile(['opencode'], say, true)
    writeFileSync(plugin, 'changed by the person')
    await reconcile([], say, true)
    expect(said).toEqual([
      'connecting OpenCode',
      'OpenCode: one file that It had not put there, or that had been changed since, was kept beside the add-on under another name',
      'disconnecting OpenCode',
      'OpenCode: the file that OpenCode loads the add-on from had been changed since It put it there, so the add-on was left in OpenCode as it is',
    ])
    // The person moves the changed file away, and the add-on is then seen to be gone
    rmSync(plugin)
    await reconcile([], say, true)
    expect(existsSync(stampFile('opencode'))).toBe(false)
    // Another It folder's add-on, met while connecting and while disconnecting
    const first = useHome('it-first')
    await connect('claude-code', () => {})
    useHome('it')
    said.length = 0
    await reconcile(['claude-code'], say, true)
    put(stampFile('claude-code'), JSON.stringify({ installs: [{ version: 'some-version', at: 1 }] }))
    await reconcile([], say, true)
    expect(said).toEqual([
      'Claude Code: its add-on belongs to another It folder, and was left as it is',
      'disconnecting Claude Code',
      'Claude Code: the add-on in it now belongs to another It folder, and was left as it is',
    ])
    // A managed plugin whose original record is gone is left untouched.
    rmSync(path.join(first, 'addons/claude-code.json'))
    said.length = 0
    await reconcile(['claude-code'], say, true)
    expect(said).toEqual(['Claude Code: its add-on could not be looked at or installed'])
    for (const line of said) expect(line).not.toContain(tmp)
  })

  test('a damaged installation record is reported without its filename in the service log', async () => {
    put(stampFile('opencode'), 'not a record')
    const { said, say } = lines()
    expect(await disconnect('opencode', say, {}, true)).toBe(false)
    expect(said).toEqual(['OpenCode: its installation record could not be read, so the add-on and record were kept'])
  })

  test('says what went wrong as one of the system’s own codes or the word "error", and never in an error’s own name, code or words', async () => {
    vi.stubEnv('IT_HARNESSES', 'opencode')
    const failsWith = (code: string) =>
      fake.execFile.mockImplementation(() => {
        throw Object.assign(new Error('could not start /home/PRIVATE PERSON/bin/opencode'), { name: 'PRIVATE NAME', code })
      })
    const { said, say } = lines()
    failsWith('PRIVATE CODE')
    await reconcile(['opencode'], say, true)
    failsWith('EACCES')
    await reconcile(['opencode'], say, true)
    expect(said).toEqual(['OpenCode: error', 'OpenCode: EACCES'])
    // At a terminal the person is shown the error's own words
    await reconcile(['opencode'], say)
    expect(said[2]).toBe('OpenCode: could not start /home/PRIVATE PERSON/bin/opencode')
  })
})

describe('what a person is told about an app', () => {
  test('setup follows a changed protocol minimum for the queue', async () => {
    vi.doMock('@it/protocol', async () => ({
      ...(await vi.importActual<typeof import('@it/protocol')>('@it/protocol')),
      CODEX_MIN_VERSION: '0.161.0',
    }))
    vi.resetModules()
    try {
      const changed = await import('./src/setup')
      expect((await changed.detectAll()).find((h) => h.id === 'codex')).toMatchObject({
        version: '0.160.0',
        addon: 'too_old',
        detail: 'It needs Codex 0.161.0 or newer, and this one is 0.160.0. Update Codex, then run `it setup` again.',
      })
      VERSIONS.codex = 'codex-cli 0.161.0'
      expect((await changed.detectAll()).find((h) => h.id === 'codex')).toMatchObject({ version: '0.161.0', addon: 'not_connected' })
    } finally {
      VERSIONS.codex = 'codex-cli 0.160.0'
      vi.doUnmock('@it/protocol')
      vi.resetModules()
    }
  })

  test('that is too old says which version is needed, which was found, and what to do', async () => {
    VERSIONS.claude = '2.1.100 (Claude Code)'
    try {
      expect(await statusOf('claude-code')).toEqual({
        id: 'claude-code',
        version: '2.1.100',
        addon: 'too_old',
        detail: 'It needs Claude Code 2.1.287 or newer, and this one is 2.1.100. Update Claude Code, then run `it setup` again.',
      })
    } finally {
      VERSIONS.claude = '2.1.287 (Claude Code)'
    }
  })

  test('whose add-on they switched off inside it says so, and is not switched on again for them', async () => {
    await connect('hermes', () => {})
    standIn('hermes', ['plugins', 'disable', 'it-bridge'], process.env)
    const status = await connect('hermes', () => {})
    expect(status).toMatchObject({
      addon: 'disabled',
      detail:
        'It’s add-on is turned off in Hermes Agent, so nothing done on a page reaches Hermes Agent by itself. Turn it back on under Machines on the site, or by running `it setup` on this machine.',
    })
    expect(commands('hermes').filter((said) => said === 'plugins enable it-bridge').length).toBe(1)
  })

  test('after connecting Hermes says only what the Hermes that was found can do', async () => {
    // The released Hermes takes a plugin's message in the plain terminal and nowhere else: nothing is said of a setting that would change nothing
    await detectAll()
    expect(AFTER.hermes).toBe(afterHermes('0.21.5'))
    // What everyone has to do comes first and on a line of its own
    expect(afterHermes('0.21.5').split('\n')).toEqual([
      'If Hermes is open, restart it. What you do on a page then arrives by itself in the plain `hermes` terminal.',
      'In this Hermes (0.21.5) that is the only place it does: in its TUI, its desktop app and its messaging gateway it waits on the page until the agent runs `it wait`.',
      // The terminal tells the add-on nothing when a saved conversation is resumed in it
      'A saved conversation you resume in the terminal starts listening once you send a message in it.',
    ])
    expect(afterHermes('0.21.5')).not.toContain('allow_gateway_injection')
    expect(afterHermes('0.20.1')).not.toContain('allow_gateway_injection')
    // A later one may take it in the TUI and the desktop app, once allowed: the setting is named, and so is what happens where this Hermes does not take it
    VERSIONS.hermes = 'Hermes Agent v0.22.0'
    try {
      await detectAll()
      expect(AFTER.hermes).toBe(afterHermes('0.22.0'))
      // The command stands on a line of its own, so that no terminal breaks it in the middle of a word
      expect(AFTER.hermes!.split('\n')).toContain('    hermes config set plugins.entries.it-bridge.allow_gateway_injection true')
      expect(AFTER.hermes).toContain('If this Hermes (0.22.0) does not take that setting, what you do waits on the page until the agent runs `it wait`')
      expect(AFTER.hermes!.split('\n')).toContain('A saved conversation you resume in the terminal starts listening once you send a message in it.')
    } finally {
      VERSIONS.hermes = 'Hermes Agent v0.21.5'
    }
  })

  test('for a Hermes that takes the setting, the command is given for the plain terminal as well, which in 0.23.1 needs it too', () => {
    for (const version of ['0.22.0', '0.23.1', '0.24.0']) {
      const said = afterHermes(version)
      // Given to everyone who uses Hermes, and not as something for the TUI alone
      expect(said.split('\n')[0]).toBe(
        'If Hermes is open, restart it, and run this once, which lets It put what you do on a page into a Hermes conversation, in the plain `hermes` terminal as well as the TUI and the desktop app:',
      )
      expect(said).not.toMatch(/For the Hermes TUI or desktop app/)
      expect(said).not.toContain('then arrives by itself in the plain')
    }
    // Where the turn a click starts was seen not to show in the plain terminal, the person is told
    expect(afterHermes('0.23.1')).toContain('shows in the TUI and not in the plain terminal')
    expect(afterHermes('0.22.0')).not.toContain('shows in the TUI and not in the plain terminal')
  })

  test('from Hermes 0.23.1, where a conversation listens as soon as it is opened, nobody is told to send a message in a saved one', () => {
    // Hermes 0.23.1 tells a plugin when a conversation is opened, new or saved, and the add-on listens from then
    for (const version of ['0.23.1', '0.23.2', '0.24.0']) {
      expect(afterHermes(version)).not.toMatch(/saved conversation/)
      expect(afterHermes(version).split('\n')).toEqual([
        'If Hermes is open, restart it, and run this once, which lets It put what you do on a page into a Hermes conversation, in the plain `hermes` terminal as well as the TUI and the desktop app:',
        '    hermes config set plugins.entries.it-bridge.allow_gateway_injection true',
        'In this Hermes the turn a click starts shows in the TUI and not in the plain terminal, though the agent there has it and answers on the page.',
        `If this Hermes (${version}) does not take that setting, what you do waits on the page until the agent runs \`it wait\`, as it does in the messaging gateway.`,
      ])
    }
    // From 0.22.3 to 0.23.0 Hermes's gateway holds the TUI's conversations and says nothing when one is opened again
    for (const version of ['0.22.3', '0.22.7', '0.23.0'])
      expect(afterHermes(version).split('\n')).toContain('A saved conversation you open again starts listening once you send a message in it.')
    // Before that the TUI says when a conversation is opened, and only the plain terminal does not
    for (const version of ['0.21.6', '0.22.0', '0.22.2']) {
      expect(afterHermes(version).split('\n')).toContain('A saved conversation you resume in the terminal starts listening once you send a message in it.')
      expect(afterHermes(version)).not.toContain('you open again')
    }
  })

  test('after connecting OpenCode says that a saved conversation listens once a message is sent in it', () => {
    // No event an OpenCode plugin is given says which saved conversation is open
    expect(AFTER.opencode!.split('\n')).toEqual([
      'If OpenCode is open, restart it: it reads its plugins when it starts.',
      'A saved conversation you open in OpenCode starts listening once you send a message in it.',
    ])
  })
})

describe('on Windows', () => {
  const platform = process.platform
  afterEach(() => Object.defineProperty(process, 'platform', { value: platform }))

  test('background reconciliation leaves a busy file for another attempt without waiting on the connector', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    await connect('opencode', () => {})
    const plugin = path.join(folderOf('opencode'), 'plugins/it-bridge.js')
    const installed = read(plugin)
    const rename = fs.renameSync
    const wait = vi.spyOn(Atomics, 'wait')
    fs.renameSync = (from, to) => {
      if (from === plugin) throw Object.assign(new Error('scanner has the file open'), { code: 'EBUSY' })
      return rename(from, to)
    }
    syncBuiltinESMExports()
    const { said, say } = lines()
    try {
      await reconcile([], say, true)
    } finally {
      fs.renameSync = rename
      syncBuiltinESMExports()
    }
    expect(wait).not.toHaveBeenCalled()
    expect(read(plugin)).toBe(installed)
    expect(existsSync(stampFile('opencode'))).toBe(true)
    expect(said.join('\n')).toContain('the note of the add-on is kept')
    await reconcile([], say, true)
    expect(existsSync(plugin)).toBe(false)
    expect(existsSync(`${plugin}.it-recovery`)).toBe(false)
    expect(existsSync(stampFile('opencode'))).toBe(false)
  })

  test.each(['EPERM', 'EACCES', 'EBUSY'])('retries %s when removing a hard-link probe before setting aside a user file', async (code) => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    const folder = folderOf('opencode')
    const plugin = path.join(folder, 'plugins/it-bridge.js')
    put(plugin, 'a personal plugin')
    const original = { rmSync: fs.rmSync, unlinkSync: fs.unlinkSync }
    let attempts = 0
    const busy = (name: fs.PathLike) => {
      if (String(name).startsWith(`${plugin}.`) && String(name).endsWith('.part.link-check') && ++attempts === 1)
        throw Object.assign(new Error('probe is busy'), { code })
    }
    fs.rmSync = (name, options) => {
      busy(name)
      original.rmSync(name, options)
    }
    fs.unlinkSync = (name) => {
      busy(name)
      original.unlinkSync(name)
    }
    syncBuiltinESMExports()
    try {
      expect((await connect('opencode', () => {})).addon).toBe('connected')
    } finally {
      Object.assign(fs, original)
      syncBuiltinESMExports()
    }
    expect(attempts).toBe(2)
    expect(read(`${plugin}.set-aside-by-it`)).toBe('a personal plugin')
    expect(under(folder).some((file) => file.endsWith('.part') || file.endsWith('.link-check'))).toBe(false)
    expect(noted('opencode').installs[0]!.files!.map((file) => file.path)).toContain(plugin)
    expect(await disconnect('opencode', () => {})).toBe(true)
    expect(read(`${plugin}.set-aside-by-it`)).toBe('a personal plugin')
  })

  test('a hook’s command is written without quotes when the launcher’s address needs none, so that cmd and PowerShell both run it', () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    const command = (dir: string) =>
      (JSON.parse(read(path.join(dir, 'plugins/it-bridge/hooks/hooks.json'))) as { hooks: Record<string, { hooks: { command: string }[] }[]> }).hooks.Stop![0]!
        .hooks[0]!.command
    if (!/^[A-Za-z0-9_:.~\\/-]+$/.test(shim())) return
    expect(command(unpack('codex'))).toBe(`${shim()} hook codex`)
  })

  // What It wrote before it wrote a short name, word for word: what it writes still for every
  // address that this wrote without quotes, and on every other system for every address. Codex
  // ties its approval of the hooks to their text, so a change there would have everyone approve
  // them again.
  const before = (id: Harness, it: string, windows: boolean) => {
    const plain = windows ? /^[A-Za-z0-9_:.~\\/-]+$/ : /^[A-Za-z0-9_@%+=:,./-]+$/
    const quoted = plain.test(it) ? it : windows ? `"${it}"` : `'${it.replace(/'/g, `'\\''`)}'`
    return `${quoted} hook ${id}`
  }
  const unasked = () => {
    throw new Error('the short name was looked up')
  }
  const PLAIN_WINDOWS = [
    'C:\\Users\\aarya\\.it\\bin\\it.exe',
    'C:\\Users\\john.doe\\.it\\bin\\it.exe',
    'D:\\it-home\\bin\\it-here.cmd',
    'C:/Users/a_b/.it/bin/it.cmd',
    'C:\\Users\\RUNNER~1\\.it\\bin\\it.exe',
  ]
  const UNUSUAL = [
    'C:\\Users\\Ana Lee\\.it\\bin\\it.exe',
    'C:\\Users\\José\\.it\\bin\\it.exe',
    'C:\\Users\\R&D (dev)\\.it\\bin\\it.exe',
    "C:\\Users\\O'Brien\\.it\\bin\\it.exe",
    '/home/Ana Lee/.it/bin/it',
    "/Users/o'brien/.it/bin/it",
    '/home/a$b/.it/bin/it',
  ]

  test.each(HARNESSES.flatMap((id) => PLAIN_WINDOWS.map((it) => ({ id, it }))))(
    'a launcher whose address needs no quotes on Windows is written as before, byte for byte, with no short name looked up ($id, $it)',
    ({ id, it }) => {
      Object.defineProperty(process, 'platform', { value: 'win32' })
      expect(addonHookCommand(id, it, unasked)).toBe(before(id, it, true))
      expect(addonHookCommand(id, it, unasked)).toBe(`${it} hook ${id}`)
    },
  )

  test.each(HARNESSES.flatMap((id) => [...PLAIN_WINDOWS, ...UNUSUAL, '/home/aarya/.it/bin/it'].map((it) => ({ id, it }))))(
    'on Linux and macOS every launcher is written as before, byte for byte ($id, $it)',
    ({ id, it }) => {
      for (const system of ['linux', 'darwin']) {
        Object.defineProperty(process, 'platform', { value: system })
        expect(addonHookCommand(id, it, unasked)).toBe(before(id, it, false))
      }
    },
  )

  test('every add-on is unpacked as before for an It folder whose address needs no quotes: only Codex’s hooks name the launcher, as they did', () => {
    for (const system of ['win32', 'linux']) {
      Object.defineProperty(process, 'platform', { value: system })
      const it = shim()
      if (system === 'win32' && !/^[A-Za-z0-9_:.~\\/-]+$/.test(it)) continue
      for (const id of Object.keys(ADDONS) as Harness[]) {
        const dir = unpack(id)
        for (const [rel, text] of Object.entries(ADDONS[id]!.files)) {
          if (!rel.endsWith('hooks.json')) continue
          // As It wrote it before: the template, with each `it hook <id>` put in as JSON
          expect(read(path.join(dir, ...rel.split('/')))).toBe(
            text.replaceAll(JSON.stringify(`it hook ${id}`), JSON.stringify(before(id, it, system === 'win32'))),
          )
        }
      }
    }
  })

  test.each([
    {
      it: 'C:\\Users\\Ana Lee\\.it\\bin\\it.exe',
      short: 'C:\\Users\\ANALEE~1\\IT4752~1\\bin\\it.exe',
      said: 'C:\\Users\\ANALEE~1\\IT4752~1\\bin\\it.exe hook codex',
    },
    {
      it: 'C:\\Users\\Ana Lee\\.it\\bin\\it-here.cmd',
      short: 'C:\\Users\\ANALEE~1\\IT4752~1\\bin\\it-here.cmd',
      said: 'C:\\Users\\ANALEE~1\\IT4752~1\\bin\\it-here.cmd hook codex',
    },
    { it: 'C:\\Users\\José\\.it\\bin\\it.exe', short: 'C:\\Users\\JOS~1\\IT4752~1\\bin\\it.exe', said: 'C:\\Users\\JOS~1\\IT4752~1\\bin\\it.exe hook codex' },
    {
      it: 'C:\\Users\\José Luis\\.it\\bin\\it.exe',
      short: 'C:\\Users\\JOSLUI~1\\IT4752~1\\bin\\it.exe',
      said: 'C:\\Users\\JOSLUI~1\\IT4752~1\\bin\\it.exe hook codex',
    },
    // A short name keeps an ampersand and parentheses, which each shell reads as its own
    {
      it: 'C:\\Users\\R&D (dev)\\.it\\bin\\it.exe',
      short: 'C:\\Users\\R&D(DE~1\\IT4752~1\\bin\\it.exe',
      said: '"C:\\Users\\R&D (dev)\\.it\\bin\\it.exe" hook codex',
    },
    // A name that is a short name already has no other
    {
      it: "C:\\Users\\O'Brien\\.it\\bin\\it.exe",
      short: "C:\\Users\\O'Brien\\IT4752~1\\bin\\it.exe",
      said: '"C:\\Users\\O\'Brien\\.it\\bin\\it.exe" hook codex',
    },
    // A drive with short names turned off
    { it: 'C:\\Users\\Ana Lee\\.it\\bin\\it.exe', short: null, said: '"C:\\Users\\Ana Lee\\.it\\bin\\it.exe" hook codex' },
  ])('on Windows a launcher whose address needs quotes is written as its short name where that needs none ($it → $short)', ({ it, short, said }) => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    const asked: string[] = []
    expect(
      addonHookCommand('codex', it, (file) => {
        asked.push(file)
        return short
      }),
    ).toBe(said)
    expect(asked).toEqual([it])
    // And where none is had, Codex is said not to be able to run the hooks
    const hooks = JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: said }] }] } })
    expect(hookUnrunnable(hooks, true) !== undefined).toBe(said.startsWith('"'))
    expect(hookUnrunnable(hooks, false)).toBeUndefined()
  })

  test('Codex is not called connected where the hooks it has would not run, and is again once they would', async () => {
    await connect('codex', () => {})
    Object.defineProperty(process, 'platform', { value: 'win32' })
    // Codex's own copy of the plugin, which is what it runs
    const copy = path.join(person, '.codex', 'plugins', 'cache', 'it', 'it-bridge', '0.1.0', 'hooks', 'hooks.json')
    const hooks = (command: string) => JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command }] }] } })
    put(copy, hooks('"C:\\Users\\Ana Lee\\.it\\bin\\it.exe" hook codex'))
    const status = await connect('codex', () => {})
    expect(status.addon).toBe('error')
    expect(status.detail).toMatch(/^Codex cannot run It’s hooks/)
    put(copy, hooks('C:\\Users\\ANALEE~1\\IT4752~1\\bin\\it.exe hook codex'))
    expect((await connect('codex', () => {})).addon).not.toBe('error')
  })

  test.skipIf(platform === 'win32')(
    'Codex is not given hooks that PowerShell would read as more than a path, where a quote in the folder’s name would end the path’s quotes',
    async () => {
      // Taken on Windows to have no short name: a drive with short names turned off
      useHome('it ” ; Write-Output x ; #')
      Object.defineProperty(process, 'platform', { value: 'win32' })
      ran = []
      const status = await connect('codex', () => {})
      expect(status.addon).toBe('error')
      expect(status.detail).toMatch(/cannot be passed safely to a command on Windows/)
      expect(commands('codex').filter((said) => /add|install/.test(said))).toEqual([])
    },
  )

  test('nor are such hooks given to Codex by turning the add-on back on', async () => {
    // Put in on a system where the name does not matter, and then turned off in Codex
    useHome('it ” ; Write-Output x ; #')
    Object.defineProperty(process, 'platform', { value: 'linux' })
    await connect('codex', () => {})
    kept.codex!.get(folderOf('codex'))!.on = false
    Object.defineProperty(process, 'platform', { value: 'win32' })
    const hooks = path.join(process.env.IT_HOME!, 'addons', 'codex', 'plugins', 'it-bridge', 'hooks', 'hooks.json')
    put(
      hooks,
      read(hooks).replace(/"command": "[^"]*"/g, () => `"command": ${JSON.stringify(`"${process.env.IT_HOME}\\bin\\it.cmd" hook codex`)}`),
    )
    ran = []
    const status = await connect(
      'codex',
      () => {},
      false,
      () => {},
      true,
    )
    expect(status.addon).toBe('disabled')
    expect(status.detail).toMatch(/cannot be passed safely to a command on Windows/)
    expect(commands('codex').filter((said) => said.startsWith('plugin add'))).toEqual([])
  })

  test.skipIf(platform !== 'win32')(
    'on Windows hooks in quotes that an It from before wrote are written again by setup and by refresh, once, where a short name serves',
    async () => {
      useHome(path.join('Ana Lee', '.it'))
      await connect('codex', () => {})
      const written = path.join(process.env.IT_HOME!, 'addons', 'codex', 'plugins', 'it-bridge', 'hooks', 'hooks.json')
      const now = read(written)
      if (!/"command": "[^"\\]/.test(now)) return // this drive gives no short names
      const it = shim()
      const old = now.replaceAll(JSON.stringify(`${shortPath(it)} hook codex`), JSON.stringify(`"${it}" hook codex`))
      expect(old).not.toBe(now)
      // Codex's own copy, as an It from before had it put there
      const copy = path.join(person, '.codex', 'plugins', 'cache', 'it', 'it-bridge', '0.1.0', 'hooks', 'hooks.json')
      for (const [via, again] of [
        ['refresh', () => refresh(() => {})],
        ['setup', () => connect('codex', () => {})],
      ] as const) {
        put(written, old)
        put(copy, old)
        ran = []
        await again()
        expect(read(written), via).toBe(now)
        expect(
          commands('codex').filter((said) => said === 'plugin add it-bridge@it'),
          via,
        ).toHaveLength(1)
        // Codex copies the plugin anew as it adds it
        put(copy, read(written))
        ran = []
        expect((await connect('codex', () => {})).addon, via).not.toBe('error')
        expect(
          commands('codex').filter((said) => said === 'plugin add it-bridge@it'),
          via,
        ).toHaveLength(0)
      }
    },
    120_000,
  )

  // On Windows itself: a launcher in a folder whose name has a space, run as Codex runs a hook,
  // in PowerShell given the command as one argument, and in cmd.exe given it in quotes as is
  test.skipIf(platform !== 'win32')(
    'on Windows a hook for a launcher in a folder with a space in its name runs in PowerShell and in cmd, as Codex runs it',
    () => {
      const folder = path.join(tmp, 'Ana Lee', '.it', 'bin')
      mkdirSync(folder, { recursive: true })
      const launcher = path.join(folder, 'it-here.cmd')
      const mark = path.join(tmp, 'ran.txt')
      writeFileSync(launcher, `@echo off\r\necho %*> "${mark}"\r\n`)
      const command = addonHookCommand('codex', launcher)
      const short = shortPath(launcher)
      if (short === null) {
        // Only where this drive gives the folder no short name, as Windows itself says, asked another way
        const asked = spawnSync(
          path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
          ['-NoProfile', '-Command', '(New-Object -ComObject Scripting.FileSystemObject).GetFolder($env:IT_FOLDER).ShortPath'],
          { env: { ...process.env, IT_FOLDER: path.dirname(path.dirname(folder)) }, encoding: 'utf8' },
        )
        expect(asked.status).toBe(0)
        expect(asked.stdout.trim()).toMatch(/ /)
        // Then the command is in quotes, and Codex is said not to run it
        expect(command).toBe(`"${launcher}" hook codex`)
        expect(hookUnrunnable(JSON.stringify({ hooks: { Stop: [{ hooks: [{ command }] }] } }))).toBeDefined()
        return
      }
      expect(command).toBe(`${short} hook codex`)
      expect(command).toMatch(/^[A-Za-z0-9_:.~\\/-]+ hook codex$/)
      const system = process.env.SystemRoot ?? 'C:\\Windows'
      const shells = {
        powershell: (line: string) => spawnSync(path.join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-Command', line]),
        cmd: (line: string) => spawnSync(path.join(system, 'System32', 'cmd.exe'), [`/c "${line}"`], { windowsVerbatimArguments: true }),
      }
      for (const [shell, run] of Object.entries(shells)) {
        rmSync(mark, { force: true })
        expect(run(command).status, shell).toBe(0)
        expect(read(mark).trim(), shell).toBe('hook codex')
      }
      // What was written before: PowerShell takes the address in quotes for text, and runs nothing
      rmSync(mark, { force: true })
      expect(shells.powershell(`"${launcher}" hook codex`).status).not.toBe(0)
      expect(existsSync(mark)).toBe(false)
    },
    60_000,
  )

  test.each([
    { id: 'claude-code' as const, bin: 'claude' },
    { id: 'codex' as const, bin: 'codex' },
  ])('an add-on that cannot be installed, because a folder’s name cannot be passed to the app’s command, is not taken out first ($id)', async ({ id, bin }) => {
    // An It folder whose name holds a character that a command line on Windows cannot carry.
    // The add-on was put in on a system where that does not matter.
    useHome('R&D it')
    Object.defineProperty(process, 'platform', { value: 'linux' })
    await connect(id, () => {})
    const before = noted(id)
    writeFileSync(stampFile(id), JSON.stringify({ installs: [{ ...before.installs[0]!, version: 'another-version', at: 1 }] }))
    Object.defineProperty(process, 'platform', { value: 'win32' })
    ran = []
    const status = await connect(id, () => {})
    expect(status.addon).toBe('error')
    expect(status.detail).toMatch(/cannot be passed safely to a command on Windows, so the command was not run and nothing was changed\.$/)
    // Nothing was asked of the app but what it has, so what was installed is still there
    expect(commands(bin).filter((said) => /uninstall|remove|add|install/.test(said))).toEqual([])
    expect(kept[bin]!.get(folderOf(bin))!.on).toBe(true)
  })
})

describe('whether Codex, as it is set, lets `it` reach It', () => {
  // Each of these is as Codex 0.160 was seen to take it, in its own window
  test('as it comes its sandbox has no network, and the two lines of the older way alone do not give a plain folder one', () => {
    for (const config of [null, '', 'model = "gpt-6"\n[tui]\nnotifications = true\n']) expect(codexGivesNetwork(config)).toBe(false)
    expect(codexGivesNetwork('model = "gpt-6"\n\n[sandbox_workspace_write]\nnetwork_access = true\n')).toBe(false)
    expect(codexGivesNetwork('sandbox_workspace_write.network_access = true\n')).toBe(false)
  })
  test('the older way with its mode said', () => {
    expect(codexGivesNetwork('sandbox_mode = "workspace-write"\n[sandbox_workspace_write]\nnetwork_access = true\n')).toBe(true)
    expect(codexGivesNetwork('sandbox_mode = "workspace-write"\nsandbox_workspace_write.network_access = true\n')).toBe(true)
    expect(codexGivesNetwork('sandbox_mode = "danger-full-access"\n')).toBe(true)
    expect(codexGivesNetwork('sandbox_mode = "workspace-write"\n')).toBe(false)
    expect(codexGivesNetwork('sandbox_mode = "workspace-write"\n[sandbox_workspace_write]\nnetwork_access = false # not yet\n')).toBe(false)
    expect(codexGivesNetwork('sandbox_mode = "workspace-write"\n[sandbox_workspace_write]\n# network_access = true\n')).toBe(false)
    expect(codexGivesNetwork('sandbox_mode = "read-only"\n[sandbox_workspace_write]\nnetwork_access = true\n')).toBe(false)
  })
  test('a profile that is chosen', () => {
    const chosen = 'default_permissions = "mine"\n'
    expect(codexGivesNetwork(`${chosen}[permissions.mine]\nextends = ":workspace"\n[permissions.mine.network]\nenabled = true\n`)).toBe(true)
    expect(codexGivesNetwork(`${chosen}[permissions.mine]\nextends = ":workspace"\nnetwork.enabled = true\n`)).toBe(true)
    expect(codexGivesNetwork(`${chosen}[permissions.mine]\nextends = ":workspace"\nnetwork = { enabled = true }\n`)).toBe(true)
    expect(codexGivesNetwork(`${chosen}[permissions."mine"]\nextends = "base"\n[permissions.base.network]\nenabled = true\n`)).toBe(true)
    expect(codexGivesNetwork('default_permissions = ":danger-full-access"\n')).toBe(true)
    // It wins over everything of the older way
    expect(codexGivesNetwork(`sandbox_mode = "read-only"\n${chosen}[permissions.mine.network]\nenabled = true\n`)).toBe(true)
    expect(codexGivesNetwork(`${chosen}[permissions.mine]\nextends = ":workspace"\n`)).toBe(false)
    expect(codexGivesNetwork(`${chosen}[permissions.mine]\nextends = ":workspace"\n[permissions.mine.network]\nenabled = false\n`)).toBe(false)
    expect(codexGivesNetwork('default_permissions = ":workspace"\n')).toBe(false)
    expect(codexGivesNetwork('default_permissions = ":read-only"\n')).toBe(false)
  })
  test('is not guessed where the settings are not followed', () => {
    // A profile that is not in the file, profiles with none chosen, the way of choosing that Codex no longer reads, a file that cannot be read
    expect(codexGivesNetwork('default_permissions = "mine"\n')).toBeUndefined()
    expect(codexGivesNetwork('[permissions.mine]\n')).toBeUndefined()
    expect(codexGivesNetwork('profile = "work"\n[profiles.work]\nsandbox_mode = "danger-full-access"\n')).toBeUndefined()
    expect(codexGivesNetwork('default_permissions = "a"\n[permissions.a]\nextends = "b"\n[permissions.b]\nextends = "a"\n')).toBeUndefined()
    expect(codexGivesNetwork(false)).toBeUndefined()
  })
  test('a rule that lets `it` out of the sandbox is found in any file of Codex’s rules, and only one that names `it` alone counts', () => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'it-codex-rules-'))
    try {
      expect(codexRuleLetsItOut(home)).toBe(false)
      mkdirSync(path.join(home, 'rules'))
      // What Codex writes itself when a person answers "don't ask again": the command and its first words, which cover nothing else
      writeFileSync(
        path.join(home, 'rules', 'default.rules'),
        'prefix_rule(pattern=["it", "status"], decision="allow")\nprefix_rule(pattern=["git"], decision="allow")\n',
      )
      expect(codexRuleLetsItOut(home)).toBe(false)
      expect(codexLetsItOut(null, codexRuleLetsItOut(home))).toBe(false)
      // A rule that forbids, and one that is a remark
      writeFileSync(
        path.join(home, 'rules', 'more.rules'),
        '# prefix_rule(pattern=["it"], decision="allow")\nprefix_rule(pattern=["it"], decision="forbidden")\n',
      )
      expect(codexRuleLetsItOut(home)).toBe(false)
      writeFileSync(path.join(home, 'rules', 'notes.txt'), `${CODEX_RULE}\n`)
      expect(codexRuleLetsItOut(home)).toBe(false)
      // The line a person is told to write, in the file they are told to write it in
      writeFileSync(path.join(home, 'rules', 'it.rules'), `${CODEX_RULE}\n`)
      // Codex takes the strictest rule a command matches, in whichever file, so the rule that forbids still wins
      expect(codexRuleLetsItOut(home)).toBe(false)
      writeFileSync(path.join(home, 'rules', 'more.rules'), '# prefix_rule(pattern=["it"], decision="allow")\n')
      expect(codexRuleLetsItOut(home)).toBe(true)
      // With it, nothing of the settings matters: `it` is let out whatever the sandbox is
      expect(codexLetsItOut(null, true)).toBe(true)
      expect(codexLetsItOut('sandbox_mode = "read-only"\n', true)).toBe(true)
      expect(codexLetsItOut(false, false)).toBeUndefined()
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
  test('on Windows, a sandbox that runs commands as accounts of its own is given the network to no end, since It’s folder is closed to them', () => {
    const elevated = 'sandbox_mode = "workspace-write"\n[sandbox_workspace_write]\nnetwork_access = true\n[windows]\nsandbox = "elevated"\n'
    expect(codexRunsApart(elevated, 'win32')).toBe(true)
    expect(codexLetsItOut(elevated, false, 'win32')).toBe(false)
    // A profile with the network, chosen, is the same
    const profile =
      'default_permissions = "mine"\n[permissions.mine]\nextends = ":workspace"\n[permissions.mine.network]\nenabled = true\n[windows]\nsandbox = "elevated"\n'
    expect(codexLetsItOut(profile, false, 'win32')).toBe(false)
    // The rule runs `it` as the person, and so does running with no sandbox at all
    expect(codexLetsItOut(elevated, true, 'win32')).toBe(true)
    expect(codexLetsItOut('sandbox_mode = "danger-full-access"\n[windows]\nsandbox = "elevated"\n', false, 'win32')).toBe(true)
    expect(codexLetsItOut('default_permissions = ":danger-full-access"\n[windows]\nsandbox = "elevated"\n', false, 'win32')).toBe(true)
    // Its other sandbox runs commands as the person, as the sandbox does elsewhere, and elsewhere there is no such setting
    const unelevated = elevated.replace('"elevated"', '"unelevated"')
    expect(codexRunsApart(unelevated, 'win32')).toBe(false)
    expect(codexLetsItOut(unelevated, false, 'win32')).toBe(true)
    expect(codexRunsApart(elevated, 'linux')).toBe(false)
    expect(codexLetsItOut(elevated, false, 'darwin')).toBe(true)
    // What says nothing of the network says the same as before
    expect(codexLetsItOut('[windows]\nsandbox = "elevated"\n', false, 'win32')).toBe(false)
    expect(codexLetsItOut(false, false, 'win32')).toBeUndefined()
  })
  // What Codex has in its own window with these settings, as issue #322 gives them: full access, and its elevated sandbox on Windows
  const fullInWindow = 'sandbox_mode = "danger-full-access"\n[windows]\nsandbox = "elevated"\n'
  const MODES = ['full-access', 'approve-for-me', 'ask', 'read-only'] as const
  test('a conversation that It reopens runs in the mode chosen for it, and not with the access Codex has in its own window', () => {
    expect(codexLetsItOut(fullInWindow, false, 'win32')).toBe(true)
    // Reopened in Full Access there is no sandbox either, and with the rule `it` is let out of any
    expect(codexReopenedLetsItOut('full-access', false, 'win32')).toBe(true)
    for (const mode of MODES) for (const platform of ['win32', 'linux', 'darwin'] as const) expect(codexReopenedLetsItOut(mode, true, platform)).toBe(true)
    // On Windows the sandbox of every other mode is not given It's folder, so without the rule `it` does not reach It
    for (const mode of ['approve-for-me', 'ask', 'read-only']) expect(codexReopenedLetsItOut(mode, false, 'win32')).toBe(false)
    // Elsewhere the sandbox for a workspace is given the network and It's folder, and the read-only one has no network anywhere
    for (const platform of ['linux', 'darwin'] as const) {
      expect(codexReopenedLetsItOut('approve-for-me', false, platform)).toBe(true)
      expect(codexReopenedLetsItOut('ask', false, platform)).toBe(true)
      expect(codexReopenedLetsItOut('read-only', false, platform)).toBe(false)
    }
    // A mode with a name this It does not know is run as the one that allows least
    expect(codexReopenedLetsItOut('something-newer', false, 'linux')).toBe(false)
  })
  test('that is what Auto-wake asks Codex for in each mode: `it` gets out with no sandbox, or with the network and It’s folder to write in', () => {
    for (const platform of ['win32', 'linux', 'darwin'] as const)
      for (const mode of MODES) {
        const run = carrying('codex', 'thread-1', 'what a page sent', { codex: ['codex'], itHome: path.join(tmp, 'it'), platform, wakeMode: mode })
        if (typeof run === 'string') throw new Error(run)
        const unsandboxed = run.argv.includes('sandbox_mode="danger-full-access"')
        const given =
          run.argv.includes('sandbox_mode="workspace-write"') &&
          run.argv.includes('sandbox_workspace_write.network_access=true') &&
          run.argv.some((word) => word.startsWith('sandbox_workspace_write.writable_roots='))
        expect([platform, mode, codexReopenedLetsItOut(mode, false, platform)]).toEqual([platform, mode, unsandboxed || given])
      }
  })
  test('where Auto-wake is on for Codex, a person is told that a reopened conversation would keep `it` out, though Codex in its window lets it through', () => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'it-codex-reopened-'))
    try {
      // Auto-wake is off for Codex, or the mode is Full Access: nothing is said, as before
      expect(codexShutSaid(undefined, fullInWindow, false, 'win32', home)).toBeNull()
      expect(codexShutSaid('full-access', fullInWindow, false, 'win32', home)).toBeNull()
      // Reopened in a mode with a sandbox, on Windows, with no rule: said, with the mode by its name, the rules and their file
      const ask = codexShutSaid('ask', fullInWindow, false, 'win32', home)
      expect(ask).toBe(`Codex: ${codexShutReopened('ask')}`)
      expect(ask).toContain('Auto-wake is on for Codex, and a conversation that It reopens runs in Ask for approval,')
      expect(ask).toContain('`it` is stopped there, with nobody to approve it')
      expect(ask).toContain(`\n    ${CODEX_RULE}\n`)
      expect(ask).toContain(CODEX_RULE_FILE)
      // A reopened conversation is a Codex that has just started, so nothing is said of starting Codex again
      expect(ask).not.toContain('restart Codex')
      const reviewed = codexShutSaid('approve-for-me', fullInWindow, false, 'win32', home)
      expect(reviewed).toContain('runs in Approve for me,')
      expect(reviewed).toContain('each `it` command there waits on Codex’s reviewer, which may refuse it')
      // Elsewhere only Read Only keeps it out, whatever the sandbox of Codex's own window has
      const withNetwork = 'sandbox_mode = "workspace-write"\n[sandbox_workspace_write]\nnetwork_access = true\n'
      expect(codexShutSaid('ask', withNetwork, false, 'linux', home)).toBeNull()
      expect(codexShutSaid('read-only', withNetwork, false, 'linux', home)).toContain('runs in Read Only,')
      // Where Codex as it is set keeps `it` out in its window too, that is what is said, since the same rule answers both
      expect(codexShutSaid('ask', null, false, 'win32', home)).toBe(`Codex: ${CODEX_SHUT}`)
      // With the rule, nothing of the mode is said, and a rules file of the person's own is still said to lack what it lacks
      expect(codexShutSaid('ask', fullInWindow, true, 'win32', home)).toBeNull()
      mkdirSync(path.join(home, 'rules'))
      writeFileSync(path.join(home, 'rules', 'it.rules'), `${CODEX_RULE}\n`)
      expect(codexShutSaid('ask', fullInWindow, codexRuleLetsItOut(home), 'win32', home)).toMatch(/^Codex: your rules file was left unchanged\./)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
  test('the rule is found however Codex lets it be written, and a rules file that cannot be read or followed is said to be one, never taken for the rule or its absence', () => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'it-codex-unknown-'))
    const rules = path.join(home, 'rules')
    const saveRule = `${CODEX_SAVE_RULE}\n`
    try {
      mkdirSync(rules)
      // Issue #322's settings, Auto-wake on Windows in Ask for approval, and the rule written over several lines: a working setup, of which nothing is said
      writeFileSync(path.join(rules, 'it.rules'), `prefix_rule(\n    pattern=["it"],\n    decision="allow",\n)\n${saveRule}`)
      expect(codexRuleLetsItOut(home)).toBe(true)
      expect(codexShutSaid('ask', fullInWindow, codexRuleLetsItOut(home), 'win32', home)).toBeNull()
      // The same with its arguments the other way round, and in single quotes, in a file of another name
      writeFileSync(path.join(rules, 'it.rules'), saveRule)
      writeFileSync(path.join(rules, 'mine.rules'), "prefix_rule(decision='allow', pattern=['it'])  # mine\n")
      expect(codexShutSaid('ask', fullInWindow, codexRuleLetsItOut(home), 'win32', home)).toBeNull()
      // And the `it save` rule over several lines is the `it save` rule
      writeFileSync(path.join(rules, 'it.rules'), 'prefix_rule(\n  pattern=["it", "save"],\n  decision="prompt",\n)\n')
      expect(codexRulesWarning(home)).toBeNull()

      // A file Codex refuses, an allow line without its closing bracket, though It's own rules are still in it
      writeFileSync(path.join(rules, 'mine.rules'), 'prefix_rule(pattern=["git"])\n')
      writeFileSync(path.join(rules, 'it.rules'), `${CODEX_RULES}prefix_rule(pattern=["it"], decision="allow"\n`)
      const unfollowed = codexRuleLetsItOut(home)
      expect(unfollowed).toEqual({ unknown: 'unfollowed', file: 'it.rules' })
      expect(codexLetsItOut(fullInWindow, unfollowed, 'win32')).toBe(true)
      expect(codexReopenedLetsItOut('ask', unfollowed, 'win32')).toBeUndefined()
      expect(codexReopenedLetsItOut('full-access', unfollowed, 'win32')).toBe(true)
      expect(codexReopenedLetsItOut('ask', unfollowed, 'linux')).toBe(true)
      const saidUnfollowed = codexShutSaid('ask', fullInWindow, unfollowed, 'win32', home)
      expect(saidUnfollowed).toMatch(
        /^Codex: It cannot follow how `[^`]*it\.rules` is written, so it cannot tell whether a rule in Codex’s rules folder lets `it` out of Codex’s sandbox,/,
      )
      expect(saidUnfollowed).toContain('runs in Ask for approval,')
      expect(saidUnfollowed).toContain(`\n    ${CODEX_RULE}\n`)
      expect(saidUnfollowed).not.toContain('has none')
      // In Codex's own window, with no sandbox that has the network, it is said of the window
      const shutUnfollowed = codexShutSaid(undefined, null, unfollowed, 'linux', home)
      expect(shutUnfollowed).toContain('so it cannot tell whether a rule')
      expect(shutUnfollowed).toContain('Codex runs the commands its agent gives it in a sandbox that cannot reach It on this machine without one')
      expect(codexLetsItOut(null, unfollowed, 'linux')).toBeUndefined()
      // Where the rule would change nothing, nothing is said of it, but the file still cannot be said to protect `it save`
      expect(codexShutSaid('ask', 'sandbox_mode = "workspace-write"\n[sandbox_workspace_write]\nnetwork_access = true\n', unfollowed, 'linux', home)).toMatch(
        /^Codex: It cannot follow how your rules file `[^`]*` is written, so it cannot tell whether `it save` asks first\./,
      )

      // A file that cannot be read: here a folder of that name, which no system reads as a file
      rmSync(path.join(rules, 'it.rules'))
      mkdirSync(path.join(rules, 'it.rules'))
      writeFileSync(path.join(rules, 'mine.rules'), `${CODEX_RULE}\n`)
      const unread = codexRuleLetsItOut(home)
      expect(unread).toEqual({ unknown: 'unread', file: 'it.rules' })
      const saidUnread = codexShutSaid('read-only', fullInWindow, unread, 'linux', home)
      expect(saidUnread).toMatch(
        /^Codex: It could not read `[^`]*it\.rules`, one of the files Codex takes its rules from, so it cannot tell whether a rule in Codex’s rules folder lets `it` out of Codex’s sandbox,/,
      )
      expect(saidUnread).toContain('runs in Read Only,')
      expect(saidUnread).toContain('Make sure you can read it')
      expect(codexRulesWarning(home)).toMatch(/^Codex: It could not read your rules file `[^`]*`, so it cannot tell whether `it save` asks first\./)
      // A file larger than the reader follows is not read at all, though every line of it is the rule
      rmSync(path.join(rules, 'it.rules'), { recursive: true })
      writeFileSync(path.join(rules, 'it.rules'), `${CODEX_RULE}\n`.repeat(Math.ceil(CODEX_RULES_MOST / CODEX_RULE.length)))
      expect(codexRuleLetsItOut(home)).toEqual({ unknown: 'unfollowed', file: 'it.rules' })
      expect(codexRulesWarning(home)).toMatch(/^Codex: It cannot follow how your rules file `[^`]*` is written/)
      // And a pipe of that name, which a reader would wait on for ever, is not read either
      if (process.platform !== 'win32') {
        rmSync(path.join(rules, 'it.rules'))
        expect(spawnSync('mkfifo', [path.join(rules, 'it.rules')]).status).toBe(0)
        expect(codexRuleLetsItOut(home)).toEqual({ unknown: 'unread', file: 'it.rules' })
        expect(codexRulesWarning(home)).toMatch(/^Codex: It could not read your rules file/)
      }
      // A rules folder that cannot be read
      rmSync(rules, { recursive: true })
      writeFileSync(rules, '')
      const folder = codexRuleLetsItOut(home)
      expect(folder).toEqual({ unknown: 'unread', file: '' })
      expect(codexShutSaid('ask', fullInWindow, folder, 'win32', home)).toMatch(/^Codex: It could not read Codex’s rules folder, `[^`]*`, so it cannot tell/)
      // And with no rules folder at all, there is no rule, and that is what is said
      rmSync(rules)
      expect(codexRuleLetsItOut(home)).toBe(false)
      expect(codexShutSaid('ask', fullInWindow, false, 'win32', home)).toBe(`Codex: ${codexShutReopened('ask')}`)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
  test('what a person is told, and what an agent that is stopped there passes on, both carry the rule and the file to keep it in', () => {
    expect(CODEX_RULE).toBe('prefix_rule(pattern=["it"], decision="allow")')
    for (const said of [CODEX_SHUT, CODEX_SHUT_SAID]) {
      expect(said).toContain(CODEX_RULE)
      expect(said).toContain(`\`${CODEX_RULE_FILE}\``)
      expect(said).toContain(CODEX_SAVE_RULE)
      expect(said).not.toContain('put that one line')
    }
    expect(CODEX_SHUT).toContain(`\n    ${CODEX_RULE}\n`)
    expect(CODEX_SHUT).toContain('approve each `it` command')
    expect(CODEX_SHUT_SAID).not.toContain('\n')
    // The agent is first to ask to run the command outside the sandbox, and passes the rule on only where that is refused
    const hint = shutIn({ CODEX_THREAD_ID: 't' }).hint!
    expect(hint.indexOf('Ask to run this same command outside the sandbox')).toBeGreaterThan(-1)
    expect(hint.indexOf('tell the user what follows')).toBeGreaterThan(hint.indexOf('Ask to run'))
    // What it is to pass on is the last thing it is told, so that nothing meant for the agent alone is passed on with it
    expect(hint.endsWith(CODEX_SHUT_SAID)).toBe(true)
    expect(shutIn({}).hint).not.toContain('rules')
  })
  test('the file a person is told to keep the rule in is in the folder Codex is using, which is where the rule is looked for', async () => {
    const custom = mkdtempSync(path.join(os.tmpdir(), 'it-codex-home-'))
    const was = process.env.CODEX_HOME
    try {
      // A Codex that was told to keep its settings in another folder than its usual one
      process.env.CODEX_HOME = custom
      vi.resetModules()
      const there = await import('./src/codex-settings')
      const file = path.join(custom, 'rules', 'it.rules')
      expect(there.CODEX_RULE_FILE).toBe(file)
      for (const said of [there.CODEX_SHUT, there.CODEX_SHUT_SAID]) {
        expect(said).toContain(`\`${file}\``)
        expect(said).not.toContain('~/.codex')
      }
      // And a rule kept in the file that was said is one that is found
      expect(there.codexRuleLetsItOut()).toBe(false)
      mkdirSync(path.dirname(file))
      writeFileSync(file, `${there.CODEX_RULE}\n`)
      expect(there.codexRuleLetsItOut()).toBe(true)
      // With nothing said of where Codex keeps its settings, it is the usual folder, written as a person writes it
      delete process.env.CODEX_HOME
      vi.resetModules()
      expect((await import('./src/codex-settings')).CODEX_RULE_FILE).toBe('~/.codex/rules/it.rules')
    } finally {
      if (was === undefined) delete process.env.CODEX_HOME
      else process.env.CODEX_HOME = was
      vi.resetModules()
      rmSync(custom, { recursive: true, force: true })
    }
  })
})

describe('Claude’s desktop app, which keeps a Claude Code of its own', () => {
  /** A folder of data as the app leaves it once its Code tab has downloaded a version of Claude Code into it. */
  const downloaded = (data: string) => mkdirSync(path.join(data, 'Claude', 'claude-code', '2.1.309', '9078b9c1d466'), { recursive: true })
  const folder = (name: string) => {
    const made = path.join(tmp, name)
    mkdirSync(made, { recursive: true })
    return made
  }

  test('is found on Linux in the folder XDG_CONFIG_HOME names, and else in ~/.config', () => {
    expect(claudeDesktopHere('linux', {}, person)).toBe(false)
    downloaded(path.join(person, '.config'))
    expect(claudeDesktopHere('linux', {}, person)).toBe(true)
    const xdg = folder('xdg')
    expect(claudeDesktopHere('linux', { XDG_CONFIG_HOME: xdg }, person)).toBe(false)
    downloaded(xdg)
    expect(claudeDesktopHere('linux', { XDG_CONFIG_HOME: xdg }, person)).toBe(true)
    // A folder named by a relative path is no folder of the person's, so ~/.config is looked in as if none were named
    expect(claudeDesktopHere('linux', { XDG_CONFIG_HOME: 'xdg' }, folder('elsewhere'))).toBe(false)
    expect(claudeDesktopHere('linux', { XDG_CONFIG_HOME: 'xdg' }, person)).toBe(true)
  })

  test('is found on macOS in ~/Library/Application Support', () => {
    const mac = folder('mac')
    expect(claudeDesktopHere('darwin', {}, mac)).toBe(false)
    downloaded(path.join(mac, 'Library', 'Application Support'))
    expect(claudeDesktopHere('darwin', {}, mac)).toBe(true)
  })

  test('is found on Windows in the folder APPDATA names, and else in the roaming folder under the person’s own', () => {
    const win = folder('win')
    const roaming = folder('roaming')
    expect(claudeDesktopHere('win32', { APPDATA: roaming }, win)).toBe(false)
    downloaded(roaming)
    expect(claudeDesktopHere('win32', { APPDATA: roaming }, win)).toBe(true)
    expect(claudeDesktopHere('win32', {}, win)).toBe(false)
    downloaded(path.join(win, 'AppData', 'Roaming'))
    expect(claudeDesktopHere('win32', {}, win)).toBe(true)
  })

  test('is not taken to be there for a folder that holds no version of Claude Code, or a file where the folder would be', () => {
    const empty = folder('empty')
    mkdirSync(path.join(empty, '.config', 'Claude', 'claude-code', 'staging'), { recursive: true })
    expect(claudeDesktopHere('linux', {}, empty)).toBe(false)
    const file = folder('file')
    mkdirSync(path.join(file, '.config', 'Claude'), { recursive: true })
    writeFileSync(path.join(file, '.config', 'Claude', 'claude-code'), '')
    expect(claudeDesktopHere('linux', {}, file)).toBe(false)
  })
})

describe('an add-on that its app has turned off', () => {
  /** The apps that list It's add-on as turned off, and the command of theirs that turns it on again. */
  const OFF = [
    { id: 'claude-code' as const, bin: 'claude', enable: `plugin enable ${ID} --scope user`, label: 'Claude Code', person: `claude plugin enable ${ID}` },
    { id: 'codex' as const, bin: 'codex', enable: `plugin add ${ID}`, label: 'Codex', person: `codex plugin add ${ID}` },
    {
      id: 'openclaw' as const,
      bin: 'openclaw',
      enable: 'plugins enable it-bridge --accept-capabilities',
      label: 'OpenClaw',
      person: 'openclaw plugins enable it-bridge',
    },
    { id: 'hermes' as const, bin: 'hermes', enable: 'plugins enable it-bridge', label: 'Hermes Agent', person: 'hermes plugins enable it-bridge' },
  ]
  /** The app turns It's add-on off, as the person does in it. */
  const turnOff = (bin: string) => {
    const folder = folderOf(bin)
    kept[bin]!.get(bin === 'openclaw' ? realpathSync.native(folder) : folder)!.on = false
  }
  const changing = (bin: string) => commands(bin).filter((command) => /\b(?:uninstall|remove|add|install|enable|update|disable)\b/.test(command))

  test.each(OFF)('in $label is reported as turned off, and the repair leaves it so, pass after pass, without a word', async ({ id, bin, label }) => {
    await connect(id, () => {})
    turnOff(bin)
    expect(await statusOf(id)).toMatchObject({ addon: 'disabled', detail: expect.stringContaining(`It’s add-on is turned off in ${label}`) })
    ran = []
    const output = lines()
    for (let pass = 0; pass < 3; pass++) await reconcile([id], output.say, true)
    expect(changing(bin)).toEqual([])
    expect(output.said).toEqual([])
    expect(await statusOf(id)).toMatchObject({ addon: 'disabled' })
  })

  test('in Claude Code, after an update that left it turned off, is said once in the log by its code and not updated again', async () => {
    await connect('claude-code', () => {})
    turnOff('claude')
    // As an install that stopped half way leaves the note, which has the next repair put the add-on in again
    const note = JSON.parse(read(stampFile('claude-code')))
    note.installs[0].version = 'installing'
    writeFileSync(stampFile('claude-code'), JSON.stringify(note))
    ran = []
    const output = lines()
    const first = await reconcile(['claude-code'], output.say, true)
    expect(commands('claude')).toContain(`plugin update ${ID} --scope user`)
    expect(first).toMatchObject([{ id: 'claude-code', did: 'installed' }])
    expect(output.said.filter((line) => line.includes('addon_disabled'))).toEqual([
      'Claude Code: addon_disabled: the add-on was brought up to date and the app keeps it turned off',
    ])
    // What the log says names no folder and no file
    expect(output.said.join('\n')).not.toContain(tmp)
    expect(await statusOf('claude-code')).toMatchObject({ addon: 'disabled' })
    ran = []
    output.said.length = 0
    await reconcile(['claude-code'], output.say, true)
    await reconcile(['claude-code'], output.say, true)
    expect(changing('claude')).toEqual([])
    expect(output.said).toEqual([])
  })

  test.each(OFF)('in $label is turned back on with the command that the page on add-ons names', ({ bin, enable }) => {
    const page = readFileSync(path.join(import.meta.dirname, '../../docs/add-ons.md'), 'utf8')
    expect(page).toContain(`\`${bin} ${enable}\``)
  })

  test.each(OFF)('in $label is turned back on with the app’s own command when the person asks, and nothing else is run', async ({ id, bin, enable }) => {
    await connect(id, () => {})
    turnOff(bin)
    ran = []
    expect(await turnBackOn(id)).toEqual({ ok: true })
    expect(changing(bin)).toEqual([enable])
    expect((await statusOf(id))?.addon).toMatch(/^(connected|needs_approval)$/)
    // Asked again once it is on, nothing is run
    ran = []
    expect(await turnBackOn(id)).toEqual({ ok: true })
    expect(changing(bin)).toEqual([])
  })

  test.each(OFF)(
    'in $label, where the app refuses to turn it on, says so in a plain sentence with the command to run',
    async ({ id, bin, enable, label, person }) => {
      await connect(id, () => {})
      turnOff(bin)
      failing.push(`${bin} ${enable}`)
      const answer = await turnBackOn(id)
      expect(answer).toEqual({
        ok: false,
        code: 'refused',
        why: `${label} refused to turn It’s add-on back on. Run \`${person}\` in a terminal on that machine to see why.`,
      })
      expect(await statusOf(id)).toMatchObject({ addon: 'disabled' })
    },
  )

  test.each(OFF)('in $label, where the app answers and keeps it off, says that it is still off', async ({ id, bin, enable, label }) => {
    await connect(id, () => {})
    turnOff(bin)
    replies.set(`${bin} ${enable}`, '')
    const answer = await turnBackOn(id)
    expect(answer).toMatchObject({
      ok: false,
      code: 'still_off',
      why: expect.stringContaining(`${label} still has It’s add-on turned off after being asked to turn it on.`),
    })
  })

  /** What stands under It's name in each app is replaced by something that is not this It folder's. */
  const REPLACED = [
    {
      label: 'Claude Code, whose plugin has no note of which It folder put it there',
      id: 'claude-code' as const,
      bin: 'claude',
      replace: () => rmSync(path.join(folderOf('claude'), 'plugins/cache/it/it-bridge', claudeVersion(), 'it-home.json')),
    },
    {
      label: 'Codex, whose marketplace named it is another',
      id: 'codex' as const,
      bin: 'codex',
      replace: () => {
        const other = path.join(tmp, 'another-marketplace')
        cpSync(kept.codex!.get(folderOf('codex'))!.from!, other, { recursive: true })
        kept.codex!.get(folderOf('codex'))!.from = other
      },
    },
    {
      label: 'OpenClaw, whose plugin has no note of which It folder put it there',
      id: 'openclaw' as const,
      bin: 'openclaw',
      replace: () => rmSync(path.join(folderOf('openclaw'), 'extensions/it-bridge/it-home.json')),
    },
    {
      label: 'Hermes Agent, whose plugin file is not the one It put there',
      id: 'hermes' as const,
      bin: 'hermes',
      replace: () => put(path.join(folderOf('hermes'), 'plugins/it-bridge/__init__.py'), '# not the add-on It put here\n'),
    },
  ]

  test.each(REPLACED)('in $label is not turned on, from the site or by setup, and the person is told to run it setup', async ({ id, bin, replace }) => {
    await connect(id, () => {})
    turnOff(bin)
    replace()
    ran = []
    expect(await turnBackOn(id)).toMatchObject({ ok: false, code: 'not_ours', why: expect.stringContaining('Run `it setup` in a terminal on that machine') })
    await reconcile([id], () => {}, false, [id])
    expect(changing(bin).filter((said) => /\b(?:enable|add)\b/.test(said))).toEqual([])
  })

  test.each(OFF)('in $label is not turned on for an app that does not have it off, and says why', async ({ id, bin }) => {
    ran = []
    expect(await turnBackOn(id)).toMatchObject({ ok: false, code: 'not_disabled' })
    expect(changing(bin)).toEqual([])
  })

  test.each(OFF)('in $label is turned on again by a setup that a person runs, and by no other', async ({ id, bin, enable }) => {
    await connect(id, () => {})
    turnOff(bin)
    ran = []
    // Setup run where nobody asked, as an upgrade runs it
    await reconcile([id], () => {}, false, [])
    expect(changing(bin)).toEqual([])
    await reconcile([id], () => {}, false, [id])
    expect(changing(bin)[0]).toBe(enable)
    expect((await statusOf(id))?.addon).toMatch(/^(connected|needs_approval)$/)
  })

  describe('in Pi, whose settings filter a package’s extensions', () => {
    const agent = () => path.join(person, '.pi', 'agent')
    const settle = (packages: unknown[]) => put(path.join(agent(), 'settings.json'), JSON.stringify({ packages }))
    const ours = () => [...kept.pi!.get(agent())!.packages!][0]!
    beforeEach(async () => {
      vi.stubEnv('PI_CODING_AGENT_DIR', agent())
      await connect('pi', () => {})
    })

    test.each([
      { said: 'no extensions', extensions: [] },
      { said: 'its extension taken out by name', extensions: ['-extensions/it.js'] },
      { said: 'its extension left out by a pattern', extensions: ['!**/it.js'] },
      { said: 'only another extension', extensions: ['extensions/other.js'] },
    ])('is reported as turned off where they load $said', async ({ extensions }) => {
      settle([{ source: ours(), extensions }])
      expect(await statusOf('pi')).toMatchObject({ addon: 'disabled', detail: expect.stringContaining('Run `pi config`') })
    })

    test('reads a source its settings give from Pi’s own folder', async () => {
      settle([{ source: path.relative(agent(), ours()), extensions: [] }])
      expect((await statusOf('pi'))?.addon).toBe('disabled')
    })

    test.each([
      { said: 'its extension by a pattern', extensions: ['extensions/*.js'] },
      { said: 'its extension again after leaving everything out', extensions: ['!extensions/**', '+extensions/it.js'] },
      { said: 'every extension', extensions: undefined },
    ])('is connected where they load $said', async ({ extensions }) => {
      settle([{ source: ours(), ...(extensions ? { extensions } : {}), skills: [] }])
      expect((await statusOf('pi'))?.addon).toBe('connected')
    })

    test('is not turned on from the site, since Pi has no command for it, and the person is told how', async () => {
      settle([{ source: ours(), extensions: [] }])
      ran = []
      expect(await turnBackOn('pi')).toMatchObject({ ok: false, code: 'no_command', why: expect.stringContaining('Run `pi config` in a terminal') })
      expect(commands('pi').filter((said) => said !== 'list' && said !== '--version')).toEqual([])
    })
  })
})
