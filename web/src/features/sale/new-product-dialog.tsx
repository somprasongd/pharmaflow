import { useEffect, useEffectEvent, useMemo, useState, type ReactNode } from 'react'
import type { Drugs } from '@/local/drug-data'
import { drugNames, isLikeDrug, shownOf } from '@/local/added-products'
import { addDrug, canSearch, findDrugs, isDrugName, type CentralDrug, type FoundDrugs } from '@/local/central-drugs'
import { barcodeIn, isNew, longestName, longestUnit, mostSatang, nameIn, newId, type NewProduct } from '@/local/new-product'
import { nameKeys, type SaleProduct } from '@/local/products'
import type { Saved } from '@/local/sale-store'
import { compare, plainly, strengthsIn } from '@/local/strength'
import { withDigits } from '@/ui/answers'
import { Button } from '@/ui/button'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { RadioField, TextField } from '@/ui/form-fields'
import { Notice } from '@/ui/notice'
import { codeOf } from '@/ui/scan'
import { legalClasses } from '@/ui/product-words'
import { productName, UNKNOWN } from '@/ui/unknown'
import { formOf, nameInSale, priceWords, readAmount, whyNot } from './sale-words'
import { failures } from './till-words'
import type { Sale } from './use-sale'

/** What somebody scanned or searched, and the shop does not have. code: empty when it was a search. */
export interface ToCreate { name: string; code: string; quantity: number }

/** The central data, as long as the server is there. mayAdd: whoever is here may add a drug from it with its price. */
export interface Central { mayAdd: boolean; pull: () => void }

export interface NewProductDialogProps {
  sale: Sale
  start: ToCreate
  drugs: Drugs | null | undefined
  central: Central | undefined
  now: () => number
  /** isDrug: what the central data says of the name. Then it is not kept. It is asked in there, so that it goes on when the screen is locked. */
  save: (its: NewProduct, isDrug: Promise<boolean>) => Promise<Saved | { is: 'drug' }>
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

const isOtherStrength = (a: string | null, b: string | null) => !!a && !!b && strengthsIn(plainly(a)).strengths.some((each) => compare(each, strengthsIn(plainly(b)).strengths, []) === 'differs')
/** What a press led to is where nobody looks on a small screen, and the button seems to do nothing. */
const Told = ({ children }: { children: ReactNode }) => <div ref={bringUp}>{children}</div>
const bringUp = (place: HTMLElement | null) => place?.scrollIntoView({ block: 'nearest' })

/** A product that is no drug, added to the bill that is being sold (test/scenarios/POS-03.md, from S29 on). */
export function NewProductDialog({ sale, start: { name: first, code: scannedBefore, quantity }, drugs, central, now, save, focusAfter, onClose, children }: NewProductDialogProps) {
  const { around, catalogue } = sale
  const [typed, setTyped] = useState({ name: first, code: scannedBefore, price: '', unit: 'ชิ้น' })
  const type = (field: keyof typeof typed) => (text: string) => setTyped((before) => ({ ...before, [field]: text }))
  const [kind, setKind] = useState<string | null>(null)
  const [isPressed, setPressed] = useState(false)
  const [failed, setFailed] = useState<{ title: string; text: string }>()
  /** The one that is kept. It goes in the bill as soon as the page has it, and a drug only with the price that was typed. */
  const [made, setMade] = useState<{ product: number; unit?: number; satang: number }>()
  // Each is of the name that was typed then, and does not count for another one.
  const [found, setFound] = useState<{ name: string; its: FoundDrugs | null | 'asking' }>()
  const [picked, setPicked] = useState<{ name: string; drug: CentralDrug; from: FoundDrugs | null | 'asking' | undefined }>()
  const [doubt, setDoubt] = useState<{ name: string; isSure: boolean }>()

  const name = nameIn(typed.name)
  // As the search reads it: with the keyboard in Thai, or with the gaps that are on the box.
  const code = withDigits(codeOf(typed.code)).replace(/\s/g, '')
  const drug = picked?.name === name ? picked.drug : undefined
  const isDoubted = doubt?.name === name && !doubt.isSure
  const byName = useMemo(() => {
    const all = new Map<string, SaleProduct[]>()
    for (const product of shownOf(around.products)) for (const key of new Set([product.tradeName, product.nameTh ?? '', `${product.tradeName} ${product.strengthText ?? ''}`].flatMap((its) => nameKeys(its).slice(0, 1)))) all.set(key, [...(all.get(key) ?? []), product])
    return all
  }, [around.products])
  /** Those that the shop has with this barcode or this name. */
  const same = useMemo(() => {
    const scanned = code ? catalogue.scan(code) : null
    if (scanned && scanned.is !== 'unknown') return (scanned.is === 'choose' ? scanned.places : [scanned.place]).map(({ product, unit, because }) => ({ product, unit, because }))
    if (drug) return [around.products.get(drug.productId ?? 0)].flatMap((product) => (product ? [{ product, unit: undefined, because: [] }] : []))
    const [key] = nameKeys(name)
    return ((key && byName.get(key)) || []).slice(0, 3).map((product) => ({ product, unit: undefined, because: [] }))
  }, [catalogue, byName, around.products, code, name, drug])
  /** Those that the shop may have added by itself, before the one that was picked: with its name, and no other strength as far as that is known. It may be of another maker, so nobody has to take it. */
  const alike = useMemo(() => {
    const names = drug && !same.length ? [drug.tradeName, drug.nameTh ?? ''].flatMap((its) => [`${its} ${drug.strengthText ?? ''}`, its]) : []
    const all = new Set(names.flatMap((its) => byName.get(nameKeys(its)[0] ?? '') ?? []))
    return [...all].filter(({ id, product, strengthText }) => !isNew(id) && (product?.kind ?? 'drug') === 'drug' && !isOtherStrength(drug!.strengthText, strengthText)).slice(0, 3).map((product) => ({ product, unit: undefined, because: [] }))
  }, [byName, drug, same])
  const known = useMemo(() => drugNames(drugs), [drugs])
  const likeDrug = isLikeDrug(name, known)
  const price = readAmount(typed.price, 'price')
  const barcode = code ? barcodeIn(code) : null
  const wrong = {
    name: wrongText(typed.name, longestName, 'ชื่อสินค้า'), unit: wrongText(typed.unit, longestUnit, 'หน่วย'),
    price: 'wrong' in price ? (price.wrong ?? 'ใส่ราคาขาย') : price.n > mostSatang ? 'ต้องไม่เกิน 1,000,000 บาท' : null,
    kind: !drug && kind === null ? 'ตอบก่อนว่าเป็นยาหรือไม่' : null,
  }
  const isForOthers = !!drug && !central?.mayAdd
  const isBlocked = same.length > 0 || (drug ? isForOthers : likeDrug || isDoubted || (kind !== null && kind !== 'no'))
  /** What is empty is only wrong once somebody wants to go on. */
  const errorOf = (field: 'name' | 'price' | 'unit') => ((isPressed || typed[field].trim()) && wrong[field]) || undefined

  async function search() {
    setFound({ name, its: 'asking' })
    const its = await findDrugs(name)
    setFound((last) => (last?.name === name ? { name, its } : last))
  }
  function pick(its: CentralDrug) {
    setPicked({ name, drug: its, from: found?.its })
    // Nobody guesses what the smallest unit of a drug is, and what was typed for another unit, such as a box, is not its price. Nor is that of another drug.
    if (central?.mayAdd) setTyped((before) => ({ ...before, unit: its.baseUnit ?? '', price: (!drug || drug.id === its.id) && its.baseUnit === before.unit ? before.price : '' }))
  }

  async function add() {
    if (made) return made.unit === undefined ? undefined : central?.pull()
    if (isBlocked || Object.values(wrong).some(Boolean) || 'wrong' in price) return setPressed(true)
    setFailed(undefined)
    if (drug) {
      const added = await addDrug(drug, nameIn(typed.unit), price.n)
      if ('why' in added) {
        const { why, isHere, itsUnit } = added
        if (itsUnit) setTyped((before) => ({ ...before, unit: itsUnit, price: '' }))
        return setFailed({ title: isHere ? `${productName(drug)} อยู่ในรายการของร้านแล้ว แต่ยังตั้งราคาไม่เสร็จ จึงยังไม่ได้ใส่ในบิล` : `ยังไม่ได้เพิ่ม ${productName(drug)}`, text: why })
      }
      setMade(added)
      return central?.pull()
    }
    const its: NewProduct = { id: newId(), name, unit: nameIn(typed.unit), satang: price.n, barcode: barcode && 'code' in barcode ? barcode.code : null, by: around.person.id, at: now() }
    const before = found?.name === name && found.its !== 'asking' ? found.its : null
    const saved = await save(its, !central || doubt?.name === name || !canSearch(name) ? Promise.resolve(false) : before ? Promise.resolve(before.namesDrug) : isDrugName(name))
    if (saved.is === 'drug') return setDoubt({ name, isSure: false })
    if (saved.is === 'saved') return setMade({ product: its.id, satang: its.satang })
    const { title, text } = saved.is === 'failed' ? failures[saved.because] : { title: 'ข้อมูลขายของเครื่องนี้เพิ่งเปลี่ยน', text: 'ปิดกล่องนี้ แล้วลองใหม่' }
    setFailed({ title: `ยังไม่ได้เพิ่ม ${title}`, text })
  }
  function use(product: SaleProduct, unit: { id: number; name: string } | undefined = sale.offerOf(product, quantity)?.unit) {
    if (unit) sale.add(product, unit, quantity)
    onClose(true)
  }
  const put = useEffectEvent(use)
  const its = made && around.products.get(made.product)
  const offer = its && sale.offerOf(its, quantity)
  // Of a drug the shop may have another price by now, or it waits for a pharmacist. Then whoever sells sees that first.
  const isReady = its && (made.unit === undefined || (offer?.unit.id === made.unit && offer.priced.totalSatang === made.satang * quantity && !its.cannotSellBecause.length))
  useEffect(() => { if (its && isReady) put(its) }, [its, isReady])
  const waits = made?.unit !== undefined && !isReady
  const isOther = waits && !!its && offer?.priced.totalSatang !== null
  const offered = isOther ? [{ product: its, unit: undefined, because: [] }] : same.length || waits ? same : alike

  return (
    <ConfirmDialog title="เพิ่มสินค้าใหม่ในบิล" confirm={waits ? 'ดูข้อมูลใหม่อีกครั้ง' : isForOthers ? undefined : drug ? `เพิ่มยาแล้วใส่ ${quantity.toLocaleString('en-US')} ${nameIn(typed.unit)} ในบิล` : `เพิ่มแล้วใส่ ${quantity.toLocaleString('en-US')} ในบิล`} cancel="ไม่เพิ่ม" focusAfter={focusAfter} onConfirm={add} onCancel={() => onClose(false)}>
      {children}
      {failed && <Told><Notice kind="block" title={failed.title}>{failed.text}</Notice></Told>}
      {barcode && <p className="wrap-anywhere">{drug ? `Barcode ${code} จะยังไม่ผูกกับยานี้ ผูกได้ที่ สินค้า > รายการสินค้า` : 'code' in barcode ? `Barcode ${barcode.code}` : `จะเพิ่มโดยไม่มี Barcode เพราะ ${code} ${barcode.because === 'wrong' ? 'ไม่ใช่เลข Barcode ที่ถูกต้อง' : 'อาจเป็นเลขบัตรประชาชน'}`}</p>}
      <TextField label="ชื่อสินค้า" readOnly={waits} autoComplete="off" value={typed.name} onChange={type('name')} error={errorOf('name')} />
      {central && name && canSearch(name) && !waits && <Button variant="outline" className="self-start" busy={found?.its === 'asking'} onClick={() => void search()}>ค้นในข้อมูลยากลาง</Button>}
      {central && !canSearch(name) && <p className="text-sm text-muted-foreground">ชื่อยาวเกิน 100 ตัวอักษรหรือ 10 คำ จึงตรวจไม่ได้ว่าตรงกับชื่อยาในข้อมูลยากลางหรือไม่</p>}
      {found?.name === name && !waits && (!drug || picked?.from !== found.its) && <FoundList its={found.its} onPick={pick} />}
      {drug && !same.length && !waits && (central?.mayAdd
        ? <Notice kind="warn" title={`จะเพิ่มยา ${productName(drug)}`}><p className="wrap-anywhere">{factsOf(drug)}</p></Notice>
        : <Notice kind="block" title={`พบ ${productName(drug)} เป็นยา จึงเพิ่มเป็นของทั่วไปไม่ได้`}>{central ? 'เรียกเภสัชกร หรือคนที่แก้สินค้าและราคาได้ มาเพิ่มที่เครื่องนี้แล้วจึงขาย' : 'ติดต่อเซิร์ฟเวอร์ไม่ได้ จึงยังเพิ่มยาไม่ได้'}</Notice>)}
      {waits && !isOther && <Told><Notice kind="warn" title="เพิ่มยาแล้ว กำลังรับข้อมูลเข้าเครื่องนี้">ได้ข้อมูลแล้วจะใส่ในบิลให้เอง</Notice></Told>}
      {!scannedBefore && !drug && <TextField label="Barcode (ถ้ามี)" inputMode="numeric" autoComplete="off" data-takes-code value={typed.code} onChange={type('code')} onKeyDown={(event) => { if (event.key === 'Enter') event.preventDefault() }} />}
      {offered.length > 0 && <Notice kind={isOther || same.length ? 'block' : 'warn'} title={isOther ? 'เพิ่มยาแล้ว แต่ยังไม่ได้ใส่ในบิล ดูราคาหรือเหตุก่อน' : same.length ? 'ร้านมีสินค้านี้แล้ว ใช้ตัวเดิม' : 'ร้านมียาชื่อนี้อยู่แล้ว ถ้าเป็นตัวเดียวกันให้ใช้ตัวเดิม'}><ul className="flex flex-col items-start gap-2">{offered.map(({ product, unit, because }) => {
        const own = unit ? undefined : sale.offerOf(product, quantity)
        const words = [nameInSale(product), unit?.name, formOf(product), own && priceWords(own.priced, own.unit.name)].filter(Boolean).join(' · ')
        const why = whyNot(product, because)
        return <li key={`${product.id} ${unit?.id}`} className="wrap-anywhere">{why ? `${words}: ${why}` : <Button variant="outline" className="h-auto! min-h-control py-1.5 text-left whitespace-normal! wrap-anywhere" onClick={() => use(product, unit)}>ใส่ {quantity.toLocaleString('en-US')} {words}</Button>}</li>
      })}</ul></Notice>}
      {!same.length && !drug && likeDrug && <Notice kind="block" title="ชื่อนี้ตรงกับชื่อตัวยา จึงเพิ่มจากหน้าขายไม่ได้">{byPharmacist}</Notice>}
      {!drugs && !drug && <p className="text-sm text-muted-foreground">เครื่องนี้ยังไม่มีข้อมูลยา จึงตรวจไม่ได้ว่าชื่อนี้ตรงกับชื่อตัวยาหรือไม่</p>}
      {(waits || !isForOthers) && <div className="grid grid-cols-2 items-start gap-4">
        <TextField label="ราคาขายต่อหน่วย (บาท)" inputMode="decimal" readOnly={waits} autoComplete="off" value={typed.price} onChange={type('price')} error={errorOf('price')} />
        <TextField label={drug ? 'หน่วยเล็กที่สุดที่ขาย' : 'หน่วย'} hint={drug && !drug.baseUnit ? 'เช่น เม็ด ไม่ใช่กล่องหรือแผง' : undefined} readOnly={waits || !!drug?.baseUnit} autoComplete="off" value={typed.unit} onChange={type('unit')} error={errorOf('unit')} />
      </div>}
      {!drug && <RadioField label="เป็นยาหรือไม่" options={[['no', 'ไม่ใช่ยา'], ['drug', 'เป็นยา'], ['unsure', 'ไม่แน่ใจ']]} value={kind} onChange={setKind} error={(isPressed && wrong.kind) || undefined} />}
      {!drug && kind !== null && kind !== 'no' && <Notice kind="block" title="ยาและของที่ไม่แน่ใจ เพิ่มจากหน้าขายไม่ได้">{byPharmacist}</Notice>}
      {isDoubted && !drug && <Told><Notice kind="warn" title="พบยาชื่อนี้ในข้อมูลยากลาง" actions={<Button variant="outline" onClick={() => setDoubt({ name, isSure: true })}>ยืนยันว่าไม่ใช่ยา</Button>}>ดูที่กล่องก่อน ถ้าเป็นยา ให้กด “ค้นในข้อมูลยากลาง” แล้วเลือกยานั้น</Notice></Told>}
    </ConfirmDialog>
  )
}

/** What tells one from another, before whoever may add it does. */
const factsOf = (its: CentralDrug) => [
  its.nameTh, its.genericName, formOf(its), `ประเภทยา ${legalClasses.find(([code]) => code === its.legalClass)?.[1] ?? UNKNOWN} (ยังไม่มีเภสัชกรตรวจ)`,
  `ผู้ผลิต ${its.manufacturer ?? UNKNOWN}`, `เลขทะเบียน ${its.registrationNo ?? UNKNOWN}`, its.conditionText && `เงื่อนไขของทะเบียน ${its.conditionText}`,
].filter(Boolean).join(' · ')

/** So many are read at a glance. The rest of the name finds it sooner. */
const most = 8
function FoundList({ its, onPick }: { its: FoundDrugs | null | 'asking'; onPick: (drug: CentralDrug) => void }) {
  if (its === 'asking') return <p role="status">กำลังค้นหา…</p>
  if (!its) return <Notice kind="unknown" title="ค้นข้อมูลยากลางไม่ได้">เซิร์ฟเวอร์ไม่ตอบ กดค้นอีกครั้งได้</Notice>
  return (
    <div role="group" aria-label="ยาที่พบในข้อมูลยากลาง" className="flex flex-col items-start gap-2">
      <p role="status">{!its.drugs.length ? (its.isMore ? 'ยังดูไม่ครบทุกรายการ จึงไม่ทราบว่ามียาชื่อนี้หรือไม่ พิมพ์ชื่อเพิ่มให้แคบลง' : 'ไม่พบชื่อนี้ในข้อมูลยากลาง') : its.isMore || its.drugs.length > most ? `แสดง ${Math.min(most, its.drugs.length)} ตัวแรก พิมพ์ชื่อเพิ่มให้แคบลง` : `พบยา ${its.drugs.length} ตัว`}</p>
      {its.drugs.slice(0, most).map((drug) => <Button key={drug.id} variant="outline" className="h-auto! min-h-control py-1.5 text-left whitespace-normal! wrap-anywhere" onClick={() => onPick(drug)}>{[productName(drug), formOf(drug), drug.manufacturer].filter(Boolean).join(' · ')}</Button>)}
    </div>
  )
}
