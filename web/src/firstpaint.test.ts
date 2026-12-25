// What the window shows before the site's script has come, which on a slow line is some seconds: the
// mark, written into the page itself, exactly as the site draws it while it waits for It.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { Mark } from './brand'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

test('the page itself has the mark the site draws, and the site takes its place', async () => {
  const page = new DOMParser().parseFromString(readFileSync(path.join(import.meta.dirname, '../index.html'), 'utf8'), 'text/html')
  const root = page.getElementById('root')!
  expect(root.innerHTML).toBe(
    // By its name `first.js` finds it, to say in it that a browser is too old for the site
    renderToStaticMarkup(
      createElement('main', { id: 'first', className: 'splash', role: 'status' }, createElement('span', { className: 'mark' }, createElement(Mark))),
    ),
  )
  document.body.append(document.adoptNode(root))
  await act(async () => createRoot(root).render(createElement('p', null, 'The site')))
  expect(root.innerHTML).toBe('<p>The site</p>')
})
