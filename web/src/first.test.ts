// What the first screen says where the browser cannot read the site's script (public/first.js), as
// index.html has it before anything of the site runs.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

const here = path.dirname(fileURLToPath(import.meta.url))
const source = readFileSync(path.join(here, '../public/first.js'), 'utf8')
const page = readFileSync(path.join(here, '../index.html'), 'utf8')
const words = () => document.querySelector('#first p')?.textContent
/** The browser says that something failed, as it does of a script it refuses to read. */
const fails = (error: Error) => void window.dispatchEvent(new ErrorEvent('error', { message: String(error), error }))
let heard: [string, EventListener][] = []
const listen = window.addEventListener

beforeEach(() => {
  document.body.innerHTML = /<body>([\s\S]*)<\/body>/.exec(page)![1]!.replace(/<script[\s\S]*?<\/script>/g, '')
  window.addEventListener = ((kind: string, fn: EventListener) => {
    heard.push([kind, fn])
    listen.call(window, kind, fn)
  }) as typeof window.addEventListener
})
afterEach(() => {
  window.addEventListener = listen
  for (const [kind, fn] of heard) window.removeEventListener(kind, fn)
  heard = []
  delete (HTMLScriptElement.prototype as { noModule?: boolean }).noModule
  document.body.innerHTML = ''
})
const run = (modules = true) => {
  if (modules) Object.defineProperty(HTMLScriptElement.prototype, 'noModule', { value: false, configurable: true })
  new Function(source)()
}

test('a browser that refuses the site’s script is said to be too old for It, once, under the mark', () => {
  run()
  // However long the script takes, nothing is said until the browser has refused it
  expect(words()).toBeUndefined()
  fails(new TypeError('a script of an extension failed'))
  expect(words()).toBeUndefined()
  fails(new SyntaxError('Invalid regular expression: invalid group specifier name'))
  // (the test's own runner takes an error that nothing on the page hears for its own)
  window.addEventListener('error', () => {})
  fails(new SyntaxError('again'))
  expect(words()).toMatch(/^This browser is too old for It, which needs Safari 16\.4, /)
  expect(document.querySelectorAll('#first p')).toHaveLength(1)
  expect(document.querySelector('#first')!.getAttribute('role')).toBe('status')
})

test('one that knows no modules, which passes the script by in silence, is told at once', () => {
  run(false)
  expect(words()).toMatch(/^This browser is too old for It/)
})

test('one that reads the site’s script and has not what the site asks It with is told at once, and the site does not begin over the words', async () => {
  const timeout = AbortSignal.timeout
  try {
    ;(AbortSignal as { timeout?: unknown }).timeout = undefined
    run()
    expect(words()).toMatch(/^This browser is too old for It/)
    await import('./main')
    await new Promise((done) => setTimeout(done, 50))
    expect(words()).toMatch(/^This browser is too old for It/)
  } finally {
    AbortSignal.timeout = timeout
  }
})

test('a script of something else that cannot be read, as an extension’s, does not keep the site from a browser that can run it', async () => {
  vi.resetModules()
  run()
  window.addEventListener('error', () => {})
  fails(new SyntaxError('Unexpected token < in JSON at position 0'))
  expect(words()).toMatch(/^This browser is too old for It/)
  await import('./main')
  await vi.waitFor(() => expect(document.querySelector('#first')).toBeNull())
  expect(document.querySelector('#root')!.childElementCount).toBeGreaterThan(0)
  expect(document.body.textContent).not.toContain('too old')
})

test('nothing is said once the site has begun, whatever fails then', () => {
  run()
  document.getElementById('root')!.innerHTML = '<main class="splash"></main>'
  fails(new SyntaxError('Unexpected end of JSON input'))
  expect(document.body.textContent).not.toContain('too old')
})

test('it is written in what the oldest of those browsers read', () => {
  const code = source.replace(/^\s*\/\/.*$/gm, '')
  expect(code).not.toMatch(/=>|`|\?\.|\?\?|\b(const|let|class|async|await)\b/)
  // And comes before the site's own script, which it hears refused
  expect(page.indexOf('src="/first.js"')).toBeGreaterThan(0)
  expect(page.indexOf('src="/first.js"')).toBeLessThan(page.indexOf('type="module"'))
})
