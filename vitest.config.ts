import { configDefaults, defineConfig } from 'vitest/config'
import { Aged, ByTime } from './scripts/test-order.mjs'

// The longest file starts connectors and then mostly waits for them: on its own it uses a tenth of
// one processor. So it is run in parts, every part a project that runs the same file and takes the
// tests that are its own (packages/cli/test-parts.ts), and more of the parts run at a time than the
// machine has processors. They run after the other files, which do compute and are run by as many
// programs as the machine has processors for. Not every file that waits can be cut like this: the
// tests in backend.test.ts look at every program on the machine, and would see each other's.
const IN_PARTS = { 'packages/cli/connector.test.ts': 6 }
const PARTS_AT_A_TIME = 6
// What a run is told of how many files to run at a time is about those others. Vitest would hold
// every project to it, whatever the project says for itself, so it is taken from the environment.
const { VITEST_MAX_WORKERS: told } = process.env
delete process.env.VITEST_MAX_WORKERS

// On Windows one group of tests is left out here, because of what the tests stand on and not
// because of what they test. Each add-on's tests start a stand-in connector that listens at a
// socket in a folder, which is how an add-on reaches the connector on Linux and macOS, and
// nothing can listen at such a path on Windows. The add-ons' other way to the connector, a
// port, which is the way Windows uses, is tested with them on Linux and macOS. Of the rest, a
// test or a group of tests that cannot run on Windows says so itself.
const windows = process.platform === 'win32'

// Under Node 22 a WebSocket that is refused never says that it has closed, and the tests that
// wait for that fail. It is said first, so that nobody looks for the cause in their own change.
if (Number.parseInt(process.versions.node, 10) < 24)
  console.warn(
    `This is Node ${process.versions.node}. The tests are for Node 24, as CI runs them, and some of direct.test.ts and door.test.ts fail under an older one.`,
  )

// Where this machine keeps its settings is nothing to any test: each test that looks at such a
// place makes a person's folder of its own and looks there. Left as the machine has it, a test
// of the service's definition would look in the folder of whoever runs the tests, and could
// write there. The tests are started without it, and one that is about it sets its own.
delete process.env.XDG_CONFIG_HOME
// Nor is the T3 Code of whoever runs the tests: a connector that a test starts would ask it for
// a session and read its threads. Every test is started with a folder for it that holds
// nothing, and one that is about T3 Code names its own.
process.env.T3CODE_HOME = '/nonexistent/no-t3-code-for-tests'

// Some of the tests start programs, some of them many, and a runner that several files share is
// slower than the machine a test was written on. A test that says nothing of its own is given
// this long, and one that needs longer says so itself.
const testTimeout = 30_000

export default defineConfig({
  test: {
    sequence: { sequencer: ByTime },
    ...(process.env.GITHUB_ACTIONS ? { reporters: ['default', 'github-actions', new Aged()] } : {}),
    projects: [
      { test: { name: 'backend', include: ['convex/**/*.test.ts'], environment: 'edge-runtime', testTimeout, server: { deps: { inline: ['convex-test'] } } } },
      { test: { name: 'dom', include: ['web/**/*.test.ts', 'packages/runtime/**/*.test.ts'], environment: 'jsdom', testTimeout } },
      {
        test: {
          name: 'node',
          include: [
            'packages/cli/**/*.test.ts',
            'packages/content/**/*.test.ts',
            'addons/**/*.test.ts',
            'e2e/**/*.test.mjs',
            ...Object.keys(IN_PARTS).map((file) => `!${file}`),
          ],
          exclude: windows ? [...configDefaults.exclude, 'addons/*/addon.test.ts'] : configDefaults.exclude,
          environment: 'node',
          testTimeout,
          // No test reports usage to the real address, whatever it runs, and none draws pictures of
          // pages in a browser of the machine's but a test that is about that
          env: { IT_TELEMETRY_URL: 'http://127.0.0.1:9/usage', IT_OFFLINE_PICTURES: '0' },
        },
      },
      ...Object.entries(IN_PARTS).flatMap(([file, of]) =>
        Array.from({ length: of }, (_, i) => ({
          test: {
            name: `part ${i + 1} of ${of}`,
            include: [file],
            environment: 'node',
            testTimeout,
            // As the command's other tests are given, above, and which part this is
            env: { IT_TELEMETRY_URL: 'http://127.0.0.1:9/usage', IT_OFFLINE_PICTURES: '0', IT_TEST_PART: `${i + 1}/${of}` },
            maxWorkers: PARTS_AT_A_TIME,
            sequence: { groupOrder: 1 },
            // A part may have none of the tests of a small group in the file
            passWithNoTests: true,
          },
        })),
      ),
    ],
    ...(told ? { maxWorkers: Number(told) } : {}),
  },
})
