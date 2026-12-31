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
  'starts',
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

  test('a notice comes under the notices of the site and ends in the window, clear of a call under a page’s bar and beside the box or the seat the person opened, and its foot stays above a phone’s home bar', () => {
    const rules = sheets
      .flatMap((s) => [...s.text.matchAll(/([^{}]+)\{([^{}]*)\}/g)])
      .filter(([, selector]) => /\.toast-stack\s*$/.test(selector!))
      .map(([, selector, rule]) => ({ selector: selector!.trim(), rule: rule! }))
    const ofSite = rules.filter((r) => !r.selector.includes('[data-view="page"]') && /--from: min\(calc\(var\(--bar-h/.test(r.rule))
    expect(ofSite.map((r) => r.rule.includes('var(--notices-h, 0px)'))).toEqual([true, true])
    // Measured from the edge it hangs from, in every place it has, it goes no further than the window, and what does not fit scrolls
    expect(rules[0]!.rule).toMatch(/max-height: calc\(100dvh - var\(--from\) - 24px\);[^}]*overflow-y: auto;/)
    expect(rules.filter((r) => /[^-](top|bottom): (?!auto|var\(--from\))/.test(r.rule))).toEqual([])
    const footed = rules.filter((r) => r.rule.includes('bottom: var(--from)'))
    expect(footed.filter((r) => !r.rule.includes('safe-area-inset-bottom'))).toEqual([])
    expect(footed.some((r) => r.selector.includes('.page-call') && r.selector.includes('.page-view > .call-seen'))).toBe(true)
    // Under the line of an archived workspace, whose seat or box has the foot
    expect(
      rules.filter((r) => r.selector.includes('.page-view > .notice')).map((r) => [r.rule.includes('var(--notices-h, 0px)'), r.rule.includes('bottom: auto')]),
    ).toEqual([[true, true]])
    // But for a seat whose button rests at the top, archived or not: one rule, of the same weight as that one and after it
    const places = rules.map((r) => r.selector.replace(/\/\*[\s\S]*?\*\//g, '').trim())
    const atTop = places.filter((s) => s.includes('.ws-seat--button'))
    expect(atTop).toEqual(['.shell[data-view="page"]:has(.ws-seat--button.ws-seat--high) .toast-stack'])
    expect(places.indexOf(atTop[0]!)).toBe(places.indexOf('.shell[data-view="page"]:has(.page-view > .notice) .toast-stack') + 1)
    expect(rules[places.indexOf(atTop[0]!)]!.rule).toMatch(/--from: calc\(12px[^;]*;\s*top: auto;/)
    const beside = rules.filter((r) => /right: auto/.test(r.rule)).map((r) => r.selector)
    expect(beside).toHaveLength(2)
    for (const opened of ['.page-talk--open', '.ws-seat--open', '.ws-cap-call']) expect(beside[0]).toContain(opened)
    // Narrower than that there is no room beside the box over a page but in a low window: otherwise a notice goes to the foot
    expect(beside[1]).toContain('.page-talk--open')
    const box = rules.filter((r) => r.selector.endsWith(':has(.page-talk--open) .toast-stack'))
    expect(box.map((r) => /--from: calc\(12px[^;]*;\s*top: auto;/.test(r.rule))).toEqual([true, false])
  })

  test('the box over a page ends in the window, over a keyboard too: what was said gives up its room, whole while there is room, and never the box or Send', () => {
    const shared = sheets.find((s) => s.file === 'styles.css')!.text
    /** All that the sheet says of just that selector. */
    const rule = (selector: string) =>
      [...shared.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
        .filter((m) => m[1]!.trim() === selector)
        .map((m) => m[2]!)
        .join('\n')
    expect(rule('.page-talk--open')).toMatch(/max-height: calc\(100dvh - var\(--bar-h[^;]*var\(--kb, 0px\)\)/)
    expect(rule('.page-talk-thread')).toMatch(/flex: 0 1 auto;[^}]*min-height: 0;/)
    for (const kept of ['.page-talk-head', '.page-talk-form']) expect(rule(kept)).toContain('flex: none')
    expect(rule('.page-talk-thread .page-talk-said .page-talk-text')).toContain('max-height: none')
    // The small card is cut through a line where it holds more: a whole number of its lines looked like all there was
    const lines = /max-height: min\(([\d.]+)em/.exec(rule('.page-talk-said .page-talk-text'))![1]
    expect((Number(lines) / 1.5) % 1).toBeGreaterThan(0.2)
  })

  test('what a page’s bar says of an error or of clicks refused has a row of its own, and moves none of the bar’s buttons', () => {
    const shared = sheets.find((s) => s.file === 'styles.css')!.text
    expect(/\n\.page-nav > \.status \{([^}]*)\}/.exec(shared)![1]).toContain('flex-basis: 100%')
  })

  test('an error is red in every place, also where the words beside it are muted', () => {
    const rules = sheets.flatMap((s) =>
      [...s.text.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
        of: m[1]!.split(',').map((one) => one.trim()),
        color: /(?:^|[\s;])color: ([^;]+);/.exec(m[2]!)?.[1],
      })),
    )
    const colour = (selector: string) => rules.filter((r) => r.color && r.of.includes(selector)).at(-1)?.color
    const beside = all
      .filter((f) => f.endsWith('.tsx'))
      .flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/className="([^"]*)"/g)].map((m) => m[1]!.split(' ')))
      // The banner of a Funnel has a red ground of its own
      .filter((names) => names.includes('error') && !names.includes('net-exposure'))
      .flatMap((names) => names.filter((name) => name !== 'error' && colour(`.${name}`)))
    expect(beside).toContain('net-said')
    expect(beside.filter((name) => colour(`.${name}.error`) !== 'var(--danger)')).toEqual([])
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

  test('what hangs from the bar over a page has the site’s own face, and every tone that the bar has another of', () => {
    const shared = sheets.find((s) => s.file === 'styles.css')!.text
    const ofBar = [...shared.matchAll(/\n(?: {2})?\.page-nav \{([^}]*)\}/g)].flatMap((m) => [...m[1]!.matchAll(/(--[\w-]+):/g)].map((t) => t[1]!))
    const back = /\n\.page-nav :is\(\.ws-menu, \.notif-panel, \.page-talk\) \{([^}]*)\}/.exec(shared)![1]!
    expect(new Set(ofBar).size).toBeGreaterThan(4)
    for (const tone of ofBar) {
      expect(back).toContain(`${tone}: var(--site-${tone.slice(2)});`)
      expect(shared).toContain(`--site-${tone.slice(2)}: var(${tone});`)
    }
    expect(back).toContain('font-family: var(--font);')
    expect(back).toContain('color: var(--fg);')
  })

  test('every menu is one: its box, its rows, how it comes and the row that has the keys are said once, for all of them', () => {
    const rules = sheets.flatMap((s) =>
      [...s.text.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ file: s.file, of: m[1]!.split(',').map((one) => one.trim()), rule: m[2]! })),
    )
    const boxes = ['.menu-list', '.menu-pop', '.ws-menu', '.ws-sub-screens', '.pop']
    const rows = ['.menu-list button', '.menu-pop button', '.ws-mi', '.ws-scr', '.pop-row']
    const once = (all: string[], own: RegExp) => {
      const told = rules.filter((r) => all.some((one) => r.of.includes(one)) && own.test(r.rule))
      expect(told.map((r) => [r.file, r.of])).toEqual([['styles.css', all]])
      return told[0]!.rule
    }
    const box = once(boxes, /(?:^|\s)(?:padding|border|border-radius|background|box-shadow|animation):/)
    expect(box).toMatch(/border: 1px solid var\(--line-strong\);\s*border-radius: var\(--card-radius\);/)
    expect(box).toContain('animation: pop-in')
    expect(once(rows, /(?:^|\s)(?:height|min-height|border-radius|font-size):/)).toMatch(/min-height: var\(--ctl-h\);/)
    expect(sheets.flatMap((s) => [...s.text.matchAll(/@keyframes pop-in /g)])).toHaveLength(1)
    for (const row of rows) {
      expect(rules.some((r) => r.of.includes(`${row}:focus-visible`) && r.rule.includes('box-shadow: inset 0 0 0 1px var(--seg-on-line)'))).toBe(true)
    }
  })

  test('what is said under a setting’s name is drawn alike on Machines, on Displays and in Settings', () => {
    const shared = sheets.find((s) => s.file === 'styles.css')!.text
    const said = (selector: string, what: string) =>
      new RegExp(`\\n\\s*${what}: ([^;]*);`).exec(new RegExp(`\\n${selector.replace('.', '\\.')} \\{([^}]*)\\}`).exec(shared)![1]!)?.[1]
    for (const what of ['font-size', 'line-height', 'color']) expect(said('.switch-sub', what), what).toBe(said('.row-sub', what))
    // The name over it is of a firmer weight, which the switch gives all that is in it
    expect(said('.switch-sub', 'font-weight')).toBe('400')
    // And the names themselves are one size
    expect(said('.wake-name', 'font-size')).toBe(said('.row-name', 'font-size'))
  })

  test('the buttons of a workspace have the site’s corners, and its main ones answer the pointer as every main button does', () => {
    const workspace = sheets.find((s) => s.file === 'workspace.css')!.text
    const corners = (selector: string) =>
      [...workspace.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
        .filter((m) => m[1]!.split(',').some((one) => one.trim() === selector))
        .flatMap((m) => [...m[2]!.matchAll(/border-radius: ([^;]*);/g)].map((r) => r[1]))
    for (const button of ['.ws-retry', '.ws-p-fail-try', '.ws-fail-a button', '.ws-stopb', '.ws-b', '.ws-tool']) {
      expect(corners(button), button).toEqual(['var(--r-sm)'])
    }
    for (const smaller of ['.ws-p-head .ws-b', '.ws-p-state .ws-stopb']) expect(corners(smaller), smaller).toEqual([])
    const lit = /([^{}]*button\.primary:hover[^{}]*)\{[^{}]*\}/.exec(sheets.find((s) => s.file === 'styles.css')!.text)![1]!
    for (const main of ['.page-talk-reply', '.page-talk-send', '.ws-send', '.cp-send', '.ws-retry', '.ws-p-fail-try', '.ws-fail-a button[data-primary]'])
      expect(lit).toContain(`${main}:hover`)
  })

  test('a talk with an agent has one size over a page and in the open seat, and one Send wherever it is, Start in the composer among them', () => {
    const text = (file: string) => sheets.find((s) => s.file === file)!.text
    const size = (file: string, selector: string) =>
      new RegExp(`\\n${selector.replaceAll('.', '\\.')} \\{[^}]*?font-size: ([^;]*);`).exec(text(file))?.[1] ?? null
    const words = size('styles.css', '.page-talk')
    expect(words).toBe('var(--t-body)')
    expect(size('styles.css', '.page-talk-box')).toBe(words)
    for (const said of ['.ws-m-you', '.ws-m-agent', '.ws-p-box textarea', '.ws-dock-in textarea']) expect(size('workspace.css', said), said).toBe(words)
    expect(size('workspace.css', '.ws-m-you small,\n.ws-m-agent small')).toBe(size('styles.css', '.page-talk-when'))
    // Its size and its corner are said once, for all three, but where a page gave the seat little room
    const sends = sheets.flatMap((s) =>
      [...s.text.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
        .filter((m) => /(?:page-talk|ws|cp)-send$/m.test(m[1]!.trim()) && /(?:^|\s)(?:width|height|border-radius|background|opacity):/.test(m[2]!))
        .map((m) => m[1]!.trim().split(/,\s*/).join(' ')),
    )
    expect(sends.sort()).toEqual(['.cp[data-busy] .cp-send', '.page-talk-send .ws-send .cp-send', '.ws-p-box--compact .ws-send'])
    for (const file of ['pages.tsx', 'workspace-seat.tsx', 'composer.tsx'])
      expect(readFileSync(path.join(here, file), 'utf8'), file).toMatch(/className="(?:page-talk|ws|cp)-send"[^<]*<IconSend \/>/)
  })

  test('a key is boxed wherever it is named, and Enter has one sign', () => {
    const foot = (file: string, from: string) => {
      const source = readFileSync(path.join(here, file), 'utf8')
      return [
        ...source
          .slice(source.indexOf(from))
          .slice(0, 700)
          .matchAll(/className="kbd">([^<]*)</g),
      ].map((m) => m[1])
    }
    expect(foot('finder.tsx', 'className="finder-keys"')).toEqual(['↑', '↓', '↵', 'esc'])
    expect(foot('workspace-seat.tsx', 'className="ws-p-hint"')).toEqual(['↵', 'esc'])
  })

  test('what is said of a row of a menu and the tick of the one chosen are drawn once, for every menu', () => {
    for (const what of ['.menu-said', '.menu-tick']) {
      const told = sheets.flatMap((s) => [...s.text.matchAll(/([^{}]+)\{[^{}]*\}/g)].filter((m) => m[1]!.trim() === what).map(() => s.file))
      expect(told, what).toEqual(['styles.css'])
    }
    // Drawn by the menus themselves, with no check or state of their own beside them
    const drawn = (file: string) => readFileSync(path.join(here, file), 'utf8')
    for (const file of ['pop.tsx', 'composer-menus.tsx', 'workspace.tsx']) expect(drawn(file), file).toContain('<RowTick on={')
    for (const file of ['pop.tsx', 'workspace.tsx', 'workspace-seat.tsx']) expect(drawn(file), file).toContain('<RowSaid>')
    expect(['pop.tsx', 'composer-menus.tsx'].filter((file) => drawn(file).includes('name="check"'))).toEqual([])
  })

  test('paper has the colours of the light scheme, whatever scheme the screen has', () => {
    expect(sheets.find((s) => s.file === 'styles.css')!.text).toMatch(/@media \(prefers-color-scheme: light\), print \{\s*:root \{\s*color-scheme: light;/)
  })

  test('that a message is too long is said in one colour above a page and in a workspace: it waits for the person, and nothing failed', () => {
    const says = (file: string, selector: RegExp) => /color: ([^;]*);/.exec(selector.exec(sheets.find((s) => s.file === file)!.text)?.[1] ?? '')?.[1]
    expect(says('styles.css', /\n\.page-talk-form \.page-talk-long \{([^}]*)\}/)).toBe('var(--wait)')
    expect(says('workspace.css', /\n\.ws-box-refused \{([^}]*)\}/)).toBe('var(--wait)')
    // And a message that waits in this browser, whichever way it waits
    for (const is of ['waits', 'saved', 'notYet'])
      expect(says('workspace.css', new RegExp(`\\n\\.ws-delivery\\.is-${is}(?:,[^{]*)? \\{([^}]*)\\}`)), is).toBe('var(--wait)')
  })

  test('the seat opens as a sheet in the very windows where it rests as a button', () => {
    const query = /RESTS_AS_BUTTON = '([^']+)'/.exec(readFileSync(path.join(here, 'workspace-seat.tsx'), 'utf8'))![1]!
    const seat = sheets.find((s) => s.file === 'workspace.css')!.text
    const block = seat.slice(seat.indexOf(`@media ${query} {`))
    expect(seat).toContain(`@media ${query} {`)
    expect(block.slice(0, block.indexOf('\n}\n'))).toMatch(/\.ws-seat--open \{\s*left: 0;\s*right: 0;/)
    // A tablet held sideways is as low as a phone while its keyboard is up: a phone on its side is told by its width too, as the site's bar tells it
    expect(query).toMatch(/\(max-width: 1100px\) and \(max-height: 500px\)/)
    expect(sheets.find((s) => s.file === 'styles.css')!.text).toContain('(max-width: 1100px) and (max-height: 500px) {')
  })

  test('what stands on a keyboard that lies over the window is held to what is in view over it', () => {
    /** Each rule of a stylesheet for just that selector, inside a query or out of one. */
    const rules = (file: string, selector: string) =>
      [...sheets.find((s) => s.file === file)!.text.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1]!.trim() === selector).map((m) => m[2]!)
    for (const selector of ['.cp', '.cw', '.pop', '.pop-list']) {
      const held = rules('pill.css', selector).filter((r) => /m(?:ax|in)-height: [^;]*dvh/.test(r))
      expect(held.length, selector).toBeGreaterThan(0)
      expect(
        held.filter((r) => !r.includes('var(--kb, 0px)')),
        selector,
      ).toEqual([])
    }
    // The small page of a call gives up its room, and its head keeps its own
    expect(rules('pill.css', '.cw-body')[0]).toMatch(/flex: 0 1 auto;\s*min-height: 0;/)
    expect(rules('pill.css', '.cw-head')[0]).toContain('flex: none')
    // Where the composer does not fit at all, on a phone held sideways, Start is scrolled to
    expect(rules('pill.css', '.cp')[0]).toContain('overflow: hidden auto')
    expect(rules('pill.css', '.pop--sheet[data-typing]')[0]).toContain('bottom: var(--kb, 0px)')
    // The seat is held to what it is laid in, which a notice under the bar makes lower, and not to the window
    expect(rules('workspace.css', '.ws-seat--open').map((r) => /max-height: calc\(100% - \d+px - var\(--kb, 0px\)\)/.test(r))).toEqual([true, true])
    expect(rules('workspace.css', '.ws-panel').filter((r) => r.includes('--bar-h'))).toEqual([])
  })

  test('in a low window the composer has all of its height, small and large, where the site’s bar scrolls away, and Start stays at its foot', () => {
    const low = '@media (max-width: 1100px) and (max-height: 500px) {'
    const block = (file: string) => {
      const text = sheets.find((s) => s.file === file)!.text
      const at = text.indexOf(low)
      expect(at, file).toBeGreaterThan(-1)
      return text.slice(at, text.indexOf('\n}\n', at))
    }
    expect(block('pill.css')).toMatch(/\.cp \{\s*max-height: calc\(100dvh - 16px - var\(--kb, 0px\)\)/)
    expect(block('pill.css')).toMatch(/\.cp-row \{\s*position: sticky;[^}]*bottom: 0;/)
    expect(block('grid.css')).toMatch(/\.pl-dock\[data-shape="room"\] \{\s*top: 8px;/)
  })

  test('the finder’s list ends over a keyboard that lies over the window', () => {
    const list = /\n\.finder-results \{([^}]*)\}/.exec(sheets.find((s) => s.file === 'styles.css')!.text)![1]
    expect(list).toMatch(/max-height: min\(46vh, calc\([^;]*var\(--kb, 0px\)\)\)/)
  })

  test('the notifications end over the foot of a phone held sideways, measured from where the bar ends', () => {
    const tray = /\n\.notif-panel \{([^}]*)\}/.exec(sheets.find((s) => s.file === 'styles.css')!.text)![1]
    expect(tray).toMatch(/max-height: min\([^;]*100dvh - var\(--bar-h[^;]*safe-area-inset-bottom/)
  })

  test('what rises from the foot of a phone’s screen has one corner, one edge and one way to come: the menus, the notifications, the open seat and the dialogs', () => {
    /** What a stylesheet says of just that selector within its widest query for a phone that has it. */
    const onPhone = (file: string, selector: string, query: string) => {
      const text = sheets.find((s) => s.file === file)!.text
      return text
        .split(/(?=\n@media )/)
        .filter((b) => b.startsWith(`\n@media ${query}`))
        .flatMap((b) => [...b.slice(b.indexOf('{') + 1).matchAll(/([^{}]+)\{([^{}]*)\}/g)])
        .filter((m) => m[1]!.split(',').some((s) => s.trim() === selector))
        .map((m) => m[2]!)
        .join('\n')
    }
    const drawn = {
      menu: onPhone('pill.css', '.pop.pop--sheet', '(max-width: 720px) {'),
      tray: onPhone('styles.css', '.notif-panel', '(max-width: 520px) {'),
      seat: onPhone('workspace.css', '.ws-panel', '(max-width: 760px), (pointer: coarse)'),
      dialog: onPhone('styles.css', '.modal-panel', '(max-width: 560px) {'),
    }
    for (const [which, rule] of Object.entries(drawn)) expect(rule, which).toContain('border-radius: var(--r-xl) var(--r-xl) 0 0;')
    // The dialog comes by a transition of the same measure, since it is not put in as it opens
    const from = /@keyframes sheet-in \{\s*from \{\s*opacity: 0;\s*transform: (translateY\([^)]*\));/.exec(
      sheets.find((s) => s.file === 'styles.css')!.text,
    )![1]!
    expect(drawn.dialog).toContain(`transform: ${from};`)
    for (const rule of [drawn.tray, drawn.seat]) expect(rule).toMatch(/animation(?:-name)?: sheet-in/)
    expect(sheets.find((s) => s.file === 'pill.css')!.text).toMatch(/\.pop\.pop--sheet \{\s*animation: sheet-in 0\.2s/)
    expect(drawn.dialog).toContain('border-color: var(--line-strong);')
  })

  test('the handle of a sheet is as tall as a finger', () => {
    expect(/\n\.pop-handle \{([^}]*)\}/.exec(sheets.find((s) => s.file === 'pill.css')!.text)![1]).toContain('height: 40px')
  })

  test('the count in the site’s bar is as tall under a finger as the buttons after it', () => {
    const shared = sheets.find((s) => s.file === 'styles.css')!.text
    const coarse = shared.slice(shared.indexOf('@media (pointer: coarse) {'))
    expect(coarse).toMatch(/\.grid-icon-btn,[^{}]*\{\s*width: 40px;\s*height: 40px;/)
    expect(coarse).toMatch(/\.grid-actions \.need-others \{\s*height: 40px;/)
  })

  test('the buttons and the search in the site’s bar are as high as every other control, at every width', () => {
    const shared = sheets.find((s) => s.file === 'styles.css')!.text
    const heights = (selector: string) =>
      [...shared.slice(0, shared.lastIndexOf('@media (pointer: coarse) {\n  .grid-icon-btn')).matchAll(/([^{}]+)\{([^{}]*)\}/g)]
        .filter((m) => m[1]!.trim() === selector)
        .flatMap((m) => [...m[2]!.matchAll(/(?:^|\s)height: ([^;]*);/g)].map((h) => h[1]))
    expect([heights('.grid-icon-btn'), heights('.grid-search')]).toEqual([['var(--ctl-h)'], ['var(--ctl-h)']])
  })

  test('where a page’s bar has room for one word of a lock, it is the one that says what a press does', () => {
    const shared = sheets.find((s) => s.file === 'styles.css')!.text
    const hidden = [...shared.matchAll(/([^{}]*\.lock-mark[^{}]*)\{\s*display: none;\s*\}/g)].flatMap((m) => m[1]!.split(/,\n/).map((one) => one.trim()))
    expect(hidden).toContain('.lock-mark-said')
    expect(hidden).not.toContain('.lock-mark-how')
  })

  test('the composer under a sheet that is typed in can take the keyboard back as the sheet closes: it is clear, and not hidden', () => {
    const rule = /:root\[data-sheet="typing"\] \.pl-dock[^{]*\{([^}]*)\}/.exec(sheets.find((s) => s.file === 'pill.css')!.text)![1]!
    expect(rule).toContain('opacity: 0')
    expect(rule).not.toMatch(/visibility|display/)
  })

  test('a call over the closed seat is held to what is under the bar and scrolls, and so do more files than the open seat has room for', () => {
    const seat = sheets.find((s) => s.file === 'workspace.css')!.text
    expect(seat).toMatch(/\.ws-seat--button \.ws-cap-call \{[^}]*min-height: 0;\s*overflow-y: auto;/)
    expect(seat).toMatch(/\.ws-seat--button:has\(> \.ws-cap-call\) \{\s*max-height: calc\(100% - /)
    expect(seat).toMatch(/\.ws-box-files (?:> )?\.att-chips \{\s*max-height: [^;]+;\s*overflow-y: auto;/)
  })

  test('on a phone, the chip of an archived card gives way to its button however the card is touched', () => {
    const grid = sheets.find((s) => s.file === 'grid.css')!.text
    const phone = grid.slice(grid.indexOf('@media (max-width: 760px) {'))
    const wide = [...phone.matchAll(/([^{}]+)\{\s*max-width: calc\(100% - 18px\);\s*\}/g)].flatMap((m) => m[1]!.split(',').map((s) => s.trim()))
    expect(wide.length).toBeGreaterThan(0)
    expect(wide.filter((s) => !s.includes(':not(:has(.card-back))'))).toEqual([])
  })

  test('on a very wide screen, the words of a page’s bar, a call, the seat and a card’s state are a size up with the rest', () => {
    const shared = sheets.find((s) => s.file === 'styles.css')!.text
    const wide = shared.slice(shared.indexOf('@media (min-width: 1800px) {'))
    expect(shared).toMatch(/--t-up: 0px;/)
    expect(wide.slice(0, wide.indexOf('\n}\n'))).toMatch(/--t-up: 1px;/)
    for (const [file, selectors] of Object.entries({
      'styles.css': ['.page-nav-titlewrap', '.page-nav-meta', '.status', '.need-others', '.call-head', '.call-since', '.call-seen'],
      'grid.css': ['.card-state'],
      'workspace.css': [
        '.ws-seat',
        '.ws-cap-line',
        '.ws-cap-line small',
        '.ws-p-title b',
        '.ws-p-title small',
        '.ws-p-state',
        '.ws-m-you',
        '.ws-m-agent',
        '.ws-p-box textarea',
      ],
    }))
      for (const selector of selectors) {
        const text = sheets.find((s) => s.file === file)!.text
        const size = new RegExp(`(?:^|\\n)${selector.replaceAll('.', '\\.')} \\{[^}]*?font-size: ([^;]*);`).exec(text)?.[1]
        expect(size, `${file} ${selector}`).toMatch(/^(?:var\(--t-(?:xs|sm|base|body)\)|calc\([\d.]+px \+ var\(--t-up\)\))$/)
      }
  })

  test('words that a person or an agent wrote break wherever they must, in the question that names what goes too, and keep their lines in a notice', () => {
    const shared = sheets.find((s) => s.file === 'styles.css')!.text
    expect(/\nbdi,\s*\n\[dir="auto"\] \{([^}]*)\}/.exec(shared)![1]).toContain('overflow-wrap: anywhere')
    expect(/\n\.modal-title \{([^}]*)\}/.exec(shared)![1]).toContain('overflow-wrap: anywhere')
    // And one that is cut short on a card takes nothing from the dot and the pin before it
    expect(/\na\.card-title > :not\(\[dir\]\) \{([^}]*)\}/.exec(shared)![1]).toContain('flex: none')
    expect(/\n\.note-text \{([^}]*)\}/.exec(shared)![1]).toContain('white-space: pre-line')
    // One of many lines, which would take the buttons of what comes over the screen out of it
    expect(/\n\.toast-text\.note-text \{([^}]*)\}/.exec(shared)![1]).toMatch(/max-height: \d+dvh;\s*overflow-y: auto/)
  })

  test('of what gives way in the site’s bar, how many pages need the person, the bell and More are none', () => {
    const shared = sheets.find((s) => s.file === 'styles.css')!.text
    const hidden = [...shared.matchAll(/([^{}]+)\{\s*display: none;\s*\}/g)]
      .flatMap((m) => m[1]!.trim().split('\n'))
      .filter((s) => /\.grid-(?:end|actions|header):has/.test(s))
    expect(hidden.length).toBeGreaterThan(5)
    expect(hidden.filter((s) => /\.(?:need-others|notif-btn|menu|grid-actions),?$/.test(s))).toEqual([])
    // The words that go are named by the buttons they are on
    const named = (file: string, word: string) =>
      new RegExp(`<button[^<]*aria-label=[^<]*<[\\s\\S]{0,400}?className="${word}"`).test(readFileSync(path.join(here, file), 'utf8'))
    expect([named('app.tsx', 'grid-tour-word'), named('update.tsx', 'update-top-word')]).toEqual([true, true])
  })

  test('nothing is measured by 100vh, which on a phone is taller than what is in view', () => {
    expect(sheets.filter((s) => /\b100vh\b/.test(s.text)).map((s) => s.file)).toEqual([])
  })
})

describe('a rule with `:has()`', () => {
  /** Where the bracket that opens just before `from` is closed. */
  const closes = (text: string, from: number) => {
    let at = from
    for (let open = 1; open && at < text.length; at++) open += text[at] === '(' ? 1 : text[at] === ')' ? -1 : 0
    return at - 1
  }
  /** The selectors of a rule, parted at the commas that are in no bracket. */
  const each = (selectors: string) => {
    const parts = ['']
    let deep = 0
    for (const c of selectors) {
      deep += c === '(' ? 1 : c === ')' ? -1 : 0
      if (c === ',' && !deep) parts.push('')
      else parts[parts.length - 1] += c
    }
    return parts.map((one) => one.trim())
  }
  /** What each `:has()` asks for, and what comes after it in its selector. */
  const asked = sheets.flatMap(({ file, text }) =>
    [...text.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{};]+)\{/g)]
      .map((m) => m[1]!.trim())
      .filter((rule) => !rule.startsWith('@') && rule.includes(':has('))
      .flatMap(each)
      .flatMap((selector) =>
        [...selector.matchAll(/:has\(/g)].map((m) => {
          const from = m.index + m[0].length
          const end = closes(selector, from)
          return { file, selector, what: selector.slice(from, end), after: selector.slice(end + 1) }
        }),
      ),
  )

  // Chrome answers `:has()` anew for whatever is put in the page or taken out. That costs next to nothing where a class
  // is asked for, and a look at everything there is, hundreds of cards with it, where what holds it all is asked for an attribute or for what something is not
  test('about what holds the whole site asks for no attribute and nothing that is not so', () => {
    expect(asked.length).toBeGreaterThan(80)
    expect(asked.filter((a) => /^(html|body|main|\.shell|\.site)\b/.test(a.selector) && /\[|:not\(/.test(a.what))).toEqual([])
  })

  // The same look is taken as a card's agent starts or asks, where a rule asks for what the card gets then
  test('asks for nothing that comes and goes on a card of the grid', () => {
    const comes = ['.card-state', '.card-live', '.card-badge', '.card-unseen', '.card-pin', '.card-screen', '.card-words']
    const grid = readFileSync(path.join(here, 'grid.tsx'), 'utf8')
    for (const name of comes) expect(grid, name).toMatch(new RegExp(`className="[^"]*\\b${name.slice(1)}\\b`))
    expect(asked.filter((a) => a.what.split(/[\s,>+~()]+/).some((w) => comes.includes(w)))).toEqual([])
  })

  // The rules of every `:has()` are one to Chrome: where one of them is about anything at all, the whole document is styled anew as another comes true, and where one is about any `span`, every one there is
  test('says by name what it is about', () => {
    expect(asked.filter((a) => /(^|[\s>+~])(\*|[a-z]+|:not\([^)]*\))\s*$/.test(a.after))).toEqual([])
  })
})
