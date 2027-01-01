import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import type { GoodsReceipt, GoodsReceiptSoldFilled } from '@/api/api.gen.schemas'
import { fillSoldFromGoodsReceipt, getGetGoodsReceiptQueryKey } from '@/api/purchase'
import { newKey } from '@/local/new-key'
import { inTime, resultOf } from '@/ui/answers'
import { Button } from '@/ui/button'
import { Notice } from '@/ui/notice'

/** The server looked for the key before it said one of these, so nothing was recorded with it before either, or its words say what became of it. What a receipt filled that was voided since was undone. */
const sure = ['nothing_to_fill', 'fill_undone', 'receipt_voided', 'request_reused', 'asked_before']
/** Every list that shows the receipt, how much there is of a lot, or what waits for one. */
const showNew = (client: QueryClient) => client.invalidateQueries({ predicate: ({ queryKey: [path] }) => /^\/api\/(goods-receipts(\/.*)?|backorders|backorder-fills|held-lots|expiring-lots|pending|products(\/.*)?|bills(\/.*)?)$/.test(`${path}`) })
const lines = (n: number) => `${n.toLocaleString('en-US')} รายการ`

type Sent = { key: string; staffId: number; /** What came of it instead of an answer. */ why?: string }
/** What was sent and has no answer, by receipt. One for each person who unlocks the screen, as what was loaded: Round. */
const all = new WeakMap<QueryClient, Map<number, Sent>>()
function unansweredOf(client: QueryClient) {
  const its = all.get(client) ?? new Map<number, Sent>()
  all.set(client, its)
  return its
}

type LateFillProps = { receipt: GoodsReceipt; /** Who is here. */ staffId: number; /** Just before it is sent: what was said goes, and the button may go too. */ onSend: () => void; onSaid: (said: string) => void }

/** Goods that were here before the day on their receipt, and were sold before it. One press says so for all of them: what it says beside the button is what somebody accepts (BUY-04/S48). */
export function LateFill({ receipt: { id, status, toFill }, staffId, onSend, onSaid }: LateFillProps) {
  const client = useQueryClient()
  const unanswered = unansweredOf(client)
  const [unsure, setUnsure] = useState(() => unanswered.get(id))
  const [refused, setRefused] = useState<string>()
  const [isBusy, setIsBusy] = useState(false)
  async function send() {
    const mine = unsure ?? { key: newKey(), staffId }
    onSend()
    setRefused(undefined)
    setIsBusy(true)
    unanswered.set(id, { ...mine, why: 'ยังไม่ได้คำตอบ' }) // now, as the page may be left before the answer
    const answer = await fillSoldFromGoodsReceipt(id, { staffId: mine.staffId }, { signal: inTime(), headers: { 'Idempotency-Key': mine.key } }).catch(() => undefined)
    const { isDone, isUnsure, problem } = resultOf(answer)
    const isSure = isDone || (!isUnsure && (!unsure || sure.includes(problem.code ?? '')))
    const left = isSure ? undefined : { ...mine, why: answer ? problem.message || 'เซิร์ฟเวอร์ตอบว่าทำไม่ได้' : 'ติดต่อเซิร์ฟเวอร์ไม่ได้' }
    // Another try of the same request may have had its answer meanwhile.
    if (unanswered.get(id)?.key === mine.key) {
      if (left) unanswered.set(id, left)
      else unanswered.delete(id)
    }
    setIsBusy(false)
    setUnsure(left)
    if (isUnsure) return
    // What the button counted is over, also when the receipt cannot be loaded again.
    client.setQueriesData<GoodsReceipt>({ queryKey: getGetGoodsReceiptQueryKey(id) }, (was) => was && { ...was, toFill: undefined })
    void showNew(client)
    if (!isDone) return setRefused(left ? undefined : problem.message)
    const { closed, partly, stillOpen, toKeepApart } = answer!.data as GoodsReceiptSoldFilled
    onSaid(`ปิดค้างจากใบนี้แล้ว ${lines(closed)}${partly > 0 ? ` · ปิดได้บางส่วน ${lines(partly)}` : ''} · ${stillOpen > 0 ? `สินค้าในใบนี้ยังค้าง ${lines(stillOpen)} ดูเหตุได้ที่แท็บค้างรับเข้า` : 'สินค้าในใบนี้ไม่มีรายการค้างแล้ว'}${toKeepApart?.length ? ` · มีของที่ลูกค้าคืนซึ่งขายต่อไม่ได้หรือยังไม่ตรวจ ต้องย้ายไปที่กักเพิ่ม ${lines(toKeepApart.length)} ดูจำนวนในใบนี้` : ''}`)
  }
  if (unsure) return <Notice kind="unknown" title="ไม่ทราบว่าปิดค้างจากใบนี้แล้วหรือยัง" actions={<Button variant="outline" busy={isBusy} onClick={() => void send()}>ส่งอีกครั้ง</Button>}>{unsure.why} · กดส่งอีกครั้งได้ บันทึกครั้งเดียว</Notice>
  return (
    <>
      {refused && <Notice kind="block" title={refused} />}
      {status === 'confirmed' && toFill && (
        <Notice kind="warn" title={`ของที่ขายก่อนวันที่รับในใบนี้ ปิดค้างได้ ${lines(toFill.lines + toFill.later)}`} actions={<Button variant="secondary" className="h-auto! min-h-control max-w-full py-1.5 whitespace-normal!" busy={isBusy} onClick={() => void send()}>ของที่ขายไปมาจากใบนี้ ปิดค้าง {lines(toFill.lines)}</Button>}>
          <p>กดเมื่อแน่ใจว่าของในใบนี้มาถึงร้านก่อนขาย แต่ลงวันที่รับทีหลัง · กดแล้วยอดใน Lot ของใบนี้จะลดลง ถ้ายกเลิกใบนี้ รายการที่ปิดจากใบนี้จะถูกถอนด้วย · คนที่ปรับสต็อกได้ถอนทีละรายการได้ที่ “ปิดแล้ว” ในแท็บ “ค้างรับเข้า”</p>
          {toFill.partly > 0 && <p>ของในใบเหลือไม่พอ {lines(toFill.partly)} จะปิดได้บางส่วน</p>}
          {toFill.later > 0 && <p>ทำได้ครั้งละ {lines(toFill.lines)} เหลืออีก {lines(toFill.later)} ให้กดครั้งถัดไป</p>}
        </Notice>
      )}
    </>
  )
}
