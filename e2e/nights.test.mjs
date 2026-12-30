// The step of .github/workflows/nights.yml that opens and closes issues, run as it is written, with
// a stand-in for `gh` that answers from files and notes what it is asked to write.
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'

const workflow = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.github', 'workflows', 'nights.yml'), 'utf8')
const script = workflow.split('        run: |\n')[1].replace(/^ {10}/gm, '')
const can = process.platform !== 'win32' && spawnSync('bash', ['-c', 'jq --version']).status === 0

test.skipIf(!can)(
  'a job that fails two nights running opens one issue, and a night that passes closes it',
  () => {
    const temp = mkdtempSync(path.join(os.tmpdir(), 'it-nights-test-'))
    try {
      // For each workflow, what failed the night before last and last night
      const nights = {
        Twice: [
          ['Tests', 'It is ready to merge'],
          ['Audit', 'Tests', 'It is ready to merge'],
        ],
        Chance: [
          ['Tests', 'It is ready to merge'],
          ['Audit', 'It is ready to merge'],
        ],
        Told: [['Tests'], ['Tests']],
        Mended: [['Tests'], []],
        Fine: [[], []],
      }
      const runs = []
      const answer = (name, what) => writeFileSync(path.join(temp, name), JSON.stringify(what))
      for (const [name, both] of Object.entries(nights))
        for (const [night, failed] of both.entries()) {
          const id = 100 + runs.length
          runs.unshift({ id, name, created_at: `2026-01-0${night + 1}T04:00:00Z`, conclusion: failed.length ? 'failure' : 'success' })
          answer(`jobs-${id}`, { jobs: [{ name: 'Lint', conclusion: 'success' }, ...failed.map((job) => ({ name: job, conclusion: 'failure' }))] })
        }
      answer('runs', { workflow_runs: runs })
      answer('issues', [
        { number: 7, title: 'Told fails at night' },
        { number: 8, title: 'Mended fails at night' },
      ])
      mkdirSync(path.join(temp, 'bin'))
      const gh = `#!/bin/sh
case "$*" in
  *" -f "*) echo "$*" >> "$RUNNER_TEMP/written" ;;
  *"/jobs?"*) id="\${2#*/runs/}"; cat "$RUNNER_TEMP/jobs-\${id%%/*}" ;;
  *"/actions/runs?"*) cat "$RUNNER_TEMP/runs" ;;
  *"/issues?"*) cat "$RUNNER_TEMP/issues" ;;
  *) exit 1 ;;
esac
`
      writeFileSync(path.join(temp, 'bin', 'gh'), gh)
      chmodSync(path.join(temp, 'bin', 'gh'), 0o755)
      const env = { ...process.env, PATH: `${path.join(temp, 'bin')}${path.delimiter}${process.env.PATH}`, RUNNER_TEMP: temp, REPO: 'a/b' }
      const ran = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', script], { env, encoding: 'utf8' })
      expect(ran.status, ran.stderr).toBe(0)
      const written = existsSync(path.join(temp, 'written')) ? readFileSync(path.join(temp, 'written'), 'utf8') : ''
      expect(written.match(/^api .*/gm)).toEqual([
        'api repos/a/b/issues/8/comments -f body=It passed in the last nightly run: https://github.com/a/b/actions/runs/107',
        'api -X PATCH repos/a/b/issues/8 -f state=closed',
        'api repos/a/b/issues -f title=Twice fails at night -f body=These jobs failed in both of the last two nightly runs:',
      ])
      expect(written.match(/^- .*/gm)).toEqual(['- Tests'])
    } finally {
      rmSync(temp, { recursive: true, force: true })
    }
  },
  60_000,
)
