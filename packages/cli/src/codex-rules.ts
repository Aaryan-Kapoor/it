/**
 * A reader of the files in Codex's `rules` folder, enough to tell what Codex decides of an `it`
 * command. Codex reads them as Starlark, in which a rule can be written in many ways: over several
 * lines, with its arguments in any order or unnamed, in either kind of quotes, with trailing
 * commas and remarks, without a decision (which is then allow), and with alternatives for a word.
 * This follows a file made only of `prefix_rule` calls whose values are written out, which is how
 * Codex writes its own rules and how a person is told to write It's. Of anything else in a file,
 * as a value kept under a name, a call of another kind or something Codex itself refuses, it
 * says that it cannot follow the file, and so never that a rule is there or that it is not.
 *
 * What Codex 0.174 was seen to do with each of these is held to in `codex-rules.test.ts`, which asks
 * Codex itself where it is on the machine.
 */

/** What a rule decides of a command it matches. */
export type Decision = 'allow' | 'prompt' | 'forbidden'
/** A `prefix_rule`: the words a command begins with, each given as the words that may stand there, and what is decided of it. */
export type PrefixRule = { pattern: string[][]; decision: Decision }

/** Codex takes the strictest rule that a command matches. */
const STRICTNESS: readonly Decision[] = ['allow', 'prompt', 'forbidden']
const DECISIONS = new Set<string>(STRICTNESS)

type Token = { kind: 'name' | 'string' | 'mark' | 'end'; text: string }
type Value = string | Value[]

/** The escapes a string may hold, as Starlark reads them. Any other is not followed. */
const ESCAPES: Record<string, string> = { '\\': '\\', "'": "'", '"': '"', n: '\n', t: '\t', r: '\r' }

/**
 * The file in tokens, with an `end` at each newline or semicolon that closes a statement, or
 * undefined where it holds anything this does not follow. Codex refuses a tab anywhere and a
 * statement that does not begin at the start of its line.
 */
function tokens(text: string): Token[] | undefined {
  const out: Token[] = []
  let depth = 0
  let lineStart = true
  const end = () => {
    if (out.length && out[out.length - 1]!.kind !== 'end') out.push({ kind: 'end', text: '' })
  }
  for (let i = 0; i < text.length; ) {
    const c = text[i]!
    if (lineStart && depth === 0) {
      let j = i
      while (text[j] === ' ') j++
      const next = text[j]
      // A line of spaces, or of a remark, is nothing; a statement that does not start the line is refused
      if (j > i && next !== undefined && next !== '#' && next !== '\n' && next !== '\r') return undefined
      i = j
      lineStart = false
      continue
    }
    if (c === ' ') i++
    else if (c === '#') while (i < text.length && text[i] !== '\n') i++
    else if (c === '\r' && text[i + 1] === '\n') i++
    else if (c === '\\' && (text[i + 1] === '\n' || (text[i + 1] === '\r' && text[i + 2] === '\n'))) i += text[i + 1] === '\n' ? 2 : 3
    else if (c === '\n') {
      i++
      if (depth === 0) {
        end()
        lineStart = true
      }
    } else if (c === ';') {
      if (depth !== 0) return undefined
      end()
      i++
    } else if (c === '(' || c === '[') {
      depth++
      out.push({ kind: 'mark', text: c })
      i++
    } else if (c === ')' || c === ']') {
      if (--depth < 0) return undefined
      out.push({ kind: 'mark', text: c })
      i++
    } else if (c === ',' || c === '=') {
      out.push({ kind: 'mark', text: c })
      i++
    } else if (c === '"' || c === "'") {
      // Three quotes in a row begin a string this does not follow
      if (text[i + 1] === c && text[i + 2] === c) return undefined
      let value = ''
      let j = i + 1
      for (; j < text.length && text[j] !== c; j++) {
        const d = text[j]!
        if (d === '\n' || d === '\r') return undefined
        if (d !== '\\') {
          value += d
          continue
        }
        const e = text[++j]
        if (e !== undefined && e in ESCAPES) value += ESCAPES[e]
        else if (e === 'x' && /^[0-9a-fA-F]{2}$/.test(text.slice(j + 1, j + 3))) {
          value += String.fromCharCode(Number.parseInt(text.slice(j + 1, j + 3), 16))
          j += 2
        } else if (e === 'u' && /^[0-9a-fA-F]{4}$/.test(text.slice(j + 1, j + 5))) {
          value += String.fromCharCode(Number.parseInt(text.slice(j + 1, j + 5), 16))
          j += 4
        } else return undefined
      }
      if (j >= text.length) return undefined
      out.push({ kind: 'string', text: value })
      i = j + 1
    } else {
      const name = /^[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(i, i + 64))?.[0]
      if (!name) return undefined
      out.push({ kind: 'name', text: name })
      i += name.length
    }
  }
  if (depth !== 0) return undefined
  end()
  return out
}

/** Whether a rule's words begin the command. */
const matches = (pattern: string[][], command: readonly string[]) =>
  pattern.length <= command.length && pattern.every((words, i) => words.includes(command[i]!))

/** An example given with `match` or `not_match`: a list of words, or the words in one string. */
function example(value: Value): string[] | undefined {
  if (Array.isArray(value)) return value.every((v) => typeof v === 'string') ? (value as string[]) : undefined
  // A string is split as a shell would split it, which is plain here only where it holds no quotes or escapes
  return /["'\\\t]/.test(value) ? undefined : value.split(' ').filter(Boolean)
}

/** A rule from the arguments of a `prefix_rule` call, or undefined where Codex would refuse them or they are not followed here. */
function ruleOf(positional: Value[], named: Map<string, Value>): PrefixRule | undefined {
  const args = new Map(named)
  for (const [i, value] of positional.entries()) {
    const name = ['pattern', 'decision'][i]
    if (!name || args.has(name)) return undefined
    args.set(name, value)
  }
  for (const name of args.keys()) if (!['pattern', 'decision', 'justification', 'match', 'not_match'].includes(name)) return undefined
  const given = args.get('pattern')
  if (!Array.isArray(given) || !given.length) return undefined
  const pattern: string[][] = []
  for (const element of given) {
    if (typeof element === 'string') pattern.push([element])
    else if (element.length && element.every((word) => typeof word === 'string')) pattern.push(element as string[])
    else return undefined
  }
  const decision = args.get('decision') ?? 'allow'
  if (typeof decision !== 'string' || !DECISIONS.has(decision)) return undefined
  const justification = args.get('justification')
  if (justification !== undefined && (typeof justification !== 'string' || !justification.trim())) return undefined
  // Codex checks the examples a rule is given, and refuses the file where one is wrong
  for (const [name, wanted] of [
    ['match', true],
    ['not_match', false],
  ] as const) {
    const examples = args.get(name)
    if (examples === undefined) continue
    if (!Array.isArray(examples)) return undefined
    for (const one of examples) {
      const command = example(one)
      if (!command || matches(pattern, command) !== wanted) return undefined
    }
  }
  return { pattern, decision: decision as Decision }
}

/**
 * The rules of a file in Codex's `rules` folder, or undefined where the file holds anything this
 * does not follow, whether Codex would refuse it or read it by means this does not have.
 */
export function codexRulesIn(text: string): PrefixRule[] | undefined {
  const all = tokens(text)
  if (!all) return undefined
  let at = 0
  const peek = () => all[at]
  const markHere = (text: string) => peek()?.kind === 'mark' && peek()!.text === text
  const take = (kind: Token['kind'], text?: string) => {
    const t = all[at]
    if (!t || t.kind !== kind || (text !== undefined && t.text !== text)) return false
    at++
    return true
  }
  const value = (): Value | undefined => {
    const t = peek()
    if (t?.kind === 'string') {
      at++
      return t.text
    }
    if (!take('mark', '[')) return undefined
    const list: Value[] = []
    while (!take('mark', ']')) {
      const v = value()
      if (v === undefined) return undefined
      list.push(v)
      if (!take('mark', ',') && !markHere(']')) return undefined
    }
    return list
  }
  const rules: PrefixRule[] = []
  while (at < all.length) {
    if (take('end')) continue
    if (!take('name', 'prefix_rule') || !take('mark', '(')) return undefined
    const positional: Value[] = []
    const named = new Map<string, Value>()
    while (!take('mark', ')')) {
      const t = peek()
      if (t?.kind === 'name' && all[at + 1]?.kind === 'mark' && all[at + 1]!.text === '=') {
        at += 2
        const v = value()
        if (v === undefined || named.has(t.text)) return undefined
        named.set(t.text, v)
      } else {
        // An unnamed argument after a named one is refused by Starlark
        const v = named.size ? undefined : value()
        if (v === undefined) return undefined
        positional.push(v)
      }
      if (!take('mark', ',') && !markHere(')')) return undefined
    }
    const rule = ruleOf(positional, named)
    if (!rule) return undefined
    rules.push(rule)
    // A statement ends its line, or is set apart from the next by a semicolon
    if (at < all.length && !take('end')) return undefined
  }
  return rules
}

/** What Codex decides of a command by these rules: the strictest of those that match it, or undefined where none does. */
export function decided(rules: readonly PrefixRule[], command: readonly string[]): Decision | undefined {
  let strictest: Decision | undefined
  for (const rule of rules)
    if (matches(rule.pattern, command) && (strictest === undefined || STRICTNESS.indexOf(rule.decision) > STRICTNESS.indexOf(strictest)))
      strictest = rule.decision
  return strictest
}
