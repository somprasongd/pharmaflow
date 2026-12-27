import { X } from 'lucide-react'
import { useId, useRef, useState } from 'react'
import type { Refusal } from '@/local/cart'
import type { Change, CheckedCart } from '@/local/cart-check'
import { Button, IconButton } from '@/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/ui/dialog'
import { bahtOf } from '@/ui/money'
import { Notice } from '@/ui/notice'
import { useFocusKept } from '@/ui/use-focus-kept'
import { usePaused } from '@/ui/use-paused'
import { itemsOf, type Names } from './gate-items'
import type { Group } from './gate-words'

type GatePanelProps = Names & {
  /** Who is at this device now. */
  person: number
  /** Of checkCart, with what the device knows now. Give a new one whenever something changes, also while this is open. */
  result: CheckedCart
  /** Somebody accepts these changes, which are the ones on the screen: acceptChanges. Returns its refusal. */
  onAccept: (shown: readonly Change[]) => Refusal | null
  /** Only when nothing stops the bill, and what is on the screen is the latest. */
  onPay: () => void
  onClose: () => void
}

const groups: [Group, title: string, kind: 'block' | 'warn' | 'unknown'][] = [
  ['blocked', 'กั้น', 'block'], ['changed', 'ข้อมูลเปลี่ยน', 'block'], ['waits', 'รอคนอนุญาต', 'block'], ['unknown', 'ตรวจไม่ได้', 'unknown'], ['warning', 'เตือน', 'warn'],
]

/** All that stands between a bill and its payment, in one place (docs/design/02-flows-rules.md section 1). */
export function GatePanel(props: GatePanelProps) {
  // It holds on to what was read. Nothing of that, such as a cost, may stay for the next person, or for one who lost the right.
  return <Panel key={`${props.person} ${props.result.costs === null}`} {...props} />
}

/** All of a result that is shown or acted on. The time in it goes on without changing anything. It has the name of the receiver in it: never log it. */
const contentOf = ({ checked: { seal, findings }, stops, changes, raised, wrongLots, isSeller, mayPay }: CheckedCart) => JSON.stringify([seal, findings, stops, changes, raised, wrongLots, isSeller, mayPay])

function Panel({ result, productName, staffName, onAccept, onPay, onClose }: GatePanelProps) {
  const [shown, setShown] = useState(result)
  /** The result with which somebody accepted. Only the next one is from that press, so only that does not wait for another. */
  const [accepted, setAccepted] = useState<CheckedCart>()
  const [isRefused, setIsRefused] = useState(false)
  const status = useId()
  const list = useRef<HTMLDivElement>(null)
  const keepFocus = useFocusKept(list)

  const content = contentOf(shown)
  const isOld = contentOf(result) !== content
  if (accepted && accepted !== result) {
    setAccepted(undefined)
    if (isOld) showNew()
  }
  function showNew() {
    setShown(result)
    setIsRefused(false)
  }
  // Nothing can be pressed that somebody had no time to see, such as a button that came where another one was.
  const isReady = usePaused(content) === content && !isOld

  function accept() {
    keepFocus()
    const refused = onAccept(shown.changes)
    setAccepted(refused ? undefined : result)
    setIsRefused(!!refused)
  }

  const items = itemsOf(shown, { productName, staffName })
  const its = groups.map(([group, title, kind]) => {
    const all = items.filter((item) => item.group === group)
    return { group, title, kind, all, count: all.reduce((n, { count }) => n + count, 0) }
  }).filter(({ count }) => count)
  const summary = [shown.mayPay ? 'รับเงินได้' : 'ยังรับเงินไม่ได้', ...its.map(({ title, count }) => `${title} ${count} ข้อ`)].join(' · ')
  const total = shown.checked.priced?.totalSatang ?? null

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent startAtTop className="sm:max-w-[38rem]">
        <DialogHeader>
          <DialogTitle className="min-w-0 flex-1 text-lg font-semibold">ตรวจก่อนรับเงิน</DialogTitle>
          <IconButton label="ปิด" onClick={onClose}><X className="size-5" /></IconButton>
        </DialogHeader>
        {/* As high with the button as without it, so that nothing under it moves away from the mouse. */}
        <div className="flex h-20 shrink-0 items-center justify-between gap-3 border-b border-border px-5 sm:h-16">
          <DialogDescription id={status} role="status" className="min-w-0 text-sm">{isOld ? `${isRefused ? 'ยังไม่ได้รับทราบ เพราะ' : ''}ผลเปลี่ยนไปแล้ว รายการข้างล่างเป็นของเดิม` : isRefused ? 'ยังไม่ได้รับทราบ ปิดแล้วเปิดแผงนี้ใหม่' : summary}</DialogDescription>
          {isOld && <Button variant="secondary" size="sm" onClick={() => { keepFocus(); showNew() }}>ดูผลใหม่</Button>}
        </div>
        <div ref={list} tabIndex={0} role="region" aria-label="ผลตรวจก่อนรับเงิน" className="flex min-h-0 flex-col gap-5 overflow-y-auto px-5 py-4">
          {its.length === 0 && shown.mayPay && <p className="rounded-md border border-border bg-card px-3 py-2.5 text-md text-muted-foreground">ไม่พบคำเตือนจากข้อมูลที่มี</p>}
          {its.map(({ group, title, kind, all, count }) => (
            <section key={group} className="flex flex-col gap-2">
              <h3 className="font-semibold">{title} {count} ข้อ</h3>
              {all.map((item, i) => (
                <Notice key={i} kind={kind} title={item.title} quiet>
                  {item.lines.map((line, n) => <p key={n} className="wrap-anywhere">{line}</p>)}
                  {item.next && <p>ทางไปต่อ: {item.next}</p>}
                  {item.who && <p>{item.who}</p>}
                </Notice>
              ))}
              {group === 'changed' && shown.isSeller && <Button className="self-start" busy={!isReady} aria-describedby={status} onClick={accept}>รับทราบ {count} ข้อที่เปลี่ยน</Button>}
            </section>
          ))}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>กลับไปแก้ตะกร้า</Button>
          {shown.mayPay && total !== null && <Button variant="action" busy={!isReady} aria-describedby={status} onClick={onPay}>ไปรับเงิน {bahtOf(total)}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
