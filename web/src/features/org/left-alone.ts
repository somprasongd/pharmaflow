import { useEffect, useRef } from 'react'

const leftAfter = 120_000

/** Calls onLeft when nobody pressed or touched for two minutes and nothing is being sent. Only for a locked screen:
 *  nobody is at work, so neither the server nor the other tabs are told. */
export function useLeftAlone(isBusy: () => boolean, onLeft: () => void) {
  const now = useRef({ isBusy, onLeft })
  useEffect(() => { now.current = { isBusy, onLeft } })
  useEffect(() => {
    let used = Date.now()
    function isLeft() {
      // Either way: somebody may set the clock back.
      if (Math.abs(Date.now() - used) < leftAfter) return false
      if (!now.current.isBusy()) now.current.onLeft()
      return true
    }
    function use(event: Event) {
      if (!isLeft()) return void (used = Date.now())
      // The first key after a sleep, before the timer. It must not complete what the last person typed.
      event.preventDefault()
      event.stopImmediatePropagation()
    }
    const timer = setInterval(isLeft, 1000)
    const stop = new AbortController()
    for (const type of ['keydown', 'pointerdown']) addEventListener(type, use, { capture: true, signal: stop.signal })
    return () => { clearInterval(timer); stop.abort() }
  }, [])
}
