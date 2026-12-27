// What a still copy is given of a page (src/still.ts): read here, by a parser that fetches
// nothing, with everything that could run, load from elsewhere or lead anywhere taken out, and
// nothing at all of a page whose look its scripts make.
import { describe, expect, test } from 'vitest'
import type { StillNode } from '../../runtime/src/inert'
import { prepareStill, STILL_MOST } from '../../runtime/src/prepare'

/** The tree as markup, to read what is in it. */
const markup = (n: StillNode): string =>
  typeof n === 'string' ? n : `<${n.t}${n.n ? ` ns="${n.n}"` : ''}${n.a.map(([k, v]) => ` ${k}="${v}"`).join('')}>${n.c.map(markup).join('')}</${n.t}>`
const out = (html: string) => {
  const made = prepareStill(html)
  return 'tree' in made ? markup(made.tree) : `refused: ${made.why}`
}

describe('what a still copy is given of a page', () => {
  test('keeps what a page looks like, and takes out everything that runs, loads from elsewhere or leads anywhere', () => {
    const got = out(`<!doctype html><html lang="en" class="dark"><head>
        <meta http-equiv="refresh" content="0; url=https://elsewhere.example/">
        <base href="https://elsewhere.example/">
        <link rel="stylesheet" href="style.css"><link rel="stylesheet" href="https://elsewhere.example/a.css"><link rel="stylesheet" href="//elsewhere.example/b.css">
        <link rel="preload" href="font.woff2"><link rel="dns-prefetch" href="//elsewhere.example">
        <style>h1 { color: green }</style><title>Plan</title>
      </head><body onclick="go()" style="margin: 0">
        <h1 onclick="go()" style="font-size: 40px">Plan</h1>
        <a href="https://elsewhere.example/" ping="https://elsewhere.example/p">a link</a>
        <img src="pics/one.png" srcset="https://elsewhere.example/big.png 2x"><img src="https://elsewhere.example/two.png"><img src="../2/old.png"><img src="/s/other/v/1/x.png"><img src="data:image/png;base64,AA==">
        <form action="https://elsewhere.example/"><button formaction="https://elsewhere.example/">Go</button><input autofocus></form>
        <svg><use href="#mark"/><use xlink:href="https://elsewhere.example/s.svg#x"/><image href="pics/two.png"/><a href="https://elsewhere.example/">svg link</a></svg>
        <noscript><img src="https://elsewhere.example/n.png"></noscript><template><img src="https://elsewhere.example/t.png"></template>
        <!-- a comment -->
      </body></html>`)
    expect(got).toContain('<html lang="en" class="dark">')
    expect(got).toContain('<body style="margin: 0">')
    expect(got).toContain('<h1 style="font-size: 40px">Plan</h1>')
    expect(got).toContain('<style>h1 { color: green }</style>')
    expect(got).toContain('<link rel="stylesheet" href="style.css">')
    expect(got).toContain('<img src="pics/one.png">')
    expect(got).toContain('<img src="data:image/png;base64,AA==">')
    expect(got).toContain('<a href="#">a link</a>')
    expect(got).toContain('<use ns="s" href="#mark">')
    expect(got).toContain('<image ns="s" href="pics/two.png">')
    for (const gone of [
      'elsewhere',
      'onload',
      'onclick',
      '<meta',
      '<base',
      '<title',
      'preload',
      'dns-prefetch',
      'autofocus',
      'action',
      'old.png',
      '/s/other',
      '<noscript',
      '<template',
      'comment',
    ])
      expect([gone, got.includes(gone)]).toEqual([gone, false])
  })

  test('gives nothing of a page whose look its scripts make', () => {
    expect(out('<div id="app"></div><script src="app.js"></script>')).toBe('refused: scripted')
    expect(out('<h1>Report</h1><script>draw()</script>')).toBe('refused: scripted')
    expect(out('<h1 data-it-bind="t">x</h1><canvas></canvas>')).toBe('refused: active')
    expect(out('<h1>Film</h1><video src="a.mp4"></video>')).toBe('refused: active')
    expect(out('<h1>Map</h1><iframe src="https://elsewhere.example/"></iframe>')).toBe('refused: active')
    expect(out('<h1>Doc</h1><embed src="a.pdf">')).toBe('refused: active')
    expect(out('<my-board></my-board><p>hi</p>')).toBe('refused: custom')
    // An SVG element whose name has a hyphen is SVG's own, and no custom element
    expect(out('<svg><font-face></font-face></svg><p>hi</p>')).not.toContain('refused')
  })

  test('gives nothing of a page whose scripts may change what it shows, though it has places for its state', () => {
    // As an agent writes a dashboard: a line bound to the state, over what its script fills in
    expect(
      out('<h1>Signups</h1><p>Updated <span data-it-bind="updated"></span></p><div id="app">Loading…</div><script>It.onState((s) => draw(s))</script>'),
    ).toBe('refused: scripted')
    expect(out('<p data-it-show="ready">Ready</p><script type="module" src="app.js"></script>')).toBe('refused: scripted')
    expect(out('<p data-it-bind="t">x</p><script type="text/JavaScript; charset=utf-8">draw()</script>')).toBe('refused: scripted')
    expect(out('<body onload="draw()"><p data-it-bind="t">x</p></body>')).toBe('refused: scripted')
    // A block of data runs nothing, and a script that waits for a click changes nothing before it
    const still = out(
      '<p data-it-bind="status">x</p><button onclick="It.action(\'go\')">Go</button><script type="application/json">{"a":1}</script><script type="importmap-x">{}</script>',
    )
    expect(still).toContain('<p data-it-bind="status">x</p>')
    expect(still).toContain('<button>Go</button>')
    expect(still).not.toContain('<script')
  })

  test('gives nothing of a page larger than is drawn', () => {
    expect(out('x'.repeat(STILL_MOST.bytes + 1))).toBe('refused: large')
    expect(out('<b></b>'.repeat(STILL_MOST.elements + 1))).toBe('refused: large')
    expect(out(`${'<div>'.repeat(STILL_MOST.depth + 5)}deep`)).toBe('refused: large')
  })
})
