// What the scripts that run a real agent app take for their own on Windows, and how they wait for it to go.
import { expect, test } from 'vitest'
import { goneByItself, startedFrom } from './windows.mjs'

const listed = (ProcessId, ParentProcessId, Started) => ({ ProcessId, ParentProcessId, Started })

test('what a process started is its own, with what that started in turn, and one of the same moment too', () => {
  const all = [listed(30, 20, 200), listed(20, 10, 200), listed(10, 1, 100), listed(40, 1, 300)]
  expect([...startedFrom(all, 10)].sort()).toEqual([10, 20, 30])
})

test('a program older than its parent is no child of it, nor is what that program started', () => {
  // 20 was the number of the program that started Windows's own 50, and was then given to one of the run's
  const all = [listed(10, 1, 100), listed(20, 10, 200), listed(50, 20, 5), listed(51, 50, 300)]
  expect([...startedFrom(all, 10)].sort()).toEqual([10, 20])
})

test('one whose start Windows does not tell, as it does not of some of its own, is taken for older', () => {
  expect([...startedFrom([listed(10, 1, 100), listed(50, 10, null)], 10)]).toEqual([10])
})

/** A look that finds one program running for the first `times` it is asked, and what was said of the wait. */
const running = (times) => {
  const said = []
  return { said, look: () => (times-- > 0 ? [{ pid: 7, command: ['chrome.exe', '--type=utility'] }] : []), say: (line) => said.push(line) }
}

test('a helper that goes a moment after what it belonged to is not left running, and nothing is said of it', async () => {
  const { look, say, said } = running(3)
  expect(await goneByItself(look, { every: 5, say })).toEqual([])
  expect(said).toEqual([])
})

test('one that is waited for longer than a second is said, and what stays to the end is given back', async () => {
  const slow = running(5)
  expect(await goneByItself(slow.look, { every: 250, say: slow.say })).toEqual([])
  expect(slow.said).toEqual([expect.stringMatching(/^waited 1\.\d s .* all of it went: 7 chrome\.exe --type=utility$/)])
  const stays = running(Number.POSITIVE_INFINITY)
  expect(await goneByItself(stays.look, { ms: 1100, every: 50, say: stays.say })).toEqual([{ pid: 7, command: ['chrome.exe', '--type=utility'] }])
  expect(stays.said).toEqual([expect.stringMatching(/1 stayed: 7 chrome\.exe/)])
})
