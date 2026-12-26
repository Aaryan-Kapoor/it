// Starting a workspace's agent app: the command each app is started with, the environment it is
// given and what it is cleared of, how the `it` command its agent runs binds the workspace, the
// folders a machine offers, and how long a started run may go on.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CODEX_MIN_VERSION, WAKE_MODES } from '@it/protocol'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { harnessEnv, SESSION_MARKS, sessionAsked, WORKSPACE_ID, WORKSPACE_VARS, withoutMarks, workspaceAsked } from './src/lib'
import {
  claudeSessionFor,
  codexModelOffer,
  fromHome,
  MACHINE_FOLDERS_MOST,
  machineFolders,
  START_FAILURES,
  START_PROMPT_MOST,
  STARTED_BY_COMMAND,
  STARTED_CLAUDE_AUTO,
  STARTED_CODEX_REVIEWED,
  STARTED_LIMITS,
  type Starting,
  type StartRefusal,
  startedClaudeNote,
  startedCodexNote,
  startedPatience,
  starting,
} from './src/start'
import { CODEX_NOT_REVIEWED, CODEX_REVIEWED, carryOn, endTree, identity, inWords, SINCE_TOLD, WOKEN_POWERSHELL } from './src/wake'

const W = 'wq3k9x2m7p4a8b6c1d5e'
const FOLDER = '/work/site'
const has = { folder: FOLDER, workspace: W, itHome: '/home/someone/.it', codex: ['codex'], platform: 'linux' as const, isFolder: (f: string) => f === FOLDER }
const PROMPT = 'Make me a page that tracks the {"budget":"s3cret"} for the kitchen'

function started(how: Starting | StartRefusal): Starting {
  if ('failure' in how) throw new Error(`${how.failure}: ${how.why}`)
  return how
}
function refused(how: Starting | StartRefusal): StartRefusal {
  if (!('failure' in how)) throw new Error(`started with ${how.argv.join(' ')}`)
  return how
}

describe('the command each agent app is started with', () => {
  test('each is the app’s own command for a new conversation, with what it is asked on its input and never among its words', () => {
    // Each at the newest version this machine might report, so that Codex is known to have its reviewer
    const all = Object.fromEntries(STARTED_BY_COMMAND.map((h) => [h, started(starting(h, { ...has, text: PROMPT, mode: null, version: '9.9.9' }))]))
    expect(all['claude-code']!.argv).toEqual([
      'claude',
      '--print',
      '--session-id',
      claudeSessionFor(W),
      '--permission-mode',
      'auto',
      '--allowedTools',
      'Bash(it:*)',
    ])
    expect(all.codex!.argv).toEqual([
      'codex',
      'exec',
      '--skip-git-repo-check',
      '-c',
      'sandbox_mode="workspace-write"',
      '-c',
      'sandbox_workspace_write.network_access=true',
      '-c',
      'sandbox_workspace_write.writable_roots=["/home/someone/.it"]',
      ...CODEX_REVIEWED,
      '-',
    ])
    expect(all.pi!.argv).toEqual(['pi', '--print'])
    expect(all.opencode!.argv).toEqual(['opencode', 'run'])
    expect(all.hermes!.argv).toEqual(['hermes', 'chat', '--query-file', '-'])
    for (const [harness, how] of Object.entries(all)) {
      expect(how.argv.join(' '), harness).not.toContain('s3cret')
      expect(how.argv.join(' '), harness).not.toContain(FOLDER)
      expect(how.input.startsWith(PROMPT), harness).toBe(true)
    }
    // Apps It chooses no mode for are given what they were asked and nothing more
    for (const h of ['pi', 'opencode', 'hermes']) expect(all[h]!.input).toBe(PROMPT)
    expect(all['claude-code']!.input).toBe(`${PROMPT}\n\n${STARTED_CLAUDE_AUTO}`)
    expect(all.codex!.input).toBe(`${PROMPT}\n\n${STARTED_CODEX_REVIEWED}`)
  })

  test('only Claude Code’s conversation has an id before it begins, chosen by It from the workspace, the same each time and another for another workspace', () => {
    const claude = started(starting('claude-code', { ...has, text: PROMPT }))
    expect(claude.session).toBe(claudeSessionFor(W))
    expect(claude.session).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(claudeSessionFor(W)).toBe(claudeSessionFor(W))
    expect(claudeSessionFor('wq3k9x2m7p4a8b6c1d5f')).not.toBe(claudeSessionFor(W))
    for (const h of ['codex', 'pi', 'opencode', 'hermes']) expect(started(starting(h, { ...has, text: PROMPT })).session, h).toBeUndefined()
    // An id given in its place is taken where it is one Claude Code takes, and never put on its command line otherwise
    expect(started(starting('claude-code', { ...has, text: PROMPT, session: '3f6c2f0e-1a2b-4c3d-9e8f-000000000001' })).argv).toContain(
      '3f6c2f0e-1a2b-4c3d-9e8f-000000000001',
    )
    expect(refused(starting('claude-code', { ...has, text: PROMPT, session: '--dangerously-skip-permissions' })).failure).toBe('invalid')
  })

  test('each is given the workspace, the app It started and, for Claude Code, the id It chose, and nothing that names a conversation of another app', () => {
    expect(started(starting('claude-code', { ...has, text: PROMPT })).env).toEqual({
      IT_WORKSPACE: W,
      IT_WORKSPACE_FOR: 'claude-code',
      IT_WORKSPACE_SESSION: claudeSessionFor(W),
    })
    for (const h of ['codex', 'pi', 'opencode', 'hermes'])
      expect(started(starting(h, { ...has, text: PROMPT })).env, h).toEqual({ IT_WORKSPACE: W, IT_WORKSPACE_FOR: h })
  })

  test('Claude Code is started in the mode the person chose for this start, or else the one chosen for its reopened conversations, or else Auto, and never in more', () => {
    for (const choice of WAKE_MODES['claude-code']!.choices) {
      const how = started(starting('claude-code', { ...has, text: PROMPT, mode: choice.id }))
      // A new conversation has no mode of its own: the conversation's own is the default
      const mode = choice.id === 'conversation' ? 'auto' : choice.id
      expect(how.mode, choice.id).toBe(mode)
      expect(how.argv.slice(how.argv.indexOf('--permission-mode'), how.argv.indexOf('--permission-mode') + 2)).toEqual(['--permission-mode', mode])
      const note = startedClaudeNote(mode)
      expect(how.input, choice.id).toBe(note ? `${PROMPT}\n\n${note}` : PROMPT)
    }
    expect(started(starting('claude-code', { ...has, text: PROMPT, wakeMode: 'acceptEdits' })).mode).toBe('acceptEdits')
    expect(started(starting('claude-code', { ...has, text: PROMPT, mode: 'bypassPermissions', wakeMode: 'acceptEdits' })).mode).toBe('bypassPermissions')
    expect(started(starting('claude-code', { ...has, text: PROMPT })).mode).toBe('auto')
    // A name this It does not know is the mode that allows least
    expect(started(starting('claude-code', { ...has, text: PROMPT, mode: 'a-newer-mode' })).mode).toBe('dontAsk')
    // As root outside a sandbox Claude Code refuses Bypass Permissions, and a mode it lately refused is not asked for: the next one down, and the page is told
    const root = started(starting('claude-code', { ...has, text: PROMPT, mode: 'bypassPermissions', root: true }))
    expect([root.mode, root.note]).toEqual(['auto', { why: 'refused', mode: 'bypassPermissions', instead: 'auto' }])
    const lately = started(starting('claude-code', { ...has, text: PROMPT, mode: 'auto', refused: new Set(['auto']) }))
    expect([lately.mode, lately.note]).toEqual(['acceptEdits', { why: 'refused', mode: 'auto', instead: 'acceptEdits' }])
    // `it` is allowed by its name and by each place it is installed, and a place that could be read as more than a path is not named
    expect(started(starting('claude-code', { ...has, text: PROMPT, itAt: ['/home/someone/.it/bin/it', '/odd path/it', '/x(y)/it'] })).argv.slice(-2)).toEqual([
      'Bash(it:*)',
      'Bash(/home/someone/.it/bin/it:*)',
    ])
  })

  test('Codex is started in each of its modes as Codex sets that mode up, with Approve for me only where this Codex has the reviewer', () => {
    const sandboxOf = (argv: string[]) => argv.filter((w, i) => argv[i - 1] === '-c' && w.startsWith('sandbox_mode'))
    const of = (mode: string, version: string | null = CODEX_MIN_VERSION) => started(starting('codex', { ...has, text: PROMPT, mode, version }))
    expect(sandboxOf(of('full-access').argv)).toEqual(['sandbox_mode="danger-full-access"'])
    expect(of('full-access').argv).toEqual(expect.arrayContaining([...CODEX_NOT_REVIEWED]))
    expect(of('full-access').input).toBe(PROMPT)
    expect(sandboxOf(of('approve-for-me').argv)).toEqual(['sandbox_mode="workspace-write"'])
    expect(of('approve-for-me').reviewed).toBe(true)
    expect(sandboxOf(of('ask').argv)).toEqual(['sandbox_mode="workspace-write"'])
    expect(of('ask').input).toBe(`${PROMPT}\n\n${startedCodexNote('ask')}`)
    expect(sandboxOf(of('read-only').argv)).toEqual(['sandbox_mode="read-only"'])
    expect(of('read-only').input).toBe(`${PROMPT}\n\n${startedCodexNote('read-only')}`)
    for (const mode of ['full-access', 'ask', 'read-only']) expect(of(mode).argv.join(' '), mode).not.toContain('auto_review')
    // A Codex whose version is not known is not given the reviewer: it runs in Ask for approval, and the site is told why
    const unknown = of('approve-for-me', null)
    expect([unknown.mode, unknown.unreviewed, unknown.reviewed]).toEqual(['ask', true, undefined])
    // With no mode for the start, the one chosen for its reopened conversations, and else Approve for me
    expect(started(starting('codex', { ...has, text: PROMPT, wakeMode: 'full-access' })).mode).toBe('full-access')
    // A start's own mode, which It settles when the start is made and the start carries, is the one it runs in, whatever is chosen for reopening
    expect(started(starting('codex', { ...has, text: PROMPT, mode: 'read-only', wakeMode: 'full-access', version: CODEX_MIN_VERSION })).mode).toBe('read-only')
    expect(started(starting('codex', { ...has, text: PROMPT, version: CODEX_MIN_VERSION })).mode).toBe('approve-for-me')
    // A name this It does not know is Read Only
    expect(of('a-newer-mode').mode).toBe('read-only')
  })

  test('on Windows each is started from where its program is, Codex is not let write in It’s folder, and Codex is told how to write an `it` command it can read', () => {
    const win = { ...has, folder: 'C:\\work\\site', platform: 'win32' as const, isFolder: () => true }
    const node = ['C:\\Program Files\\nodejs\\node.exe', 'C:\\Users\\a\\AppData\\Roaming\\npm\\node_modules\\pkg\\cli.js']
    for (const h of ['claude-code', 'pi', 'opencode', 'hermes'])
      expect(started(starting(h, { ...win, text: PROMPT, start: node })).argv.slice(0, 2), h).toEqual(node)
    const codex = started(starting('codex', { ...win, text: PROMPT, codex: ['C:\\tools\\codex.exe'], mode: 'ask' }))
    expect(codex.argv[0]).toBe('C:\\tools\\codex.exe')
    expect(codex.argv.join(' ')).not.toContain('writable_roots')
    expect(codex.input).toBe(`${PROMPT}\n\n${startedCodexNote('ask')}\n\n${WOKEN_POWERSHELL}`)
    // A path that is whole on Windows is not on Linux, and the other way about
    expect(refused(starting('pi', { ...has, folder: 'C:\\work\\site', text: PROMPT, isFolder: () => true })).failure).toBe('invalid')
    expect(refused(starting('pi', { ...win, folder: '/work/site', text: PROMPT })).failure).toBe('invalid')
  })

  test('an app whose program is not on this machine, or is older than the oldest It starts, is not started, and says which', () => {
    for (const h of ['claude-code', 'pi', 'opencode', 'hermes'])
      expect(refused(starting(h, { ...has, text: PROMPT, start: null })), h).toEqual({ failure: 'not_found', why: expect.stringMatching(/was not found$/) })
    expect(refused(starting('codex', { ...has, text: PROMPT, codex: null })).failure).toBe('not_found')
    const old = { 'claude-code': '2.1.286', codex: '0.159.9', pi: '0.81.9', opencode: '1.18.31', hermes: '0.20.0' }
    for (const [h, version] of Object.entries(old)) {
      const no = refused(starting(h, { ...has, text: PROMPT, version }))
      expect(no.failure, h).toBe('too_old')
      expect(no.why, h).toContain(version)
    }
    const oldest = { 'claude-code': '2.1.287', codex: CODEX_MIN_VERSION, pi: '0.82.0', opencode: '1.18.32', hermes: '0.20.1' }
    for (const [h, version] of Object.entries(oldest)) started(starting(h, { ...has, text: PROMPT, version }))
    // A version that could not be read is no reason not to start it
    started(starting('pi', { ...has, text: PROMPT, version: 'unreadable' }))
  })

  test('a folder that is gone, or is no whole path, and a workspace id of another shape are refused before anything is started', () => {
    expect(refused(starting('codex', { ...has, folder: '/work/gone', text: PROMPT }))).toEqual({
      failure: 'folder_gone',
      why: 'the folder is not on this machine',
    })
    for (const folder of ['work/site', './site', '', `/${'x'.repeat(1024)}`, '/work/si\0te'])
      expect(refused(starting('codex', { ...has, folder, text: PROMPT, isFolder: () => true })).failure, folder).toBe('invalid')
    for (const workspace of ['', 'w123', 'W1234567890123456789', `w${'a'.repeat(33)}`, '--print', 'wabcdefghijklmnop q'])
      expect(refused(starting('codex', { ...has, workspace, text: PROMPT })).failure).toBe('invalid')
    // A file is not a folder
    const scratch = mkdtempSync(path.join(os.tmpdir(), 'it-start-'))
    try {
      writeFileSync(path.join(scratch, 'a-file'), '')
      expect(
        refused(starting('pi', { ...has, folder: path.join(scratch, 'a-file'), text: PROMPT, isFolder: undefined, platform: process.platform })).failure,
      ).toBe('folder_gone')
      started(starting('pi', { ...has, folder: scratch, text: PROMPT, isFolder: undefined, platform: process.platform }))
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
    // Nothing a refusal says holds the folder, the prompt or the workspace
    for (const no of [
      refused(starting('codex', { ...has, folder: '/work/gone', text: PROMPT })),
      refused(starting('codex', { ...has, workspace: 'secret-id', text: PROMPT })),
    ]) {
      expect(no.why).not.toContain('/work')
      expect(no.why).not.toContain('secret')
      expect(START_FAILURES).toContain(no.failure)
    }
  })

  test('a prompt at its limit is given whole on the command’s input, with It’s words beside it, and one past what It gives an agent is refused', () => {
    const note = `[It] You were started from It. ${'n'.repeat(4000)}`
    const atLimit = `${note}\n\n${'p'.repeat(START_PROMPT_MOST)}`
    for (const h of STARTED_BY_COMMAND) {
      const how = started(starting(h, { ...has, text: atLimit, mode: h === 'codex' ? 'full-access' : h === 'claude-code' ? 'bypassPermissions' : null }))
      expect(how.input, h).toBe(atLimit)
      expect(how.argv.join(' ').length, h).toBeLessThan(400)
    }
    expect(refused(starting('codex', { ...has, text: 'p'.repeat(START_PROMPT_MOST + 8001) })).failure).toBe('too_long')
  })

  test('an app It has no command to start a conversation of is not started: OpenClaw, T3 Code, and any other name', () => {
    for (const h of ['openclaw', 't3', 'made-up', '']) expect(refused(starting(h, { ...has, text: PROMPT })).failure, h).toBe('unsupported')
  })
})

describe('the model and the effort a start chose', () => {
  const argvOf = (harness: string, more: Record<string, unknown> = {}) => started(starting(harness, { ...has, text: PROMPT, version: '9.9.9', ...more })).argv

  test('Claude Code is given the model and the effort chosen before the tools it allows, and neither where none was chosen', () => {
    const argv = argvOf('claude-code', { model: 'opus', effort: 'xhigh' })
    expect(argv.slice(argv.indexOf('--model'), argv.indexOf('--model') + 4)).toEqual(['--model', 'opus', '--effort', 'xhigh'])
    expect(argv.indexOf('--effort')).toBeLessThan(argv.indexOf('--allowedTools'))
    expect(argvOf('claude-code', { model: 'sonnet' })).not.toContain('--effort')
    expect(argvOf('claude-code', { effort: 'low' })).not.toContain('--model')
    const plain = argvOf('claude-code')
    expect(plain).not.toContain('--model')
    expect(plain).not.toContain('--effort')
  })

  test('Codex is given the model with `-m` and the effort as its setting, before the input, and neither where none was chosen', () => {
    const argv = argvOf('codex', { model: 'gpt-6.2-sol', effort: 'high' })
    expect(argv.slice(argv.indexOf('-m'), argv.indexOf('-m') + 2)).toEqual(['-m', 'gpt-6.2-sol'])
    expect(argv[argv.indexOf('model_reasoning_effort="high"') - 1]).toBe('-c')
    expect(argv.at(-1)).toBe('-')
    const plain = argvOf('codex')
    expect(plain).not.toContain('-m')
    expect(plain.join(' ')).not.toContain('model_reasoning_effort')
  })

  test('a model or an effort that could be read as more than one word, or as a switch, starts nothing, and Hermes, which cannot be asked for its models, is given neither', () => {
    for (const h of ['claude-code', 'codex', 'pi', 'opencode']) {
      expect(refused(starting(h, { ...has, text: PROMPT, model: '--dangerously-skip-permissions' })).failure, h).toBe('invalid')
      expect(refused(starting(h, { ...has, text: PROMPT, effort: 'high max' })).failure, h).toBe('invalid')
    }
    expect(argvOf('hermes', { model: 'opus', effort: 'high' }).join(' ')).not.toMatch(/opus|high/)
  })

  test('Pi and OpenCode are given the model and the effort chosen in the words each takes, and neither where none was', () => {
    const model = 'openrouter/~openai/gpt-latest:free'
    expect(argvOf('pi', { model, effort: 'high' }).slice(-5)).toEqual(['--print', '--model', model, '--thinking', 'high'])
    expect(argvOf('pi', { effort: 'off' }).slice(-3)).toEqual(['--print', '--thinking', 'off'])
    expect(argvOf('pi').at(-1)).toBe('--print')
    // An effort is a variant of a model in OpenCode, which its two versions take in their own ways
    expect(argvOf('opencode', { model, effort: 'high', version: '1.18.32' }).slice(-5)).toEqual(['run', '--model', model, '--variant', 'high'])
    expect(argvOf('opencode', { model, effort: 'high', version: '2.2.5' }).slice(-3)).toEqual(['run', '--model', `${model}#high`])
    expect(argvOf('opencode', { model, version: '2.2.5' }).slice(-3)).toEqual(['run', '--model', model])
    for (const version of ['1.18.32', '2.2.5']) expect(argvOf('opencode', { effort: 'high', version }).at(-1), version).toBe('run')
  })

  describe('Codex offers the models its own list on this machine names', () => {
    let dir: string
    beforeEach(() => {
      dir = mkdtempSync(path.join(os.tmpdir(), 'it-codex-models-'))
    })
    afterEach(() => rmSync(dir, { recursive: true, force: true }))
    const levels = (...e: string[]) => e.map((effort) => ({ effort, description: `${effort} words` }))

    test('those it lists, in its order, each with the efforts it takes, and every effort any of them takes', () => {
      const file = path.join(dir, 'models_cache.json')
      writeFileSync(
        file,
        JSON.stringify({
          fetched_at: '2026-12-05T00:00:00Z',
          models: [
            { slug: 'gpt-6-luna', display_name: 'GPT-6-Luna', visibility: 'list', priority: 8, supported_reasoning_levels: levels('low', 'medium', 'high') },
            { slug: 'gpt-6.2-sol', display_name: 'GPT-6.2-Sol', visibility: 'list', priority: 1, supported_reasoning_levels: levels('low', 'high', 'ultra') },
            { slug: 'codex-auto-review', display_name: 'Codex Auto Review', visibility: 'hide', priority: 2, supported_reasoning_levels: levels('low') },
            { slug: '--bad', display_name: 'Bad', visibility: 'list', priority: 3 },
            { slug: 'gpt-plain', visibility: 'list', priority: 9 },
          ],
        }),
      )
      expect(codexModelOffer(file)).toEqual({
        models: [
          { id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol', efforts: ['low', 'high', 'ultra'] },
          { id: 'gpt-6-luna', label: 'GPT-6-Luna', efforts: ['low', 'medium', 'high'] },
          { id: 'gpt-plain', label: 'gpt-plain' },
        ],
        efforts: ['low', 'high', 'ultra', 'medium'],
        // The one whose name could be read as a switch
        more: 1,
      })
    })

    test('nothing where the list is missing or cannot be read, that it has none where it names none, and nothing is thrown', () => {
      const file = path.join(dir, 'models_cache.json')
      expect(codexModelOffer(file)).toBeUndefined()
      for (const text of ['{ not json', '[]', 'null', '{"models": "many"}']) {
        writeFileSync(file, text)
        expect(codexModelOffer(file), text).toBeUndefined()
      }
      for (const text of ['{"models": []}', '{"models": [{"slug": "x", "visibility": "hide"}]}']) {
        writeFileSync(file, text)
        expect(codexModelOffer(file), text).toEqual({ models: [], efforts: [], why: 'none' })
      }
      mkdirSync(path.join(dir, 'a-folder'))
      expect(codexModelOffer(path.join(dir, 'a-folder'))).toBeUndefined()
    })
  })
})

describe('the environment of an app It starts', () => {
  const before = { ...process.env }
  afterEach(() => {
    for (const k of Object.keys(process.env)) if (!(k in before)) delete process.env[k]
    Object.assign(process.env, before)
  })

  test('has no mark of the conversation, run or workspace this program runs in, of any app, and keeps where the person keeps each app’s settings', () => {
    const marks = {
      // Each app's own word for the conversation a command runs in
      CLAUDE_CODE_SESSION_ID: 'claude-outer',
      CLAUDECODE: '1',
      CLAUDE_CODE_ENTRYPOINT: 'cli',
      CODEX_THREAD_ID: 'codex-outer',
      CODEX_SANDBOX: 'seatbelt',
      PI_SESSION_ID: 'pi-outer',
      OPENCODE_SESSION_ID: 'ses_outer',
      HERMES_SESSION_ID: '20261006_005959_a9a014',
      HERMES_SINGLE_QUERY_SESSION: '1',
      OPENCLAW_SESSION_ID: 'agent:main:main',
      // It's own: the pair the add-ons write, Pi's add-on's note, a reopened run's name, and a workspace's three
      IT_HARNESS: 'opencode',
      IT_SESSION: 'ses_outer',
      IT_PI_SESSION: 'pi-outer',
      IT_RUN: 'run-outer',
      IT_WORKSPACE: 'wouterouterouterouter',
      IT_WORKSPACE_FOR: 'codex',
      IT_WORKSPACE_SESSION: 'claude-outer',
      // Electron's switch, which T3 Code's server is started with
      ELECTRON_RUN_AS_NODE: '1',
    }
    Object.assign(process.env, marks, {
      CODEX_HOME: '/work/codex',
      CLAUDE_CONFIG_DIR: '/work/claude',
      HERMES_HOME: '/work/hermes',
      PI_CODING_AGENT_DIR: '/work/pi',
    })
    const env = harnessEnv()
    for (const name of Object.keys(marks)) expect(env[name], name).toBeUndefined()
    expect([env.CODEX_HOME, env.CLAUDE_CONFIG_DIR, env.HERMES_HOME, env.PI_CODING_AGENT_DIR]).toEqual([
      '/work/codex',
      '/work/claude',
      '/work/hermes',
      '/work/pi',
    ])
    // And with them gone, a command run in the started app's environment is in no conversation at all
    expect(sessionAsked(env, () => [])).toBeUndefined()
  })

  test('is cleared of the marks however their names are written on Windows, and only there', () => {
    expect(withoutMarks({ Codex_Thread_Id: 't', it_workspace: W, PATH: '/bin' }, 'win32')).toEqual({ PATH: '/bin' })
    expect(withoutMarks({ Codex_Thread_Id: 't', PATH: '/bin' }, 'linux')).toEqual({ Codex_Thread_Id: 't', PATH: '/bin' })
    for (const name of SESSION_MARKS) expect(withoutMarks({ [name]: 'x' }, 'linux'), name).toEqual({})
  })
})

describe('the workspace an `it` command binds', () => {
  const started = (harness: string, session?: string) => ({
    [WORKSPACE_VARS.id]: W,
    [WORKSPACE_VARS.app]: harness,
    ...(session ? { [WORKSPACE_VARS.session]: session } : {}),
  })
  const none = () => []
  const CLAUDE = claudeSessionFor(W)

  test('is the workspace It started, with the conversation the command runs in, for each app', () => {
    const cases: [NodeJS.ProcessEnv, string, string][] = [
      [{ ...started('claude-code', CLAUDE), CLAUDE_CODE_SESSION_ID: CLAUDE, IT_HARNESS: 'claude-code', IT_SESSION: CLAUDE }, 'claude-code', CLAUDE],
      [{ ...started('codex'), CODEX_THREAD_ID: '01a10f7c-062c-7010-8d57-8e1007169551' }, 'codex', '01a10f7c-062c-7010-8d57-8e1007169551'],
      [{ ...started('pi'), PI_SESSION_ID: 'a1b2c3d4-0000-4000-8000-000000000001' }, 'pi', 'a1b2c3d4-0000-4000-8000-000000000001'],
      [{ ...started('opencode'), IT_HARNESS: 'opencode', IT_SESSION: 'ses_6f2a9c01ffe4' }, 'opencode', 'ses_6f2a9c01ffe4'],
      [{ ...started('hermes'), HERMES_SESSION_ID: '20261006_005959_a9a014' }, 'hermes', '20261006_005959_a9a014'],
    ]
    for (const [env, harness, id] of cases)
      expect(workspaceAsked(env, sessionAsked(env, none)), harness).toEqual({ workspace: W, conversation: { harness, id } })
  })

  test('is not taken by a conversation of another app started from inside the one It started, which inherits what It gave', () => {
    // Claude Code started from inside the Codex It started: its commands carry Codex's mark too, and Claude Code is the nearer
    const claudeInCodex = { ...started('codex'), CODEX_THREAD_ID: 'codex-thread', CLAUDE_CODE_SESSION_ID: 'inner-claude' }
    expect(
      workspaceAsked(
        claudeInCodex,
        sessionAsked(claudeInCodex, () => ['claude-code', 'codex']),
      ),
    ).toBeUndefined()
    // And where which of them ran the command cannot be told, nothing is bound either way
    expect(workspaceAsked(claudeInCodex, sessionAsked(claudeInCodex, none))).toBeUndefined()
    // OpenCode's add-on writes its pair inside a Claude Code that It started
    const openInClaude = { ...started('claude-code', CLAUDE), CLAUDE_CODE_SESSION_ID: CLAUDE, IT_HARNESS: 'opencode', IT_SESSION: 'ses_inner' }
    expect(
      workspaceAsked(
        openInClaude,
        sessionAsked(openInClaude, () => ['opencode', 'claude-code']),
      ),
    ).toBeUndefined()
  })

  test('is not taken by another Claude Code conversation started from inside the one It started, which has an id of its own', () => {
    const inner = { ...started('claude-code', CLAUDE), CLAUDE_CODE_SESSION_ID: '3f6c2f0e-1a2b-4c3d-9e8f-000000000009' }
    expect(workspaceAsked(inner, sessionAsked(inner, none))).toBeUndefined()
  })

  test('is nothing where the command is in no conversation, where the workspace’s id is not of its shape, or where the app It started is not named', () => {
    expect(workspaceAsked(started('codex'), sessionAsked(started('codex'), none))).toBeUndefined()
    for (const id of ['', 'w123', 'wABCDEFGHIJKLMNOPQ', `w${'a'.repeat(33)}`, 'w1234567890123456\n']) {
      const env = { ...started('codex'), IT_WORKSPACE: id, CODEX_THREAD_ID: 't' }
      expect(workspaceAsked(env, sessionAsked(env, none)), id).toBeUndefined()
      expect(WORKSPACE_ID.test(id)).toBe(false)
    }
    const unnamed = { IT_WORKSPACE: W, CODEX_THREAD_ID: 't' }
    expect(workspaceAsked(unnamed, sessionAsked(unnamed, none))).toBeUndefined()
    expect(WORKSPACE_ID.test('w1234567890abcdef')).toBe(true)
    expect(WORKSPACE_ID.test(`w${'0'.repeat(32)}`)).toBe(true)
  })
})

describe('the folders a machine offers', () => {
  test('a folder typed from the home folder is named whole from this machine’s home, and no other is changed', () => {
    expect(fromHome('~', '/home/sam', 'linux')).toBe('/home/sam')
    expect(fromHome('~/code/site', '/home/sam', 'linux')).toBe('/home/sam/code/site')
    expect(fromHome('~\\code', '/home/sam', 'linux')).toBe('~\\code')
    expect(fromHome('~code', '/home/sam', 'linux')).toBe('~code')
    expect(fromHome('/work/~/site', '/home/sam', 'linux')).toBe('/work/~/site')
    expect(fromHome('~\\code\\site', 'C:\\Users\\sam', 'win32')).toBe('C:\\Users\\sam\\code\\site')
    expect(fromHome('~/code', 'C:\\Users\\sam', 'win32')).toBe('C:\\Users\\sam\\code')
  })

  const there = new Set(['/work/site', '/work/api', '/home/a/notes', '/work/old/site', '/'])
  const isFolder = (f: string) => there.has(f)

  test('are those its conversations ran in and the workspaces It started there, the one used last first, each once, and only where they are still folders', () => {
    const notes = {
      'claude-code:1': { cwd: '/work/site', at: 30 },
      'codex:2': { cwd: '/work/site/', at: 50 },
      'pi:3': { cwd: '/work/api', at: 10 },
      'hermes:4': { cwd: '/work/gone', at: 90 },
      'opencode:5': { cwd: 'relative/folder', at: 99 },
      'codex:6': { cwd: 42, at: 99 },
      'codex:7': null,
    }
    expect(machineFolders([{ path: '/home/a/notes', at: 40 }], notes, isFolder, 'linux')).toEqual([
      { path: '/work/site', name: 'site', at: 50 },
      { path: '/home/a/notes', name: 'notes', at: 40 },
      { path: '/work/api', name: 'api', at: 10 },
    ])
    expect(machineFolders([], null, isFolder, 'linux')).toEqual([])
    expect(machineFolders([], 'not notes', isFolder, 'linux')).toEqual([])
  })

  test('two folders with the same last part are told apart by the part before it, and the root of the disk is named as it is', () => {
    const notes = { a: { cwd: '/work/site', at: 2 }, b: { cwd: '/work/old/site', at: 1 }, c: { cwd: '/', at: 0 } }
    expect(machineFolders([], notes, isFolder, 'linux').map((f) => f.name)).toEqual(['work/site', 'old/site', '/'])
  })

  test('are no more than a machine reports, though more of them are there', () => {
    const notes = Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`codex:${i}`, { cwd: `/work/p${i}`, at: i }]))
    const listed = machineFolders([], notes, () => true, 'linux')
    expect(listed).toHaveLength(MACHINE_FOLDERS_MOST)
    expect(listed[0]!.path).toBe('/work/p69')
  })

  test('on Windows a folder is the same in any capitals and with either stroke', () => {
    const notes = { a: { cwd: 'C:\\Work\\Site', at: 1 }, b: { cwd: 'c:/work/site/', at: 2 }, c: { cwd: 'D:\\', at: 0 } }
    expect(machineFolders([], notes, () => true, 'win32')).toEqual([
      { path: 'c:/work/site', name: 'site', at: 2 },
      { path: 'D:\\', name: 'D:\\', at: 0 },
    ])
  })
})

describe.skipIf(process.platform === 'win32')('a run It starts for a workspace', () => {
  let scratch: string
  let folder: string
  beforeEach(() => {
    scratch = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'it-started-')))
    folder = path.join(scratch, 'a project')
    mkdirSync(folder)
  })
  afterEach(() => rmSync(scratch, { recursive: true, force: true }))

  /** A stand-in for an agent app: it writes down how it was run and what it was given, and ends as it is told to. */
  function standIn(ends = 'exit 0') {
    const command = path.join(scratch, 'app')
    const log = path.join(scratch, 'ran.json')
    writeFileSync(
      command,
      `#!/bin/sh\ninput=$(cat)\nnode -e 'const e = process.env; require("fs").writeFileSync(process.argv[1], JSON.stringify({ args: process.argv.slice(3), cwd: process.cwd(), input: process.argv[2], env: { IT_WORKSPACE: e.IT_WORKSPACE, IT_WORKSPACE_FOR: e.IT_WORKSPACE_FOR, IT_WORKSPACE_SESSION: e.IT_WORKSPACE_SESSION, IT_HARNESS: e.IT_HARNESS, IT_SESSION: e.IT_SESSION, IT_RUN: e.IT_RUN, CODEX_THREAD_ID: e.CODEX_THREAD_ID, CLAUDE_CODE_SESSION_ID: e.CLAUDE_CODE_SESSION_ID } }))' '${log}' "$input" "$@"\n${ends}\n`,
    )
    chmodSync(command, 0o755)
    return { command, ran: () => (existsSync(log) ? JSON.parse(readFileSync(log, 'utf8')) : null) }
  }

  test('is run in the folder chosen, with the prompt on its input, the workspace in its environment, and none of the conversation It was itself started from', async () => {
    const before = { ...process.env }
    try {
      Object.assign(process.env, {
        CODEX_THREAD_ID: 'outer-thread',
        CLAUDE_CODE_SESSION_ID: 'outer-claude',
        IT_HARNESS: 'codex',
        IT_SESSION: 'outer-thread',
        IT_WORKSPACE: 'wouterouterouterouter',
      })
      for (const harness of ['codex', 'claude-code'] as const) {
        const app = standIn()
        const how = started(
          starting(harness, { ...has, folder, isFolder: undefined, platform: process.platform, text: PROMPT, command: app.command, mode: null }),
        )
        expect(await carryOn(how, folder, { harness, session: how.session, run: `run-${harness}`, workspace: W }, { env: harnessEnv() })).toBeNull()
        const ran = app.ran()
        expect(ran.cwd, harness).toBe(folder)
        expect(ran.input, harness).toBe(how.input)
        expect(ran.args.join(' '), harness).not.toContain('s3cret')
        expect(ran.env.IT_WORKSPACE).toBe(W)
        expect(ran.env.IT_WORKSPACE_FOR).toBe(harness)
        expect(ran.env.IT_RUN).toBe(`run-${harness}`)
        expect(ran.env.CODEX_THREAD_ID).toBeUndefined()
        expect(ran.env.CLAUDE_CODE_SESSION_ID).toBeUndefined()
        if (harness === 'claude-code') {
          // Its id is known before it begins, and said as every reopened run says its conversation
          expect([ran.env.IT_HARNESS, ran.env.IT_SESSION, ran.env.IT_WORKSPACE_SESSION]).toEqual(['claude-code', how.session, how.session])
        } else {
          // Codex chooses its own: nothing names a conversation, which its own mark would otherwise be overruled by
          expect([ran.env.IT_HARNESS, ran.env.IT_SESSION, ran.env.IT_WORKSPACE_SESSION]).toEqual([undefined, undefined, undefined])
        }
        rmSync(path.join(scratch, 'ran.json'))
      }
    } finally {
      for (const k of Object.keys(process.env)) if (!(k in before)) delete process.env[k]
      Object.assign(process.env, before)
    }
  })

  test('is not ended at fifteen minutes while it is heard of, is ended once nothing has been heard of it for its quiet, and is ended at its most however much it is heard of', async () => {
    const how = started(starting('pi', { ...has, folder, isFolder: undefined, platform: process.platform, text: PROMPT, command: standIn('sleep 30').command }))
    const marks = { harness: 'pi', run: 'run-quiet', workspace: W }
    // Heard of all along: ended only at its most
    let over = 0
    const t0 = Date.now()
    expect(await carryOn(how, folder, marks, { patience: 1500, quiet: { ms: 300, heard: () => Date.now() }, overtime: () => over++ })).toBe(
      'Pi had not finished in a minute',
    )
    expect(Date.now() - t0).toBeGreaterThanOrEqual(1400)
    expect(over).toBe(1)
    // Heard of once, at its start: ended once its quiet is over
    const t1 = Date.now()
    const heardAt = Date.now()
    expect(await carryOn(how, folder, { ...marks, run: 'run-quiet-2' }, { patience: 60_000, quiet: { ms: 400, heard: () => heardAt } })).toBe(
      'Pi had said nothing through It for a minute',
    )
    expect(Date.now() - t1).toBeLessThan(5000 + 7000)
  }, 30_000)

  test('a stop ends it at once, and says it was stopped', async () => {
    const how = started(
      starting('opencode', { ...has, folder, isFolder: undefined, platform: process.platform, text: PROMPT, command: standIn('sleep 30').command }),
    )
    const stop = new AbortController()
    setTimeout(() => stop.abort(), 300)
    expect(
      await carryOn(how, folder, { harness: 'opencode', run: 'run-stop', workspace: W }, { ...startedPatience(() => Date.now()), signal: stop.signal }),
    ).toBe('it was stopped')
  })

  test('what it left in its group is known for its own by the workspace, where its conversation had no id, and is ended with it', async () => {
    // A stand-in that leaves a command running in its group and ends well, as a turn that started a server does
    const app = standIn('sleep 30 &\nexit 0')
    const how = started(
      starting('codex', { ...has, folder, isFolder: undefined, platform: process.platform, text: PROMPT, command: app.command, mode: 'full-access' }),
    )
    let pid = 0
    let since: string | undefined
    expect(
      await carryOn(
        how,
        folder,
        { harness: 'codex', workspace: W },
        {
          began: (p, s) => {
            pid = p
            since = s
          },
        },
      ),
    ).toBeNull()
    expect(pid).toBeGreaterThan(0)
    // The run's leader is gone, and what is left in its group carries no conversation's marks: only the workspace says it is the run's.
    // Told neither, It cannot say whose it is, and leaves it alone
    expect(await endTree(pid, since!, { harness: 'codex', told: SINCE_TOLD })).toBe('unknown')
    expect(await endTree(pid, since!, { harness: 'codex', workspace: W, told: SINCE_TOLD })).toBe('ended')
    expect(identity([pid]).size).toBe(0)
  }, 20_000)

  test('started limits are an hour of quiet and eight hours at most, said as such', () => {
    expect(STARTED_LIMITS).toEqual({ quietMs: 3_600_000, mostMs: 28_800_000 })
    const limits = startedPatience(() => 5)
    expect([limits.patience, limits.quiet.ms, limits.quiet.heard()]).toEqual([28_800_000, 3_600_000, 5])
    expect([inWords(3_600_000), inWords(28_800_000), inWords(30 * 60_000), inWords(60_000), inWords(200)]).toEqual([
      'an hour',
      '8 hours',
      '30 minutes',
      'a minute',
      'a minute',
    ])
  })
})
