// A look at the agent apps that is broken off, with a real command that hangs: it gives up at
// once, and leaves nothing running, on Windows too, where a shell starts the command
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { alive } from './src/serve/task'
import { detectAll } from './src/setup'

const before = { ...process.env }
let folder = ''
afterEach(() => {
  for (const name of Object.keys(process.env)) if (!(name in before)) delete process.env[name]
  Object.assign(process.env, before)
  rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

const until = async (so: () => boolean, ms = 15_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 20))) if (so()) return true
  return so()
}

test('ends the command that hangs, runs no other, and comes back at once', async () => {
  folder = mkdtempSync(path.join(os.tmpdir(), 'it-look-'))
  const bin = path.join(folder, 'bin')
  mkdirSync(bin)
  const began = path.join(folder, 'began')
  const hangs = path.join(folder, 'hangs.cjs')
  // Notes the process each time it is started, and stays
  writeFileSync(hangs, `require('node:fs').appendFileSync(${JSON.stringify(began)}, process.pid + '\\n'); setInterval(() => {}, 1000)`)
  if (process.platform === 'win32') writeFileSync(path.join(bin, 'codex.cmd'), `@echo off\r\n"${process.execPath}" "${hangs}"\r\n`)
  else {
    writeFileSync(path.join(bin, 'codex'), `#!/bin/sh\nexec '${process.execPath}' '${hangs}'\n`)
    chmodSync(path.join(bin, 'codex'), 0o755)
  }
  process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`
  process.env.IT_HOME = path.join(folder, 'it')
  process.env.CODEX_HOME = path.join(folder, 'codex')
  process.env.IT_HARNESSES = 'codex'
  const stop = new AbortController()
  const looking = detectAll(stop.signal)
  expect(await until(() => existsSync(began))).toBe(true)
  const at = Date.now()
  stop.abort()
  await looking
  // The command is given fifteen seconds where nothing breaks the look off
  expect(Date.now() - at).toBeLessThan(5000)
  const started = readFileSync(began, 'utf8').trim().split('\n').map(Number)
  expect(await until(() => !started.some(alive))).toBe(true)
  expect(readFileSync(began, 'utf8').trim().split('\n')).toHaveLength(started.length)
}, 60_000)
