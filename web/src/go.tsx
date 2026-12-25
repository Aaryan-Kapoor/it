// A link to another part of the site.
import type { ComponentProps } from 'react'
import { navigate } from './lib'

/**
 * Whether a press on a link is the browser's to answer, and not the site's: one with Ctrl, ⌘, Shift
 * or Alt opens as the browser opens a link so, in a new tab or window or as a download, and this
 * tab stays where it is.
 */
export const opensApart = (e: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean; button: number }): boolean =>
  e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.button !== 0

/** A link to another part of the site, which goes there without loading the site afresh. `onGo` is called as this tab goes, and not where another is opened. */
export function Go({ href, onGo, ...rest }: { href: string; onGo?: () => void } & Omit<ComponentProps<'a'>, 'href' | 'onClick'>) {
  return (
    <a
      {...rest}
      href={href}
      onClick={(e) => {
        if (opensApart(e)) return
        e.preventDefault()
        onGo?.()
        navigate(href)
      }}
    />
  )
}
