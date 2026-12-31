import { Barcode, Plus, X } from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { readEntry, type Entry } from '@/local/entry'
import type { Pictures } from '@/local/pictures'
import type { Catalogue, Hit } from '@/local/products'
import { Button, IconButton, Key } from '@/ui/button'
import { FieldLabel } from '@/ui/field'
import { Input } from '@/ui/input'
import { StatusBadge } from '@/ui/notice'
import { SmallPicture } from '@/ui/small-picture'
import { UNKNOWN } from '@/ui/unknown'
import { amountOf, formOf, nameInSale, nearWords, priceWords, whyNot } from './sale-words'
import type { Sale } from './use-sale'

/** No list is longer: a few more letters find it sooner. */
const most = 20
/** In milliseconds. Longer than between two keys of a scanner: to search thousands of products for each digit would hold up the scan. */
const pause = 100

type SaleSearchProps = Pick<Sale, 'catalogue' | 'offerOf' | 'around' | 'unread' | 'turn'> & {
  input: RefObject<HTMLInputElement | null>
  /** A barcode that somebody typed. */
  onCode: (entry: Entry) => void
  onPick: (hit: Hit, quantity: number) => void
  /** Of words that no product has. Missing: none can be added now. */
  onNew?: ((words: string, quantity: number) => void) | undefined
  /** An arrow while nothing is typed: to the line before in the bill, or to the next. */
  onMove: (by: 1 | -1) => void
  /** The key that leads here. */
  shortcut: string
  /** On the line of the label. */
  beside?: ReactNode
  pictures?: Pictures | undefined
  /** Under the search, as long as it finds nothing: the bill needs the room. count: how many a press puts in. */
  renderQuick?: ((count: number) => ReactNode) | undefined
}

/** In milliseconds, and in pixels: a second click or tap this soon and this near is still of the first one. */
const [again, near] = [500, 40]
/** The list goes with the choice, and what comes in its place must not get the second click of the same finger. Says which click made the choice. */
function useOnce() {
  const last = useRef<MouseEvent>(undefined)
  useEffect(() => {
    function stop(event: MouseEvent) {
      const was = last.current
      // One of a key is in no place.
      if (!was || !event.detail || event.timeStamp - was.timeStamp > again || Math.hypot(event.clientX - was.clientX, event.clientY - was.clientY) > near) return
      event.preventDefault()
      event.stopPropagation()
      last.current = event
    }
    const over = new AbortController()
    for (const type of ['mousedown', 'click'] as const) document.addEventListener(type, stop, { capture: true, signal: over.signal })
    return () => over.abort()
  }, [])
  return (event: MouseEvent) => { last.current = event }
}

/** What is typed, as scan() of the products takes it when it is a barcode, also one with letters. */
function entryOf(catalogue: Catalogue, typed: string): Entry {
  const entry = readEntry(typed)
  return entry.is === 'words' && entry.words && catalogue.scan(entry.words).is !== 'unknown' ? { is: 'code', quantity: entry.quantity, code: entry.words } : entry
}

export function SaleSearch({ catalogue, offerOf, around, unread, input, onCode, onPick, onNew, onMove, shortcut, beside, turn, pictures, renderQuick }: SaleSearchProps) {
  const id = useId()
  const [typed, setTyped] = useState('')
  // What was typed for one bill, such as 3*, is not for the one that came in its place.
  const [was, setWas] = useState(turn)
  if (was !== turn) { setWas(turn); setTyped('') }
  const [last, setLast] = useState('')
  useEffect(() => { const timer = setTimeout(() => setLast(typed), pause); return () => clearTimeout(timer) }, [typed])
  const shown = typed && last
  const entry = useMemo(() => entryOf(catalogue, shown), [catalogue, shown])
  const found = useMemo(() => (entry.is === 'words' && entry.words ? catalogue.search(entry.words, most) : null), [catalogue, entry])
  // As the list was when the word came. New data for the same word neither moves the rows nor chooses another product.
  const [list, setList] = useState<{ word: string; order: readonly number[]; chosen?: number }>({ word: '', order: [] })
  if (list.word !== shown) {
    // One that is only near may be another drug, so nobody gets it without going there. The others come first.
    setList({ word: shown, order: found?.hits.map(({ product }) => product.id) ?? [], chosen: found?.hits.find(({ nearBecause }) => !nearBecause.length)?.product.id })
  }
  const place = ({ product }: Hit) => (list.order.includes(product.id) ? list.order.indexOf(product.id) : most)
  const hits = (found?.hits ?? []).toSorted((a, b) => place(a) - place(b))
  const at = hits.findIndex(({ product }) => product.id === list.chosen)
  const quantity = entry.is === 'wrong_quantity' ? null : entry.quantity

  const pickOnce = useOnce()
  const pick = (hit: Hit, count: number) => { setTyped(''); onPick(hit, count) }
  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape' && typed) { event.preventDefault(); setTyped('') }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (!typed) return onMove(event.key === 'ArrowDown' ? 1 : -1)
      if (!hits.length) return
      const to = Math.max(0, Math.min(hits.length - 1, at + (event.key === 'ArrowDown' ? 1 : -1)))
      setList({ ...list, chosen: hits[to]!.product.id })
      document.getElementById(`${id}${to}`)?.scrollIntoView({ block: 'nearest' })
    }
    if (event.key !== 'Enter') return
    // That of a scanner was stopped before it came here (useScanGuard). It chooses nothing, but a whole code counts, as when
    // the scanner stopped for a moment in the middle.
    const isPerson = !event.isDefaultPrevented()
    event.preventDefault()
    const now = entryOf(catalogue, event.currentTarget.value)
    if (now.is === 'code') { setTyped(''); onCode(now) }
    // Not from the list of an older word.
    else if (isPerson && now.is === 'words' && event.currentTarget.value === shown && hits[at]) pick(hits[at], now.quantity)
  }

  const now = readEntry(typed)
  const isMissing = entry.is === 'words' && !!found && !found.isTooLong && !found.stopped.length && !hits.some(({ nearBecause }) => !nearBecause.length)
  const status = entry.is === 'wrong_quantity' ? 'จำนวนหน้า * ต้องเป็น 1 ถึง 9,999' : entry.is === 'code' ? `กด Enter เพื่อใส่ Barcode ${entry.code}`
    : !found ? 'ยิงหรือพิมพ์ชื่อสินค้าต่อ' : found.isTooLong ? 'คำค้นยาวเกินไป' : !hits.length ? (found.stopped.length ? 'ไม่มีตัวที่ขายได้' : `ไม่มี "${entry.words}" ในสินค้าของร้าน${unread ? `ที่อ่านได้ · มีสินค้า ${unread} ตัวที่อ่านไม่ได้` : ''}`)
      : `${found.isMore ? `แสดง ${most} รายการแรก พิมพ์เพิ่มให้แคบลง` : `พบ ${hits.length} รายการ`}${at < 0 ? `${hits[0]!.nearBecause.length ? ' มีแต่ผลใกล้เคียง' : ''} กดลูกศรลงเพื่อเลือก` : ''}`
  return (
    <div className="flex min-h-0 flex-col gap-1 *:shrink-0">
      <div className="flex items-center gap-2"><FieldLabel htmlFor={id} className="mr-auto shrink-[99] self-center!">ค้นหาหรือยิง Barcode</FieldLabel>{beside}</div>
      <div className="relative">
        <Barcode className="pointer-events-none absolute top-1/2 left-3 size-6 -translate-y-1/2 text-muted-foreground" />
        <Input
          id={id} ref={input} type="text" autoFocus autoComplete="off" spellCheck={false} maxLength={100} className="h-control-lg! pr-14! pl-12! text-lg!" value={typed}
          role="combobox" aria-autocomplete="list" aria-expanded={hits.length > 0} aria-controls={`${id}list`} aria-activedescendant={hits[at] ? `${id}${at}` : undefined} aria-describedby={`${id}status`}
          onChange={(event) => setTyped(event.target.value)} onKeyDown={onKeyDown}
        />
        {!typed && <span className="pointer-events-none absolute top-1/2 right-4 -translate-y-1/2 text-muted-foreground"><Key name={shortcut} /></span>}
        {typed && <div className="absolute top-1/2 right-1.5 -translate-y-1/2"><IconButton label="ล้างคำค้น" onClick={() => { setTyped(''); input.current?.focus() }}><X className="size-5" /></IconButton></div>}
      </div>
      {/* Over what is said of the typed words, or it would move under the finger when a press takes them. */}
      {!hits.length && renderQuick?.(now.is === 'words' && !now.words ? now.quantity : 1)}
      <p id={`${id}status`} role="status" className="flex flex-wrap items-baseline gap-x-3 text-sm text-muted-foreground empty:hidden">
        {shown.trim() && <>{quantity !== null && <strong className="text-lg font-semibold text-foreground">จะใส่จำนวน {quantity.toLocaleString('en-US')}</strong>}<span className="wrap-anywhere">{status}</span>{found?.stopped.slice(0, 3).map((each) => <span key={each.product.id} className="w-full text-foreground wrap-anywhere">ขายไม่ได้: {nameInSale(each.product)} · {whyNot(each.product)}{each.nearBecause.length > 0 && ` · ${nearWords(each)}`}</span>)}{found && found.stopped.length > 3 && <span>และอีก {found.stopped.length - 3} ตัวที่ขายไม่ได้</span>}</>}
      </p>
      {onNew && isMissing && <Button size="sm" variant="outline" className="self-start" onClick={() => { setTyped(''); onNew(entry.words.trim(), entry.quantity) }}><Plus className="size-4" />เพิ่มเป็นสินค้าใหม่</Button>}
      <div id={`${id}list`} role="listbox" aria-label="ผลค้น" className={hits.length ? 'min-h-24 max-h-[45dvh] shrink! overflow-y-auto rounded-md border border-border bg-card' : 'hidden'}>
        {hits.map((hit, i) => (
          <button key={hit.product.id} id={`${id}${i}`} type="button" role="option" aria-selected={i === at} tabIndex={-1} onClick={({ nativeEvent }) => { if (quantity !== null) { pickOnce(nativeEvent); pick(hit, quantity) } }}
            className={`flex w-full items-start gap-3 border-b border-border px-3 py-2.5 text-left last:border-b-0 ${i === at ? 'bg-secondary' : 'hover:bg-accent'}`}>
            {pictures && <SmallPicture source={pictures(hit.product.id)} />}
            <HitRow hit={hit} offer={offerOf(hit.product, quantity ?? 1)} quantity={quantity ?? 1} base={around.products.get(hit.product.id)?.units.find(({ factor }) => factor === 1)?.name ?? 'หน่วยฐาน'} />
          </button>
        ))}
      </div>
    </div>
  )
}

function HitRow({ hit, offer, quantity, base }: { hit: Hit; offer: ReturnType<Sale['offerOf']>; quantity: number; base: string }) {
  const { product, stock, hasExpired, hasKeptApart } = hit
  const others = [product.nameTh, product.genericName].filter(Boolean).join(' · ')
  const left = [hasExpired && 'Lot หมดอายุ', hasKeptApart && 'ของที่กักไว้'].filter(Boolean).join('และ')
  return (
    <>
      <span className="flex min-w-0 flex-1 flex-col items-start gap-1 text-sm text-muted-foreground">
        <span className={`text-base font-semibold wrap-anywhere ${stock === 'out' ? '' : 'text-foreground'}`}>{nameInSale(product)}</span>
        <span className="wrap-anywhere">{formOf(product)}{others && ` · ${others}`}</span>
        {hit.nearBecause.length > 0 && <StatusBadge kind="warn">{nearWords(hit)}</StatusBadge>}
        {stock === 'out' ? <span className="flex flex-wrap items-center gap-2"><StatusBadge kind="warn">หมด</StatusBadge>{left && `ยังมี ${left}`}</span>
          : <span>ขายได้ {stock === 'unknown' ? UNKNOWN : `${product.stock!.sellable.toLocaleString('en-US')} ${base}`}</span>}
        {product.cannotSellBecause.length > 0 && <span className="wrap-anywhere">ยังรับเงินไม่ได้: {whyNot(product)}</span>}
      </span>
      <span className="max-w-[45%] shrink-0 text-right text-sm wrap-anywhere tabular-nums">
        {offer ? <>{priceWords(offer.priced, offer.unit.name)}{quantity > 1 && <strong className="block font-semibold">{quantity.toLocaleString('en-US')} {offer.unit.name} {amountOf(offer.priced.totalSatang)}</strong>}</> : 'ไม่มีหน่วยที่ขายได้'}
      </span>
    </>
  )
}
