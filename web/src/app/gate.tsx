import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Me, Problem } from '@/api/api.gen.schemas'
import { getAddCustomersFromTillUrl } from '@/api/customer'
import { getSendBillUrl } from '@/api/files'
import { getChangeColorModeUrl, getChangeMyPinUrl, getChangeSettingUrl, getChangeShopUrl, getGetLockScreenUrl, getGetMeUrl, getListPharmacistPostsUrl, getLockDeviceUrl, getMe, getSendDeviceEventsUrl, getSetPinUrl, getUnlockDeviceUrl, lockDevice, unlockDevice } from '@/api/org'
import { getGetLabelSetUrl } from '@/api/label'
import { getGetBillSeriesUrl, getGetCustomerSetUrl, getGetDrugSetUrl, getGetSaleSetChangesUrl, getGetSaleSetUrl, getSendLabelPrintsUrl, getSendOfflineReturnsUrl, getSendShiftEventsUrl } from '@/api/sale'
import { HoldSignIn } from '@/features/org/devices'
import { UnlessNoShop } from '@/features/org/no-shop'
import { SignIn } from '@/features/org/sign-in'
import type { Why } from '@/features/org/own-unlock'
import type { Leaving } from '@/features/org/who'
import { LeavingBills, LeavingCustomers, UnsentBills } from '@/features/sale/unsent-bills'
import { keepReady } from '@/local/bill-ready'
import { keepSending } from '@/local/bill-send'
import { keepAskingForReturns, keepSendingCustomers, keepSendingEvents, keepSendingLabels, keepSendingReturns, keepSendingShifts, sendLast } from '@/local/event-send'
import { keepForgetting } from '@/local/forget'
import { keepPictures } from '@/local/picture-pull'
import { openStore } from '@/local/store'
import { unlockStore } from '@/local/unlock-store'
import { keepUnlockData, newPin, unlockedOnline } from '@/local/unlock-sync'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { Notice } from '@/ui/notice'
import { Round } from '@/ui/round'
import { changed, leaving, owed, read, unsure, write } from './between-tabs'
import { Front } from './front'
import { Locked } from './locked'
import { wear } from './look'
import { useActivity } from './use-activity'

// asking: no answer yet. locking and lock-failed: covered until the server has taken the lock, whatever else it says.
// isOurs: the server of the shop said it, and not something in between.
// isOwn: this device looked at the PIN by itself. The server may still have whoever was there before, so nothing may go in the name of that person
// (the table is in test/scenarios/OFF-01.md, from S247 on).
type At = { at: 'asking' | 'no-answer' | 'who' | 'locking' | 'lock-failed' } | { at: 'sign-in'; isOurs?: boolean } | { at: 'open'; me: Me; isOwn?: boolean }
/** With another round everything under the gate starts anew: loaded data, dialogs and forms. */
type State = At & { round: number; /** The server gave no answer when it was asked last. */ isAway?: boolean; /** A PIN got no answer just now. */ isPinLost?: boolean; /** This device was to be revoked, and no answer came. Over when the server still knows it. */ isRevokeLost?: boolean }

/** Of these the screen is the same: whom to choose. */
const isList = ({ at }: At) => at === 'who' || at === 'lock-failed' || at === 'no-answer'
const isSame = (a: Me, b: Me) => a.id === b.id && a.shopId === b.shopId && a.deviceCode === b.deviceCode
const go = (now: State, to: At, isPinLost = now.isPinLost && now.at !== 'open' && to.at !== 'open' && to.at !== 'sign-in'): State => {
  const { round, isAway } = now
  if (now.at === 'open' && to.at === 'open' && isSame(now.me, to.me)) return { ...to, round, isAway, isPinLost: isPinLost || now.isPinLost }
  return now.at === to.at && to.at !== 'open' ? { ...now, isPinLost } : { ...to, round: isList(now) && isList(to) ? round : round + 1, isAway, isPinLost, isRevokeLost: now.isRevokeLost && to.at !== 'open' }
}
const isLocking = ({ at }: At) => at === 'locking' || at === 'lock-failed'
const resendEvery = 10_000
/** So long the server has to take a lock before this device goes on without it. */
const soon = 2_000
/** So long an unlock may take to be kept here before the screen opens without that. */
const toNote = 1_000
/** How often an open page asks what changed on other devices: the lock time, the colours, the rights. A locked one asks whether it is still a
 *  device of the shop. Asking is no use of the device: it keeps nobody signed in. */
const askEvery = 30_000
/** What /api/me tells is not the same after one of these. */
const changesMe: unknown[] = [getChangeShopUrl(), getChangeSettingUrl(), getChangeColorModeUrl()]
/** Somebody has another PIN after one of these. */
const setsPin = (url: unknown) => url === getChangeMyPinUrl() || (typeof url === 'string' && url.replace(/\d+/, '0') === getSetPinUrl(0))
/** Who is in charge of the shop may not be the same after one of these. This device has that with the PINs. */
const changesPosts = (url: unknown, init?: RequestInit) => typeof url === 'string' && url.startsWith(getListPharmacistPostsUrl()) && init?.method === 'POST'
/** So long after somebody sent that they leave the shop account, the server may still be about to do it. */
const mayLeave = 15_000
/** All that may go while the server does not know who is here: what is of the device, whoever has its screen. Everything else in /api would be done in the name of
 *  whoever unlocked it last. What this device sends by itself and is not here fails LBL-04/S61. */
const ofDevice = new Set([
  ['GET', getGetMeUrl()], ['POST', getLockDeviceUrl()], ['POST', getUnlockDeviceUrl()], ['GET', getGetLockScreenUrl()], ['POST', getSendDeviceEventsUrl()], ['POST', getSendBillUrl({ event: '', seq: '' })], ['POST', getSendShiftEventsUrl()], ['POST', getSendOfflineReturnsUrl()], ['POST', getAddCustomersFromTillUrl()], ['POST', getSendLabelPrintsUrl()],
  ['POST', getGetBillSeriesUrl()], ['GET', getGetSaleSetUrl()], ['POST', getGetSaleSetChangesUrl()], ['GET', getGetDrugSetUrl()], ['GET', getGetLabelSetUrl()], ['GET', getGetCustomerSetUrl()],
].map(([method, url = '']) => `${method} ${url.split('?')[0]}`))
const isOfPerson = (its: RequestInfo | URL, { method = its instanceof Request ? its.method : 'GET' }: RequestInit = {}) => {
  const { origin, pathname } = new URL(its instanceof Request ? its.url : its, location.href)
  return origin === location.origin && pathname.startsWith('/api/') && !ofDevice.has(`${method.toUpperCase()} ${pathname}`)
}
const notSent = () => Response.json({ code: 'locked', message: 'ต้องใส่ PIN กับเซิร์ฟเวอร์ก่อน' } satisfies Problem, { status: 401 })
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

/** What the program may ask of the server now. onPin: only while the server does not know who is here. With the PIN it does, and everything stays as it is. */
export interface Server { isAway: boolean; onPin?: (pin: string) => Promise<{ status: number; data: unknown }> }

/** Shows what the server says: sign in, who uses this device, or the program for the person who unlocked it. Without an answer this device says the last two.
 *  pins, of children: what this device looks at a PIN with. */
export function Gate({ children }: { children: (me: Me, lock: () => void, server: Server, pins: ReturnType<typeof unlockStore>) => ReactNode }) {
  const [state, setState] = useState<State>(() => ({ at: read(owed) ? 'locking' : 'asking', round: 0 }))
  /** As the state, and at once: the next request must not go before the page is drawn again. */
  const latest = useRef(state)
  const change = useCallback((to: (now: State) => State) => { latest.current = to(latest.current); setState(latest.current) }, [])
  // As long as the page: it sees when somebody sets the clock, also while the screen is locked.
  const [store] = useState(() => unlockStore(openStore()))
  const [told, setTold] = useState<{ name: string; why: Why }>()
  const asked = useRef(0)
  const sending = useRef<Promise<void>>(undefined)
  /** What this device keeps of its screen now. What comes after that waits, as the order counts. */
  const noting = useRef<Promise<unknown>>(undefined)
  /** A PIN that the server looks at while its person sells. A lock that comes before its answer would lock nothing. */
  const pinning = useRef<Promise<unknown>>(undefined)
  /** This tab has a lock to send, also when the browser keeps nothing. */
  const isMine = useRef(false)
  /** The newest thing that the server said, in words that leave no doubt. */
  const known = useRef<At>(undefined)
  /** Somebody reads what would go with the sign-in screen. The server refuses everything else by then. */
  const isHeld = useRef(false)
  /** Clears what this browser keeps to sell with once it is not that device any more. */
  const forgetting = useRef<ReturnType<typeof keepForgetting>>(undefined)
  useEffect(() => { const its = forgetting.current = keepForgetting(); return its.stop }, [])
  const pictures = useRef<ReturnType<typeof keepPictures>>(undefined)
  useEffect(() => { const its = pictures.current = keepPictures(); return its.stop }, [])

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
    const isAway = to.at === 'no-answer'
    change((now) => {
      const isStaying = now.at === 'open' && now.isOwn ? isAway || to.at === 'who' || !!read(owed) || isMine.current || (to.at === 'sign-in' && !to.isOurs)
        : isLocking(now) || (isAway && !needed && now.at !== 'asking')
      const next = isStaying ? now : go(now, to)
      return !next.isAway === !isAway ? next : { ...next, isAway }
    })
  }, [change])
  const askAgain = useCallback(() => ask(true), [ask])
  const hold = useCallback((on: boolean) => {
    isHeld.current = on
    if (on) return
    // What was held back counts at once, also when the server does not answer now.
    if (known.current?.at === 'sign-in') change((now) => (isLocking(now) ? now : go(now, { at: 'sign-in' })))
    void ask(false)
  }, [ask, change])
  const holding = useMemo(() => ({ hold, tellLost: (isRevokeLost: boolean) => change((now) => ({ ...now, isRevokeLost })) }), [hold, change])

  /** The server ends an unlock only when a request reaches it, so the page always sends this when it locks. */
  const sendLock = useCallback(() => (sending.current ??= (async () => {
    await pinning.current
    const status = await lockDevice({}, inTime()).then((answer) => answer.status, () => 0)
    sending.current = undefined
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
    change((now) => ({ ...(isLocking(now) ? go(now, { at: isLocked ? 'who' : 'lock-failed' }) : now), isAway: !isLocked }))
  })()), [change])

  /** Another text each time, or the other tabs would not hear of it. */
  const owe = useCallback(() => {
    isMine.current = true
    write(owed, `${Date.now()} ${Math.random()}`)
    void sendLock()
  }, [sendLock])
  const startLock = useCallback((isPinLost?: boolean) => {
    const { current: was } = latest
    // Also when the server takes the lock: only this says which bills came before it.
    if (was.at === 'open') noting.current = store.noteLock()
    // While it is away there is nothing to wait for.
    change((now) => go(now, { at: now.isAway ? 'lock-failed' : 'locking' }, isPinLost))
    owe()
  }, [change, owe, store])
  const lock = () => startLock()
  /** The server has somebody, or may, who is not to get the screen. */
  function keepLocked() {
    if (latest.current.at === 'open' && !latest.current.isOwn) return startLock()
    change((now) => (now.at === 'who' || now.at === 'no-answer' ? go(now, { at: 'lock-failed' }) : now))
    owe()
  }
  /** The page was loaded without the server, which may still have whoever was here. From now on the screen is of who was chosen. */
  const onChoose = () => { if (latest.current.at === 'no-answer') keepLocked() }

  /** This device looks at the PIN by itself. */
  const unlock = useCallback(async (staffId: number, pin: string) => {
    await noting.current // it happened before
    const tried = await store.unlock(staffId, pin)
    if (tried.is !== 'open' || !isList(latest.current)) return tried
    const [till, { current: was }] = [await store.till(), latest]
    if (!till || 'is' in till || !isList(was)) return { is: 'no_data' as const }
    setTold(undefined)
    change((now) => ({ ...go(now, { at: 'open', isOwn: true, me: { ...till, ...tried.person, device: '', theme: '', colorMode: 'light' } }, false), isAway: true }))
    // The server may still have somebody else, or this very person when only its answer was lost.
    owe()
    return tried
  }, [change, owe, store])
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
    change((now) => (isLocking(now) ? now : go(now, to, true)))
  }, [startLock, change])

  /** With the server, for whoever is here already. A lock that it does not know of goes first, or it would end this. */
  async function onPin(staffId: number, pin: string) {
    if (read(owed) || isMine.current) await sendLock()
    const isHere = () => latest.current.at === 'open' && !!latest.current.isOwn && latest.current.me.id === staffId
    if (read(owed) || isMine.current || !isHere()) return { status: 503, data: undefined }
    const asking = pinning.current = unlockDevice({ staffId, pin }, inTime()).catch(() => undefined)
    const answer = await asking
    pinning.current = undefined
    // It was locked meanwhile, here or in another tab.
    if (!isHere()) { if (!answer || answer.status < 300 || answer.status >= 500) keepLocked() }
    else if (!answer || answer.status >= 500) {
      owe() // it may have unlocked, and then a page that is loaded again would open without a PIN
      // As in unlock, this device looks at the PIN by itself. A lock meanwhile, here or in another tab, ends that: an unlock never comes after the lock that ended it.
      const mine = read(owed)
      void store.unlock(staffId, pin, () => isHere() && [mine, null].includes(read(owed)))
    }
    else if (answer.status < 300) await onChange(staffId)
    return answer ?? { status: 503, data: undefined }
  }

  /** Before the screen opens, or a bill could come before the unlock that it needs. One that takes too long, or after which it was locked, is not kept. */
  async function noteOpened(staffId: number) {
    let isLate = false
    const late = new Promise((done) => setTimeout(() => { isLate = true; done(undefined) }, toNote))
    const its = noting.current = Promise.resolve(noting.current).then(() => store.noteOpened(staffId, () => !isLate && !isMine.current && !read(owed) && !isLocking(latest.current)))
    await Promise.race([its, late])
  }
  async function onChange(unlocked?: number) {
    setTold(undefined)
    write(unsure, null, 'sessionStorage')
    if (unlocked !== undefined) {
      void unlockedOnline(unlocked)
      await noteOpened(unlocked)
    }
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
    change((now) => (now.at === 'open' || isLocking(now) ? go(now, { at: 'asking' }) : now))
    void ask(false)
  }, [ask, change])

  const isOwn = state.at === 'open' && !!state.isOwn
  const isOwed = isLocking(state) || isOwn
  useEffect(() => {
    if (!isOwed) return
    // Also for another tab, which may be closed by now.
    const again = () => { if (isMine.current || read(owed)) void sendLock(); else if (isLocking(latest.current)) release() }
    const timer = setInterval(again, resendEvery)
    addEventListener('online', again)
    return () => {
      clearInterval(timer)
      removeEventListener('online', again)
    }
  }, [isOwed, sendLock, release])

  const isWaiting = state.at === 'locking'
  useEffect(() => {
    if (!isWaiting) return
    const timer = setTimeout(() => change((now) => (now.at === 'locking' ? { ...go(now, { at: 'lock-failed' }), isAway: true } : now)), soon)
    return () => clearTimeout(timer)
  }, [isWaiting, change])

  const ownId = isOwn ? state.me.id : undefined
  useEffect(() => {
    if (ownId === undefined) return
    const isHere = () => latest.current.at === 'open' && !!latest.current.isOwn && latest.current.me.id === ownId
    /** What this device cannot read now says nothing about the person. */
    function hear(why: Awaited<ReturnType<typeof store.now>>) {
      if (!isHere() || why.is === 'cannot') return
      if (why.is === 'open') return change((now) => (now.at === 'open' && `${now.me.rights}` !== `${why.person.rights}` ? { ...now, me: { ...now.me, ...why.person } } : now))
      if (latest.current.at === 'open') setTold({ name: latest.current.me.name, why })
      startLock()
    }
    // To ask how it is now writes, so not each time that something was written.
    const stop = store.watchEvents(() => void store.unsent().then((its) => { if (!('is' in its) && its.goOnline.includes(ownId)) hear({ is: 'go_online' }) }))
    const timer = setInterval(() => void store.now(ownId).then(hear), askEvery)
    return () => { stop(); clearInterval(timer) }
  }, [ownId, store, change, startLock])

  const isOut = state.at === 'sign-in'
  useEffect(() => (isOut ? forgetting.current?.whileOut() : undefined), [isOut])

  // Also while it is locked: the server takes bills then too. Without an answer it is tried, as nobody may press anything when the net is back.
  const isDevice = state.at !== 'sign-in' && state.at !== 'asking'
  useEffect(() => (isDevice ? keepSendingCustomers() : undefined), [isDevice])
  useEffect(() => (isDevice ? keepSending() : undefined), [isDevice])
  useEffect(() => (isDevice ? keepSendingEvents() : undefined), [isDevice])
  useEffect(() => (isDevice ? keepSendingShifts() : undefined), [isDevice])
  useEffect(() => (isDevice ? keepSendingReturns() : undefined), [isDevice])
  useEffect(() => (isDevice ? keepSendingLabels() : undefined), [isDevice])
  // The server gives it to whoever unlocked there.
  const isOpen = state.at === 'open' && !isOwn
  useEffect(() => (isOpen ? keepUnlockData() : undefined), [isOpen])
  useEffect(() => (isOpen ? keepAskingForReturns() : undefined), [isOpen])

  // Who may not sell gets no numbers for bills, and without those none goes.
  const seller = state.at === 'open' && state.me.rights.includes('sell') ? state.me : undefined
  const [shopId, code] = [seller?.shopId, seller?.deviceCode]
  useEffect(() => (shopId !== undefined && code !== undefined ? keepReady({ shopId, code }) : undefined), [shopId, code])
  const maySell = isOpen && !!seller
  useEffect(() => (maySell ? pictures.current?.whileOpen() : undefined), [maySell])

  const [{ at }, isAway] = [state, !!state.isAway]
  const wasOff = useRef(false)
  useEffect(() => {
    // Whoever sends waits longer each time that nobody answers. A browser only knows of its own net, and not that the server is back.
    if (!isAway && wasOff.current) dispatchEvent(new Event('online'))
    wasOff.current = isAway
  }, [isAway])
  useEffect(() => {
    if (at !== 'open' && at !== 'who' && at !== 'no-answer') return
    const timer = setInterval(() => { if (at !== 'open' || document.visibilityState === 'visible') void ask(false) }, isAway ? resendEvery : askEvery)
    const over = new AbortController()
    for (const type of ['online', 'offline']) addEventListener(type, () => void ask(false), { signal: over.signal })
    return () => { clearInterval(timer); over.abort() }
  }, [at, isAway, ask])

  useEffect(() => {
    const lost = read(unsure, 'sessionStorage')
    void (read(owed) ? sendLock() : lost ? onLost(Number(lost)) : askAgain())
    // Another tab may have locked it, or somebody else may be there now.
    const cover = () => change((now) => (now.at === 'sign-in' || isLocking(now) ? now : go(now, { at: now.isAway ? 'lock-failed' : 'locking' })))
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return
      if (!read(owed)) return void ask(false)
      if (latest.current.at !== 'open' || !latest.current.isOwn) cover()
      void sendLock()
    }
    // Both the start and the end of a lock arrive, however short it was.
    const onStorage = ({ key, newValue }: StorageEvent) => {
      if (key === changed && !isMine.current && !read(owed)) release()
      if (key !== owed) return
      if (newValue) cover()
      else if (latest.current.at === 'open' && latest.current.isOwn) { isMine.current = false; asked.current++ } // as in sendLock
      else if (!sending.current) release()
    }
    document.addEventListener('visibilitychange', onVisible)
    addEventListener('storage', onStorage)
    // One place for every request of every screen: the generated functions do not throw when they are refused.
    const send = globalThis.fetch
    const watched: typeof fetch = async (...request) => {
      if (latest.current.at === 'open' && latest.current.isOwn && isOfPerson(...request)) return notSent()
      const going = send(...request)
      // Without a clear answer it may have done it too.
      if (setsPin(request[0]) || changesPosts(request[0], request[1])) void going.then(({ ok, status }) => ok || status >= 500, () => true).then((may) => (may ? newPin() : undefined))
      const answer = await going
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
  }, [ask, askAgain, onLost, sendLock, release, change])

  return <Round key={state.round}>{content()}</Round>

  function content() {
    if (state.at === 'open') return (
      <Open me={state.me} onIdle={lock}>
        <HoldSignIn value={holding}>{children(state.me, lock, { isAway, ...(isOwn && { onPin: (pin: string) => onPin(state.me.id, pin) }) }, store)}</HoldSignIn>
        {state.isPinLost && (
          <ConfirmDialog title={`${state.me.name} ใช้เครื่องนี้อยู่`} description="PIN ที่ใส่เมื่อครู่ไม่ได้คำตอบจากเซิร์ฟเวอร์ คุณจึงยังไม่ได้เข้าใช้ งานที่ทำต่อที่จอนี้จะเป็นของคนที่ใช้อยู่" confirm="สลับคน" cancel={`ใช้ต่อในชื่อ ${state.me.name}`} onConfirm={lock} onCancel={() => change((now) => ({ ...now, isPinLost: false }))} />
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
          <UnlessNoShop><SignIn onTry={async () => forgetting.current?.signingIn()} onDone={(till) => { forgetting.current?.signedIn(till); return onChange() }} /></UnlessNoShop>
        </>
      )
      case 'who': case 'lock-failed': case 'no-answer': return (
        <Locked
          store={store} unlock={unlock} isAway={isAway} told={told} isPinLost={state.isPinLost} onChoose={onChoose} onChange={onChange} onLeaving={onLeaving} onLost={onLost} beforeLeaving={<><LeavingBills /><LeavingCustomers /></>}
          covered={state.at === 'who' ? (isAway ? { title: 'ติดต่อเซิร์ฟเวอร์ไม่ได้', action: 'ลองใหม่', onAction: () => void ask(false), text: 'จอล็อกอยู่ และยังไม่มีใครใช้เครื่องนี้ได้ โปรแกรมจะลองใหม่เอง' } : undefined) : state.at === 'lock-failed' ? { title: 'ยังล็อกไม่สำเร็จ', action: 'ลองล็อกอีกครั้ง', onAction: lock, text: 'บังจอไว้แล้ว แต่ติดต่อเซิร์ฟเวอร์ให้ล็อกยังไม่ได้ โปรแกรมจะส่งซ้ำเองจนสำเร็จ แล้วจึงเลือกคนได้' }
            : { title: 'ติดต่อเซิร์ฟเวอร์ไม่ได้', action: 'ลองใหม่', onAction: () => { change((now) => go(now, { at: 'asking' })); void askAgain() }, text: 'จึงไม่รู้ว่าใครใช้เครื่องนี้อยู่ และยังขายหรือดูข้อมูลไม่ได้ หน้านี้ไม่ได้แปลว่าถูกออกจากระบบ ตรวจว่าเครื่องต่อกับเซิร์ฟเวอร์ของร้านอยู่ แล้วกดลองใหม่' }}
        />
      )
      case 'locking': return <p role="status">กำลังล็อก…</p>
      default: return <p role="status">กำลังตรวจการเข้าใช้…</p>
    }
  }
}

function Open({ me, onIdle, children }: { me: Me; onIdle: () => void; children: ReactNode }) {
  useActivity(me.idleSeconds, onIdle)
  return children
}
