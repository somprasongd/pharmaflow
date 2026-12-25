import { useEffect, useRef } from 'react'
import { stayActive } from '@/api/org'
import { lastUse, read, write } from './between-tabs'

const tellEvery = 30_000
// Both clocks: one may stop while the machine sleeps, the other moves when somebody sets it.
const now = () => ({ steady: performance.now(), wall: Date.now() })
const since = (then: ReturnType<typeof now>) => Math.max(performance.now() - then.steady, Date.now() - then.wall)

/** Tells the server when somebody presses or touches, and calls onIdle when nobody did for idleSeconds. */
export function useActivity(idleSeconds: number, onIdle: () => void) {
  const lock = useRef(onIdle)
  useEffect(() => { lock.current = onIdle })
  // Another lock time does not begin to count anew.
  const last = useRef<ReturnType<typeof now>>(undefined)
  useEffect(() => {
    let used = last.current ??= now()
    let told: typeof used | undefined
    function isOver() {
      if (since(used) < idleSeconds * 1000) return false
      // The same person may work in another tab. A time in the future is from before somebody set the clock.
      const wall = Number(read(lastUse))
      const ago = Date.now() - wall
      if (ago >= 0 && ago < idleSeconds * 1000) {
        used = last.current = { steady: performance.now() - ago, wall }
        return false
      }
      clearInterval(timer)
      lock.current()
      return true
    }
    function use(event: Event) {
      // The timers may not have run yet when the machine wakes up. Then this key is of somebody new.
      if ((event instanceof KeyboardEvent && event.repeat) || isOver()) return
      used = last.current = now()
      write(lastUse, `${used.wall}`)
      if (told && since(told) < tellEvery) return
      const mine = told = used
      const failed = () => { if (told === mine) told = undefined }
      stayActive({}).then(({ status }) => { if (status >= 300) failed() }, failed)
    }
    const timer = setInterval(isOver, 1000)
    addEventListener('keydown', use, true)
    addEventListener('pointerdown', use, true)
    document.addEventListener('visibilitychange', isOver)
    return () => {
      clearInterval(timer)
      removeEventListener('keydown', use, true)
      removeEventListener('pointerdown', use, true)
      document.removeEventListener('visibilitychange', isOver)
    }
  }, [idleSeconds])
}
