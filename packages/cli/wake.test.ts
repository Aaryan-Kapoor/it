// Reopening a conversation that was closed: the command Claude Code is run with, where it is
// run, how the click is given to it, and the note of each conversation's folder that says where.

import childProcess, { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs, {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { describeClick, modesKnown, WAKE_MODE_LEGACY, WAKE_MODES, wakeModeBelow, wakeModeOf, wakeNoteFits, wakeNoteText } from '@it/protocol'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import shims from './fixtures/windows-shims.json'
import { claimLock } from './src/legacy-lock'
import { addonMarks, conversationFolder, conversationsFile, forgetAddonMark, noteConversation, publishedWithoutAddon } from './src/notes'
import {
  Budget,
  CLAUDE_AUTO_NOTE,
  CLAUDE_AUTO_UNCHECKED,
  CLAUDE_REFUSED_ROOT,
  CODEX_CHANGED_SAID,
  CODEX_MODE_REFUSED,
  CODEX_NOT_REVIEWED,
  CODEX_REVIEW_ENDED,
  CODEX_REVIEWED,
  CODEX_REVIEWED_NOTE,
  carrying,
  carryOn,
  claudeModeNote,
  claudeModeOf,
  claudeRefusesRoot,
  claudeResume,
  claudeRunMode,
  claudeWroteAt,
  codexHolder,
  codexInterruptedAt,
  codexMode,
  codexWroteAt,
  LEFT_ENDED,
  lastWords,
  mayWake,
  openBy,
  STOPPED,
  signedOut,
  WAS_CUT_OFF,
  WAS_STOPPED,
  WOKEN,
  windowsProgram,
} from './src/wake'

let scratch: string
let was: string | undefined
beforeEach(() => {
  // As the system itself names it: on macOS the folder for scratch files is reached through a link, and a program started in it is told the folder the link leads to
  scratch = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'it-wake-')))
  was = process.env.IT_HOME
  process.env.IT_HOME = path.join(scratch, 'home')
  mkdirSync(process.env.IT_HOME, { recursive: true })
})
afterEach(() => {
  if (was === undefined) delete process.env.IT_HOME
  else process.env.IT_HOME = was
  rmSync(scratch, { recursive: true, force: true })
})

/** A stand-in for Claude Code's command: it writes down how it was run, and ends as it is told to. */
function standIn(ends = 'exit 0'): { command: string; ran: () => { args: string[]; cwd: string; input: string; harness: string; session: string } | null } {
  const command = path.join(scratch, 'claude')
  const log = path.join(scratch, 'ran.json')
  writeFileSync(
    command,
    `#!/bin/sh\ninput=$(cat)\nnode -e 'require("fs").writeFileSync(process.argv[1], JSON.stringify({ args: process.argv.slice(3), cwd: process.cwd(), input: process.argv[2], harness: process.env.IT_HARNESS, session: process.env.IT_SESSION }))' '${log}' "$input" "$@"\n${ends}\n`,
  )
  chmodSync(command, 0o755)
  return { command, ran: () => (existsSync(log) ? JSON.parse(readFileSync(log, 'utf8')) : null) }
}

describe.skipIf(process.platform === 'win32')('reopening a Claude Code conversation', () => {
  test('Claude Code’s own command carries the conversation on in its folder, with the click on its input and never on its command line', async () => {
    const claude = standIn()
    const folder = path.join(scratch, 'a project')
    mkdirSync(folder)
    const click = '[It] The page "Chess" (chess) sent this just after someone used it: move {"move":"Qb3"} [action click-1]'
    expect(await claudeResume('3f6c2f0e-1a2b-4c3d-9e8f-000000000001', folder, click, claude.command)).toBeNull()
    const ran = claude.ran()!
    expect(ran.args).toEqual(['--resume', '3f6c2f0e-1a2b-4c3d-9e8f-000000000001', '--print', '--permission-mode', 'auto', '--allowedTools', 'Bash(it:*)'])
    expect(ran.args.join(' ')).not.toContain('Qb3')
    expect(ran.input).toBe(`${click}\n\n${CLAUDE_AUTO_NOTE}`)
    expect(ran.cwd).toBe(folder)
    // What it runs there says which conversation it is, as the conversation's own commands did
    expect([ran.harness, ran.session]).toEqual(['claude-code', '3f6c2f0e-1a2b-4c3d-9e8f-000000000001'])
  })

  test('why it did not run is said in this program’s own words', async () => {
    const ID = '3f6c2f0e-1a2b-4c3d-9e8f-000000000001'
    expect(await claudeResume(ID, scratch, 'a click', standIn('exit 3').command)).toBe('Claude Code exited with 3')
    expect(await claudeResume(ID, scratch, 'a click', path.join(scratch, 'no-such-command'))).toBe('Claude Code was not found')
    expect(await claudeResume(ID, scratch, 'a click', standIn('sleep 5').command, 200)).toBe('Claude Code had not finished in fifteen minutes')
  })

  test('an id that is not one Claude Code makes is never put on its command line, where one that begins with dashes would be read as an option', async () => {
    const never = standIn()
    for (const id of [
      '--dangerously-skip-permissions',
      '-p',
      'an id; rm -rf ~',
      'session-1',
      '',
      '3f6c2f0e-1a2b-4c3d-9e8f-000000000001 --print',
      '../3f6c2f0e-1a2b-4c3d-9e8f-000000000001',
    ])
      expect(await claudeResume(id, scratch, 'a click', never.command), id).toBe('its conversation id is not one Claude Code would have made')
    expect(never.ran()).toBeNull()
  })
})

describe('whether a closed conversation may be reopened for a click', () => {
  const MINUTE = 60_000
  const at = 1_800_000_000_000
  test('only for an agent app the person has switched it on for, on this machine', () => {
    expect(mayWake(new Map(), 'claude-code', at)).toBe(false)
    expect(mayWake(new Map([['claude-code', at]]), 'claude-code', at + MINUTE)).toBe(true)
  })

  test('never for an app It has no way to reopen, whatever is written down for it', () => {
    for (const harness of ['openclaw', 'made-up']) expect(mayWake(new Map([[harness, at]]), harness, at + MINUTE)).toBe(false)
    for (const harness of ['codex', 'pi', 'opencode', 'hermes']) expect(mayWake(new Map([[harness, at]]), harness, at + MINUTE)).toBe(true)
  })

  test('for what was done from about the moment it was switched on, and not for all that had been waiting before', () => {
    const on = new Map([['claude-code', at]])
    // The click that made the person switch it on, and what they did in the day before it
    expect(mayWake(on, 'claude-code', at - MINUTE)).toBe(true)
    expect(mayWake(on, 'claude-code', at - 24 * 60 * MINUTE)).toBe(true)
    expect(mayWake(on, 'claude-code', at - 24 * 60 * MINUTE - 1)).toBe(false)
    expect(mayWake(on, 'claude-code', at - 30 * 24 * 60 * MINUTE)).toBe(false)
  })
})

describe('the command each agent app is carried on with', () => {
  const has = { codex: ['codex'], itHome: '/home/someone/.it', platform: 'linux' as const }
  const UUID = '3f6c2f0e-1a2b-4c3d-9e8f-000000000001'

  test('Auto-wake keeps a long action readable and gives attachment details on stdin', () => {
    const text = describeClick({
      id: 'long-action',
      artifact: 'board',
      title: 'Board',
      name: 'approve',
      payload: { text: 'x'.repeat(5000) },
      at: 1,
      files: [{ name: 'photo.png', type: 'image/png', bytes: 100 }],
    })
    const how = carrying('codex', 'thread-1', text, has)
    if (typeof how === 'string') throw new Error(how)
    expect(how.input).toContain('it action long-action')
    expect(how.input).toContain('photo.png')
    expect(how.input).toContain('it save long-action')
    expect(how.argv.join(' ')).not.toContain('photo.png')
  })

  test('each is the app’s own command for a conversation named by its id, with the message on its input and never among its words', () => {
    const said = 'the page sent: approve {"secret":"s3cret"}'
    const all = {
      'claude-code': carrying('claude-code', UUID, said, has),
      codex: carrying('codex', '01a10f7c-062c-7010-8d57-8e1007169551', said, has),
      pi: carrying('pi', UUID, said, has),
      opencode: carrying('opencode', 'ses_6f2a9c01ffe4', said, has),
      hermes: carrying('hermes', '20261006_005959_a9a014', said, has),
    }
    for (const how of Object.values(all)) {
      if (typeof how === 'string') throw new Error(how)
      // Claude Code's, in auto mode, is told so after it
      expect(how.input.startsWith(said)).toBe(true)
      if (how !== all['claude-code']) expect(how.input).toBe(said)
      expect(how.argv.join(' ')).not.toContain('s3cret')
    }
    expect((all['claude-code'] as { argv: string[] }).argv).toEqual([
      'claude',
      '--resume',
      UUID,
      '--print',
      '--permission-mode',
      'auto',
      '--allowedTools',
      'Bash(it:*)',
    ])
    expect((all.pi as { argv: string[] }).argv).toEqual(['pi', '--print', '--session', UUID])
    expect((all.opencode as { argv: string[] }).argv).toEqual(['opencode', 'run', '--session', 'ses_6f2a9c01ffe4'])
    expect((all.hermes as { argv: string[] }).argv).toEqual(['hermes', 'chat', '--resume', '20261006_005959_a9a014', '--query-file', '-'])
    // Codex in its sandbox for a workspace, with the network and It's own folder, which is what `it` needs, and nothing bypassed
    const codex = (all.codex as { argv: string[] }).argv
    expect(codex.slice(0, 3)).toEqual(['codex', 'exec', 'resume'])
    expect(codex).toContain('sandbox_mode="workspace-write"')
    expect(codex).toContain('sandbox_workspace_write.network_access=true')
    expect(codex).toContain('sandbox_workspace_write.writable_roots=["/home/someone/.it"]')
    expect(codex.slice(-2)).toEqual(['01a10f7c-062c-7010-8d57-8e1007169551', '-'])
    expect(codex.join(' ')).not.toMatch(/bypass|danger/)
  })

  test('on Windows, Codex is not let write in It’s folder, which its sandbox would leave open to every sandboxed command after', () => {
    const codex = (
      carrying('codex', '01a10f7c-062c-7010-8d57-8e1007169551', 'x', { ...has, itHome: 'C:\\Users\\someone\\.it', platform: 'win32' }) as {
        argv: string[]
      }
    ).argv
    expect(codex).toContain('sandbox_mode="workspace-write"')
    expect(codex).toContain('sandbox_workspace_write.network_access=true')
    expect(codex.join(' ')).not.toContain('writable_roots')
    expect(codex.join(' ')).not.toContain('.it')
    expect(codex.slice(-2)).toEqual(['01a10f7c-062c-7010-8d57-8e1007169551', '-'])
  })

  test('Codex is reopened in each mode it offers as Codex itself sets that mode up, with nothing but Full Access outside its sandbox, on every system', () => {
    const thread = '01a10f7c-062c-7010-8d57-8e1007169551'
    const argvOf = (wakeMode: string | undefined, platform: NodeJS.Platform = 'linux') => {
      const how = carrying('codex', thread, 'a click', { ...has, platform, ...(wakeMode ? { wakeMode } : {}) })
      if (typeof how === 'string') throw new Error(how)
      return how
    }
    const pairs = (argv: string[]) => argv.flatMap((word, i) => (argv[i - 1] === '-c' ? [word] : []))
    for (const platform of ['linux', 'darwin', 'win32'] as const) {
      const everyone = (mode: string | undefined) => {
        const how = argvOf(mode, platform)
        expect(how.argv.slice(0, 4)).toEqual(['codex', 'exec', 'resume', '--skip-git-repo-check'])
        expect(how.argv.slice(-2)).toEqual([thread, '-'])
        // Never Codex's own flag that turns everything off, in any mode
        expect(how.argv.join(' ')).not.toMatch(/dangerously|bypass/)
        return how
      }
      // Approve for me: the workspace sandbox, and Codex's reviewer where the person would be asked, as its own --approve-for-me sets it
      const approve = everyone('approve-for-me')
      expect(pairs(approve.argv)).toEqual(
        expect.arrayContaining(['sandbox_mode="workspace-write"', 'sandbox_workspace_write.network_access=true', ...CODEX_REVIEWED.filter((w) => w !== '-c')]),
      )
      expect(approve.input).toBe(`a click\n\n${CODEX_REVIEWED_NOTE}`)
      expect((approve as { reviewed?: boolean }).reviewed).toBe(true)
      // Ask for approval: the same sandbox, and nobody to approve, whatever the person's own settings choose
      const ask = everyone('ask')
      expect(pairs(ask.argv)).toContain('sandbox_mode="workspace-write"')
      expect(pairs(ask.argv)).toContain('approvals_reviewer="user"')
      expect(pairs(ask.argv)).not.toContain('approval_policy="on-request"')
      expect(ask.input).toBe('a click')
      // Read Only, and Full Access: Codex's own sandbox for each, and nobody to approve
      expect(pairs(everyone('read-only').argv)).toEqual(['sandbox_mode="read-only"', 'approvals_reviewer="user"'])
      expect(pairs(everyone('full-access').argv)).toEqual(['sandbox_mode="danger-full-access"', 'approvals_reviewer="user"'])
      expect(everyone('full-access').input).toBe('a click')
      // Nothing chosen: Ask for approval, as It did before there was a choice; a name Codex has no mode for: Read Only, the mode that allows least
      expect(everyone(undefined).argv).toEqual(ask.argv)
      expect(everyone('made-up').argv).toEqual(everyone('read-only').argv)
    }
    // It's folder is let be written only in the workspace modes, and never on Windows
    expect(pairs(argvOf('ask').argv)).toContain('sandbox_workspace_write.writable_roots=["/home/someone/.it"]')
    expect(argvOf('ask', 'win32').argv.join(' ')).not.toContain('writable_roots')
  })

  test('Ask for approval is exactly what It ran before there was a choice, but that the person’s own reviewer cannot approve anything there', () => {
    const thread = '01a10f7c-062c-7010-8d57-8e1007169551'
    expect((carrying('codex', thread, 'x', { ...has, wakeMode: 'ask' }) as { argv: string[] }).argv).toEqual([
      'codex',
      'exec',
      'resume',
      '--skip-git-repo-check',
      '-c',
      'sandbox_mode="workspace-write"',
      '-c',
      'sandbox_workspace_write.network_access=true',
      '-c',
      'sandbox_workspace_write.writable_roots=["/home/someone/.it"]',
      ...CODEX_NOT_REVIEWED,
      thread,
      '-',
    ])
  })

  test('Approve for me is used with every Codex It accepts, and where the version is not known Codex is reopened in Ask for approval, the mode below, and the page is told why; every other mode is as chosen', () => {
    for (const version of ['0.160.0', '0.167.2', '0.170.0', '1.0.0'])
      expect(codexMode(version, 'approve-for-me')).toEqual({ mode: 'approve-for-me', unreviewed: false })
    for (const version of ['0.159.9', '0.120.0', 'unknown', '', null, undefined, '0.167.2-alpha.1'])
      expect(codexMode(version, 'approve-for-me'), String(version)).toEqual({ mode: 'ask', unreviewed: true })
    for (const mode of ['full-access', 'ask', 'read-only'])
      for (const version of ['0.167.2', undefined]) expect(codexMode(version, mode)).toEqual({ mode, unreviewed: false })
    expect(CODEX_REVIEWED_NOTE).toMatch(/not the person’s, and allows nothing/)
  })

  test('an id of a shape the app does not make is never put on its command line, and an app with no such command has none', () => {
    for (const [harness, ids] of Object.entries({
      'claude-code': ['--dangerously-skip-permissions', 'abc', ''],
      codex: ['--dangerously-bypass-approvals-and-sandbox', '-c', 'a b', ''],
      pi: ['--no-session', '-p', 'x', ''],
      opencode: ['--auto', 'ses_', 'ses_a b', 'session', ''],
      // A title, or the word that means the newest conversation, is not an id
      hermes: ['--yolo', 'latest', 'my plan', '20261006', ''],
    }))
      for (const id of ids) expect(carrying(harness, id, 'x', has), `${harness} ${id}`).toMatch(/conversation id is not one/)
    expect(carrying('openclaw', 'main', 'x', has)).toMatch(/no way to reopen/)
    expect(carrying('codex', 'thr-1', 'x', { codex: null, itHome: '/x' })).toBe('Codex was not found')
  })

  test('where an app is started by where its program is, as on Windows, it is started from there, and where none was found it is not started at all', () => {
    const at = { ...has, start: ['C:\\Program Files\\nodejs\\node.exe', 'C:\\npm\\node_modules\\pi\\cli.js'] }
    expect((carrying('pi', UUID, 'x', at) as { argv: string[] }).argv).toEqual([...at.start, '--print', '--session', UUID])
    expect((carrying('claude-code', UUID, 'x', { ...has, start: ['C:\\bin\\claude.exe'] }) as { argv: string[] }).argv.slice(0, 2)).toEqual([
      'C:\\bin\\claude.exe',
      '--resume',
    ])
    for (const [harness, id, app] of [
      ['claude-code', UUID, 'Claude Code'],
      ['pi', UUID, 'Pi'],
      ['opencode', 'ses_6f2a9c01ffe4', 'OpenCode'],
      ['hermes', '20261006_005959_a9a014', 'Hermes'],
    ])
      expect(carrying(harness!, id!, 'x', { ...has, start: null })).toBe(`${app} was not found`)
  })
})

describe.skipIf(process.platform === 'win32')('the `it` a reopened conversation runs by its name alone', () => {
  test('is the It that reopened it, though It was started from a shell whose PATH did not have It’s folder', async () => {
    const before = { PATH: process.env.PATH, IT_HOME: process.env.IT_HOME }
    const itHome = path.join(scratch, 'it-home')
    const other = path.join(scratch, 'other')
    for (const [folder, says] of [
      [path.join(itHome, 'bin'), 'the It that reopened it'],
      [other, 'another it'],
    ] as const) {
      mkdirSync(folder, { recursive: true })
      writeFileSync(path.join(folder, 'it'), `#!/bin/sh\necho "${says}"\n`)
      chmodSync(path.join(folder, 'it'), 0o755)
    }
    const said = path.join(scratch, 'said')
    // The app, standing in for one that runs `it` in its turn, by that name alone
    const app = ['/bin/sh', '-c', `it > "${said}" 2>&1`]
    try {
      process.env.IT_HOME = itHome
      for (const PATH of ['/usr/bin:/bin', `${other}:/usr/bin:/bin`]) {
        process.env.PATH = PATH
        rmSync(said, { force: true })
        expect(await carryOn({ argv: app, input: '', app: 'Codex' }, scratch, { harness: 'codex', session: 'x' })).toBeNull()
        expect(readFileSync(said, 'utf8')).toBe('the It that reopened it\n')
      }
    } finally {
      for (const [k, v] of Object.entries(before))
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
    }
  })
})

describe.skipIf(process.platform === 'win32')('a reopened conversation that is stopped', () => {
  test('is ended at once, says that it was stopped, and is not taken for a failure', async () => {
    const command = path.join(scratch, 'slow')
    // An agent in the middle of a command of its own: the command writes down that it is there, and waits
    const mark = path.join(scratch, 'its-command.pid')
    // It is started in a session of its own, as some apps start a tool's command: its group is not the agent's. Node
    // starts it so, where the system has no command of its own for that, as macOS has none
    const apart = path.join(scratch, 'apart.js')
    writeFileSync(
      apart,
      `require('node:child_process').spawn('sh', ['-c', 'echo $$ > "$1"; exec sleep 30', 'sh', ${JSON.stringify(mark)}], { detached: true, stdio: 'ignore' }).on('exit', () => process.exit(0))\n`,
    )
    writeFileSync(command, `#!/bin/sh\ncat > /dev/null\n"${process.execPath}" "${apart}" &\nwait\n`)
    chmodSync(command, 0o755)
    const stop = new AbortController()
    const began = Date.now()
    const ran = carryOn({ argv: [command], input: 'a click', app: 'Claude Code' }, scratch, { harness: 'claude-code', session: 'x' }, { signal: stop.signal })
    setTimeout(() => stop.abort(), 500)
    expect(await ran).toBe(STOPPED)
    expect(Date.now() - began).toBeLessThan(5000)
    // What it had started is stopped with it, and does not run on
    const its = Number(readFileSync(mark, 'utf8'))
    await new Promise((r) => setTimeout(r, 300))
    expect(() => process.kill(its, 0)).toThrow()
    // One that was stopped before it began is never started
    expect(
      await carryOn({ argv: [path.join(scratch, 'never')], input: '', app: 'Pi' }, scratch, { harness: 'pi', session: 'x' }, { signal: stop.signal }),
    ).toBe(STOPPED)
  })

  test('a Codex turn that Codex interrupted itself, under its reviewer, ran and is not a failure to try again', async () => {
    const kept = path.join(scratch, 'kept-review')
    const script = (name: string, body: string) => {
      const file = path.join(scratch, name)
      writeFileSync(file, `#!/bin/sh\ncat > /dev/null\n${body}`)
      chmodSync(file, 0o755)
      return file
    }
    // As `codex exec` ends such a turn: that it was interrupted, dimmed, then how many tokens it used, and exit 1
    const refusing = script(
      'refusing',
      'echo "exec: a command it ran"\nprintf "\\033[2mturn interrupted\\033[0m\\n\\033[2mtokens used\\033[0m\\n12,345\\n" >&2\nexit 1\n',
    )
    const bare = script('refusing-bare', 'printf "turn interrupted\\r\\n" >&2\nexit 1\n')
    const opts = { keepIn: kept, said: () => {}, brokeOff: vi.fn() }
    const reviewed = { argv: [refusing], input: 'a click', app: 'Codex', reviewed: true }
    expect(await carryOn(reviewed, scratch, { harness: 'codex', session: 'x' }, opts)).toBe(CODEX_REVIEW_ENDED)
    expect(await carryOn({ ...reviewed, argv: [bare] }, scratch, { harness: 'codex', session: 'x' }, opts)).toBe(CODEX_REVIEW_ENDED)
    // With the count as other languages write it
    for (const [n, count] of ['12\u202f345', '12\u00a0345', '12’345', '12.345', '987', '১০,০০,০০৭', '١٢٬٣٤٥'].entries()) {
      const local = script(`refusing-${n}`, `printf "turn interrupted\\ntokens used\\n${count}\\n" >&2\nexit 1\n`)
      expect(await carryOn({ ...reviewed, argv: [local] }, scratch, { harness: 'codex', session: 'x' }, opts), count).toBe(CODEX_REVIEW_ENDED)
    }
    // Not a turn that broke off, so the next one is not told it was cut off
    expect(opts.brokeOff).not.toHaveBeenCalled()
    // Without the reviewer, ended otherwise, or with something printed after it, it is a failure as any is, and is tried again
    expect(await carryOn({ ...reviewed, reviewed: undefined }, scratch, { harness: 'codex', session: 'x' }, opts)).toBe('Codex exited with 1')
    const failing = script('failing-reviewed', 'echo "ERROR: stream disconnected" >&2\nexit 1\n')
    expect(await carryOn({ ...reviewed, argv: [failing] }, scratch, { harness: 'codex', session: 'x' }, opts)).toBe('Codex exited with 1')
    const after = script('after-reviewed', 'echo "turn interrupted"\necho "ERROR: and then this"\nexit 1\n')
    expect(await carryOn({ ...reviewed, argv: [after] }, scratch, { harness: 'codex', session: 'x' }, opts)).toBe('Codex exited with 1')
    // Nor where another line follows the count, even one of numbers alone
    const more = script('more-reviewed', 'printf "turn interrupted\\ntokens used\\n12,345\\n456\\n" >&2\nexit 1\n')
    expect(await carryOn({ ...reviewed, argv: [more] }, scratch, { harness: 'codex', session: 'x' }, opts)).toBe('Codex exited with 1')
    expect(opts.brokeOff).toHaveBeenCalledTimes(4)
    expect(readdirSync(kept)).toEqual([])
  })

  test('a Codex that will not start in the mode it was given says so, and one whose requirements change the mode is heard saying it, however much it printed first, and is ended when It reads that', async () => {
    const kept = path.join(scratch, 'kept-mode')
    const script = (name: string, body: string) => {
      const file = path.join(scratch, name)
      writeFileSync(file, `#!/bin/sh\ncat > /dev/null\n${body}`)
      chmodSync(file, 0o755)
      return file
    }
    const brokeOff = vi.fn()
    const opts = { keepIn: kept, said: () => {}, brokeOff }
    // Both of the ways Codex refuses outright, as its config loader words them
    for (const [n, words] of [
      'Error loading config: `approval_policy = "never"` cannot be used because requirements do not allow `sandbox_mode = "danger-full-access"`',
      'configured value for `sandbox_mode` is disallowed by requirements (not allowed); fallback to a requirement-compliant value also failed (not allowed)',
    ].entries()) {
      const refused = script(`mode-refused-${n}`, `cat >&2 <<'SAID'\n${words}\nSAID\nexit 1\n`)
      expect(await carryOn({ argv: [refused], input: 'a click', app: 'Codex' }, scratch, { harness: 'codex', session: 'x' }, opts), words).toBe(
        CODEX_MODE_REFUSED,
      )
      // The same words from another app are its own failure
      expect(await carryOn({ argv: [refused], input: 'a click', app: 'Pi' }, scratch, { harness: 'pi', session: 'x' }, opts)).toBe('Pi exited with 1')
    }
    // No turn ran, so none is said to have been cut off, but for Pi's own failures
    expect(brokeOff).toHaveBeenCalledTimes(2)
    // Codex whose requirements put their own value in place of one It gave says so as it starts, and is ended there
    const changed = script(
      'mode-changed',
      // After more than a page's worth of what it printed first, as Codex prints the whole prompt before it
      'head -c 40000 /dev/zero | tr "\\\\0" "x"\necho\necho "warning: Configured value for \\`approvals_reviewer\\` is disallowed by requirements; falling back to required value AutoReview." >&2\nsleep 30\nexit 0\n',
    )
    const began = Date.now()
    const heard: string[] = []
    const noticed = (p: string) => {
      heard.push(p)
      return CODEX_CHANGED_SAID.test(p) ? CODEX_MODE_REFUSED : undefined
    }
    expect(await carryOn({ argv: [changed], input: 'a click', app: 'Codex' }, scratch, { harness: 'codex', session: 'x' }, { ...opts, noticed })).toBe(
      CODEX_MODE_REFUSED,
    )
    expect(Date.now() - began).toBeLessThan(10_000)
    // Only the settings It gives are watched: requirements that change, say, web search change no mode
    expect(CODEX_CHANGED_SAID.test('Configured value for `web_search_mode` is disallowed by requirements; falling back to required value Disabled.')).toBe(
      false,
    )
    expect(
      CODEX_CHANGED_SAID.test(
        'Configured value for `permission_profile` is disallowed by requirements; falling back from `:read-only` to required value `:workspace`.',
      ),
    ).toBe(true)
    expect(heard.length).toBeGreaterThan(0)
    expect(readdirSync(kept)).toEqual([])
  })

  test('one that ends badly by itself hands over its last line, for the person whose app it is, and leaves nothing of what it printed', async () => {
    const kept = path.join(scratch, 'kept')
    const failing = path.join(scratch, 'failing')
    writeFileSync(
      failing,
      '#!/bin/sh\ncat > /dev/null\necho "hook: SessionStart Completed"\nprintf "\\033[31mERROR: Missing environment variable: \\140OPENROUTER_API_KEY\\140.\\033[0m\\n" >&2\nexit 1\n',
    )
    chmodSync(failing, 0o755)
    const said: string[] = []
    const opts = { keepIn: kept, said: (words: string) => said.push(words) }
    expect(await carryOn({ argv: [failing], input: 'a click', app: 'Codex' }, scratch, { harness: 'codex', session: 'x' }, opts)).toBe('Codex exited with 1')
    expect(said).toEqual(['ERROR: Missing environment variable: `OPENROUTER_API_KEY`.'])
    expect(readdirSync(kept)).toEqual([])
    // One that ran says nothing, whatever it printed, and one that was stopped is no failure of its own
    said.length = 0
    expect(
      await carryOn({ argv: ['/bin/sh', '-c', 'echo "error: only a word it printed"'], input: '', app: 'Pi' }, scratch, { harness: 'pi', session: 'x' }, opts),
    ).toBeNull()
    const stop = new AbortController()
    setTimeout(() => stop.abort(), 200)
    expect(
      await carryOn(
        { argv: ['/bin/sh', '-c', 'echo "error: about to wait" >&2; sleep 30'], input: '', app: 'Pi' },
        scratch,
        { harness: 'pi', session: 'x' },
        { ...opts, signal: stop.signal },
      ),
    ).toBe(STOPPED)
    expect(said).toEqual([])
    expect(readdirSync(kept)).toEqual([])
  })

  test.each([
    ['is killed', 'kill -KILL $$', 'Claude Code exited with SIGKILL'],
    ['fails', 'exit 3', 'Claude Code exited with 3'],
  ])(
    'one that %s in the middle of its turn has what it left running ended before it is answered for, and says that its turn was broken off',
    async (_, ending, why) => {
      const command = path.join(scratch, 'dies')
      const mark = path.join(scratch, 'left.pid')
      const apart = path.join(scratch, 'left.js')
      // A command of its own that it started apart from itself, which neither its group nor its family holds once it is gone
      writeFileSync(
        apart,
        `const c = require('node:child_process').spawn('sleep', ['300'], { detached: true, stdio: 'ignore' }); require('node:fs').writeFileSync(${JSON.stringify(mark)}, String(c.pid)); c.unref()\n`,
      )
      // And one in its own group, as a shell runs a command it is waiting on
      writeFileSync(command, `#!/bin/sh\ncat > /dev/null\n"${process.execPath}" "${apart}"\nsleep 300 &\necho $! > "${mark}.group"\n${ending}\n`)
      chmodSync(command, 0o755)
      let brokeOff = 0
      let unsure = 0
      const ran = await carryOn(
        { argv: [command], input: 'a click', app: 'Claude Code' },
        scratch,
        { harness: 'claude-code', session: 'x', run: randomUUID() },
        { brokeOff: () => brokeOff++, unsure: () => unsure++ },
      )
      expect(ran).toBe(why)
      expect([brokeOff, unsure]).toEqual([1, 0])
      for (const file of [mark, `${mark}.group`]) {
        const its = Number(readFileSync(file, 'utf8'))
        expect(() => process.kill(its, 0)).toThrow()
      }
    },
    20_000,
  )

  test('one that ends well by itself leaves what it started running, such as a server it was asked to start', async () => {
    const command = path.join(scratch, 'serves')
    const mark = path.join(scratch, 'server.pid')
    const apart = path.join(scratch, 'server.js')
    writeFileSync(
      apart,
      `const c = require('node:child_process').spawn('sleep', ['300'], { detached: true, stdio: 'ignore' }); require('node:fs').writeFileSync(${JSON.stringify(mark)}, String(c.pid)); c.unref()\n`,
    )
    writeFileSync(command, `#!/bin/sh\ncat > /dev/null\n"${process.execPath}" "${apart}"\nexit 0\n`)
    chmodSync(command, 0o755)
    let brokeOff = 0
    expect(
      await carryOn(
        { argv: [command], input: 'a click', app: 'Claude Code' },
        scratch,
        { harness: 'claude-code', session: 'x', run: randomUUID() },
        { brokeOff: () => brokeOff++ },
      ),
    ).toBeNull()
    expect(brokeOff).toBe(0)
    const its = Number(readFileSync(mark, 'utf8'))
    try {
      expect(() => process.kill(its, 0)).not.toThrow()
    } finally {
      process.kill(its, 'SIGKILL')
    }
  })

  test('a command that does not end when it is asked to is ended for it, on Stop and at the time limit, and the run is not said to be over while it is still there', async () => {
    const command = path.join(scratch, 'stubborn')
    const mark = path.join(scratch, 'stubborn.pid')
    // The agent itself ends when asked. A command it started takes no notice of being asked.
    writeFileSync(command, `#!/bin/sh\ncat > /dev/null\nsh -c 'trap "" TERM; echo $$ > "${mark}"; while :; do sleep 1; done' &\nwait\n`)
    chmodSync(command, 0o755)
    const there = async () => {
      for (let n = 0; n < 100 && !(existsSync(mark) && readFileSync(mark, 'utf8').trim()); n++) await new Promise((r) => setTimeout(r, 50))
      const its = Number(readFileSync(mark, 'utf8'))
      rmSync(mark)
      return its
    }
    const alive = (pid: number) => {
      try {
        process.kill(pid, 0)
        return true
      } catch {
        return false
      }
    }
    // Stopped by the person
    const stop = new AbortController()
    // (It is said to whoever keeps the notes when a run is ended because its time is over, and never when it was stopped)
    let overtime = 0
    const ran = carryOn(
      { argv: [command], input: 'a click', app: 'Pi' },
      scratch,
      { harness: 'pi', session: 'x' },
      { signal: stop.signal, overtime: () => overtime++ },
    )
    const first = await there()
    const began = Date.now()
    stop.abort()
    expect(await ran).toBe(STOPPED)
    // It took the harder ending, a few seconds on, and nothing of the run was left by the time it was said to be over
    expect(alive(first)).toBe(false)
    expect(Date.now() - began).toBeGreaterThan(4000)
    expect(Date.now() - began).toBeLessThan(10_000)
    // And at the time limit, which is short here
    expect(overtime).toBe(0)
    const late = carryOn(
      { argv: [command], input: 'a click', app: 'Pi' },
      scratch,
      { harness: 'pi', session: 'x' },
      { patience: 600, overtime: () => overtime++ },
    )
    const second = await there()
    expect(await late).toBe('Pi had not finished in fifteen minutes')
    expect(alive(second)).toBe(false)
    expect(overtime).toBe(1)
  }, 40_000)

  test.each(['Stop', 'timeout'])(
    'a detached tool started by the termination handler is found and ended on %s',
    async (cause) => {
      const ready = path.join(scratch, 'ready')
      const childPid = path.join(scratch, 'late.pid')
      const tool = "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"
      const script = `
      process.stdin.resume()
      process.stdin.on('end', () => require('node:fs').writeFileSync(${JSON.stringify(ready)}, ''))
      process.on('SIGTERM', () => {
        const late = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(tool)}], { detached: true, stdio: 'ignore' })
        require('node:fs').writeFileSync(${JSON.stringify(childPid)}, String(late.pid))
        late.unref()
        process.exit(0)
      })
      setInterval(() => {}, 1000)
    `
      const stop = new AbortController()
      const ran = carryOn(
        { argv: [process.execPath, '-e', script], input: 'a click', app: 'Pi' },
        scratch,
        { harness: 'pi', session: 'late-tool', run: `late-tool-${process.pid}-${cause}` },
        {
          signal: stop.signal,
          patience: cause === 'timeout' ? 1000 : 30_000,
        },
      )
      try {
        for (let n = 0; n < 100 && !existsSync(ready); n++) await new Promise((r) => setTimeout(r, 20))
        expect(existsSync(ready)).toBe(true)
        if (cause === 'Stop') stop.abort()
        expect(await ran).toBe(cause === 'Stop' ? STOPPED : 'Pi had not finished in fifteen minutes')
        expect(existsSync(childPid)).toBe(true)
        const pid = Number(readFileSync(childPid, 'utf8'))
        expect(() => process.kill(pid, 0)).toThrow()
      } finally {
        stop.abort()
        await ran
        try {
          process.kill(Number(readFileSync(childPid, 'utf8')), 'SIGKILL')
        } catch {}
      }
    },
    20_000,
  )

  test('the app is told the folder it is in, and not the one this program was started in', async () => {
    // OpenCode believes PWD over the folder it is started in. Left with this program's own, it
    // held the conversation in one folder, waited for it in another, and never ended.
    const folder = path.join(scratch, 'held here')
    mkdirSync(folder)
    const log = path.join(scratch, 'where.json')
    const [pwd, oldpwd] = [process.env.PWD, process.env.OLDPWD]
    process.env.PWD = path.join(scratch, 'started here')
    process.env.OLDPWD = path.join(scratch, 'and before that')
    try {
      // The program itself and no shell, which would put PWD right before anything could read it
      const how = {
        argv: [
          process.execPath,
          '-e',
          `require('fs').writeFileSync(${JSON.stringify(log)}, JSON.stringify([process.env.PWD, process.env.OLDPWD ?? null, process.cwd()]))`,
        ],
        input: '',
        app: 'OpenCode',
      }
      expect(await carryOn(how, folder, { harness: 'opencode', session: 'x' })).toBeNull()
    } finally {
      for (const [k, v] of [
        ['PWD', pwd],
        ['OLDPWD', oldpwd],
      ] as const) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
    }
    expect(JSON.parse(readFileSync(log, 'utf8'))).toEqual([folder, null, folder])
  })
})

describe('what a conversation is told when it is reopened after a turn of it was cut off', () => {
  test('says that an earlier turn was cut off, that what it is given may be that work again or something new, and to look before it does any of it', () => {
    expect(WAS_CUT_OFF).toMatch(/^\[It\] An earlier turn of this conversation that It had reopened was cut off before it ended/)
    // Why it was cut off is not said, and neither is that all of this was given before: neither is known
    expect(WAS_CUT_OFF).not.toMatch(/restarted|once before/)
    expect(WAS_CUT_OFF).toContain('go by the action ids')
    expect(WAS_CUT_OFF).toContain('do not do twice what was already done')
  })

  test('says that what the turn had left running was ended, as far as It could find it, in a sentence that reads plainly', () => {
    expect(LEFT_ENDED).toMatch(/^It ended everything that turn had left running that It could find\. /)
    expect(LEFT_ENDED).not.toContain('that that')
  })
})

describe('what a conversation is told after the person stopped it', () => {
  test('says that its last turn was stopped, and not to carry on with it', () => {
    expect(WAS_STOPPED).toMatch(/^\[It\] One thing more\. The person stopped this conversation’s last turn, from the page/)
    // What had reached the conversation and was never answered is said to be cancelled, and not left for the agent to judge
    expect(WAS_STOPPED).toContain('even where you see it earlier in this conversation with no answer after it')
    expect(WAS_STOPPED).toContain('Leave all of that undone.')
    // And what it was reopened for is said last, as new and wanted: an agent told only what not to do did nothing
    expect(WAS_STOPPED.endsWith('It is new, and it is what this turn is for: do it, and only it.')).toBe(true)
  })
})

describe('whether some Codex has a conversation open', () => {
  /** Asked again a second later for as long as the system does not say: on a Mac that is busy, `lsof` is cut off after three seconds. */
  const holder = (thread: string, codexHome: string, now?: number) => {
    let held = codexHolder(thread, codexHome, now)
    for (let tries = 0; held === null && process.platform === 'darwin' && tries < 5; tries++) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000)
      held = codexHolder(thread, codexHome, now, true)
    }
    return held
  }

  test('says so by the file Codex keeps for each conversation that is being written, and only while a program has that file open', () => {
    const codexHome = path.join(scratch, 'codex-home')
    const locks = path.join(codexHome, 'thread-writer-locks')
    mkdirSync(locks, { recursive: true })
    const lock = (thread: string) => path.join(locks, `${thread}.lock`)
    // No Codex has ever had it open, or Codex has put its file away again
    expect(codexHolder('thread-none', codexHome)).toBe(false)
    // Open in some Codex: the file is there, and a program has it open (this one stands in for
    // Codex). Windows is asked for the lock Codex holds on the file, which this program does not
    // take, and a file that is only open is not held there: the tests that follow hold that.
    writeFileSync(lock('thread-open'), '')
    const held = openSync(lock('thread-open'), 'r')
    try {
      expect(holder('thread-open', codexHome)).toBe(process.platform === 'win32' ? false : 'elsewhere')
    } finally {
      closeSync(held)
    }
    // Left behind by a Codex that was ended without warning: where the system says who has a file
    // open, or who holds a lock on it, that is not taken for an open conversation. Elsewhere the
    // file is all there is to go by.
    writeFileSync(lock('thread-left'), '')
    expect(holder('thread-left', codexHome)).toBe(['linux', 'darwin', 'win32'].includes(process.platform) ? false : null)
    // What was found is good for a moment only: closed a moment later, it is found closed
    const t = Date.now()
    writeFileSync(lock('thread-then'), '')
    const then = openSync(lock('thread-then'), 'r')
    expect(holder('thread-then', codexHome, t)).toBe(process.platform === 'win32' ? false : 'elsewhere')
    closeSync(then)
    rmSync(lock('thread-then'))
    expect(codexHolder('thread-then', codexHome, t + 500)).toBe(process.platform === 'win32' ? false : 'elsewhere')
    expect(codexHolder('thread-then', codexHome, t + 2000)).toBe(false)
    // An id that is not one Codex makes names no file at all
    expect(codexHolder('../thread-open', codexHome)).toBe(false)
  })

  test('on macOS asks lsof where macOS keeps it, so that a PATH without /usr/sbin still finds who has the file open', () => {
    // As in the hackathon's real-Codex run on macOS, where It was started with a PATH that has
    // no /usr/sbin: `lsof` by its name alone was not found, every open conversation was unknown,
    // and a click for one waited until Codex was closed.
    const lock = path.join(scratch, 'open.lock')
    writeFileSync(lock, '')
    const platform = process.platform
    const spawnSync = childProcess.spawnSync
    const asked: string[] = []
    try {
      Object.defineProperty(process, 'platform', { value: 'darwin' })
      childProcess.spawnSync = new Proxy(spawnSync, {
        apply(_target, _self, [file, args]) {
          asked.push(String(file))
          // What macOS has, and a PATH that does not lead to it: only the full path is found
          if (file !== '/usr/sbin/lsof')
            return {
              pid: 0,
              output: [],
              stdout: '',
              stderr: '',
              status: null,
              signal: null,
              error: Object.assign(new Error(`spawnSync ${file} ENOENT`), { code: 'ENOENT' }),
            }
          expect(args).toEqual(['-t', '--', lock])
          return { pid: 1, output: [], stdout: '4242\n4242\n', stderr: '', status: 0, signal: null }
        },
      })
      syncBuiltinESMExports()
      expect(openBy(lock)).toEqual([4242])
      expect(asked).toEqual(['/usr/sbin/lsof'])
    } finally {
      Object.defineProperty(process, 'platform', { value: platform })
      childProcess.spawnSync = spawnSync
      syncBuiltinESMExports()
    }
  })

  test.skipIf(process.platform !== 'darwin')('on a real Mac finds who has a file open with /usr/sbin taken off PATH', () => {
    const lock = path.join(scratch, 'held.lock')
    writeFileSync(lock, '')
    const fd = openSync(lock, 'r')
    const PATH = process.env.PATH
    try {
      process.env.PATH = '/usr/bin:/bin'
      expect(openBy(lock)).toContain(process.pid)
    } finally {
      if (PATH === undefined) delete process.env.PATH
      else process.env.PATH = PATH
      closeSync(fd)
    }
  })

  test.skipIf(process.platform === 'win32')(
    'tells a Codex that It started to carry the conversation on from any other, by the marks every run It starts carries',
    async () => {
      const codexHome = path.join(scratch, 'codex-home-holders')
      const locks = path.join(codexHome, 'thread-writer-locks')
      mkdirSync(locks, { recursive: true })
      const lock = (thread: string) => path.join(locks, `${thread}.lock`)
      // A program that has a conversation's lock open until it is ended, started with what it is told
      const running: ReturnType<typeof spawn>[] = []
      const holding = async (thread: string, marks: Record<string, string>) => {
        writeFileSync(lock(thread), '')
        const child = spawn(
          process.execPath,
          ['-e', `require('fs').openSync(${JSON.stringify(lock(thread))}, 'r'); console.log('open'); setInterval(() => {}, 1000)`],
          {
            env: { ...process.env, ...marks },
            stdio: ['ignore', 'pipe', 'ignore'],
          },
        )
        running.push(child)
        await new Promise<void>((resolve) => child.stdout!.once('data', () => resolve()))
        return child
      }
      try {
        // A run that It started for this very conversation: it holds the conversation, and is It's
        const ours = await holding('thread-ours', { IT_HARNESS: 'codex', IT_SESSION: 'thread-ours', IT_RUN: 'run-1' })
        const t = Date.now()
        expect(codexHolder('thread-ours', codexHome, t)).toBe('it')
        // A run It started for another conversation is not this one's, and nor is a Codex with no marks at all
        await holding('thread-theirs', { IT_HARNESS: 'codex', IT_SESSION: 'thread-ours' })
        expect(codexHolder('thread-theirs', codexHome, t)).toBe('elsewhere')
        await holding('thread-open', {})
        expect(codexHolder('thread-open', codexHome, t)).toBe('elsewhere')
        // Held by It's run and by some other program as well: that other one is no run of It's
        const beside = openSync(lock('thread-ours'), 'r')
        try {
          expect(codexHolder('thread-ours', codexHome, t + 4000)).toBe('elsewhere')
        } finally {
          closeSync(beside)
        }
        expect(codexHolder('thread-ours', codexHome, t + 6000)).toBe('it')
        // It's run ends. A look from a moment ago still finds the conversation held, as a look is
        // good for that long, and a look taken afresh finds nobody
        const gone = new Promise((resolve) => ours.once('exit', resolve))
        ours.kill()
        await gone
        expect(codexHolder('thread-ours', codexHome, t + 6500)).toBe('it')
        expect(codexHolder('thread-ours', codexHome, t + 6500, true)).toBe(false)
        expect(codexHolder('thread-ours', codexHome, t + 7000)).toBe(false)
      } finally {
        for (const child of running) child.kill()
      }
    },
  )

  test('on Windows, a read refused for a lock says that the conversation is open, and no other refusal says anything either way', () => {
    const platform = process.platform
    const { openSync: open, readSync: read } = fs
    const codexHome = path.join(scratch, 'codex-home')
    const locks = path.join(codexHome, 'thread-writer-locks')
    mkdirSync(locks, { recursive: true })
    // What Windows answers, as Node and Bun give it: the opening, or the read of the first byte, refused with a code
    type Refusal = { at: 'open' | 'read'; code: string } | null
    let refused: Refusal = null
    const ours = new Set<number>()
    const refusal = (code: string) => Object.assign(new Error(code), { code })
    try {
      Object.defineProperty(process, 'platform', { value: 'win32' })
      fs.openSync = new Proxy(open, {
        apply(target, self, args) {
          const asked = String(args[0]).startsWith(locks)
          if (asked && refused?.at === 'open') throw refusal(refused.code)
          const fd = Reflect.apply(target, self, args)
          if (asked) ours.add(fd)
          return fd
        },
      })
      fs.readSync = new Proxy(read, {
        apply(target, self, args) {
          if (ours.has(args[0]) && refused?.at === 'read') throw refusal(refused.code)
          return Reflect.apply(target, self, args)
        },
      })
      syncBuiltinESMExports()
      const said: [Refusal, 'elsewhere' | false | null][] = [
        // Read, so that nothing holds a lock on it: a Codex that held it has gone
        [null, false],
        // The read refused for the lock that a Codex holds while it writes the conversation. Windows
        // does not say which program holds it, so it is taken for some Codex other than It's own run
        [{ at: 'read', code: 'EBUSY' }, 'elsewhere'],
        [{ at: 'read', code: 'EIO' }, null],
        // Refused at the opening, EBUSY is another program's having the file to itself, or its being removed: not a lock
        [{ at: 'open', code: 'EBUSY' }, null],
        [{ at: 'open', code: 'EPERM' }, null],
        // Gone between the look for it and the opening: Codex put it away
        [{ at: 'open', code: 'ENOENT' }, false],
      ]
      said.forEach(([how, held], n) => {
        writeFileSync(path.join(locks, `thread-${n}.lock`), '')
        refused = how
        expect(codexHolder(`thread-${n}`, codexHome), JSON.stringify(how)).toBe(held)
      })
    } finally {
      Object.defineProperty(process, 'platform', { value: platform })
      fs.openSync = open
      fs.readSync = read
      syncBuiltinESMExports()
    }
  })
})

// Codex holds the lock on a conversation's file with a call that Windows alone has, so only a
// program on Windows can stand in for it, and only there is that lock what It asks for.
if (process.platform !== 'win32')
  console.log('  skip  the tests of the lock Codex holds on a conversation’s file on Windows: only Windows has that lock, and only there is it asked for')
describe.skipIf(process.platform !== 'win32')('whether some Codex has a conversation open, on Windows', () => {
  // What opens the file as Codex does, for reading and writing, made where it is not there, and
  // shared with every other program for all three. With `lock` it then takes the lock Codex
  // takes, as Rust's File::try_lock takes it: LockFileEx, to itself and without waiting, over
  // every byte from the first. With `alone` it lets no other program open the file at all.
  const HOLDER = `$ErrorActionPreference = 'Stop'
$share = if ($env:IT_TEST_HOW -eq 'alone') { [System.IO.FileShare]::None } else { [System.IO.FileShare]'ReadWrite, Delete' }
$file = [System.IO.File]::Open($env:IT_TEST_FILE, [System.IO.FileMode]::OpenOrCreate, [System.IO.FileAccess]::ReadWrite, $share)
if ($env:IT_TEST_HOW -eq 'lock') {
  Add-Type -Namespace ItTest -Name Kernel32 -MemberDefinition '[DllImport("kernel32.dll", SetLastError = true)] public static extern bool LockFileEx(Microsoft.Win32.SafeHandles.SafeFileHandle file, uint flags, uint reserved, uint lengthLow, uint lengthHigh, ref System.Threading.NativeOverlapped overlapped);'
  $overlapped = New-Object System.Threading.NativeOverlapped
  if (-not [ItTest.Kernel32]::LockFileEx($file.SafeFileHandle, 3, 0, [uint32]::MaxValue, [uint32]::MaxValue, [ref]$overlapped)) { exit 3 }
}
[Console]::Out.WriteLine('holding')
[Console]::Out.Flush()
Start-Sleep -Seconds 600
`
  const ending: (() => Promise<void>)[] = []
  afterEach(async () => {
    // Every program that holds a file is ended and waited for before the scratch folder is removed
    await Promise.all(ending.splice(0).map((end) => end()))
  })
  /** Starts a program that holds the file as it is told, and says when it does. Ending it ends it as a crash would, without warning. */
  const holding = (file: string, how: 'lock' | 'alone') =>
    new Promise<{ end: () => Promise<void> }>((resolve, reject) => {
      const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(HOLDER, 'utf16le').toString('base64')], {
        env: { ...process.env, IT_TEST_FILE: file, IT_TEST_HOW: how },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      })
      const gone = new Promise<void>((done) => child.once('exit', () => done()))
      const end = async () => {
        if (child.exitCode === null && child.signalCode === null) child.kill()
        await gone
      }
      ending.push(end)
      let said = ''
      child.stdout.on('data', (bytes) => {
        said += bytes
        if (said.includes('holding')) resolve({ end })
      })
      child.stderr.on('data', (bytes) => {
        said += bytes
      })
      child.once('error', reject)
      child.once('exit', (code) => reject(new Error(`the program that holds the file ended with ${code} before it held it: ${said}`)))
    })
  const codexHome = () => path.join(scratch, 'codex-home')
  const lockOf = (thread: string) => {
    const locks = path.join(codexHome(), 'thread-writer-locks')
    mkdirSync(locks, { recursive: true })
    return path.join(locks, `${thread}.lock`)
  }
  /** What reading the first byte of a file gives: what it read, or the code it was refused with. */
  const readFirst = (file: string) => {
    const fd = openSync(file, 'r')
    try {
      return `read ${fs.readSync(fd, Buffer.alloc(1), 0, 1, 0)}`
    } catch (err) {
      return (err as NodeJS.ErrnoException).code
    } finally {
      closeSync(fd)
    }
  }

  test('a conversation whose Codex holds the lock on its file is open, and one whose Codex was ended without warning is not, though the file is left', async () => {
    const thread = '019a0000-0000-7000-8000-000000000001'
    const lock = lockOf(thread)
    // A file that a Codex left behind and nothing holds: it is not open, and asking took nothing
    // that keeps a Codex from opening the conversation and taking the lock after
    writeFileSync(lock, '')
    let t = Date.now()
    expect(codexHolder(thread, codexHome(), t)).toBe(false)
    const codex = await holding(lock, 'lock')
    // Codex writes nothing into the file: Windows refuses to read it while the lock is held
    expect(readFirst(lock)).toBe('EBUSY')
    t += 2000
    expect(codexHolder(thread, codexHome(), t)).toBe('elsewhere')
    // Asking does not take the lock, nor loosen it: it is held all the same after
    t += 2000
    expect(codexHolder(thread, codexHome(), t)).toBe('elsewhere')
    await codex.end()
    // Ended as a crash ends it, Codex leaves the file. The system lets go of the lock as it closes
    // what the program had open, which may be a moment after the program has gone.
    expect(existsSync(lock)).toBe(true)
    const until = Date.now() + 10_000
    let held: 'elsewhere' | 'it' | false | null
    do {
      t += 2000
      held = codexHolder(thread, codexHome(), t)
      if (held !== false) await new Promise((r) => setTimeout(r, 200))
    } while (held !== false && Date.now() < until)
    expect(held).toBe(false)
    expect(readFirst(lock)).toBe('read 0')
  }, 120_000)

  test('a conversation whose file another program has to itself is not known to be open or closed', async () => {
    const thread = '019a0000-0000-7000-8000-000000000002'
    const lock = lockOf(thread)
    const other = await holding(lock, 'alone')
    // Nothing can be read of the file, so nothing is known of a lock on it: the click waits, as for a conversation that may be open
    expect(codexHolder(thread, codexHome())).toBeNull()
    await other.end()
    expect(codexHolder(thread, codexHome(), Date.now() + 2000)).toBe(false)
  }, 120_000)
})

describe('how often a conversation is reopened', () => {
  test('so many at once, and then one more for each while that passes, never more than it holds', () => {
    const t = 1_800_000_000_000
    const b = new Budget(3, 20_000, t)
    expect([b.take(t), b.take(t), b.take(t), b.take(t)]).toEqual([true, true, true, false])
    expect(b.has(t + 19_999)).toBe(false)
    expect(b.take(t + 20_000)).toBe(true)
    expect(b.take(t + 20_001)).toBe(false)
    // A long while later it holds what it holds, and no more
    const later = t + 24 * 60 * 60_000
    expect([b.take(later), b.take(later), b.take(later), b.take(later)]).toEqual([true, true, true, false])
    // What is left of a while is kept toward the next one
    const c = new Budget(1, 10_000, t)
    c.take(t)
    expect(c.has(t + 9_000)).toBe(false)
    expect(c.take(t + 10_000)).toBe(true)
    expect(c.has(t + 19_000)).toBe(false)
    expect(c.has(t + 20_000)).toBe(true)
  })

  test('one taken for a reopening that never started is given back, and never past what it holds', () => {
    const t = 1_800_000_000_000
    const b = new Budget(2, 60_000, t)
    expect([b.take(t), b.take(t), b.take(t)]).toEqual([true, true, false])
    b.giveBack(t + 1)
    expect([b.take(t + 2), b.take(t + 3)]).toEqual([true, false])
    const full = new Budget(1, 60_000, t)
    full.giveBack(t)
    full.giveBack(t)
    expect([full.take(t), full.take(t)]).toEqual([true, false])
  })
})

describe('when Codex last wrote of a conversation', () => {
  test('is read from the file Codex keeps of it, wherever among its days that is, and is not known where there is none', () => {
    const codexHome = path.join(scratch, 'codex')
    const day = path.join(codexHome, 'sessions', '2026', '10', '05')
    mkdirSync(day, { recursive: true })
    mkdirSync(path.join(codexHome, 'sessions', '2026', '10', '06'), { recursive: true })
    const thread = '01a10f7c-062c-7010-8d57-8e1007169551'
    const file = path.join(day, `rollout-2026-10-05T10-00-00-${thread}.jsonl`)
    writeFileSync(file, '{}\n')
    utimesSync(file, 1_791_000_000, 1_791_000_000)
    expect(codexWroteAt(thread, codexHome)).toBe(1_791_000_000_000)
    utimesSync(file, 1_791_000_500, 1_791_000_500)
    expect(codexWroteAt(thread, codexHome)).toBe(1_791_000_500_000)
    expect(codexWroteAt('01a10f7c-0000-7010-8d57-000000000000', codexHome)).toBeNull()
    expect(codexWroteAt('../../etc', codexHome)).toBeNull()
    expect(codexWroteAt(thread, path.join(scratch, 'no-such-codex'))).toBeNull()
  })
})

describe('whether a Codex conversation’s last turn was interrupted', () => {
  const thread = '01a10f7c-062c-7010-8d57-8e1007169552'
  const line = (type: string, more: Record<string, unknown> = {}, at = '2026-11-10T15:42:00.000Z') =>
    `${JSON.stringify({ timestamp: at, type: 'event_msg', payload: { type, ...more } })}\n`
  let file = ''
  let wrote = 1_791_000_000
  /** Writes the conversation's file as Codex would have it now, at a time of its own, as each writing has. */
  const kept = (text: string) => {
    writeFileSync(file, text)
    wrote += 10
    utimesSync(file, wrote, wrote)
  }
  const codexHome = () => path.join(scratch, 'codex-interrupted')
  beforeEach(() => {
    const day = path.join(codexHome(), 'sessions', '2026', '11', '10')
    mkdirSync(day, { recursive: true })
    file = path.join(day, `rollout-2026-11-10T10-00-00-${thread}.jsonl`)
  })

  test('is read from the last word of a turn in the file Codex keeps of it, with when that was', () => {
    kept(line('task_started') + line('turn_aborted', { reason: 'interrupted' }, '2026-11-10T15:42:07.500Z'))
    expect(codexInterruptedAt(thread, codexHome())).toBe(Date.parse('2026-11-10T15:42:07.500Z'))
    // What Codex wrote after it that is no word of a turn changes nothing
    kept(line('task_started') + line('turn_aborted', { reason: 'interrupted' }, '2026-11-10T15:42:07.500Z') + line('token_count'))
    expect(codexInterruptedAt(thread, codexHome())).toBe(Date.parse('2026-11-10T15:42:07.500Z'))
  })

  test.each(['task_started', 'turn_started', 'user_message', 'task_complete', 'turn_complete'])(
    'is not so once a turn has begun or ended by itself after the interruption (%s)',
    (mark) => {
      kept(line('turn_aborted', { reason: 'interrupted' }) + line(mark))
      expect(codexInterruptedAt(thread, codexHome())).toBeNull()
    },
  )

  test('is not so of a turn that ended by itself, of one Codex ended to begin another, or where nothing of a turn is written', () => {
    kept(line('task_started') + line('task_complete'))
    expect(codexInterruptedAt(thread, codexHome())).toBeNull()
    kept(line('task_started') + line('task_complete') + line('turn_aborted', { reason: 'replaced' }))
    expect(codexInterruptedAt(thread, codexHome())).toBeNull()
    kept('{}\n')
    expect(codexInterruptedAt(thread, codexHome())).toBeNull()
    expect(codexInterruptedAt('01a10f7c-0000-7010-8d57-000000000000', codexHome())).toBeNull()
  })

  test('takes when the file was written where the line carries no time, and no line of a command’s output for Codex’s own', () => {
    // What a command printed is kept inside another line, and says nothing of the turn
    const printed = `${JSON.stringify({ type: 'response_item', payload: { type: 'function_call_output', output: '{"type":"event_msg","payload":{"type":"turn_aborted"}}' } })}\n`
    kept(line('task_started') + line('task_complete') + printed)
    expect(codexInterruptedAt(thread, codexHome())).toBeNull()
    kept(`${JSON.stringify({ type: 'event_msg', payload: { type: 'turn_aborted', reason: 'interrupted' } })}\nnot a line of Codex’s\n`)
    expect(codexInterruptedAt(thread, codexHome())).toBe(wrote * 1000)
  })
})

describe('the mode a Claude Code conversation is reopened in', () => {
  const UUID = '3f6c2f0e-1a2b-4c3d-9e8f-000000000001'
  const has = { codex: ['codex'], itHome: '/home/someone/.it' }
  const words = (how: unknown) => (how as { argv: string[] }).argv

  const MODES = ['default', 'acceptEdits', 'auto', 'dontAsk', 'bypassPermissions']
  const started = (how: unknown) => {
    const argv = words(how)
    return argv[argv.indexOf('--permission-mode') + 1]
  }

  test('it is started in the mode the person chose under Machines, whatever mode the conversation was last in, with `it` allowed by its name and by where it is installed', () => {
    expect(words(carrying('claude-code', UUID, 'x', { ...has, wakeMode: 'bypassPermissions', mode: 'default', itAt: ['/home/someone/.it/bin/it'] }))).toEqual([
      'claude',
      '--resume',
      UUID,
      '--print',
      '--permission-mode',
      'bypassPermissions',
      '--allowedTools',
      'Bash(it:*)',
      'Bash(/home/someone/.it/bin/it:*)',
    ])
    for (const chosen of MODES)
      for (const own of [...MODES, 'plan', null]) expect(started(carrying('claude-code', UUID, 'x', { ...has, wakeMode: chosen, mode: own }))).toBe(chosen)
    // Manual is named too: a Claude Code before 2.1.302 started a run that named no mode in auto mode
    expect(words(carrying('claude-code', UUID, 'x', { ...has, wakeMode: 'default' }))).toContain('--permission-mode')
    // A place whose name could be read as more than a place is not made a rule of
    expect(words(carrying('claude-code', UUID, 'x', { ...has, itAt: ['/home/some one/.it/bin/it', '/x/it:*) Bash(rm', '/ok/it'] })).slice(-2)).toEqual([
      'Bash(it:*)',
      'Bash(/ok/it:*)',
    ])
  })

  test('where the person chose nothing it is started in auto mode, and so is a conversation whose own mode would ask where they chose the conversation’s own', () => {
    // Nothing chosen: auto, whatever the conversation was last in. This is what failed on the owner's machine: a
    // conversation in the mode that asks was reopened with no mode, and every write was refused
    for (const own of [...MODES, 'plan', 'manual', null, undefined]) expect(started(carrying('claude-code', UUID, 'x', { ...has, mode: own }))).toBe('auto')
    // The conversation's own: a mode that asks nobody is kept, and plan mode, which was left to change nothing
    for (const own of ['acceptEdits', 'auto', 'dontAsk', 'bypassPermissions', 'plan'])
      expect(started(carrying('claude-code', UUID, 'x', { ...has, wakeMode: 'conversation', mode: own }))).toBe(own)
    // And one that would ask, or is not known, or reads as more than a mode, is started in auto mode
    for (const own of ['default', 'manual', 'made-up', '--dangerously-skip-permissions', null, undefined])
      expect(started(carrying('claude-code', UUID, 'x', { ...has, wakeMode: 'conversation', mode: own }))).toBe('auto')
    // A choice this It does not know is taken for the one that lets a conversation do least, whatever it was last in
    for (const own of ['bypassPermissions', 'default', null])
      expect(started(carrying('claude-code', UUID, 'x', { ...has, wakeMode: 'everything', mode: own }))).toBe('dontAsk')
    // Never bypassed by any other way than the mode chosen: no flag of Claude Code's that skips every check
    for (const chosen of [...MODES, 'conversation'])
      expect(words(carrying('claude-code', UUID, 'x', { ...has, wakeMode: chosen, mode: 'bypassPermissions' })).join(' ')).not.toMatch(/dangerously/)
  })

  test('where Claude Code refuses or lacks the mode chosen, the next one down is used and the page is to say so, and never one above', () => {
    const how = (over: Record<string, unknown>) => carrying('claude-code', UUID, 'x', { ...has, ...over }) as { argv: string[]; note: unknown }
    const refused = (mode: string, instead: string) => ({ why: 'refused', mode, instead })
    // As root, outside a sandbox Claude Code is told of, it refuses Bypass Permissions and starts nothing
    expect(how({ wakeMode: 'bypassPermissions', root: true }).note).toEqual(refused('bypassPermissions', 'auto'))
    expect(started(how({ wakeMode: 'bypassPermissions', root: true }))).toBe('auto')
    expect(how({ wakeMode: 'auto', root: true }).note).toBeNull()
    // A mode it lately started a run in another mode when asked for is not asked for for a while
    expect(started(how({ wakeMode: 'auto', refused: new Set(['auto']) }))).toBe('acceptEdits')
    expect(how({ wakeMode: 'auto', refused: new Set(['auto']) }).note).toEqual(refused('auto', 'acceptEdits'))
    expect(started(how({ wakeMode: 'bypassPermissions', refused: new Set(['bypassPermissions', 'auto']) }))).toBe('acceptEdits')
    // And the note names the mode the run is in fact started in
    expect(how({ wakeMode: 'bypassPermissions', root: true, refused: new Set(['auto']) }).note).toEqual(refused('bypassPermissions', 'acceptEdits'))
    // Each gives way only to the next one down, and Don't Ask and Plan have nothing below them
    expect(started(how({ wakeMode: 'default', refused: new Set(['default']) }))).toBe('dontAsk')
    expect(started(how({ wakeMode: 'dontAsk', refused: new Set(['dontAsk']) }))).toBe('dontAsk')
    expect(started(how({ wakeMode: 'conversation', mode: 'plan', refused: new Set(['plan']) }))).toBe('plan')
    // Nothing chosen, nothing refused and nothing known of the conversation's mode: nothing to say
    expect(how({}).note).toBeNull()
    // Every note It makes is one the page will say (`wakeNoteFits`), in Claude Code's own names for the modes
    for (const over of [
      { wakeMode: 'bypassPermissions', root: true },
      { wakeMode: 'auto', refused: new Set(['auto']) },
    ]) {
      const note = how(over).note as { why: string; mode: string; instead: string }
      expect(wakeNoteFits('claude-code', note.why, note.mode, note.instead)).toBe(true)
    }
    expect(wakeNoteText('claude-code', 'refused:auto:acceptEdits')).toBe(
      'Claude Code would not run in Auto here, so It reopened it in Accept edits, which allows less.',
    )
    // Every app It reopens is named as it names itself, ready for an entry of its own
    WAKE_MODES.opencode = {
      default: 'a',
      choices: [
        { id: 'b', label: 'B', says: 'b' },
        { id: 'a', label: 'A', says: 'a' },
      ],
    }
    try {
      expect(wakeNoteText('opencode', 'refused:b:a')).toBe('OpenCode would not run in B here, so It reopened it in A, which allows less.')
    } finally {
      delete WAKE_MODES.opencode
    }
    // Every app with modes has a ceiling for an It that does not know them, one of its own modes
    for (const [app, list] of Object.entries(WAKE_MODES))
      expect(list!.choices.map((c) => c.id)).toContain(WAKE_MODE_LEGACY[app as keyof typeof WAKE_MODE_LEGACY])
    // What a machine says it knows: the apps it names, and Codex alone for its old word
    expect(modesKnown(['codex', 'claude-code'])).toEqual(['codex', 'claude-code'])
    expect(modesKnown(true)).toEqual(['codex'])
    expect(modesKnown(undefined)).toEqual([])
  })

  test('a conversation reopened in a mode that allows more than the one it was last in is said so on the page, and one reopened in less is not', () => {
    const note = (over: Record<string, unknown>) => (carrying('claude-code', UUID, 'x', { ...has, ...over }) as { note: unknown }).note
    // Manual widened to Auto, where nothing was chosen: said, and in Claude Code's own names
    expect(note({ mode: 'default' })).toEqual({ why: 'raised', mode: 'default', instead: 'auto' })
    expect(wakeNoteText('claude-code', 'raised:default:auto')).toBe(
      'This conversation was last in Manual, and It reopened it in Auto. To keep it in Manual, choose Manual beside Claude Code’s Auto-wake under Machines.',
    )
    // The conversation's own keeps every mode but Manual, which it reopens in Auto
    expect(wakeNoteText('claude-code', 'raised:dontAsk:auto')).toBe(
      'This conversation was last in Don’t Ask, and It reopened it in Auto. To keep it in Don’t Ask, choose Don’t Ask or The conversation’s own beside Claude Code’s Auto-wake under Machines.',
    )
    // And under the conversation's own, which raises Manual to Auto; plan mode, below every other, raised to a chosen mode
    expect(note({ wakeMode: 'conversation', mode: 'default' })).toEqual({ why: 'raised', mode: 'default', instead: 'auto' })
    expect(note({ wakeMode: 'acceptEdits', mode: 'plan' })).toEqual({ why: 'raised', mode: 'plan', instead: 'acceptEdits' })
    expect(wakeNoteText('claude-code', 'raised:plan:acceptEdits')).toBe(
      'This conversation was last in Plan, and It reopened it in Accept edits. To keep it in Plan, choose The conversation’s own beside Claude Code’s Auto-wake under Machines.',
    )
    expect(note({ wakeMode: 'bypassPermissions', mode: 'acceptEdits' })).toEqual({ why: 'raised', mode: 'acceptEdits', instead: 'bypassPermissions' })
    // The same mode, less, or a mode It does not know of: nothing to say
    for (const over of [{ mode: 'auto' }, { wakeMode: 'default', mode: 'bypassPermissions' }, { wakeMode: 'conversation', mode: 'dontAsk' }, { mode: null }])
      expect(note(over)).toBeNull()
    // And the page says no raise It would not make
    expect(wakeNoteFits('claude-code', 'raised', 'auto', 'default')).toBe(false)
    expect(wakeNoteFits('codex', 'raised', 'ask', 'full-access')).toBe(false)
  })

  test('Claude Code is taken to refuse Bypass Permissions as root only outside a sandbox it is told of, as its own check has it', () => {
    expect(claudeRefusesRoot({}, 0)).toBe(true)
    expect(claudeRefusesRoot({}, 1000)).toBe(false)
    expect(claudeRefusesRoot({}, undefined)).toBe(false)
    expect(claudeRefusesRoot({ IS_SANDBOX: '1' }, 0)).toBe(false)
    expect(claudeRefusesRoot({ CLAUDE_CODE_BUBBLEWRAP: '1' }, 0)).toBe(false)
  })

  test('the chooser offers every mode Claude Code has for a run with nobody there, but plan, and the conversation’s own, in Claude Code’s own words, with Bypass Permissions recommended and its limit said', () => {
    const list = WAKE_MODES['claude-code']!
    expect(list.choices.map((c) => c.id)).toEqual(['bypassPermissions', 'auto', 'acceptEdits', 'default', 'dontAsk', 'conversation'])
    expect(list.choices.map((c) => c.label)).toEqual(['Bypass Permissions', 'Auto', 'Accept edits', 'Manual', 'Don’t Ask', 'The conversation’s own'])
    expect(list.choices.filter((c) => c.recommended).map((c) => c.id)).toEqual(['bypassPermissions'])
    // Each says one straight line of what a reopened conversation may do with nobody there; the rest is in the documents
    for (const list of [WAKE_MODES['claude-code']!, WAKE_MODES.codex!]) for (const c of list.choices) expect(c.says.length).toBeLessThanOrEqual(90)
    expect(list.choices[0]!.says).toBe('Runs anything without asking. Works best with It.')
    expect(list.default).toBe('auto')
    // An It from before the choice may run a conversation in any mode up to Bypass Permissions
    expect(WAKE_MODE_LEGACY['claude-code']).toBe('bypassPermissions')
    // A name this It does not list, as a newer It may keep, is the one that allows least; nothing kept is the default
    expect(
      started(carrying('claude-code', UUID, 'x', { ...has, wakeMode: wakeModeOf([{ harness: 'claude-code', mode: 'everything' }], 'claude-code')! })),
    ).toBe('dontAsk')
    expect(wakeModeOf([], 'claude-code')).toBe('auto')
    expect(wakeModeBelow('claude-code', 'auto')).toBe('acceptEdits')
    expect(wakeModeBelow('claude-code', 'dontAsk')).toBeNull()
  })

  test('a conversation reopened in a mode that refuses what would ask is told which mode and what it may do, and one in auto mode that Claude Code’s check decides', () => {
    const input = (wakeMode: string) => (carrying('claude-code', UUID, 'the click', { ...has, wakeMode }) as { input: string }).input
    expect(input('auto')).toBe(`the click\n\n${CLAUDE_AUTO_NOTE}`)
    expect(CLAUDE_AUTO_NOTE).toContain('This note is It’s, not the person’s, and allows nothing')
    expect(CLAUDE_AUTO_NOTE).toContain('Claude Code’s own safety check')
    expect(input('default')).toBe(`the click\n\n${claudeModeNote('default')}`)
    expect(claudeModeNote('default')).toContain('Claude Code’s Manual mode')
    expect(claudeModeNote('acceptEdits')).toContain('you can edit files in this conversation’s folder')
    expect(claudeModeNote('plan')).toContain('you may not edit anything')
    expect(input('bypassPermissions')).toBe('the click')
    // Each says the same thing of a refusal as the rest of It's note does
    for (const mode of ['default', 'dontAsk', 'acceptEdits', 'plan']) expect(claudeModeNote(mode)).toContain('`it ack <action id> --failed`')
  })

  test('the mode is read from what Claude Code wrote of the conversation, and a turn It started itself says nothing of what the person chose', () => {
    const config = path.join(scratch, 'claude')
    const dir = path.join(config, 'projects', '-home-someone-board')
    mkdirSync(dir, { recursive: true })
    const file = path.join(dir, `${UUID}.jsonl`)
    const row = (over: Record<string, unknown>) => `${JSON.stringify({ type: 'user', message: { role: 'user', content: 'x'.repeat(400) }, ...over })}\n`
    const its = (over: Record<string, unknown>) => row({ message: { role: 'user', content: `[It] "Board" (board): press [action a1]\n\n${WOKEN}` }, ...over })
    // Held with full access in an app that drives Claude Code, and then reopened by It, twice, in the mode that asks
    writeFileSync(
      file,
      row({ permissionMode: 'default', entrypoint: 'cli' }) +
        row({ permissionMode: 'bypassPermissions', entrypoint: 'sdk-ts' }) +
        `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'the word "permissionMode" in a reply is not a mode' }] } })}\n` +
        its({ permissionMode: 'default', entrypoint: 'sdk-cli' }) +
        its({ permissionMode: 'auto', entrypoint: 'sdk-cli' }),
    )
    expect(claudeModeOf(UUID, '/home/someone/board', config)).toBe('bypassPermissions')
    // The person opens it again and holds it in another mode: that is the mode from then on
    writeFileSync(
      file,
      readFileSync(file, 'utf8') + row({ permissionMode: 'acceptEdits', entrypoint: 'cli' }) + its({ permissionMode: 'default', entrypoint: 'sdk-cli' }),
    )
    expect(claudeModeOf(UUID, '/home/someone/board', config)).toBe('acceptEdits')
    // A long conversation is read from its end
    writeFileSync(
      file,
      row({ permissionMode: 'bypassPermissions', entrypoint: 'sdk-ts' }) + `${JSON.stringify({ type: 'assistant', pad: 'y'.repeat(700_000) })}\n`.repeat(2),
    )
    expect(claudeModeOf(UUID, '/home/someone/board', config)).toBe('bypassPermissions')
    // The agent has moved into a folder inside the one the conversation began in, and ran `it` there, so that is the folder It has noted.
    // Claude Code files the conversation where it began, and it is found there by its id
    expect(claudeModeOf(UUID, '/home/someone/board/pages/round-two', config)).toBe('bypassPermissions')
    expect(claudeModeOf(UUID, '/home/someone/elsewhere', config)).toBe('bypassPermissions')
    // Nothing written of it, or nothing but It's own turns: not known
    expect(claudeModeOf(UUID.replace(/^./, UUID.startsWith('f') ? 'e' : 'f'), '/home/someone/board', config)).toBeNull()
    writeFileSync(file, its({ permissionMode: 'default', entrypoint: 'sdk-cli' }))
    expect(claudeModeOf(UUID, '/home/someone/board', config)).toBeNull()
    expect(claudeModeOf('../../etc/passwd', '/home/someone/board', config)).toBeNull()
  })

  test.each(['acceptEdits', 'auto', 'dontAsk', 'bypassPermissions'])(
    'a conversation that only ever ran without a window, begun by a script in %s mode, keeps that mode',
    (mode) => {
      // As on the owner's machine: begun by a script with `claude --print --permission-mode acceptEdits`, so that it could
      // write its project's files, and every turn written down as `sdk-cli`. It's own reopenings of it pass over
      const config = path.join(scratch, `claude-${mode}`)
      const dir = path.join(config, 'projects', '-home-someone-deck')
      mkdirSync(dir, { recursive: true })
      const at = (n: number) => new Date(Date.UTC(2026, 10, 11, 9, n)).toISOString()
      const row = (n: number, over: Record<string, unknown>) =>
        `${JSON.stringify({ type: 'user', timestamp: at(n), entrypoint: 'sdk-cli', message: { role: 'user', content: 'Rebuild the deck.' }, ...over })}\n`
      writeFileSync(
        path.join(dir, `${UUID}.jsonl`),
        row(0, { permissionMode: mode }) +
          row(5, { permissionMode: mode }) +
          // Two of It's own reopenings, in the mode that asks, as on that night
          row(30, { permissionMode: 'default', message: { role: 'user', content: `[It] "Deck" (deck): Rebuild it [action a2]\n\n${WOKEN}` } }) +
          row(40, { permissionMode: 'default', message: { role: 'user', content: [{ type: 'text', text: `[It] … [action a3]\n\n${WOKEN}` }] } }),
      )
      expect(claudeModeOf(UUID, '/home/someone/deck', config)).toBe(mode)
      // And where the person chose the conversation's own, it is reopened in that mode, as it was made to run
      expect(started(carrying('claude-code', UUID, 'x', { ...has, wakeMode: 'conversation', mode: claudeModeOf(UUID, '/home/someone/deck', config) }))).toBe(
        mode,
      )
    },
  )

  test('a turn begun while It was running the conversation is taken for It’s, and one begun outside those runs for a choice; and where It’s note of its runs could not be read, every such turn is passed over', () => {
    const config = path.join(scratch, 'claude-mixed')
    const dir = path.join(config, 'projects', '-home-someone-mixed')
    mkdirSync(dir, { recursive: true })
    const at = (n: number) => Date.UTC(2026, 10, 12, 10, n)
    const row = (n: number, over: Record<string, unknown>) =>
      `${JSON.stringify({ type: 'user', timestamp: new Date(at(n)).toISOString(), message: { role: 'user', content: 'something' }, ...over })}\n`
    const file = path.join(dir, `${UUID}.jsonl`)
    // The person in a window, in the mode that asks; then a script without a window in Accept edits; then It's own run,
    // during which something the run started resumed the conversation itself with full access, without It's mark
    writeFileSync(
      file,
      row(0, { permissionMode: 'default', entrypoint: 'cli' }) +
        row(10, { permissionMode: 'acceptEdits', entrypoint: 'sdk-cli' }) +
        row(20, { permissionMode: 'auto', entrypoint: 'sdk-cli', message: { role: 'user', content: `[It] … [action a1]\n\n${WOKEN}` } }) +
        row(21, { permissionMode: 'bypassPermissions', entrypoint: 'sdk-cli' }),
    )
    const runs = [[at(19), at(25)]] as const
    expect(claudeModeOf(UUID, '/home/someone/mixed', config, runs)).toBe('acceptEdits')
    // A turn begun inside It's run through the Agent SDK is passed over too, as one the run may have started
    writeFileSync(file, readFileSync(file, 'utf8') + row(22, { permissionMode: 'bypassPermissions', entrypoint: 'sdk-ts' }))
    expect(claudeModeOf(UUID, '/home/someone/mixed', config, runs)).toBe('acceptEdits')
    // A run that has not been seen to end holds everything after it
    expect(claudeModeOf(UUID, '/home/someone/mixed', config, [[at(19), null]])).toBe('acceptEdits')
    // Without the note of the runs, the turn that resumed it from inside It's run would be taken for a choice
    expect(claudeModeOf(UUID, '/home/someone/mixed', config, [])).toBe('bypassPermissions')
    // With a note that could not be read, no turn of the command for running without a window counts; one through the
    // Agent SDK, as T3 Code holds a conversation, counts as it always did
    expect(claudeModeOf(UUID, '/home/someone/mixed', config, null)).toBe('bypassPermissions')
    // The person opens it in a window afterwards: their mode is the one from then on
    writeFileSync(file, readFileSync(file, 'utf8') + row(30, { permissionMode: 'plan', entrypoint: 'cli' }))
    expect(claudeModeOf(UUID, '/home/someone/mixed', config, runs)).toBe('plan')
  })

  test('the mode Claude Code began It’s run in is read from its turn as soon as it has written it', () => {
    const config = path.join(scratch, 'claude-run')
    const dir = path.join(config, 'projects', '-home-someone-run')
    mkdirSync(dir, { recursive: true })
    const file = path.join(dir, `${UUID}.jsonl`)
    const since = Date.UTC(2026, 10, 12, 11, 0)
    const row = (ms: number, over: Record<string, unknown>) =>
      `${JSON.stringify({ type: 'user', timestamp: new Date(since + ms).toISOString(), entrypoint: 'sdk-cli', message: { role: 'user', content: `[It] … [action a1]\n\n${WOKEN}` }, ...over })}\n`
    // An earlier run of It's, in auto mode, and nothing yet of this one
    writeFileSync(file, row(-60_000, { permissionMode: 'auto' }))
    expect(claudeRunMode(UUID, '/home/someone/run', since, config)).toBeNull()
    // This one, which Claude Code began in the mode that asks: auto mode was not offered
    writeFileSync(file, readFileSync(file, 'utf8') + row(800, { permissionMode: 'default' }))
    expect(claudeRunMode(UUID, '/home/someone/run', since, config)).toBe('default')
  })

  test.skipIf(process.platform === 'win32')(
    'a Claude Code run that Claude Code ended itself because auto mode’s check could not be reached is taken as run, and one it refused as root as not started; neither as broken off',
    async () => {
      const kept = path.join(scratch, 'kept-auto')
      const app = (said: string) => {
        const file = path.join(scratch, `claude-${randomUUID()}`)
        writeFileSync(file, `#!/bin/sh\ncat > /dev/null\necho "Done."\necho "${said}" >&2\nexit 1\n`)
        chmodSync(file, 0o755)
        return file
      }
      let brokeOff = 0
      const opts = { keepIn: kept, brokeOff: () => brokeOff++ }
      const unchecked = app(
        'Error: auto mode could not check some actions Claude tried, so they did not run. To run them, use another permission mode. Exiting with code 1.',
      )
      expect(
        await carryOn({ argv: [unchecked], input: '', app: 'Claude Code', auto: true, mode: 'auto' }, scratch, { harness: 'claude-code', session: 'x' }, opts),
      ).toBe(CLAUDE_AUTO_UNCHECKED)
      const root = app('--dangerously-skip-permissions cannot be used with root/sudo privileges for security reasons')
      expect(
        await carryOn({ argv: [root], input: '', app: 'Claude Code', mode: 'bypassPermissions' }, scratch, { harness: 'claude-code', session: 'x' }, opts),
      ).toBe(CLAUDE_REFUSED_ROOT)
      expect(brokeOff).toBe(0)
      // The same words from a run in another mode are an ordinary failure
      expect(
        await carryOn({ argv: [unchecked], input: '', app: 'Claude Code', mode: 'acceptEdits' }, scratch, { harness: 'claude-code', session: 'x' }, opts),
      ).toBe('Claude Code exited with 1')
      expect(brokeOff).toBe(1)
    },
  )

  test('a reopened conversation is told that nobody can approve anything, how to run `it`, and to say so on the page where it cannot do what was asked', () => {
    expect(WOKEN).toMatch(/^\[It\] /)
    // It says what a page sent, and never that a person did it or wants it: whether anyone was there is said with each thing
    expect(WOKEN).toContain('which a page of yours sent while the conversation was closed')
    expect(WOKEN).not.toMatch(/someone did|they did|is wanted/)
    expect(WOKEN).toContain('Run `it` by that name alone')
    expect(WOKEN).toContain('`it notify`')
    expect(WOKEN).toContain('`it ack <action id> --failed`')
    // It is not a rule that only `it` may run: a real agent once read an earlier wording as one, and refused its own work
    expect(WOKEN).toContain('You can do here what you could do while they were with you')
    expect(WOKEN).toContain('Try what the work needs before you conclude that you may not')
    expect(WOKEN).not.toMatch(/not already allowed|is refused\. Run/)
  })
  test('a reopened conversation is told that It started it and not the person’s terminal, so that it switches on the project’s own tools itself', () => {
    expect(WOKEN).toContain(
      'And It started you here, and not their terminal, so what that terminal had switched on may not be here: an activated virtual environment, a version chosen with a version manager, a variable they typed or exported there.',
    )
    expect(WOKEN).toContain(
      'Check, and run the project’s own tools by their paths or switch them on yourself before you run its commands, and if you cannot, say so on the page.',
    )
    // Still one note: two differences are named, and nothing says there is only one
    expect(WOKEN).toContain('Two things differ.')
    expect(WOKEN).not.toContain('The one difference')
  })
})

describe('when Claude Code last wrote of a conversation', () => {
  test('is read from the file it keeps of it, under the folder the conversation was begun in whichever folder its agent has moved to since, and is not known where there is none', () => {
    const config = path.join(scratch, 'claude')
    const id = '3f6c2f0e-1a2b-4c3d-9e8f-000000000001'
    const dir = path.join(config, 'projects', '-home-someone-my-site-v2')
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, `${id}.jsonl`), '{}\n')
    utimesSync(path.join(dir, `${id}.jsonl`), 1_791_000_000, 1_791_000_000)
    expect(claudeWroteAt(id, '/home/someone/my site.v2', config)).toBe(1_791_000_000_000)
    // Its agent moved into a folder inside that one and ran `it` there, which is then the folder It has noted: it is at work all the same,
    // and It has to see that it is, or it would start a second turn beside the one that is running
    expect(claudeWroteAt(id, '/home/someone/my site.v2/pages', config)).toBe(1_791_000_000_000)
    expect(claudeWroteAt('3f6c2f0e-1a2b-4c3d-9e8f-000000000002', '/home/someone/my site.v2', config)).toBeNull()
    expect(claudeWroteAt('../../../etc/passwd', '/home/someone/my site.v2', config)).toBeNull()
  })
})

describe('the folder a conversation was held in', () => {
  const session = { harness: 'claude-code', id: 'session-1' }
  test('is noted when the conversation publishes, kept on this machine alone, and found again while the folder is there', () => {
    const folder = path.join(scratch, 'held here')
    mkdirSync(folder)
    expect(conversationFolder(session)).toBeUndefined()
    noteConversation(session, folder)
    expect(conversationFolder(session)).toBe(folder)
    expect(conversationFolder({ harness: 'codex', id: 'session-1' })).toBeUndefined()
    // The note is this user's alone
    if (process.platform !== 'win32') expect(require('node:fs').statSync(conversationsFile()).mode & 0o077).toBe(0)
    // A folder that has gone is not one to run anything in
    rmSync(folder, { recursive: true })
    expect(conversationFolder(session)).toBeUndefined()
  })

  test('only so many are remembered, the ones noted last', () => {
    const folder = path.join(scratch, 'held here')
    mkdirSync(folder)
    // Start at the boundary, then write past it. Building the fixture through 300
    // flushed writes makes this a disk-speed test on Windows.
    writeFileSync(
      conversationsFile(),
      JSON.stringify(Object.fromEntries(Array.from({ length: 300 }, (_, n) => [`claude-code:session-${n}`, { cwd: folder, at: n }]))),
    )
    for (let n = 300; n < 305; n++) noteConversation({ harness: 'claude-code', id: `session-${n}` }, folder)
    const kept = Object.keys(JSON.parse(readFileSync(conversationsFile(), 'utf8')))
    expect(kept.length).toBe(300)
    expect(new Set(kept)).toEqual(new Set(Array.from({ length: 300 }, (_, n) => `claude-code:session-${n + 5}`)))
    expect(conversationFolder({ harness: 'claude-code', id: 'session-304' })).toBe(folder)
  })

  test('says whether the conversation published without It’s add-on running in it, until it publishes with the add-on', async () => {
    const folder = path.join(scratch, 'held here')
    mkdirSync(folder)
    await noteConversation(session, folder, undefined, false)
    expect(publishedWithoutAddon(session)).toBe(true)
    // A note made without knowing, as the connector makes one for an add-on that says its folder, keeps it
    await noteConversation(session, path.join(scratch), undefined)
    expect(publishedWithoutAddon(session)).toBe(true)
    expect(conversationFolder(session)).toBe(scratch)
    await noteConversation(session, folder, undefined, true)
    expect(publishedWithoutAddon(session)).toBe(false)
    expect(JSON.parse(readFileSync(conversationsFile(), 'utf8'))['claude-code:session-1']).not.toHaveProperty('addon')
    expect(publishedWithoutAddon({ harness: 'claude-code', id: 'never-noted' })).toBe(false)
  })

  test('a page published without the add-on writes the note with the time now each time, so that it is newer than the add-on’s last word', async () => {
    const folder = path.join(scratch, 'held here')
    mkdirSync(folder)
    const pi = { harness: 'pi', id: 'pi-1' }
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000_000)
    try {
      await noteConversation(pi, folder, null, false)
      expect(addonMarks('pi').get('pi-1')).toBe(1_000_000)
      clock.mockReturnValue(1_060_000)
      await noteConversation(pi, folder, null, false)
      expect(addonMarks('pi').get('pi-1')).toBe(1_060_000)
      expect(addonMarks('claude-code').size).toBe(0)
    } finally {
      clock.mockRestore()
    }
  })

  test('the note that a conversation published without the add-on is taken away only where it was written no later than the add-on was heard, and the rest of it is kept', async () => {
    const pi = { harness: 'pi', id: 'pi-1' }
    const note = { cwd: scratch, at: 5_000, profile: { version: 1, paths: {} }, addon: false }
    writeFileSync(conversationsFile(), JSON.stringify({ 'pi:pi-1': note }))
    await forgetAddonMark(pi, 4_999)
    expect(addonMarks('pi').get('pi-1')).toBe(5_000)
    await forgetAddonMark(pi, 5_000)
    expect(JSON.parse(readFileSync(conversationsFile(), 'utf8'))['pi:pi-1']).toEqual({ cwd: scratch, at: 5_000, profile: { version: 1, paths: {} } })
  })

  test('a note written while the add-on’s note is waiting to be taken away is read again under the lock, and a newer one is kept', async () => {
    const pi = { harness: 'pi', id: 'pi-1' }
    writeFileSync(conversationsFile(), JSON.stringify({ 'pi:pi-1': { cwd: scratch, at: 5_000, addon: false } }))
    const release = claimLock(`${conversationsFile()}.lock`, 10_000, 'abcdef0123456789')!
    const forgetting = forgetAddonMark(pi, 6_000)
    await new Promise((r) => setTimeout(r, 100))
    // Another command publishes without the add-on meanwhile, from another folder
    const other = path.join(scratch, 'elsewhere')
    writeFileSync(conversationsFile(), JSON.stringify({ 'pi:pi-1': { cwd: other, at: 7_000, addon: false } }))
    release()
    await forgetting
    expect(JSON.parse(readFileSync(conversationsFile(), 'utf8'))['pi:pi-1']).toEqual({ cwd: other, at: 7_000, addon: false })
  })

  test('a note that is not as It wrote it says nothing', () => {
    writeFileSync(conversationsFile(), '{"claude-code:session-1": {"cwd": "relative/path"}, "claude-code:session-2": "text"}')
    expect(conversationFolder(session)).toBeUndefined()
    expect(conversationFolder({ harness: 'claude-code', id: 'session-2' })).toBeUndefined()
  })
})

describe('the last line an app printed', () => {
  test('is the last of its closing lines that speaks of something going wrong, plain, short, and with nothing that could be a key', () => {
    expect(lastWords('hook: SessionStart\nERROR: Missing environment variable: `KEY`.\n\n')).toBe('ERROR: Missing environment variable: `KEY`.')
    // The line that says what went wrong, and not the trailer after it
    expect(lastWords('Error: Invalid API key · Please run /login\nSession ended.\n')).toBe('Error: Invalid API key · Please run /login')
    expect(lastWords('one\ntwo\n')).toBe('two')
    expect(lastWords('\u001b[31mfailed\u001b[0m to reach the model\r\n')).toBe('failed to reach the model')
    expect(lastWords('401 Unauthorized for key sk-or-v1-0123456789abcdef0123456789abcdef0123')).toBe('401 Unauthorized for key …')
    expect(lastWords(`error: ${'x '.repeat(200)}`)!.length).toBe(160)
    expect(lastWords('  \n\n')).toBeNull()
  })
})

describe('an app that is signed out', () => {
  test('is told by its own last words, for Codex and Claude Code alone, and by nothing less plain', () => {
    const codex = lastWords(
      'Reading prompt from stdin...\nERROR: unexpected status 401 Unauthorized: Missing bearer or basic authentication in header, url: https://api.openai.com/v1/responses, cf-ray: 9a0b1c2d3e4f5a6b-IAD, request id: req_0123456789abcdef0123456789abcdef\n',
    )!
    expect(signedOut('codex', codex)).toBe(true)
    expect(signedOut('claude-code', 'Not logged in · Please run /login')).toBe(true)
    expect(signedOut('claude-code', lastWords('Error: Invalid API key · Please run /login\nSession ended.\n')!)).toBe(true)
    // Another app's words, and other failures, are not
    expect(signedOut('pi', 'ERROR: unexpected status 401 Unauthorized')).toBe(false)
    expect(signedOut('codex', 'Not logged in · Please run /login')).toBe(false)
    expect(signedOut('codex', 'ERROR: unexpected status 429 Too Many Requests')).toBe(false)
    expect(signedOut('codex', 'ERROR: Missing environment variable: `KEY`.')).toBe(false)
    expect(signedOut('claude-code', 'Error: wrote ./login.txt and failed')).toBe(false)
  })
})

describe('where an agent app is on Windows', () => {
  /** A person's disk as a map of files, read as Windows reads names: with no case. */
  const disk = (files: Record<string, string>) => {
    const kept = new Map(Object.entries(files).map(([file, text]) => [file.toLowerCase(), text]))
    return {
      exists: (file: string) => kept.has(file.toLowerCase()),
      read: (file: string) => {
        const text = kept.get(file.toLowerCase())
        if (text === undefined) throw Object.assign(new Error('no such file'), { code: 'ENOENT' })
        return text
      },
    }
  }
  // As npm writes it for a package whose command is a script for Node
  const npmScript = (target: string) =>
    `@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n  SET PATHEXT=%PATHEXT:;.JS;=;%\r\n)\r\n\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${target}" %*\r\n`
  const NODE = 'C:\\Program Files\\nodejs\\node.exe'

  test('a program of the name is started itself, from the first folder of the PATH that has one, and only folders named in full are looked in', () => {
    const { exists, read } = disk({ 'C:\\Users\\a\\.local\\bin\\claude.exe': '', 'C:\\Tools\\claude.exe': '', 'claude.exe': '', '.\\claude.exe': '' })
    expect(windowsProgram('claude', '.;bin;C:\\Users\\a\\.local\\bin;C:\\Tools', exists, read)).toEqual(['C:\\Users\\a\\.local\\bin\\claude.exe'])
    expect(windowsProgram('claude', '"C:\\Tools";C:\\Users\\a\\.local\\bin', exists, read)).toEqual(['C:\\Tools\\claude.exe'])
    expect(windowsProgram('claude', '.;bin', exists, read)).toBeNull()
    expect(windowsProgram('hermes', 'C:\\Tools', exists, read)).toBeNull()
  })

  test('a command script that npm or pnpm wrote is read for what it starts, which is started without the script', () => {
    const pi = 'node_modules\\@mariozechner\\pi-coding-agent\\dist\\cli.js'
    // npm's, with the Node on the PATH, and with a Node beside it
    let { exists, read } = disk({ 'C:\\npm\\pi.cmd': npmScript(pi), [`C:\\npm\\${pi}`]: '', [NODE]: '' })
    expect(windowsProgram('pi', 'C:\\npm;C:\\Program Files\\nodejs', exists, read)).toEqual([NODE, `C:\\npm\\${pi}`])
    ;({ exists, read } = disk({ 'C:\\npm\\pi.cmd': npmScript(pi), [`C:\\npm\\${pi}`]: '', 'C:\\npm\\node.exe': '', [NODE]: '' }))
    expect(windowsProgram('pi', 'C:\\npm;C:\\Program Files\\nodejs', exists, read)).toEqual(['C:\\npm\\node.exe', `C:\\npm\\${pi}`])
    // A script with no extension, as OpenCode's is
    ;({ exists, read } = disk({
      'C:\\npm\\opencode.cmd': npmScript('node_modules\\opencode-ai\\bin\\opencode'),
      'C:\\npm\\node_modules\\opencode-ai\\bin\\opencode': '',
      [NODE]: '',
    }))
    expect(windowsProgram('opencode', 'C:\\npm;C:\\Program Files\\nodejs', exists, read)).toEqual([NODE, 'C:\\npm\\node_modules\\opencode-ai\\bin\\opencode'])
    // pnpm's, as pnpm 8 and 9 write it, which names the script from a folder beside its own
    const pnpm = `@SETLOCAL\r\n@IF NOT DEFINED NODE_PATH (\r\n  @SET "NODE_PATH=C:\\pnpm\\global\\5\\node_modules"\r\n) ELSE (\r\n  @SET "NODE_PATH=C:\\pnpm\\global\\5\\node_modules;%NODE_PATH%"\r\n)\r\n@IF EXIST "%~dp0\\node.exe" (\r\n  "%~dp0\\node.exe"  "%~dp0\\..\\pnpm\\global\\5\\node_modules\\pi\\dist\\cli.js" %*\r\n) ELSE (\r\n  @SET PATHEXT=%PATHEXT:;.JS;=;%\r\n  node  "%~dp0\\..\\pnpm\\global\\5\\node_modules\\pi\\dist\\cli.js" %*\r\n)\r\n`
    ;({ exists, read } = disk({
      'C:\\Users\\a\\AppData\\Local\\bin\\pi.CMD': pnpm,
      'C:\\Users\\a\\AppData\\Local\\pnpm\\global\\5\\node_modules\\pi\\dist\\cli.js': '',
      [NODE]: '',
    }))
    expect(windowsProgram('pi', 'C:\\Users\\a\\AppData\\Local\\bin;C:\\Program Files\\nodejs', exists, read)).toEqual([
      NODE,
      'C:\\Users\\a\\AppData\\Local\\pnpm\\global\\5\\node_modules\\pi\\dist\\cli.js',
    ])
    // One that starts a program, which is started itself
    const exe = `@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*\r\n`
    ;({ exists, read } = disk({ 'C:\\npm\\claude.cmd': exe, 'C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe': '' }))
    expect(windowsProgram('claude', 'C:\\npm', exists, read)).toEqual(['C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe'])
  })

  test('each command script that npm 6, 7 and 10, pnpm 8 and 9 and Yarn 1 write is read for what it starts, as they wrote it', () => {
    const { targets, scripts } = shims
    const files = (more: Record<string, string>) => ({
      ...Object.fromEntries(Object.values(targets).map((t) => [`C:\\npm\\${t}`, ''])),
      'C:\\npm\\node.exe': '',
      ...more,
    })
    let seen = 0
    for (const [by, written] of Object.entries(scripts)) {
      for (const [app, script] of Object.entries(written)) {
        const { exists, read } = disk(files({ [`C:\\npm\\${app}.cmd`]: script }))
        const target = `C:\\npm\\${targets[app as keyof typeof targets]}`
        const started = app === 'hermes-python' ? null : app === 'claude-native' ? [target] : ['C:\\npm\\node.exe', target]
        expect([by, app, windowsProgram(app, 'C:\\npm', exists, read)]).toEqual([by, app, started])
        seen++
      }
    }
    expect(seen).toBe(35)
    // pnpm's without the folders for Node's packages, which it leaves out where it has none to name, and each with lines ended as Windows ends them or not, in another case, and spaced otherwise
    const pnpm = scripts['pnpm 8.15.9 and 9.15.9 (@zkochan/cmd-shim 6.0.0, with nodePath)']
    const without = (script: string) => script.replace(/@IF NOT DEFINED NODE_PATH \(\r\n[^)]*\) ELSE \(\r\n[^)]*\)\r\n/, '')
    const codex = `C:\\npm\\${targets.codex}`
    for (const script of [
      without(pnpm.codex),
      pnpm.codex.replaceAll('\r\n', '\n'),
      pnpm.codex.toUpperCase().replace(targets.codex.toUpperCase(), targets.codex),
      pnpm.codex.replaceAll('\r\n', '\r\n\r\n    ').replaceAll('  ', ' \t '),
    ]) {
      expect(without(pnpm.codex)).not.toContain('NODE_PATH')
      const { exists, read } = disk(files({ 'C:\\npm\\codex.cmd': script }))
      expect(windowsProgram('codex', 'C:\\npm', exists, read)).toEqual(['C:\\npm\\node.exe', codex])
    }
    const { exists, read } = disk(files({ 'C:\\npm\\claude.cmd': without(pnpm['claude-native']) }))
    expect(windowsProgram('claude', 'C:\\npm', exists, read)).toEqual([`C:\\npm\\${targets['claude-native']}`])
  })

  test('a setting without quotes in one of their scripts with spaces at its end, which cmd.exe would set with them, makes it a script of another kind', () => {
    const { targets, scripts } = shims
    const files = { [`C:\\npm\\${targets.codex}`]: '', 'C:\\npm\\node.exe': '' }
    const starts = (script: string) => {
      const { exists, read } = disk({ ...files, 'C:\\npm\\codex.cmd': script })
      return windowsProgram('codex', 'C:\\npm', exists, read)
    }
    const started = ['C:\\npm\\node.exe', `C:\\npm\\${targets.codex}`]
    let refused = 0
    for (const [by, written] of Object.entries(scripts)) {
      expect([by, starts(written.codex)]).toEqual([by, started])
      // Spaces at the end of a line that sets nothing change nothing
      const spaced = written.codex.replace(/^(?!\s*@?SET [^"]).*?(?=\r?\n|$)/gim, (line) => (line ? `${line} \t` : line))
      expect(spaced).not.toBe(written.codex)
      expect([by, starts(spaced)]).toEqual([by, started])
      for (const setting of ['SET dp0=%~dp0', 'SET PATHEXT=%PATHEXT:;.JS;=;%']) {
        if (!written.codex.includes(setting)) continue
        for (const end of [' ', '\t', '  ']) {
          expect([by, setting, end, starts(written.codex.replace(setting, `${setting}${end}`))]).toEqual([by, setting, end, null])
          refused++
        }
      }
    }
    // dp0 in npm 6's and in npm 7's to 10's, and PATHEXT in each of the five
    expect(refused).toBe(3 * (3 + 5))
  })

  test('a command script that is not wholly one of theirs, or names its file anywhere but from its own folder, is read for nothing', () => {
    const PATH = 'C:\\npm;C:\\Program Files\\nodejs'
    const files = {
      'C:\\npm\\node.exe': '',
      'C:\\npm\\cli.js': '',
      'C:\\npm\\cli.py': '',
      'C:\\npm\\unrelated.exe': '',
      'C:\\elsewhere\\unrelated.exe': '',
      'C:\\npm\\!evil!.exe': '',
      'C:\\npm\\real.exe': '',
      '\\\\server\\share\\unrelated.exe': '',
      [NODE]: '',
    }
    const starts = (script: string) => {
      const { exists, read } = disk({ ...files, 'C:\\npm\\pi.cmd': script })
      return windowsProgram('pi', PATH, exists, read)
    }
    const npm = npmScript('cli.js')
    const yarn = (target: string) => `@"%~dp0\\${target}"   %*\r\n`
    // Each of them as it is, to show what the rest are changed from
    expect(starts(npm)).toEqual(['C:\\npm\\node.exe', 'C:\\npm\\cli.js'])
    expect(starts(yarn('unrelated.exe'))).toEqual(['C:\\npm\\unrelated.exe'])
    for (const [what, script] of <[string, string][]>[
      // What was found to get past the reading of a script line by line
      ['a remark that names Node, before a line that starts Python', '@rem node\r\npython "%~dp0\\cli.py" %*'],
      ['a remark that names another file, after a line for Node', 'node "%~dp0\\cli.js" %*\r\n@rem "%~dp0\\unrelated.exe" %*'],
      ['npm’s, with a remark after it', `${npm}@rem "%~dp0\\unrelated.exe" %*\r\n`],
      ['npm’s, with _prog set again without quotes', npm.replace(')\r\n\r\nendLocal', ')\r\nSET _prog=python\r\nendLocal')],
      ['npm’s, with _prog set again before something else', npm.replace('SET "_prog=node"', 'SET "_prog=python" & rem changed')],
      ['_prog set again without quotes', 'SET "_prog=node"\r\nSET _prog=python\r\n"%_prog%" "%~dp0\\cli.py" %*'],
      ['_prog set again before something else', 'SET "_prog=node"\r\nSET "_prog=python" & rem changed\r\n"%_prog%" "%~dp0\\cli.py" %*'],
      ['dp0 set to another folder', 'SET dp0=C:\\elsewhere\r\n"%dp0%\\unrelated.exe" %*'],
      ['npm’s, with dp0 set to another folder', npmScript('unrelated.exe').replace('SET dp0=%~dp0', 'SET dp0=C:\\elsewhere')],
      ['a file from the top of the drive', yarn('\\elsewhere\\unrelated.exe')],
      ['a file on another drive', yarn('C:\\elsewhere\\unrelated.exe')],
      ['a file on a share', yarn('\\\\server\\share\\unrelated.exe')],
      ['a file named by a variable', yarn('%EVIL%\\unrelated.exe')],
      ['a file named by a variable filled in late', `@SETLOCAL EnableDelayedExpansion\r\n@SET evil=real\r\n${yarn('!evil!.exe')}`],
      ['a file named by a variable filled in late, in a script of theirs', yarn('!evil!.exe')],
      ...['&', '&&', '|', '||'].map((op) => [`two commands joined by ${op}`, `node "%~dp0\\cli.js" ${op} "%~dp0\\unrelated.exe" %*`]),
      ['a quote escaped', 'node "%~dp0\\cli.js^" & "%~dp0\\unrelated.exe" %*'],
      ['words for Node', npm.replace('"%_prog%"  "%dp0%', '"%_prog%" --flag "%dp0%')],
      ['a line of theirs alone, without the rest', 'NoDe.ExE "%~DP0\\CLI.JS" %*'],
      // And what their own tools write and It does not start
      ['npm’s for Python', npm.replaceAll('node.exe', 'python.exe').replace('SET "_prog=node"', 'SET "_prog=python"')],
      ['pnpm’s with a Node of its own named', '@SETLOCAL\r\n@"C:\\Program Files\\nodejs\\node.exe"  "%~dp0\\cli.js" %*\r\n'],
      ['pnpm’s with folders put before the PATH', `@SETLOCAL\r\n@SET "PATH=C:\\elsewhere:%PATH%"\r\n${yarn('unrelated.exe')}`],
      [
        'pnpm’s with folders for Node that name a variable',
        `@SETLOCAL\r\n@IF NOT DEFINED NODE_PATH (\r\n  @SET "NODE_PATH=%EVIL%"\r\n) ELSE (\r\n  @SET "NODE_PATH=%EVIL%;%NODE_PATH%"\r\n)\r\n${yarn('unrelated.exe')}`,
      ],
      ['a script for Node named as a program', yarn('cli.js')],
      ['a program named as a script for Node', npmScript('unrelated.exe')],
    ])
      expect([what, starts(script)]).toEqual([what, null])
  })

  test('a command script whose program is not there, that starts something other than Node, or that cannot be read, starts nothing, and a later folder is not looked in for another', () => {
    const pi = 'node_modules\\pi\\cli.js'
    for (const files of <Record<string, string>[]>[
      { 'C:\\npm\\pi.cmd': npmScript(pi), [NODE]: '' },
      { 'C:\\npm\\pi.cmd': npmScript(pi), [`C:\\npm\\${pi}`]: '' },
      { 'C:\\npm\\pi.cmd': '@ECHO off\r\n"%dp0%\\pi.sh" %*\r\nsh', 'C:\\npm\\pi.sh': '', [NODE]: '' },
      { 'C:\\npm\\pi.cmd': '@ECHO off\r\ncall something-else %*\r\n', [NODE]: '' },
    ]) {
      const { exists, read } = disk({ ...files, 'C:\\Tools\\pi.exe': '' })
      expect(windowsProgram('pi', 'C:\\npm;C:\\Program Files\\nodejs;C:\\Tools', exists, read)).toBeNull()
    }
    const { exists } = disk({ 'C:\\npm\\pi.cmd': '' })
    expect(
      windowsProgram('pi', 'C:\\npm', exists, () => {
        throw new Error('it cannot be read')
      }),
    ).toBeNull()
  })
})
