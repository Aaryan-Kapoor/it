// Which processes of Windows's list the scripts that run a real agent app take for their own.
import { expect, test } from 'vitest'
import { startedFrom } from './windows.mjs'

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
