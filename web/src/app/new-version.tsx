import { useEffect, useRef, useState } from 'react'
import { Button } from '@/ui/button'

const askEvery = 3600_000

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
    // The browser may refuse, or the server may be down. Then the version that is here stays.
    watch(workers).catch(() => {})
    return () => over.abort()

    async function watch(from: ServiceWorkerContainer) {
      const here = await from.register('/sw.js')
      if (signal.aborted) return
      registration.current = here
      const tell = () => { if (here.waiting && here.active) setTold(true) }
      const follow = () => here.installing?.addEventListener('statechange', tell, { signal })
      here.addEventListener('updatefound', follow, { signal })
      follow()
      tell()
      let hadOne = !!here.active
      from.addEventListener('controllerchange', () => {
        if (isMine.current) {
          isMine.current = false
          location.reload()
        } else if (hadOne) setTold(true)
        hadOne = true
      }, { signal })
      const timer = setInterval(() => { here.update().catch(() => {}) }, askEvery)
      signal.addEventListener('abort', () => clearInterval(timer))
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
