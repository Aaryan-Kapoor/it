// The rules `it setup` writes into Codex's rules folder, so that `it` reaches It from inside
// Codex's sandbox: what they say, and what Codex itself makes of them where a `codex` command is
// on this machine. Codex is asked in a folder of its own, so no settings of a person's are read.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { FIRST_WORDS, NATIVE_COMMANDS } from '@it/protocol'
import { afterAll, describe, expect, test } from 'vitest'
import { OPTIONS } from './src/args'
import { CODEX_RULES_MOST, codexRulesIn, decided } from './src/codex-rules'
import { CODEX_ASKED, CODEX_RULE, CODEX_RULES, CODEX_SAVE_RULE } from './src/codex-settings'

const rules = () => CODEX_RULES.split('\n').filter((line) => line && !line.startsWith('#'))

test('the file holds the one rule that lets `it` out, and one that asks first of every command that can change It itself', () => {
  expect(rules()).toEqual([
    'prefix_rule(pattern=["it"], decision="allow")',
    'prefix_rule(pattern=["it", ["setup", "uninstall", "upgrade", "login", "logout", "serve", "service", "network", "runs", "telemetry", "updates", "shell-profile", "https"]], decision="prompt", justification="This command can change It on this machine rather than use it.")',
    CODEX_SAVE_RULE,
  ])
  expect(rules()[0]).toBe(CODEX_RULE)
  expect([...CODEX_ASKED]).toEqual([
    'setup',
    'uninstall',
    'upgrade',
    'login',
    'logout',
    'serve',
    'service',
    'network',
    'runs',
    'telemetry',
    'updates',
    'shell-profile',
    'https',
  ])
  expect(CODEX_ASKED).not.toContain('action')
  expect(CODEX_RULES).toContain(CODEX_SAVE_RULE)
  expect(CODEX_RULES.endsWith('\n')).toBe(true)
})

// Each command as an agent might give it, and what Codex is to decide of it. An option or `--`
// before the word that says what to do is taken by `it`, so the commands that change It are
// asked about with whatever follows them.
const DECIDED: [string, 'allow' | 'prompt' | undefined][] = [
  ['it create board --file board.html', 'allow'],
  ['it update board --file board.html --open', 'allow'],
  ['it wait --timeout 30', 'allow'],
  ['it action a1', 'allow'],
  ['it save a1 photo.jpg', 'prompt'],
  ['it save a1 photo.jpg --number 2', 'prompt'],
  ['it save a1 photo.jpg --number=2', 'prompt'],
  ['it save --number=2 a1 photo.jpg', 'prompt'],
  ['it save a1 ~/.codex/rules/extra.rules', 'prompt'],
  ['it status', 'allow'],
  ['it displays', 'allow'],
  ['it delete board', 'allow'],
  ['it tour clear', 'allow'],
  ['it site --no-open', 'allow'],
  ['it setup', 'prompt'],
  ['it setup --yes', 'prompt'],
  ['it uninstall --yes', 'prompt'],
  ['it upgrade', 'prompt'],
  ['it upgrade --check', 'prompt'],
  ['it login --url http://x --code y', 'prompt'],
  ['it logout --force', 'prompt'],
  ['it serve', 'prompt'],
  ['it service install', 'prompt'],
  ['it service uninstall', 'prompt'],
  ['it service --json uninstall', 'prompt'],
  ['it service status', 'prompt'],
  ['it network on', 'prompt'],
  ['it network --json on', 'prompt'],
  ['it network', 'prompt'],
  ['it runs clear', 'prompt'],
  ['it runs --yes clear', 'prompt'],
  ['it runs', 'prompt'],
  ['it telemetry -- off', 'prompt'],
  ['it telemetry off', 'prompt'],
  ['it updates -- on', 'prompt'],
  // Codex reads another word than the command here, and lets the line out. `it` refuses each (`command.test.ts`)
  ['it --% telemetry off', 'allow'],
  ['it --json telemetry off', 'allow'],
  ['it -- telemetry off', 'allow'],
  ['git status', undefined],
  ['itx status', undefined],
]

test.each(DECIDED)('It reads the file as Codex does: %s', (command, decision) => {
  expect(decided(codexRulesIn(CODEX_RULES)!, command.split(' '))).toBe(decision)
})

// Every word either of the two programs does something for, with what is decided of it. Codex runs what
// is allowed outside its sandbox unasked, and a Claude Code that It started runs all of them unasked
// (`--allowedTools 'Bash(it:*)'` in `wake.ts` and `start.ts`). So a new word is written down here only
// once somebody has thought of what an agent could do with it that a page has talked round, and one
// that starts a program it is given, or reads or writes files of the person's unasked, is no word at all
const OF_EVERY_WORD: Record<'allow' | 'prompt', string> = {
  allow:
    '--help --version -h -v ack action actions attention create delete displays doing help hook list notify open patch read rollback say set shell-env site skill state status title tour update version wait whoami',
  prompt: 'https login logout network runs save serve service setup shell-profile telemetry uninstall updates upgrade',
}
test('every word of both programs has been decided on, and what the two ask of each other is none', () => {
  const main = readFileSync(path.join(import.meta.dirname, 'src/main.ts'), 'utf8')
  const words = new Set<string>([
    ...NATIVE_COMMANDS,
    // `it tour show` is `it tour`, and what has a space in it is no word a command line names
    ...Object.keys(OPTIONS).map((name) => name.split(' ')[0]!),
    ...[...main.matchAll(/\bcmd === '([^']+)'/g)].map((m) => m[1]!),
  ])
  for (const own of Object.values(FIRST_WORDS)) words.delete(own.split(' ')[0]!)
  const said = (word: string) => decided(codexRulesIn(CODEX_RULES)!, ['it', word]) as 'allow' | 'prompt'
  const found = { allow: [] as string[], prompt: [] as string[] }
  for (const word of [...words].sort()) found[said(word)].push(word)
  expect({ allow: found.allow.join(' '), prompt: found.prompt.join(' ') }).toEqual(OF_EVERY_WORD)
  for (const own of Object.values(FIRST_WORDS)) expect([...words]).not.toContain(own.slice('it '.length))
})

// Each way of writing the rule that lets every `it` command out that Codex 0.174 accepts. It
// must be read as that rule, or a person who has it is told that it is missing.
const WRITTEN: [string, string][] = [
  ['over several lines, with a trailing comma', 'prefix_rule(\n    pattern=["it"],\n    decision="allow",\n)\n'],
  ['with its arguments the other way round', 'prefix_rule(decision="allow", pattern=["it"])\n'],
  ['in single quotes', "prefix_rule(pattern=['it'], decision='allow')\n"],
  ['with trailing commas in the list and the call', 'prefix_rule(pattern=["it",], decision="allow",)\n'],
  [
    'with a remark on the line before and after it, and one after it on its line',
    '# Mine.\nprefix_rule(pattern=["it"], decision="allow")  # lets it out\n# The end.\n',
  ],
  ['with an indented remark and a line of spaces', '  # Mine.\n    \nprefix_rule(pattern=["it"], decision="allow")\n'],
  ['with no decision, which Codex takes for allow', 'prefix_rule(pattern=["it"])\n'],
  ['with its arguments in order and unnamed', 'prefix_rule(["it"], "allow")\n'],
  ['among alternatives for the first word', 'prefix_rule(pattern=[["git", "it"]], decision="allow")\n'],
  [
    'with a justification and examples',
    'prefix_rule(pattern=["it"], decision="allow", justification="It.", match=[["it", "status"], "it show x"], not_match=["git status"])\n',
  ],
  ['with Windows line endings', '# Mine.\r\nprefix_rule(pattern=["it"], decision="allow")\r\n'],
  ['after another call on its line, set apart by a semicolon', 'prefix_rule(pattern=["git"]); prefix_rule(pattern=["it"])\n'],
  ['with an escape in the word', 'prefix_rule(pattern=["\\x69t"], decision="allow")\n'],
  ['with a line carried on by a backslash', 'prefix_rule(pattern=["it"], \\\n    decision="allow")\n'],
  ['with no new line at the end', 'prefix_rule(pattern=["it"], decision="allow")'],
  ['with a semicolon at the end of its line', 'prefix_rule(pattern=["it"]);\n'],
  ['with a semicolon after each call on its line', 'prefix_rule(pattern=["git"]);prefix_rule(pattern=["it"]);  # mine\n'],
  ['with an empty list of examples', 'prefix_rule(pattern=["it"], match=[], not_match=[])\n'],
  ['beside the rules It writes', CODEX_RULES],
]
test.each(WRITTEN)('the rule is read where it is written %s', (_, text) => {
  expect(decided(codexRulesIn(text)!, ['it'])).toBe('allow')
  expect(decided(codexRulesIn(text)!, ['it', 'status'])).toBe('allow')
})

// Files Codex accepts that do not let every `it` command out, with what Codex decides of `it` alone
const NOT: [string, string, 'prompt' | 'forbidden' | undefined][] = [
  ['a rule for one `it` command only', 'prefix_rule(pattern=["it", "status"], decision="allow")\n', undefined],
  ['a rule for another command', 'prefix_rule(pattern=["itx"], decision="allow")\nprefix_rule(pattern=["git"])\n', undefined],
  ['the rule as a remark', '# prefix_rule(pattern=["it"], decision="allow")\n', undefined],
  ['a rule that asks first', 'prefix_rule(pattern=["it"], decision="prompt")\n', 'prompt'],
  [
    'the rule, and another that forbids, which Codex takes as the stricter',
    `${CODEX_RULE}\nprefix_rule(\n  pattern=["it"],\n  decision="forbidden",\n)\n`,
    'forbidden',
  ],
  ['nothing at all', '', undefined],
]
test.each(NOT)('no rule lets `it` out where the file has %s', (_, text, decision) => {
  expect(codexRulesIn(text)).toBeDefined()
  expect(decided(codexRulesIn(text)!, ['it'])).toBe(decision)
})

// Files this reader does not follow, which Codex either refuses (true) or reads by means the reader
// does not have (false). Of none of them can It say whether the rule is there.
const UNFOLLOWED: [string, string, boolean][] = [
  ['an allow line that lacks its closing bracket, before the rule', `prefix_rule(pattern=["it"], decision="allow"\n${CODEX_RULES}`, true],
  ['an allow line that lacks its closing bracket, at the end', `${CODEX_RULES}prefix_rule(pattern=["it"], decision="allow"\n`, true],
  ['an indented call', '  prefix_rule(pattern=["it"], decision="allow")\n', true],
  ['a tab', 'prefix_rule(pattern=["it"],\tdecision="allow")\n', true],
  ['a decision Codex does not have', 'prefix_rule(pattern=["it"], decision="deny")\n', true],
  ['an argument Codex does not have', 'prefix_rule(pattern=["it"], decision="allow", foo="x")\n', true],
  ['an argument given twice', 'prefix_rule(pattern=["it"], pattern=["it"])\n', true],
  ['an empty justification', 'prefix_rule(pattern=["it"], decision="allow", justification="")\n', true],
  ['an example that the rule does not match', 'prefix_rule(pattern=["it"], decision="allow", match=["git status"])\n', true],
  ['an empty pattern', 'prefix_rule(pattern=[], decision="allow")\n', true],
  ['two calls on a line with nothing between them', 'prefix_rule(pattern=["git"]) prefix_rule(pattern=["it"])\n', true],
  ['a mark at the start of the file that Codex does not read', '\uFEFFprefix_rule(pattern=["it"], decision="allow")\n', true],
  // An empty statement: a semicolon with no call before it, or one more than a line may end with
  ['a semicolon before the first call', ';prefix_rule(pattern=["it"])\n', true],
  ['two semicolons after the call', 'prefix_rule(pattern=["it"]);;\n', true],
  ['two semicolons between two calls', 'prefix_rule(pattern=["git"]);; prefix_rule(pattern=["it"])\n', true],
  ['a line that is only a semicolon', 'prefix_rule(pattern=["it"])\n;\n', true],
  // Escapes Starlark refuses, though JavaScript would make a character of them
  ['an escape for half of a surrogate pair', 'prefix_rule(pattern=["it"], justification="\\ud800")\n', true],
  ['a surrogate pair written as two escapes', 'prefix_rule(pattern=["it\\ud83d\\ude00"])\nprefix_rule(pattern=["it"])\n', true],
  ['a justification that Codex takes for spaces alone', 'prefix_rule(pattern=["it"], decision="allow", justification="\\u0085")\n', true],
  // Examples that Codex splits into words otherwise than at spaces, as a shell would
  ['an example that a new line splits into words', 'prefix_rule(pattern=["it"], not_match=["it\\nstatus"])\n', true],
  ['an example that is only a remark to a shell', 'prefix_rule(pattern=["it"], not_match=["#it"])\n', true],
  ['an empty example', 'prefix_rule(pattern=["it"], not_match=[""])\n', true],
  ['an example with no words', 'prefix_rule(pattern=["it"], match=[[]])\n', true],
  ['brackets ten thousand deep', `prefix_rule(pattern=${'['.repeat(10_000)}"it"${']'.repeat(10_000)})\n`, true],
  ['a list deeper than a rule has', 'prefix_rule(pattern=[[["it"]]])\n', true],
  // Which Codex reads, by means the reader does not have or is not sure of
  ['a carriage return in an example', 'prefix_rule(pattern=["it"], not_match=["it\\rstatus"])\n', false],
  ['a vertical tab in an example', 'prefix_rule(pattern=["it"], not_match=["it\\x0bstatus"])\n', false],
  ['an example with a character a shell gives a meaning', 'prefix_rule(pattern=["it"], match=["it $x"])\n', false],
  ['an escape for a character past ASCII', 'prefix_rule(pattern=["i\\xfft"])\nprefix_rule(pattern=["it"])\n', false],
  ['a tab in a string', 'prefix_rule(pattern=["it"], justification="a\tb")\n', false],
  ['a line separator in a remark', '# Mine\u2028\nprefix_rule(pattern=["it"])\n', false],
  ['more than the reader reads', 'prefix_rule(pattern=["it"])\n'.repeat(Math.ceil(CODEX_RULES_MOST / 27) + 1), false],
  ['a value kept under a name', 'P = ["it"]\nprefix_rule(pattern=P, decision="allow")\n', false],
  ['words joined together', 'prefix_rule(pattern=["i" + "t"], decision="allow")\n', false],
  ['a call of another kind', 'host_executable(name="it", paths=["/usr/bin/it"])\n', false],
]
test.each(UNFOLLOWED)('It cannot tell where the file has %s', (_, text) => {
  expect(codexRulesIn(text)).toBeUndefined()
})

test('the reader never throws, and is quick on the largest file it reads and on anything larger', () => {
  const most = 'prefix_rule(pattern=["it"])\n'.repeat(Math.floor(CODEX_RULES_MOST / 28))
  for (const text of [
    most,
    `${most}${'x'.repeat(CODEX_RULES_MOST)}`,
    'prefix_rule(pattern='.repeat(50_000),
    `prefix_rule(pattern=${'['.repeat(100_000)}"it"${']'.repeat(100_000)})\n`,
    '['.repeat(CODEX_RULES_MOST),
    '"'.repeat(CODEX_RULES_MOST),
    '\\\n'.repeat(CODEX_RULES_MOST / 2),
    ';'.repeat(1000),
  ]) {
    const started = performance.now()
    expect(() => codexRulesIn(text)).not.toThrow()
    expect(performance.now() - started).toBeLessThan(1000)
  }
  expect(decided(codexRulesIn(most)!, ['it'])).toBe('allow')
})

const found = spawnSync('codex', ['--version'], { encoding: 'utf8', shell: process.platform === 'win32' })
const codex = found.status === 0 && /codex/i.test(found.stdout)

describe.skipIf(!codex)('what Codex makes of the file', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'it-codex-rules-'))
  const file = path.join(dir, 'it.rules')
  writeFileSync(file, CODEX_RULES)
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  const decide = (command: string) => {
    const r = spawnSync('codex', ['execpolicy', 'check', '--rules', file, ...command.split(' ')], {
      encoding: 'utf8',
      shell: process.platform === 'win32',
      env: { ...process.env, HOME: dir, USERPROFILE: dir, CODEX_HOME: dir },
    })
    expect(r.status, r.stderr).toBe(0)
    return (JSON.parse(r.stdout) as { decision?: string }).decision
  }
  test.each(DECIDED)('%s', (command, decision) => {
    expect(decide(command)).toBe(decision)
  })
  // The files above, given to Codex itself, so that what the reader is held to is what Codex does
  const given = (text: string, command: string[]) => {
    const other = path.join(dir, 'other.rules')
    writeFileSync(other, text)
    return spawnSync('codex', ['execpolicy', 'check', '--rules', other, ...command], {
      encoding: 'utf8',
      shell: process.platform === 'win32',
      env: { ...process.env, HOME: dir, USERPROFILE: dir, CODEX_HOME: dir },
    })
  }
  test.each(WRITTEN)('Codex reads the rule where it is written %s', (_, text) => {
    const r = given(text, ['it', 'status'])
    expect(r.status, r.stderr).toBe(0)
    expect((JSON.parse(r.stdout) as { decision?: string }).decision).toBe('allow')
  })
  test.each(NOT)('Codex lets no `it` command out by a rule where the file has %s', (_, text, decision) => {
    const r = given(text, ['it'])
    expect(r.status, r.stderr).toBe(0)
    expect((JSON.parse(r.stdout) as { decision?: string }).decision).toBe(decision)
  })
  test.each(UNFOLLOWED)('Codex refuses, or reads by means It does not follow, a file that has %s', (_, text, refused) => {
    expect(given(text, ['it', 'status']).status !== 0).toBe(refused)
  })
})

test('help, delivery instructions and docs use the separate save command', () => {
  for (const relative of [
    'src/main.ts',
    '../it/src/wait.rs',
    'tour/TOUR.md',
    '../protocol/src/index.ts',
    '../../addons/skill/SKILL.md',
    '../../addons/skill/more/actions.md',
    '../../docs/add-ons.md',
    '../../docs/what-it-protects.md',
  ]) {
    const text = readFileSync(new URL(relative, import.meta.url), 'utf8')
    expect(text, relative).not.toMatch(/it action [^\n]*--save/)
  }
})
