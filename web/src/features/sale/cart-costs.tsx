import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { marginOf, soldOf, type CheckedCart } from '@/local/cart-check'
import { Button } from '@/ui/button'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { bahtOf } from '@/ui/money'
import { Notice } from '@/ui/notice'
import { UNKNOWN } from '@/ui/unknown'
import { ToldSince } from './price-dialog'
import type { Sale } from './use-sale'

// What the bill costs and what is left of it, for who may see that (test/scenarios/POS-02.md, from S181 on). The set to sell with has no cost, and
// neither have the cart and the gates: only this asks the server, as somebody opens it, and nothing of the answer is kept after it is closed.

/** By the id of each lot that the server knows: satang as text with up to 6 decimals, or null when nobody knows it. */
export type AskCosts = (lots: number[], signal: AbortSignal) => Promise<ReadonlyMap<number, string | null>>

/** keys: of the lines of the bill. It says of each line what the server compares with what was paid (below in internal/modules/sale/check.go, test/cases/line-cost.json):
 *  the cost of one is rounded to 6 decimals, so half of the last one for each of the base unit belongs to it, and less than a satang is nothing. */
export function profitsOf({ lots, bill: { lines }, checked: { priced, taken: all } }: Pick<CheckedCart, 'lots' | 'bill' | 'checked'>, keys: readonly number[], costs: Awaited<ReturnType<AskCosts>>) {
  const short = all && !all.lines && all.why === 'short' ? all.short : []
  const isUnread = !all || (!all.lines && all.why === 'wrong_input')
  return lines.map((_, i) => {
    const [taken, soldSatang] = [lots.get(keys[i]!), soldOf(priced, i)]
    // Also of a lot that somebody chose: what is beyond it is of nobody knows which.
    const why = short.some((s) => s.line === i) ? 'ของไม่พอ จึงยังไม่รู้ว่าตัดจาก Lot ใด' : taken ? null : isUnread ? 'เครื่องนี้เลือก Lot ให้บิลนี้ไม่ได้ จึงยังไม่รู้ว่าตัดจาก Lot ใด' : 'วันบนกล่องไม่ตรงกับ Lot ในระบบ จึงยังไม่รู้ว่าเป็น Lot ใด'
    const notKnown = { soldSatang, ...marginOf(null, soldSatang), why }
    if (!taken?.length || why) return notKnown
    let twice = 0n // what it cost, in halves of a millionth of a satang
    for (const { lotId, quantity } of taken) {
      const [, whole, part = ''] = /^(\d+)(?:\.(\d{1,6}))?$/.exec(costs.get(lotId) ?? '') ?? []
      if (whole === undefined) return notKnown
      twice += (2n * BigInt(`${whole}${part.padEnd(6, '0')}`) + 1n) * BigInt(quantity)
    }
    return { soldSatang, ...marginOf(twice / 2_000_000n, soldSatang), why }
  })
}

const money = (satang: number | null) => (satang === null ? UNKNOWN : bahtOf(satang))
const profitWords = (satang: number | null) => (satang === null ? `กำไร ${UNKNOWN}` : satang < 0 ? `ขาดทุน ${bahtOf(-satang)}` : `กำไร ${bahtOf(satang)}`)
/** Null as soon as one is: a part is not taken for the whole. */
const sumOf = (all: readonly (number | null)[]) => all.reduce<number | null>((n, each) => (n === null || each === null ? null : n + each), 0)

/** The button goes as soon as it is pressed, and the keyboard would be lost with it. */
const stay = (button: HTMLElement) => button.closest<HTMLElement>('[role=dialog]')?.focus({ preventScroll: true })

interface CostsProps { sale: Sale; ask: AskCosts; isPaying: boolean; focusAfter: () => HTMLElement | null }

/** It goes with the person, with the lock and with a payment, and what it shows goes with it. */
export function CartCosts({ isPaying, ...its }: CostsProps) {
  const [isOpen, setOpen] = useState(false)
  if (isOpen && isPaying) setOpen(false)
  return <><Button size="sm" variant="outline" className="self-start" data-does="costs" busy={isPaying} onClick={() => setOpen(true)}>ทุนและกำไร</Button>{isOpen && <CostsDialog {...its} onClose={() => setOpen(false)} />}</>
}

function CostsDialog({ sale, ask, focusAfter, onClose }: Omit<CostsProps, 'isPaying'> & { onClose: () => void }) {
  const { cart, result, nameOf } = sale
  const ids = [...new Set([...result.lots.values()].flat().map(({ lotId }) => lotId))].toSorted((a, b) => a - b)
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: ['cart-costs', ids], queryFn: ({ signal }) => ask(ids, signal),
    retry: false, networkMode: 'always', refetchOnWindowFocus: false, gcTime: 0, staleTime: 0,
  })
  // After an error what was there before may be of who has no right any more.
  const all = data && !error ? profitsOf(result, cart.lines.map(({ key }) => key), data) : null
  const unknown = all?.filter(({ costSatang }) => costSatang === null).length
  return (
    <ConfirmDialog title="ทุนและกำไรของบิลนี้" description="เห็นเฉพาะคนที่มีสิทธิ์ · ไม่เก็บในเครื่องนี้" cancel="กลับไปขายต่อ" startAtTop focusAfter={focusAfter} onConfirm={onClose} onCancel={onClose}>
      {/* On top of the lines, wherever somebody is in a long bill. */}
      <div className="sticky top-0 empty:hidden"><ToldSince sale={sale} /></div>
      {error && <Notice kind="unknown" title="ดูทุนไม่ได้" actions={<Button variant="outline" busy={isFetching} onClick={(event) => { stay(event.currentTarget); void refetch() }}>ลองใหม่</Button>}>{error.message} · ทุนดูได้เฉพาะตอนต่อเซิร์ฟเวอร์ได้ ขายต่อได้ตามปกติ</Notice>}
      {!all && !error && <p role="status">กำลังโหลด…</p>}
      {all && <>
        <ul aria-label="ทุนและกำไรแต่ละรายการ" className="flex flex-col divide-y divide-border">
          {all.map(({ soldSatang, costSatang, profitSatang, why }, i) => (
            <li key={cart.lines[i]!.key} className="flex flex-col py-2 tabular-nums">
              <span className="font-semibold wrap-anywhere">{nameOf(cart.lines[i]!.productId)}</span>
              <span>ขาย {money(soldSatang)} · ทุน {money(costSatang)} · {profitWords(profitSatang)}</span>
              {why && <span className="text-sm text-muted-foreground">{why}</span>}
            </li>
          ))}
        </ul>
        <p className="font-semibold tabular-nums">รวมทั้งบิล: ขาย {money(sumOf(all.map((l) => l.soldSatang)))} · ทุน {money(sumOf(all.map((l) => l.costSatang)))} · {profitWords(sumOf(all.map((l) => l.profitSatang)))}{!!unknown && ` · ไม่ทราบทุน ${unknown} รายการ`}</p>
        <p className="text-sm text-muted-foreground">คิดจากทุนของ Lot ที่จะตัด และยอดหลังส่วนลดทุกอย่าง · ยังไม่หัก VAT ที่ขาย</p>
      </>}
    </ConfirmDialog>
  )
}
