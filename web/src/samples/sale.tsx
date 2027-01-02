import type { ShopPrice } from '@pharmaflow/rules'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { Gate } from '@/app/gate'
import type { Customers } from '@/features/sale/customer-dialog'
import { SalePage } from '@/features/sale/sale-page'
import { TillPage } from '@/features/sale/till-page'
import type { SaleInput, ToPay } from '@/features/sale/use-sale'
import type { Proof, ToApprove } from '@/local/approval'
import type { CheckPin } from '@/local/approve'
import { ceilingOf } from '@/local/give'
import { asProduct } from '@/local/added-products'
import { cleanCustomer } from '@/local/new-customer'
import { newKey } from '@/local/new-key'
import { openBills, type Paid } from '@/local/open-bill'
import { picturesOf } from '@/local/pictures'
import type { LotInSet, ProductInShop, SaleSet } from '@/local/sale-data'
import { Button } from '@/ui/button'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { bahtOf } from '@/ui/money'

// The page to sell on, with a shop that is made up: /samples.html?sale, and ?sale=5000 for so many products. With &pictures two of three products have one, and with &quick=24 so many are quick buttons.

export const price = (satang: number, more: Partial<ShopPrice> = {}): ShopPrice => ({ kind: 'retail', minQty: 1, satang, isTotal: false, isCancelled: false, startsAt: 0, ...more })
export const lot = (id: number, productId: number, more: Partial<LotInSet> = {}): LotInSet => ({ id, productId, lotNo: `DEMO-${id}`, expiresOn: '2099-01-31', sellable: 100, quarantined: 0, toDestroy: 0, ...more })
/** Its units have the numbers 10 and 11 times its own, and the barcodes 9000000<id>1 for one and 9000000<id>2 for a box. */
export const codeOf = (id: number, unit: 1 | 2 = 1) => `9000000${`${id}`.padStart(5, '0')}${unit}`
export const thing = (id: number, tradeName: string, more: Partial<ProductInShop> = {}, prices = [price(4_500)]): ProductInShop => ({
  id, fingerprint: `made-up-${id}`, tradeName, nameTh: null, genericName: null, otherNames: [], strengthText: '500 mg', dosageForm: 'tablet', cannotSellBecause: [], timesSold: 0,
  product: { kind: 'household', needsPharmacist: false, namedLikeDrug: false, isInfantFormula: false, legalClass: null, hasIngredient: false },
  units: [
    { id: id * 10, name: 'แผง', factor: 1, retiredAt: null, prices, barcodes: [{ barcode: codeOf(id), isConfirmed: true }] },
    { id: id * 10 + 1, name: 'กล่อง', factor: 10, retiredAt: null, prices: [price(40_000)], barcodes: [{ barcode: codeOf(id, 2), isConfirmed: true }] },
  ], ...more,
})
const shared = { barcodes: [{ barcode: codeOf(99), isConfirmed: true }] }
const its = (id: number, unit: object) => thing(id, '').units.map((each) => ({ ...each, ...unit }))
export const goods = [
  thing(1, 'Demo Alpha (สมมติ)'), thing(2, 'Demo Beta (สมมติ)', { strengthText: null, dosageForm: null }, []), thing(3, 'Demo Gamma (สมมติ)'),
  thing(4, 'Demo Delta (สมมติ)', { cannotSellBecause: ['suspended', 'not_confirmed'] }), thing(5, 'Demo Omega (สมมติ)', { cannotSellBecause: ['something_new'] }),
  thing(6, 'Demo Twin One (สมมติ)', { units: its(6, shared).slice(0, 1) }), thing(7, 'Demo Twin Two (สมมติ)', { units: its(7, shared).slice(0, 1), cannotSellBecause: ['not_in_shop'] }),
  thing(8, `Demo Sunscreen ${'ชื่อยาวมาก '.repeat(12)}(สมมติ)`),
]
export const setOf = (products = goods, lots = [lot(1, 1), lot(2, 2), lot(3, 3, { expiresOn: '2020-01-31', quarantined: 2 }), lot(5, 5), lot(6, 6), lot(8, 8)]): SaleSet => ({
  shopId: 1, deviceId: 1, epoch: 'demo', position: 1, serverTime: Date.UTC(2026, 11, 24, 7, 5), settings: { drugBulkPrice: false, drugItemDiscount: false, drugBillDiscount: false, needsShift: false }, products, lots,
  shop: { name: 'ร้านสมมติ', legalName: 'สมมติ จำกัด', addressShort: null, taxAddress: null, phone: null, licenseNo: null, taxId: null, taxBranch: null, vatRegistered: false, vatRate: null },
})
export const shop = { isShiftOpen: true, onDuty: [], posts: [], staff: [1, 2].map((id) => ({ id, mayDispense: false, mayOverrideSafety: false, mayExceedDiscount: id === 2 })) }
/** With a drug that needs a pharmacist, and 3 who is the one in charge of this shop and not on duty yet. */
export const drug = thing(10, 'Demo Drug A (สมมติ)', { product: { ...goods[0]!.product, kind: 'drug', legalClass: 'dangerous', hasIngredient: true } })
export const withDrug = (first = 100) => setOf([...goods, drug], [...setOf().lots, lot(101, 10, { sellable: first }), lot(102, 10, { expiresOn: '2099-06-30' })])
export const pharmacy: SaleInput['shop'] = { ...shop, staff: [...shop.staff, { id: 3, mayDispense: true, mayOverrideSafety: true, mayExceedDiscount: true }], posts: [{ staffId: 3, type: 'in_charge', startsOn: '2026-01-01', endsOn: null, notifiedOn: null }] }
/** Of no PIN: nobody keeps an event of it. */
export const madeUp = (what: ToApprove | null): Proof | null => what && { event: 'made-up', content: what.content, at: what.at }
export const rightPin: CheckPin = async (_, __, what) => ({ proof: madeUp(what) })
/** Of this page alone. Everybody has the PIN 246810 here, 111111 starts a pause, and 000000 cannot be checked. */
export const demoPin: CheckPin = async (_, pin, what) => {
  await new Promise((done) => setTimeout(done, 600))
  return pin === '000000' ? 'cannot' : pin === '246810' ? { proof: madeUp(what) } : pin === '111111' ? { pausedSeconds: 30 } : 'wrong'
}
const roles = [['assistant'], ['owner'], ['pharmacist']] as const
export const people: SaleInput['person'][] = roles.map((held, i) => ({ id: i + 1, seesCost: false, ceiling: ceilingOf({ roles: held, mayExceedDiscount: i > 0 }), sellerPinAt: null }))
export const staffName = (id: number) => ['', 'คนขายสมมติ', 'เจ้าของสมมติ', 'เภสัชกรสมมติ'][id] ?? null

/** The clock of the device, that stands still. */
export const clock: SaleInput['clock'] = { now: () => ({ at: Date.UTC(2026, 11, 24, 8), today: '2026-12-24' }) }

/** 11 costs less from 3 on. Nobody knows of 12 whether it is formula for infants. */
export const priced = [thing(11, 'Demo Many (สมมติ)', {}, [price(10_000), price(8_000, { minQty: 3 })]), thing(12, 'Demo Powder (สมมติ)', { product: { ...goods[0]!.product, kind: 'food', isInfantFormula: null } })]

const many = (count: number) => Array.from({ length: Math.max(0, count - goods.length) }, (_, i) => thing(i + 100, `Demo Item ${i + 100} (สมมติ)`, { genericName: `fakecillin ${i % 50}`, nameTh: `ของสมมติ ${i + 100}` }))

/** As if the server sent it while a bill is open: 1 costs more and nearly none is left, and 3 is suspended. */
const later = (set: SaleSet): SaleSet => ({
  ...set, lots: set.lots.map((each) => (each.productId === 1 ? { ...each, sellable: 1 } : each)),
  products: set.products.map((each) => (each.id === 1 ? thing(1, each.tradeName, {}, [price(5_000)]) : each.id === 3 ? { ...each, cannotSellBecause: ['suspended'] } : each)),
})

/** A box that nobody sells, with the number of its product. */
async function drawnBox(_: unknown, id: number): Promise<Blob | null> {
  const canvas = Object.assign(document.createElement('canvas'), { width: 400, height: 260 })
  const pen = canvas.getContext('2d')!
  pen.fillStyle = 'gray'
  pen.fillRect(10, 10, 380, 240)
  pen.fillStyle = 'white'
  pen.font = 'bold 110px sans-serif'
  pen.fillText(`${id}`, 40, 170)
  return new Promise((done) => canvas.toBlob(done))
}
const client = new QueryClient()

/** The whole way of a bill. The page to pay on, the lock and the new data are made up here (issues 45 and 304). */
/** Made up too. The server knows one more, and one of those with this name is on both. */
const [onDevice, onServer] = [[['c1', 'ลูกค้าสมมติ หนึ่ง', '0001'], ['c2', 'ลูกค้าสมมติ สอง', null]], [['c2', 'ลูกค้าสมมติ สอง', '0002'], ['c3', 'ลูกค้าสมมติ สาม ชื่อยาวมากสำหรับดูว่าขึ้นบรรทัดใหม่ในจอแคบได้หรือไม่', '0003']]].map((all) => all.map(([key, name, phoneEnd]) => ({ key: key!, name: name!, phoneEnd: phoneEnd! })))
const among = (all: typeof onDevice, typed: string) => ({ customers: all!.filter(({ name, phoneEnd }) => name.includes(typed) || phoneEnd === typed), isMore: false })
const customers: Customers = {
  find: async (typed) => ({ is: 'searched', asOf: 0, ...among(onDevice, typed) }),
  ask: async (typed) => { await new Promise((done) => setTimeout(done, 800)); return among(onServer, typed) },
  add: async ({ name, phone, isSure }) => { const clean = cleanCustomer(name, phone); return 'wrong' in clean ? { is: 'wrong', wrong: clean.wrong } : clean.phone?.endsWith('0001') && !isSure ? { is: 'same_phone', ...among(onDevice, '0001') } : { is: 'saved', key: newKey() } },
}

export function SaleSample({ count, hasPictures = false, quick = 0 }: { count: number; hasPictures?: boolean; quick?: number }) {
  const [bills] = useState(openBills)
  const [person, setPerson] = useState<SaleInput['person'] | null>(people[0]!)
  const [n, setN] = useState(1)
  const [isOpen, setOpen] = useState(false)
  const [paying, setPaying] = useState<{ bill: ToPay; done: (how: Paid) => void }>()
  const leave = (how: Paid) => { paying?.done(how); setPaying(undefined) }
  const [set, setSet] = useState(() => { const [rest, first] = [many(count), withDrug()]; return setOf([...first.products, ...priced, ...rest].map((each, i) => (i < quick ? { ...each, isQuick: true } : each)), [...first.lots, ...priced.map(({ id }) => lot(id, id, id === 12 ? { lotNo: null, expiresOn: null } : {})), ...rest.flatMap(({ id }) => [lot(id, id), lot(id + 100_000, id)])]) })
  const pictures = useMemo(() => (hasPictures ? picturesOf({ ...set, products: set.products.map((each) => (each.id % 3 ? { ...each, pictureId: each.id } : each)) }, drawnBox) : undefined), [set, hasPictures])
  return (
    <main className="flex h-dvh flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border p-2 text-sm">
        {person ? <>ตัวอย่าง · {staffName(person.id)} · บิล {n}
          <Button size="sm" variant="outline" onClick={() => setPerson(null)}>ล็อกจอ</Button>
          <Button size="sm" variant="outline" onClick={() => setSet(later)}>ข้อมูลชุดใหม่</Button>
          <Button size="sm" variant="outline" onClick={() => setSet({ ...set, settings: { ...set.settings, drugItemDiscount: !set.settings.drugItemDiscount, drugBillDiscount: !set.settings.drugItemDiscount } })}>เปิดหรือปิดการลดราคายา</Button>
          <Button size="sm" variant="outline" onClick={() => setOpen(true)}>เปิดกล่อง</Button>
        </> : <>ล็อกจออยู่ {people.map((each) => <Button key={each.id} size="sm" variant="outline" onClick={() => setPerson({ ...each, seesCost: each.id === 2 })}>เข้าเป็น {staffName(each.id)}</Button>)}</>}
      </div>
      {person && <div className="min-h-0 flex-1"><QueryClientProvider client={client}><SalePage set={set} customers={customers} pictures={pictures} shop={pharmacy} checkPin={demoPin} person={person} askCosts={async (ids) => new Map(ids.map((id) => [id, id % 5 === 2 ? null : `${id * 1000}.5`]))} clock={clock} billId={`demo-bill-${n}`} staffName={staffName} bills={bills} onNewProduct={async (added) => { setSet((now) => ({ ...now, products: [...now.products, asProduct(added)] })); return { is: 'saved' } }} isPayOpen={!!paying} onPay={(bill) => new Promise((done) => setPaying({ bill, done }))} /></QueryClientProvider></div>}
      {isOpen && <ConfirmDialog title="กล่องสมมติ" description="ยิงขณะกล่องนี้เปิดอยู่ ของต้องไม่เข้าบิล" confirm="ปิดกล่อง" onConfirm={() => setOpen(false)} onCancel={() => setOpen(false)} />}
      {paying && <ConfirmDialog title={`หน้ารับเงินสมมติ ${bahtOf(paying.bill.checked.checked.priced?.totalSatang ?? 0)}`} description="ไม่มีการเก็บบิลและไม่มีการรับเงินจริง" confirm="จบบิลสมมติ" cancel="กลับไปที่บิล" onConfirm={() => { setN(n + 1); leave('sold') }} onCancel={() => leave('back')} />}
    </main>
  )
}

/** /samples.html?till: from the server that make dev has, as the shop and the device that this browser signed in as, and from what is kept of
 *  it. The people are made up. */
export const TillSample = () => <main className="h-dvh"><Gate>{(me) => <div className="h-dvh"><TillPage shopId={me.shopId} deviceCode={me.deviceCode} person={people[0]!} staffName={staffName} /></div>}</Gate></main>
