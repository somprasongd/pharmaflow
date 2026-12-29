import { useEffect, useEffectEvent, useMemo, useState, type ReactNode } from 'react'
import type { Drugs } from '@/local/drug-data'
import { drugNames, isLikeDrug, shownOf } from '@/local/added-products'
import { barcodeIn, longestName, longestUnit, mostSatang, nameIn, newId, type NewProduct } from '@/local/new-product'
import { nameKeys, type SaleProduct } from '@/local/products'
import type { Saved } from '@/local/sale-store'
import { withDigits } from '@/ui/answers'
import { Button } from '@/ui/button'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { RadioField, TextField } from '@/ui/form-fields'
import { Notice } from '@/ui/notice'
import { formOf, nameInSale, readAmount, whyNot } from './sale-words'
import { failures } from './till-words'
import type { Sale } from './use-sale'

/** What somebody scanned or searched, and the shop does not have. code: empty when it was a search. */
export interface ToCreate { name: string; code: string; quantity: number }

interface NewProductDialogProps {
  sale: Sale
  start: ToCreate
  drugs: Drugs | null | undefined
  now: () => number
  save: (its: NewProduct) => Promise<Saved>
  focusAfter: () => HTMLElement | null
  /** isAdded: it is in the bill. */
  onClose: (isAdded: boolean) => void
  children?: ReactNode
}

const byPharmacist = 'ให้เภสัชกรเพิ่มที่ สินค้า > รายการสินค้า แล้วจึงขาย'
/** A scanner that is as slow as a person types into the field where the focus is, also behind what is there. */
const hasBarcode = (text: string) => { const plain = withDigits(text).replace(/\s/g, ''); return /^\d{8}$|\d{12}/.test(plain) || (plain.match(/(?<!\d)\d{8}(?!\d)/g) ?? []).some((each) => 'code' in barcodeIn(each)) }
function wrongText(typed: string, most: number, what: string) {
  const text = nameIn(typed)
  if (hasBarcode(text)) return 'มีเลขเหมือน Barcode ลบออกก่อน'
  return !text ? `ใส่${what}` : [...text].length > most ? `${what}ยาวได้ไม่เกิน ${most} ตัวอักษร` : null
}

/** A product that is no drug, added to the bill that is being sold (test/scenarios/POS-03.md, from S29 on). */
export function NewProductDialog({ sale, start: { name: first, code, quantity }, drugs, now, save, focusAfter, onClose, children }: NewProductDialogProps) {
  const { around, catalogue } = sale
  const [typed, setTyped] = useState({ name: first, price: '', unit: 'ชิ้น' })
  const type = (field: keyof typeof typed) => (text: string) => setTyped((before) => ({ ...before, [field]: text }))
  const [kind, setKind] = useState<string | null>(null)
  const [isPressed, setPressed] = useState(false)
  const [failed, setFailed] = useState<{ title: string; text: string }>()
  /** The number of the one that is kept. It goes in the bill as soon as the page has it. */
  const [made, setMade] = useState<number>()

  const name = nameIn(typed.name)
  const byName = useMemo(() => {
    const all = new Map<string, SaleProduct[]>()
    for (const product of shownOf(around.products)) for (const key of new Set([product.tradeName, product.nameTh ?? '', `${product.tradeName} ${product.strengthText ?? ''}`].flatMap((its) => nameKeys(its).slice(0, 1)))) all.set(key, [...(all.get(key) ?? []), product])
    return all
  }, [around.products])
  /** Those that the shop has with this barcode or this name. */
  const same = useMemo(() => {
    const scanned = code ? catalogue.scan(code) : null
    if (scanned && scanned.is !== 'unknown') return (scanned.is === 'choose' ? scanned.places : [scanned.place]).map(({ product, unit, because }) => ({ product, unit, because }))
    const [key] = nameKeys(name)
    return ((key && byName.get(key)) || []).slice(0, 3).map((product) => ({ product, unit: undefined, because: [] }))
  }, [catalogue, byName, code, name])
  const known = useMemo(() => drugNames(drugs), [drugs])
  const likeDrug = isLikeDrug(name, known)
  const price = readAmount(typed.price, 'price')
  const barcode = code ? barcodeIn(code) : null
  const wrong = {
    name: wrongText(typed.name, longestName, 'ชื่อสินค้า'), unit: wrongText(typed.unit, longestUnit, 'หน่วย'),
    price: 'wrong' in price ? (price.wrong ?? 'ใส่ราคาขาย') : price.n > mostSatang ? 'ต้องไม่เกิน 1,000,000 บาท' : null,
    kind: kind === null ? 'ตอบก่อนว่าเป็นยาหรือไม่' : null,
  }
  const isBlocked = same.length > 0 || likeDrug || (kind !== null && kind !== 'no')
  /** What is empty is only wrong once somebody wants to go on. */
  const errorOf = (field: keyof typeof typed) => ((isPressed || typed[field].trim()) && wrong[field]) || undefined

  async function add() {
    if (made !== undefined) return
    if (isBlocked || Object.values(wrong).some(Boolean) || 'wrong' in price) return setPressed(true)
    setFailed(undefined)
    const its: NewProduct = { id: newId(), name, unit: nameIn(typed.unit), satang: price.n, barcode: barcode && 'code' in barcode ? barcode.code : null, by: around.person.id, at: now() }
    const saved = await save(its)
    if (saved.is === 'saved') return setMade(its.id)
    setFailed(saved.is === 'failed' ? failures[saved.because] : { title: 'ข้อมูลขายของเครื่องนี้เพิ่งเปลี่ยน', text: 'ปิดกล่องนี้ แล้วลองใหม่' })
  }
  function use(product: SaleProduct, unit: { id: number; name: string } | undefined = sale.offerOf(product, quantity)?.unit) {
    if (unit) sale.add(product, unit, quantity)
    onClose(true)
  }
  const put = useEffectEvent(use)
  const its = made === undefined ? undefined : around.products.get(made)
  useEffect(() => { if (its) put(its) }, [its])

  return (
    <ConfirmDialog title="เพิ่มสินค้าใหม่ในบิล" confirm={`เพิ่มแล้วใส่ ${quantity.toLocaleString('en-US')} ในบิล`} cancel="ไม่เพิ่ม" focusAfter={focusAfter} onConfirm={add} onCancel={() => onClose(false)}>
      {children}
      {failed && <Notice kind="block" title={`ยังไม่ได้เพิ่ม ${failed.title}`}>{failed.text}</Notice>}
      {barcode && <p className="wrap-anywhere">{'code' in barcode ? `Barcode ${barcode.code}` : `จะเพิ่มโดยไม่มี Barcode เพราะ ${code} ${barcode.because === 'wrong' ? 'ไม่ใช่เลข Barcode ที่ถูกต้อง' : 'อาจเป็นเลขบัตรประชาชน'}`}</p>}
      <TextField label="ชื่อสินค้า" autoComplete="off" value={typed.name} onChange={type('name')} error={errorOf('name')} />
      {same.length > 0 && <Notice kind="block" title="ร้านมีสินค้านี้แล้ว ใช้ตัวเดิม"><ul className="flex flex-col items-start gap-2">{same.map(({ product, unit, because }) => {
        const words = [nameInSale(product), unit?.name, formOf(product)].filter(Boolean).join(' · ')
        const why = whyNot(product, because)
        return <li key={`${product.id} ${unit?.id}`} className="wrap-anywhere">{why ? `${words}: ${why}` : <Button variant="outline" className="h-auto! min-h-control py-1.5 text-left whitespace-normal! wrap-anywhere" onClick={() => use(product, unit)}>ใส่ {quantity.toLocaleString('en-US')} {words}</Button>}</li>
      })}</ul></Notice>}
      {!same.length && likeDrug && <Notice kind="block" title="ชื่อนี้ตรงกับชื่อตัวยา จึงเพิ่มจากหน้าขายไม่ได้">{byPharmacist}</Notice>}
      {!drugs && <p className="text-sm text-muted-foreground">เครื่องนี้ยังไม่มีข้อมูลยา จึงตรวจไม่ได้ว่าชื่อนี้ตรงกับชื่อตัวยาหรือไม่</p>}
      <div className="grid grid-cols-2 items-start gap-4">
        <TextField label="ราคาขายต่อหน่วย (บาท)" inputMode="decimal" autoComplete="off" value={typed.price} onChange={type('price')} error={errorOf('price')} />
        <TextField label="หน่วย" autoComplete="off" value={typed.unit} onChange={type('unit')} error={errorOf('unit')} />
      </div>
      <RadioField label="เป็นยาหรือไม่" options={[['no', 'ไม่ใช่ยา'], ['drug', 'เป็นยา'], ['unsure', 'ไม่แน่ใจ']]} value={kind} onChange={setKind} error={(isPressed && wrong.kind) || undefined} />
      {kind !== null && kind !== 'no' && <Notice kind="block" title="ยาและของที่ไม่แน่ใจ เพิ่มจากหน้าขายไม่ได้">{byPharmacist}</Notice>}
    </ConfirmDialog>
  )
}
