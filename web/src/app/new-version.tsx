import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Button } from '@/ui/button'
import { useFocusKept } from '@/ui/use-focus-kept'
import { isOtherVersion } from './page-version'

const minute = 60_000
/** In minutes: how often an open page asks for a new version, and how long "later" is. */
const hour = 60

const steps = {
  changing: ['กำลังเปลี่ยนรุ่น', 'แท็บนี้จะโหลดใหม่เองในไม่กี่วินาที'],
  stuck: ['ยังเปลี่ยนรุ่นไม่ได้', 'บันทึกงานที่ค้างในทุกแท็บ แล้วปิดโปรแกรมทุกแท็บแล้วเปิดใหม่ ระหว่างนี้ใช้รุ่นเดิมต่อได้'],
} as const

/**
 * Has the browser keep the program on this machine (src/sw.ts), and tells above the page when there is a new version of it.
 * The message has a place of its own: over the page it would hide a button, and at the bottom move the one that takes money.
 */
export function NewVersion({ children }: { children?: ReactNode }) {
  const [isNew, setNew] = useState(false)
  const [isOther, setOther] = useState(false)
  /** How many times in a row the browser could not keep a version. */
  const [failed, setFailed] = useState(0)
  const [isLater, setLater] = useState(false)
  const laterFor = useRef(0)
  const registration = useRef<ServiceWorkerRegistration>(undefined)
  const askNow = useRef(() => {})
  /** Somebody pressed in this tab. The other tabs may hold unsaved work, and stay as they are. */
  const isMine = useRef(false)
  /** Of the change that somebody pressed for here. Without one there is nothing to say of it. */
  const [step, setStep] = useState<'changing' | 'stuck'>()
  const page = useRef<HTMLDivElement>(null)
  const keepFocus = useFocusKept(page)

  useEffect(() => {
    if (step !== 'changing') return
    const late = setTimeout(() => {
      // It may still come, when somebody works here again.
      isMine.current = false
      setStep('stuck')
    }, 5000)
    return () => clearTimeout(late)
  }, [step])

  useEffect(() => {
    if (!import.meta.env.PROD) return
    // Browsers have it on HTTPS and localhost only. Elsewhere the program works as without it.
    const workers = navigator.serviceWorker as ServiceWorkerContainer | undefined
    const over = new AbortController()
    const { signal } = over
    // The program runs, so the tab is not empty: src/sw.ts may load it again another time.
    if (workers) sessionStorage.removeItem('pharmaflow-again')
    let waited = 0
    /** How many times in a row it failed, and how many times to ask again soon. */
    let tries = 0
    let soon = 0
    let wasOther = false
    // Without one this page came from the server, and the first worker is no news, also when another tab started it.
    let hadOne = !!workers?.controller
    workers?.addEventListener('controllerchange', () => {
      if (isMine.current) {
        isMine.current = false
        location.reload()
      } else if (hadOne) setNew(true)
      setStep(undefined)
      hadOne = true
    }, { signal })
    const timer = setInterval(() => {
      if (laterFor.current && !--laterFor.current) setLater(false)
      const isOtherNow = isOtherVersion()
      // The browser gets a minute to find and keep the version of the server.
      setOther(isOtherNow && wasOther && !registration.current?.installing)
      if (++waited >= (soon ? 1 : hour)) {
        soon = Math.max(0, soon - 1)
        void ask()
      } else if (isOtherNow && !wasOther) void ask()
      wasOther = isOtherNow
    }, minute)
    askNow.current = () => { void ask() }
    void ask()
    return () => {
      over.abort()
      clearInterval(timer)
    }

    async function ask() {
      waited = 0
      const before = registration.current
      try {
        if (before?.active) return void await before.update()
        const here = await workers?.register('/sw.js')
        if (here && here !== before && !signal.aborted) follow(here)
      } catch {
        // The browser may refuse, or the server may be down. Then the version that is here stays.
        if (!before?.active) fail()
      }
    }

    /** Twice in the next two minutes, then every hour, whatever comes of it: a full disk stays full. */
    function fail() {
      if (++tries === 1) soon = 2
    }

    function follow(here: ServiceWorkerRegistration) {
      registration.current = here
      const tell = () => { if (here.waiting && here.active) setNew(true) }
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
          setFailed(tries)
          tell()
        }, { signal })
      }
      here.addEventListener('updatefound', watch, { signal })
      watch()
      tell()
    }
  }, [])

  function change() {
    const next = registration.current?.waiting
    // Another tab has changed it already.
    if (!next) return location.reload()
    isMine.current = true
    setStep('changing')
    // Chrome 159 stops the old worker for this. When a tab loads just then, the old one starts again and the change waits
    // until nothing was asked of it for 30 seconds. No page can hurry that, but closing all tabs does.
    next.postMessage('take over', [])
  }
  function later() {
    keepFocus()
    laterFor.current = hour
    isMine.current = false
    setStep(undefined)
    setLater(true)
  }

  const canChange = isNew || isOther
  return (
    <div className="flex h-dvh flex-col">
      {(canChange || failed > 1) && !isLater && (
        <div role="status" className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b bg-card px-4 py-3 text-card-foreground">
          <div className="min-w-60 flex-1">
            <p className="font-display font-semibold">{step ? steps[step][0] : isOther ? 'หน้าเว็บนี้คนละรุ่นกับเซิร์ฟเวอร์' : isNew ? 'มีโปรแกรมรุ่นใหม่' : 'เก็บโปรแกรมรุ่นใหม่ลงเครื่องนี้ไม่สำเร็จ'}</p>
            <p>{step ? steps[step][1] : canChange
              ? 'กดเปลี่ยนแล้วแท็บนี้จะโหลดใหม่ บันทึกงานที่ค้างในแท็บนี้ก่อน แท็บอื่นใช้รุ่นเดิมต่อจนกว่าจะกดที่แท็บนั้น'
              : 'เครื่องนี้ยังใช้รุ่นเดิม และจะลองใหม่เองทุกชั่วโมง ดูว่าดิสก์ของเครื่องนี้เต็มหรือไม่'}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            {canChange ? <Button onClick={change}>เปลี่ยนรุ่น</Button> : <Button onClick={() => askNow.current()}>ลองใหม่</Button>}
            <Button variant="outline" onClick={later}>ไว้ก่อน</Button>
          </div>
        </div>
      )}
      <div ref={page} tabIndex={-1} className="min-h-0 flex-1 overflow-auto -outline-offset-2">{children}</div>
    </div>
  )
}
