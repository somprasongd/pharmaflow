import { CalendarClock, Minus, Pencil, Plus, ScanBarcode, Tag, X } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { isWhole, removeLine, setPrice, setQuantity, setUnit, type CartLine } from '@/local/cart'
import { openOf } from '@/local/approve'
import { asksFor } from '@/local/give'
import type { Pictures } from '@/local/pictures'
import type { SaleKeys } from '@/local/sale-keys'
import { withDigits } from '@/ui/answers'
import { Button, IconButton, Key } from '@/ui/button'
import { Empty } from '@/ui/empty'
import { Input } from '@/ui/input'
import { NativeSelect } from '@/ui/native-select'
import { formatExpiry } from '@/ui/dates'
import { bahtOf } from '@/ui/money'
import { StatusBadge } from '@/ui/notice'
import { SmallPicture } from '@/ui/small-picture'
import { UNKNOWN } from '@/ui/unknown'
import { LotDialog } from './lot-dialog'
import { PriceDialog } from './price-dialog'
import { amountOf, askWords, changeWords, cut, howWords, lotWords, noDiscountWords, offOf, priceWords, whyNot } from './sale-words'
import type { Sale } from './use-sale'

/** onDone: the next thing is a scan or a search again. onRemove: a line may go, with what has the focus. search: where that is. chosen: the line that the keys are for. overEmpty: as long as nothing is in the bill. drugs: the lines that may have a label. */
interface SaleCartProps { sale: Sale; keys: SaleKeys; chosen: number | null; onDone: () => void; onRemove: () => void; search: () => HTMLElement | null; staffName: (id: number) => string; drugs?: ReadonlySet<number>; onLabel: (line: number) => void; overEmpty?: ReactNode; pictures?: Pictures | undefined; onPicture: (line: CartLine, picture: Blob) => void }
/** In milliseconds. Nobody opens a list with a key and chooses in it this fast. */
const quickestChoice = 300
export function SaleCart({ sale, overEmpty, ...rest }: SaleCartProps) {
  const { lines } = sale.result.cart // a day on a box of yesterday is not in it
  if (!lines.length) return <>{overEmpty}<Empty icon={ScanBarcode}><p className="font-semibold">ยิง Barcode หรือพิมพ์ชื่อสินค้าได้เลย</p><p className="text-sm">ใส่จำนวนก่อนได้ เช่น 3* แล้วยิง</p></Empty></>
  return <ul aria-label="ตะกร้า" className="flex flex-col">{lines.map((line, i) => <Line key={line.key} {...{ sale, line, i, ...rest }} />)}</ul>
}

function Line({ sale, keys, chosen, line, i, onDone, onRemove, search, staffName, drugs, onLabel, pictures, onPicture }: SaleCartProps & { line: CartLine; i: number }) {
  const { key, productId, unitId, quantity, given } = line
  const [isPricing, setPricing] = useState(false)
  const [isOnLots, setOnLots] = useState(false)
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
  const lots = result.lots.get(key)
  const ofLots = [...(lots ? [lotWords(lots, around.lotNos, base)] : []), ...(line.picked ? ['เลือกเอง'] : []), ...(line.newLotExpiresOn ? [`วันบนกล่อง ${formatExpiry(line.newLotExpiresOn)}`] : [])].join(' · ')
  // Once for the whole bill, at the first of them (POS-02/S176).
  const noDay = result.checked.findings.find((f) => f.because === 'lot_day_unknown')?.lines

  /** What is wrong with what was given, when that came of a change since. */
  function gaveWhat(): [kind: 'block' | 'warn', words: string] | null {
    if (charged?.totalSatang === null && charged.why === 'no_discount') return ['block', noDiscountWords(charged.because, product?.product ?? {}, around.drugItemDiscount)[0]]
    if (!charged || charged.normal.totalSatang === null) return null
    if (charged.totalSatang === null) return result.bill.lines[i]?.overrideSatang === 0 ? ['block', `ส่วนลดไม่น้อยกว่ายอดของบรรทัด ${bahtOf(charged.normal.totalSatang)} แก้ส่วนลดก่อน`] : null
    const [more, isRaised] = [charged.totalSatang - charged.normal.totalSatang, result.raised.includes(key)]
    return more > 0 ? [isRaised ? 'block' : 'warn', `แพงกว่าราคาปกติ ${bahtOf(more)}${isRaised ? ' ต้องให้คนที่มีสิทธิ์แก้ราคารับช่วงบิล' : ''}`] : null
  }
  const gave = gaveWhat()
  /** It names the unit too. */
  const price = charged ? priceWords(charged.normal, unitName) : ''

  const row = useRef<HTMLLIElement>(null)
  const isLast = said?.line === key
  const isChosen = chosen === key
  useEffect(() => { if (said?.line === key || isChosen) row.current?.scrollIntoView({ block: 'nearest' }) }, [said, key, isChosen])

  const remove = () => {
    onRemove()
    run(name, (cart, now) => removeLine(cart, now, key), () => ({ text: `เอา ${name} ${quantity.toLocaleString('en-US')} ${unitName} ออกแล้ว${given ? ` พร้อมที่แก้ไว้ (${howWords(given.how, unitName, offOf(charged))}) ใส่ใหม่จะได้ราคาปกติ` : ''}`, line: null }))
  }
  /** From the cart as it is then: two presses may come before the page is drawn again. In another line than the chosen one it says so, without other words, and that ends the choice. */
  const more = (by: number) => run(name, (cart, now) => setQuantity(cart, now, key, (cart.lines.find((l) => l.key === key)?.quantity ?? NaN) + by), isChosen ? undefined : () => ({ text: said?.text ?? '', line: key }))

  /** The unit that an arrow went to. In Windows that changes the closed list at once, and a unit on the way must not count: two lines may become one of it.
   *  So it counts as a quantity does, with Enter or when the field is left. What somebody takes from the open list counts at once. */
  const [passed, setPassed] = useState<number>()
  const keyAt = useRef(-Infinity)
  function takeUnit(to = passed) {
    setPassed(undefined)
    if (to === undefined || to === unitId) return
    run(name, (cart, now) => setUnit(cart, now, key, to), ({ into }) => ({ text: into === null ? `เปลี่ยนหน่วยของ ${name} เป็น ${units.find(({ id }) => id === to)?.name ?? UNKNOWN}` : `รวม ${name} กับบรรทัดที่มีหน่วยนี้อยู่แล้ว`, line: into ?? key }))
  }
  return (
    // On a phone two lines have to fit over the button to pay (POS-02/S145).
    <li ref={row} data-line={key} className={`flex flex-col gap-2 border-b border-border px-3 py-3 max-sm:py-1 ${isChosen ? 'bg-accent outline-2 -outline-offset-2 outline-primary' : isLast ? 'bg-secondary' : ''}`}>
      <div className="flex items-start justify-between gap-3">
        {/* No higher than the amount, so that a line with one is not higher than another. */}
        {pictures && <SmallPicture className="-my-1" source={pictures(productId)} open={{ label: `ดูรูป ${name}`, onOpen: (picture) => onPicture(line, picture) }} />}
        {/* After the name, where there is room, so that the buttons stay in one row with the names of their keys. */}
        <span className="min-w-0 flex-1 wrap-anywhere"><span className="font-semibold">{name}</span>{ofLots && <> <span className="text-sm text-muted-foreground tabular-nums max-sm:block sm:ml-2">{ofLots}</span></>}</span>
        {isChosen && <span className="ml-auto shrink-0 rounded-sm bg-primary px-1.5 text-sm text-primary-foreground">เลือกอยู่</span>}
        <span className="shrink-0 text-lg font-semibold tabular-nums">{amountOf(charged?.totalSatang)}</span>
      </div>
      <div className="flex flex-wrap items-center gap-2 max-sm:gap-y-0">
        {units.length > 1
          ? <NativeSelect
              className="w-auto! max-w-[12rem]" aria-label={`หน่วยของ ${name}`} value={passed ?? unitId} onBlur={() => takeUnit()}
              onChange={(event) => { onRemove(); const to = Number(event.target.value); if (performance.now() - keyAt.current < quickestChoice) setPassed(to); else takeUnit(to) }}
              onKeyDown={(event) => {
                // Tab may lead to a button that goes with this line.
                onRemove()
                keyAt.current = performance.now()
                if (event.key === 'Escape') setPassed(undefined)
                if (event.key === 'Enter' && !event.isDefaultPrevented()) { event.preventDefault(); onDone() }
              }}
            >
              {units.map(({ id, name: each }) => <option key={id} value={id}>{each}</option>)}
            </NativeSelect>
          : <span className={`px-1 wrap-anywhere ${price && 'max-sm:hidden'}`}>{unitName}</span>}
        {isChosen && units.length > 1 && <Key name={keys.unit} />}
        <span className="flex items-center gap-1">
          <IconButton label={`ลด ${name}`} onClick={() => (quantity > 1 ? more(-1) : remove())}><Minus className="size-5" /></IconButton>
          <Quantity label={`จำนวน ${name}`} value={quantity} onDone={onDone} onSet={(to, typed) => run(`พิมพ์ "${cut(typed)}" ยังเป็น ${quantity.toLocaleString('en-US')} ${unitName} · ${name}`, (cart, now) => setQuantity(cart, now, key, to), () => ({ text: `เปลี่ยนจำนวน ${name} เป็น ${to.toLocaleString('en-US')} ${unitName}`, line: key }), undefined, '', name)} />
          <IconButton label={`เพิ่ม ${name}`} onClick={() => more(1)}><Plus className="size-5" /></IconButton>
          {isChosen && <Key name={keys.quantity} />}
        </span>
        <span className={`text-sm text-muted-foreground tabular-nums ${units.length > 1 ? '' : 'max-sm:order-first max-sm:w-full'}`}>{passed !== undefined && passed !== unitId ? `ยังเป็น ${unitName} · Enter เพื่อเปลี่ยน` : price}</span>
        {/* On a phone that would be one row more (POS-02/S145), and the button of the bill has each drug with a button to print it. */}
        {drugs?.has(key) && <IconButton label={`ฉลากยา ${name}`} className="ml-auto max-sm:hidden" onClick={() => onLabel(key)}><Tag className="size-5" /></IconButton>}
        <IconButton label={`Lot และวันบนกล่องของ ${name}`} data-does="lot" shortcut={isChosen ? keys.lot : undefined} className={drugs?.has(key) ? 'max-sm:ml-auto' : 'ml-auto'} onClick={() => setOnLots(true)}><CalendarClock className="size-5" /></IconButton>
        <IconButton label={`แก้ราคาหรือส่วนลด ${name}`} data-does="price" shortcut={isChosen ? keys.price : undefined} onClick={() => setPricing(true)}><Pencil className="size-5" /></IconButton>
        <IconButton label={`เอา ${name} ออก`} data-does="remove" shortcut={isChosen ? keys.remove : undefined} onClick={remove}><X className="size-5" /></IconButton>
      </div>
      {given && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="wrap-anywhere tabular-nums">{howWords(given.how, unitName, offOf(charged))} · ราคาปกติของบรรทัด {amountOf(charged?.normal.totalSatang)}</span>
          <Button size="sm" variant="outline" aria-label={`ใช้ราคาปกติกับ ${name}`} onClick={() => { onDone(); run(name, (cart, now) => setPrice(cart, now, key, null), () => ({ text: `ใช้ราคาปกติกับ ${name} แล้ว`, line: key })) }}>ใช้ราคาปกติ</Button>
        </div>
      )}
      {given && gave && <StatusBadge kind={gave[0]}>{gave[1]}</StatusBadge>}
      {given && result.isSeller && asksFor(openOf(result), i) && <StatusBadge kind="warn">{`ราคานี้: ${askWords(asksFor(result.stops, i))}`}</StatusBadge>}
      {isPricing && <PriceDialog {...{ sale, line, unitName, staffName }} focusAfter={search} onClose={() => setPricing(false)} />}
      {isOnLots && <LotDialog {...{ sale, line, unitName, base }} focusAfter={search} onClose={() => setOnLots(false)} />}
      {noDay?.[0] === i && <span className="flex flex-wrap items-center gap-2 text-sm"><StatusBadge kind="warn">{`ไม่ทราบวันหมดอายุของ Lot ที่จะตัด${noDay.length > 1 ? ` ${noDay.length} รายการ` : ''}`}</StatusBadge>ดูวันบนกล่องก่อนส่งให้ลูกค้า<Button size="sm" variant="outline" aria-label={`ใส่วันบนกล่องของ ${name}`} onClick={() => setOnLots(true)}>ใส่วัน</Button></span>}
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
