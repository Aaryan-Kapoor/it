// The check that a release holds the files CI built (.github/workflows/published.yml). Its step
// is run as it is written, by the shell a runner gives it, with stand-ins for GitHub's own
// command, which answers from a file, and for unzip, which copies a folder.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, test } from 'vitest'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const workflow = readFileSync(path.join(root, '.github', 'workflows', 'published.yml'), 'utf8')
const job = workflow.slice(workflow.indexOf('\n  built:\n'), workflow.indexOf('\n  install:\n'))
const script = job
  .slice(job.indexOf('        run: |\n') + '        run: |\n'.length)
  .split('\n')
  .map((line) => line.slice(10))
  .join('\n')

// It runs on Linux alone. The stand-in filters with jq, as the real one does by itself
const able = process.platform === 'linux' && spawnSync('jq', ['--version'], { stdio: 'ignore' }).status === 0
const temp = mkdtempSync(path.join(os.tmpdir(), 'it-published-'))
afterAll(() => rmSync(temp, { recursive: true, force: true }))

const files = { 'it-linux-x64': 'the program', 'latest.json': '{"version":"1.2.3"}' }
const others = { ...files, 'it-linux-x64': 'the program, built elsewhere' }
const own = (path, over = {}) => ({ id: 7, event: 'push', path: `.github/workflows/${path}.yml`, ...over })
const pull = { id: 8, event: 'pull_request', path: '.github/workflows/it.yml', conclusion: 'success' }
const note = (over = {}, from = 1) => ({ name: 'passed-t0', expired: false, workflow_run: { id: 8, repository_id: 1, head_repository_id: from }, ...over })

/** How the check ends and what it says, for a release of `files`: `runs` are the commit's own, `notes` those named for its tree, and `built` what each run keeps, or 'gone'. */
const checked = ({ runs = [], notes = [], passed = pull, built = {}, event = 'release', silent }) => {
  const at = 'repos/o/r'
  const answers = {
    [`${at}/commits/v1.2.3`]: { sha: 'c0' },
    [`${at}/git/commits/c0`]: { tree: { sha: 't0' } },
    [`${at}/releases/tags/v1.2.3`]: {
      assets: Object.entries(files).map(([name, text]) => ({ name, digest: `sha256:${createHash('sha256').update(text).digest('hex')}` })),
    },
    [`${at}/actions/runs?head_sha=c0&per_page=100`]: { workflow_runs: runs },
    [`${at}/actions/artifacts?name=passed-t0&per_page=100`]: { artifacts: notes },
    [`${at}/actions/runs/8`]: passed,
  }
  for (const id of [7, 8]) {
    answers[`${at}/actions/runs/${id}/artifacts?name=it-programs&per_page=100`] = {
      artifacts: built[id] ? [{ id: id * 10, expired: built[id] === 'gone' }] : [],
    }
    rmSync(path.join(temp, `kept-${id * 10}`), { recursive: true, force: true })
    mkdirSync(path.join(temp, `kept-${id * 10}`))
    if (built[id] && built[id] !== 'gone') for (const [name, text] of Object.entries(built[id])) writeFileSync(path.join(temp, `kept-${id * 10}`, name), text)
  }
  if (silent) delete answers[Object.keys(answers).find((asked) => asked.includes(silent))]
  writeFileSync(path.join(temp, 'answers.json'), JSON.stringify(answers))
  const stand = `gh() {
  shift; [ "$1" != --paginate ] || shift
  case "$1" in */zip) id=\${1%/zip}; echo "kept-\${id##*/}"; return ;; esac
  jq -e --arg at "$1" '.[$at] // empty' answers.json > answer.json || { echo "nothing is said of $1" >&2; return 1; }
  jq -r "$3" answer.json
}
unzip() { cp -R "$(cat "$2")" "$4"; }
`
  const ran = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', stand + script], {
    cwd: temp,
    encoding: 'utf8',
    env: { ...process.env, GITHUB_REPOSITORY: 'o/r', GITHUB_EVENT_NAME: event, TAG: 'v1.2.3' },
  })
  if (!silent) expect(ran.stderr).toBe('')
  return { ended: ran.status, last: ran.stdout.trim().split('\n').at(-1) }
}
const same = (run) => ({ ended: 0, last: `Each of them is the file that run ${run} built.` })
const WRONG = '::error::The files of v1.2.3 are not the ones CI built from its source.'
const AGAIN = 'programs built again by hand on the tag may differ from good files.'
const UNKNOWN = 'The files of v1.2.3 were not compared, which does not say that they are wrong.'

describe.skipIf(!able)('the files of a release', () => {
  test('are the ones a run of its own commit built, whichever workflow built them', () => {
    for (const name of ['it', 'master', 'platforms']) expect(checked({ runs: [own(name)], built: { 7: files } }), name).toEqual(same(7))
  })

  test('are the ones a pull request built that passed with the same tree, where the commit has no run that built any', () => {
    expect(checked({ notes: [note()], built: { 8: files } })).toEqual(same(8))
    expect(checked({ runs: [own('master')], notes: [note()], built: { 8: files } })).toEqual(same(8))
  })

  test('are refused where they are others, be it one file', () => {
    const { ended, last } = checked({ runs: [own('it')], notes: [note()], built: { 7: others, 8: others } })
    expect([ended, last.startsWith(WRONG), last.endsWith(AGAIN)]).toEqual([1, true, true])
    const { 'latest.json': _, ...fewer } = files
    expect(checked({ runs: [own('it')], built: { 7: fewer } }).last.startsWith(WRONG)).toBe(true)
  })

  test('are the ones the main workflow builds again when it is run by hand on the tag', () => {
    expect(checked({ runs: [own('master'), own('it', { id: 8, event: 'workflow_dispatch' })], built: { 7: 'gone', 8: files } })).toEqual(same(8))
  })

  test('are not held to what a fork built, nor a pull request that did not pass or whose note is missing or old, nor another workflow', () => {
    for (const given of [
      { notes: [] },
      { notes: [note({ expired: true })] },
      { notes: [note({ name: 'passed-t1' })] },
      { notes: [note({}, 2)] },
      { notes: [note()], passed: { ...pull, conclusion: 'failure' } },
      { notes: [note()], passed: { ...pull, path: '.github/workflows/try.yml' } },
      { runs: [own('it', { event: 'pull_request' })] },
      { runs: [own('try')] },
    ]) {
      const { ended, last } = checked({ ...given, built: { 7: files, 8: files } })
      expect([ended, last.startsWith(`::error::${UNKNOWN}`)], JSON.stringify(given)).toEqual([1, true])
    }
  })

  test('are not called wrong where GitHub fails to say which runs there are, or what one keeps', () => {
    for (const silent of ['artifacts?name=passed-t0', 'runs/8', 'runs/8/artifacts']) {
      const { ended, last } = checked({ runs: [own('platforms')], notes: [note()], built: { 7: others, 8: files }, silent })
      expect([ended !== 0, last.startsWith(WRONG)], silent).toEqual([true, false])
    }
  })

  test('are not called wrong where CI no longer keeps what it built', () => {
    const gone = { runs: [own('master')], notes: [note()], built: { 7: 'gone', 8: 'gone' } }
    const { ended, last } = checked(gone)
    expect([ended, last.startsWith(`::error::${UNKNOWN} CI has no programs built from its source: it no longer keeps them, or`), last.endsWith(AGAIN)]).toEqual(
      [1, true, true],
    )
    expect(checked({ ...gone, event: 'workflow_dispatch' })).toEqual({
      ended: 0,
      last: `::notice::${UNKNOWN} CI has no programs built from its source: it no longer keeps them, or has not built them yet.`,
    })
    // One that is gone does not stand in the way of one that is kept
    expect(checked({ ...gone, built: { 7: 'gone', 8: files } })).toEqual(same(8))
  })
})
