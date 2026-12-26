// The models each machine's starts offer, put to the machines the site has. They are asked for by
// themselves (`machines.models`), since an app that reaches everybody's models lists several
// hundred, and the machines are told of again far more often than those change.
import { TAKES } from '@it/protocol'
import { useMemo } from 'react'
import { api, useBackendTakes } from './lib'
import { useKept } from './quietly'
import type { MachineRow } from './start-data'

/**
 * The machines with what each offers, and whether that is still on its way: until it is here, a
 * machine has what its own record says, which is all that a backend from before it was asked for
 * by itself gives.
 */
export function useWithModels(machines: readonly MachineRow[]): { machines: readonly MachineRow[]; waiting: boolean } {
  const takes = useBackendTakes(TAKES.machineModels)
  const said = useKept(api.machines.models, takes && machines.length ? {} : 'skip', true) as
    | { id: string; startModels: MachineRow['startModels'] }[]
    | undefined
  const withModels = useMemo(() => {
    if (!said) return machines
    const by = new Map(said.map((x) => [x.id, x.startModels]))
    return machines.map((m) => (by.has(m.id) ? { ...m, startModels: by.get(m.id) } : m))
  }, [machines, said])
  return { machines: withModels, waiting: takes && machines.length > 0 && !said }
}
