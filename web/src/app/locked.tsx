import { useEffect, useState, type ComponentProps, type ReactNode } from 'react'
import { whyNot, type Why } from '@/features/org/own-unlock'
import { Who } from '@/features/org/who'
import type { unlockStore } from '@/local/unlock-store'
import { Button } from '@/ui/button'
import { Notice } from '@/ui/notice'

type Store = ReturnType<typeof unlockStore>
type Asked<One> = { is: 'people'; people: One[] } | Exclude<Awaited<ReturnType<Store['people']>>, { is: 'people' }>

/** Whom this device knows, by today, as long as this is shown. ask: of the store. why: when it knows of nobody. Undefined: not looked yet. */
export function usePeople<One>(store: Store, ask: () => PromiseLike<Asked<One>>) {
  const [its, setIts] = useState<{ people: One[]; why: Why }>()
  useEffect(() => {
    let last = 0
    const look = () => {
      const mine = ++last
      void ask().then((now) => {
        if (mine !== last) return
        if (now.is === 'people') setIts({ people: now.people, why: null })
        else setIts({ people: [], why: now.is === 'failed' ? { is: 'cannot', because: now.because } : now })
      })
    }
    const stop = store.watchEvents(look)
    const timer = setInterval(look, 30_000)
    look()
    return () => { last = -1; stop(); clearInterval(timer) }
  }, [store, ask])
  return its
}

type LockedProps = Omit<ComponentProps<typeof Who>, 'own'> & {
  store: Store
  unlock: NonNullable<ComponentProps<typeof Who>['own']>['unlock']
  isAway: boolean
  /** Who had to leave the screen, and why. */
  told?: { name: string; why: Why } | undefined
  /** What to show in its place while the server cannot say who there is. Without it that is known. */
  covered?: { title: string; action: string; onAction: () => void; text: string } | undefined
}

/** The screen while nobody has it: from the server who there is, or else from this device. */
export function Locked({ store, unlock, isAway, told, covered, ...who }: LockedProps) {
  const its = usePeople(store, store.people)
  const note = told && <Notice kind="warn" title={`${told.name} ใช้จอนี้ต่อไม่ได้ จอจึงล็อก`}>{whyNot(told.why).join(' ')} · ของในตะกร้ายังอยู่</Notice>
  if (covered && !its?.people.length) return its ? <>{note}<Covered {...covered}>{covered.text}<br />{whyNot(its.why).join(' · ')}</Covered></> : <p role="status">กำลังโหลด…</p>
  return <>{note}<Who {...who} own={its?.people.length ? { isAway: isAway || !!covered, people: its.people, unlock } : undefined} /></>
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
