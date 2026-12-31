// The workflow a push to master runs (.github/workflows/master.yml): when it may leave the main
// workflow out. Its one step is run as it is written, by the shell a runner gives it, with a
// stand-in for GitHub's own command that answers from a file.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, test } from 'vitest'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (name) => readFileSync(path.join(root, '.github', 'workflows', name), 'utf8')
const master = read('master.yml')
const main = read('it.yml')
const script = master
  .slice(master.indexOf('        run: |\n') + '        run: |\n'.length, master.indexOf('\n  it:\n'))
  .split('\n')
  .map((line) => line.slice(10))
  .join('\n')

// The stand-in filters with jq, as the real one does by itself
const able = spawnSync('bash', ['-c', 'jq --version'], { stdio: 'ignore' }).status === 0
const temp = mkdtempSync(path.join(os.tmpdir(), 'it-master-'))
afterAll(() => rmSync(temp, { recursive: true, force: true }))

const TREE = 'a'.repeat(40)
const note = (over = {}) => ({ name: `passed-${TREE}`, expired: false, workflow_run: { id: 7, repository_id: 1, head_repository_id: 1 }, ...over })
const passed = { path: '.github/workflows/it.yml', event: 'pull_request', conclusion: 'success', html_url: 'https://example.test/7' }

/** What the step says it found, given what GitHub answers. An answer that is missing is one GitHub fails to give. */
const found = ({ artifacts, run }) => {
  const answers = {
    'repos/o/r/git/commits/c0': { tree: { sha: TREE } },
    [`repos/o/r/actions/artifacts?name=passed-${TREE}`]: artifacts && { artifacts },
    'repos/o/r/actions/runs/7': run,
  }
  writeFileSync(path.join(temp, 'answers.json'), JSON.stringify(answers))
  writeFileSync(path.join(temp, 'output'), '')
  const gh = `gh() { jq -e --arg at "$2" '.[$at] // empty' answers.json > answer.json || return 1; jq -r "$4" answer.json; }\n`
  const ran = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', gh + script], {
    cwd: temp,
    encoding: 'utf8',
    env: { ...process.env, GITHUB_REPOSITORY: 'o/r', GITHUB_SHA: 'c0', GITHUB_OUTPUT: 'output', GITHUB_STEP_SUMMARY: 'summary' },
  })
  return { ended: ran.status, output: readFileSync(path.join(temp, 'output'), 'utf8').trim() }
}

describe('a push to master', () => {
  test.skipIf(!able)('is not tested again where a pull request passed with the very same files', () => {
    expect(found({ artifacts: [note()], run: passed })).toEqual({ ended: 0, output: 'run=https://example.test/7' })
  })

  test.skipIf(!able)('is tested as a whole where none did, or where that cannot be told', () => {
    const nothing = { ended: 0, output: '' }
    expect(found({ artifacts: [], run: passed })).toEqual(nothing)
    expect(found({ artifacts: [note({ expired: true })], run: passed })).toEqual(nothing)
    expect(found({ artifacts: [note({ name: `passed-${'b'.repeat(40)}` })], run: passed })).toEqual(nothing)
    expect(found({ artifacts: [note({ workflow_run: { id: 7, repository_id: 1, head_repository_id: 2 } })], run: passed })).toEqual(nothing)
    for (const over of [{ conclusion: 'failure' }, { conclusion: null }, { event: 'workflow_dispatch' }, { path: '.github/workflows/try.yml' }])
      expect(found({ artifacts: [note()], run: { ...passed, ...over } }), JSON.stringify(over)).toEqual(nothing)
    expect(found({ run: passed }).output).toBe('')
    expect(found({ artifacts: [note()] }).output).toBe('')
  })

  test('waits for the run that is going, and gives its place to a newer push: the group is one for all of master, and ends nothing', () => {
    expect(master).toMatch(/^concurrency:\n {2}group: \$\{\{ github\.workflow \}\}\n {2}cancel-in-progress: false$/m)
    // The main workflow, called by it, is told the caller's name. Were its group the same, GitHub would end both
    const group = /^concurrency:\n {2}group: (.+)$/m
    expect(group.exec(main)[1]).toMatch(/github\.sha/)
    expect(group.exec(main)[1]).not.toBe(group.exec(master)[1])
  })

  test('runs the main workflow whenever no run was found, and only a gate that passed leaves a note', () => {
    expect(master).toMatch(/^on:\n {2}push:\n {4}branches: \[master\]$/m)
    expect(master).toMatch(/^ {4}if: \$\{\{ !cancelled\(\) && needs\.passed\.outputs\.run == '' \}\}\n {4}uses: \.\/\.github\/workflows\/it\.yml$/m)
    expect(main).toMatch(/^ {2}workflow_call:$/m)
    // The messages of the commits are no part of the files, and are read where the main workflow is left out
    expect(master.slice(master.indexOf('\n  message:\n'))).toMatch(
      / {4}if: needs\.passed\.outputs\.run != ''\n[\s\S]* {10}fetch-depth: 0\n {6}- run: npm run check:history$/m,
    )
    const gate = main.slice(main.indexOf('\n  ok:\n'))
    expect(gate.indexOf('- name: Say which files passed')).toBeGreaterThan(gate.indexOf('- name: Every blocking job passed'))
    // Neither step says `always()`, so neither is run once the step that decides has failed
    expect(gate).toContain("        if: github.event_name == 'pull_request'\n")
    expect(gate).toContain("        if: steps.files.outputs.tree != ''\n")
    expect(gate).toMatch(/^ {10}name: passed-\$\{\{ steps\.files\.outputs\.tree \}\}$/m)
  })
})
