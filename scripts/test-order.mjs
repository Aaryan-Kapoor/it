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
  'packages/cli/connector.test.ts': [623, 79],
  'packages/cli/backend.test.ts': [475, 103],
  'packages/cli/command.test.ts': [387, 69],
  'packages/cli/offline.test.ts': [351, 294],
  'web/src/callshield.test.ts': [325, 338],
  'packages/cli/serve.test.ts': [151, 262],
  'web/src/press.browser.test.ts': [75, 62],
  'convex/bulk.test.ts': [68, 1],
  'packages/cli/network.test.ts': [58, 1],
  'web/src/app.test.ts': [54, 51],
  'web/src/mount.test.ts': [53, 57],
  'packages/cli/t3.test.ts': [47, 39],
  'web/src/sitebar.test.ts': [45, 47],
  'packages/cli/held.test.ts': [44, 109],
  'packages/content/content.test.ts': [40, 71],
  'packages/cli/wake.test.ts': [39, 15],
  'packages/content/seat.test.ts': [38, 30],
  'packages/content/page.test.ts': [37, 40],
  'packages/cli/two-services.test.ts': [36, 1],
  'web/src/call.test.ts': [34, 35],
  'packages/cli/restore.test.ts': [34, 1],
  'packages/cli/door.test.ts': [31, 41],
  'packages/content/scrolled.test.ts': [30, 31],
  'addons/opencode/addon.test.ts': [28, 1],
  'packages/content/links.test.ts': [28, 21],
  'packages/content/rewritten.test.ts': [27, 26],
  'convex/backend.test.ts': [26, 18],
  'packages/cli/setup.test.ts': [24, 207],
  'packages/cli/windows.test.ts': [1, 32],
}
const SHORT = 4

/** About how many files run at a time: what runs alone at the end of a part counts for as many. */
const AT_ONCE = 3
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

/**
 * The same in `count` parts: each, the longest first, goes to the part that has the least so far.
 * What has a later `order` runs at the end of its part, all at once and with nothing beside it. So
 * it is kept together, for one part to wait for it and not each of them, and that part is given
 * less of the rest: the longest of them ends after about half as long again as its share.
 */
export function parts(runs, count, platform = process.platform) {
  const all = Array.from({ length: count }, (_, at) => ({ total: at === 0 ? AT_ONCE * (BESIDE[platform] ?? 0) : 0, runs: [] }))
  const give = (some, total) => {
    const least = all.reduce((a, b) => (b.total < a.total ? b : a))
    least.runs.push(...some)
    least.total += total
  }
  const ordered = longestFirst(runs, platform)
  for (const later of Map.groupBy(
    ordered.filter((run) => run.order > 0),
    (run) => run.order,
  ).values())
    give(later, AT_ONCE * 1.5 * later[0].seconds)
  for (const run of ordered) if (!(run.order > 0)) give([run], run.seconds)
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
