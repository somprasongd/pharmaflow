import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { Me, Problem } from '@/api/api.gen.schemas'
import { getGetMeUrl, getMe, lockDevice } from '@/api/org'
import { SignIn } from '@/features/org/sign-in'
import { Who } from '@/features/org/who'
import { Button } from '@/ui/button'
import { owed, read, write } from './between-tabs'
import { Front } from './front'
import { useActivity } from './use-activity'

// asking: no answer yet. locking and lock-failed: covered until the server has taken the lock, whatever else it says.
type At = { at: 'asking' | 'no-answer' | 'sign-in' | 'who' | 'locking' | 'lock-failed' } | { at: 'open'; me: Me }
/** With another round everything under the gate starts anew: loaded data, dialogs and forms. */
type State = At & { round: number }

const isSame = (a: Me, b: Me) => a.id === b.id && a.shop === b.shop && a.deviceCode === b.deviceCode
const go = (now: State, to: At): State => {
  if (now.at === 'open' && to.at === 'open' && isSame(now.me, to.me)) return { ...to, round: now.round }
  return now.at === to.at && to.at !== 'open' ? now : { ...to, round: now.round + 1 }
}
const isLocking = ({ at }: At) => at === 'locking' || at === 'lock-failed'
const resendEvery = 10_000
const inTime = () => ({ signal: AbortSignal.timeout(10_000) })

async function whereWeAre(): Promise<At> {
  try {
    const { status, data } = await getMe(inTime())
    if (status === 200) return { at: 'open', me: data }
    const { code } = data as Problem
    if (status === 401) return { at: code === 'locked' ? 'who' : 'sign-in' }
  } catch { /* The same as an answer that says nothing about who is there. */ }
  return { at: 'no-answer' }
}

/** Shows what the server says: sign in, who uses this device, or the program for the person who unlocked it. */
export function Gate({ children }: { children: (me: Me, lock: () => void) => ReactNode }) {
  const [state, setState] = useState<State>(() => ({ at: read(owed) ? 'locking' : 'asking', round: 0 }))
  const asked = useRef(0)
  const isSending = useRef(false)
  /** This tab has a lock to send, also when the browser keeps nothing. */
  const isMine = useRef(false)
  const [isPinLost, setPinLost] = useState(false)

  /** needed: without an answer, cover the screen. */
  const ask = useCallback(async (needed: boolean) => {
    const mine = ++asked.current
    const to = await whereWeAre()
    if (mine !== asked.current) return
    setState((now) => (isLocking(now) || (to.at === 'no-answer' && !needed && now.at !== 'asking') ? now : go(now, to)))
  }, [])
  const askAgain = useCallback(() => ask(true), [ask])

  /** The server ends an unlock only when a request reaches it, so the page always sends this when it locks. */
  const sendLock = useCallback(async () => {
    if (isSending.current) return
    isSending.current = true
    const status = await lockDevice({}, inTime()).then((answer) => answer.status, () => 0)
    isSending.current = false
    // 401: it was locked or signed out already. The list of names finds out which.
    const isLocked = status === 204 || status === 401
    if (isLocked) {
      isMine.current = false
      write(owed, null)
      // Whoever was asked before this may still say that the person is there.
      asked.current++
    }
    setState((now) => (isLocking(now) ? go(now, { at: isLocked ? 'who' : 'lock-failed' }) : now))
  }, [])

  function lock() {
    setState((now) => go(now, { at: 'locking' }))
    setPinLost(false)
    isMine.current = true
    write(owed, '1')
    void sendLock()
  }
  /** The server may have unlocked for a PIN whose answer never came. */
  async function onLost(staff: number) {
    // Whatever was asked before may be older than that PIN.
    asked.current++
    const to = await whereWeAre()
    // Somebody else unlocked in another window. They are not to be locked for this.
    if (to.at === 'open' && to.me.id !== staff) return setState((now) => (isLocking(now) ? now : go(now, to)))
    lock()
    setPinLost(true)
  }

  /** The lock of another tab is over. Whoever is there now starts with nothing of the last person. */
  const release = useCallback(() => {
    isMine.current = false
    setState((now) => (now.at === 'open' || isLocking(now) ? go(now, { at: 'asking' }) : now))
    void ask(false)
  }, [ask])

  const isOwed = isLocking(state)
  useEffect(() => {
    if (!isOwed) return
    // Also for another tab, which may be closed by now.
    const again = () => { if (isMine.current || read(owed)) void sendLock(); else release() }
    const timer = setInterval(again, resendEvery)
    addEventListener('online', again)
    return () => {
      clearInterval(timer)
      removeEventListener('online', again)
    }
  }, [isOwed, sendLock, release])

  useEffect(() => {
    void (read(owed) ? sendLock() : askAgain())
    // Another tab may have locked it, or somebody else may be there now.
    const cover = () => setState((now) => (now.at === 'sign-in' || isLocking(now) ? now : go(now, { at: 'locking' })))
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return
      if (!read(owed)) return void ask(false)
      cover()
      void sendLock()
    }
    // Both the start and the end of a lock arrive, however short it was.
    const onStorage = ({ key, newValue }: StorageEvent) => {
      if (key !== owed) return
      if (newValue) cover()
      else if (!isSending.current) release()
    }
    document.addEventListener('visibilitychange', onVisible)
    addEventListener('storage', onStorage)
    // One place for every request of every screen: the generated functions do not throw when they are refused.
    const send = globalThis.fetch
    const watched: typeof fetch = async (...request) => {
      const answer = await send(...request)
      if (answer.status === 401 && request[0] !== getGetMeUrl()) void ask(false)
      return answer
    }
    globalThis.fetch = watched
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      removeEventListener('storage', onStorage)
      if (globalThis.fetch === watched) globalThis.fetch = send
    }
  }, [ask, askAgain, sendLock, release])

  return <Round key={state.round}>{content()}</Round>

  function content() {
    if (state.at === 'open') return <Open me={state.me} onIdle={lock}>{children(state.me, lock)}</Open>
    return <Front>{front()}</Front>
  }
  function front() {
    switch (state.at) {
      case 'sign-in': return <SignIn onDone={askAgain} />
      case 'who': return <Who isPinLost={isPinLost} onChange={() => { setPinLost(false); return askAgain() }} onLost={onLost} />
      case 'locking': return <p role="status">กำลังล็อก…</p>
      case 'lock-failed': return (
        <Covered title="ยังล็อกไม่สำเร็จ" action="ลองล็อกอีกครั้ง" onAction={lock}>
          บังจอไว้แล้ว แต่ติดต่อเซิร์ฟเวอร์ให้ล็อกยังไม่ได้ โปรแกรมจะส่งซ้ำเองจนสำเร็จ แล้วจึงเลือกคนได้
        </Covered>
      )
      case 'no-answer': return (
        <Covered title="ติดต่อเซิร์ฟเวอร์ไม่ได้" action="ลองใหม่" onAction={() => { setState((now) => go(now, { at: 'asking' })); void askAgain() }}>
          จึงไม่รู้ว่าใครใช้เครื่องนี้อยู่ ตรวจว่าเครื่องต่อกับเซิร์ฟเวอร์ของร้านอยู่
        </Covered>
      )
      default: return <p role="status">กำลังตรวจการเข้าใช้…</p>
    }
  }
}

function Round({ children }: { children: ReactNode }) {
  const [client] = useState(() => new QueryClient())
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>
}

function Open({ me, onIdle, children }: { me: Me; onIdle: () => void; children: ReactNode }) {
  useActivity(me.idleSeconds, onIdle)
  return children
}

function Covered({ title, action, onAction, children }: { title: string; action: string; onAction: () => void; children: ReactNode }) {
  return (
    <div role="alert" className="flex flex-col items-start gap-4">
      <h1 className="text-2xl font-semibold">{title}</h1>
      <p>{children}</p>
      <Button onClick={onAction}>{action}</Button>
    </div>
  )
}
