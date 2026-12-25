// `it look` and `it view`: what a display shows now, and bringing a part of it closer, scrolling
// it, pointing at something on it, showing the whole of it again, or going back to the pages.
//
// The backend passes the asking to the one display it is for, the site there does it, and what it
// says it did is printed. So what is printed is what that browser and the page in it said, and
// nothing is printed as done that the display did not answer for.
import { NOUN, parseJson, SCROLLS, type ScrollTo, TAKES, VIEW, type ViewBox, type ViewDoes } from '@it/protocol'
import { type Args, text } from './args'
import { api, backendTakes, call, live, Problem, translate } from './lib'

export const LOOK_USAGE = `look [--id <${NOUN.one}>] [--on "<display>" | --on-id <display-id>]`
export const VIEW_USAGE = `view zoom ["<thing>"] [--area x,y,width,height] [--by <times>] | view scroll "<thing>" | up | down | left | right | top | bottom [--by <windows>] | view point "<thing>" | view reset | view home | view reload  [--id <${NOUN.one}>] [--on "<display>" | --on-id <display-id>]`

export interface Asking {
  does: ViewDoes
  target?: string
  area?: ViewBox
  to?: ScrollTo
  by?: number
  slug?: string
}

/** Reads what a command line asks of a display, and refuses what no display could do. */
export function asking(cmd: 'look' | 'view', a: Args): Asking {
  const wrong = (message: string) => new Problem(message, 'invalid', `Usage: it ${cmd === 'look' ? LOOK_USAGE : VIEW_USAGE}`)
  const slug = text(a, 'id')
  const about = slug === undefined ? {} : { slug }
  if (cmd === 'look') {
    if (a._.length) throw wrong('`it look` takes no words after it.')
    return { does: 'look', ...about }
  }
  const [does, ...rest] = a._
  const words = rest.join(' ').trim()
  if (words.length > VIEW.target) throw wrong(`What to look for is ${VIEW.target} characters at most.`)
  let by: number | undefined
  if (text(a, 'by') !== undefined) {
    by = Number(text(a, 'by'))
    if (!(by > 0 && by <= VIEW.maxScale)) throw wrong(`--by is a number above 0, and ${VIEW.maxScale} at most.`)
    if (does !== 'zoom' && does !== 'scroll') throw wrong('--by goes with zoom and scroll.')
  }
  const said = text(a, 'area')
  let area: ViewBox | undefined
  if (said !== undefined) {
    const [x, y, width, height, ...more] = said.split(',').map((n) => (n.trim() === '' ? Number.NaN : Number(n)))
    if (more.length || ![x, y, width, height].every((n) => Number.isFinite(n)) || !(width! > 0 && height! > 0))
      throw wrong('--area is x,y,width,height in the pixels `it look` gives, with a width and a height above 0.')
    if (does !== 'zoom') throw wrong('--area goes with zoom.')
    if (words) throw wrong('Name a thing to zoom to, or give --area, and not both.')
    area = { x: x!, y: y!, width: width!, height: height! }
  }
  const with_ = { ...about, ...(by === undefined ? {} : { by }) }
  switch (does) {
    case 'zoom':
      return { does, ...with_, ...(area ? { area } : words ? { target: words } : {}) }
    case 'scroll':
      if (!words) return { does, to: 'down', ...with_ }
      return (SCROLLS as readonly string[]).includes(words) ? { does, to: words as ScrollTo, ...with_ } : { does, target: words, ...with_ }
    case 'point':
      if (!words) throw wrong('Say what to point at.')
      return { does, target: words, ...with_ }
    case 'reset':
    case 'home':
    case 'reload':
      if (words) throw wrong(`\`it view ${does}\` takes no words after it.`)
      if (does === 'home' && slug !== undefined) throw wrong(`\`it view home\` leaves the ${NOUN.one} that is shown, and takes no --id.`)
      return { does, ...with_ }
    default:
      throw wrong('Say what to do: zoom, scroll, point, reset, home or reload.')
  }
}

type Answered = { done: false } | { done: true; gone: true } | { done: true; ok: boolean; answer: string; page: { id: string; title: string } | null }

/** Why a display did not do what it was asked, in words an agent can act on. */
function whyNot(why: unknown, ask: Asking, display: string): Problem {
  if (why === 'not_found')
    return new Problem(
      `Nothing shown on the ${NOUN.one} goes by that name, so the display was left as it was.`,
      'not_found',
      '`it look` lists what is on it, each with a `ref` that names it exactly.',
    )
  if (why === 'no_page')
    return new Problem(`"${display}" shows no ${NOUN.one} now.`, 'not_found', `Name the ${NOUN.one} with --id, and it is shown there first.`)
  if (why === 'no_answer')
    return new Problem(
      `The ${NOUN.one} on "${display}" did not answer in time.`,
      'unavailable',
      ask.slug ? 'It may still be loading: ask again in a moment.' : 'It may still be loading, or not have loaded. `it look` says what is shown.',
    )
  return new Problem(`"${display}" could not do that.`, 'error')
}

/** Asks the display, waits for what it says, and gives that back as it is printed. */
export async function askDisplay(ask: Asking, where: { display?: string; displayId?: string }, waitMs: number = VIEW.waitMs): Promise<Record<string, unknown>> {
  if ((await backendTakes(TAKES.control)) === false)
    throw new Problem(
      'The It this machine reaches is of an earlier version, and cannot look at a display or move what it shows.',
      'invalid',
      'Update It there.',
    )
  const { control, display, displayId } = await call<{ control: string; display: string; displayId: string }>('mutation', api.control.ask, { ...ask, ...where })
  const client = live()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const came = await new Promise<Answered | null>((resolve, reject) => {
      timer = setTimeout(() => resolve(null), waitMs)
      client.onUpdate(
        api.control.answered,
        { control: control as never },
        (a: Answered) => {
          if (a.done) resolve(a)
        },
        reject,
      )
    }).catch(translate)
    if (came === null)
      throw new Problem(
        `"${display}" did not answer. It may be out of reach, or its tab still runs the site from before an update.`,
        'unavailable',
        'Ask the person to bring It to the front there, or to load it again.',
      )
    if (!came.done || 'gone' in came) throw new Problem(`Something else was asked of "${display}" before it did this.`, 'conflict', 'Ask again.')
    const answer = (parseJson(came.answer) ?? {}) as Record<string, unknown>
    if (!came.ok) throw whyNot(answer.why, ask, display)
    return { display, displayId, ...(came.page ? { page: came.page } : {}), ...answer }
  } finally {
    clearTimeout(timer)
    await client.close().catch(() => {})
  }
}
