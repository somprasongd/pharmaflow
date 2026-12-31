import { useQuery } from '@tanstack/react-query'
import type { BillLine, ProductToSell } from '@/api/api.gen.schemas'
import { getListProductsQueryKey } from '@/api/catalog'
import { mergeBillLine } from '@/api/sale'
import { called } from '@/ui/said'
import { MergeProduct, type MainFinder } from './merge-product'
import { emptyDetails } from './product-draft'
import type { ProductSeen } from './queries'
import { inTime, resultOf, searchFor } from './words'

type MergeFromBillProps = {
  billId: number
  /** What a device added, and the server did not make. */
  line: BillLine
  finder: MainFinder
  /** Finds products by a name, also those that this shop does not sell. */
  find: (q: string, signal: AbortSignal) => Promise<{ items: ProductToSell[] }>
  mayClassify: boolean
  mayPrice: boolean
  /** The line as it is now. */
  onReload: () => Promise<BillLine | undefined>
  /** Goes to a product. isHere: this shop sells it. */
  onOpen: (productId: number, isHere: boolean) => void
  /** What came of it. Nothing more can be done here. */
  onDone: (text: string) => void
  onCancel: (isUnsure: boolean) => void
}

/** The server makes a product of what the bill says and merges it at once (mergeLine in same_product.go). Until then it has no number, and this is what it will be. */
const asProduct = ({ name, unitName, classSaid, check }: BillLine): ProductSeen => ({
  id: 0, version: 0, details: { ...emptyDetails, kind: classSaid ? 'drug' : 'other', legalClass: classSaid?.legalClass ?? null, tradeName: called(name), baseUnit: called(unitName) },
  canSell: false, cannotSellBecause: [], needsPharmacist: !!check?.addedProduct?.isBarcodeOfDrug, checkedAt: null, checkedBy: null, conditionText: null, classConflict: null, pictureId: null, pictureToCheck: false, shop: null, units: undefined,
  fromTill: { saidAt: null, saidBy: null, isBarcodeOfDrug: check?.addedProduct?.isBarcodeOfDrug, ...(classSaid && { classSaid }) },
  ...(check?.addedProduct?.mergedInto && { mergedInto: { id: check.addedProduct.mergedInto.productId, tradeName: check.addedProduct.mergedInto.tradeName, strengthText: null } }),
})
/** Another main product does not help with these: they are about the line, or about who asks. */
const ofLine = ['product_exists', 'line_has_product', 'not_added', 'cannot_be_made', 'bill_unreadable', 'line_not_found', 'forbidden']

/** Says from a bill what the thing is that a line sold (test/scenarios/POS-03.md, from S200 on). */
export function MergeFromBill({ billId, line, find, onReload, onOpen, onDone, ...props }: MergeFromBillProps) {
  const { setPriceSatang, totalSatang: total, qty } = line
  const q = searchFor(called(line.check?.hasBarcode ?? null))
  // The bill has only the name of what has the barcode.
  const { data } = useQuery({
    queryKey: [...getListProductsQueryKey({ q }), 'merge'], queryFn: ({ signal }) => find(q, AbortSignal.any([signal, inTime()])),
    enabled: !!q, retry: false, networkMode: 'always', refetchOnWindowFocus: false, gcTime: 0,
  })
  const hints = (data?.items ?? []).filter(({ tradeName }) => tradeName === line.check?.hasBarcode).map(({ id, tradeName }) => ({ id, name: tradeName, why: 'ชื่อเดียวกับสินค้าที่มีบาร์โค้ดนี้' }))
  return (
    <MergeProduct {...props} seen={asProduct(line)} hints={hints} onDone={onDone} onTakeOff={() => {}}
      onReload={async () => { const now = await onReload(); return now && asProduct(now) }}
      onOpen={async (id, isHere) => { onOpen(id, isHere); return undefined }}
      ofBill={{
        hasBarcode: called(line.check?.hasBarcode ?? null),
        satang: setPriceSatang === null && total !== null && qty > 0 && total % qty === 0 ? total / qty : null,
        send: async (to, options) => {
          const answer = await mergeBillLine(billId, line.line, to, options)
          const { problem: { code = '', message } } = resultOf(answer)
          if (ofLine.includes(code)) onDone(`ยังไม่ได้รวม · ${message}${code === 'forbidden' ? ' ให้เจ้าของปรับสิทธิ์ที่หน้าพนักงาน หรือสลับคน' : ''}`)
          return answer
        },
      }} />
  )
}
