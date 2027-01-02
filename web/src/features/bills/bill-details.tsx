import { useQuery } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { BillAddedProduct, BillCostPart, BillDetails as Details, BillLine, BillReturns } from '@/api/api.gen.schemas'
import { getBill, getBillReturns, getGetBillQueryKey, getGetBillReturnsQueryKey } from '@/api/sale'
import { inTime, loaded, problemOf } from '@/ui/answers'
import { Button, IconButton } from '@/ui/button'
import { columnsOf, DataTable } from '@/ui/data-table'
import { formatDateTime } from '@/ui/dates'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/ui/dialog'
import { Notice } from '@/ui/notice'
import { List, Part } from '@/ui/part'
import { ReturnDialog } from '@/ui/return-dialog'
import { goodsOf, refundedOf, restOf, stuckOf, whyStuck } from '@/ui/return-money'
import { Before, Told, type Giver, type Returns } from '@/ui/return-told'
import { called, satang } from '@/ui/said'
import { UNKNOWN } from '@/ui/unknown'
import { BillLabels } from './bill-labels'
import { BillPrescription } from './bill-prescription'
import { BillReasons } from './bill-reasons'
import { classWords, costNotes, costOf, lotsOf, payWords, priceOf, unitOf, type PaperRights } from './bill-words'
import { nameOf, sellerOf, wordsIn } from './queue-entry'

/** Lets somebody say which product of the shop it is that a line sold. The program hands it in: the products belong to another part. */
export type SameAs = (asked: { billId: number; line: BillLine; /** The line as it is now. */ onReload: () => Promise<BillLine | undefined>; onDone: (text: string) => void; onCancel: (isUnsure: boolean) => void; /** The server answered, so what it did with the line is known. */ onKnown: () => void }) => ReactNode
/** What there is to do with what a device added. sameAs: not there for who may not. */
export type OfProducts = { sameAs?: SameAs | undefined; onProduct?: ((id: number) => void) | undefined }

type BillDetailsProps = OfProducts & { id: number; /** What is loaded is for who has these rights. */ rights: string; /** Why a pharmacist went past a gate about the health of the patient. */ seesHealth: boolean; paper: PaperRights; onQueue: () => void; /** To what waits for a lot. Not there for who may not open it. */ onBackorders?: (() => void) | undefined; onNoRight: () => void; onClose: () => void; focusAfter: () => HTMLElement | null; /** Only for who may give money back. */ giver: Giver | undefined; /** Only for who may print labels. */ printer?: Giver | undefined; returns: Returns }

/** All of one bill, to look at, and to return goods of it. */
export function BillDetails({ id, rights, seesHealth, paper, onQueue, onBackorders, onNoRight, onClose, focusAfter, giver, printer, returns, sameAs, onProduct }: BillDetailsProps) {
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: [...getGetBillQueryKey(id), rights], queryFn: ({ signal }) => loaded(getBill(id, { signal: AbortSignal.any([signal, inTime()]) })),
    gcTime: 0, retry: false, networkMode: 'always', refetchOnWindowFocus: false,
  })
  const { code } = problemOf(error)
  useEffect(() => { if (code === 'forbidden') onNoRight() }, [code, onNoRight])
  const back = useQuery({
    queryKey: [...getGetBillReturnsQueryKey(id), rights], queryFn: ({ signal }) => loaded(getBillReturns(id, { signal: AbortSignal.any([signal, inTime()]) })),
    enabled: !!data, gcTime: 0, retry: false, networkMode: 'always', refetchOnWindowFocus: false,
  })
  const [doing, setDoing] = useState<'return' | 'void'>()
  const [asking, setAsking] = useState<BillLine>()
  if (asking && !sameAs) setAsking(undefined) // or it would open by itself once this person may again
  /** What came of asking for each line, until the line itself says it. */
  const [came, setCame] = useState<Record<number, { text: string; isUnsure?: boolean } | undefined>>({})
  const region = useRef<HTMLDivElement>(null)
  const opener = useRef<Element>(null)
  const mine = returns.untold?.filter(({ billId, billNo }) => (billNo && data?.bill.no ? billNo === data.bill.no : billId === id)) ?? []
  // One that was not known came to an end, also by itself: what can come back is not what it was.
  const known = mine.filter(({ outcome }) => outcome.is !== 'unknown').map((each) => each.id).join()
  const { refetch: reload } = back
  // What came back is in the costs of the bill too.
  const again = useCallback(() => { void reload(); void refetch() }, [reload, refetch])
  useEffect(() => { if (known) again() }, [known, again])
  const isReady = !!giver && !!data && !!back.data && !back.error && !back.data.why && restOf(back.data).length > 0 && !!returns.untold && !mine.length
  const begin = (what: typeof doing) => { opener.current = document.activeElement; setDoing(what) }
  const ended = (text?: string, isUnsure = false) => {
    if (asking && text) { setCame({ ...came, [asking.line]: { text, isUnsure } }); void refetch() }
    setAsking(undefined)
  }
  const added = (line: BillLine) => line.check?.addedProduct && <Added its={line.check.addedProduct} came={came[line.line]?.text} onProduct={onProduct} onAsk={sameAs && (() => { if (!came[line.line]?.isUnsure) setCame({ ...came, [line.line]: undefined }); setAsking(line) })} />
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent startAtTop finalFocus={focusAfter} className="sm:max-w-[60rem]">
        <DialogHeader>
          <DialogTitle className="min-w-0 flex-1 text-lg font-semibold wrap-anywhere">{data ? nameOf(data.bill) : 'บิล'}</DialogTitle>
          <IconButton label="ปิด" onClick={onClose}><X className="size-5" /></IconButton>
        </DialogHeader>
        <div ref={region} className="flex min-h-0 flex-col gap-5 overflow-y-auto px-5 py-4" tabIndex={0} role="region" aria-label="รายละเอียดบิล">
          {!doing && mine.map((each) => <Told key={each.id} its={each} onSeen={() => returns.store()?.see(each.id)} />)}
          {returns.failed && <Notice kind="unknown" title="อ่านผลการคืนที่เก็บในเครื่องนี้ไม่ได้ จึงยังคืนสินค้าไม่ได้">อาจมีการคืนที่ยังไม่ได้รับทราบผล โหลดหน้านี้ใหม่</Notice>}
          {!data && !error && <p role="status">กำลังโหลด…</p>}
          {code === 'not_found' ? <Notice kind="warn" title="ไม่พบบิลนี้">ไม่มีบิลนี้ในสาขานี้ หรือเป็นบิลที่คุณไม่มีสิทธิ์ดู</Notice>
            : error && <Notice kind="unknown" title={error.message} actions={<Button variant="outline" busy={isFetching} onClick={() => void refetch()}>ลองใหม่</Button>}>โหลดบิลนี้ไม่ได้</Notice>}
          {data && code !== 'not_found' && <Whole {...data} added={added} onQueue={onQueue} onBackorders={onBackorders} />}
          {/* Above what is still loading, or that would push it away from who was led to it. */}
          {data?.prescription && code !== 'not_found' && <BillPrescription billId={id} no={nameOf(data.bill)} glance={data.prescription} lines={data.lines} paper={paper} onChanged={() => void refetch()} />}
          {data && code !== 'not_found' && <Part title="การคืนสินค้า">
            {back.error ? <Notice kind="unknown" title={back.error.message} actions={<Button variant="outline" busy={back.isFetching} onClick={() => void reload()}>ลองใหม่</Button>}>ไม่ทราบว่าบิลนี้เคยคืนหรือยัง ต้องต่อเซิร์ฟเวอร์ให้ได้ก่อนจึงคืนสินค้าได้ อย่าเพิ่งจ่ายเงินคืน</Notice>
              : back.data ? <Returned data={back.data} lines={data.lines} /> : <p role="status">กำลังโหลด…</p>}
          </Part>}
          {data && code !== 'not_found' && data.hasGateReasons !== undefined && <BillReasons of={{ bill: id }} has={data.hasGateReasons} seesHealth={seesHealth} rights={rights} />}
          {/* Anew after a return, which a label has to say. */}
          {data && code !== 'not_found' && (back.data || back.error) && <BillLabels key={back.data?.returns.length} of={{ bill: id, no: data.bill.no }} rights={`${rights} ${!!printer}`} printer={printer} />}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>ปิด</Button>
          {isReady && <><Button variant="outline" onClick={() => begin('void')}>ยกเลิกทั้งบิล</Button><Button onClick={() => begin('return')}>คืนสินค้า</Button></>}
        </DialogFooter>
        {asking && data && code !== 'not_found' && sameAs?.({
          billId: id, line: asking, onDone: ended, onCancel: (isUnsure) => ended(isUnsure ? 'ไม่ทราบว่ารวมแล้วหรือยัง กดอีกครั้งได้ ไม่รวมซ้ำสองครั้ง' : undefined, isUnsure),
          onKnown: () => setCame((all) => ({ ...all, [asking.line]: undefined })),
          onReload: async () => { const now = await refetch(); return now.isSuccess ? now.data.lines.find(({ line }) => line === asking.line) : undefined },
        })}
        {doing && giver && data && back.data && <ReturnDialog billId={id} billNo={data.bill.no} lines={data.lines} payments={data.payments} data={back.data} isVoid={doing === 'void'} giver={giver} returns={returns} onChanged={again} onClose={() => setDoing(undefined)}
          focusAfter={() => (opener.current instanceof HTMLElement && opener.current.isConnected ? opener.current : region.current)} />}
      </DialogContent>
    </Dialog>
  )
}

const askedWords = { all: 'ถามครบทุกเรื่อง', some: 'ถามบางเรื่อง', none: 'ไม่ได้ถาม', unknown: UNKNOWN }

function Whole({ bill, lines, costs, costParts, payments, roundingSatang, reasons, waitsForLots, asked, added, onQueue, onBackorders }: Details & { added: (line: BillLine) => ReactNode; onQueue: () => void; onBackorders: (() => void) | undefined }) {
  const { check } = bill
  const whys = <ul className="list-disc pl-5 wrap-anywhere">{reasons?.map(({ line, why }, i) => <li key={i}>{line === undefined ? '' : `รายการที่ ${line}: `}{why === 'short' && waitsForLots === false ? 'ของในระบบไม่พอตอนขาย' : wordsIn({ reasonCounts: reasons }, why)[0]}</li>)}</ul>
  return (
    <>
      {!!reasons?.length && (!check?.isShort ? <Notice kind="warn" title="บิลนี้รอคนตรวจ" actions={<Button variant="outline" onClick={onQueue}>ไปคิวตรวจบิล</Button>}>{whys}</Notice>
        : waitsForLots === false ? <Notice kind="warn" title="ตอนขายของในระบบไม่พอ ตอนนี้ไม่มีรายการค้างรับเข้าแล้ว">{whys}</Notice>
          : (
            <Notice kind="warn" title="บิลนี้มีของที่ยังไม่รู้ว่ามาจาก Lot ใด" actions={onBackorders && <Button variant="outline" onClick={onBackorders}>ไปแท็บค้างรับเข้า</Button>}>
              {whys}
              <p>{onBackorders ? 'เรื่องนี้ไม่อยู่ในคิวตรวจบิล ดูต่อที่แท็บค้างรับเข้า' : 'เรื่องนี้ไม่อยู่ในคิวตรวจบิล คนที่มีสิทธิ์รับเข้าดูต่อได้ที่แท็บค้างรับเข้าในหน้าใบรับ'}</p>
            </Notice>
          ))}
      <List rows={[
        ['ยอดบิล', satang(bill.totalSatang)], ...(check && check.serverTotalSatang !== bill.totalSatang ? [['ยอดที่เซิร์ฟเวอร์คิด', satang(check.serverTotalSatang)] as [string, string]] : []),
        ['ขายเมื่อ', formatDateTime(bill.soldAt)], ['คนขาย', sellerOf(bill, false)], ['เครื่อง', called(bill.deviceName) || UNKNOWN], ['ถึงเซิร์ฟเวอร์', formatDateTime(bill.receivedAt)],
        ...(asked ? [['ซักประวัติ', askedWords[asked]] as [string, string]] : []),
      ]} />
      <Part title="รายการ">
        {lines.length ? <DataTable label="รายการในบิล" columns={costs ? withCosts : columns} rows={lines.map((line, i) => ({ ...line, cost: costs?.[i], part: costParts?.[i], added: added(line) }))} rowKey={({ line }) => `${line}`} /> : <p>บิลไม่บอกว่ามีรายการใด</p>}
      </Part>
      <Part title="การชำระ">
        {payments.length ? <ul className="flex list-disc flex-col gap-1 pl-5 wrap-anywhere">{payments.map((each, i) => <li key={i}>{payWords(each)}</li>)}</ul> : <p>บิลไม่บอกว่ารับเงินเท่าไร</p>}
        <p>{roundingSatang === 0 ? 'ไม่ได้ปัดเศษ' : `ส่วนที่ปัดเศษ ${satang(roundingSatang)}`}</p>
      </Part>
    </>
  )
}

function Returned({ data, lines }: { data: BillReturns; lines: BillLine[] }) {
  const { why, returns } = data
  const stuck = data.lines.filter((each) => stuckOf(each))
  const lotOf = (line: number, lotId: number) => data.lines.find((each) => each.line === line)?.lots.find((each) => each.lotId === lotId)
  return (
    <>
      {why && <p>จำนวนหรือยอดเงินในบิลนี้ไม่ครบหรือขัดกันเอง จึงคิดเงินคืนไม่ได้ ให้เจ้าของดูบิลนี้ที่คิวตรวจบิล</p>}
      {!why && !restOf(data).length && (stuck.length ? <><p>ไม่มีของที่คืนได้ตอนนี้</p><ul className="list-disc pl-5 wrap-anywhere">{stuck.map((each) => <li key={each.line}>{goodsOf(lines)(each.line).name}: {whyStuck(each)}</li>)}</ul></> : <p>คืนครบทั้งบิลแล้ว</p>)}
      {returns.length ? <><p className="font-semibold">คืนเงินไปแล้ว {satang(refundedOf(returns))}</p><ul className="flex list-disc flex-col gap-2 pl-5 wrap-anywhere">{returns.map((each) => <Before key={each.returnId} its={each} goods={goodsOf(lines)} lotOf={lotOf} />)}</ul></> : <p>ยังไม่เคยคืน</p>}
    </>
  )
}

/** Of a line that sold what a device added, when the server made no product of it: what became of it, and what to do. */
function Added({ its: { canMerge, productId, mergedInto: main, nextWhys, makesOther }, came, onAsk, onProduct }: { its: BillAddedProduct; came: string | undefined; onAsk: (() => void) | undefined; onProduct: OfProducts['onProduct'] }) {
  const known = main?.productId ?? productId
  return (
    <span className="mt-1 flex flex-col items-start gap-1 font-sans text-sm font-normal">
      <span role="status">{main ? `รวมเข้ากับ ${called(main.tradeName)} หน่วย ${called(main.unitName)} แล้ว บิลถัดไปของสินค้านี้ลงที่ตัวนั้น` : came}</span>
      {!main && <span>{productId ? 'สินค้านี้เครื่องเพิ่มเอง มีในรายการสินค้าแล้วแต่ยังไม่ได้รวมกับตัวใด ถ้าเป็นของเดียวกับสินค้าอื่นให้รวมที่หน้าสินค้า' : canMerge ? `สินค้านี้เครื่องเพิ่มเอง ยังไม่มีในรายการสินค้า${onAsk ? '' : ' ถ้าเป็นของเดียวกับสินค้าที่มีอยู่ ให้คนที่แก้สินค้าได้กดรวมที่บิลนี้'}` : 'สินค้านี้เครื่องเพิ่มเอง แต่ชื่อ หน่วย ราคา หรือประเภทที่บิลบอกใช้ไม่ได้ ให้เพิ่มสินค้าเองที่หน้าสินค้า'}</span>}
      {makesOther && <strong>ข้อมูลที่เครื่องส่งมาไม่ตรงกับบรรทัดนี้ สินค้าที่จะรวมคือ {called(makesOther.tradeName)} หน่วย {called(makesOther.unitName)} ราคา {satang(makesOther.priceSatang)} บาท ดูให้แน่ก่อนรวม</strong>}
      {nextWhys.includes('new_product_differs') && <span>บิลถัดไปที่บอกชื่อ หน่วย หรือราคาเหมือนบิลนี้ยังเข้าคิวตรวจ เพราะไม่ตรงกับที่เครื่องบอกครั้งแรก</span>}
      {nextWhys.includes('new_class_differs') && <span>บิลถัดไปที่ขายไม่ตรงกับประเภทยาของตัวนั้นยังเข้าคิวตรวจ จนกว่าเครื่องจะได้ข้อมูลใหม่</span>}
      {nextWhys.includes('new_barcode_of_drug') && <span>บาร์โค้ดที่เครื่องส่งเป็นของยาในร้าน หรือของที่อาจเป็นยา บิลถัดไปจึงยังเข้าคิวตรวจจนกว่าจะรวม หรือเภสัชกรยืนยันสินค้านี้</span>}
      {nextWhys.includes('new_class_unproven') && <span>ยังไม่มีเภสัชกรยืนยันประเภทยา บิลถัดไปจึงอาจยังเข้าคิวตรวจ</span>}
      <span>บรรทัดนี้ไม่ได้ตัดสต็อก และไม่ตัดย้อนหลัง ให้ปรับยอดเอง แล้วปิดบิลนี้ที่คิวตรวจบิล</span>
      {known ? onProduct && <Button variant="outline" size="sm" onClick={() => onProduct(known)}>เปิดดู{main ? ` ${called(main.tradeName)}` : 'สินค้านี้'}</Button> : canMerge && onAsk && <Button variant="outline" size="sm" onClick={onAsk}>เป็นสินค้าเดียวกับ…</Button>}
    </span>
  )
}

const column = columnsOf<BillLine & { cost: string | null | undefined; part: BillCostPart | undefined; added: ReactNode }>()
const number = { number: true }
const shown = [
  column.accessor('name', { header: 'ชื่อที่พิมพ์', cell: ({ getValue, row: { original } }) => <span className="wrap-anywhere">{called(getValue()) || UNKNOWN}{original.isNotCompared && <span className="block text-sm">ตรวจกับประวัติไม่ได้ เพราะเครื่องไม่รู้ตัวยาครบ</span>}{original.check?.hasBarcode && <span className="block text-sm">บาร์โค้ดนี้ตอนนี้เป็นของ {called(original.check.hasBarcode)}</span>}{original.check?.barcodeOfDrug && <span className="block text-sm">บาร์โค้ดที่เครื่องส่งตอนเพิ่มสินค้านี้เป็นของ {called(original.check.barcodeOfDrug)}</span>}{classWords(original).map((each) => <span key={each} className="block text-sm">{each}</span>)}{original.added}</span> }),
  column.display({ id: 'qty', header: 'จำนวน', meta: number, cell: ({ row: { original } }) => `${original.qty.toLocaleString('en-US')} ${unitOf(original)}` }),
  column.display({ id: 'price', header: 'ราคาต่อหน่วย', meta: number, cell: ({ row: { original } }) => priceOf(original) }),
  column.accessor('totalSatang', { header: 'ยอด', meta: number, cell: ({ getValue }) => satang(getValue()) }),
  column.accessor('discountSatang', { header: 'ส่วนลดท้ายบิล', meta: number, cell: ({ getValue }) => satang(getValue()) }),
  column.display({ id: 'lots', header: 'Lot', cell: ({ row: { original } }) => <span className="flex flex-col gap-2 wrap-anywhere">{lotsOf(original).map((each, i) => <span key={i} className="block">{each}</span>)}</span> }),
]
const columns = column.columns(shown)
const withCosts = column.columns([...shown, column.display({ id: 'cost', header: 'ทุนทั้งบรรทัด', meta: number, cell: ({ row: { original } }) => <>{costOf(original.cost)}{costNotes(original.part).map((each) => <span key={each} className="block font-sans text-sm font-normal whitespace-normal">{each}</span>)}</> })])
