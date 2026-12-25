// The person's pages, workspaces and machines, each with when its machine was last heard from.
//
// A machine says that it is there every half minute, and nothing else changes with that. The backend
// tells it by itself (`machines.heard`), so that none of the three lists is read and sent whole again
// for it, and it is put back here, where whoever reads a list looks for it. Where the backend does
// not name `TAKES.heard`, the lists hold it themselves.
import { TAKES } from '@it/protocol'
import { useQuery } from 'convex/react'
import { useMemo } from 'react'
import type { PageCardRow, WorkspaceCardRow } from './grid-data'
import { api, useBackendTakes } from './lib'
import type { MachineRow } from './start-data'

type Heard = Readonly<Record<string, number>>
/** The later of what a list says and what was heard since: the list's own is as old as an hour. */
const later = (said: number, id: string | null | undefined, heard: Heard): number => Math.max(said, (id && heard[id]) || 0)

/** The lists with when each machine was last heard from put into them. Exported for tests. */
export const heardPages = (rows: readonly PageCardRow[], heard: Heard): PageCardRow[] =>
  rows.map((p) => (p.work?.machineSeenAt == null ? p : { ...p, work: { ...p.work, machineSeenAt: later(p.work.machineSeenAt, p.work.machineId, heard) } }))
export const heardWorkspaces = (rows: readonly WorkspaceCardRow[], heard: Heard): WorkspaceCardRow[] =>
  rows.map((w) =>
    w.facts?.machine.seenAt == null
      ? w
      : { ...w, facts: { ...w.facts, machine: { ...w.facts.machine, seenAt: later(w.facts.machine.seenAt, w.machine.id, heard) } } },
  )
export const heardMachines = (rows: readonly MachineRow[], heard: Heard): MachineRow[] =>
  rows.map((m) => ({ ...m, lastSeenAt: later(m.lastSeenAt, m.id, heard) }))

/** One of the lists, joined with what was heard: nothing until both are there, so that no machine is taken to be gone for a moment. */
function useHeard<Row>(
  list: typeof api.artifacts.list | typeof api.workspaces.list | typeof api.machines.list,
  ask: boolean,
  join: (rows: readonly Row[], heard: Heard) => Row[],
) {
  const apart = useBackendTakes(TAKES.heard)
  const rows = useQuery(list as typeof api.machines.list, ask ? (apart ? { heard: false } : {}) : 'skip') as Row[] | undefined
  const heard = useQuery(api.machines.heard, ask && apart ? {} : 'skip') as Heard | undefined
  return useMemo(() => (!apart ? rows : rows && heard ? join(rows, heard) : undefined), [apart, rows, heard, join])
}

/** Every page there is, as `artifacts.list` gives them. */
export const usePageList = (ask = true) => useHeard<PageCardRow>(api.artifacts.list, ask, heardPages)
/** Every workspace that is not archived, as `workspaces.list` gives them. */
export const useWorkspaceList = (ask = true) => useHeard<WorkspaceCardRow>(api.workspaces.list, ask, heardWorkspaces)
/** The person's machines, as `machines.list` gives them. */
export const useMachineList = (ask = true) => useHeard<MachineRow>(api.machines.list, ask, heardMachines)
