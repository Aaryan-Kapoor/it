// That what the site draws is styled wherever it is drawn: every class a component names has a rule
// in some stylesheet, and the rules every view leans on are not kept to one view.
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'

const here = path.dirname(fileURLToPath(import.meta.url))
const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)]))
const all = files(here)
const sheets = all.filter((f) => f.endsWith('.css')).map((f) => ({ file: path.basename(f), text: readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '') }))
const styled = new Set(sheets.flatMap((s) => [...s.text.matchAll(/\.(-?[a-zA-Z_][\w-]*)/g)].map((m) => m[1])))

/**
 * Classes a component names that carry no style of their own: tests, the end-to-end suite and
 * scripts find things by them, or a rule styles what is inside them by another name. A class is
 * added here only when that is so, never to quiet this test about one whose rule went missing.
 */
const UNSTYLED = new Set([
  'badge',
  'bar',
  'bell',
  'caption',
  'card-meta',
  'check-name',
  'cp-label',
  'checks',
  'count',
  'cover',
  'hello-did',
  'hello-say--dialog',
  'icon',
  'install',
  'join',
  'newer',
  'note',
  'note-buttons',
  'page-bar',
  'page-meta',
  'page-nav-meta-part',
  'page-request-refused',
  'page-title',
  'toasts',
  'tray',
  'tray-head',
  'tray-note',
  'tray-panel',
  'wake-mode-say',
  'wake-modes-name',
  'windows',
])

/** Every whole class a component names in its markup, by the file it is named in; the parts of a name that is put together as the page runs are left out. */
function named(): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>()
  for (const f of all.filter((f) => f.endsWith('.tsx') && !f.includes('.test.'))) {
    const source = readFileSync(f, 'utf8')
    for (const m of source.matchAll(/className=(?:"([^"]*)"|\{`([^`]*)`\}|\{'([^']*)'\})/g)) {
      const text = (m[1] ?? m[2] ?? m[3] ?? '').replace(/\$\{[^}]*\}/g, ' ')
      for (const name of text.split(/\s+/)) {
        if (!/^[a-z][\w-]*[a-z0-9]$/.test(name)) continue
        if (!out.has(name)) out.set(name, new Set())
        out.get(name)!.add(path.basename(f))
      }
    }
  }
  return out
}

describe('the site’s stylesheets', () => {
  test('every class a component names is styled by some stylesheet, but for the few that only name a thing', () => {
    const unstyled = [...named()].filter(([name]) => !styled.has(name) && !UNSTYLED.has(name)).map(([name, in_]) => `${name} (${[...in_].join(', ')})`)
    expect(unstyled).toEqual([])
  })

  test('the classes kept as names alone are still named somewhere, so the list does not outlive them', () => {
    const names = named()
    expect([...UNSTYLED].filter((name) => !names.has(name))).toEqual([])
  })

  test('the pairing card and the waiting screen are in the middle by the room around them, so that one taller than the screen begins at its top', () => {
    const shared = sheets.find((s) => s.file === 'styles.css')!.text
    // Centred by the box, what did not fit began above it, where nothing can be scrolled to
    expect(/\n\.door,\s*\n\.splash \{([^}]*)\}/.exec(shared)![1]).not.toContain('justify-content')
    expect(shared).toMatch(/\.door > :first-child,\s*\.splash > :first-child \{\s*margin-top: auto;/)
    expect(shared).toMatch(/\.door > :last-child,\s*\.splash > :last-child \{\s*margin-bottom: auto;/)
  })

  test('a notice comes under the notices of the site, clear of a call under a page’s bar and beside the box or the seat the person opened, and its foot stays above a phone’s home bar', () => {
    const rules = sheets
      .flatMap((s) => [...s.text.matchAll(/([^{}]+)\{([^{}]*)\}/g)])
      .filter(([, selector]) => /\.toast-stack\s*$/.test(selector!))
      .map(([, selector, rule]) => ({ selector: selector!.trim(), rule: rule! }))
    const ofSite = rules.filter((r) => !r.selector.includes('[data-view="page"]') && /top: calc\(var\(--bar-h/.test(r.rule))
    expect(ofSite.map((r) => r.rule.includes('var(--notices-h, 0px)'))).toEqual([true, true])
    const footed = rules.filter((r) => /[^-]bottom: calc|bottom: \d/.test(r.rule))
    expect(footed.filter((r) => !r.rule.includes('safe-area-inset-bottom'))).toEqual([])
    expect(footed.some((r) => r.selector.includes('.page-call') && r.selector.includes('.page-view > .call-seen'))).toBe(true)
    // Under the line of an archived workspace, whose seat or box has the foot
    expect(
      rules.filter((r) => r.selector.includes('.page-view > .notice')).map((r) => [r.rule.includes('var(--notices-h, 0px)'), r.rule.includes('bottom: auto')]),
    ).toEqual([[true, true]])
    const beside = rules.filter((r) => /right: auto/.test(r.rule)).map((r) => r.selector)
    expect(beside).toHaveLength(1)
    for (const opened of ['.page-talk--open', '.ws-seat--open', '.ws-cap-call']) expect(beside[0]).toContain(opened)
  })

  test('what a page’s bar says of an error or of clicks refused has a row of its own, and moves none of the bar’s buttons', () => {
    const shared = sheets.find((s) => s.file === 'styles.css')!.text
    expect(/\n\.page-nav > \.status \{([^}]*)\}/.exec(shared)![1]).toContain('flex-basis: 100%')
  })

  test('an icon and an agent app’s mark are blocks of their own size in every view, by a rule that no view keeps to itself', () => {
    const shared = sheets.find((s) => s.file === 'styles.css')!.text
    const rule = /(?:^|\n)\.amark,\s*\n\.glyph \{([^}]*)\}/.exec(shared)
    expect(rule, 'styles.css has the rule for .amark and .glyph').not.toBeNull()
    expect(rule![1]).toContain('display: block')
    expect(rule![1]).toContain('flex: none')
  })

  test('what has the keys keeps its own corners: the ring’s rule sets none, but by one that gives way to every other', () => {
    const shared = sheets.find((s) => s.file === 'styles.css')!.text
    expect(/\n:focus-visible \{([^}]*)\}/.exec(shared)![1]).not.toContain('border-radius')
    expect(shared).toMatch(/\n:where\(:focus-visible\) \{\n {2}border-radius: 4px;/)
  })

  test('in a workspace, what has its edge from a shadow has a border where High Contrast draws no shadow', () => {
    const sheet = sheets.find((s) => s.file === 'workspace.css')!.text
    const at = sheet.indexOf('@media (forced-colors: active)')
    const forced = new Set(sheet.slice(at, sheet.indexOf('border: 1px solid CanvasText', at)).match(/\.ws-[\w-]+/g))
    // An edge a pixel wide; the wider ones are a state of something that has one, and a dot has none
    const edged = [...sheet.slice(0, at).matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter(([, selector, rule]) => /inset 0 0 0 1px/.test(rule!) && !selector!.includes('::'))
      .flatMap(([, selector]) => selector!.split(',').map((s) => s.match(/\.ws-[\w-]+/g)?.at(-1)))
    expect(edged.length).toBeGreaterThan(15)
    expect(edged.filter((name) => !name || !forced.has(name))).toEqual([])
  })

  test('what is told by an amber or a red edge has a thicker one in High Contrast, which draws neither, and a call has an edge of its own there', () => {
    const forced = (file: string) => {
      const sheet = sheets.find((s) => s.file === file)!.text
      return sheet.slice(sheet.indexOf('@media (forced-colors: active)'))
    }
    expect(forced('grid.css')).toMatch(/\.page-card\[data-state="needs"\] \.card-preview::after \{\s*border-width: 3px;/)
    expect(forced('workspace.css')).toMatch(/\.ws-rest-b:is\(\[data-s="needs"\], \[data-s="failed"\]\) \{\s*border-width: 3px;/)
    expect(forced('workspace.css')).toMatch(/\.ws-rest-b\[data-s="working"\]::before \{\s*forced-color-adjust: none;/)
    expect(
      /([^{}]*)\{\s*border: 1px solid CanvasText;/
        .exec(forced('styles.css').replace(/^[^{]*\{/, ''))![1]!
        .split(',')
        .map((s) => s.trim()),
    ).toEqual(expect.arrayContaining(['.call', '.call-seen']))
  })

  test('the row of a menu that has the keys has an edge wherever its ring is taken away for a tint, which alone can hardly be seen', () => {
    const rules = sheets
      .flatMap((s) => [...s.text.matchAll(/([^{}]+)\{([^{}]*)\}/g)])
      .map(([, selector, rule]) => ({ of: selector!.split(',').map((s) => s.trim()), rule: rule! }))
    const keyed = (r: { of: string[] }) => r.of.filter((s) => s.endsWith(':focus-visible'))
    const tinted = rules.filter((r) => /outline: (0|none)/.test(r.rule) && /background: var\(--panel-2\)/.test(r.rule)).flatMap(keyed)
    const edged = new Set(rules.filter((r) => r.rule.includes('box-shadow: inset 0 0 0 1px var(--seg-on-line)')).flatMap(keyed))
    expect(tinted.length).toBeGreaterThan(3)
    expect(tinted.filter((s) => !edged.has(s))).toEqual([])
  })

  test('paper has the colours of the light scheme, whatever scheme the screen has', () => {
    expect(sheets.find((s) => s.file === 'styles.css')!.text).toMatch(/@media \(prefers-color-scheme: light\), print \{\s*:root \{\s*color-scheme: light;/)
  })

  test('that a message is too long is said in one colour above a page and in a workspace: it waits for the person, and nothing failed', () => {
    const says = (file: string, selector: RegExp) => /color: ([^;]*);/.exec(selector.exec(sheets.find((s) => s.file === file)!.text)?.[1] ?? '')?.[1]
    expect(says('styles.css', /\n\.page-talk-form \.page-talk-long \{([^}]*)\}/)).toBe('var(--wait)')
    expect(says('workspace.css', /\n\.ws-box-refused \{([^}]*)\}/)).toBe('var(--wait)')
  })

  test('the seat opens as a sheet in the very windows where it rests as a button', () => {
    const query = /RESTS_AS_BUTTON = '([^']+)'/.exec(readFileSync(path.join(here, 'workspace-seat.tsx'), 'utf8'))![1]!
    const seat = sheets.find((s) => s.file === 'workspace.css')!.text
    const block = seat.slice(seat.indexOf(`@media ${query} {`))
    expect(seat).toContain(`@media ${query} {`)
    expect(block.slice(0, block.indexOf('\n}\n'))).toMatch(/\.ws-seat--open \{\s*left: 0;\s*right: 0;/)
  })

  test('nothing is measured by 100vh, which on a phone is taller than what is in view', () => {
    expect(sheets.filter((s) => /\b100vh\b/.test(s.text)).map((s) => s.file)).toEqual([])
  })
})
