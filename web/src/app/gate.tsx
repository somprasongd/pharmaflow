import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Me, Problem } from '@/api/api.gen.schemas'
import { getChangeColorModeUrl, getChangeMyPinUrl, getChangeSettingUrl, getChangeShopUrl, getGetLockScreenUrl, getGetMeUrl, getMe, getSetPinUrl, lockDevice } from '@/api/org'
import { HoldSignIn } from '@/features/org/devices'
import { SignIn } from '@/features/org/sign-in'
import { Who, type Leaving } from '@/features/org/who'
import { UnsentBills } from '@/features/sale/unsent-bills'
import { keepReady } from '@/local/bill-ready'
import { keepSending } from '@/local/bill-send'
import { keepSendingEvents, sendLast } from '@/local/event-send'
import { keepForgetting } from '@/local/forget'
import { keepUnlockData, newPin, unlockedOnline } from '@/local/unlock-sync'
import { Button } from '@/ui/button'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { Notice } from '@/ui/notice'
import { Round } from '@/ui/round'
import { changed, leaving, owed, read, unsure, write } from './between-tabs'
import { Front } from './front'
import { wear } from './look'
import { useActivity } from './use-activity'

// asking: no answer yet. locking and lock-failed: covered until the server has taken the lock, whatever else it says.
// isOurs: the server of the shop said it, and not something in between.
type At = { at: 'asking' | 'no-answer' | 'who' | 'locking' | 'lock-failed' } | { at: 'sign-in'; isOurs?: boolean } | { at: 'open'; me: Me }
/** With another round everything under the gate starts anew: loaded data, dialogs and forms. */
type State = At & { round: number; /** A PIN got no answer just now. */ isPinLost?: boolean; /** This device was to be revoked, and no answer came. Over when the server still knows it. */ isRevokeLost?: boolean }

const isSame = (a: Me, b: Me) => a.id === b.id && a.shopId === b.shopId && a.deviceCode === b.deviceCode
const go = (now: State, to: At, isPinLost = now.isPinLost && now.at !== 'open' && to.at !== 'open' && to.at !== 'sign-in'): State => {
  if (now.at === 'open' && to.at === 'open' && isSame(now.me, to.me)) return { ...to, round: now.round, isPinLost: isPinLost || now.isPinLost }
  return now.at === to.at && to.at !== 'open' ? { ...now, isPinLost } : { ...to, round: now.round + 1, isPinLost, isRevokeLost: now.isRevokeLost && to.at !== 'open' }
}
const isLocking = ({ at }: At) => at === 'locking' || at === 'lock-failed'
const resendEvery = 10_000
/** How often an open page asks what changed on other devices: the lock time, the colours, the rights. A locked one asks whether it is still a
 *  device of the shop. Asking is no use of the device: it keeps nobody signed in. */
const askEvery = 30_000
/** What /api/me tells is not the same after one of these. */
const changesMe: unknown[] = [getChangeShopUrl(), getChangeSettingUrl(), getChangeColorModeUrl()]
/** Somebody has another PIN after one of these. */
const setsPin = (url: unknown) => url === getChangeMyPinUrl() || (typeof url === 'string' && url.replace(/\d+/, '0') === getSetPinUrl(0))
/** So long after somebody sent that they leave the shop account, the server may still be about to do it. */
const mayLeave = 15_000
const inTime = () => ({ signal: AbortSignal.timeout(10_000) })

async function whereWeAre(): Promise<At> {
  try {
    const { status, data } = await getMe(inTime())
    if (status === 200) return { at: 'open', me: data }
    const { code } = data as Problem
    if (status === 401) return code === 'locked' ? { at: 'who' } : { at: 'sign-in', isOurs: code === 'signed_out' || code === 'device_revoked' }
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
  /** The newest thing that the server said, in words that leave no doubt. */
  const known = useRef<At>(undefined)
  /** Somebody reads what would go with the sign-in screen. The server refuses everything else by then. */
  const isHeld = useRef(false)
  /** Clears what this browser keeps to sell with once it is not that device any more. */
  const forgetting = useRef<ReturnType<typeof keepForgetting>>(undefined)
  useEffect(() => { const its = forgetting.current = keepForgetting(); return its.stop }, [])

  /** needed: without an answer, cover the screen. */
  const ask = useCallback(async (needed: boolean) => {
    const mine = ++asked.current
    const before = read(leaving)
    const to = await whereWeAre()
    if (mine !== asked.current) return
    if (to.at !== 'no-answer') {
      known.current = to
      const left = read(leaving)
      if (left !== null && to.at === 'sign-in' && to.isOurs) {
        forgetting.current?.signedOut()
        write(leaving, null)
      }
      // It stayed, unless the server was asked too early to know.
      if (left === before && to.at !== 'sign-in' && !(Math.abs(Date.now() - Number(left)) <= mayLeave)) write(leaving, null)
    }
    if (to.at === 'open') wear(to.me)
    if (to.at === 'sign-in' && isHeld.current) return
    setState((now) => (isLocking(now) || (to.at === 'no-answer' && !needed && now.at !== 'asking') ? now : go(now, to)))
  }, [])
  const askAgain = useCallback(() => ask(true), [ask])
  const hold = useCallback((on: boolean) => {
    isHeld.current = on
    if (on) return
    // What was held back counts at once, also when the server does not answer now.
    if (known.current?.at === 'sign-in') setState((now) => (isLocking(now) ? now : go(now, { at: 'sign-in' })))
    void ask(false)
  }, [ask])
  const holding = useMemo(() => ({ hold, tellLost: (isRevokeLost: boolean) => setState((now) => ({ ...now, isRevokeLost })) }), [hold])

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
      write(unsure, null, 'sessionStorage')
      known.current = { at: 'who' }
      // Whoever was asked before this may still say that the person is there.
      asked.current++
    }
    setState((now) => (isLocking(now) ? go(now, { at: isLocked ? 'who' : 'lock-failed' }) : now))
  }, [])

  const startLock = useCallback((isPinLost?: boolean) => {
    setState((now) => go(now, { at: 'locking' }, isPinLost))
    isMine.current = true
    write(owed, '1')
    void sendLock()
  }, [sendLock])
  const lock = () => startLock()

  /** The server may have unlocked for a PIN whose answer never came. */
  const onLost = useCallback(async (staff: number) => {
    write(unsure, `${staff}`, 'sessionStorage')
    known.current = undefined
    const mine = ++asked.current
    const answer = await whereWeAre()
    const to = (mine === asked.current ? undefined : known.current) ?? answer
    if (to.at !== 'open' || to.me.id === staff) return startLock(true)
    // Somebody else unlocked in another window. They are not to be locked for this.
    write(unsure, null, 'sessionStorage')
    setState((now) => (isLocking(now) ? now : go(now, to, true)))
  }, [startLock])

  function onChange(unlocked?: number) {
    if (unlocked !== undefined) void unlockedOnline(unlocked)
    write(unsure, null, 'sessionStorage')
    write(changed, `${Date.now()}`)
    return askAgain()
  }

  /** What was known of an earlier try. A try that is refused changes nothing. */
  const leftBefore = useRef<string>(null)
  async function onLeaving(step: Leaving) {
    if (step === 'sent') {
      await sendLast()
      leftBefore.current = read(leaving)
    }
    if (step === 'left') forgetting.current?.signedOut()
    write(leaving, { sent: `${Date.now()}`, left: null, refused: leftBefore.current, lost: 'lost' }[step])
  }

  /** The lock of another tab is over. Whoever is there now starts with nothing of the last person. */
  const release = useCallback(() => {
    isMine.current = false
    write(unsure, null, 'sessionStorage')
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

  const isOut = state.at === 'sign-in'
  useEffect(() => (isOut ? forgetting.current?.whileOut() : undefined), [isOut])

  // Also while it is locked: the server takes bills then too.
  const isDevice = state.at !== 'sign-in' && state.at !== 'asking' && state.at !== 'no-answer'
  useEffect(() => (isDevice ? keepSending() : undefined), [isDevice])
  useEffect(() => (isDevice ? keepSendingEvents() : undefined), [isDevice])
  const isOpen = state.at === 'open'
  useEffect(() => (isOpen ? keepUnlockData() : undefined), [isOpen])

  // Who may not sell gets no numbers for bills, and without those none goes.
  const seller = state.at === 'open' && state.me.rights.includes('sell') ? state.me : undefined
  const [shopId, code] = [seller?.shopId, seller?.deviceCode]
  useEffect(() => (shopId !== undefined && code !== undefined ? keepReady({ shopId, code }) : undefined), [shopId, code])

  const { at } = state
  useEffect(() => {
    if (at !== 'open' && at !== 'who') return
    const timer = setInterval(() => { if (at === 'who' || document.visibilityState === 'visible') void ask(false) }, askEvery)
    return () => clearInterval(timer)
  }, [at, ask])

  useEffect(() => {
    const lost = read(unsure, 'sessionStorage')
    void (read(owed) ? sendLock() : lost ? onLost(Number(lost)) : askAgain())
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
      if (key === changed && !isMine.current && !read(owed)) release()
      if (key !== owed) return
      if (newValue) cover()
      else if (!isSending.current) release()
    }
    document.addEventListener('visibilitychange', onVisible)
    addEventListener('storage', onStorage)
    // One place for every request of every screen: the generated functions do not throw when they are refused.
    const send = globalThis.fetch
    const watched: typeof fetch = async (...request) => {
      const sending = send(...request)
      // Without a clear answer it may be another one too.
      if (setsPin(request[0])) void sending.then(({ ok, status }) => ok || status >= 500, () => true).then((may) => (may ? newPin() : undefined))
      const answer = await sending
      if (answer.status === 401 && request[0] !== getGetMeUrl()) void ask(false)
      if (answer.ok && changesMe.includes(request[0])) void ask(false)
      // The locked screen has its colours from here.
      if (answer.ok && request[0] === getGetLockScreenUrl()) wear(await answer.clone().json())
      return answer
    }
    globalThis.fetch = watched
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      removeEventListener('storage', onStorage)
      if (globalThis.fetch === watched) globalThis.fetch = send
    }
  }, [ask, askAgain, onLost, sendLock, release])

  return <Round key={state.round}>{content()}</Round>

  function content() {
    if (state.at === 'open') return (
      <Open me={state.me} onIdle={lock}>
        <HoldSignIn value={holding}>{children(state.me, lock)}</HoldSignIn>
        {state.isPinLost && (
          <ConfirmDialog title={`${state.me.name} ใช้เครื่องนี้อยู่`} description="PIN ที่ใส่เมื่อครู่ไม่ได้คำตอบจากเซิร์ฟเวอร์ คุณจึงยังไม่ได้เข้าใช้ งานที่ทำต่อที่จอนี้จะเป็นของคนที่ใช้อยู่" confirm="สลับคน" cancel={`ใช้ต่อในชื่อ ${state.me.name}`} onConfirm={lock} onCancel={() => setState((now) => ({ ...now, isPinLost: false }))} />
        )}
      </Open>
    )
    return <Front>{front()}</Front>
  }
  function front() {
    switch (state.at) {
      case 'sign-in': return (
        <>
          {state.isRevokeLost && <Notice kind="unknown" title="สั่งเพิกถอนเครื่องนี้แล้วไม่ได้คำตอบ จึงไม่ทราบว่าสำเร็จหรือไม่">เข้าใช้ร้านอีกครั้งที่เครื่องใดก็ได้ แล้วดูที่ ร้าน เครื่อง และระบบ หมวดเครื่องขาย ว่าเพิกถอนแล้วหรือยัง และใครต้องเปลี่ยน PIN</Notice>}
          <UnsentBills />
          <SignIn onTry={async () => forgetting.current?.signingIn()} onDone={(till) => { forgetting.current?.signedIn(till); return onChange() }} />
        </>
      )
      case 'who': return <Who isPinLost={state.isPinLost} onChange={onChange} onLeaving={onLeaving} onLost={onLost} />
      case 'locking': return <p role="status">กำลังล็อก…</p>
      case 'lock-failed': return (
        <Covered title="ยังล็อกไม่สำเร็จ" action="ลองล็อกอีกครั้ง" onAction={lock}>
          บังจอไว้แล้ว แต่ติดต่อเซิร์ฟเวอร์ให้ล็อกยังไม่ได้ โปรแกรมจะส่งซ้ำเองจนสำเร็จ แล้วจึงเลือกคนได้
        </Covered>
      )
      case 'no-answer': return (
        <Covered title="ติดต่อเซิร์ฟเวอร์ไม่ได้" action="ลองใหม่" onAction={() => { setState((now) => go(now, { at: 'asking' })); void askAgain() }}>
          จึงไม่รู้ว่าใครใช้เครื่องนี้อยู่ และยังขายหรือดูข้อมูลไม่ได้ หน้านี้ไม่ได้แปลว่าถูกออกจากระบบ ตรวจว่าเครื่องต่อกับเซิร์ฟเวอร์ของร้านอยู่ แล้วกดลองใหม่
        </Covered>
      )
      default: return <p role="status">กำลังตรวจการเข้าใช้…</p>
    }
  }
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
