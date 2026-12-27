import { useEffect, useRef, useState } from 'react'
import { Button } from '@/ui/button'

const minute = 60_000
/** In minutes: how often an open page asks for a new version. */
const hour = 60

/** Has the browser keep the program on this machine (src/sw.ts), and tells when there is a new version of it. */
export function NewVersion() {
  const [isTold, setTold] = useState(false)
  const registration = useRef<ServiceWorkerRegistration>(undefined)
  /** Somebody pressed in this tab. The other tabs may hold unsaved work, and stay as they are. */
  const isMine = useRef(false)

  useEffect(() => {
    // Browsers have it on HTTPS and localhost only. Elsewhere the program works as without it.
    const workers = navigator.serviceWorker as ServiceWorkerContainer | undefined
    if (!import.meta.env.PROD || !workers) return
    const over = new AbortController()
    const { signal } = over
    let waited = 0
    /** How many times in a row it failed, and how many times to ask again soon. */
    let tries = 0
    let soon = 0
    let hadOne = false
    const timer = setInterval(() => {
      if (++waited < (soon ? 1 : hour)) return
      soon = Math.max(0, soon - 1)
      void ask(workers)
    }, minute)
    void ask(workers)
    return () => {
      over.abort()
      clearInterval(timer)
    }

    async function ask(from: ServiceWorkerContainer) {
      waited = 0
      const before = registration.current
      try {
        if (before?.active) return void await before.update()
        const here = await from.register('/sw.js')
        if (here !== before && !signal.aborted) follow(here, from)
      } catch {
        // The browser may refuse, or the server may be down. Then the version that is here stays.
        if (!before?.active) fail()
      }
    }

    /** Twice in the next two minutes, then every hour, whatever comes of it: a full disk stays full. */
    function fail() {
      if (++tries === 1) soon = 2
    }

    function follow(here: ServiceWorkerRegistration, from: ServiceWorkerContainer) {
      // The browser gives another one when the first version could not be kept.
      const isFirst = !registration.current
      registration.current = here
      const tell = () => { if (here.waiting && here.active) setTold(true) }
      let next: ServiceWorker | null = null
      const watch = () => {
        // The browser tells of it again when it was there already.
        if (!here.installing || here.installing === next) return
        const it = next = here.installing
        let isKept = false
        it.addEventListener('statechange', () => {
          isKept ||= it.state !== 'redundant'
          if (isKept) tries = soon = 0
          else fail()
          tell()
        }, { signal })
      }
      here.addEventListener('updatefound', watch, { signal })
      watch()
      tell()
      if (!isFirst) return
      hadOne = !!here.active
      from.addEventListener('controllerchange', () => {
        if (isMine.current) {
          isMine.current = false
          location.reload()
        } else if (hadOne) setTold(true)
        hadOne = true
      }, { signal })
    }
  }, [])

  function change() {
    const next = registration.current?.waiting
    // Another tab has changed it already.
    if (!next) return location.reload()
    isMine.current = true
    next.postMessage('take over', [])
  }

  if (!isTold) return null
  return (
    <div role="status" className="fixed inset-x-4 bottom-20 z-40 mx-auto flex max-w-[30rem] flex-col gap-3 rounded-lg border bg-card p-4 text-card-foreground shadow-lg md:right-4 md:bottom-4 md:left-auto">
      <p className="font-display font-semibold">มีโปรแกรมรุ่นใหม่</p>
      <p>กดเปลี่ยนแล้วแท็บนี้จะโหลดใหม่ บันทึกงานที่ค้างในแท็บนี้ก่อน แท็บอื่นใช้รุ่นเดิมต่อจนกว่าจะกดที่แท็บนั้น</p>
      <div className="flex flex-wrap gap-2">
        <Button onClick={change}>เปลี่ยนรุ่น</Button>
        <Button variant="outline" onClick={() => setTold(false)}>ไว้ก่อน</Button>
      </div>
    </div>
  )
}
