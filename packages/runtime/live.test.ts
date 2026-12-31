// What an open page keeps when its agent publishes it again (src/live.ts): a newer version's
// styles, given to the document that is open, which the person and the page's own script have
// changed since it loaded. And what is carried from a document to the one that takes its place,
// where more than the styles changed.

import { JSDOM } from 'jsdom'
import { describe, expect, test, vi } from 'vitest'
import { carried, HALF_DONE, keepsKeyboard, noteAsLoaded, putBack, restyle } from './src/live'

const page = (body: string, head = '') => `<!doctype html><html><head>${head}</head><body>${body}</body></html>`
/** A document open in a browser, loaded from `html`, with It in it as the content service puts it. */
function open(html: string, at = 'index.html') {
  const withIt = html.replace('<head>', '<head><script>window.__IT__={}</script><script src="/__it/runtime.abc.js"></script>')
  const dom = new JSDOM(withIt, { url: `http://content.test/s/tok/v/1/${at}` })
  // Nothing scrolls in the stand-in, which has no way to ask an element to
  dom.window.Element.prototype.scrollTo = () => {}
  return dom.window.document
}
const how = { base: '/s/tok/v/1/', version: 2 }
const $ = <T extends Element = HTMLElement>(doc: Document, q: string) => doc.querySelector(q) as T
/** Asks for the styles, and holds that a refusal leaves the document exactly as it was. */
function refused(doc: Document, styles: unknown, sheets: string[] = []): string {
  const was = doc.documentElement.outerHTML
  const why = restyle(doc, styles, sheets, how)
  expect(why).not.toBeNull()
  expect(why).not.toBe(HALF_DONE)
  expect(doc.documentElement.outerHTML).toBe(was)
  return why as string
}
const sheetsOf = (doc: Document) => Array.from(doc.querySelectorAll('link'), (l) => l.getAttribute('href'))
const loads = (el: Element | null | undefined) => el?.dispatchEvent(new (el.ownerDocument.defaultView as Window & typeof globalThis).Event('load'))

describe('a newer version’s styles, given to the open document', () => {
  test('the words of a `<style>` that differ are exchanged, and nothing else is touched', () => {
    const doc = open(
      page(
        '<h1 id="t">Trip</h1><ul id="list"></ul><input id="name"><script>window.app = 1</script>',
        '<style>h1 { color: red }</style><style>p { margin: 0 }</style>',
      ),
    )
    $(doc, '#list').innerHTML = '<li>drawn by the script</li>'
    $(doc, '#t').classList.add('set-by-script')
    $<HTMLInputElement>(doc, '#name').value = 'typed'
    const body = doc.body.innerHTML
    expect(restyle(doc, [['h1 { color: red }', 'h1 { color: green }']], [], how)).toBeNull()
    expect(Array.from(doc.querySelectorAll('style'), (el) => el.textContent)).toEqual(['h1 { color: green }', 'p { margin: 0 }'])
    expect(doc.body.innerHTML).toBe(body)
    expect($<HTMLInputElement>(doc, '#name').value).toBe('typed')
  })

  test('with nothing that differs there is nothing to do, and it is done', () => {
    const doc = open(page('<p>x</p>', '<style>p { margin: 0 }</style>'))
    const was = doc.documentElement.outerHTML
    expect(restyle(doc, [], [], how)).toBeNull()
    expect(doc.documentElement.outerHTML).toBe(was)
  })

  test('a `<style>` the page’s script has rewritten or taken away is not written over', () => {
    const rewritten = open(page('', '<style id="s">h1 { color: red }</style>'))
    $(rewritten, '#s').textContent = 'h1 { color: blue }'
    expect(refused(rewritten, [['h1 { color: red }', 'h1 { color: green }']])).toMatch(/changed its styles/)
    const gone = open(page('', '<style id="s">h1 { color: red }</style>'))
    $(gone, '#s').remove()
    refused(gone, [['h1 { color: red }', 'h1 { color: green }']])
  })

  test('nor is one of two that hold the same words, since which of them is meant cannot be told', () => {
    const doc = open(page('<style>b { color: red }</style>', '<style>b { color: red }</style>'))
    refused(doc, [['b { color: red }', 'b { color: green }']])
    // And no one element is given two changes
    const one = open(page('', '<style>b { color: red }</style>'))
    refused(one, [
      ['b { color: red }', 'b { color: green }'],
      ['b { color: red }', 'b { color: blue }'],
    ])
  })

  test('nor one the script has put a rule into, taken one out of, or changed, which its words do not say', () => {
    const red = 'h1 { color: red }'
    const fresh = () => open(page('', `<style id="s">${red}</style>`))
    const sheet = (doc: Document) => $<HTMLStyleElement>(doc, '#s').sheet as CSSStyleSheet
    expect(restyle(fresh(), [[red, 'h1 { color: green }']], [], how, 'ask')).toBeNull()
    const added = fresh()
    sheet(added).insertRule('p { margin: 0 }', 1)
    expect(refused(added, [[red, 'h1 { color: green }']])).toMatch(/changed its styles/)
    const taken = fresh()
    sheet(taken).deleteRule(0)
    expect(refused(taken, [[red, 'h1 { color: green }']])).toMatch(/changed its styles/)
    // As many rules as the words make, but one of them is not what they say
    const changed = fresh()
    ;(sheet(changed).cssRules[0] as CSSStyleRule).style.color = 'blue'
    expect(refused(changed, [[red, 'h1 { color: green }']])).toMatch(/changed its styles/)
  })

  test('a `<style>` that brings another stylesheet in is compared by its own rules, and is restyled like any other', () => {
    const [was, now] = ['@import url("https://fonts.example/f.css"); h1 { color: red }', '@import url("https://fonts.example/f.css"); h1 { color: green }']
    const doc = open(page('', `<style id="s">${was}</style>`))
    // A browser's rules for some words leave out what they bring in, and its rules for what the element holds do not
    class CSSImportRule {
      cssText = '@import url("https://fonts.example/f.css");'
    }
    Object.defineProperty($<HTMLStyleElement>(doc, '#s'), 'sheet', { value: { cssRules: [new CSSImportRule(), { type: 1, cssText: 'h1 { color: red; }' }] } })
    expect(restyle(doc, [[was, now]], [], how)).toBeNull()
    expect($(doc, '#s').textContent).toBe(now)
    // A rule more than its words make is still one the script put in
    const more = open(page('', '<style id="s">h1 { color: red }</style>'))
    Object.defineProperty($<HTMLStyleElement>(more, '#s'), 'sheet', {
      value: { cssRules: [{ type: 3 }, { type: 1, cssText: 'h1 { color: red; }' }, { type: 1, cssText: 'p { margin: 0px; }' }] },
    })
    refused(more, [['h1 { color: red }', 'h1 { color: green }']])
  })

  test('a `<style>` the page’s script has switched off stays off with its new words', () => {
    const doc = open(page('', '<style id="s">h1 { color: red }</style><style id="o">p { margin: 0 }</style>'))
    ;(doc.querySelector('#s') as HTMLStyleElement).sheet!.disabled = true
    expect(
      restyle(
        doc,
        [
          ['h1 { color: red }', 'h1 { color: green }'],
          ['p { margin: 0 }', 'p { margin: 1px }'],
        ],
        [],
        how,
      ),
    ).toBeNull()
    expect([$<HTMLStyleElement>(doc, '#s').textContent, $<HTMLStyleElement>(doc, '#s').sheet?.disabled]).toEqual(['h1 { color: green }', true])
    expect($<HTMLStyleElement>(doc, '#o').sheet?.disabled).toBe(false)
  })

  test('nor one whose words are also in a template the page stamps from, or in a shadow root: the one found may be a copy, or not the one that changed', () => {
    const red = 'p { color: red }'
    // Stamped once by the page's script: the copy in the document is the one with the words, and the template would go on stamping the old
    const stamped = open(page('<template id="t"><style>p { color: red }</style><p>row</p></template><div id="o"></div>'))
    $(stamped, '#o').append($<HTMLTemplateElement>(stamped, '#t').content.cloneNode(true))
    expect(refused(stamped, [[red, 'p { color: blue }']])).toMatch(/elsewhere/)
    // In a template inside a template
    const deep = open(page(`<template><div><template><style>${red}</style></template></div></template><style>${red}</style>`))
    expect(refused(deep, [[red, 'p { color: blue }']])).toMatch(/elsewhere/)
    // In a shadow root, however it was made
    const shadowed = open(page(`<div id="h"></div><style>${red}</style>`))
    const root = $(shadowed, '#h').attachShadow({ mode: 'open' })
    root.innerHTML = `<div><template><style>${red}</style></template></div>`
    expect(refused(shadowed, [[red, 'p { color: blue }']])).toMatch(/elsewhere/)
    const inRoot = open(page(`<div id="h"></div><style>${red}</style>`))
    $(inRoot, '#h').attachShadow({ mode: 'open' }).innerHTML = `<style>${red}</style>`
    refused(inRoot, [[red, 'p { color: blue }']])
    // Other words there are nothing to do with it
    const other = open(page(`<template><style>b { }</style></template><style>${red}</style>`))
    expect(restyle(other, [[red, 'p { color: blue }']], [], how)).toBeNull()
    expect(other.querySelector('body > style')?.textContent).toBe('p { color: blue }')
  })

  test('none is changed while the page holds one of its own documents in a frame, which would go on showing the old styles', () => {
    for (const held of ['<iframe src="index.html"></iframe>', '<iframe src="/s/tok/v/1/more.html"></iframe>', '<object data="index.html"></object>'])
      expect(refused(open(page(held, '<style>a { }</style>')), [['a { }', 'b { }']])).toMatch(/another of its documents/)
    // One written into the page, or from somewhere else, is not the page's file
    for (const held of ['<iframe srcdoc="<p>x</p>"></iframe>', '<iframe src="https://player.example/v/1"></iframe>'])
      expect(restyle(open(page(held, '<style>a { }</style>')), [['a { }', 'b { }']], [], how)).toBeNull()
  })

  test('what is no list of styles as they were and are is refused', () => {
    const doc = open(page('', '<style>a { }</style>'))
    for (const styles of [null, 'x', [['a { }']], [['a { }', 1]], [['a { }', 'b { }', 'c { }']], { length: 1 }]) refused(doc, styles)
  })

  test('asked only whether it could be done, it does nothing', () => {
    const doc = open(page('', '<style>h1 { color: red }</style><link rel="stylesheet" href="style.css">'))
    const was = doc.documentElement.outerHTML
    expect(restyle(doc, [['h1 { color: red }', 'h1 { color: green }']], ['style.css'], how, 'ask')).toBeNull()
    expect(doc.documentElement.outerHTML).toBe(was)
  })
})

describe('a stylesheet file that changed', () => {
  const head =
    '<link rel="stylesheet" href="style.css"><link rel="stylesheet" href="css/more.css?x=1"><link rel="stylesheet" href="https://fonts.example/font.css"><link rel="icon" href="icon.css">'

  const fails = (el: Element | null | undefined) => el?.dispatchEvent(new (el.ownerDocument.defaultView as Window & typeof globalThis).Event('error'))

  test('is asked for again under an address of the new version’s, with every stylesheet of the page’s own, which may bring it in', () => {
    const doc = open(page('', head))
    expect(restyle(doc, [], ['style.css'], how)).toBeNull()
    expect(sheetsOf(doc)).toEqual([
      'style.css',
      '/s/tok/v/1/style.css?it=2',
      'css/more.css?x=1',
      '/s/tok/v/1/css/more.css?x=1&it=2',
      'https://fonts.example/font.css',
      'icon.css',
    ])
  })

  test('goes on applying until the new one has arrived, and the page’s own element is then the one that shows it', () => {
    const doc = open(page('', '<link id="main" rel="stylesheet" href="style.css"><link rel="stylesheet" href="more.css">'))
    const [main, more] = Array.from(doc.querySelectorAll('link'))
    const said: boolean[] = []
    restyle(doc, [], ['style.css'], how, undefined, (all) => said.push(all))
    expect(doc.querySelectorAll('link')).toHaveLength(4)
    // What is put beside the page's own takes no name of the page's
    expect(doc.querySelectorAll('#main')).toHaveLength(1)
    // The new one has arrived: the page's own element is given its address, and both apply until that one shows it
    loads(main!.nextElementSibling)
    expect(sheetsOf(doc)).toEqual(['/s/tok/v/1/style.css?it=2', '/s/tok/v/1/style.css?it=2', 'more.css', '/s/tok/v/1/more.css?it=2'])
    loads(main)
    expect(sheetsOf(doc)).toEqual(['/s/tok/v/1/style.css?it=2', 'more.css', '/s/tok/v/1/more.css?it=2'])
    expect(said).toEqual([])
    loads(more!.nextElementSibling)
    loads(more)
    expect(sheetsOf(doc)).toEqual(['/s/tok/v/1/style.css?it=2', '/s/tok/v/1/more.css?it=2'])
    // Told once, when every one of them has: and the elements the page's script may hold are the ones in the document
    expect(said).toEqual([true])
    expect([doc.querySelector('#main'), main!.isConnected, more!.isConnected]).toEqual([main, true, true])
    // A load of the page's own that comes later, as when its script gives it another address, tells nobody anything
    loads(main)
    expect(said).toEqual([true])
  })

  test('one that does not arrive leaves the page with the stylesheet it had, and that is said', () => {
    const doc = open(page('', '<link rel="stylesheet" href="style.css"><link rel="stylesheet" href="more.css">'))
    const [main, more] = Array.from(doc.querySelectorAll('link'))
    const said: boolean[] = []
    restyle(doc, [], ['style.css'], how, undefined, (all) => said.push(all))
    fails(main!.nextElementSibling)
    expect(sheetsOf(doc)).toEqual(['style.css', 'more.css', '/s/tok/v/1/more.css?it=2'])
    loads(more!.nextElementSibling)
    loads(more)
    expect(sheetsOf(doc)).toEqual(['style.css', '/s/tok/v/1/more.css?it=2'])
    expect(said).toEqual([false])
    // Asked for again, it is asked for from the address it has
    expect(restyle(doc, [], ['style.css'], { ...how, version: 3 })).toBeNull()
    expect(sheetsOf(doc)).toEqual(['style.css', '/s/tok/v/1/style.css?it=3', '/s/tok/v/1/more.css?it=2', '/s/tok/v/1/more.css?it=3'])
  })

  test('with no stylesheet to ask for again, it is said at once that all of them have arrived', () => {
    const doc = open(page('', '<style>a { }</style>'))
    const said: boolean[] = []
    expect(restyle(doc, [['a { }', 'b { }']], [], how, undefined, (all) => said.push(all))).toBeNull()
    expect(said).toEqual([true])
    // And nothing is said of a change that was refused, or only asked about
    refused(doc, [['a { }', 'c { }']])
    restyle(doc, [], [], how, 'ask', (all) => said.push(all))
    expect(said).toEqual([true])
  })

  test('changed again before the first has arrived, leaves the page’s own element with the last, whichever arrives first', () => {
    for (const first of [1, 2]) {
      const doc = open(page('', '<link rel="stylesheet" href="style.css">'))
      const own = $<HTMLLinkElement>(doc, 'link')
      restyle(doc, [], ['style.css'], how)
      restyle(doc, [], ['style.css'], { ...how, version: 3 })
      expect(sheetsOf(doc)).toEqual(['style.css', '/s/tok/v/1/style.css?it=3', '/s/tok/v/1/style.css?it=2'])
      const [, third, second] = Array.from(doc.querySelectorAll('link'))
      loads(first === 1 ? second : third)
      loads(first === 1 ? third : second)
      loads(own)
      expect(sheetsOf(doc)).toEqual(['/s/tok/v/1/style.css?it=3'])
      expect(doc.querySelector('link')).toBe(own)
    }
  })

  test('a stylesheet the page’s script has switched off stays off, is given its new address, and is not waited for', () => {
    const doc = open(page('', '<link rel="stylesheet" href="dark.css"><link rel="stylesheet" href="style.css">'))
    const [dark, style] = Array.from(doc.querySelectorAll<HTMLLinkElement>('link'))
    dark!.disabled = true
    const said: boolean[] = []
    restyle(doc, [], ['dark.css'], how, undefined, (all) => said.push(all))
    // Nothing is put beside it: one that is off tells nobody that it has arrived
    expect(sheetsOf(doc)).toEqual(['/s/tok/v/1/dark.css?it=2', 'style.css', '/s/tok/v/1/style.css?it=2'])
    expect(dark!.disabled).toBe(true)
    loads(style!.nextElementSibling)
    loads(style)
    expect(said).toEqual([true])
    // Again, and nothing piles up
    restyle(doc, [], ['dark.css'], { ...how, version: 3 })
    expect(doc.querySelectorAll('link')).toHaveLength(3)
    // One switched off while the new one was on its way is not waited for either
    const late = open(page('', '<link rel="stylesheet" href="style.css">'))
    const heard: boolean[] = []
    restyle(late, [], ['style.css'], how, undefined, (all) => heard.push(all))
    $<HTMLLinkElement>(late, 'link').disabled = true
    loads(late.querySelectorAll('link')[1])
    expect([sheetsOf(late), heard]).toEqual([['/s/tok/v/1/style.css?it=2'], [true]])
    // Nor one the page's script took away meanwhile
    const gone = open(page('', '<link rel="stylesheet" href="style.css">'))
    restyle(gone, [], ['style.css'], how, undefined, (all) => heard.push(all))
    const beside = gone.querySelectorAll('link')[1]
    gone.querySelector('link')!.remove()
    loads(beside)
    expect([sheetsOf(gone), heard]).toEqual([[], [true, true]])
  })

  test('what is put beside the page’s own runs none of the page’s script when it loads, and takes none of its names', () => {
    const doc = open(page('', '<link id="main" rel="stylesheet" href="style.css" onload="window.ran = (window.ran || 0) + 1" ONERROR="x()" data-x="1">'))
    restyle(doc, [], ['style.css'], how)
    const bridge = $(doc, 'link')!.nextElementSibling as HTMLLinkElement
    expect(bridge.getAttributeNames().sort()).toEqual(['data-x', 'href', 'rel'])
  })

  test('one switched off by the page’s script through its stylesheet stays off once it shows the new one', () => {
    const doc = open(page('', '<link rel="stylesheet" href="dark.css">'))
    const link = $<HTMLLinkElement>(doc, 'link')
    // A browser gives the element a new stylesheet, switched on, each time it loads one
    let sheet = { disabled: true }
    Object.defineProperty(link, 'sheet', { get: () => sheet })
    const said: boolean[] = []
    restyle(doc, [], ['dark.css'], how, undefined, (all) => said.push(all))
    expect([sheetsOf(doc), said]).toEqual([['/s/tok/v/1/dark.css?it=2'], [true]])
    sheet = { disabled: false }
    loads(link)
    expect(sheet.disabled).toBe(true)
  })

  test('is asked for again where a shadow root of the document links it', () => {
    const doc = open(page('<div id="h"></div>', '<link rel="stylesheet" href="style.css">'))
    const root = $(doc, '#h').attachShadow({ mode: 'open' })
    root.innerHTML = '<link rel="stylesheet" href="style.css"><p>x</p>'
    expect(restyle(doc, [], ['style.css'], how)).toBeNull()
    expect(Array.from(root.querySelectorAll('link'), (l) => l.getAttribute('href'))).toEqual(['style.css', '/s/tok/v/1/style.css?it=2'])
    // Only there is linked too
    const only = open(page('<div id="h"></div>'))
    $(only, '#h').attachShadow({ mode: 'open' }).innerHTML = '<link rel="stylesheet" href="style.css">'
    expect(restyle(only, [], ['style.css'], how)).toBeNull()
  })

  test('is not changed where what is not shown yet links it: a template, or a shadow root not in the document', () => {
    const stamped = open(page('<template><link rel="stylesheet" href="style.css"><p>row</p></template>', '<link rel="stylesheet" href="style.css">'))
    expect(refused(stamped, [], ['style.css'])).toMatch(/not shown/)
    const aside = open(page('', '<link rel="stylesheet" href="style.css">'))
    const host = aside.createElement('div')
    host.attachShadow({ mode: 'open' }).innerHTML = '<link rel="stylesheet" href="style.css">'
    aside.body.append(host)
    host.remove()
    // Kept by the page's script, a shadow root made earlier is found by nothing in the document: one made since It is in it is
    expect(restyle(aside, [], ['style.css'], how)).toBeNull()
    // Any of the page's own there may bring in the one that changed, but one from somewhere else is nothing to it
    const other = open(page('<template><link rel="stylesheet" href="row.css"></template>', '<link rel="stylesheet" href="style.css">'))
    refused(other, [], ['style.css'])
    const font = open(page('<template><link rel="stylesheet" href="https://fonts.example/f.css"></template>', '<link rel="stylesheet" href="style.css">'))
    expect(restyle(font, [], ['style.css'], how)).toBeNull()
  })

  test('a document in a folder of the page finds its stylesheets from where it is', () => {
    const doc = open(page('', '<link rel="stylesheet" href="../style.css"><link rel="stylesheet" href="own.css">'), 'docs/index.html')
    expect(restyle(doc, [], ['style.css', 'docs/own.css'], how)).toBeNull()
    expect(sheetsOf(doc)).toEqual(['../style.css', '/s/tok/v/1/style.css?it=2', 'own.css', '/s/tok/v/1/docs/own.css?it=2'])
  })

  test('is not this document’s to show again where it does not link it, where its styles may bring it in, or where it holds another of the page’s documents', () => {
    expect(refused(open(page('', head)), [], ['other.css'])).toMatch(/does not link/)
    // Linked from somewhere else under the same name is not linked
    expect(refused(open(page('', '<link rel="stylesheet" href="https://fonts.example/s/tok/v/1/style.css">')), [], ['style.css'])).toMatch(/does not link/)
    expect(refused(open(page('', `${head}<style>@import "theme.css";</style>`)), [], ['style.css'])).toMatch(/bring in/)
    for (const held of [
      '<iframe src="chart.html"></iframe>',
      '<object data="chart.html"></object>',
      '<embed src="chart.svg">',
      '<iframe srcdoc="<p>x</p>"></iframe>',
    ])
      expect(refused(open(page(held, head)), [], ['style.css'])).toMatch(/another of its documents/)
    // What it holds from somewhere else is nothing to do with the page's files
    expect(restyle(open(page('<iframe src="https://player.example/v/1"></iframe>', head)), [], ['style.css'], how)).toBeNull()
  })
})

describe('the shadow roots the page’s script makes', () => {
  /** The module afresh, which keeps track of shadow roots in a window from when it is told to. */
  async function tracked(html: string) {
    vi.resetModules()
    const live = await import('./src/live')
    const doc = open(html)
    live.noteShadowRoots(doc.defaultView as Window)
    return { live, doc }
  }

  test('a closed one is looked in too, for styles and for stylesheets', async () => {
    const { live, doc } = await tracked(
      page('<div id="a"></div><div id="b"></div>', '<style>em { color: red }</style><link rel="stylesheet" href="style.css">'),
    )
    const closed = $(doc, '#a').attachShadow({ mode: 'closed' })
    closed.innerHTML = '<style>em { color: red }</style><link rel="stylesheet" href="style.css">'
    expect(doc.querySelector('#a')?.shadowRoot).toBeNull()
    expect(live.restyle(doc, [['em { color: red }', 'em { color: blue }']], [], how)).toMatch(/elsewhere/)
    expect(live.restyle(doc, [], ['style.css'], how)).toBeNull()
    expect(Array.from(closed.querySelectorAll('link'), (l) => l.getAttribute('href'))).toEqual(['style.css', '/s/tok/v/1/style.css?it=2'])
    // One whose element is not in the document is not shown, and a stylesheet it links is not asked for
    const kept = doc.createElement('div')
    kept.attachShadow({ mode: 'closed' }).innerHTML = '<link rel="stylesheet" href="style.css">'
    expect(live.restyle(doc, [], ['style.css'], { ...how, version: 3 })).toMatch(/not shown/)
  })

  test('where more are made than are kept track of, no style is changed where the page stands', async () => {
    const { live, doc } = await tracked(page('', '<style>em { color: red }</style>'))
    const made: ShadowRoot[] = []
    for (let i = 0; i < 2001; i++) made.push(doc.createElement('div').attachShadow({ mode: 'closed' }))
    expect(live.restyle(doc, [['em { color: red }', 'em { color: blue }']], [], how)).toMatch(/more shadow roots/)
    // With nothing to change, there is nothing to refuse
    expect(live.restyle(doc, [], [], how)).toBeNull()
    expect(made).toHaveLength(2001)
  })
})

describe('what a document carries to the one that takes its place', () => {
  const form =
    '<input id="name"><input name="email" type="email"><input type="checkbox" id="c"><select id="s"><option>a</option><option>b</option></select><textarea name="notes"></textarea><details id="d"><summary>More</summary>x</details>'
  function used(html = page(form)) {
    const doc = open(html)
    noteAsLoaded(doc)
    return doc
  }

  test('what was typed, ticked, chosen and opened is put back, and the keyboard where it was', () => {
    const old = used()
    $<HTMLInputElement>(old, '#name').value = 'Ana'
    $<HTMLInputElement>(old, '[name=email]').value = 'ana@example.com'
    $<HTMLInputElement>(old, '#c').checked = true
    $<HTMLSelectElement>(old, '#s').value = 'b'
    $<HTMLTextAreaElement>(old, 'textarea').value = 'some notes'
    $<HTMLDetailsElement>(old, '#d').open = true
    $<HTMLTextAreaElement>(old, 'textarea').focus()
    $<HTMLTextAreaElement>(old, 'textarea').setSelectionRange(2, 4)
    const carry = JSON.parse(JSON.stringify(carried(old)))
    const next = used(page(`<h1>New</h1>${form}`))
    let heard = 0
    next.addEventListener('input', () => heard++)
    next.addEventListener('change', () => heard++)
    putBack(next, carry)
    expect($<HTMLInputElement>(next, '#name').value).toBe('Ana')
    expect($<HTMLInputElement>(next, '[name=email]').value).toBe('ana@example.com')
    expect($<HTMLInputElement>(next, '#c').checked).toBe(true)
    expect($<HTMLSelectElement>(next, '#s').value).toBe('b')
    expect($<HTMLTextAreaElement>(next, 'textarea').value).toBe('some notes')
    expect($<HTMLDetailsElement>(next, '#d').open).toBe(true)
    expect(next.activeElement).toBe($(next, 'textarea'))
    expect($<HTMLTextAreaElement>(next, 'textarea').selectionStart).toBe(2)
    // As a browser puts a form back: the page hears nothing of it
    expect(heard).toBe(0)
  })

  test('a dialog the person had open is opened again, as it was, and the keyboard put back in it', () => {
    const dialog = '<dialog id="ask"><input id="who"></dialog><dialog id="side"></dialog>'
    const old = used(page(dialog))
    const modal = $<HTMLDialogElement>(old, '#ask')
    // Opened over the document as a page opens one with showModal, which the stand-in browser marks as a browser does
    modal.open = true
    modal.matches = ((sel: string) => sel === ':modal') as never
    $<HTMLInputElement>(old, '#who').value = 'Ana'
    $<HTMLInputElement>(old, '#who').focus()
    const carry = JSON.parse(JSON.stringify(carried(old)))
    expect(carry.dialogs).toEqual([['#ask', true]])
    const next = used(page(dialog))
    const opened: string[] = []
    for (const el of next.querySelectorAll<HTMLDialogElement>('dialog')) {
      el.showModal = () => {
        opened.push(`${el.id} over the page`)
        el.open = true
      }
      el.show = () => {
        opened.push(el.id)
        el.open = true
      }
    }
    putBack(next, carry)
    expect(opened).toEqual(['ask over the page'])
    expect($<HTMLInputElement>(next, '#who').value).toBe('Ana')
    expect(next.activeElement).toBe($(next, '#who'))
  })

  test('what the person never touched is not carried, so that what the new file says of it stands', () => {
    const old = used()
    const carry = carried(old)
    expect(carry.fields).toEqual([])
    expect(carry.open).toEqual([])
    const next = used(page(form.replace('<option>b</option>', '<option selected>b</option>').replace('<details id="d">', '<details id="d" open>')))
    putBack(next, JSON.parse(JSON.stringify(carry)))
    expect($<HTMLSelectElement>(next, '#s').value).toBe('b')
    expect($<HTMLDetailsElement>(next, '#d').open).toBe(true)
  })

  test('a field with no name is found by its place only where there are still as many of its kind', () => {
    const old = used(page('<input placeholder="Name"><input placeholder="Email">'))
    old.querySelectorAll('input')[0]!.value = 'Ana'
    const carry = JSON.parse(JSON.stringify(carried(old)))
    const same = used(page('<h1>New</h1><input placeholder="Name"><input placeholder="Email">'))
    putBack(same, carry)
    expect(same.querySelectorAll('input')[0]!.value).toBe('Ana')
    const more = used(page('<input placeholder="Card number"><input placeholder="Name"><input placeholder="Email">'))
    putBack(more, carry)
    expect(Array.from(more.querySelectorAll('input'), (i) => i.value)).toEqual(['', '', ''])
  })

  test('a field of another kind under the same name is not given what was typed', () => {
    const old = used(page('<input id="x">'))
    $<HTMLInputElement>(old, '#x').value = 'typed'
    const carry = JSON.parse(JSON.stringify(carried(old)))
    const next = used(page('<input id="x" type="checkbox"><input id="y" type="password">'))
    putBack(next, carry)
    expect($<HTMLInputElement>(next, '#x').checked).toBe(false)
    putBack(next, { ...carry, fields: [['#y', 'value', 'typed']] })
    expect($<HTMLInputElement>(next, '#y').value).toBe('')
  })

  test('a password is never carried, shown or not, and neither is what a browser is told is typed once', () => {
    const old = used(page('<input id="p" type="password"><input id="q" autocomplete="current-password"><input id="o" autocomplete="one-time-code">'))
    for (const id of ['p', 'q', 'o']) $<HTMLInputElement>(old, `#${id}`).value = 'hunter2'
    expect(JSON.stringify(carried(old))).not.toContain('hunter2')
  })

  test('a field found by its name and place is found only where there are still as many of that name', () => {
    const rows = (...names: string[]) => page(names.map((n) => `<p>${n} <input name="qty"> <input type="checkbox" name="done"></p>`).join(''))
    const old = used(rows('Apples', 'Pears'))
    old.querySelectorAll<HTMLInputElement>('[name=qty]')[1]!.value = '12'
    old.querySelectorAll<HTMLInputElement>('[name=done]')[1]!.checked = true
    const carry = JSON.parse(JSON.stringify(carried(old)))
    const same = used(rows('Apples', 'Pears'))
    putBack(same, carry)
    expect(Array.from(same.querySelectorAll<HTMLInputElement>('[name=qty]'), (i) => i.value)).toEqual(['', '12'])
    expect(Array.from(same.querySelectorAll<HTMLInputElement>('[name=done]'), (i) => i.checked)).toEqual([false, true])
    // With a row put in before them, what was typed for the pears is not given to the apples
    const more = used(rows('Bananas', 'Apples', 'Pears'))
    putBack(more, carry)
    expect(Array.from(more.querySelectorAll<HTMLInputElement>('[name=qty]'), (i) => i.value)).toEqual(['', '', ''])
    expect(Array.from(more.querySelectorAll<HTMLInputElement>('[name=done]'), (i) => i.checked)).toEqual([false, false, false])
  })

  test('a box with no name is found by its place only where there are still as many beside it', () => {
    const boxes = (n: number) => page(Array.from({ length: n }, (_, i) => `<details><summary>${i}</summary>x</details>`).join(''))
    const old = used(boxes(3))
    old.querySelectorAll('details')[1]!.open = true
    const carry = JSON.parse(JSON.stringify(carried(old)))
    const same = used(boxes(3))
    putBack(same, carry)
    expect(Array.from(same.querySelectorAll('details'), (d) => d.open)).toEqual([false, true, false])
    const more = used(boxes(4))
    putBack(more, carry)
    expect(Array.from(more.querySelectorAll('details'), (d) => d.open)).toEqual([false, false, false, false])
  })

  test('a list that starts at the first choice that can be made, and was never touched, is not carried', () => {
    const old = used(page('<select id="s"><option disabled>Pick one</option><option>a</option><option>b</option></select>'))
    expect(carried(old).fields).toEqual([])
  })

  test('the keyboard is carried only from a field that is typed in, and only while this document has it', () => {
    const old = used(
      page('<button id="go">Approve</button><input type="checkbox" id="c"><select id="s"><option>a</option></select><a id="l" href="#x">x</a><input id="t">'),
    )
    for (const id of ['go', 'c', 's', 'l']) {
      $(old, `#${id}`).focus()
      expect(carried(old).focus).toBeUndefined()
    }
    $(old, '#t').focus()
    expect(carried(old).focus).toEqual(['#t', 'input', 0, 0])
    // The person has gone elsewhere, to the conversation say: the field still stands as the last one they were in
    old.hasFocus = () => false
    expect(carried(old).focus).toBeUndefined()
    // Another window is in use, and the site says that this page has the keyboard in its own
    expect(carried(old, true).focus).toEqual(['#t', 'input', 0, 0])
    $(old, '#t').blur()
    expect(carried(old, true).focus).toBeUndefined()
  })

  test('and is put back only on such a field, whatever the document before this one said', () => {
    const next = used(page('<button id="go">Approve</button><input type="checkbox" id="c"><input id="t"><div id="d" tabindex="0"></div>'))
    for (const focus of [
      ['#go', 'button', null, null],
      ['#c', 'input', null, null],
      ['#d', 'div', null, null],
      ['button', 'button', null, null],
      ['#t', 'textarea', 0, 0],
    ]) {
      putBack(next, { v: 3, counts: {}, focus })
      expect(next.activeElement).toBe(next.body)
    }
    putBack(next, { v: 3, counts: {}, focus: ['#t', 'input', 0, 0] })
    expect(next.activeElement).toBe($(next, '#t'))
  })

  test('a document that cannot take the keyboard yet takes it as its window is given it, unless the person has put it somewhere themselves by then', () => {
    const Event = (doc: Document) => (doc.defaultView as Window & typeof globalThis).Event
    const behind = () => {
      const doc = used(page('<input id="a"><input id="b">'))
      const a = $<HTMLInputElement>(doc, '#a')
      // Behind another, a document's fields take no keyboard
      const really = a.focus.bind(a)
      let inFront = false
      a.focus = (o) => (inFront ? really(o) : undefined)
      putBack(doc, { v: 3, counts: {}, focus: ['#a', 'input', 0, 0] })
      expect(doc.activeElement).toBe(doc.body)
      inFront = true
      return doc
    }
    const given = behind()
    given.defaultView!.dispatchEvent(new (Event(given))('focus'))
    expect(given.activeElement).toBe($(given, '#a'))
    // Once, and not again each time the window is come back to
    $(given, '#b').focus()
    given.defaultView!.dispatchEvent(new (Event(given))('focus'))
    expect(given.activeElement).toBe($(given, '#b'))

    const clicked = behind()
    $(clicked, '#b').dispatchEvent(new (Event(clicked))('pointerdown', { bubbles: true }))
    $(clicked, '#b').focus()
    clicked.defaultView!.dispatchEvent(new (Event(clicked))('focus'))
    expect(clicked.activeElement).toBe($(clicked, '#b'))
  })

  test('where the browser gives no field the keyboard until the person has done something in the document, as Safari does, their next key takes it there and lands there', () => {
    const refusing = () => {
      const doc = used(page('<input id="a"><input id="b">'))
      doc.hasFocus = () => true
      let acted = false
      for (const id of ['#a', '#b']) {
        const el = $<HTMLInputElement>(doc, id)
        const really = el.focus.bind(el)
        el.focus = (o) => (acted ? really(o) : undefined)
      }
      const Event = (doc.defaultView as Window & typeof globalThis).Event
      const key = () => {
        acted = true
        ;(doc.activeElement ?? doc.body).dispatchEvent(new Event('keydown', { bubbles: true }))
      }
      putBack(doc, { v: 3, counts: {}, fields: [['#a', 'value', 'Hello']], focus: ['#a', 'input', 3, 3] }, true)
      doc.defaultView!.dispatchEvent(new Event('focus'))
      expect(doc.activeElement).toBe(doc.body)
      return { doc, key, allow: () => (acted = true) }
    }
    const typed = refusing()
    typed.key()
    const a = $<HTMLInputElement>(typed.doc, '#a')
    expect([typed.doc.activeElement === a, a.selectionStart]).toEqual([true, 3])
    // Once: a key pressed later with the keyboard in no field is that key's own
    a.blur()
    typed.key()
    expect(typed.doc.activeElement).toBe(typed.doc.body)
    // Nor is it taken from where the person has put it since
    const elsewhere = refusing()
    elsewhere.allow()
    $(elsewhere.doc, '#b').focus()
    elsewhere.key()
    expect(elsewhere.doc.activeElement).toBe($(elsewhere.doc, '#b'))
  })

  test('a document made ready behind another takes no keyboard from it, a dialog it opens again included, until its window is given it', () => {
    const doc = used(page('<input id="a"><dialog id="d"><input id="x"><input id="who"></dialog>'))
    const Event = (doc.defaultView as Window & typeof globalThis).Event
    let front = false
    doc.hasFocus = () => front
    const dialog = $<HTMLDialogElement>(doc, '#d')
    // As a browser does, which puts the keyboard on the first thing in it that takes one
    dialog.showModal = () => {
      dialog.open = true
      if (!dialog.inert) $(doc, '#x').focus()
    }
    dialog.close = () => {
      dialog.open = false
    }
    const carry = (at: number) => ({ v: 3, counts: {}, fields: [['#who', 'value', 'Hello']], dialogs: [['#d', true]], focus: ['#who', 'input', at, at] })
    let taken = 0
    doc.addEventListener('focusin', () => taken++)
    // Given twice, as the site does, with what the person did meanwhile
    putBack(doc, carry(2), true)
    putBack(doc, carry(3), true)
    expect([dialog.open, Boolean(dialog.inert), taken, doc.activeElement]).toEqual([true, false, 0, doc.body])
    front = true
    doc.defaultView!.dispatchEvent(new Event('focus'))
    const who = $<HTMLInputElement>(doc, '#who')
    expect([doc.activeElement === who, who.value, who.selectionStart]).toEqual([true, 'Hello', 3])
    // What came last may come once the window has been given the keyboard
    putBack(doc, carry(4), true)
    expect([doc.activeElement === who, who.selectionStart]).toEqual([true, 4])
  })

  test('a field the browser let go of as another frame took the keyboard has it again where it is given back at once, and not later', () => {
    const now = vi.spyOn(Date, 'now')
    try {
      for (const [after, back] of [
        [40, true],
        [900, false],
      ] as const) {
        const doc = used(page('<input id="a">'))
        const win = doc.defaultView as Window & typeof globalThis
        keepsKeyboard(win)
        $(doc, '#a').focus()
        now.mockReturnValue(1000)
        $(doc, '#a').blur()
        now.mockReturnValue(1000 + after)
        win.dispatchEvent(new win.Event('focus'))
        expect(doc.activeElement === $(doc, '#a')).toBe(back)
      }
    } finally {
      now.mockRestore()
    }
  })

  test('nor one the person has left by the time it is in front', () => {
    const doc = used(page('<input id="a">'))
    const Event = (doc.defaultView as Window & typeof globalThis).Event
    doc.hasFocus = () => false
    putBack(doc, { v: 3, counts: {}, focus: ['#a', 'input', 0, 0] }, true)
    putBack(doc, { v: 3, counts: {} }, true)
    doc.defaultView!.dispatchEvent(new Event('focus'))
    expect(doc.activeElement).toBe(doc.body)
  })

  test('a password is not carried though the page shows it as plain text since, nor how far along it the keyboard was', () => {
    const old = used(page('<input id="p" type="password"><input id="q" autocomplete="current-password">'))
    const p = $<HTMLInputElement>(old, '#p')
    p.value = 'hunter2'
    p.type = 'text'
    p.focus()
    p.setSelectionRange(7, 7)
    const carry = carried(old)
    expect(JSON.stringify(carry)).not.toContain('hunter2')
    expect(carry.focus).toEqual(['#p', 'input', null, null])
    const q = $<HTMLInputElement>(old, '#q')
    q.value = 'hunter2'
    q.focus()
    q.setSelectionRange(3, 3)
    expect(carried(old).focus).toEqual(['#q', 'input', null, null])
  })

  test('put back a second time, it is as it was after the first', () => {
    const old = used()
    $<HTMLInputElement>(old, '#name').value = 'Ana'
    $<HTMLDetailsElement>(old, '#d').open = true
    const carry = JSON.parse(JSON.stringify(carried(old)))
    const next = used()
    putBack(next, carry)
    putBack(next, carry)
    expect($<HTMLInputElement>(next, '#name').value).toBe('Ana')
    expect($<HTMLDetailsElement>(next, '#d').open).toBe(true)
  })

  test('put back again with what the old document carried later, what the person has since cleared, shut or left there is not left behind', () => {
    const old = used()
    $<HTMLInputElement>(old, '#name').value = 'Ana'
    $<HTMLInputElement>(old, '[name=email]').value = 'ana@example.com'
    $<HTMLInputElement>(old, '#c').checked = true
    $<HTMLSelectElement>(old, '#s').value = 'b'
    $<HTMLDetailsElement>(old, '#d').open = true
    $<HTMLTextAreaElement>(old, 'textarea').focus()
    const first = JSON.parse(JSON.stringify(carried(old)))
    // Meanwhile, in the old document: one field cleared, one typed in further, the tick taken out, the list put back, the box shut, the field left
    $<HTMLInputElement>(old, '#name').value = ''
    $<HTMLInputElement>(old, '[name=email]').value = 'ana@example.org'
    $<HTMLInputElement>(old, '#c').checked = false
    $<HTMLSelectElement>(old, '#s').value = 'a'
    $<HTMLDetailsElement>(old, '#d').open = false
    $<HTMLTextAreaElement>(old, 'textarea').blur()
    const later = JSON.parse(JSON.stringify(carried(old)))
    const next = used()
    putBack(next, first)
    expect([$<HTMLInputElement>(next, '#name').value, $<HTMLInputElement>(next, '#c').checked, $<HTMLDetailsElement>(next, '#d').open]).toEqual([
      'Ana',
      true,
      true,
    ])
    expect(next.activeElement).toBe($(next, 'textarea'))
    putBack(next, later)
    expect($<HTMLInputElement>(next, '#name').value).toBe('')
    expect($<HTMLInputElement>(next, '[name=email]').value).toBe('ana@example.org')
    expect($<HTMLInputElement>(next, '#c').checked).toBe(false)
    expect($<HTMLSelectElement>(next, '#s').value).toBe('a')
    expect($<HTMLDetailsElement>(next, '#d').open).toBe(false)
    expect(next.activeElement).not.toBe($(next, 'textarea'))
    // A choice of one among several: the one the new version chose is chosen again when the person goes back to what the old one chose
    const radios = (chosen: string) =>
      page(['a', 'b', 'c'].map((v) => `<input type="radio" name="size" id="${v}" value="${v}"${v === chosen ? ' checked' : ''}>`).join(''))
    const was = used(radios('a'))
    $<HTMLInputElement>(was, '#b').checked = true
    const picked = JSON.parse(JSON.stringify(carried(was)))
    $<HTMLInputElement>(was, '#a').checked = true
    const back = JSON.parse(JSON.stringify(carried(was)))
    const now = used(radios('c'))
    putBack(now, picked)
    expect(['a', 'b', 'c'].map((v) => $<HTMLInputElement>(now, `#${v}`).checked)).toEqual([false, true, false])
    putBack(now, back)
    expect(['a', 'b', 'c'].map((v) => $<HTMLInputElement>(now, `#${v}`).checked)).toEqual([false, false, true])
    // What the page's own script has set in a field since is not taken out with what was put back
    const scripted = used()
    putBack(scripted, first)
    $<HTMLInputElement>(scripted, '#name').value = 'set by the page'
    putBack(scripted, later)
    expect($<HTMLInputElement>(scripted, '#name').value).toBe('set by the page')
  })

  test('once the person has clicked, typed or scrolled in the new document, nothing more is put back over what they did there', () => {
    const old = used()
    $<HTMLInputElement>(old, '#name').value = 'Ana'
    const carry = JSON.parse(JSON.stringify(carried(old)))
    for (const kind of ['pointerdown', 'keydown', 'wheel', 'touchstart']) {
      const next = used()
      putBack(next, carry)
      next.body.dispatchEvent(new (next.defaultView as Window & typeof globalThis).Event(kind, { bubbles: true }))
      $<HTMLInputElement>(next, '#name').value = 'Ana, and more'
      putBack(next, carry)
      putBack(next, { ...carry, fields: [['#name', 'value', 'Anabel']] })
      expect([kind, $<HTMLInputElement>(next, '#name').value]).toEqual([kind, 'Ana, and more'])
    }
    // Before any of that, it is put back as often as it is brought
    const untouched = used()
    putBack(untouched, carry)
    putBack(untouched, { ...carry, fields: [['#name', 'value', 'Anabel']] })
    expect($<HTMLInputElement>(untouched, '#name').value).toBe('Anabel')
  })

  test('a field the page’s script made to take a password, or turned into one, is not carried once it shows as plain text', async () => {
    const old = used(page('<input id="plain"><div id="made"></div>'))
    $(old, '#made').innerHTML = '<label><input id="pin" type="password"></label>'
    const alone = old.createElement('input')
    alone.type = 'password'
    alone.id = 'alone'
    old.body.append(alone)
    $<HTMLInputElement>(old, '#plain').type = 'password'
    // What a document is told of its own changes comes a moment after them
    await new Promise((done) => setTimeout(done, 0))
    for (const id of ['pin', 'alone', 'plain']) {
      const field = $<HTMLInputElement>(old, `#${id}`)
      field.type = 'text'
      field.value = 'hunter2'
    }
    await new Promise((done) => setTimeout(done, 0))
    expect(JSON.stringify(carried(old))).not.toContain('hunter2')
    // And a field that never took one is carried as ever
    const other = used(page('<input id="plain">'))
    $<HTMLInputElement>(other, '#plain').type = 'search'
    await new Promise((done) => setTimeout(done, 0))
    $<HTMLInputElement>(other, '#plain').value = 'found'
    expect(JSON.stringify(carried(other))).toContain('found')
  })

  test('what is no carry of this kind is let go, and nothing in one that is of this kind is trusted', () => {
    const next = used()
    for (const carry of [
      null,
      'x',
      { v: 2, fields: [['#name', 'value', 'old kind']] },
      { v: 3, fields: 'x', open: [1], scrolls: {}, focus: [1, 2], counts: 'x' },
      {
        v: 3,
        fields: [
          ['=text|__proto__|0', 'value', 'x'],
          ['?constructor|0', 'value', 'x'],
          [{}, 'value', 'x'],
        ],
        counts: { __proto__: 1 },
        open: [['*:not(', true]],
        scroll: ['a', {}],
      },
      JSON.parse('{"v":3,"counts":{"__proto__":{"x":1}},"fields":[["?text|0","value","x"]],"media":[["body",1e999,false]]}'),
    ])
      putBack(next, carry)
    expect($<HTMLInputElement>(next, '#name').value).toBe('')
    expect(({} as { x?: number }).x).toBeUndefined()
  })
})
