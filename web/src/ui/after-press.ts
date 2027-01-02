import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react'

/** In milliseconds. A press sooner is the second one of a double click or of two Enters, meant for what was there before. */
const quickestReader = 600

/** Whether what somebody has to read before the next press came only just now. news: it, or nothing. */
export function useTooSoon(news: unknown) {
  const cameAt = useRef(-Infinity)
  useLayoutEffect(() => { cameAt.current = news ? performance.now() : -Infinity }, [news])
  return () => performance.now() - cameAt.current < quickestReader
}

/** The page is closed or the screen is locked: another person may use the device by now, so nothing more is sent. */
export function useGone() {
  const isGone = useRef(false)
  useLayoutEffect(() => { isGone.current = false; return () => { isGone.current = true } }, [])
  return isGone
}

/** When something came of a press, the focus goes to the field that is wrong, or to what is said. Only then, and not away from where somebody went or types meanwhile. */
export function useAnswerFocus(form: RefObject<HTMLElement | null>, notice: RefObject<HTMLElement | null>) {
  const [came, setCame] = useState<{ mayMove: boolean }>()
  const isTyping = useRef(false)
  const from = useRef<Element>(null)
  useEffect(() => {
    if (!came) return
    // Not what it gives back: in Chrome that is a promise, and React would call it.
    if (!came.mayMove) { notice.current?.scrollIntoView({ block: 'nearest' }); return }
    // One with data-warns is only to be looked at, and stops nothing.
    const field = form.current?.querySelector<HTMLElement>('[aria-invalid=true]:not([data-warns])')
    if (field) field.focus()
    else notice.current?.focus()
  }, [came, form, notice])
  return {
    onKeyDownCapture: ({ key }: KeyboardEvent) => { if (key !== 'Enter') isTyping.current = true },
    pressed: () => { isTyping.current = false; from.current = document.activeElement },
    // The button that was pressed may be gone by now, and the focus with it.
    answered: () => setCame({ mayMove: !isTyping.current && (document.activeElement === from.current || document.activeElement === document.body) }),
  }
}
