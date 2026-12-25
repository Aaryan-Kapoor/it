// The order the unit tests' files are run in, and how they are shared out where they are cut in
// parts: by how long each takes, the longest first. Vitest goes by the project's name, then by a
// file's size, and cuts by a hash of its name, so the longest file began late and ran on alone.
import path from 'node:path'
import { BaseSequencer } from 'vitest/node'

/**
 * The seconds of the files that take long on GitHub's runners: on Linux and macOS, and on Windows.
 * They need not be exact, and a file that is not here is run all the same, as a short one. A new
 * file that takes more than half a minute belongs here.
 */
const SECONDS = {
  'packages/cli/connector.test.ts': [620, 77],
  'packages/cli/backend.test.ts': [425, 70],
  'packages/cli/command.test.ts': [390, 70],
  'packages/cli/offline.test.ts': [300, 238],
  'web/src/callshield.test.ts': [285, 293],
  'packages/cli/serve.test.ts': [140, 198],
  'convex/bulk.test.ts': [72, 1],
  'packages/cli/network.test.ts': [58, 1],
  'web/src/mount.test.ts': [53, 54],
  'packages/cli/t3.test.ts': [46, 39],
  'packages/content/content.test.ts': [40, 68],
  'packages/cli/wake.test.ts': [38, 13],
  'packages/content/page.test.ts': [38, 44],
  'packages/cli/restore.test.ts': [35, 1],
  'packages/content/seat.test.ts': [33, 29],
  'packages/cli/door.test.ts': [27, 39],
  'packages/cli/setup.test.ts': [20, 229],
  'packages/cli/windows.test.ts': [1, 52],
}
const SHORT = 4

/**
 * The seconds of what the first part runs once vitest has ended, under Bun and in Python
 * (.github/workflows/it.yml). The first part is given that much less of the files, counted three
 * times over because about three files are run at a time.
 */
const BESIDE = { linux: 300, darwin: 60, win32: 60 }

export const seconds = (file, platform = process.platform) => SECONDS[file]?.[platform === 'win32' ? 1 : 0] ?? SHORT

/**
 * What is to be run, the longest first. Each is `{ file, project, order }`, and a file that several
 * projects run between them is there once for each, with its share of the file's time. A later
 * `order` is begun only when the one before it has ended, so it stays later. What takes as long
 * goes by name, so that every part finds the same order.
 */
export function longestFirst(runs, platform) {
  const times = Map.groupBy(runs, (run) => run.file)
  return runs
    .map((run) => ({ ...run, seconds: seconds(run.file, platform) / times.get(run.file).length, name: `${run.file} ${run.project}` }))
    .sort((a, b) => a.order - b.order || b.seconds - a.seconds || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

/** The same in `count` parts: each, the longest first, goes to the part that has the least so far. */
export function parts(runs, count, platform = process.platform) {
  const all = Array.from({ length: count }, (_, at) => ({ total: at === 0 ? 3 * (BESIDE[platform] ?? 0) : 0, runs: [] }))
  for (const run of longestFirst(runs, platform)) {
    const least = all.reduce((a, b) => (b.total < a.total ? b : a))
    least.runs.push(run)
    least.total += run.seconds
  }
  return all.map((part) => part.runs)
}

export class ByTime extends BaseSequencer {
  #runs = (specs) =>
    specs.map((spec) => ({
      spec,
      file: path.relative(this.ctx.config.root, spec.moduleId).replaceAll('\\', '/'),
      project: spec.project.name,
      order: spec.project.config.sequence.groupOrder,
    }))

  async shard(specs) {
    const { index, count } = this.ctx.config.shard
    return parts(this.#runs(specs), count)[index - 1].map((run) => run.spec)
  }

  async sort(specs) {
    return longestFirst(this.#runs(specs)).map((run) => run.spec)
  }
}
