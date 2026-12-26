// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, useState } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { GoodsReceipt, GoodsReceiptLine } from '@/api/api.gen.schemas'
import { click, mount } from '@/ui/testing'
import { ReceiptsPage } from './receipts-page'

// Every product, supplier and number here is made up.
let receipt: GoodsReceipt
let asked: string[]
const line: GoodsReceiptLine = { productId: 1, unitId: 2, unitName: 'กล่อง', unitFactor: 10, baseUnit: 'เม็ด', qty: 3, freeQty: 1, unitPrice: null, lineTotal: 12345, lineDiscount: 0, lotNo: null, madeOn: null, expiresOn: '2099-12-31' }
const none = { seen: 'made-up', unusual: [], unchecked: [], atConfirm: [] }

beforeEach(() => {
  asked = []
  receipt = {
    id: 1, version: 1, status: 'confirmed', receiptNo: 'RC-2569-12-A-000001', isMoneyHidden: false, costs: [null], unitChanges: [], warnings: { license: 'valid', isSupplierRetired: false, sameBills: [] },
    details: { supplierId: 1, billNo: 'MADE-UP 1', receivedOn: '2026-12-01', dueOn: null, taxMode: 'none', vatRate: null, billDiscount: 0, billTotal: null, lines: [line] },
    checks: { bill: none, lines: [{ ...none, unusual: [{ check: 'quantity', acceptedBy: 'สมมติ หนึ่ง', acceptedAt: '2026-12-01T03:00:00Z' }] }] },
  }
  vi.stubGlobal('fetch', async (path: string) => {
    asked.push(path)
    const body = path.startsWith('/api/goods-receipts/') ? receipt
      : path.startsWith('/api/goods-receipts') ? { receipts: [{ id: 1, status: 'confirmed', receiptNo: receipt.receiptNo, supplierName: 'สมมติ ค้าส่ง', billNo: 'MADE-UP 1', receivedOn: '2026-12-01' }] }
      : path.startsWith('/api/products-to-receive') ? { products: [{ id: 1, tradeName: 'Made-up A', strengthText: null, units: [] }] }
      : { id: 1, version: 1, creditDays: null, isRetired: false, licenseStatus: 'valid', licenses: [], details: { name: 'สมมติ ค้าส่ง' } }
    return new Response(JSON.stringify(body), { status: 200 })
  })
})
afterEach(() => vi.unstubAllGlobals())

const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 20)) })
const text = () => document.body.textContent
let address: string
function Address({ mayReceive }: { mayReceive: boolean }) {
  const [search, setSearch] = useState(address)
  return <ReceiptsPage title="ใบรับ" mayReceive={mayReceive} search={search} onSearch={(next) => { address = next; setSearch(next) }} />
}
async function open(search: string, mayReceive = true) {
  address = search
  await mount(<QueryClientProvider client={new QueryClient()}><Address mayReceive={mayReceive} /></QueryClientProvider>)
  await settle()
}

test('BUY-01/S30 a confirmed receipt is only to read, with what is not known and who accepted what', async () => {
  await open('')
  await click(document.querySelector('tbody button')!)
  await settle()
  expect(address).toBe('?receipt=1')
  for (const said of ['1. Made-up A', '123.45', 'ทุนทั้งบรรทัด', 'สมมติ หนึ่ง ยืนยันว่าถูกต้องเมื่อ', 'ยังแก้ Lot หลังรับเข้าไม่ได้']) expect(text()).toContain(said)
  expect(document.querySelector('tbody')?.textContent).toContain('ไม่ทราบ')
  expect(document.querySelector('input')).toBeNull()
})

test('BUY-01/S30 who may not see costs is told that, and not that the money is not known', async () => {
  receipt = { ...receipt, isMoneyHidden: true, costs: undefined, details: { ...receipt.details, billDiscount: null, lines: [{ ...line, lineTotal: null, lineDiscount: null, lotNo: 'MADE-UP-L1' }] }, checks: { bill: none, lines: [{ ...none, atConfirm: ['cost'] }] } }
  await open('?receipt=1')
  expect(text()).toContain('ไม่แสดงราคา ส่วนลด และทุน เพราะคุณไม่มีสิทธิ์เห็นทุน')
  expect(text()).toContain('ไม่บอกผลกับคุณ เพราะไม่มีสิทธิ์เห็นทุน: ทุนเทียบครั้งก่อน')
  expect(document.querySelector('thead')?.textContent).not.toContain('ยอด')
})

test('BUY-01/S32 the pending work opens only the receipts without a lot, and says that it cannot be put right yet', async () => {
  await open('?lotIncomplete=true')
  expect(asked).toEqual(['/api/goods-receipts?status=confirmed&lotIncomplete=true'])
  expect(text()).toContain('ยังเติมหลังรับเข้าไม่ได้')
})

test('BUY-01/S30 who only pays suppliers is told why there is nothing, and nothing is asked', async () => {
  await open('', false)
  expect(text()).toContain('เฉพาะคนที่มีสิทธิ์รับเข้า')
  expect(asked).toEqual([])
})
