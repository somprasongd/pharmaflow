import { useEffect, useState } from 'react'

/** Long enough that a word is typed in one go, and too short to be noticed. */
const moment = 250

/** What was typed, once somebody stops typing for a moment. */
export function usePaused(typed: string, pause = moment) {
  const [q, setQ] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => setQ(typed.trim()), pause)
    return () => clearTimeout(timer)
  }, [typed, pause])
  return q
}
