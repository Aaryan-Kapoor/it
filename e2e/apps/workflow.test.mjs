// What the workflows that run a real agent app (.github/workflows/app-*.yml) have in common, read as text.
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'

const folder = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '.github', 'workflows')
const onWindows = readdirSync(folder)
  .filter((name) => /^app-.*\.yml$/.test(name))
  .map((name) => ({ name, text: readFileSync(path.join(folder, name), 'utf8') }))
  .filter(({ text }) => /^\s*(?:- )?os: windows-latest$/m.test(text))

// Git's bash hands on to whatever it starts there that Ctrl-C is switched off. It's database stops on
// nothing else, and would be ended by force some seconds after it was asked, in each of these runs
describe('the runs of the real agent apps on Windows', () => {
  const HEARS = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File e2e/hears-ctrl-c.ps1 '

  test('are those of Claude Code, Codex, OpenCode and Pi, at the least', () => {
    expect(onWindows.map(({ name }) => name)).toEqual(expect.arrayContaining(['app-claude-code.yml', 'app-codex.yml', 'app-opencode.yml', 'app-pi.yml']))
  })

  test.each(onWindows)('$name starts the app’s script so that what it starts hears Ctrl-C', ({ text }) => {
    const steps = text.split(/^ {6}- /m).filter((step) => /\bnode e2e\/apps\//.test(step) && !/^ {8}if: .*runner\.os != 'Windows'/m.test(step))
    expect(steps.length).toBeGreaterThan(0)
    for (const step of steps) {
      // A step that Windows alone runs names it outright, and any other only for Windows
      const alone = /^ {8}if: .*runner\.os == 'Windows'/m.test(step)
      const before = alone ? HEARS : `\${{ runner.os == 'Windows' && '${HEARS}' || '' }}`
      for (const line of step.split('\n').filter((l) => /\bnode e2e\/apps\//.test(l)))
        expect(line.replace(/^\s*(?:run: )?/, '')).toMatch(startsWith(`${before}node e2e/apps/`))
    }
  })
})

/** What begins with those very words. */
const startsWith = (words) => new RegExp(`^${words.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`)
