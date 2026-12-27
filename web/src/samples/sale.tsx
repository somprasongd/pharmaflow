import type { LotInShop, ShopPrice } from '@pharmaflow/rules'
import { useState } from 'react'
import { SalePage } from '@/features/sale/sale-page'
import type { SaleInput } from '@/features/sale/use-sale'
import type { ProductInShop, SaleSet } from '@/local/sale-data'
import { Button } from '@/ui/button'
import { ConfirmDialog } from '@/ui/confirm-dialog'

// The page to sell on, with a shop that is made up: /samples.html?sale, and ?sale=5000 for so many products.

export const price = (satang: number, more: Partial<ShopPrice> = {}): ShopPrice => ({ kind: 'retail', minQty: 1, satang, isTotal: false, isCancelled: false, startsAt: 0, ...more })
export const lot = (id: number, productId: number, more: Partial<LotInShop> = {}): LotInShop => ({ id, productId, expiresOn: '2099-01-31', sellable: 100, quarantined: 0, toDestroy: 0, ...more })
/** Its units have the numbers 10 and 11 times its own, and the barcodes 9000000<id>1 for one and 9000000<id>2 for a box. */
export const codeOf = (id: number, unit: 1 | 2 = 1) => `9000000${`${id}`.padStart(5, '0')}${unit}`
export const thing = (id: number, tradeName: string, more: Partial<ProductInShop> = {}, prices = [price(4_500)]): ProductInShop => ({
  id, tradeName, nameTh: null, genericName: null, otherNames: [], strengthText: '500 mg', dosageForm: 'เม็ด', cannotSellBecause: [], timesSold: 0,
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
})
export const shop = { isShiftOpen: true, onDuty: [], posts: [], staff: [1, 2].map((id) => ({ id, mayDispense: false, mayExceedDiscount: id === 2 })) }
export const people = [1, 2].map((id) => ({ id, seesCost: false, ceiling: 0, sellerPinAt: null }))
export const staffName = (id: number) => ['', 'คนขายสมมติ', 'เจ้าของสมมติ'][id] ?? null

/** The clock of the device, that stands still. off: what is wrong with it. */
export const clockWith = (off: ReturnType<SaleInput['clock']['off']> = null): SaleInput['clock'] => ({ now: () => ({ at: Date.UTC(2026, 11, 24, 8), today: '2026-12-24' }), off: () => off })
const clock = clockWith()

const many = (count: number) => Array.from({ length: Math.max(0, count - goods.length) }, (_, i) => thing(i + 100, `Demo Item ${i + 100} (สมมติ)`, { genericName: `fakecillin ${i % 50}`, nameTh: `ของสมมติ ${i + 100}` }))

export function SaleSample({ count }: { count: number }) {
  const [set] = useState(() => { const rest = many(count); return setOf([...goods, ...rest], [...setOf().lots, ...rest.flatMap(({ id }) => [lot(id, id), lot(id + 100_000, id)])]) })
  const [who, setWho] = useState(0)
  const [isOpen, setIsOpen] = useState(false)
  return (
    <div className="flex h-dvh flex-col">
      <div className="flex shrink-0 gap-2 overflow-x-auto border-b border-border p-2">
        <Button size="sm" variant="outline" onClick={() => setWho(1 - who)}>เปลี่ยนคน</Button>
        <Button size="sm" variant="outline" onClick={() => setIsOpen(true)}>เปิดกล่อง</Button>
      </div>
      <main className="min-h-0 flex-1"><SalePage set={set} shop={shop} person={people[who]!} clock={clock} billId="demo-bill" staffName={staffName} /></main>
      {isOpen && <ConfirmDialog title="กล่องตัวอย่าง" confirm="ปิด" onConfirm={async () => setIsOpen(false)} onCancel={() => setIsOpen(false)} />}
    </div>
  )
}
