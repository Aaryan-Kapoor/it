// The person's pages, each with whether its agent is at work and when that last said something.
//
// Both change far oftener than a page does. The backend tells each by itself (`artifacts.atWork`,
// `artifacts.spoken`), so that the list of every page is not sent again for them, and they are put
// back here, where whoever reads the list looks for them. Where the backend does not name
// `TAKES.lately`, the list holds them itself; and so it is asked for wherever either is not told.
import { TAKES } from '@it/protocol'
import { useMemo } from 'react'
import type { PageCardRow } from './grid-data'
import { api, useBackendTakes } from './lib'
import { useInParts, useKept } from './quietly'

type AtWork = Readonly<Record<string, { since: number; machineSeenAt: number | null }>>
type Spoken = Readonly<Record<string, number>>

/** The list with both put into it. A page neither says anything of stays the very one it was, and so does a list that neither changes. Exported for tests. */
export function joined(pages: PageCardRow[], atWork: AtWork, spoken: Spoken): PageCardRow[] {
  const now = pages.map((p) => {
    const its = atWork[p.id]
    const at = spoken[p.id]
    if (its === undefined && at === undefined) return p
    const work = its && { ...p.work, turn: { since: its.since, endedAt: null }, machineSeenAt: its.machineSeenAt }
    return { ...p, ...(at === undefined ? {} : { saidAt: at }), ...(work ? { work } : {}) }
  })
  return now.some((p, i) => p !== pages[i]) ? now : pages
}

const LIST = [api.artifacts.list, { lately: false }] as const
const AT_WORK = [api.artifacts.atWork, {}] as const
const SPOKEN = [api.artifacts.spoken, {}] as const
const PARTS = [LIST, AT_WORK, SPOKEN]

/**
 * Every page there is, as `artifacts.list` gives them, kept as they were last answered (`useKept`):
 * nothing until all it is made of is there, so that no card is drawn at rest for a moment while its
 * agent works.
 */
export function usePageList(without = false): PageCardRow[] | undefined {
  const apart = useBackendTakes(TAKES.lately)
  const rows = useKept(LIST[0], apart ? LIST[1] : 'skip', true) as PageCardRow[] | undefined
  const atWork = useKept(AT_WORK[0], apart ? AT_WORK[1] : 'skip', true)
  const spoken = useKept(SPOKEN[0], apart ? SPOKEN[1] : 'skip', true)
  // Where it is not told of every agent at work (null), the parts say too little, and the list is asked for whole
  const parts = useMemo(() => (atWork === null ? null : rows && atWork && spoken ? joined(rows, atWork, spoken) : undefined), [rows, atWork, spoken])
  return useInParts<PageCardRow[]>(api.artifacts.list, { apart, parts, of: PARTS, without })
}
