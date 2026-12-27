// The order the unit tests' files are run in, and how they are shared out where they are cut in
// parts: by how long each takes, the longest first. Vitest goes by the project's name, then by a
// file's size, and cuts by a hash of its name, so the longest file began late and ran on alone.
import { statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BaseSequencer } from 'vitest/node'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

/**
 * The seconds of the files that take long on GitHub's runners: on Linux, on macOS and on Windows.
 * They need not be exact. A file that is not here is counted by its size, and a run on GitHub
 * warns of each that takes far from what it is counted as (see `Aged`).
 */
export const SECONDS = {
  'packages/cli/connector.test.ts': [607, 637, 93],
  'packages/cli/offline.test.ts': [292, 411, 269],
  'packages/cli/backend.test.ts': [382, 361, 112],
  'web/src/callshield.test.ts': [311, 371, 336],
  'packages/cli/command.test.ts': [293, 350, 56],
  'packages/cli/serve.test.ts': [179, 153, 212],
  'packages/cli/setup.test.ts': [41, 26, 138],
  'web/src/press.browser.test.ts': [49, 118, 55],
  'packages/it/tests/content.test.ts': [65, 104, 109],
  'convex/bulk.test.ts': [53, 92, 1],
  'packages/cli/network.test.ts': [72, 61, 1],
  'web/src/app.test.ts': [47, 59, 50],
  'web/src/mount.test.ts': [51, 57, 58],
  'packages/it/tests/page.test.ts': [29, 54, 55],
  'packages/cli/door.test.ts': [23, 48, 48],
  'packages/cli/wait.test.ts': [48, 48, 28],
  'packages/cli/t3.test.ts': [45, 47, 39],
  'web/src/sitebar.test.ts': [44, 45, 43],
  'packages/it/tests/seat.test.ts': [32, 45, 30],
  'packages/cli/functions-load.test.ts': [15, 19, 43],
  'web/src/call.test.ts': [34, 35, 39],
  'web/src/mounts.test.ts': [16, 35, 18],
  'packages/it/tests/links.test.ts': [14, 33, 19],
  'packages/cli/restore.test.ts': [33, 26, 1],
  'packages/cli/tour/parts/board.test.ts': [22, 25, 23],
  'packages/it/tests/fullscreen.test.ts': [14, 24, 16],
  'packages/it/tests/still.test.ts': [13, 17, 23],
  'packages/cli/wake.test.ts': [15, 19, 1],
  'convex/backend.test.ts': [17, 17, 17],
  'packages/cli/keep.test.ts': [7, 9, 14],
  'packages/runtime/runtime.test.ts': [4, 5, 4],
  'convex/workspaces.test.ts': [2, 3, 1],
}

/** About how many files run at a time. */
const AT_ONCE = 3
/**
 * The seconds of what the first part runs once vitest has ended, under Bun (.github/workflows/it.yml).
 * The first part is given that much less of the files. On Linux a job of its own runs it.
 */
const BESIDE = { linux: 0, darwin: 50, win32: 50 }

/** About what a file takes that nobody has timed: most take a tenth of a second for each kilobyte, and the long ones more. */
function bySize(file) {
  try {
    return Math.max(1, (0.15 * statSync(path.join(root, file)).size) / 1024)
  } catch {
    return 4
  }
}
/**
 * What does not go into a part with what. These three work a real backend program and its database.
 * Beside the other two on a Mac, the largest changes that bulk.test.ts makes were not answered in
 * time, and it took more than twice as long as it does beside anything else.
 */
export const APART = { 'convex/bulk.test.ts': ['packages/cli/backend.test.ts', 'packages/cli/serve.test.ts'] }

export const seconds = (file, platform = process.platform) => SECONDS[file]?.[platform === 'win32' ? 2 : platform === 'darwin' ? 1 : 0] ?? bySize(file)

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
 * The same in `count` parts: each, the longest first, goes where it would begin soonest, counting
 * what comes after a part's files as well, with `AT_ONCE` of them run at a time. What has a later
 * `order` runs at the end of its part, all at once and with nothing beside it. So it is kept
 * together, for one part to wait for it and not each of them. The longest of them ends after about
 * half as long again as its share.
 */
export function parts(runs, count, platform = process.platform) {
  // Until when each of the files run at a time keeps its part busy, and what comes after them all
  const all = Array.from({ length: count }, (_, at) => ({ busy: Array(AT_ONCE).fill(0), after: at === 0 ? (BESIDE[platform] ?? 0) : 0, runs: [] }))
  const soonest = (when, some = all) => some.reduce((a, b) => (when(b) < when(a) ? b : a))
  const ordered = longestFirst(runs, platform)
  const later = Map.groupBy(
    ordered.filter((run) => run.order > 0),
    (run) => run.order,
  )
  for (const some of later.values()) {
    const part = soonest((one) => one.after)
    part.runs.push(...some)
    part.after += 1.5 * some[0].seconds
  }
  for (const run of ordered.filter((run) => !(run.order > 0))) {
    // Not where one is that it is to be apart from, and not into the last part that is left for one that is to be apart from it. Where that leaves none, it goes where it would go anyway
    const has = (one, files) => one.runs.some(({ file }) => files.includes(file))
    const free = all.filter(
      (one) =>
        !has(one, APART[run.file] ?? []) &&
        Object.entries(APART).every(
          ([file, others]) => !others.includes(run.file) || (!has(one, [file]) && all.some((other) => other !== one && !has(other, others))),
        ),
    )
    const part = soonest((one) => Math.min(...one.busy) + one.after, free.length ? free : all)
    part.runs.push(run)
    part.busy[part.busy.indexOf(Math.min(...part.busy))] += run.seconds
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

/** The files that took more than a minute more or less than they are counted as, and half as long again or two thirds of it, in words. */
export const aged = (took, platform) =>
  Object.entries(took)
    .map(([file, took]) => ({ file, took: Math.round(took), counted: Math.round(seconds(file, platform)) }))
    .filter(({ took, counted }) => Math.abs(took - counted) > 60 && Math.max(took, counted) > 1.5 * Math.min(took, counted))
    .map(
      ({ file, took, counted }) =>
        `${file} took ${took} seconds and is counted as ${counted}. Give it its time in scripts/test-order.mjs, so that the jobs stay even.`,
    )

/** Says, on the page of a run on GitHub, which files' times have grown old. It fails nothing. */
export class Aged {
  onTestRunEnd(modules) {
    const took = {}
    for (const one of modules) {
      const file = path.relative(root, one.moduleId).replaceAll('\\', '/')
      // A file that several projects run between them took what it took in all of them
      took[file] = (took[file] ?? 0) + one.diagnostic().duration / 1000
    }
    for (const line of aged(took)) console.log(`::warning file=scripts/test-order.mjs::${line}`)
  }
}
