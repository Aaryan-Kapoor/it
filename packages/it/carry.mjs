// Writes src/carried.rs: what the TypeScript of It says of itself in words or numbers that this
// program has to say too, read out of its own source so that the two never differ.
//   node carry.mjs <the repository>            writes it
//   node carry.mjs <the repository> --check    ends with 1 where it is not what would be written
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const top = path.resolve(process.argv[2] ?? path.join(here, '../..'))
const from = createRequire(path.join(top, 'package.json'))
// Nothing of a real folder is looked at as these are loaded
process.env.IT_HOME = path.join(here, 'nowhere')

// The source is put together as the program is, since Node does not find a file named without its ending
const kept = mkdtempSync(path.join(top, 'node_modules/.carry-'))
let source
try {
  const outfile = path.join(kept, 'source.mjs')
  await from('esbuild').build({
    stdin: {
      contents: [
        `export * as protocol from '@it/protocol'`,
        ...['carried.generated', 'addons.generated', 'help', 'lib', 'args', 'codex-settings', 'service', 'setup'].map(
          (name) => `export * as ${name.replace(/\W(.)/g, (_, c) => c.toUpperCase())} from './${name}'`,
        ),
      ].join('\n'),
      resolveDir: path.join(top, 'packages/cli/src'),
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    outfile,
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
    loader: { '.md': 'text', '.txt': 'text' },
    logLevel: 'error',
  })
  source = await import(pathToFileURL(outfile).href)
} finally {
  rmSync(kept, { recursive: true, force: true })
}
const { protocol, lib, args, service, setup } = source
const { BUILDS, LICENSE } = source.carriedGenerated
const { LIMITS, PICTURE, PORTS, TAKES, UPLOAD } = protocol
const convex = JSON.parse(readFileSync(path.join(top, 'node_modules/convex/package.json'), 'utf8')).version

/** A list or a number that its file keeps to itself is read from the text of the file. */
const listed = (name) => {
  const found = new RegExp(`^const ${name} = \\[([^\\]]*)\\] as const`, 'm').exec(readFileSync(path.join(top, 'packages/cli/src/usage.ts'), 'utf8'))
  if (!found) throw new Error(`${name} is not in usage.ts any more`)
  return [...found[1].matchAll(/'([^']+)'/g)].map((m) => m[1])
}
// The first port a browser refuses to open is found by asking of each
const refused = Array.from({ length: 65536 }, (_, port) => port).filter((port) => lib.browsersRefuse(port) === port)
// What an agent that It starts is told whatever it was started with, which stands between what is told of this start alone
const started = protocol.describeStart({ prompt: '', workspace: '', folder: '', app: '' }).split('\n').slice(1, 5).join('\n')

const text = (v) => {
  if (typeof v !== 'string') throw new Error('that text is not in the source any more')
  return JSON.stringify(v).replace(/\\u([0-9a-f]{4})/g, '\\u{$1}')
}
const kinds = {
  text: ['&str', text],
  texts: [(v) => `[&str; ${v.length}]`, (v) => `[${v.map(text).join(', ')}]`],
  number: [
    (_, type) => type,
    (v) => {
      if (!Number.isSafeInteger(v)) throw new Error('that is no whole number')
      return String(v)
    },
  ],
}
const lines = []
const put = (kind, values, type) => {
  for (const [name, value] of Object.entries(values)) {
    if (value === undefined) throw new Error(`${name} is not in the source any more`)
    const [is, said] = kinds[kind]
    lines.push(`pub const ${name}: ${typeof is === 'string' ? is : is(value, type)} = ${said(value)};`)
  }
}
put('text', {
  VERSION: lib.VERSION,
  CODEX_BUILD: BUILDS.codex,
  CONVEX_CLIENT: `npm-${convex}`,
  LICENSE_SHA256: createHash('sha256').update(LICENSE).digest('hex'),
  MARK: protocol.MARK,
  BEHIND_MARK: protocol.behindMark(['']),
  HELP: source.help.HELP,
  HELP_ATTENTION: source.addonsGenerated.MORE.attention,
  WHEN: protocol.WHEN,
  STARTED: started,
  TOUR_START: `${protocol.TOUR.prefix}${protocol.TOUR.start}`,
  SANDBOX: protocol.SANDBOX,
  STILL_SANDBOX: protocol.STILL_SANDBOX,
  STILL_POLICY: protocol.STILL_POLICY,
  CALL_FILE: protocol.ATTENTION.file,
  FOR_TICKET: protocol.AUDIENCE.ticket,
  FOR_UPLOAD: protocol.AUDIENCE.upload,
  FOR_CONTROL: protocol.AUDIENCE.control,
  FOR_DOWNLOAD: protocol.AUDIENCE.download,
  NOT_SET_UP: lib.NOT_SET_UP,
  CODEX_ESCALATE: lib.CODEX_ESCALATE,
  CODEX_SHUT_SAID: source.codexSettings.CODEX_SHUT_SAID,
  WINDOWS_TASK: service.windowsTask(),
  TAKES_ATTENTION: TAKES.attention,
  TAKES_CONVERSATIONS: TAKES.conversationsWaiting,
  TAKES_NOTIFY_BY_ID: TAKES.notifyById,
  TAKES_NOTIFY_EVERYWHERE: TAKES.notifyEverywhere,
  TAKES_RECEIPTS: TAKES.receipts,
  TAKES_SHOW_BY_ID: TAKES.showById,
  TAKES_SHOW_EVERYWHERE: TAKES.showEverywhere,
  TAKES_UNOWNED: TAKES.takeUnowned,
  TAKES_WAITING_PAGE: TAKES.waitingPage,
})
put('text', Object.fromEntries(Object.entries(protocol.FIRST_WORDS).map(([name, word]) => [`FIRST_${name.toUpperCase()}`, word])))
put('texts', {
  NATIVE_COMMANDS: protocol.NATIVE_COMMANDS,
  SWITCHES: [...args.BOOLEAN],
  VALUED: [...args.VALUED],
  HARNESSES: protocol.HARNESSES,
  EMBED_HOSTS: protocol.EMBED_HOSTS,
  RESULTS: listed('RESULTS'),
})
const modes = Object.entries(protocol.WAKE_MODES).flatMap(([app, list]) => list.choices.map((c) => [app, c.id, c.label]))
lines.push(`pub const MODES: [(&str, &str, &str); ${modes.length}] = [${modes.map((m) => `(${m.map(text).join(', ')})`).join(', ')}];`)
lines.push(`pub const CLAUDE_RELOADS_SINCE: [u32; 3] = [${setup.KNOWN['claude-code'].min.split('.').map(Number).join(', ')}];`)
const types = Object.entries(protocol.TYPES)
lines.push(`pub const TYPES: [(&str, &str); ${types.length}] = [${types.map((t) => `(${t.map(text).join(', ')})`).join(', ')}];`)
lines.push(`pub const REFUSED_PORTS: [u16; ${refused.length}] = [${refused.join(', ')}];`)
put('number', { PROTOCOL_VERSION: protocol.PROTOCOL_VERSION }, 'u32')
put(
  'number',
  {
    REQUEST_MOST: UPLOAD.requestBytes,
    PART: UPLOAD.partBytes,
    UPLOAD_SECONDS: UPLOAD.seconds,
    UPLOAD_PACE: UPLOAD.bytesPerSecond,
    FILE_MOST: LIMITS.fileBytes,
    VERSION_MOST: LIMITS.versionBytes,
    ATTENTION_BYTES: LIMITS.attentionBytes,
    ACTION_FILE_MOST: LIMITS.actionFileBytes,
    ACTION_FILES_BYTES: LIMITS.actionFilesBytes,
    STILL_WIDTH: PICTURE.width,
    STILL_HEIGHT: PICTURE.height,
    STILL_ACROSS: PICTURE.across,
  },
  'u64',
)
put(
  'number',
  {
    PATH_MOST: LIMITS.pathLength,
    FILES_MOST: LIMITS.filesPerVersion,
    ACTION_FILES_MOST: LIMITS.actionFiles,
    SLUG_MOST: LIMITS.slug,
    ATTENTION_SENTENCE: LIMITS.attentionSentence,
  },
  'usize',
)
put('number', { API_PORT: PORTS.backendApi, SITE_PORT: PORTS.backendSite, CONTENT_PORT: PORTS.content }, 'u16')

const file = path.join(here, 'src/carried.rs')
const carried = `//! Written by carry.mjs from the TypeScript of It. Do not edit.\n\n${lines.join('\n')}\n`
if (!process.argv.includes('--check')) writeFileSync(file, carried)
else if (readFileSync(file, 'utf8') !== carried) {
  console.error('src/carried.rs is not what this source says: run carry.mjs')
  process.exit(1)
}
