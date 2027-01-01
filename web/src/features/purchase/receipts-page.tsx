import { useQueryClient } from '@tanstack/react-query'
import { useRef, useState, type ReactNode } from 'react'
import type { GoodsReceipt, GoodsReceiptLink, GoodsReceiptSetPrice, GoodsReceiptStatus } from '@/api/api.gen.schemas'
import { Button } from '@/ui/button'
import { Empty } from '@/ui/empty'
import { CheckboxField, RadioField } from '@/ui/form-fields'
import { Notice, StatusBadge } from '@/ui/notice'
import { Page } from '@/ui/page'
import { Tabs } from '@/ui/tabs'
import { useFocusKept } from '@/ui/use-focus-kept'
import { LateFill } from './late-fill'
import { voidedText } from './receipt-draft'
import { ReceiptList } from './receipt-list'
import { receiptKey, ReceiptView, useProducts, useReceipt, type LotEditor } from './receipt-view'
import { SetPrices, VoidReceipt, type VoidCame } from './void-receipt'

/** The number of a receipt in the address. Anybody can type one there. */
export const idIn = (search: string, name: string) => { const typed = new URLSearchParams(search).get(name) ?? ''; return /^[1-9]\d{0,14}$/.test(typed) ? Number(typed) : undefined }

type ReceiptsPageProps = {
  title: string
  /** Receives goods. Who only pays suppliers gets to see this page when there is something to pay. */
  mayReceive: boolean
  /** May take goods out of stock again. */
  mayVoid?: boolean
  /** What is loaded is for who has this right, or has not. */
  seesCosts?: boolean
  search: string
  onSearch: (search: string) => void
  /** Opens the new prices that wait for a decision. Not there: this person may not decide. */
  onDecide?: () => void
  /** Goes on with a draft. */
  onDraft?: (id: number) => void
  lotEditor?: LotEditor
  /** Who is here. Not there: nobody may say here that what was sold came from a receipt. */
  staffId?: number
  /** What was sold and waits for a lot. The page that puts this together with the stock gives it. */
  backorders?: ReactNode
}

const shows: [GoodsReceiptStatus | 'all', string, string][] = [['confirmed', 'รับเข้าแล้ว', 'ใบรับที่รับเข้าแล้ว'], ['voided', 'ยกเลิกแล้ว', 'ใบรับที่ยกเลิกแล้ว'], ['all', 'ทั้งหมดรวมร่าง', 'ใบรับทั้งหมดรวมร่าง']]

export function ReceiptsPage({ title, mayReceive, search, onSearch, backorders, ...rest }: ReceiptsPageProps) {
  const id = idIn(search, 'receipt')
  const typed = new URLSearchParams(search)
  const lotIncomplete = typed.get('lotIncomplete') === 'true'
  // The server says that nothing else lacks a lot.
  const [show, , label] = shows.find(([each]) => !lotIncomplete && each === typed.get('status')) ?? shows[0]!
  const filter = lotIncomplete ? 'lotIncomplete=true' : show === 'confirmed' ? '' : `status=${show}`
  const onOpen = (receipt: number) => onSearch(`?${filter && `${filter}&`}receipt=${receipt}`)
  if (!mayReceive) return <Page title={title}><Empty><p className="font-semibold">ยังดูใบรับจากหน้านี้ไม่ได้</p><p>ใบรับดูได้เฉพาะคนที่มีสิทธิ์รับเข้า ส่วนยอดค้างจ่ายและการจ่ายผู้ขายยังไม่ได้สร้าง</p></Empty></Page>
  if (id) return <Page title={title}><One key={id} id={id} onBack={() => onSearch(filter && `?${filter}`)} onOpen={onOpen} {...rest} /></Page>
  const receipts = (
    <>
      <p className="text-md text-muted-foreground">เลข Lot และวันแก้ได้ในใบ อย่างอื่นต้องให้คนที่มีสิทธิ์ปรับสต็อกยกเลิกหรือแก้ทั้งใบ · ยังไม่มียอดค้างจ่ายในโปรแกรมรุ่นนี้</p>
      <RadioField label="แสดงใบที่" options={shows.map(([value, text]) => [value, text])} value={show} onChange={(next) => onSearch(next === 'confirmed' ? '' : `?status=${next}`)} />
      {show === 'confirmed' && <CheckboxField label="เฉพาะใบที่ขาดเลข Lot หรือวันหมดอายุ" hint="เปิดใบแล้วเติมที่บรรทัดนั้น" checked={lotIncomplete} onChange={(next) => onSearch(next ? '?lotIncomplete=true' : '')} />}
      <ReceiptList label={label} status={show === 'all' ? undefined : show} lotIncomplete={lotIncomplete} empty={lotIncomplete ? 'ไม่มีใบที่ขาดเลข Lot หรือวันหมดอายุ' : show === 'voided' ? 'ไม่มีใบที่ยกเลิก' : 'ยังไม่มีใบรับ เริ่มที่หน้ารับเข้า'} onOpen={onOpen} />
    </>
  )
  if (!backorders) return <Page title={title}>{receipts}</Page>
  const view = typed.get('view') === waits ? waits : 'receipts'
  // Only what is shown is loaded.
  return <Page title={title}><Tabs label="ส่วนของหน้าใบรับ" value={view} onChange={(next) => onSearch(next === waits ? `?view=${waits}` : '')} tabs={[{ id: 'receipts', title: 'ใบรับ', content: view !== waits && receipts }, { id: waits, title: 'ค้างรับเข้า', content: view === waits && backorders }]} /></Page>
}
const waits = 'backorders'

const says = { draft: 'ใบนี้ยังเป็นร่าง ยังไม่มีอะไรเข้าสต็อก ทำต่อที่หน้ารับเข้า', confirmed: 'รับเข้าแล้ว ดูได้อย่างเดียว', voided: 'ใบนี้ถูกยกเลิกแล้ว ของออกจากสต็อกแล้ว ดูได้อย่างเดียว' }

type OneProps = { id: number; onBack: () => void; onOpen: (id: number) => void } & Pick<ReceiptsPageProps, 'mayVoid' | 'seesCosts' | 'onDecide' | 'onDraft' | 'lotEditor' | 'staffId'>
function One({ id, onBack, onOpen, mayVoid = false, seesCosts, onDecide, onDraft = onOpen, lotEditor, staffId }: OneProps) {
  const client = useQueryClient()
  const { data, error, isFetching, refetch } = useReceipt(id, 'read', true, seesCosts)
  const [asking, setAsking] = useState<'void' | 'correct'>()
  const [said, setSaid] = useState<string>()
  /** What the receipt that was voided just now had set. Later the server says it no more. */
  const [prices, setPrices] = useState<GoodsReceiptSetPrice[]>([])
  const { nameOf } = useProducts(data?.details.lines.map(({ productId }) => productId) ?? [])
  const place = useRef<HTMLParagraphElement>(null)
  const keepFocus = useFocusKept(place)
  const key = useRef<string>(undefined)
  const [wasLost, setWasLost] = useState(false)
  const ask = (what: typeof asking) => { keepFocus(); setSaid(undefined); setAsking(what) }
  function close({ said: what, now, isLost, prices: set = [] }: VoidCame) {
    setPrices(set)
    if (isLost) setWasLost(true)
    setAsking(undefined)
    setSaid(what)
    // It holds also when the receipt cannot be loaded again.
    if (now) client.setQueryData<GoodsReceipt>(receiptKey(id, 'read', seesCosts), (was) => was && { ...was, ...now })
  }
  const linked = ({ id: other, status, receiptNo }: GoodsReceiptLink, draft: string, text: string) => <Button variant="outline" onClick={() => (status === 'draft' ? onDraft(other) : onOpen(other))}>{status === 'draft' ? draft : `${text} ${receiptNo ?? ''}`}</Button>
  const isConfirmed = data?.status === 'confirmed'
  return (
    <>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={onBack}>ดูทุกใบ</Button>
        {mayVoid && isConfirmed && <><Button variant="outline" onClick={() => ask('correct')}>แก้ใบ</Button><Button variant="outline" onClick={() => ask('void')}>ยกเลิกใบ</Button></>}
        {data?.status === 'draft' && <Button variant="outline" onClick={() => onDraft(id)}>ทำร่างนี้ต่อ</Button>}
        {mayVoid && data?.voided && !data.replacedBy && <Button variant="outline" onClick={() => ask('correct')}>เริ่มร่างใหม่จากใบนี้</Button>}
        {data?.replacedBy && linked(data.replacedBy, 'เปิดร่างที่มาแทน', 'เปิดใบที่มาแทน')}
        {data?.replaces && linked(data.replaces, 'เปิดใบเดิม', 'เปิดใบเดิม')}
      </div>
      <p ref={place} role="status" tabIndex={-1} className="self-start rounded-sm font-semibold wrap-anywhere empty:absolute">{said}</p>
      <SetPrices prices={prices} nameOf={nameOf} />
      {error && <Notice kind="warn" title={error.message} actions={<Button variant="outline" busy={isFetching} onClick={() => void refetch()}>ลองใหม่</Button>}>{data ? 'ที่เห็นอาจไม่ใช่ล่าสุด' : 'โหลดใบรับไม่ได้'}</Notice>}
      {!data && !error && <p role="status">กำลังโหลด…</p>}
      {data?.voided && <div className="flex flex-wrap items-center gap-2"><StatusBadge kind="warn">ยกเลิกแล้ว</StatusBadge><p className="min-w-0 wrap-anywhere">{voidedText(data.voided)}</p></div>}
      {data && <p role="status" className="font-semibold">{isConfirmed && lotEditor ? `รับเข้าแล้ว แก้ได้เฉพาะเลข Lot และวัน${mayVoid ? ' อย่างอื่นกด “แก้ใบ”' : ''}` : says[data.status]}{data.replaces && ` · มาแทนใบ ${data.replaces.receiptNo ?? ''}`}</p>}
      {onDecide && isConfirmed && data.priceOutcomes?.some(({ outcome }) => outcome === 'proposed') && <div><Button variant="secondary" onClick={onDecide}>ดูข้อเสนอราคาที่รอตัดสิน</Button></div>}
      {data?.status === 'confirmed' && staffId !== undefined && <LateFill receipt={data} staffId={staffId} onSend={() => { keepFocus(); setSaid(undefined) }} onSaid={setSaid} />}
      {data && <ReceiptView receipt={data} lotEditor={isConfirmed ? lotEditor : undefined} />}
      {data && asking && <VoidReceipt receipt={data} isCorrecting={asking === 'correct'} keyRef={key} wasLost={wasLost} onDraft={onDraft} onClose={close} />}
    </>
  )
}
