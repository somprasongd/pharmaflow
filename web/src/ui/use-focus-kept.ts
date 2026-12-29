import { useEffect, useRef, type RefObject } from 'react'

/** Call it with a press. When the button goes with what comes of it, the focus goes to instead, and the keyboard is not lost. */
export function useFocusKept(instead: RefObject<HTMLElement | null>, options?: FocusOptions) {
  const pressed = useRef<Element>(null)
  // After every render: nobody knows with which one the button goes.
  useEffect(() => {
    if (!pressed.current || pressed.current.isConnected) return
    pressed.current = null
    if (!document.activeElement || document.activeElement === document.body) instead.current?.focus(options)
  })
  return () => { pressed.current = document.activeElement }
}
