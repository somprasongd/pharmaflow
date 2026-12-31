import { useEffect, useRef, useState } from 'react'
import { newKey } from '@/local/new-key'
import { returnStore, type Untold } from '@/local/return-store'
import { openStore, type Failed } from '@/local/store'
import type { Returns } from '@/ui/return-told'

type Store = ReturnType<typeof returnStore>

/** What this device asked for and nobody was told of, as it is now. */
export function useReturns(isOn: boolean): Returns {
  const [is, setIs] = useState<Untold[] | Failed>()
  const store = useRef<Store>(undefined)
  useEffect(() => {
    if (!isOn) return
    const opened = openStore()
    const its = store.current = returnStore(opened)
    let last = 0
    const stop = its.watch(() => { const n = ++last; void its.untold().then((now) => { if (n === last) setIs(now) }) })
    return () => { last = -1; stop(); store.current = undefined; opened.db.close() }
  }, [isOn])
  const failed = is && 'is' in is ? is : undefined
  return { store: () => store.current, untold: failed ? undefined : is as Untold[] | undefined, failed, newKey }
}
