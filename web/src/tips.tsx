// Tips said after a pause over anything that carries `data-tip`, beside it or under it, and never
// on a touch. Whatever draws such things draws what this gives once.
import { type ReactNode, useEffect, useRef, useState } from 'react'

const phone = () => typeof matchMedia === 'function' && matchMedia('(max-width: 720px)').matches

/** The tip to draw now, or nothing. */
export function useTips(): ReactNode {
  const [tip, setTip] = useState<{ text: string; x: number; y: number; on: boolean } | null>(null)
  const el = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let over: Element | null = null
    const hide = () => {
      clearTimeout(timer)
      over = null
      setTip(null)
    }
    const move = (e: MouseEvent) => {
      const t = e.target instanceof Element ? e.target.closest('[data-tip]') : null
      if (t === over) return
      hide()
      if (!t || t.getAttribute('aria-expanded') === 'true' || phone()) return
      over = t
      timer = setTimeout(() => {
        if (over !== t || !t.isConnected) return
        const r = t.getBoundingClientRect()
        const side = t.getAttribute('data-side') === 'right'
        setTip({
          text: t.getAttribute('data-tip') ?? '',
          x: side ? r.right + 10 : r.left + r.width / 2,
          y: side ? r.top + r.height / 2 : r.bottom + 8,
          on: side,
        })
      }, 500)
    }
    document.addEventListener('mouseover', move)
    document.addEventListener('mousedown', hide, true)
    document.addEventListener('keydown', hide, true)
    document.addEventListener('scroll', hide, true)
    return () => {
      hide()
      document.removeEventListener('mouseover', move)
      document.removeEventListener('mousedown', hide, true)
      document.removeEventListener('keydown', hide, true)
      document.removeEventListener('scroll', hide, true)
    }
  }, [])
  // Kept inside the window, measured once it is drawn
  useEffect(() => {
    const t = el.current
    if (!t || !tip) return
    const w = t.offsetWidth
    const h = t.offsetHeight
    const x = tip.on ? tip.x : tip.x - w / 2
    const y = tip.on ? tip.y - h / 2 : tip.y + h > innerHeight - 8 ? tip.y - h - 16 : tip.y
    t.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, x))}px`
    t.style.top = `${Math.max(8, y)}px`
    t.classList.add('is-on')
  }, [tip])
  if (!tip) return null
  const [first, ...rest] = tip.text.split('\n')
  return (
    <div className="hm-tip" ref={el} role="tooltip">
      {first}
      {rest.length > 0 && <small>{rest.join('\n')}</small>}
    </div>
  )
}
