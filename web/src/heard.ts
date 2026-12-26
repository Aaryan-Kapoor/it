// The person's machines, each with when it was last heard from.
//
// A machine says that it is there every half minute, and nothing else of it changes with that. The
// backend tells it by itself (`machines.heard`), so that the machines, with all that is known of
// them, are not read and sent whole again for it, and it is put back here. Where the backend does not
// name `TAKES.heard`, the list holds it itself; and so it is asked for wherever what is told by
// itself is not there or falls short of the list. A fault in this then costs what it saves, and no
// machine is said to be gone for it.
import { TAKES } from '@it/protocol'
import type { ConvexReactClient } from 'convex/react'
import { useMemo } from 'react'
import { api, useBackendTakes } from './lib'
import { keepAsking, useInParts, useKept } from './quietly'
import type { MachineRow } from './start-data'

type Heard = Readonly<Record<string, number>>

/**
 * The machines with when each was last heard from put into them, or nothing where that is not told of
 * every one of them, or is before what the list itself says: the two are asked for together and
 * answered as of one moment, so that it never is unless something is wrong. Exported for tests.
 */
export function heardMachines(rows: MachineRow[], heard: Heard): MachineRow[] | null {
  if (!rows.every((m) => (heard[m.id] ?? 0) >= m.lastSeenAt)) return null
  return rows.map((m) => (heard[m.id] === m.lastSeenAt ? m : { ...m, lastSeenAt: heard[m.id]! }))
}

const LIST = [api.machines.list, { heard: false }] as const
const HEARD = [api.machines.heard, {}] as const
const PARTS = [LIST, HEARD]

/**
 * The person's machines, as `machines.list` gives them, kept as they were last answered (`useKept`).
 * Where there is no answer yet, a failure is thrown, or, for what can do `without`, is as if the
 * answer were still on its way.
 */
export function useMachineList(without = false, ask = true): MachineRow[] | undefined {
  const apart = useBackendTakes(TAKES.heard)
  const rows = useKept(LIST[0], ask && apart ? LIST[1] : 'skip', true) as MachineRow[] | undefined
  const heard = useKept(HEARD[0], ask && apart ? HEARD[1] : 'skip', true) as Heard | undefined
  const parts = useMemo(() => (rows && heard ? heardMachines(rows, heard) : undefined), [rows, heard])
  return useInParts<MachineRow[]>(api.machines.list, { ask, apart, parts, of: PARTS, without })
}

/** Goes on asking for the machines as `useMachineList` asks for them, while nothing draws them (`keepAsking`). */
export function keepAskingMachines(convex: ConvexReactClient, apart: boolean): () => void {
  const stops = apart ? PARTS.map(([query, args]) => keepAsking(convex, query, args)) : [keepAsking(convex, api.machines.list, {})]
  return () => {
    for (const stop of stops) stop()
  }
}
