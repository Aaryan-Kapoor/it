// What the first screen does where the site's script never runs (public/first.js), as index.html has it
// before anything of the site runs: the browser cannot read the script, or it did not come.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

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
  window.addEventListener = ((kind: string, fn: EventListener, capture?: boolean) => {
    heard.push([kind, fn])
    listen.call(window, kind, fn, capture)
  }) as typeof window.addEventListener
})
afterEach(() => {
  window.addEventListener = listen
  for (const [kind, fn] of heard) for (const capture of [false, true]) window.removeEventListener(kind, fn, capture)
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

describe('a script that did not come', () => {
  let loads = 0
  let asks: string[] = []
  /** Whether It answers when it is asked whether it is there. */
  let there = true
  beforeEach(() => {
    loads = 0
    asks = []
    there = true
    sessionStorage.clear()
    vi.useFakeTimers()
    vi.stubGlobal('location', { reload: () => void loads++ })
    vi.stubGlobal(
      'XMLHttpRequest',
      class {
        status = 0
        onloadend = () => {}
        open = (method: string, to: string) => void asks.push(`${method} ${to}`)
        send = () => {
          this.status = there ? 200 : 0
          this.onloadend()
        }
      },
    )
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })
  /** The page as it is loaded, with a script or a style of it that the browser failed to get. */
  const opens = (what: 'module' | 'style' = 'module') => {
    for (const [kind, fn] of heard.splice(0)) for (const capture of [false, true]) window.removeEventListener(kind, fn, capture)
    for (const p of document.querySelectorAll('#first p, #first button')) p.remove()
    run()
    const it = document.head.appendChild(document.createElement(what === 'module' ? 'script' : 'link'))
    // One of no type the stand-in browser would go and get
    Object.defineProperty(it, 'type', { value: what === 'module' ? 'module' : '' })
    // As a browser says it: to the element alone, and to nothing around it
    it.dispatchEvent(new Event('error'))
    it.remove()
  }
  const button = () => document.querySelector<HTMLButtonElement>('#first button')

  test('has the page loaded again, three times with more time between them, and then it is said, with a button that does it', () => {
    for (const [n, wait] of [1000, 2000, 4000].entries()) {
      opens()
      vi.advanceTimersByTime(wait - 1)
      expect([loads, words()]).toEqual([n, undefined])
      vi.advanceTimersByTime(1)
      expect(loads).toBe(n + 1)
    }
    expect(asks).toEqual(['HEAD /', 'HEAD /', 'HEAD /'])
    opens()
    expect([words(), button()?.textContent]).toEqual(['It could not be loaded. Check the connection, and load it again.', 'Load it again'])
    vi.advanceTimersByTime(60_000)
    expect(loads).toBe(3)
    button()!.click()
    expect(loads).toBe(4)
    // Where nobody is there to press it, as seldom as this
    vi.advanceTimersByTime(540_000)
    expect(loads).toBe(5)
    // And one that did not come at another time is no more of the same
    opens()
    expect(words()).toBeUndefined()
    vi.advanceTimersByTime(1000)
    expect(loads).toBe(6)
  })

  test('has it loaded again only once It answers, and never put the browser’s error page in its place', () => {
    there = false
    opens()
    vi.advanceTimersByTime(3000)
    expect([loads, asks.length, words()]).toEqual([0, 2, undefined])
    vi.advanceTimersByTime(4000)
    expect([loads, document.querySelectorAll('#first p').length]).toEqual([0, 1])
    vi.advanceTimersByTime(600_000)
    expect(loads).toBe(0)
    there = true
    vi.advanceTimersByTime(600_000)
    expect(loads).toBe(1)
  })

  test('is said at once in a browser that keeps nothing, where nobody could count how often it was loaded', () => {
    vi.stubGlobal('sessionStorage', {
      getItem: () => {
        throw new Error('The operation is insecure.')
      },
    })
    opens()
    expect(button()).not.toBeNull()
    vi.advanceTimersByTime(60_000)
    expect(loads).toBe(0)
  })

  test('is not asked for again by a browser too old for it, which is told that alone', () => {
    vi.stubGlobal('AbortSignal', {})
    opens()
    vi.advanceTimersByTime(60_000)
    expect(words()).toMatch(/^This browser is too old for It/)
    expect([loads, asks, button()]).toEqual([0, [], null])
  })

  test('is the site’s own alone: nothing is done for a style that did not come, nor once the site has begun', () => {
    opens('style')
    vi.advanceTimersByTime(60_000)
    document.getElementById('root')!.innerHTML = '<main class="splash"></main>'
    opens()
    vi.advanceTimersByTime(60_000)
    expect([loads, asks]).toEqual([0, []])
  })
})

/** Each refused by a browser that reads ES5 and no more. */
const NEWER = [
  'f(a,)',
  'new F(a,)',
  'function f(a,) {}',
  'var f = () => 1',
  'var a = `b`',
  'let a',
  'const a = 1',
  'try {} catch {}',
  'a = b ** 2',
  'a?.b',
  'a = b ?? c',
  'var a = { b }',
  'var a = { b() {} }',
  'var a = [...b]',
  'for (var a of b) {}',
  'function f(a = 1) {}',
  'class A {}',
  'async function f() {}',
  'function* f() {}',
  'var { a } = b',
  'a = 0b1',
  'a = 1_000',
  'a = /b/u',
]
/**
 * What of a script is newer than ES5, which is all that the oldest of those browsers read. TypeScript
 * writes most of it otherwise when it is told to write for them. What it leaves as it is, a comma
 * after the last argument and the newer flags of a regular expression, is looked for by itself.
 */
function newer(code: string): string[] {
  const { ES5, ESNext } = ts.ScriptTarget
  const written = (target: ts.ScriptTarget) => ts.transpileModule(code, { compilerOptions: { target } }).outputText
  const found = written(ES5) === written(ESNext) ? [] : ['syntax']
  const look = (node: ts.Node): void => {
    const listed = ts.isCallExpression(node) || ts.isNewExpression(node) ? node.arguments : ts.isFunctionLike(node) ? node.parameters : undefined
    if (listed?.hasTrailingComma) found.push('a comma at the end')
    if (ts.isRegularExpressionLiteral(node) && /[^gim]/.test(node.text.slice(node.text.lastIndexOf('/') + 1))) found.push('a flag')
    ts.forEachChild(node, look)
  }
  look(ts.createSourceFile('first.js', code, ESNext, false, ts.ScriptKind.JS))
  return found
}

test('it is written in what the oldest of those browsers read, and comes before the site’s own script, which it hears refused', () => {
  expect(newer(source)).toEqual([])
  for (const code of NEWER) expect(newer(code), code).not.toEqual([])
  expect(page.indexOf('src="/first.js"')).toBeGreaterThan(0)
  expect(page.indexOf('src="/first.js"')).toBeLessThan(page.indexOf('type="module"'))
})
