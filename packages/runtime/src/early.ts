// A press on a button that came before the page could hear it, which the site then says to the person.
//
// A browser draws a page as it reads it, and runs a script when it comes to it. So a button can be
// on the screen, and be pressed, before the script further down that gives it something to do has
// run. Such a press does nothing, and nobody would be told. Nothing is done with it here: it goes
// its way as it is, and no press is stopped or made. The site is only told that there was one.
//
// Whether anything hears a press is known, since this script is the first of the page and sees who
// begins to listen. Where it is not certain that nothing does, nothing is told.

const BUTTON = 'button, input[type="button"], [role="button"]'
/** What the browser itself does something with: what a press may lie in, and what may lie in a button or be one. */
const LIES_IN = 'a, area, label, summary, [aria-disabled="true"]'
const ITS_OWN =
  'input:not([type="button"], [type="submit"]), select, option, textarea, details, audio, video, iframe, [popovertarget], [commandfor], [type="reset"], [form], [contenteditable]'
/** What a page may hear a press by, or do something at as the mouse, a finger or the keyboard comes to the button. */
const HEARD_BY = /^((dbl|aux)?click|submit|(pointer|mouse|touch|focus|key).*)$/

/** Calls `tell` for each press of a button that nothing hears while the page is still being read. To be called once It's own script has begun to listen, which is no part of the page. */
export function pressedEarly(tell: () => void): void {
  if (document.readyState !== 'loading') return
  /** What has been given a listener by which it may hear a press. One that was taken away again still counts. */
  const listening = new WeakSet<object>()
  const hears = (on: EventTarget): boolean => {
    if (listening.has(on)) return true
    for (const name in on)
      if (name.startsWith('on') && HEARD_BY.test(name.slice(2)))
        if ((on instanceof Element && on.hasAttribute(name)) || (on as unknown as Record<string, unknown>)[name])
          // One written in the page is only looked for: read, it would be told as an error now where it is no script
          return true
    return false
  }
  const pressed = (e: MouseEvent) => {
    const way = e.composedPath()
    const on = way[0]
    const button = on instanceof Element ? on.closest(BUTTON) : null
    if (!e.isTrusted || !(on instanceof Element) || !button || on.closest(LIES_IN)) return
    for (let at: Element | null = on; at; at = at === button ? null : at.parentElement) if (at.matches(ITS_OWN)) return
    // One that sends a form is the browser's to send
    if ((button as HTMLButtonElement).form || way.some(hears)) return
    // Pressed on itself with no words to be seen, it may have a root inside that nobody sees into
    if (on === button && !button.matches('button, input') && !(button as HTMLElement).innerText?.trim()) return
    tell()
  }
  const proto = EventTarget.prototype
  const listen = proto.addEventListener
  const noting = {
    // With the name and as many arguments as the browser's own, and handed on as it was called, so that a wrong call fails as it would
    addEventListener(this: EventTarget | undefined, kind: string, _heard: unknown): void {
      const on = this ?? window
      if (HEARD_BY.test(kind)) {
        listening.add(on)
        // It's own script listens in every root that a script makes, so what has a closed one is known too
        if (on instanceof ShadowRoot) listening.add(on.host)
      }
      // biome-ignore lint/complexity/noArguments: how many there were is part of the call
      listen.apply(this as EventTarget, arguments as unknown as Parameters<typeof listen>)
    },
  }.addEventListener as typeof listen
  // A page may have frozen what this is put on, and is then left as it is
  const put = (is: typeof listen) => {
    try {
      proto.addEventListener = is
    } catch {}
  }
  listen.call(window, 'click', pressed as EventListener, true)
  put(noting)
  // After whatever hears that the page has been read, which may be what gives a button something to do
  listen.call(document, 'DOMContentLoaded', () => {
    setTimeout(() => window.removeEventListener('click', pressed, true))
    // Unless the page has put one of its own around it meanwhile
    if (proto.addEventListener === noting) put(listen)
  })
}
