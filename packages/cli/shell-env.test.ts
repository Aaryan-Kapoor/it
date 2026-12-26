// What the person's shell would add to the background service's environment, asked of real
// shells with files of their own in a home of their own.
import { execFile } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { build } from 'esbuild'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { added, loginShell, shellEnv, shellFlags } from './src/shell-env'

const made: string[] = []
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true })
})
/** A home with a shell's files in it, and a program that prints its environment as `it shell-env` does. */
function homeWith(files: Record<string, string>): { home: string; self: string[]; env: NodeJS.ProcessEnv } {
  const home = mkdtempSync(path.join(os.tmpdir(), 'it-shell-'))
  made.push(home)
  for (const [name, text] of Object.entries(files)) writeFileSync(path.join(home, name), text)
  const printer = path.join(home, 'print.mjs')
  writeFileSync(printer, "process.stdout.write('it-env-7c1d9e42' + JSON.stringify(process.env) + 'it-env-7c1d9e42')\n")
  chmodSync(printer, 0o755)
  // What the system gives a service: a home, a PATH, and little else
  return { home, self: [process.execPath, printer], env: { HOME: home, PATH: '/usr/bin:/bin', LOGNAME: os.userInfo().username } }
}
// The files a new account has on Debian and Ubuntu: the profile reads the shell's own file, which does nothing for a shell nobody is at
const PROFILE = 'if [ -n "$BASH_VERSION" ] && [ -f "$HOME/.bashrc" ]; then . "$HOME/.bashrc"; fi\n'
const BASHRC = 'case $- in *i*) ;; *) return;; esac\n'

const bash = ['/bin/bash', '/usr/bin/bash'].find(existsSync)
const zsh = ['/bin/zsh', '/usr/bin/zsh'].find(existsSync)

describe.skipIf(process.platform === 'win32' || !bash)('what bash would give a program', () => {
  test('is what its files export, those read only by a shell someone is at included', async () => {
    const { self, env } = homeWith({
      '.profile': `${PROFILE}export FROM_PROFILE="a b"\nexport PATH="$HOME/bin:$PATH"\n`,
      '.bashrc': `${BASHRC}export MODEL_KEY=sk-from-the-shell\necho "a greeting that is no part of it"\n`,
    })
    const found = await shellEnv({ shell: bash!, self, env })
    expect(found).toMatchObject({ FROM_PROFILE: 'a b', MODEL_KEY: 'sk-from-the-shell' })
    expect(found!.PATH!.split(':')[0]).toBe(path.join(env.HOME!, 'bin'))
  })

  test('is asked for as a login alone where the shell does not answer as a terminal’s would', async () => {
    // Its own file hands over to another program, as one that starts a different shell does: asked as a terminal's, it answers nothing
    const { self, env } = homeWith({ '.profile': `${PROFILE}export FROM_PROFILE=1\n`, '.bashrc': `${BASHRC}exec true\n` })
    expect(await shellEnv({ shell: bash!, self, env })).toMatchObject({ FROM_PROFILE: '1' })
  })

  test('is nothing where its files never finish, and that is known within the time allowed', async () => {
    const { self, env } = homeWith({ '.profile': 'sleep 30\n' })
    const began = Date.now()
    expect(await shellEnv({ shell: bash!, self, env, timeoutMs: 400 })).toBeNull()
    expect(Date.now() - began).toBeLessThan(5000)
  })
})

describe.skipIf(process.platform === 'win32' || !bash)('what bash would give a program, where one of its files leaves a job running', () => {
  // The job has the shell's own output, as `some-daemon &` has, and goes on writing to it
  const JOB = 'while :; do echo still here; /bin/sleep 0.05; done &\necho $! > "$HOME/job"\n'
  test.each([
    ['.bashrc', { '.profile': PROFILE, '.bashrc': `${BASHRC}export MODEL_KEY=from-bashrc\n${JOB}` }, 'from-bashrc'],
    ['.profile', { '.profile': `export MODEL_KEY=from-profile\n${JOB}` }, 'from-profile'],
  ])(
    'is known as soon as it is said, and taking it does not end the job that %s left',
    async (_file, files, key) => {
      const { home, self, env } = homeWith(files as Record<string, string>)
      const job = () => Number(readFileSync(path.join(home, 'job'), 'utf8'))
      try {
        const began = Date.now()
        const found = await shellEnv({ shell: bash!, self, env, timeoutMs: 5000 })
        expect([found?.MODEL_KEY, Date.now() - began < 5000]).toEqual([key, true])
        // Long enough for it to write again and again: an output closed on it would have ended it
        await new Promise((resolve) => setTimeout(resolve, 500))
        expect(() => process.kill(job(), 0)).not.toThrow()
      } finally {
        try {
          process.kill(job(), 'SIGKILL')
        } catch {}
      }
    },
    20_000,
  )

  const alive = (pid: number) => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }
  const until = async (is: () => boolean, forMs: number) => {
    for (const end = Date.now() + forMs; !is() && Date.now() < end; ) await new Promise((resolve) => setTimeout(resolve, 50))
    return is()
  }
  /** Every process that wrote its number to the home's `left`, one line each. */
  const left = (home: string) => readFileSync(path.join(home, 'left'), 'utf8').trim().split('\n').map(Number)

  test.each([
    ['a job that prints nothing', '/bin/sleep 60 &\necho $! >> "$HOME/left"\n'],
    ['a job that goes on printing', 'while :; do echo still here; /bin/sleep 0.05; done &\necho $! >> "$HOME/left"\n'],
    ['a shell that never ends', 'echo $$ >> "$HOME/left"\ntrap "/bin/sleep 60" EXIT\n'],
  ])(
    'asked again and again, %s is ended each time once the time allowed is up, and no output stays open',
    async (_what, files) => {
      const { home, self, env } = homeWith({ '.profile': `export MODEL_KEY=k\n${files}` })
      const open = () => readdirSync('/dev/fd').length
      const before = open()
      try {
        for (let n = 0; n < 3; n++) expect(await shellEnv({ shell: bash!, self, env, timeoutMs: 2500 })).toMatchObject({ MODEL_KEY: 'k' })
        const pids = left(home)
        expect(pids).toHaveLength(3)
        await until(() => !pids.some(alive) && open() <= before, 6000)
        expect({ alive: pids.filter(alive).length, stillOpen: Math.max(0, open() - before) }).toEqual({ alive: 0, stillOpen: 0 })
      } finally {
        for (const pid of left(home)) if (alive(pid)) process.kill(pid, 'SIGKILL')
      }
    },
    20_000,
  )

  const setsid = ['/usr/bin/setsid', '/bin/setsid'].find(existsSync)
  test.skipIf(!setsid)(
    'asked again and again, a job in a session of its own lives on, and no output stays open for it once the time allowed is up',
    async () => {
      const { home, self, env } = homeWith({ '.profile': `export MODEL_KEY=k\n${setsid} /bin/sleep 60 &\necho $! >> "$HOME/left"\n` })
      const open = () => readdirSync('/dev/fd').length
      const before = open()
      try {
        for (let n = 0; n < 3; n++) expect(await shellEnv({ shell: bash!, self, env, timeoutMs: 1500 })).toMatchObject({ MODEL_KEY: 'k' })
        await until(() => open() <= before, 5000)
        expect({ alive: left(home).filter(alive).length, stillOpen: Math.max(0, open() - before) }).toEqual({ alive: 3, stillOpen: 0 })
      } finally {
        for (const pid of left(home)) if (alive(pid)) process.kill(pid, 'SIGKILL')
      }
    },
    20_000,
  )

  test('a program that was given the shell’s number since is not signalled', async () => {
    const { home, self, env } = homeWith({ '.profile': 'export MODEL_KEY=k\necho $$ > "$HOME/shell"\n/bin/sleep 60 &\necho $! >> "$HOME/left"\n' })
    const shell = () => Number(readFileSync(path.join(home, 'shell'), 'utf8'))
    const real = process.kill.bind(process)
    const signalled: [number, unknown][] = []
    // Whoever asks after the shell's number is told that a program has it, as where the system gave it out again
    const kill = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      if (signal !== 0) signalled.push([pid, signal])
      return pid === shell() && signal === 0 ? true : real(pid, signal)
    })
    try {
      expect(await shellEnv({ shell: bash!, self, env, timeoutMs: 1000 })).toMatchObject({ MODEL_KEY: 'k' })
      await new Promise((resolve) => setTimeout(resolve, 1500))
      expect(signalled).toEqual([])
    } finally {
      kill.mockRestore()
      for (const pid of left(home)) if (alive(pid)) process.kill(pid, 'SIGKILL')
    }
  }, 20_000)

  test('a program that asked ends as soon as it is done, and does not wait for the job', async () => {
    const { home, self, env } = homeWith({ '.profile': 'export MODEL_KEY=k\n/bin/sleep 60 &\necho $! >> "$HOME/left"\n' })
    const asking = path.join(home, 'asking.mjs')
    await build({
      entryPoints: [path.join(__dirname, 'src/shell-env.ts')],
      bundle: true,
      platform: 'node',
      format: 'esm',
      outfile: path.join(home, 'shell-env.mjs'),
    })
    writeFileSync(
      asking,
      `import { shellEnv } from './shell-env.mjs'\nconst found = await shellEnv(${JSON.stringify({ shell: bash, self, env, timeoutMs: 15_000 })})\nconsole.log(found.MODEL_KEY)\n`,
    )
    try {
      const began = Date.now()
      const { stdout } = await promisify(execFile)(process.execPath, [asking])
      expect([stdout, Date.now() - began < 10_000]).toEqual(['k\n', true])
    } finally {
      for (const pid of left(home)) if (alive(pid)) process.kill(pid, 'SIGKILL')
    }
  }, 20_000)
})

describe.skipIf(process.platform === 'win32' || !bash)('the shell that is asked', () => {
  test('is the account’s login shell as the system has it now, before the SHELL the service was started with', async () => {
    // The person moved from the old shell to bash with chsh, and their settings are in bash's files.
    // The service's SHELL still names the old one, which here answers nothing
    const { home, self, env } = homeWith({ '.profile': `${PROFILE}export MODEL_KEY=from-the-new-shell\n` })
    const old = path.join(home, 'old-shell')
    writeFileSync(old, '#!/bin/sh\nexit 0\n')
    chmodSync(old, 0o755)
    const found = await shellEnv({ self, env: { ...env, SHELL: old }, login: () => bash! })
    expect(found).toMatchObject({ MODEL_KEY: 'from-the-new-shell' })
  })

  test('is the SHELL the service was started with where the system names no login shell', async () => {
    const { self, env } = homeWith({ '.profile': `${PROFILE}export MODEL_KEY=from-shell\n` })
    expect(await shellEnv({ self, env: { ...env, SHELL: bash! }, login: () => undefined })).toMatchObject({ MODEL_KEY: 'from-shell' })
  })
})

describe('the login shell the system names', () => {
  test('is taken where it is one a person can log in with', () => {
    expect(loginShell(() => ({ shell: '/usr/bin/zsh' }))).toBe('/usr/bin/zsh')
  })
  test('is nothing where it refuses every login, is not a full path, is missing, or cannot be read', () => {
    expect(loginShell(() => ({ shell: '/usr/sbin/nologin' }))).toBeUndefined()
    expect(loginShell(() => ({ shell: '/bin/false' }))).toBeUndefined()
    expect(loginShell(() => ({ shell: 'zsh' }))).toBeUndefined()
    expect(loginShell(() => ({ shell: null }))).toBeUndefined()
    expect(
      loginShell(() => {
        throw new Error('no entry for this user')
      }),
    ).toBeUndefined()
  })
})

describe.skipIf(process.platform === 'win32' || !zsh)('what zsh would give a program', () => {
  test('is what its files export', async () => {
    const { self, env } = homeWith({ '.zshrc': 'export MODEL_KEY=from-zshrc\n', '.zprofile': 'export FROM_PROFILE=1\n' })
    expect(await shellEnv({ shell: zsh!, self, env })).toMatchObject({ FROM_PROFILE: '1', MODEL_KEY: 'from-zshrc' })
  })
})

describe('what of the shell’s environment is added to the service’s own', () => {
  test('is what the service lacks, and never anything it has', () => {
    const own = { HOME: '/home/u', PATH: '/opt/it/bin:/usr/bin', LANG: 'C', IT_PORT: '4700' }
    const shell = {
      HOME: '/home/other',
      PATH: '/home/u/.nvm/bin:/usr/bin:/home/u/bin',
      LANG: 'en_US.UTF-8',
      OPENROUTER_API_KEY: 'k',
      HTTPS_PROXY: 'http://proxy:3128',
      CLAUDE_CODE_USE_BEDROCK: '1',
      // The shell's own, the asking's own, and what marks a conversation
      SHLVL: '2',
      _: '/usr/bin/env',
      PWD: '/home/u',
      IT_ENV_0: '/x/it',
      IT_RESOLVING_ENVIRONMENT: '1',
      IT_SESSION: 's',
      IT_HARNESS: 'pi',
    }
    expect(added(own, shell, 'linux')).toEqual({
      OPENROUTER_API_KEY: 'k',
      HTTPS_PROXY: 'http://proxy:3128',
      CLAUDE_CODE_USE_BEDROCK: '1',
      // Its own folders first and in their order, then the shell's that it lacks
      PATH: '/opt/it/bin:/usr/bin:/home/u/.nvm/bin:/home/u/bin',
    })
    // With nothing to add, nothing is: its PATH is not written again
    expect(added(own, { PATH: '/usr/bin', LANG: 'x' }, 'linux')).toEqual({})
  })

  test('a shell this does not know how to ask is not asked, and Windows has no need', async () => {
    expect(shellFlags('/usr/bin/pwsh')).toBeNull()
    expect(shellFlags('/bin/tcsh')).toEqual([['-ic'], ['-c']])
    expect(shellFlags('/usr/bin/fish')![0]).toEqual(['-i', '-l', '-c'])
    expect(await shellEnv({ platform: 'win32' })).toBeNull()
    expect(await shellEnv({ shell: 'bash', env: {} })).toBeNull()
  })
})
