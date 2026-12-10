/**
 * A reader of the files in Codex's `rules` folder, enough to tell what Codex decides of an `it`
 * command. Codex reads them as Starlark, in which a rule can be written in many ways: over several
 * lines, with its arguments in any order or unnamed, in either kind of quotes, with trailing
 * commas and remarks, without a decision (which is then allow), and with alternatives for a word.
 * This follows a file made only of `prefix_rule` calls whose values are written out, which is how
 * Codex writes its own rules and how a person is told to write It's.
 *
 * It answers only for a file it has followed whole, and follows only what Codex was seen to accept.
 * Anything else, whether Codex refuses it, reads it by means this does not have, or might do either,
 * makes it say that it cannot follow the file, and so never that a rule is there or that it is not:
 * a character, an escape or a construct it does not know, a file larger than `CODEX_RULES_MOST`,
 * brackets deeper than a rule ever needs, and anything that goes wrong while it reads.
 *
 * What Codex 0.174 was seen to do with each of these is held to in `codex-rules.test.ts`, which asks
 * Codex itself where it is on the machine.
 */

/** What a rule decides of a command it matches. */
export type Decision = 'allow' | 'prompt' | 'forbidden'
/** A `prefix_rule`: the words a command begins with, each given as the words that may stand there, and what is decided of it. */
export type PrefixRule = { pattern: string[][]; decision: Decision }

/** The most a rules file may hold for this to read it, in bytes on the disk and in characters once read. Codex’s own rules and It’s are far smaller. */
export const CODEX_RULES_MOST = 256 * 1024
/** The deepest brackets go in a rule: the call, a list, and a list within it. */
const DEEPEST = 3

/** Codex takes the strictest rule that a command matches. */
const STRICTNESS: readonly Decision[] = ['allow', 'prompt', 'forbidden']
const DECISIONS = new Set<string>(STRICTNESS)

type Token = { kind: 'name' | 'string' | 'mark' | 'semi' | 'newline'; text: string }
type Value = string | Value[]

/** Stops the reading of a file this does not follow. */
class Unfollowed extends Error {}
const unfollowed = (): never => {
  throw new Unfollowed()
}

/** The escapes a string may hold, as Starlark reads them. Any other is not followed. */
const ESCAPES: Record<string, string> = { '\\': '\\', "'": "'", '"': '"', n: '\n', t: '\t', r: '\r' }

/**
 * A character this follows in a string or a remark as it is written: any but a control character,
 * a character that some readers take for the end of a line, the mark a file may begin with, and
 * the one a reader puts where a file's bytes were not UTF-8 at all. Outside strings and remarks
 * only the printable ASCII characters, a space and a line's end are followed.
 */
const shown = (c: string) => !/[\p{Cc}\u2028\u2029\uFEFF\uFFFD]/u.test(c)

/**
 * The file in tokens, with a `newline` at each line's end outside brackets and a `semi` at each
 * semicolon. Codex refuses a tab anywhere outside a string and a statement that does not begin at
 * the start of its line.
 */
function tokens(text: string): Token[] {
  const out: Token[] = []
  let depth = 0
  let lineStart = true
  for (let i = 0; i < text.length; ) {
    const c = text[i]!
    if (lineStart && depth === 0) {
      let j = i
      while (text[j] === ' ') j++
      const next = text[j]
      // A line of spaces, or of a remark, is nothing; a statement that does not start the line is not followed
      if (j > i && next !== undefined && next !== '#' && next !== '\n' && !(next === '\r' && text[j + 1] === '\n')) unfollowed()
      i = j
      lineStart = false
      continue
    }
    if (c === ' ') i++
    else if (c === '#') {
      for (; i < text.length && text[i] !== '\n' && text[i] !== '\r'; i++) if (!shown(text[i]!)) unfollowed()
    } else if (c === '\r' || c === '\n') {
      if (c === '\r' && text[i + 1] !== '\n') unfollowed()
      i += c === '\r' ? 2 : 1
      if (depth === 0) {
        out.push({ kind: 'newline', text: '' })
        lineStart = true
      }
    } else if (c === '\\') {
      // A line carried on to the next
      if (text[i + 1] === '\n') i += 2
      else if (text[i + 1] === '\r' && text[i + 2] === '\n') i += 3
      else unfollowed()
    } else if (c === ';') {
      if (depth !== 0) unfollowed()
      out.push({ kind: 'semi', text: c })
      i++
    } else if (c === '(' || c === '[') {
      if (++depth > DEEPEST) unfollowed()
      out.push({ kind: 'mark', text: c })
      i++
    } else if (c === ')' || c === ']') {
      if (--depth < 0) unfollowed()
      out.push({ kind: 'mark', text: c })
      i++
    } else if (c === ',' || c === '=') {
      out.push({ kind: 'mark', text: c })
      i++
    } else if (c === '"' || c === "'") {
      // Three quotes in a row begin a string this does not follow
      if (text[i + 1] === c && text[i + 2] === c) unfollowed()
      let value = ''
      let j = i + 1
      for (; j < text.length && text[j] !== c; j++) {
        const d = text[j]!
        if (d !== '\\') {
          if (!shown(d)) unfollowed()
          value += d
          continue
        }
        const e = text[++j]
        if (e !== undefined && e in ESCAPES) value += ESCAPES[e]
        else if (e === 'x' && /^[0-7][0-9a-fA-F]$/.test(text.slice(j + 1, j + 3))) {
          // Only an escape for an ASCII character: what Starlark makes of one past it is not followed
          value += String.fromCharCode(Number.parseInt(text.slice(j + 1, j + 3), 16))
          j += 2
        } else if (e === 'u' && /^[0-9a-fA-F]{4}$/.test(text.slice(j + 1, j + 5))) {
          const code = Number.parseInt(text.slice(j + 1, j + 5), 16)
          // Codex refuses an escape for half of a surrogate pair, and so for both halves written one after the other
          if (code >= 0xd800 && code <= 0xdfff) unfollowed()
          value += String.fromCharCode(code)
          j += 4
        } else unfollowed()
      }
      if (j >= text.length) unfollowed()
      out.push({ kind: 'string', text: value })
      i = j + 1
    } else {
      const name = /^[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(i, i + 64))?.[0]
      if (!name || name.length === 64) unfollowed()
      out.push({ kind: 'name', text: name! })
      i += name!.length
    }
  }
  if (depth !== 0) unfollowed()
  return out
}

/** Whether a rule's words begin the command. */
const matches = (pattern: string[][], command: readonly string[]) =>
  pattern.length <= command.length && pattern.every((words, i) => words.includes(command[i]!))

/**
 * An example given with `match` or `not_match`: a list of words, or the words in one string.
 * Codex splits a string as a shell would, so only a string of plain words set apart by spaces is
 * followed, without quotes, escapes, remarks, any other space, or anything a shell might read.
 */
function example(value: Value): string[] {
  if (Array.isArray(value)) {
    if (!value.length || !value.every((v) => typeof v === 'string')) unfollowed()
    return value as string[]
  }
  if (!/^[A-Za-z0-9 _.,/:=+@%-]*$/.test(value)) unfollowed()
  const words = value.split(' ').filter(Boolean)
  if (!words.length) unfollowed()
  return words
}

/**
 * Whether Codex certainly finds something in a justification once it has taken the spaces off its
 * ends: a character that no reader counts as space. A justification that is only spaces is refused.
 */
const said = (justification: string) => /[^\s\p{Cc}\p{Cf}]/u.test(justification)

/** A rule from the arguments of a `prefix_rule` call, where Codex would take them as this does. */
function ruleOf(positional: Value[], named: Map<string, Value>): PrefixRule {
  const args = new Map(named)
  for (const [i, value] of positional.entries()) {
    const name = ['pattern', 'decision'][i]
    if (!name || args.has(name)) unfollowed()
    args.set(name!, value)
  }
  for (const name of args.keys()) if (!['pattern', 'decision', 'justification', 'match', 'not_match'].includes(name)) unfollowed()
  const given = args.get('pattern')
  if (!Array.isArray(given) || !given.length) unfollowed()
  const pattern: string[][] = []
  for (const element of given as Value[]) {
    if (typeof element === 'string') pattern.push([element])
    else if (element.length && element.every((word) => typeof word === 'string')) pattern.push(element as string[])
    else unfollowed()
  }
  const decision = args.get('decision') ?? 'allow'
  if (typeof decision !== 'string' || !DECISIONS.has(decision)) unfollowed()
  const justification = args.get('justification')
  if (justification !== undefined && (typeof justification !== 'string' || !said(justification))) unfollowed()
  // Codex checks the examples a rule is given, and refuses the file where one is wrong
  for (const [name, wanted] of [
    ['match', true],
    ['not_match', false],
  ] as const) {
    const examples = args.get(name)
    if (examples === undefined) continue
    if (!Array.isArray(examples)) unfollowed()
    for (const one of examples as Value[]) if (matches(pattern, example(one)) !== wanted) unfollowed()
  }
  return { pattern, decision: decision as Decision }
}

/** The rules of a file, or a throw where it holds anything this does not follow. */
function read(text: string): PrefixRule[] {
  if (text.length > CODEX_RULES_MOST) unfollowed()
  const all = tokens(text)
  let at = 0
  const peek = () => all[at]
  const markHere = (text: string) => peek()?.kind === 'mark' && peek()!.text === text
  const take = (kind: Token['kind'], text?: string) => {
    const t = all[at]
    if (!t || t.kind !== kind || (text !== undefined && t.text !== text)) return false
    at++
    return true
  }
  // Brackets go no deeper than `DEEPEST`, so neither does this
  const value = (): Value => {
    const t = peek()
    if (t?.kind === 'string') {
      at++
      return t.text
    }
    if (!take('mark', '[')) unfollowed()
    const list: Value[] = []
    while (!take('mark', ']')) {
      list.push(value())
      if (!take('mark', ',') && !markHere(']')) unfollowed()
    }
    return list
  }
  const statement = (): PrefixRule => {
    if (!take('name', 'prefix_rule') || !take('mark', '(')) unfollowed()
    const positional: Value[] = []
    const named = new Map<string, Value>()
    while (!take('mark', ')')) {
      const t = peek()
      if (t?.kind === 'name' && all[at + 1]?.kind === 'mark' && all[at + 1]!.text === '=') {
        at += 2
        const v = value()
        if (named.has(t.text)) unfollowed()
        named.set(t.text, v)
      } else {
        // An unnamed argument after a named one is refused by Starlark
        if (named.size) unfollowed()
        positional.push(value())
      }
      if (!take('mark', ',') && !markHere(')')) unfollowed()
    }
    return ruleOf(positional, named)
  }
  const rules: PrefixRule[] = []
  while (at < all.length) {
    // A line with nothing on it
    if (take('newline')) continue
    // A line of statements, each set apart from the next by one semicolon, with one more allowed
    // at its end. A semicolon with no statement before it is refused by Codex.
    for (;;) {
      rules.push(statement())
      if (at >= all.length || take('newline')) break
      if (!take('semi')) unfollowed()
      if (at >= all.length || take('newline')) break
    }
  }
  return rules
}

/**
 * The rules of a file in Codex's `rules` folder, or undefined where the file holds anything this
 * does not follow, whether Codex would refuse it or read it by means this does not have. It never
 * throws: whatever goes wrong while it reads is taken for a file it does not follow.
 */
export function codexRulesIn(text: string): PrefixRule[] | undefined {
  try {
    return read(text)
  } catch {
    return undefined
  }
}

/** What Codex decides of a command by these rules: the strictest of those that match it, or undefined where none does. */
export function decided(rules: readonly PrefixRule[], command: readonly string[]): Decision | undefined {
  let strictest: Decision | undefined
  for (const rule of rules)
    if (matches(rule.pattern, command) && (strictest === undefined || STRICTNESS.indexOf(rule.decision) > STRICTNESS.indexOf(strictest)))
      strictest = rule.decision
  return strictest
}
