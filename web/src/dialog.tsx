// The one box every dialog of the site is built to, and a button that copies what is beside it.
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { copy, IconCopy } from './brand'
import { useDialogKeys } from './overlay'

/**
 * A dialog over whatever is on screen. It opens with a small word that says what it is about
 * and a title under it. Escape closes it, and so does a click outside the box.
 */
export function Dialog({
  eyebrow,
  title,
  onClose,
  children,
  className = '',
}: {
  eyebrow: string
  title: string
  onClose: () => void
  children: ReactNode
  className?: string
}) {
  // Drawn hidden and shown a moment later, so that it eases in
  const [shown, setShown] = useState(false)
  const panel = useRef<HTMLDivElement>(null)
  useDialogKeys(panel, onClose)
  useEffect(() => {
    const timer = requestAnimationFrame(() => setShown(true))
    return () => cancelAnimationFrame(timer)
  }, [])
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape closes it, wherever the keyboard is
    // biome-ignore lint/a11y/noStaticElementInteractions: the box itself is the dialog
    <div className={`modal-overlay${shown ? ' modal-overlay--visible' : ''}`} onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={panel} tabIndex={-1} className={`modal-panel ${className}`} role="dialog" aria-modal="true" aria-label={title}>
        <button type="button" className="modal-close" aria-label="Close" onClick={onClose}>
          ×
        </button>
        <div className="modal-eyebrow">{eyebrow}</div>
        <h2 className="modal-title">{title}</h2>
        {children}
      </div>
    </div>
  )
}

/**
 * A command's words with a place to break after each slash, so that a long address goes onto the
 * next line a part at a time rather than at any letter. The words themselves are unchanged, and
 * so is what is copied.
 */
function breakable(text: string): ReactNode[] {
  const out: ReactNode[] = []
  let at = 0
  for (const part of text.split(/(?<=\/)/)) {
    // Each break is known by where it falls in the words, which no other break shares
    if (at > 0) out.push(<wbr key={`at-${at}`} />)
    out.push(part)
    at += part.length
  }
  return out
}

/**
 * Something to copy, in letters of one width, with the button that copies it. `prompt` puts the
 * shell's prompt before it, `$` or the one it names. With a `title`, the title and the button
 * have a line of their own over it, and the words the whole width under them, which is how a
 * long command is shown whole.
 */
export function Copyable({ text, label = 'Copy', prompt = false, title }: { text: string; label?: string; prompt?: boolean | string; title?: string }) {
  const [said, setSaid] = useState('')
  const button = (
    <button
      type="button"
      className="copyable-btn"
      onClick={async () => {
        setSaid((await copy(text)) ? 'Copied' : 'Copy failed')
        setTimeout(() => setSaid(''), 1600)
      }}
    >
      <IconCopy />
      {said || label}
    </button>
  )
  const words = (
    <>
      {prompt && <span className="copyable-prompt">{prompt === true ? '$' : prompt}</span>}
      <code className="copyable-text">{breakable(text)}</code>
    </>
  )
  if (title)
    return (
      <div className="copyable copyable--titled">
        <div className="copyable-head">
          <span className="copyable-title">{title}</span>
          {button}
        </div>
        <div className="copyable-body">{words}</div>
      </div>
    )
  return (
    <div className="copyable">
      {words}
      {button}
    </div>
  )
}
