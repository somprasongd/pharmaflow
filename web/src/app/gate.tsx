import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { Me, Problem } from '@/api/api.gen.schemas'
import { getGetMeUrl, getMe, lockDevice } from '@/api/org'
import { SignIn } from '@/features/org/sign-in'
import { Who } from '@/features/org/who'
import { Button } from '@/ui/button'
import { Front } from './front'
import { useActivity } from './use-activity'

// asking: no answer yet. locking and lock-failed: covered until the server has taken the lock, whatever else it says.
type At = { at: 'asking' | 'no-answer' | 'sign-in' | 'who' | 'locking' | 'lock-failed' } | { at: 'open'; me: Me }
/** With another round everything under the gate starts anew: loaded data, dialogs and forms. */
type State = At & { round: number }

const go = (now: State, to: At): State => {
  if (now.at === 'open' && to.at === 'open' && now.me.id === to.me.id) return { ...to, round: now.round }
  return now.at === to.at && to.at !== 'open' ? now : { ...to, round: now.round + 1 }
}
const isLocking = ({ at }: At) => at === 'locking' || at === 'lock-failed'
/** Set until the server has taken the lock, so that loading the page again does not open it. */
const owed = 'pharmaflow-lock-owed'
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
  const [state, setState] = useState<State>(() => ({ at: localStorage.getItem(owed) ? 'locking' : 'asking', round: 0 }))
  const asked = useRef(0)
  const isSending = useRef(false)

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
      localStorage.removeItem(owed)
      // Whoever was asked before this may still say that the person is there.
      asked.current++
    }
    setState((now) => (isLocking(now) ? go(now, { at: isLocked ? 'who' : 'lock-failed' }) : now))
  }, [])

  function lock() {
    localStorage.setItem(owed, '1')
    setState((now) => go(now, { at: 'locking' }))
    void sendLock()
  }

  const isOwed = state.at === 'lock-failed'
  useEffect(() => {
    if (!isOwed) return
    const again = () => void sendLock()
    const timer = setInterval(again, resendEvery)
    addEventListener('online', again)
    return () => {
      clearInterval(timer)
      removeEventListener('online', again)
    }
  }, [isOwed, sendLock])

  useEffect(() => {
    void (localStorage.getItem(owed) ? sendLock() : askAgain())
    // Another tab may have locked it, or somebody else may be there now.
    const onVisible = () => { if (document.visibilityState === 'visible') void ask(false) }
    document.addEventListener('visibilitychange', onVisible)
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
      if (globalThis.fetch === watched) globalThis.fetch = send
    }
  }, [ask, askAgain, sendLock])

  return <Round key={state.round}>{content()}</Round>

  function content() {
    if (state.at === 'open') return <Open me={state.me} onIdle={lock}>{children(state.me, lock)}</Open>
    return <Front>{front()}</Front>
  }
  function front() {
    switch (state.at) {
      case 'sign-in': return <SignIn onDone={askAgain} />
      case 'who': return <Who onChange={askAgain} />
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
