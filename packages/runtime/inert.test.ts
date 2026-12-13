// What a still copy makes of the tree the content service gives it (src/inert.ts): the page's
// elements, made in the copy's own document, with its kept state put where the page says, and
// nothing that runs however it was given.
import { describe, expect, test } from 'vitest'
import { build, type StillNode } from './src/inert'

const PAGE = 'http://localhost:4701/s/token/v/3/index.html'
const el = (t: string, a: [string, string][], c: StillNode[] = []): StillNode => ({ t, a, c })
const page = (...body: StillNode[]): StillNode => el('html', [], [el('head', []), el('body', [], body)])
const html = (made: ReturnType<typeof build>) => ('root' in made ? made.root.outerHTML : `refused: ${made.why}`)

describe('a still copy of a page', () => {
  test('puts the kept state where the page says, as It does with values that have come', () => {
    const made = build(
      page(
        el('h1', [['data-it-bind', 'title']], ['Waiting']),
        el('p', [['data-it-bind', 'missing']], ['As written']),
        el('pre', [['data-it-bind', 'list']]),
        el('input', [['data-it-bind', 'note']]),
        el('input', [
          ['type', 'checkbox'],
          ['data-it-bind', 'done'],
        ]),
        el('textarea', [['data-it-bind', 'long']]),
        el('select', [['data-it-bind', 'pick']], [el('option', [], ['a']), el('option', [['value', 'b']], ['B'])]),
        el('progress', [
          ['data-it-bind', 'nested.share'],
          ['max', '1'],
        ]),
        el('img', [['data-it-bind', 'photo']]),
        el('img', [['data-it-bind', 'away']]),
        el('p', [['data-it-show', 'busy']], ['Working']),
        el('p', [['data-it-show', '!busy']], ['Idle']),
      ),
      {
        title: 'Deploy',
        list: [1, 2],
        note: 'kept',
        done: true,
        long: 'many words',
        pick: 'b',
        nested: { share: 0.5 },
        photo: 'shot.png',
        away: 'https://elsewhere.example/x.png',
        busy: false,
      },
      PAGE,
    )
    const out = html(made)
    expect(out).toContain('<h1 data-it-bind="title">Deploy</h1>')
    expect(out).toContain('<p data-it-bind="missing">As written</p>')
    expect(out).toContain('<pre data-it-bind="list">[1,2]</pre>')
    expect(out).toContain('<input data-it-bind="note" value="kept">')
    expect(out).toContain('<input type="checkbox" data-it-bind="done" checked="">')
    expect(out).toContain('<textarea data-it-bind="long">many words</textarea>')
    expect(out).toContain('<option value="b" selected="">B</option>')
    expect(out).toContain('<progress data-it-bind="nested.share" max="1" value="0.5"></progress>')
    expect(out).toContain('<img data-it-bind="photo" src="http://localhost:4701/s/token/v/3/shot.png">')
    expect(out).toContain('<img data-it-bind="away">')
    expect(out).toContain('<p data-it-show="busy" style="display: none;">Working</p>')
    expect(out).toContain('<p data-it-show="!busy">Idle</p>')
  })

  test('makes nothing that runs, whatever it is given', () => {
    const made = build(
      page(
        el(
          'h1',
          [
            ['onclick', 'go()'],
            ['style', 'color: red'],
          ],
          ['Plan'],
        ),
        el('script', [], ['go()']),
        el('iframe', [['src', 'https://elsewhere.example/']]),
        el('a', [['href', 'javascript:go()']], ['x']),
        el('svg', [], [el('script', [], ['go()'])]),
      ),
      {},
      PAGE,
    )
    const out = html(made)
    expect(out).toContain('<h1 style="color: red">Plan</h1>')
    expect(out).toContain('<a>x</a>')
    for (const gone of ['onclick', '<script', '<iframe', 'javascript']) expect([gone, out.includes(gone)]).toEqual([gone, false])
  })

  test('keeps textless elements that inline styles or a stylesheet can paint', () => {
    const box = el('div', [])
    expect(html(build(page(el('div', [['style', 'height:800px;background:red']])), {}, PAGE))).toContain('<div')
    for (const sheet of [
      el('style', [], ['div { background: red }']),
      el('link', [
        ['rel', 'stylesheet'],
        ['href', 'page.css'],
      ]),
    ]) {
      const tree = el('html', [], [el('head', [], [sheet]), el('body', [], [box])])
      expect(html(build(tree, {}, PAGE))).toContain('<div')
    }
  })

  test('draws nothing of a page with nothing left in it to see', () => {
    expect(html(build(page('   '), {}, PAGE))).toBe('refused: empty')
    expect(html(build(page(el('p', [['data-it-bind', 't']])), {}, PAGE))).toBe('refused: empty')
    expect(html(build(page(el('p', [['data-it-bind', 't']])), { t: 'Ready' }, PAGE))).toContain('Ready')
    expect(html(build(el('div', [], ['x']), {}, PAGE))).toBe('refused: empty')
  })
})
