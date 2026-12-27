// Whatever draws words that a person or an agent wrote lets them run their own way, and keeps that
// from the site's words around them (theirs.ts): checked in the source, so that a place added
// anywhere on the site is held to it. What cannot be told from the source is beside it: what is
// said around a name, and that a name cut short is whole somewhere.
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { describe, expect, test } from 'vitest'
import { theirs } from './theirs'

const here = path.dirname(fileURLToPath(import.meta.url))
const sources = readdirSync(here)
  .filter((f) => /\.tsx?$/.test(f) && !/\.test\.|\.d\.ts$/.test(f))
  .map((name) => {
    const text = readFileSync(path.join(here, name), 'utf8')
    return ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, name.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  })

/** What such words are called in the source, by the last part of what is drawn: `page.title`, `m.name`. */
const SOMEBODYS = new Set(['answer', 'folder', 'machine', 'name', 'path', 'screen', 'sentence', 'text', 'title', 'typed', 'words'])

/**
 * What goes by one of those names and is the site's own, or an agent app's or its model's, or is not
 * drawn at all: by the file, what it is in and what it is called there. A place is added here only
 * when that is so.
 */
const OURS = new Set([
  // The site's own words, and sentences of its that had each name in them set apart as they were made
  'about.tsx Fact name',
  'attach.tsx DropHint text',
  'calls.tsx AsksToOpen words',
  'calls.tsx CallWindow fault.words',
  'composer-menus.tsx MenuSaid text',
  'composer.tsx Composer c.asking.name',
  'composer.tsx Composer c.notice.text',
  'composer.tsx Composer note.text',
  'dialog.tsx Copyable title',
  'dialog.tsx Copyable words',
  'dialog.tsx Dialog title',
  'dialog.tsx useAsk sentence',
  'grid.tsx PagesGrid f.name',
  'grid.tsx PagesGrid s.name',
  'notifications.tsx Own s.text',
  'pages.tsx Grid s.name',
  'pages.tsx NotYetHere title',
  'reload.tsx ReloadReport words',
  'settings.tsx StartsRow c.asking.name',
  'settings.tsx StartsRow c.notice.text',
  'settings.tsx StartsRow startBlocked(c.machine,c.app,now).text',
  'settings.tsx SwitchRow name',
  'welcome.tsx Step title',
  'welcome.tsx Welcome thing.name',
  'whatsnew.tsx GridPicture title',
  'whatsnew.tsx WhatsNew item.sentence',
  'workspace-seat.tsx StateStrip line.text',
  'workspace.tsx Forming s.text',
  // An agent app's name, or its model's
  'composer-menus.tsx ModelMenu r.name',
  'composer-menus.tsx ModelMenu x.name',
  'composer-menus.tsx ModelSaid c.model.name',
  'pages.tsx Talk name',
  'pill.tsx Pill c.model.name',
  'start-data.ts appChoices s.name',
  'start-data.ts appStanding name',
  'workspace-seat.tsx Speaker name',
  // Set apart where they are said, by what they are given to here
  'pages.tsx PageView called.sentence',
  'pages.tsx PageView over.sentence',
  // Drawn by nobody: what is kept, sent, searched in or drawn with, and a path that is put in a `<bdi>` where it is drawn
  'attach.tsx thumbKey name',
  'call.tsx answerOf name',
  'composer-data.ts folderShort name',
  'grid-data.ts found c.machine',
  'grid-data.ts found c.title',
  'lib.ts signOutLater name',
  'notifications.tsx copyLink path',
  'attach.tsx useAttach words',
  'theirs.ts theirs words',
  'workspace-field.ts drawChange path',
  'workspace-words.ts promptAgain typed',
])

/** The expressions that may be what is drawn, of one that chooses among several. */
function drawn(e: ts.Expression): ts.Expression[] {
  if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e)) return drawn(e.expression)
  if (ts.isConditionalExpression(e)) return [...drawn(e.whenTrue), ...drawn(e.whenFalse)]
  if (ts.isBinaryExpression(e)) {
    const op = e.operatorToken.kind
    if (op === ts.SyntaxKind.AmpersandAmpersandToken) return drawn(e.right)
    if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) return [...drawn(e.left), ...drawn(e.right)]
  }
  return [e]
}

/** What an expression draws, as the source calls it, where that is a name for somebody's words. */
function called(e: ts.Expression): string | null {
  if (ts.isIdentifier(e)) return SOMEBODYS.has(e.text) ? e.text : null
  // What a ref holds goes by the ref's name
  if (ts.isPropertyAccessExpression(e) && e.name.text === 'current') return called(e.expression)
  if (ts.isPropertyAccessExpression(e)) return SOMEBODYS.has(e.name.text) ? e.getText().replace(/\s+|[?!]/g, '') : null
  // Trimmed, they are the same words
  if (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) && e.expression.name.text === 'trim') return called(e.expression.expression)
  return null
}

/** Whether what goes by a name where it is drawn was set apart as it was given that name. */
function setApart(e: ts.Expression): boolean {
  if (!ts.isIdentifier(e)) return false
  for (let up: ts.Node = e.parent; up; up = up.parent) {
    const given = ts.isBlock(up)
      ? up.statements
          .filter(ts.isVariableStatement)
          .flatMap((s) => [...s.declarationList.declarations])
          .find((d) => d.name.getText() === e.text)
      : undefined
    if (given) return /\btheirs\(/.test(given.initializer?.getText() ?? '')
  }
  return false
}

const opening = (n: ts.Node): ts.JsxOpeningLikeElement | null => (ts.isJsxElement(n) ? n.openingElement : ts.isJsxSelfClosingElement(n) ? n : null)
const attribute = (el: ts.JsxOpeningLikeElement, name: string) => el.attributes.properties.find((p) => ts.isJsxAttribute(p) && p.name.getText() === name)
/** The function or the constant of the file that something is in. */
function within(n: ts.Node): string {
  let top = n
  while (!ts.isSourceFile(top.parent)) top = top.parent
  if (ts.isVariableStatement(top)) return top.declarationList.declarations[0]!.name.getText()
  return (top as ts.FunctionDeclaration).name?.getText() ?? ''
}

interface Place {
  /** Where it is, for whoever is to mend it. */
  at: string
  /** The same by what it is in, which stays as the file changes. */
  what: string
  /** Whether the words run their own way there. */
  own: boolean
}

/** Every place that draws what goes by a name for somebody's words. */
function places(): Place[] {
  const out: Place[] = []
  const look = (e: ts.Expression, own: (e: ts.Expression) => boolean) => {
    for (const one of drawn(e)) {
      const words = called(one)
      if (words === null) continue
      const file = one.getSourceFile()
      const what = `${file.fileName} ${within(one)} ${words}`
      out.push({ at: `${file.fileName}:${file.getLineAndCharacterOfPosition(one.getStart()).line + 1} ${words}`, what, own: own(one) })
    }
  }
  const visit = (node: ts.Node): void => {
    // What only the code reads: a key, an id, an address, a class
    if (ts.isJsxAttribute(node) && /^(key|id|href|src|className|htmlFor|aria-(labelledby|describedby|controls|activedescendant))$/.test(node.name.getText()))
      return
    // In an element, or in a sentence drawn in one: it holds their words alone, or they are set apart in it
    if (ts.isJsxExpression(node) && node.expression && !ts.isJsxAttribute(node.parent))
      look(node.expression, (e) => {
        for (let up: ts.Node = node.parent; up && !ts.isFunctionLike(up); up = up.parent) {
          const el = opening(up)
          if (el && (el.tagName.getText() === 'bdi' || attribute(el, 'dir'))) return true
        }
        return setApart(e)
      })
    // In a sentence that is text
    if (ts.isTemplateSpan(node)) look(node.expression, setApart)
    // In a line that is put together of its parts
    if (ts.isArrayLiteralExpression(node) && /^(\s*\.(filter|map)\([^()]*\))*\s*\.join\('[^'\\]+'\)/.test(node.getSourceFile().text.slice(node.end)))
      for (const part of node.elements) if (!/^\s*(\.\w+\([^()]*\))*\s*\.map\(theirs\)/.test(node.getSourceFile().text.slice(node.end))) look(part, setApart)
    ts.forEachChild(node, visit)
  }
  sources.forEach(visit)
  return out
}

/** The text a field is told apart by, in a failure of a test. */
const named = (el: ts.JsxOpeningLikeElement) =>
  `${el.getSourceFile().fileName} ${attribute(el, 'aria-label')?.getText() ?? attribute(el, 'className')?.getText() ?? ''}`
/** Every element of the site, with those it is in. */
function* elements(): Generator<{ el: ts.JsxOpeningLikeElement; node: ts.Node }> {
  const all: { el: ts.JsxOpeningLikeElement; node: ts.Node }[] = []
  const visit = (node: ts.Node): void => {
    const el = opening(node)
    if (el) all.push({ el, node })
    ts.forEachChild(node, visit)
  }
  sources.forEach(visit)
  yield* all
}

describe('words that a person or an agent wrote', () => {
  const all = places()

  test('run their own way wherever they are drawn, and leave the site’s own as they are', () => {
    expect(all.filter((p) => !p.own && !OURS.has(p.what)).map((p) => p.at)).toEqual([])
    // They are found at all, however they are drawn
    expect(all.filter((p) => p.own).length).toBeGreaterThan(40)
  })

  test('are told from the site’s own by a list that names nothing that is gone', () => {
    const there = new Set(all.map((p) => p.what))
    expect([...OURS].filter((what) => !there.has(what))).toEqual([])
  })

  test('run their own way as they are typed, but for a path, a code and what is typed to confirm', () => {
    const typedIn = [...elements()].filter(({ el }) => {
      const type = attribute(el, 'type')?.getText() ?? ''
      return el.tagName.getText() === 'textarea' || (el.tagName.getText() === 'input' && !/checkbox|radio|range|file/.test(type))
    })
    const without = typedIn.filter(({ el }) => !attribute(el, 'dir')).map(({ el }) => named(el))
    expect(without).toEqual([
      'app.tsx aria-label="Pairing code"',
      'composer-menus.tsx aria-label="Search"',
      'composer-menus.tsx aria-label="Path"',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the source as it is written
      'settings.tsx aria-label={`Type ${PHRASE} to confirm`}',
    ])
  })

  test('are whole in a title wherever one line cuts them short', () => {
    const sheets = readdirSync(here)
      .filter((f) => f.endsWith('.css'))
      .map((f) => readFileSync(path.join(here, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, ''))
    // The class an ellipsis is set on, whatever it is in
    const cuts = new Set(
      sheets
        .flatMap((s) => [...s.matchAll(/([^{}]+)\{[^{}]*text-overflow: ellipsis/g)])
        .flatMap((m) => m[1]!.split(','))
        .flatMap((s) => /\.([\w-]+)(?:\s*>?\s*(?:span|b|bdi|small))?\s*$/.exec(s.trim())?.[1] ?? []),
    )
    const cut = [...elements()].filter(({ el, node }) => {
      // The agent's line in the seat has its title from the line around it, which says what follows it too
      if (el.tagName.getText() === 'Line' && attribute(el, 'text')) return true
      if (within(node) === 'Line') return false
      const classes =
        attribute(el, 'className')
          ?.getText()
          .match(/[\w-]+/g) ?? []
      if (!classes.some((c) => cuts.has(c)) || !ts.isJsxElement(node)) return false
      let holds = false
      const look = (n: ts.Node): void => {
        if (ts.isJsxExpression(n) && n.expression && !ts.isJsxAttribute(n.parent))
          holds ||= drawn(n.expression).some((e) => called(e) !== null && !OURS.has(`${e.getSourceFile().fileName} ${within(e)} ${called(e)}`))
        if (!ts.isJsxAttribute(n)) ts.forEachChild(n, look)
      }
      node.children.forEach(look)
      return holds
    })
    expect(cut.length).toBeGreaterThan(8)
    const whole = (node: ts.Node): boolean => {
      for (let up = node; up && !ts.isFunctionLike(up); up = up.parent) {
        const el = opening(up)
        if (el && attribute(el, 'title')) return true
      }
      return false
    }
    // Or in one that is in it, as the name in the bar that renames when it is pressed has
    const inside = (node: ts.Node): boolean => {
      let has = false
      const look = (n: ts.Node): void => {
        const el = opening(n)
        if (el && attribute(el, 'title')) has = true
        ts.forEachChild(n, look)
      }
      look(node)
      return has
    }
    expect(cut.filter(({ node }) => !whole(node) && !inside(node)).map(({ el }) => named(el))).toEqual([])
  })

  test('are set apart in a sentence that is text by signs that are not seen, and only where something in them turns it', () => {
    expect(['Weekly plan', 'Crème brûlée', '来週の買い物', '🦊 100% (2)'].map(theirs)).toEqual(['Weekly plan', 'Crème brûlée', '来週の買い物', '🦊 100% (2)'])
    // The sentence is said to run from left to right first, for a browser's tab, which goes by the first letter
    expect(['דוח 2026', 'Report for שרה (v2)', 'خطة'].map(theirs)).toEqual([
      '\u200e\u2068דוח 2026\u2069',
      '\u200e\u2068Report for שרה (v2)\u2069',
      '\u200e\u2068خطة\u2069',
    ])
    // And a sign that turns what comes after it turns nothing of the site's
    expect(theirs('invoice\u202egnp.exe')).toBe('\u200e\u2068invoice\u202egnp.exe\u2069')
  })
})
