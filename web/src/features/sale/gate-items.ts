import type { Finding, PricedLine, ProductToSell, SaleFacts, TakenLots } from '@pharmaflow/rules'
import { isObject, isWhole, unitOf, type topicNames } from '@/local/cart'
import type { Change, CheckedCart } from '@/local/cart-check'
import { formatExpiry } from '@/ui/dates'
import { bahtOf } from '@/ui/money'
import { kinds, legalClasses } from '@/ui/product-words'
import { UNKNOWN } from '@/ui/unknown'
import { topics, wordsOf, type Group } from './gate-words'

/** One thing that the panel says. count: how many gates it stands for. */
export interface Item { group: Group; title: string; lines: string[]; next: string; who: string; count: number }
export interface Names { productName: (id: number) => string; staffName: (id: number) => string }

const missing = (of: TakenLots | null, line?: number) => (of && !of.lines && of.why === 'short' ? of.short.reduce((n, s) => n + (line === undefined || s.line === line ? s.missing : 0), 0) : 0)
const fromTo = (title: string, from: string, to: string): Item => ({ group: 'changed', title, lines: [`เดิม ${from} · ตอนนี้ ${to}`], next: '', who: '', count: 1 })
const isUnbuilt = (f: Finding) => f.because === 'not_built'
const together = (f: Finding) => `${f.outcome} ${f.by} ${f.lines.join()}`

/** Everything that checkCart found, in one list. The rules decided it all: this only finds words. */
export function itemsOf({ cart, checked: { findings, priced, taken }, stops, changes, raised, wrongLots, isSeller }: CheckedCart, { productName, staffName }: Names): Item[] {
  const unitName = (productId: number, unitId: number) => cart.seen.find((s) => s.productId === productId && unitOf(s, { unitId }))?.units.find((u) => u.id === unitId)?.name ?? `หน่วย${UNKNOWN}`
  const smallest = (productId: number) => cart.seen.find((s) => s.productId === productId)?.units.find((u) => u.factor === 1)?.name ?? 'หน่วยเล็กสุด'
  const nameOfKey = (key: number | null) => productName(cart.lines.find((l) => l.key === key)!.productId)

  function lineOf(i: number, isShort: boolean) {
    const line = cart.lines[i]
    if (!line) return `รายการที่ ${i + 1}`
    const lacks = isShort ? missing(taken, i) : 0
    return `${productName(line.productId)} ${line.quantity.toLocaleString('en-US')} ${unitName(line.productId, line.unitId)}${lacks ? ` · ขาด ${lacks.toLocaleString('en-US')} ${smallest(line.productId)}` : ''}`
  }
  const isStop = (f: Finding) => stops.some((s) => JSON.stringify(s) === JSON.stringify(f))
  // Gates without rules yet that are about the same lines are said together, or nobody would read the others.
  const unbuilt = findings.filter(isUnbuilt)
  const sorts = [...new Set(unbuilt.map(together))].map((sort) => unbuilt.filter((f) => together(f) === sort))
  const found = [...findings.filter((f) => !isUnbuilt(f)).map((f) => [f]), ...sorts].map((all): Item => {
    const [f] = all as [Finding]
    const about = isUnbuilt(f) ? [`เรื่องที่ตรวจไม่ได้: ${all.map(({ gate }) => topics[gate!] ?? `ด่าน ${gate}`).join(' · ')}`] : []
    return { ...wordsOf(f, isStop(f)), lines: [...(f.lines.length ? f.lines.map((i) => lineOf(i, f.gate === 11 || f.gate === 12)) : ['ทั้งบิล']), ...about], count: all.length }
  })

  const lotsText = (its: TakenLots, productId: number) => (its.lines ? (its.lines.flat().some((l) => l.expiresOn === null) ? 'พอ แต่ไม่ทราบวันหมดอายุ' : 'พอ') : its.why === 'short' ? `ขาด ${missing(its).toLocaleString('en-US')} ${smallest(productId)}` : 'อ่านข้อมูล Lot ไม่ได้')
  const changed = changes.map((c): Item => {
    switch (c.what) {
      case 'gone': return { group: 'blocked', title: 'ไม่มีสินค้าหรือหน่วยนี้ในเครื่องแล้ว', lines: [`${productName(c.productId)} · ${unitName(c.productId, c.unitId)}`], next: 'เอาบรรทัดนี้ออกจากบิล', who: 'คนขายทำได้', count: 1 }
      case 'product': return fromTo(`${productName(c.productId)}: ${Object.hasOwn(fieldNames, c.field) ? fieldNames[c.field as Field] : c.field}`, valueOf(c.field, c.from), valueOf(c.field, c.to))
      case 'unit': return fromTo(`${productName(c.productId)}: ${c.field === 'name' ? 'ชื่อหน่วย' : `จำนวนใน 1 ${unitName(c.productId, c.unitId)}`}`, `${c.from}`, `${c.to}`)
      case 'price': return fromTo(`${productName(c.productId)}: ราคาปกติของบรรทัดนี้`, amountOf(c.from), amountOf(c.to))
      case 'lots': return fromTo(`${productName(c.productId)}: ของที่มี`, lotsText(c.from, c.productId), lotsText(c.to, c.productId))
      case 'given': return { ...fromTo(c.key === null ? 'ส่วนลดท้ายบิล' : `${nameOfKey(c.key)}: ราคาหรือส่วนลดที่ให้ไว้`, '', ''), lines: [`${staffName(c.by)} เป็นคนให้`] }
      default: return { ...fromTo(`ข้อมูลที่หน้านี้ยังไม่มีคำอธิบาย (${(c as Change).what})`, '', ''), lines: [] }
    }
  })

  const own: Item[] = [
    ...(isSeller ? [] : [{ group: 'blocked' as const, title: 'บิลนี้อยู่ในชื่อคนขายคนอื่น', lines: [staffName(cart.sellerId)], next: 'รับช่วงบิลก่อน จึงแก้ตะกร้าและรับเงินได้', who: 'คนที่ใช้เครื่องนี้ทำได้', count: 1 }]),
    ...raised.map((key): Item => {
      const line = priced?.lines[cart.lines.findIndex((l) => l.key === key)]
      return { group: 'blocked', title: 'แก้ราคาสูงกว่าราคาปกติ', lines: [nameOfKey(key), ...(line ? [`ปกติ ${amountOf(line.normal)} · บิลนี้ ${amountOf(line)}`] : [])], next: 'ใช้ราคาปกติ หรือให้คนที่มีสิทธิ์แก้ราคารับช่วงบิล', who: 'คนขายใช้ราคาปกติได้เอง', count: 1 }
    }),
  ]
  const wrong: Item[] = wrongLots.length ? [{
    group: 'unknown', title: 'ข้อมูลของ Lot ในเครื่องผิด จึงไม่นับเป็นของที่มี', next: 'ให้คนที่ดูแล Stock แก้ข้อมูล Lot', who: '', count: wrongLots.length,
    // They are wrong, so nothing in them can be relied on.
    lines: wrongLots.map((lot: unknown) => {
      const { id, productId, expiresOn } = isObject(lot) ? lot : {}
      return `Lot เลขที่ในระบบ ${isWhole(id, 1) ? id : UNKNOWN} · ${isWhole(productId, 1) ? productName(productId) : 'ไม่ทราบว่าเป็นของสินค้าใด'} · หมดอายุ ${formatExpiry(typeof expiresOn === 'string' ? expiresOn : null)}`
    }),
  }] : []
  return [...own, ...found, ...changed, ...wrong]
}

const amountOf = ({ totalSatang }: Pick<PricedLine, 'totalSatang'>) => (totalSatang === null ? `${UNKNOWN}ราคา` : bahtOf(totalSatang))

type Field = keyof ProductToSell | keyof Pick<SaleFacts, (typeof topicNames)[number]>
const fieldNames: Record<Field, string> = {
  kind: 'ชนิดสินค้า', legalClass: 'ประเภทตามกฎหมาย', isForSale: 'ร้านเปิดขาย', needsPharmacist: 'รอเภสัชกรตรวจ', namedLikeDrug: 'ชื่อ เลขทะเบียน หรือ Barcode ตรงกับฐานยา',
  isInfantFormula: 'เป็นนมผงทารก', hasIngredient: 'มีตัวยา', drugBulkPrice: 'ร้านเปิดราคาซื้อมากของยา', drugItemDiscount: 'ร้านเปิดส่วนลดรายการของยา', drugBillDiscount: 'ร้านเปิดส่วนลดท้ายบิลของยา',
}
function valueOf(field: string, value: unknown) {
  if (typeof value === 'boolean') return value ? 'ใช่' : 'ไม่ใช่'
  if (typeof value !== 'string') return field === 'legalClass' ? 'ไม่ระบุ' : UNKNOWN
  return [...(field === 'legalClass' ? legalClasses : kinds)].find(([code]) => code === value)?.[1] ?? value
}
