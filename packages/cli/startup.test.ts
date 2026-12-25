import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Problem } from './src/lib'
import { program } from './src/serve/backend'
import { readConfig } from './src/serve/config'
import { recoverStartup, resetStartup, STARTUP_WAITS, startupKey, startupStatus } from './src/serve/startup'

describe('a background service that cannot start', () => {
  let folder: string
  let was: NodeJS.ProcessEnv
  let said: string[]
  const options = () => ({ supervised: true, signal: new AbortController().signal, say: (line: string) => said.push(line) })
  const fail = (code = 'offline') =>
    recoverStartup(async () => {
      throw new Problem('private explanation', code)
    }, options())
  const record = () => JSON.parse(readFileSync(path.join(folder, 'startup.json'), 'utf8'))
  beforeEach(() => {
    was = { ...process.env }
    folder = mkdtempSync(path.join(os.tmpdir(), 'it-startup-'))
    process.env.IT_HOME = folder
    process.env.IT_PORT = '39001'
    process.env.IT_SHELL_ENV = 'off'
    delete process.env.IT_BACKEND_BIN
    said = []
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
  })
  afterEach(() => {
    vi.useRealTimers()
    process.env = was
    rmSync(folder, { recursive: true, force: true })
  })

  test('stops downloading a backend whose checksum is wrong until a person retries it', async () => {
    let requests = 0
    const server = http.createServer((_req, res) => {
      requests++
      res.writeHead(200).end('not a backend archive')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('The test server has no port.')
    process.env.IT_BACKEND_RELEASES = `http://127.0.0.1:${address.port}`
    const start = () =>
      recoverStartup(async () => {
        await program(() => {})
        return false
      }, options())
    try {
      expect(await start()).toBe(false)
      expect(startupStatus()).toMatchObject({ failures: 1, code: 'checksum', paused: true, retryAt: null })
      expect(await start()).toBe(false)
      expect(requests).toBe(1)
      expect(said.join('\n')).toContain('it service install')
      expect(said.join('\n')).not.toContain('private explanation')
      // A new process sees the persisted stop before it tries to read settings or fetch anything.
      const child = spawnSync(process.execPath, ['packages/cli/dist/it.mjs', 'serve', '--supervised'], { env: process.env, encoding: 'utf8', timeout: 15_000 })
      expect([child.status, child.stderr]).toEqual([0, expect.stringContaining('automatic startup stopped')])
      expect(requests).toBe(1)
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  test('tells whoever counts failures of every failed start and how many in a row, also where no other is tried', async () => {
    const told: [unknown, number][] = []
    const failing = (error: unknown) =>
      recoverStartup(
        async () => {
          throw error
        },
        { ...options(), failure: (err, failures) => void told.push([err, failures]) },
      )
    const offline = new Problem('private explanation', 'offline')
    await expect(failing(offline)).rejects.toBe(offline)
    vi.setSystemTime(Date.now() + STARTUP_WAITS[0])
    await expect(failing(offline)).rejects.toBe(offline)
    expect(told).toEqual([
      [offline, 1],
      [offline, 2],
    ])
    // One that a person must change something for is not tried again, and is told of all the same
    resetStartup()
    const unread = new Problem('private explanation', 'record_unread')
    expect(await failing(unread)).toBe(false)
    expect(told.at(-1)).toEqual([unread, 1])
    // With automatic starts stopped, nothing is started, so nothing fails
    expect(await failing(unread)).toBe(false)
    expect(told).toHaveLength(3)
  })
  test('a count of failures that throws stops nothing', async () => {
    const offline = new Problem('private explanation', 'offline')
    await expect(
      recoverStartup(
        async () => {
          throw offline
        },
        {
          ...options(),
          failure: () => {
            throw new Error('the count failed')
          },
        },
      ),
    ).rejects.toBe(offline)
    expect(startupStatus()).toMatchObject({ failures: 1, code: 'offline' })
  })

  test.each([
    new Problem('The backend program could not be fetched.', 'offline'),
    ...['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT'].map((code) => Object.assign(new Error('private explanation'), { code })),
    new TypeError('fetch failed', { cause: Object.assign(new Error('DNS is unavailable'), { code: 'ENOTFOUND' }) }),
    new DOMException('The request timed out.', 'TimeoutError'),
  ])('keeps retrying a temporary failure at the last interval, then starts when it clears: %s', async (error) => {
    const run = vi.fn(async () => {
      throw error
    })
    for (const [index, delay] of [30_000, 120_000, 600_000, 600_000, 600_000, 600_000, 600_000].entries()) {
      const failures = index + 1
      const now = Date.now()
      await expect(recoverStartup(run, options())).rejects.toBe(error)
      expect(startupStatus()).toMatchObject({ failures, retryAt: now + delay, paused: false })
      vi.setSystemTime(now + delay)
    }
    expect(run).toHaveBeenCalledTimes(7)
    const ready = vi.fn(async (ready: () => void) => {
      ready()
      return false
    })
    expect(await recoverStartup(ready, options())).toBe(false)
    expect(ready).toHaveBeenCalledOnce()
    expect(startupStatus()).toBeUndefined()
    expect(said.join('\n')).not.toContain('private explanation')
  })

  test('keeps retrying a missing backend download after the fourth attempt', async () => {
    let requests = 0
    const server = http.createServer((_req, res) => {
      requests++
      res.writeHead(404).end('not here')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('The test server has no port.')
    process.env.IT_BACKEND_RELEASES = `http://127.0.0.1:${address.port}`
    try {
      for (let failures = 1; failures <= 5; failures++) {
        await expect(
          recoverStartup(async () => {
            await program(() => {})
            return false
          }, options()),
        ).rejects.toMatchObject({ code: 'offline' })
        expect(startupStatus()).toMatchObject({ failures, paused: false })
        vi.setSystemTime(record().retryAt)
      }
      expect(requests).toBe(5)
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  test('does not wait on a computer that was started since the last start failed, and waits again where that one fails as well', async () => {
    for (let n = 0; n < 3; n++) {
      await expect(fail()).rejects.toMatchObject({ code: 'offline' })
      if (n < 2) vi.setSystemTime(record().retryAt)
    }
    // Ten minutes are left to wait, and two have gone by
    vi.setSystemTime(Date.now() + 120_000)
    const run = vi.fn(async () => {
      throw new Problem('private explanation', 'offline')
    })
    // Started before the last try: the wait goes on
    const controller = new AbortController()
    const waiting = recoverStartup(run, { ...options(), signal: controller.signal, uptime: () => 121 })
    controller.abort()
    expect(await waiting).toBe(false)
    expect(run).not.toHaveBeenCalled()
    expect(said.at(-1)).toBe('startup retry waits 480 seconds (offline)')
    // Started since
    await expect(recoverStartup(run, { ...options(), uptime: () => 60 })).rejects.toMatchObject({ code: 'offline' })
    expect(run).toHaveBeenCalledOnce()
    expect(said).toContain('the computer was started since the last failed start (offline); trying at once')
    expect(startupStatus()).toMatchObject({ failures: 4, retryAt: Date.now() + 600_000 })
    const again = new AbortController()
    const later = recoverStartup(run, { ...options(), signal: again.signal, uptime: () => 60 })
    again.abort()
    expect(await later).toBe(false)
    expect(run).toHaveBeenCalledOnce()
  })

  test('does not wait less where only a person can put it right, whenever the computer was started', async () => {
    expect(await fail('checksum')).toBe(false)
    const run = vi.fn(async () => false)
    expect(await recoverStartup(run, { ...options(), uptime: () => 0 })).toBe(false)
    expect(run).not.toHaveBeenCalled()
  })

  test('does not start again while waiting, and can be stopped during the wait', async () => {
    await expect(fail()).rejects.toMatchObject({ code: 'offline' })
    const controller = new AbortController()
    const run = vi.fn(async () => false)
    const pending = recoverStartup(run, { ...options(), signal: controller.signal })
    controller.abort()
    expect(await pending).toBe(false)
    expect(run).not.toHaveBeenCalled()
    expect(record().failures).toBe(1)
  })

  test.each(['manual start', 'reset', 'later retry', 'paused retry', 'changed settings'])(
    'does not use a stale attempt after waiting through a %s',
    async (change) => {
      await expect(fail()).rejects.toMatchObject({ code: 'offline' })
      const before = { ...record(), retryAt: Date.now() + 10 }
      writeFileSync(path.join(folder, 'startup.json'), JSON.stringify(before))
      const run = vi.fn(async () => {
        throw new Problem('a manual service is already running', 'already_running')
      })
      const pending = recoverStartup(run, options())
      expect(said.at(-1)).toContain('startup retry waits')
      if (change === 'manual start') {
        const manual = vi.fn(async (ready: () => void) => {
          ready()
          return false
        })
        await recoverStartup(manual, { ...options(), supervised: false })
        expect(manual).toHaveBeenCalledOnce()
      } else if (change === 'reset') resetStartup()
      else if (change === 'later retry') {
        writeFileSync(path.join(folder, 'startup.json'), JSON.stringify({ ...before, failures: 2, retryAt: Date.now() + STARTUP_WAITS[1] }))
      } else if (change === 'paused retry') {
        writeFileSync(path.join(folder, 'startup.json'), JSON.stringify({ ...before, code: 'settings', retryAt: null }))
      } else if (change === 'changed settings') writeFileSync(path.join(folder, 'service.json'), 'changed settings')
      const kept = existsSync(path.join(folder, 'startup.json')) ? readFileSync(path.join(folder, 'startup.json'), 'utf8') : undefined
      await expect(pending).resolves.toBe(false)
      expect(run).not.toHaveBeenCalled()
      if (kept === undefined) expect(existsSync(path.join(folder, 'startup.json'))).toBe(false)
      else expect(readFileSync(path.join(folder, 'startup.json'), 'utf8')).toBe(kept)
    },
  )

  test('counts another failure after waiting when the retry record and settings are unchanged', async () => {
    await expect(fail()).rejects.toMatchObject({ code: 'offline' })
    writeFileSync(path.join(folder, 'startup.json'), JSON.stringify({ ...record(), retryAt: Date.now() + 10 }))
    await expect(fail()).rejects.toMatchObject({ code: 'offline' })
    expect(record()).toMatchObject({ failures: 2, retryAt: Date.now() + STARTUP_WAITS[1] })
  })

  test('stops at once for a failure that requires changed data or settings, without changing either', async () => {
    writeFileSync(path.join(folder, 'service.json'), 'settings left intact')
    for (const code of ['settings', 'backend_releases', 'backend_program', 'backend_older', 'database_unopened', 'record_unread']) {
      resetStartup()
      expect(await fail(code)).toBe(false)
      expect(startupStatus()).toMatchObject({ failures: 1, code, paused: true })
    }
    expect(readFileSync(path.join(folder, 'service.json'), 'utf8')).toBe('settings left intact')
  })

  test.each(['copy_failed', 'port_changed', 'settings_refused', 'functions_refused'])(
    'keeps automatic attempts paused when the backend reports %s',
    async (code) => {
      expect(await fail(code)).toBe(false)
      expect(startupStatus()).toMatchObject({ failures: 1, code, paused: true, retryAt: null })
      expect(await fail(code)).toBe(false)
      expect(startupStatus()).toMatchObject({ failures: 1, code, paused: true, retryAt: null })
      expect(said.join('\n')).toContain('it service install')
    },
  )

  test('pauses for an invalid configured port and starts again once the port is corrected', async () => {
    const config = { port: 39001, network: false, instanceSecret: '0'.repeat(64), adminKey: 'test', sessionSecret: 'test' }
    writeFileSync(path.join(folder, 'service.json'), JSON.stringify(config))
    process.env.IT_PORT = 'not-a-port'
    const run = vi.fn(async (ready: () => void) => {
      expect(readConfig()).toEqual(config)
      ready()
      return false
    })
    expect(await recoverStartup(run, options())).toBe(false)
    expect(startupStatus()).toMatchObject({ failures: 1, code: 'invalid', paused: true, retryAt: null })
    expect(await recoverStartup(run, options())).toBe(false)
    expect(run).toHaveBeenCalledOnce()
    process.env.IT_PORT = '39001'
    expect(await recoverStartup(run, options())).toBe(false)
    expect(run).toHaveBeenCalledTimes(2)
    expect(startupStatus()).toBeUndefined()
    expect(JSON.parse(readFileSync(path.join(folder, 'service.json'), 'utf8'))).toEqual(config)
  })

  test('retries changed settings, a replaced custom backend, and an explicit manual start', async () => {
    expect(await fail('settings')).toBe(false)
    const key = startupKey()
    process.env.IT_PORT = '39011'
    expect(startupKey()).not.toBe(key)
    await expect(fail()).rejects.toMatchObject({ code: 'offline' })
    expect(record().failures).toBe(1)
    process.env.IT_BACKEND_BIN = path.join(folder, 'custom-backend')
    const missing = startupKey()
    writeFileSync(process.env.IT_BACKEND_BIN, 'a repaired program')
    expect(startupKey()).not.toBe(missing)
    // A new release has another key, so a record of an earlier release cannot suppress it.
    const earlier = { ...record(), key: '0'.repeat(64), retryAt: null }
    writeFileSync(path.join(folder, 'startup.json'), JSON.stringify(earlier))
    await expect(fail()).rejects.toMatchObject({ code: 'offline' })
    expect(record().failures).toBe(1)
    let ran = false
    await recoverStartup(
      async () => {
        ran = true
        return false
      },
      { ...options(), supervised: false },
    )
    expect(ran).toBe(true)
    expect(existsSync(path.join(folder, 'startup.json'))).toBe(false)
  })

  test('forgets startup failures once ready and lets a later crash restart normally', async () => {
    await expect(fail()).rejects.toMatchObject({ code: 'offline' })
    vi.setSystemTime(record().retryAt)
    await expect(
      recoverStartup(async (ready) => {
        ready()
        throw new Problem('crashed', 'backend_exited')
      }, options()),
    ).rejects.toMatchObject({ code: 'backend_exited' })
    expect(startupStatus()).toBeUndefined()
    await expect(fail()).rejects.toMatchObject({ code: 'offline' })
    expect(record().failures).toBe(1)
  })

  test('counts a backend that ends while the door is still starting', async () => {
    const controller = new AbortController()
    await expect(
      recoverStartup(
        async () => {
          controller.abort()
          return true
        },
        { ...options(), signal: controller.signal },
      ),
    ).rejects.toMatchObject({ code: 'backend_exited' })
    expect(startupStatus()).toMatchObject({ failures: 1, paused: false, code: 'backend_exited' })
  })

  test.each([
    { contents: '{broken', supervised: true },
    { contents: JSON.stringify({ failures: 'many' }), supervised: true },
    { contents: 'directory', supervised: true },
    { contents: '{broken', supervised: false },
  ])('moves an unreadable retry record aside, reports it once and starts: $contents, supervised $supervised', async ({ contents, supervised }) => {
    const file = path.join(folder, 'startup.json')
    if (contents === 'directory') mkdirSync(file)
    else writeFileSync(file, contents)
    const run = vi.fn(async (ready: () => void) => {
      ready()
      return false
    })
    expect(startupStatus()).toBeUndefined()
    expect(await recoverStartup(run, { ...options(), supervised })).toBe(false)
    expect(run).toHaveBeenCalledOnce()
    expect(existsSync(file)).toBe(false)
    expect(existsSync(`${file}.unreadable`)).toBe(true)
    if (contents !== 'directory') expect(readFileSync(`${file}.unreadable`, 'utf8')).toBe(contents)
    expect(said).toEqual(['startup.json could not be read; kept as startup.json.unreadable and its retry count forgotten'])
    expect(await recoverStartup(run, { ...options(), supervised })).toBe(false)
    expect(run).toHaveBeenCalledTimes(2)
    expect(said).toHaveLength(1)
  })

  test('starts with a fresh count when the retry record becomes unreadable during the wait', async () => {
    await expect(fail()).rejects.toMatchObject({ code: 'offline' })
    writeFileSync(path.join(folder, 'startup.json'), JSON.stringify({ ...record(), retryAt: Date.now() + 10 }))
    const run = vi.fn(async () => {
      throw new Problem('The connection is still down.', 'offline')
    })
    const pending = recoverStartup(run, options())
    writeFileSync(path.join(folder, 'startup.json'), '{broken')
    await expect(pending).rejects.toMatchObject({ code: 'offline' })
    expect(run).toHaveBeenCalledOnce()
    expect(record()).toMatchObject({ failures: 1, retryAt: Date.now() + STARTUP_WAITS[0] })
    expect(readFileSync(path.join(folder, 'startup.json.unreadable'), 'utf8')).toBe('{broken')
    expect(said.filter((line) => line.includes('startup.json.unreadable'))).toHaveLength(1)
  })
})
