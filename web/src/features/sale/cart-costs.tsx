import { useQuery } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import type { CheckedCart } from '@/local/cart-check'
import { Button } from '@/ui/button'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { bahtOf } from '@/ui/money'
import { Notice } from '@/ui/notice'
import { UNKNOWN } from '@/ui/unknown'
import type { Sale } from './use-sale'

// What the bill costs and what is left of it, for who may see that (test/scenarios/POS-02.md, from S181 on). The set to sell with has no cost, and
// neither have the cart and the gates: only this asks the server, as somebody opens it, and nothing of the answer is kept after it is closed.

/** By the id of each lot that the server knows: satang as text with up to 6 decimals, or null when nobody knows it. */
export type AskCosts = (lots: number[], signal: AbortSignal) => Promise<ReadonlyMap<number, string | null>>
const small = 1_000_000n

/** keys: of the lines of the bill. A part of a satang counts as a whole one, so no profit looks larger than it is. */
export function profitsOf({ lots, bill: { lines }, checked: { priced, taken: all } }: Pick<CheckedCart, 'lots' | 'bill' | 'checked'>, keys: readonly number[], costs: Awaited<ReturnType<AskCosts>>) {
  const short = all && !all.lines && all.why === 'short' ? all.short : []
  return lines.map((_, i) => {
    const [taken, its] = [lots.get(keys[i]!), priced?.totalSatang == null ? undefined : priced.lines[i]]
    const soldSatang = its?.totalSatang == null ? null : its.totalSatang - (its.shareSatang ?? 0)
    // Also of a lot that somebody chose: what is beyond it is of nobody knows which.
    const why = short.some((s) => s.line === i) ? 'ของไม่พอ จึงยังไม่รู้ว่าตัดจาก Lot ใด' : taken ? null : 'วันบนกล่องไม่ตรงกับ Lot ในระบบ จึงยังไม่รู้ว่าเป็น Lot ใด'
    if (!taken?.length || why) return { soldSatang, costSatang: null, profitSatang: null, why }
    let sum = 0n
    for (const { lotId, quantity } of taken) {
      const [, whole, part = ''] = /^(\d+)(?:\.(\d{1,6}))?$/.exec(costs.get(lotId) ?? '') ?? []
      if (whole === undefined) return { soldSatang, costSatang: null, profitSatang: null, why }
      sum += BigInt(`${whole}${part.padEnd(6, '0')}`) * BigInt(quantity)
    }
    const costSatang = Number((sum + small - 1n) / small)
    return { soldSatang, costSatang, profitSatang: soldSatang === null ? null : soldSatang - costSatang, why }
  })
}

const money = (satang: number | null) => (satang === null ? UNKNOWN : bahtOf(satang))
const profitWords = (satang: number | null) => (satang === null ? `กำไร ${UNKNOWN}` : satang < 0 ? `ขาดทุน ${bahtOf(-satang)}` : `กำไร ${bahtOf(satang)}`)
/** Null as soon as one is: a part is not taken for the whole. */
const sumOf = (all: readonly (number | null)[]) => all.reduce<number | null>((n, each) => (n === null || each === null ? null : n + each), 0)

interface CostsProps { sale: Sale; ask: AskCosts; isPaying: boolean; focusAfter: () => HTMLElement | null; /** What the dialog says of a scan that came over it. */ children?: ReactNode }

/** It goes with the person and with the lock, and what it shows goes with it. */
export function CartCosts({ isPaying, ...its }: CostsProps) {
  const [isOpen, setOpen] = useState(false)
  return <><Button size="sm" variant="outline" className="self-start" data-does="costs" busy={isPaying} onClick={() => setOpen(true)}>ทุนและกำไร</Button>{isOpen && !isPaying && <CostsDialog {...its} onClose={() => setOpen(false)} />}</>
}

function CostsDialog({ sale: { cart, result, nameOf }, ask, focusAfter, onClose, children }: Omit<CostsProps, 'isPaying'> & { onClose: () => void }) {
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
      {children}
      {error && <Notice kind="unknown" title="ดูทุนไม่ได้" actions={<Button variant="outline" busy={isFetching} onClick={() => void refetch()}>ลองใหม่</Button>}>{error.message} · ทุนดูได้เฉพาะตอนต่อเซิร์ฟเวอร์ได้ ขายต่อได้ตามปกติ</Notice>}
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
        <p className="font-semibold tabular-nums">รวมทั้งบิล: ทุน {money(sumOf(all.map((l) => l.costSatang)))} · {profitWords(sumOf(all.map((l) => l.profitSatang)))}{!!unknown && ` · ไม่ทราบทุน ${unknown} รายการ`}</p>
        <p className="text-sm text-muted-foreground">คิดจากทุนของ Lot ที่จะตัด และยอดหลังส่วนลดทุกอย่าง · ยังไม่หัก VAT ที่ขาย</p>
      </>}
    </ConfirmDialog>
  )
}
