import { useState } from 'react'
import { Button } from '@/ui/button'
import { ReturnDialog } from '@/ui/return-dialog'
import { goodsOf, type Goods, type ToGive } from '@/ui/return-money'
import { Before, Told, type Returns } from '@/ui/return-told'

// Goods that come back, with a bill that is made up. Nothing goes anywhere, so a return stays unknown.

const lines: Goods[] = [{ line: 1, name: 'Demo Gauze (สมมติ)', unitName: 'กล่อง', qty: 2, qtyBase: 20, totalSatang: 18_000 }]
const lot = { lotId: 1, lotNo: 'DEMO-1', expiresOn: '2027-01-31', isExpired: false, soldQty: 20, returnedQty: 10, leftQty: 10 }
const data: ToGive = { paidSatang: 18_000, cashStepSatang: 25, lines: [{ line: 1, why: null, qtyBase: 20, netSatang: 18_000, lacksQty: 0, lots: [lot] }], returns: [] }
const at = '2026-06-15T03:00:00Z'
const returns: Returns = {
  isHere: true, untold: [], failed: undefined, newKey: () => 'demo',
  store: () => ({
    till: async () => ({ shopId: 1, deviceId: 1 }), giveBack: async () => ({ is: 'unknown', because: 'demo' }), standing: async () => ({ as: 'none' }), see: async () => 0,
  }),
}

export function ReturnSample() {
  const [isOpen, setOpen] = useState(false)
  return (
    <section>
      <Button variant="outline" onClick={() => setOpen(true)}>กล่องคืนสินค้า</Button>
      <ul>
        <Before
          its={{
            returnId: 1, no: 'RF-DEMO-1', at, staffId: 1, staffName: 'ผู้ช่วยสมมติ', deviceId: 1, deviceName: 'เครื่องสมมติ', isVoid: false, reason: 'ลูกค้าเปลี่ยนใจ', amountSatang: 9_000,
            lines: [{ line: 1, lotId: 1, qty: 10, condition: 'unchecked', amountSatang: 9_000 }], payments: [{ method: 'cash', channel: null, amountSatang: 9_000 }],
          }}
          goods={goodsOf(lines)} lotOf={() => lot}
        />
      </ul>
      <Told its={{ at: Date.parse(at), staffId: 1, billId: 1, amountSatang: 9_000, cashSatang: 9_000, isShiftOver: false, outcome: { is: 'returned', no: 'RF-DEMO-1', amountSatang: 9_000 } }} onSeen={() => undefined} />
      {isOpen && (
        <ReturnDialog
          billId={1} billNo="DEMO-1" lines={lines} payments={[{ method: 'cash', channel: null, amountSatang: 18_000 }]} data={data} isVoid={false} giver={{ staffId: 1, shopId: 1, now: Date.now }} returns={returns}
          onChanged={() => {}} onClose={() => setOpen(false)} focusAfter={() => null}
        />
      )}
    </section>
  )
}
