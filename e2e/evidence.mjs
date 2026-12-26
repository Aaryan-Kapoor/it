// What a failed run of the end-to-end suite leaves for whoever reads it afterwards, on a system
// they may not have themselves: what each tab showed as a check failed, and which checks a run
// that stopped early never made. It is words and no pictures, because e2e/logs.mjs reads
// everything that is kept, and a picture cannot be read for a code or a name.
import { ends, PRIVATE_MARK, redact } from './logs.mjs'

/** A code that pairs a browser or a machine, as the site shows it to be read: twenty characters of its alphabet, in fours. Words of four letters beside it are taken with it, so that none of it is left. */
const CODE = /(?<![a-z2-7])[a-z2-7]{4}(?: ?[a-z2-7]{4}){4,}(?![a-z2-7])/gi

/**
 * What a tab showed, on one line, as it may be printed: with every credential and code taken
 * out, and what a person or a page wrote as well. Where a name is one of `names`, only the name
 * is taken out of its sentence. Any other line that carries the mark is taken out whole.
 */
export function cleaned(text, { names = [], held = {} } = {}) {
  let out = String(text)
  for (const name of names) out = out.split(name).join('[a name]')
  return redact(out, held)
    .replace(CODE, '[a code]')
    .split('\n')
    .map((line) => (line.includes(PRIVATE_MARK) ? '[what a page or a person sent]' : line.replace(/\s+/g, ' ').trim()))
    .filter(Boolean)
    .join(' | ')
}

/**
 * What every open tab of these browsers shows, a line for the site and one for each frame in
 * it. A frame is asked by itself, since the site around it can read nothing of a page. A tab
 * that does not answer in `ms` is said not to, which is something to know as well.
 */
export async function onScreen(browsers, { ms = 3000, ...takenOut } = {}) {
  const answer = (asked) => {
    let timer
    const late = new Promise((resolve) => {
      timer = setTimeout(resolve, ms, '(it did not answer)')
    })
    return Promise.race([asked.catch((err) => `(it could not be read: ${err.message.split('\n')[0]})`), late]).finally(() => clearTimeout(timer))
  }
  const read = (frame) => frame.evaluate(() => document.body?.innerText ?? '')
  // Where a tab goes on to another address while it is read, what it shows there is told, and that it did
  const settled = (frame) =>
    read(frame).catch((err) => {
      if (!/Execution context was destroyed/.test(err.message)) throw err
      return read(frame).then((text) => `(it had just gone on to this) ${text}`)
    })
  const words = async (frame) => ends(cleaned(await answer(settled(frame)), takenOut), 900)
  const seen = async (frame) => (await answer(frame.frameElement().then((element) => element.isVisible()))) !== false
  const tabs = browsers.flatMap((browser, i) => browser.contexts().flatMap((context) => context.pages().map((tab) => ({ tab, i }))))
  const shown = await Promise.all(
    tabs.map(async ({ tab, i }) => {
      const main = tab.mainFrame()
      // The address without what follows `#` or `?`, where a code may stand
      const at = cleaned(tab.url().replace(/[?#].*/s, ''), takenOut)
      const inside = tab.frames().filter((frame) => frame !== main)
      const [site, ...frames] = await Promise.all([words(main), ...inside.map(async (frame) => [await seen(frame), await words(frame)])])
      return [
        `browser ${i + 1}, ${at}: ${site || '(nothing)'}`,
        ...frames.map(([visible, said]) => `    a frame in it${visible ? '' : ', not shown'}: ${said || '(no words)'}`),
      ]
    }),
  )
  return shown.flat()
}

/**
 * Which checks a run that stopped in the part `stoppedIn` never made, read from the run's own
 * text: the names of those left in that part, and each later part with how many it has. `made`
 * is the names of the checks that were made. Some may be checks this run would have skipped.
 * `without` names the functions this run was not to call at all, by how their names begin: what
 * is in them belongs to another run, and is not said to be missing from this one.
 */
export function neverMade(source, made, stoppedIn, without = []) {
  const NAME = /(?<![.\w])check\(\s*(?:(['`])((?:\\.|(?!\1).)*)\1)?/g
  const theirs = (name) => without.some((begins) => name.startsWith(begins))
  const parts = source
    .replace(/^(?:async )?function (\w+)\([\s\S]*?^}$/gm, (whole, name) => (theirs(name) ? '' : whole))
    .split(/^\s*section\('/m)
    .slice(1)
    .map((text) => ({ title: text.slice(0, text.indexOf("')")), checks: [...text.matchAll(NAME)].map((m) => m[2]?.replace(/\\(.)/g, '$1')) }))
  const at = parts.findIndex((part) => part.title === stoppedIn)
  const done = new Set(made)
  return {
    here: (parts[at]?.checks ?? []).filter((name) => name && !name.startsWith('the run finished (') && !done.has(name)),
    later: parts.slice(at + 1).map(({ title, checks }) => ({ title, checks: checks.length })),
  }
}
