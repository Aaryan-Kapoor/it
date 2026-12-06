// The switcher: from anywhere on the site, one list over every workspace, page, machine and screen.
// It filters as the person types, underlines what matched, moves with the arrows and opens with
// Enter. With nothing typed it shows the five workspaces that matter most and everything else
// whole; with something typed it also offers to start an agent with those words.
import { NOUN, TAKES } from '@it/protocol'
import { useQuery } from 'convex/react'
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react'
import { AppMark, appName } from './appmark'
import { Glyph, type GlyphName } from './glyphs'
import { Context, RowStatus, rowTip } from './home'
import {
  awake,
  clock,
  type DisplayRow,
  findIn,
  type MachineRow,
  ordered,
  type PageRow,
  type ScreenRow,
  screenOf,
  seeAll,
  systemName,
  troubleOf,
  type WorkspaceRow,
  whenAgo,
} from './home-data'
import { api, displayKey, navigate, serverNow, useBackendTakes } from './lib'
import { useDialogKeys } from './overlay'
import { handToBox, usePhone } from './startbox'

interface Item {
  id: string
  icon: ReactNode
  title: string
  marks: [number, number][]
  context: ReactNode
  right?: ReactNode
  /** What the pointer resting on it says, where the row says it in a word or a dot alone. */
  tip?: string
  run: () => void
}
interface Group {
  label: string
  /** How many there are in all, said beside the label while the list shows only some. */
  of?: number
  items: Item[]
}

/** A name with the letters that matched underlined. */
function Marked({ text, marks }: { text: string; marks: [number, number][] }) {
  if (!marks.length) return <>{text}</>
  const out: ReactNode[] = []
  let at = 0
  for (const [a, b] of marks) {
    if (a > at) out.push(text.slice(at, a))
    out.push(<mark key={a}>{text.slice(a, b)}</mark>)
    at = b
  }
  out.push(text.slice(at))
  return <>{out}</>
}

const icon = (name: GlyphName) => <Glyph name={name} size={16} />

export function Switcher({ owner, pages, onClose, startable }: { owner: boolean; pages: PageRow[]; onClose: () => void; startable: boolean }) {
  const workspaces = useQuery(api.workspaces.list, startable ? {} : 'skip') as WorkspaceRow[] | undefined
  const screensKnown = useBackendTakes(TAKES.screens)
  const screens = useQuery(api.displays.screens, owner && screensKnown ? { key: displayKey() } : 'skip') as ScreenRow[] | undefined
  const listed = useQuery(api.displays.list, owner && !screensKnown ? {} : 'skip') as DisplayRow[] | undefined
  const displays = screensKnown ? screens?.map(screenOf) : listed
  const machines = useQuery(api.machines.list, owner ? {} : 'skip') as MachineRow[] | undefined
  const phone = usePhone()
  const [typed, setTyped] = useState('')
  const [at, setAt] = useState(0)
  const id = useId()
  const panel = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  useDialogKeys(panel, onClose)

  const groups = useMemo(() => {
    const now = serverNow()
    const q = typed.trim()
    const go = (to: string) => () => {
      onClose()
      navigate(to)
    }
    const home = machines?.find((m) => m.runsIt)?.id ?? null
    const out: Group[] = []
    const rows = ordered(seeAll(workspaces ?? [], now))
    const ws = findIn(
      rows,
      q,
      (x) => x.s.w.title,
      (x) => [x.s.w.folder, x.s.w.machine.id === home ? '' : (x.s.w.machine.name ?? '')],
      q ? 8 : 5,
    )
    if (ws.length)
      out.push({
        label: 'Workspaces',
        of: q ? undefined : rows.length,
        items: ws.map((f) => ({
          id: `w-${f.item.s.w.key}`,
          icon: <AppMark harness={f.item.s.w.harness} via={f.item.s.w.via} size={16} />,
          title: f.item.s.w.title,
          marks: f.marks,
          context: <Context w={f.item.s.w} home={home} />,
          right: <RowStatus r={f.item.r} now={now} />,
          // The same words the workspace's row in the sidebar says, so that a dot alone is said in words here too
          tip: rowTip(f.item.s, now),
          run: go(`/w/${f.item.s.w.key}`),
        })),
      })
    const own = [...pages].filter((p) => !p.workspace).sort((a, b) => b.updatedAt - a.updatedAt)
    const ps = findIn(
      own,
      q,
      (p) => p.title,
      () => [],
      q ? 8 : own.length,
    )
    if (ps.length)
      out.push({
        label: NOUN.Many,
        items: ps.map((f) => ({
          id: `p-${f.item.id}`,
          icon: icon('page'),
          title: f.item.title,
          marks: f.marks,
          context: f.item.agent ? `From ${appName(f.item.agent)}’s own window` : 'From an agent’s own window',
          right: (
            <span className="hm-row-st">
              <time>{clock(now - f.item.updatedAt)}</time>
            </span>
          ),
          run: go(`/p/${f.item.slug}`),
        })),
      })
    if (owner) {
      const trouble = machines ? troubleOf(machines, now) : null
      const ms = findIn(
        machines ?? [],
        q,
        (m) => m.name,
        (m) => [systemName(m.system)],
        8,
      )
      if (ms.length)
        out.push({
          label: 'Machines',
          items: ms.map((f) => {
            const n = trouble?.byMachine.get(f.item.id) ?? 0
            return {
              id: `m-${f.item.id}`,
              icon: icon('laptop'),
              title: f.item.name,
              marks: f.marks,
              context: [systemName(f.item.system), f.item.runsIt ? 'It runs here' : ''].filter(Boolean).join(' · '),
              right: n ? (
                <span className="hm-row-st">
                  <span className="hm-st hm-st-amber">
                    <i />
                    {n === 1 ? '1 app needs a look' : `${n} apps need a look`}
                  </span>
                </span>
              ) : undefined,
              run: go('/machines'),
            }
          }),
        })
      const shown = (displays ?? []).filter((d) => d.paired !== false)
      const ds = findIn(
        shown,
        q,
        (d) => d.name,
        () => [],
        8,
      )
      if (ds.length)
        out.push({
          label: 'Screens',
          items: ds.map((f) => {
            const d = f.item
            const isAwake = d.here || awake(d, now)
            return {
              id: `d-${d.id}`,
              icon: icon('display'),
              title: d.here ? `${d.name}, this browser` : d.name,
              marks: f.marks,
              context: d.here
                ? 'You are here'
                : d.lockedTo
                  ? `Locked to ${d.lockedTo.title}`
                  : !isAwake
                    ? `Asleep, seen ${whenAgo(d.lastSeenAt, now)}`
                    : d.showing
                      ? `Showing ${d.showing.title}`
                      : 'Open now',
              run: go('/displays'),
            }
          }),
        })
      if (q) {
        const to = findIn(
          [
            ['Pages', 'grid', '/pages'],
            ['Machines', 'laptop', '/machines'],
            ['Displays', 'display', '/displays'],
          ] as const,
          q,
          (x) => x[0],
          () => [],
        )
        if (to.length)
          out.push({
            label: 'Go to',
            items: to.map((f) => ({
              id: `go-${f.item[2]}`,
              icon: icon(f.item[1]),
              title: f.item[0],
              marks: f.marks,
              context: 'Open the page',
              run: go(f.item[2]),
            })),
          })
        if (startable)
          out.push({
            label: 'Start',
            items: [
              {
                id: 'start',
                icon: icon('plus'),
                title: `Start an agent with “${q}”`,
                marks: [],
                context: '',
                run: () => {
                  onClose()
                  navigate('/')
                  handToBox(q)
                },
              },
            ],
          })
      }
    }
    return out
  }, [workspaces, pages, displays, machines, typed, owner, startable, onClose])
  const items = groups.flatMap((g) => g.items)
  const active = Math.min(at, Math.max(0, items.length - 1))
  // The row that has the highlight stays in view, and the list starts at its top
  useEffect(() => {
    if (active === 0) list.current?.scrollTo?.({ top: 0 })
    else list.current?.querySelector(`[data-at="${active}"]`)?.scrollIntoView?.({ block: 'nearest' })
  }, [active])
  const move = (by: number) => items.length && setAt((active + by + items.length) % items.length)
  const named = (n: number) => `${id}-${n}`
  let n = 0
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a press on the scrim around the box closes it
    <div className="sw-wrap" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={panel} tabIndex={-1} className="sw" role="dialog" aria-modal="true" aria-label="Go to">
        <div className="sw-in">
          <Glyph name="search" size={17} />
          <input
            // biome-ignore lint/a11y/noAutofocus: opened by the person a moment ago, to type in
            autoFocus
            placeholder={
              phone ? 'Search' : startable ? (owner ? 'Go to a workspace, page, machine or screen' : `Go to a workspace or ${NOUN.one}`) : `Find a ${NOUN.one}`
            }
            aria-label="Go to"
            role="combobox"
            aria-expanded="true"
            aria-controls={`${id}-list`}
            aria-autocomplete="list"
            aria-activedescendant={items.length ? named(active) : undefined}
            autoComplete="off"
            spellCheck={false}
            value={typed}
            onChange={(e) => {
              setTyped(e.target.value)
              setAt(0)
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown' || (e.key === 'Tab' && !e.shiftKey)) move(1)
              else if (e.key === 'ArrowUp' || (e.key === 'Tab' && e.shiftKey)) move(-1)
              else if (e.key === 'Enter') items[active]?.run()
              else return
              e.preventDefault()
              e.stopPropagation()
            }}
          />
          <kbd>esc</kbd>
          <button type="button" className="sw-cancel" onClick={onClose}>
            Cancel
          </button>
        </div>
        <span className="sr-only" role="status">
          {items.length === 0 && typed.trim() ? `Nothing matches “${typed.trim()}”` : ''}
        </span>
        <div className="sw-list" role="listbox" id={`${id}-list`} aria-label="Results" ref={list}>
          {items.length === 0 && <div className="sw-none">{typed.trim() ? `Nothing matches “${typed.trim()}”.` : 'Nothing here yet.'}</div>}
          {groups.map((g) => (
            <div key={g.label} role="presentation">
              <div className="sw-g" role="presentation">
                <span>{g.label}</span>
                {g.of !== undefined && g.of > g.items.length && (
                  <i>
                    {g.items.length} of {g.of}
                  </i>
                )}
              </div>
              {g.items.map((it) => {
                const at = n++
                return (
                  // biome-ignore lint/a11y/useKeyWithClickEvents: the field takes the keys for the whole list
                  <div
                    key={it.id}
                    id={named(at)}
                    data-at={at}
                    className={`sw-i${at === active ? ' is-active' : ''}`}
                    role="option"
                    tabIndex={-1}
                    aria-selected={at === active}
                    title={it.tip}
                    onMouseMove={() => at !== active && setAt(at)}
                    onClick={() => it.run()}
                  >
                    {it.icon}
                    <span className="sw-t">
                      <Marked text={it.title} marks={it.marks} />
                    </span>
                    <span className="sw-c">{it.context}</span>
                    {it.right ?? <span className="hm-row-st" />}
                    <Glyph name="ret" size={14} className="sw-ret" />
                  </div>
                )
              })}
            </div>
          ))}
        </div>
        <div className="sw-foot">
          <span className="hm-k">
            <kbd>↑</kbd>
            <kbd>↓</kbd> move
          </span>
          <span className="hm-k">
            <kbd>↵</kbd> open
          </span>
        </div>
      </div>
    </div>
  )
}
