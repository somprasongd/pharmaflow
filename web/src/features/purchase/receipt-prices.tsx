import { useQuery } from '@tanstack/react-query'
import { useRef } from 'react'
import type { GoodsReceipt, GoodsReceiptDetails, GoodsReceiptNewPrice, GoodsReceiptPriceResult, GoodsReceiptUnit, GoodsReceiptUnitPrice } from '@/api/api.gen.schemas'
import { getGetGoodsReceiptQueryKey, getGoodsReceipt } from '@/api/purchase'
import { inTime, loaded } from '@/ui/answers'
import { Button } from '@/ui/button'
import { formatDateTime } from '@/ui/dates'
import { TextField } from '@/ui/form-fields'
import { bahtOf, satangOf } from '@/ui/money'
import { Notice, StatusBadge } from '@/ui/notice'
import { UNKNOWN } from '@/ui/unknown'
import { useFocusKept } from '@/ui/use-focus-kept'
import type { View } from './open-draft'
import { detailsOf, priceUnit, pricesOf, unitKey, withPrice, type PriceDraft } from './receipt-draft'

/** A unit without a price is known to have none, which is neither 0 nor unknown. */
export const asked = (satang: number | null) => (satang === null ? 'ยังไม่ตั้ง' : bahtOf(satang))
export const nextOf = ({ next }: Pick<GoodsReceiptUnitPrice, 'unit' | 'next'>) => next && `ตั้งไว้แล้วว่า ${formatDateTime(next.startsAt)} จะ${next.priceSatang === null ? 'เลิกใช้ราคา' : `เป็น ${bahtOf(next.priceSatang)}`}`

/** All that the costs of a receipt are worked out from, apart from the VAT of the shop. */
const basisOf = ({ taxMode, vatRate, billDiscount, lines }: GoodsReceiptDetails) =>
  JSON.stringify([taxMode, vatRate, billDiscount, lines.map((l) => [l.productId, l.unitFactor, l.qty, l.freeQty, l.lineTotal, l.lineDiscount])])

/** What one of a unit cost in this receipt, over all its lots, in whole satang. Null: not known. */
function costOf(productId: number, factor: number, { lines }: GoodsReceiptDetails, costs: (number | null)[]) {
  let [sum, count] = [0n, 0n]
  for (const [i, l] of lines.entries()) {
    if (l.productId !== productId) continue
    const cost = costs[i] ?? null
    if (cost === null || l.unitFactor === null || l.qty === null || l.freeQty === null) return null
    sum += BigInt(cost)
    count += BigInt(l.qty + l.freeQty) * BigInt(l.unitFactor)
  }
  return count ? Number((2n * sum * BigInt(factor) + count) / (2n * count)) : null
}
function profitText(price: number, cost: number | null) {
  if (cost === null) return 'ไม่ทราบกำไร เพราะไม่ทราบทุน'
  const profit = price - cost
  return `${profit < 0 ? 'ขาดทุน' : 'กำไร'} ${bahtOf(Math.abs(profit))} (${((Math.abs(profit) * 100) / price).toFixed(1)}%)`
}

/** Says the profit at a price. The answer to a save has no costs, so they are asked for whenever what they come from was saved. Nothing for who may not see them. */
function useProfit({ seen, draft }: View) {
  const basis = basisOf(seen.details)
  const { data, error } = useQuery({
    queryKey: [...getGetGoodsReceiptQueryKey(seen.id), 'costs', basis],
    queryFn: ({ signal }) => loaded(getGoodsReceipt(seen.id, { signal: AbortSignal.any([signal, inTime()]) })),
    enabled: seen.costs !== undefined,
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false,
  })
  if (!seen.costs || (data && !data.costs)) return undefined
  return (productId: number, { unitFactor }: GoodsReceiptUnit, price: number) => {
    if (error) return 'โหลดทุนไม่ได้ จึงไม่ทราบกำไร'
    if (!data?.costs || basisOf(data.details) !== basis || basisOf(detailsOf(draft).details) !== basis) return 'กำไรจะคิดใหม่เมื่อบันทึกร่าง'
    return profitText(price, costOf(productId, unitFactor, data.details, data.costs))
  }
}

/** The name of a unit may be long, and a part of a button that is cut off is not read. */
const wraps = 'h-auto! min-h-control max-w-full shrink! py-2 text-left whitespace-normal! wrap-anywhere'

type NewPricesProps = {
  productId: number
  name: string
  view: View
  /** What is typed holds when this person takes the goods in. */
  maySet: boolean
  errorOf: (field: string) => string | undefined
  put: (change: (prices: PriceDraft[]) => PriceDraft[]) => void
}

/** What the shop may ask from now on for each unit of a product. One set for all its lines, so that no two of them differ. */
export function NewPrices({ productId, name, view, maySet, errorOf, put }: NewPricesProps) {
  const whole = useRef<HTMLDivElement>(null)
  const keepFocus = useFocusKept(whole)
  const profit = useProfit(view)
  const sent = pricesOf(view.draft)
  const mine = sent.filter((each) => each.productId === productId)
  const units = (view.seen.unitPrices ?? []).filter((each) => each.productId === productId)
  const isLoaded = units.length > 0
  const nowOf = (unitId: number) => units.find(({ unit }) => unit.unitId === unitId)
  const isTyped = (unitId: number) => mine.some(({ unit }) => unit.unitId === unitId)
  // Until the server says what the units cost, only what was typed before has a field.
  const rows = isLoaded ? units : mine.map(({ unit, seenSatang }) => ({ productId, unit, priceSatang: seenSatang }))
  const changed = isLoaded ? mine.filter(({ unit, seenSatang }) => { const now = nowOf(unit.unitId); return !now || unitKey(now.unit) !== unitKey(unit) || now.priceSatang !== seenSatang }) : []
  const drop = (unitId: number) => { keepFocus(); put((prices) => prices.filter(({ unit }) => unit.unitId !== unitId)) }
  /** With what stands beside it now. Only a press does this. */
  const take = (was: PriceDraft, { unit, priceSatang }: GoodsReceiptUnitPrice) => { keepFocus(); put((prices) => withPrice(prices.filter((each) => each.unit.unitId !== was.unit.unitId), { ...was, unit, seenSatang: priceSatang })) }
  return (
    <div ref={whole} role="group" data-changed={changed.length > 0 || undefined} aria-label={`ราคาขายใหม่ของ ${name}`} tabIndex={-1} className="flex flex-col gap-3 rounded-sm border-t border-border pt-3">
      <p className="text-sm">
        <span className="font-display font-semibold">{maySet ? 'ราคาขายใหม่' : 'เสนอราคาขาย'}</span>{' '}
        {maySet ? 'มีผลทันทีที่คุณยืนยันรับเข้า ลบช่องให้ว่างถ้าไม่เปลี่ยนราคา' : 'เป็นข้อเสนอ ราคาขายยังไม่เปลี่ยนจนกว่าคนที่มีสิทธิ์ตั้งราคาจะยืนยันใบนี้หรือรับข้อเสนอ ลบช่องให้ว่างถ้าไม่เสนอ'}
        {profit && ' · กำไรคิดจากทุนของใบนี้ ยังไม่หัก VAT ที่ขาย'}
      </p>
      {!isLoaded && <p className="text-sm text-muted-foreground">ราคาขายตอนนี้จะขึ้นเมื่อบันทึกร่าง</p>}
      {changed.map((was) => {
        const { unitId } = was.unit
        const next = view.seen.stalePrices?.find((each) => each.unitId === unitId)?.unitNow
        const now = nowOf(unitId) ?? (next ? nowOf(next.unitId) : undefined)
        const isOther = !!now && now.unit.unitId !== unitId
        return (
          <Notice key={unitId} kind="block" title={`ตอนคีย์ ${priceUnit(was.unit)} ขาย ${asked(was.seenSatang)}`} actions={(
            <>
              {now && !(isOther && isTyped(now.unit.unitId)) && <Button variant="outline" className={wraps} onClick={() => take(was, now)}>ใช้ราคาใหม่ {was.typed} {unitKey(now.unit) === unitKey(was.unit) ? 'ต่อ' : `กับ ${priceUnit(now.unit)}`}</Button>}
              <Button variant="outline" className={wraps} onClick={() => drop(unitId)}>เอาราคาใหม่ {priceUnit(was.unit)} ออก</Button>
            </>
          )}>
            {now ? `ตอนนี้ ${priceUnit(now.unit)} ขาย ${asked(now.priceSatang)} ดูว่าราคาใหม่ ${was.typed} ยังถูกไหม` : `ตอนนี้เลิกใช้หน่วยนี้แล้ว เอาราคาใหม่ ${was.typed} ออก`} ยังรับเข้าไม่ได้จนกว่าจะเลือก
          </Notice>
        )
      })}
      <div className="grid grid-cols-2 items-start gap-3 md:grid-cols-4 xl:grid-cols-5">
        {rows.map((row) => {
          const { unit, priceSatang } = row
          const own = mine.find((each) => each.unit.unitId === unit.unitId)
          const at = own ? sent.indexOf(own) : -1
          const error = own && (errorOf(`newPrices.${at}.priceSatang`) ?? errorOf(`newPrices.${at}.unitId`))
          const price = own ? satangOf(own.typed) : priceSatang
          return (
            <TextField key={unit.unitId} label={`${maySet ? 'ราคาขายใหม่' : 'เสนอราคาขาย'} ${priceUnit(unit)}`} inputMode="decimal" autoComplete="off" value={own?.typed ?? ''}
              hint={[`ตอนนี้ ${asked(priceSatang)}`, nextOf(row), !error && price && profit?.(productId, unit, price)].filter(Boolean).join(' · ')}
              error={error}
              // What stood beside it when it was typed first stays with it: another price that came since is only taken with a press.
              onChange={(typed) => put((prices) => withPrice(prices, { ...(own ?? { productId, unit, seenSatang: priceSatang }), typed }))} />
          )
        })}
      </div>
    </div>
  )
}

const changeText = ({ seenSatang, priceSatang, ...unit }: GoodsReceiptNewPrice, nameOf: (product: number) => string) => `${nameOf(unit.productId)} · ${priceUnit(unit)}: ${asked(seenSatang)} → ${bahtOf(priceSatang)}`

/** What a check of the lines of this product says about one unit. Never why: everybody who receives goods reads it. */
function saidOf({ checks, details }: GoodsReceipt, { productId, unitId }: GoodsReceiptNewPrice) {
  const all = checks.lines.filter((_, i) => details.lines[i]?.productId === productId)
  const found = all.flatMap(({ unusual }) => unusual).flatMap(({ prices, acceptedAt, acceptedBy }) => (prices ?? []).filter(({ unit }) => unit.unitId === unitId)
    .map(({ isNew }) => `${isNew ? 'ราคาใหม่' : 'ราคาตอนนี้'}ผิดปกติ · ${acceptedAt ? `${acceptedBy ?? UNKNOWN} รับทราบแล้ว` : 'ยังไม่มีใครรับทราบ'}`))
  return [...new Set(found), ...(all.some(({ unchecked }) => unchecked.includes('price')) ? ['ตรวจราคาไม่ได้ เพราะไม่มีข้อมูลพอ'] : [])]
}

/** Everything about the prices to read before the goods come in. prices: exactly those that are sent as seen, when they are to hold. */
export function PricesToConfirm({ prices, seen, maySet, nameOf }: { prices: GoodsReceiptNewPrice[]; seen: GoodsReceipt; maySet: boolean; nameOf: (product: number) => string }) {
  if (prices.length === 0) return null
  const count = prices.filter(({ seenSatang, priceSatang }) => seenSatang !== priceSatang).length
  return (
    <section aria-label="ราคาขายใหม่">
      <Notice kind="warn" title={count === 0 ? 'ราคาขายใหม่เท่ากับราคาตอนนี้ ไม่มีราคาใดเปลี่ยน' : maySet ? `ราคาขาย ${count} หน่วยจะเปลี่ยนทันทีที่รับเข้า` : `ราคาขายใหม่ ${count} หน่วยเป็นข้อเสนอ ราคาขายยังไม่เปลี่ยน`}>
        <ul className="list-disc pl-5">
          {prices.map((each) => {
            const cost = seen.costs && costOf(each.productId, each.unitFactor, seen.details, seen.costs)
            const now = seen.unitPrices?.find(({ unit }) => unit.unitId === each.unitId)
            return (
              <li key={each.unitId} className="wrap-anywhere">
                {[changeText(each, nameOf), each.seenSatang === each.priceSatang && 'เท่าราคาตอนนี้', cost !== undefined && profitText(each.priceSatang, cost), now && nextOf(now)].filter(Boolean).join(' · ')}
                {saidOf(seen, each).map((said) => <p key={said} className="font-semibold">{said}</p>)}
              </li>
            )
          })}
        </ul>
      </Notice>
    </section>
  )
}

const results: Record<GoodsReceiptPriceResult, ['done' | 'warn' | 'unknown', string]> = {
  set: ['done', 'ตั้งราคาแล้ว'], same: ['unknown', 'เท่าราคาเดิม'], proposed: ['warn', 'เป็นข้อเสนอ ราคาขายไม่เปลี่ยน'],
}

/** What became of each new price when the goods came in, as the server says. */
export function PriceResults({ receipt: { status, details, priceOutcomes }, nameOf }: { receipt: GoodsReceipt; nameOf: (product: number) => string }) {
  if (!details.newPrices?.length) return null
  return (
    <section aria-label="ราคาขายใหม่" className="flex flex-col gap-2">
      <h3 className="font-display text-sm font-semibold">ราคาขายใหม่{status === 'draft' ? ' ที่คีย์ไว้ ยังไม่มีผล' : ' ผลตอนรับเข้า'}</h3>
      <ul className="flex flex-col gap-2">
        {details.newPrices.map((each) => {
          const outcome = priceOutcomes?.find(({ unitId }) => unitId === each.unitId)?.outcome
          const [kind, words] = (outcome && results[outcome]) ?? ['unknown', UNKNOWN] // a newer server may say something else
          return <li key={each.unitId} className="flex flex-wrap items-center gap-2 wrap-anywhere"><span>{changeText(each, nameOf)}</span>{status !== 'draft' && <StatusBadge kind={kind}>{words}</StatusBadge>}</li>
        })}
      </ul>
    </section>
  )
}
