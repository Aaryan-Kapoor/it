// Has the native program do one of its commands for a part of this one, and gives what it printed.
import { Problem, textOf } from './lib'
import { it } from './native'

/**
 * What `it <words>` prints, as the value it is, given `input` to read. What it refuses is refused here
 * in the same words. Where it did a part of what it was asked, and says so in what it prints,
 * this program ends as it did. Asked how the conversation `stands`, it does no command, and says that.
 */
export async function byNative<T>(words: string[], input = '', first: 'within' | 'stands' = 'within'): Promise<T> {
  const child = it(words, { stdio: ['pipe', 'pipe', 'pipe'] }, first)
  const ended = new Promise<number | null>((resolve, reject) => void child.once('error', reject).once('close', resolve))
  // One that refuses may have ended before it has read it
  child.stdin!.on('error', () => {}).end(input)
  const [said, refused, code] = await Promise.all([textOf(child.stdout!), textOf(child.stderr!), ended])
  if (said) {
    if (code) process.exitCode = code
    return JSON.parse(said) as T
  }
  const { error } = JSON.parse(refused.trim().split('\n').pop() || '{}') as { error?: { message: string; code: string; hint?: string } }
  throw new Problem(error?.message ?? `\`it ${words[0]}\` ended with ${code} and did not say why.`, error?.code, error?.hint)
}
