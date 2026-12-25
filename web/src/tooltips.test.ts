// A button that is only a picture says what it does to whoever rests a pointer on it, as well as
// to whoever hears it: checked in the source, so that one added anywhere on the site is held to it.
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { expect, test } from 'vitest'

const here = path.dirname(fileURLToPath(import.meta.url))

/** Whether what a button holds is a picture and no word: an icon, a drawing, or the cross written as a character. */
function onlyPicture(children: readonly ts.JsxChild[], file: ts.SourceFile): boolean {
  const drawn = children.filter((c) => !(ts.isJsxText(c) && !c.text.trim()))
  return (
    drawn.length > 0 &&
    drawn.every((c) => {
      if (ts.isJsxText(c)) return c.text.trim() === '×'
      if (ts.isJsxSelfClosingElement(c)) return /^(Icon[A-Z]\w*|Glyph)$/.test(c.tagName.getText(file))
      if (ts.isJsxElement(c)) return c.openingElement.tagName.getText(file) === 'svg'
      return ts.isJsxExpression(c) && /^\{I\.\w+\(/.test(c.getText(file))
    })
  )
}

test('every button that is only a picture has a tooltip', () => {
  const without: string[] = []
  let looked = 0
  for (const name of readdirSync(here).filter((f) => f.endsWith('.tsx'))) {
    const file = ts.createSourceFile(name, readFileSync(path.join(here, name), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    const visit = (node: ts.Node): void => {
      if (ts.isJsxElement(node) && node.openingElement.tagName.getText(file) === 'button' && onlyPicture(node.children, file)) {
        looked++
        const has = node.openingElement.attributes.properties.some((p) => ts.isJsxAttribute(p) && p.name.getText(file) === 'title')
        if (!has) without.push(`${name}:${file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1}`)
      }
      ts.forEachChild(node, visit)
    }
    visit(file)
  }
  expect(without).toEqual([])
  // Pictures are found at all, however they are drawn
  expect(looked).toBeGreaterThan(30)
})

test('the cross that puts a thing away is a drawing everywhere, and nowhere the letter ×', () => {
  const written = readdirSync(here)
    .filter((f) => f.endsWith('.tsx'))
    .filter((f) => />\s*×\s*</.test(readFileSync(path.join(here, f), 'utf8')))
  expect(written).toEqual([])
})
