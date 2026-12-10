// Changing a page where it stands (src/live.ts): the agent's edit, worked out between the file a
// document was loaded from and the file as it is now, made to the document that is open, which
// the person and the page's own script have changed since it loaded.

import { JSDOM } from 'jsdom'
import { describe, expect, test } from 'vitest'
import { carried, change, match, putBack } from './src/live'

const page = (body: string, head = '') => `<!doctype html><html><head>${head}</head><body>${body}</body></html>`
/** A document open in a browser, loaded from `html`, with It in it as the content service puts it. */
function open(html: string) {
  const withIt = html.replace('<head>', '<head><script>window.__IT__={}</script><script src="/__it/runtime.abc.js"></script>')
  const dom = new JSDOM(withIt, { url: 'http://content.test/s/tok/v/1/index.html' })
  return dom.window.document
}
const how = (more: Partial<Parameters<typeof change>[3]> = {}) => ({
  at: 'index.html',
  base: '/s/tok/v/1/',
  version: 2,
  changed: ['index.html'],
  removed: [],
  ...more,
})
const $ = <T extends Element = HTMLElement>(doc: Document, q: string) => doc.querySelector(q) as T

describe('matching the nodes of one list with another', () => {
  const nodes = (html: string) => Array.from(new JSDOM(`<body>${html}</body>`).window.document.body.childNodes)
  test('one put in at the top leaves every other with the node it was', () => {
    const a = nodes('<li>one</li><li>two</li><li>three</li>')
    const b = nodes('<li>zero</li><li>one</li><li>two</li><li>three</li>')
    expect(Array.from(match(a, b))).toEqual([-1, 0, 1, 2])
  })
  test('one whose words changed is the node it was, and a named one that moved is known to have moved', () => {
    const a = nodes('<p id="a">a</p><p>same</p><p>old words</p><p id="z">z</p>')
    const b = nodes('<p id="z">z</p><p>same</p><p>new words</p><p id="a">a!</p>')
    expect(Array.from(match(a, b))).toEqual([3, 1, 2, 0])
  })
  test('two elements the page names differently are never taken for each other', () => {
    const a = nodes('<section id="one">1</section>')
    const b = nodes('<section id="two">2</section>')
    expect(Array.from(match(a, b))).toEqual([-1])
  })
})

describe('the agent’s edit, made to the open document', () => {
  test('words and attributes that changed are changed, and what the person typed and ticked stays', () => {
    const before = page('<h1 id="t" class="big">Plan</h1><textarea id="n"></textarea><input type="checkbox" id="c"><p>Old words</p>')
    const after = page('<h1 id="t" class="big new" title="x">Plan B</h1><textarea id="n"></textarea><input type="checkbox" id="c"><p>New words</p>')
    const doc = open(before)
    const [h1, box, tick] = [$(doc, '#t'), $<HTMLTextAreaElement>(doc, '#n'), $<HTMLInputElement>(doc, '#c')]
    box.value = 'typed by the person'
    tick.checked = true
    expect(change(doc, before, after, how())).toBeNull()
    expect($(doc, '#t')).toBe(h1)
    expect(h1.textContent).toBe('Plan B')
    expect(h1.className).toBe('big new')
    expect(h1.title).toBe('x')
    expect(doc.querySelector('p')?.textContent).toBe('New words')
    expect(box.value).toBe('typed by the person')
    expect(tick.checked).toBe(true)
    // It's own tags are in neither file, and are left where they are
    expect(doc.querySelectorAll('script').length).toBe(2)
  })

  test('something new goes in where the file has it, beside what was there, which stays the nodes it was', () => {
    const before = page('<ul><li>one</li><li>two</li></ul><section id="notes">n</section>')
    const after = page(
      '<ul><li>zero</li><li>one</li><li>one and a half</li><li>two</li><li>three</li></ul><section id="budget">b</section><section id="notes">n</section>',
    )
    const doc = open(before)
    const [one, two] = Array.from(doc.querySelectorAll('li'))
    expect(change(doc, before, after, how())).toBeNull()
    expect(Array.from(doc.querySelectorAll('li'), (li) => li.textContent)).toEqual(['zero', 'one', 'one and a half', 'two', 'three'])
    expect(doc.querySelectorAll('li')[1]).toBe(one)
    expect(doc.querySelectorAll('li')[3]).toBe(two)
    expect(Array.from(doc.querySelectorAll('section'), (s) => s.id)).toEqual(['budget', 'notes'])
  })

  test('what the page’s script drew and set, which is in neither file, is left exactly as it is', () => {
    const before = page('<nav><a class="tab" id="t1">One</a><a class="tab" id="t2">Two</a></nav><ul id="cards"></ul><p id="foot">v1</p>')
    const after = page('<nav><a class="tab" id="t1">One</a><a class="tab" id="t2" title="second">Two</a></nav><ul id="cards"></ul><p id="foot">v2</p>')
    const doc = open(before)
    // The script drew a list and marked a tab, and the person opened nothing the file knows of
    $(doc, '#cards').innerHTML = '<li>drawn</li><li>by the script</li>'
    $(doc, '#t2').classList.add('active')
    $(doc, '#t2').setAttribute('hidden', '')
    doc.body.appendChild(doc.createElement('dialog')).id = 'made-later'
    expect(change(doc, before, after, how())).toBeNull()
    expect($(doc, '#cards').children.length).toBe(2)
    expect($(doc, '#t2').className).toBe('tab active')
    expect($(doc, '#t2').hasAttribute('hidden')).toBe(true)
    expect($(doc, '#t2').title).toBe('second')
    expect($(doc, '#foot').textContent).toBe('v2')
    expect(doc.getElementById('made-later')).not.toBeNull()
  })

  test('a box the person opened stays open when its inside is changed', () => {
    const before = page('<details id="d"><summary>More</summary><p>Old</p></details>')
    const after = page('<details id="d"><summary>More</summary><p>New</p><p>And more</p></details>')
    const doc = open(before)
    $<HTMLDetailsElement>(doc, '#d').open = true
    expect(change(doc, before, after, how())).toBeNull()
    expect($<HTMLDetailsElement>(doc, '#d').open).toBe(true)
    expect(Array.from(doc.querySelectorAll('details p'), (p) => p.textContent)).toEqual(['Old', 'And more'].map((t, i) => (i === 0 ? 'New' : t)))
  })

  test('what was taken out of the file is taken out, and named elements that changed places change places as the nodes they were', () => {
    const before = page('<div id="a">a</div><div id="b">b</div><div id="c">c</div><p>goes</p>')
    const after = page('<div id="c">c</div><div id="a">a</div><div id="b">b</div>')
    const doc = open(before)
    const a = $(doc, '#a')
    expect(change(doc, before, after, how())).toBeNull()
    expect(Array.from(doc.body.children, (el) => el.id)).toEqual(['c', 'a', 'b'])
    expect($(doc, '#a')).toBe(a)
    expect(doc.querySelector('p')).toBeNull()
  })

  test('a style in the page is changed where it is', () => {
    const before = page('<p>x</p>', '<title>One</title><style>p{color:red}</style>')
    const after = page('<p>x</p>', '<title>Two</title><style>p{color:blue}</style>')
    const doc = open(before)
    const style = $(doc, 'style')
    expect(change(doc, before, after, how())).toBeNull()
    expect($(doc, 'style')).toBe(style)
    expect(style.textContent).toBe('p{color:blue}')
    expect(doc.title).toBe('Two')
  })
})

describe('where it would not be what loading afresh gives, nothing is touched', () => {
  const untouched = (doc: Document, run: () => string | null) => {
    const was = doc.documentElement.outerHTML
    const why = run()
    expect(doc.documentElement.outerHTML).toBe(was)
    return why
  }
  test('a script in the page changed', () => {
    const before = page('<p>x</p><script>let n = 1</script>')
    const after = page('<p>y</p><script>let n = 2</script>')
    const doc = open(before)
    expect(untouched(doc, () => change(doc, before, after, how()))).toMatch(/script/)
  })
  test('a script file changed, or a file only a script could be reading', () => {
    const html = page('<p>x</p><script src="app.js"></script>')
    const doc = open(html)
    expect(untouched(doc, () => change(doc, html, html, how({ changed: ['app.js'] })))).toMatch(/script/)
    expect(untouched(doc, () => change(doc, html, html, how({ changed: ['lib/util.mjs'] })))).toMatch(/script/)
    expect(untouched(doc, () => change(doc, html, html, how({ changed: ['data.json'] })))).toMatch(/only the page’s script/)
  })
  test('the edit is to a part of the page that its script has since taken away', () => {
    const before = page('<div id="app"><p>Loading</p></div>')
    const after = page('<div id="app"><p>Loading the plan</p></div>')
    const doc = open(before)
    $(doc, '#app').replaceChildren()
    expect(untouched(doc, () => change(doc, before, after, how()))).toMatch(/since it loaded/)
  })
})

describe('files the page shows', () => {
  test('one that changed is asked for again, under a name of the new version, and no other is', () => {
    const html = page('<img id="a" src="a.png"><img id="b" src="img/b.png"><a href="a.png">link</a>', '<link rel="stylesheet" href="style.css">')
    const doc = open(html)
    expect(change(doc, html, html, how({ changed: ['a.png', 'style.css'] }))).toBeNull()
    expect($(doc, '#a').getAttribute('src')).toBe('/s/tok/v/1/a.png?it=2')
    expect($(doc, '#b').getAttribute('src')).toBe('img/b.png')
    expect($(doc, 'a').getAttribute('href')).toBe('a.png')
    // The stylesheet that was there goes on applying until the new one has loaded in its place
    const links = Array.from(doc.querySelectorAll('link'))
    expect(links.map((l) => l.getAttribute('href'))).toEqual(['style.css', '/s/tok/v/1/style.css?it=2'])
    // And one asked for under such a name already is known for the file it is, the next time
    expect(change(doc, html, html, how({ version: 3, changed: ['a.png'] }))).toBeNull()
    expect($(doc, '#a').getAttribute('src')).toBe('/s/tok/v/1/a.png?it=3')
  })
})

describe('what is carried from one document of a page to the one that takes its place', () => {
  test('what was typed, ticked, chosen and opened, and where the keyboard was', () => {
    const html = page(
      '<input id="name"><textarea></textarea><input type="checkbox" id="c"><select id="s"><option>a<option>b</select><details><summary>s</summary></details><input type="password" id="pw"><ul><li><input></li><li><input></li></ul>',
    )
    const old = open(html)
    $<HTMLInputElement>(old, '#name').value = 'Ana'
    $<HTMLTextAreaElement>(old, 'textarea').value = 'a note'
    $<HTMLInputElement>(old, '#c').checked = true
    $<HTMLSelectElement>(old, '#s').value = 'b'
    $<HTMLDetailsElement>(old, 'details').open = true
    $<HTMLInputElement>(old, '#pw').value = 'secret'
    old.querySelectorAll('li input')[1]!.setAttribute('value', '')
    ;(old.querySelectorAll('li input')[1] as HTMLInputElement).value = 'second row'
    $<HTMLTextAreaElement>(old, 'textarea').focus()
    $<HTMLTextAreaElement>(old, 'textarea').setSelectionRange(2, 4)
    const carry = JSON.parse(JSON.stringify(carried(old)))
    // A password is not carried
    expect(JSON.stringify(carry)).not.toContain('secret')

    const fresh = open(html)
    const heard: string[] = []
    fresh.addEventListener('input', (e) => heard.push((e.target as Element).localName))
    fresh.addEventListener('change', () => heard.push('change'))
    putBack(fresh, carry)
    expect($<HTMLInputElement>(fresh, '#name').value).toBe('Ana')
    expect($<HTMLTextAreaElement>(fresh, 'textarea').value).toBe('a note')
    expect($<HTMLInputElement>(fresh, '#c').checked).toBe(true)
    expect($<HTMLSelectElement>(fresh, '#s').value).toBe('b')
    expect($<HTMLDetailsElement>(fresh, 'details').open).toBe(true)
    expect($<HTMLInputElement>(fresh, '#pw').value).toBe('')
    expect((fresh.querySelectorAll('li input')[1] as HTMLInputElement).value).toBe('second row')
    expect(fresh.activeElement).toBe($(fresh, 'textarea'))
    expect($<HTMLTextAreaElement>(fresh, 'textarea').selectionStart).toBe(2)
    // The page hears of what was typed, and nothing of what was ticked or chosen
    expect(heard.sort()).toEqual(['input', 'input', 'textarea'])
  })
  test('what has no place in the new document, or is no carry at all, is let go', () => {
    const fresh = open(page('<input id="x">'))
    putBack(fresh, {
      v: 1,
      scroll: [0, 0],
      scrolls: [['#gone', 1, 1]],
      fields: [
        ['#gone', 'value', 'x'],
        ['##bad', 'value', 'x'],
      ],
      open: [],
    })
    putBack(fresh, 'nonsense')
    putBack(fresh, null)
    expect($<HTMLInputElement>(fresh, '#x').value).toBe('')
  })
})
