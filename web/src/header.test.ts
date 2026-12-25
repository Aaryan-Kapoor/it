// What the bar over the site shows on a phone-sized screen, checked in the stylesheet: the rest of
// how things stand has no room there, but that It cannot be reached is shown, as it is on a desktop.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'

const sheet = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'styles.css'), 'utf8')

/** The rules of the narrowest layout of the bar, where its parts are laid out on a grid of their own. */
function narrowest(): string {
  const blocks = sheet.split('@media (max-width: 520px) {').slice(1)
  const bar = blocks.find((b) => b.slice(0, b.indexOf('\n}\n')).includes('  .grid-header {'))
  if (!bar) throw new Error('the bar has no layout of its own on the narrowest screens')
  return bar.slice(0, bar.indexOf('\n}\n'))
}
/** What one rule of that layout says, or nothing where it has no such rule. */
function rule(selector: string): string | null {
  const block = narrowest()
  const at = block.indexOf(`\n  ${selector} {`)
  return at === -1 ? null : block.slice(at, block.indexOf('}', at))
}

test('on a window too narrow for the search on the bar’s one row, the room under the search is the search’s own, and not the bar’s over a section that has none', () => {
  const from = sheet.indexOf('@media (max-width: 1100px) {')
  const block = sheet.slice(from, sheet.indexOf('\n}\n', from))
  const of = (selector: string) => block.slice(block.indexOf(`\n  ${selector} {`), block.indexOf('}', block.indexOf(`\n  ${selector} {`)))
  expect(of('.grid-header')).toContain('height: auto;')
  expect(of('.grid-header')).not.toContain('padding')
  expect(of('.grid-search-wrap')).toContain('margin-bottom: 10px;')
  // On a phone the tabs are the last row where there is no search, and have that room under them
  expect(rule('.grid-header')).toContain('padding-bottom: 10px;')
  expect(rule('.grid-search-wrap')).toContain('margin-bottom: 0;')
})

describe('the bar on a phone-sized screen', () => {
  test('keeps the line that says how things stand, beside the name, where the desktop has it on its one row', () => {
    const meta = rule('.grid-meta')
    expect(meta).not.toBeNull()
    expect(meta).not.toContain('display: none')
    expect(meta).toContain('grid-row: 1;')
  })

  test('shows it only while It cannot be reached, which is when the line says offline, or while what is shown may be old, which has a row of its own', () => {
    expect(rule('.grid-meta.online .grid-meta-live')).toContain('display: none;')
    expect(rule('.grid-meta.is-old > .grid-meta-old')).toContain('grid-column: 1 / -1;')
    // The word itself is the desktop's, from the rules every width shares
    expect(sheet).toMatch(/\n\.grid-meta-live::after \{\n {2}content: "offline";/)
  })

  test('says it in the word a screen reader is given for it, and not in the one a card has for a page that changed a moment ago', () => {
    expect(sheet).toMatch(/\n\.grid-meta\.online \.grid-meta-live::after \{\n {2}content: "online";/)
    expect(readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'app.tsx'), 'utf8')).toContain("{live ? 'Online' : 'Offline'}")
  })
})

describe('the bar above a page', () => {
  /** What the stylesheet's own rule for a selector says, at every width. */
  const own = (selector: string) => {
    const at = sheet.indexOf(`\n${selector} {`)
    return at === -1 ? '' : sheet.slice(at, sheet.indexOf('\n}', at))
  }
  test('keeps room of its own for the title, so that what it says beside it goes below the controls and is never drawn over the title', () => {
    // At a 960-pixel window a failed wake's long words were laid out in the title's row and the title was drawn over by them
    const title = own('.page-nav-titlewrap')
    expect(title).toMatch(/min-width: min\(14em, 40%\);/)
    expect(title).toContain('overflow: hidden;')
    // The words beside the title give way before the title does
    expect(own('.page-nav-meta')).toContain('flex-shrink: 100;')
  })
  test('what stands beside the title is whole words on one line, and a part that does not fit is not there', () => {
    // Cut short each with an ellipsis, they read "Cod… · stu…"
    expect(own('.page-nav-meta')).toMatch(/flex-wrap: wrap;[\s\S]*line-height: 1\.5;[\s\S]*max-height: 1\.5em;[\s\S]*overflow: hidden;/)
    expect(own('.page-nav-meta-part')).toContain('flex: none;')
  })
})
