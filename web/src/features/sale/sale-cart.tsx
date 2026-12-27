import { Minus, Plus, ScanBarcode, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { isWhole, removeLine, setQuantity, setUnit, type CartLine } from '@/local/cart'
import { withDigits } from '@/ui/answers'
import { IconButton } from '@/ui/button'
import { Empty } from '@/ui/empty'
import { Input } from '@/ui/input'
import { NativeSelect } from '@/ui/native-select'
import { StatusBadge } from '@/ui/notice'
import { UNKNOWN } from '@/ui/unknown'
import { amountOf, changeWords, cut, priceWords, whyNot } from './sale-words'
import type { Sale } from './use-sale'

/** onDone: the next thing is a scan or a search again. */
export function SaleCart({ sale, onDone, onRemove }: { sale: Sale; onDone: () => void; onRemove: () => void }) {
  const { lines } = sale.cart
  if (!lines.length) return <Empty icon={ScanBarcode}><p className="font-semibold">ยิง Barcode หรือพิมพ์ชื่อสินค้าได้เลย</p><p className="text-sm">ใส่จำนวนก่อนได้ เช่น 3* แล้วยิง</p></Empty>
  return <ul aria-label="ตะกร้า" className="flex flex-col">{lines.map((line, i) => <Line key={line.key} {...{ sale, line, i, onDone, onRemove }} />)}</ul>
}

function Line({ sale, line, i, onDone, onRemove }: { sale: Sale; line: CartLine; i: number; onDone: () => void; onRemove: () => void }) {
  const { key, productId, unitId, quantity } = line
  const { around, run, said, result } = sale
  const { priced, taken } = result.checked
  const name = sale.nameOf(productId)
  const product = around.products.get(productId)
  const units = (product?.units ?? []).filter(({ id, retiredAt }) => id === unitId || retiredAt === null || retiredAt > around.at)
  // What the device does not have any more is still in what was seen.
  const unit = units.find(({ id }) => id === unitId) ?? sale.cart.seen.find((each) => each.productId === productId)?.units.find(({ id }) => id === unitId)
  const unitName = unit?.name ?? `หน่วย${UNKNOWN}`
  const base = product?.units.find(({ factor }) => factor === 1)?.name ?? 'หน่วยฐาน'
  const charged = priced?.lines[i]
  // No lots come with what is not for sale, so nobody can say whether there is enough.
  const isForSale = product?.product.isForSale === true
  const short = isForSale && taken && !taken.lines && taken.why === 'short' ? taken.short.find((each) => each.line === i) : undefined
  const wrong = short ? result.wrongLots.filter((lot) => !isWhole(lot?.productId, 1) || lot.productId === productId) : []
  const changes = result.changes.filter((c) => ('key' in c ? c.key === key : c.productId === productId && (!('unitId' in c) || c.unitId === unitId)))
    .filter((c) => !(c.what === 'product' && c.field === 'isForSale') && !(c.what === 'lots' && (!isForSale || wrong.length)))
  const because = product ? whyNot(product) : ''

  const row = useRef<HTMLLIElement>(null)
  const isLast = said?.line === key
  useEffect(() => { if (said?.line === key) row.current?.scrollIntoView({ block: 'nearest' }) }, [said, key])

  const remove = () => {
    onRemove()
    run(name, (cart, now) => removeLine(cart, now, key), () => ({ text: `เอา ${name} ${quantity.toLocaleString('en-US')} ${unitName} ออกแล้ว`, line: null }))
  }
  /** From the cart as it is then: two presses may come before the page is drawn again. */
  const more = (by: number) => run(name, (cart, now) => setQuantity(cart, now, key, (cart.lines.find((l) => l.key === key)?.quantity ?? NaN) + by))
  return (
    <li ref={row} className={`flex flex-col gap-2 border-b border-border px-3 py-3 ${isLast ? 'bg-secondary' : ''}`}>
      <div className="flex items-start justify-between gap-3">
        <span className="min-w-0 font-semibold wrap-anywhere">{name}</span>
        <span className="shrink-0 text-lg font-semibold tabular-nums">{amountOf(charged?.totalSatang)}</span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {units.length > 1
          ? <NativeSelect className="w-auto! max-w-[12rem]" aria-label={`หน่วยของ ${name}`} value={unitId} onChange={(event) => { const to = Number(event.target.value); run(name, (cart, now) => setUnit(cart, now, key, to), ({ into }) => ({ text: into === null ? `เปลี่ยนหน่วยของ ${name} แล้ว` : `รวม ${name} กับบรรทัดที่มีหน่วยนี้อยู่แล้ว`, line: into ?? key })) }}>
              {units.map(({ id, name: each }) => <option key={id} value={id}>{each}</option>)}
            </NativeSelect>
          : <span className="px-1 wrap-anywhere">{unitName}</span>}
        <span className="flex items-center gap-1">
          <IconButton label={`ลด ${name}`} onClick={() => (quantity > 1 ? more(-1) : remove())}><Minus className="size-5" /></IconButton>
          <Quantity label={`จำนวน ${name}`} value={quantity} onDone={onDone} onSet={(to, typed) => run(`พิมพ์ "${cut(typed)}" ยังเป็น ${quantity.toLocaleString('en-US')} ${unitName} · ${name}`, (cart, now) => setQuantity(cart, now, key, to), () => ({ text: `เปลี่ยนจำนวน ${name} เป็น ${to.toLocaleString('en-US')} ${unitName}`, line: key }))} />
          <IconButton label={`เพิ่ม ${name}`} onClick={() => more(1)}><Plus className="size-5" /></IconButton>
        </span>
        <span className="text-sm text-muted-foreground tabular-nums">{charged && priceWords(charged.normal, unitName)}</span>
        <IconButton label={`เอา ${name} ออก`} className="ml-auto" onClick={remove}><X className="size-5" /></IconButton>
      </div>
      {because && <StatusBadge kind="block">{`ยังรับเงินไม่ได้: ${because}`}</StatusBadge>}
      {[...new Set(changes.map(changeWords))].map((words) => <StatusBadge key={words} kind="warn">{words}</StatusBadge>)}
      {wrong.length > 0 && <span className="flex flex-wrap items-center gap-2 text-sm"><StatusBadge kind="unknown">ข้อมูล Lot ผิด</StatusBadge>{UNKNOWN}ว่าของพอหรือไม่ · Lot เลขในระบบ {wrong.map((lot) => lot?.id ?? UNKNOWN).join(', ')}</span>}
      {short && !wrong.length && <span className="flex flex-wrap items-center gap-2 text-sm"><StatusBadge kind="warn">ของไม่พอ</StatusBadge>ในระบบขาด {short.missing.toLocaleString('en-US')} {base}{short.expired > 0 && ` · มี Lot หมดอายุ ${short.expired.toLocaleString('en-US')}`}{short.keptApart > 0 && ` · มีของที่กักไว้ ${short.keptApart.toLocaleString('en-US')}`}</span>}
    </li>
  )
}

/** What is typed counts with Enter, or when the field is left. Until then, and when it is no quantity, the bill has the old one. */
function Quantity({ label, value, onSet, onDone }: { label: string; value: number; onSet: (to: number, typed: string) => void; onDone: () => void }) {
  const [typed, setTyped] = useState<string>()
  function use(text: string) {
    setTyped(undefined)
    if (typed === undefined || text === `${value}`) return
    const digits = withDigits(text.trim())
    onSet(/^\d+$/.test(digits) ? Number(digits) : NaN, text)
  }
  return (
    <Input
      className="w-20! text-center tabular-nums" inputMode="numeric" autoComplete="off" aria-label={label} value={typed ?? `${value}`}
      onChange={(event) => setTyped(event.target.value)} onFocus={(event) => event.target.select()} onBlur={(event) => use(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === 'Escape') setTyped(undefined)
        // Leaving the field is what makes it count. That of a scanner was stopped before (useScanGuard).
        if (event.key === 'Enter' && !event.isDefaultPrevented()) { event.preventDefault(); onDone() }
      }}
    />
  )
}
