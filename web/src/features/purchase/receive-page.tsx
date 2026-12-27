import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { GoodsReceiptDetails, GoodsReceiptStarted } from '@/api/api.gen.schemas'
import { getListGoodsReceiptsQueryKey, startGoodsReceipt } from '@/api/purchase'
import { inTime, problemOf, resultOf } from '@/ui/answers'
import { Button } from '@/ui/button'
import { formatDate } from '@/ui/dates'
import { Empty } from '@/ui/empty'
import { Notice } from '@/ui/notice'
import { Page } from '@/ui/page'
import { isRoundOver } from '@/ui/round'
import { mayLack, OpenDraft, ofOther } from './open-draft'
import { newKey, voidedText } from './receipt-draft'
import { ReceiptEditor, type EditorProps } from './receipt-editor'
import { ReceiptList } from './receipt-list'
import { ReceiptView, useReceipt } from './receipt-view'
import { idIn } from './receipts-page'
import { InPlaceOf } from './void-receipt'

type ReceivePageProps = Pick<EditorProps, 'mayAdd' | 'adder' | 'maySetPrices'> & { title: string; /** What is remembered of a draft is for this one. */ shopId: number | undefined; search: string; onSearch: (search: string) => void; /** Shows a receipt that is confirmed. */ onConfirmed: (id: number) => void }

/** Who opens it may receive goods. The draft that is open stands in the address. */
export function ReceivePage({ title, search, shopId, onSearch, onConfirmed, ...rest }: ReceivePageProps) {
  const id = idIn(search, 'draft')
  const client = useQueryClient()
  const toList = () => { void client.invalidateQueries({ queryKey: getListGoodsReceiptsQueryKey() }); onSearch('') }
  return (
    <Page title={title}>
      {id ? <Draft key={id} id={id} shopId={shopId} {...rest} onBack={toList} onConfirmed={() => { void client.invalidateQueries({ queryKey: getListGoodsReceiptsQueryKey() }); onConfirmed(id) }} onReceipt={onConfirmed} /> : <Drafts shopId={shopId} onOpen={(draft) => onSearch(`?draft=${draft}`)} />}
    </Page>
  )
}

/** The Thai day of now, as the server counts it. */
const today = () => new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10)
const nothing = (): GoodsReceiptDetails => ({ supplierId: null, billNo: null, receivedOn: today(), dueOn: null, taxMode: 'unknown', vatRate: null, billDiscount: null, billTotal: null, lines: [] })

function Drafts({ shopId, onOpen }: { shopId: number | undefined; onOpen: (id: number) => void }) {
  const client = useQueryClient()
  const [left] = useState(() => [...opened.get(client)?.values() ?? []].filter((work) => work.isLeft))
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<{ title: string; isUnsure: boolean }>()
  const lacking = useSyncExternalStore(mayLack.subscribe, mayLack.get, mayLack.get).filter((each) => each.shopId === shopId)
  const isLacking = lacking.length > 0
  // The page itself is closed or loaded again.
  useEffect(() => {
    const ask = (event: BeforeUnloadEvent) => { if (isLacking || left.some((work) => work.isLeft)) event.preventDefault() }
    addEventListener('beforeunload', ask)
    return () => removeEventListener('beforeunload', ask)
  }, [left, isLacking])
  /** Somebody went to another page, or to another draft. */
  const isGone = useRef(false)
  useEffect(() => { isGone.current = false; return () => { isGone.current = true } }, [])
  // The state only changes with the next render, which is too late for a second press.
  const running = useRef(false)
  /** The same for every try of one draft, so that they begin one. */
  const key = useRef<string>(undefined)
  async function start() {
    if (running.current) return
    running.current = true
    setBusy(true)
    setSaid(undefined)
    key.current ??= newKey()
    const answer = await startGoodsReceipt({ details: nothing() }, { signal: inTime(), headers: { 'Idempotency-Key': key.current } }).catch(() => undefined)
    const { isDone, isUnsure, problem } = resultOf(answer)
    running.current = false
    if (isGone.current) return void client.invalidateQueries({ queryKey: getListGoodsReceiptsQueryKey() })
    setBusy(false)
    if (!isUnsure) key.current = undefined
    if (answer && isDone) return onOpen((answer.data as GoodsReceiptStarted).id)
    setSaid({ isUnsure, title: isUnsure ? 'ไม่ทราบว่าเริ่มใบใหม่แล้วหรือยัง' : `ยังไม่ได้เริ่มใบใหม่ ${problem.message}` })
  }
  return (
    <>
      <p className="text-md text-muted-foreground">ร่างเก็บที่เซิร์ฟเวอร์ให้เอง ปิดแล้วกลับมาทำต่อได้ ของยังไม่เข้าสต็อกจนกว่าจะยืนยัน</p>
      <div><Button busy={busy} onClick={() => void start()}><Plus className="size-5" />เริ่มรับเข้าใบใหม่</Button></div>
      {said && <Notice kind={said.isUnsure ? 'unknown' : 'block'} title={said.title}>{said.isUnsure ? 'ติดต่อเซิร์ฟเวอร์ไม่ได้ กดอีกครั้งได้ จะได้ใบเดียว' : 'ลองอีกครั้ง'}</Notice>}
      {left.map((work) => <Left key={work.view.seen.id} work={work} onOpen={onOpen} />)}
      {lacking.map(({ id }) => <Lacking key={id} id={id} onOpen={onOpen} />)}
      <ReceiptList label="ร่างที่ยังไม่ได้รับเข้า" status="draft" empty="ไม่มีร่างค้างอยู่" onOpen={onOpen} />
    </>
  )
}

/** A draft that was closed before all of it was saved. While this shows it, it goes on trying. */
function Left({ work, onOpen }: { work: OpenDraft; onOpen: (id: number) => void }) {
  const view = useSyncExternalStore(work.subscribe, work.get)
  useEffect(() => { work.resume(); return () => work.leave() }, [work])
  if (!work.isLeft) return null
  return <Notice kind="unknown" title={`ร่างที่เพิ่งปิด${view.draft.billNo && ` บิล ${view.draft.billNo}`} ยังบันทึกไม่ครบ`} actions={<Button variant="outline" onClick={() => onOpen(view.seen.id)}>กลับไปทำต่อ</Button>}>ที่พิมพ์ไว้ยังอยู่ในหน้าต่างนี้เท่านั้น ถ้าปิดโปรแกรมหรือล็อกจอจะหาย</Notice>
}

/** A draft that a box may be missing from. After a lock only its number is known here. */
function Lacking({ id, onOpen }: { id: number; onOpen: (id: number) => void }) {
  const { data, error } = useReceipt(id, 'read')
  const isGone = (!!data && data.status !== 'draft') || problemOf(error).code === 'receipt_not_found'
  useEffect(() => { if (isGone) mayLack.forget(id) }, [isGone, id])
  if (isGone || (!data && !error)) return null
  const name = data?.details.billNo ? ` บิล ${data.details.billNo}` : data ? ` วันที่รับ ${formatDate(data.details.receivedOn)}` : ''
  const mayNot = data?.isMoneyHidden
  return <Notice kind="unknown" title={`ร่าง${name} อาจขาดกล่อง`} actions={!mayNot && <Button variant="outline" onClick={() => onOpen(id)}>เปิดร่างที่อาจขาดกล่อง</Button>}>มีกล่องที่ยิงหรือกำลังเพิ่มแล้วไม่ทราบผล {mayNot ? `คุณทำร่างนี้ต่อไม่ได้ ${ofOther} โดยเปิดที่เครื่องนี้` : 'เทียบกล่องจริงกับบรรทัดในร่างก่อนรับเข้า'}</Notice>
}

/** The drafts that were open. They go with the client, so with the lock of the screen. */
const opened = new WeakMap<QueryClient, Map<number, OpenDraft>>()

type DraftProps = EditorProps & { id: number; shopId: number | undefined }
function Draft({ id, shopId, ...rest }: DraftProps) {
  const client = useQueryClient()
  const [all] = useState(() => opened.get(client) ?? new Map<number, OpenDraft>())
  opened.set(client, all)
  const [kept] = useState(() => { const one = all.get(id); return one?.isKept ? one : undefined })
  const keep = useCallback((work: OpenDraft) => { all.set(id, work) }, [all, id])
  if (kept) return <ReceiptEditor work={kept} {...rest} />
  return <Loaded id={id} shopId={shopId} onOpen={keep} {...rest} />
}

function Loaded({ id, shopId, onOpen, ...rest }: DraftProps & { onOpen: (work: OpenDraft) => void }) {
  const { onBack, onConfirmed, onReceipt } = rest
  const { data, error, isFetching, refetch } = useReceipt(id, 'edit')
  const client = useQueryClient()
  const [work, setWork] = useState<OpenDraft>()
  if (!work && data?.status === 'draft' && !data.isMoneyHidden) setWork(new OpenDraft(data, () => isRoundOver(client), shopId))
  useEffect(() => { if (work) onOpen(work) }, [work, onOpen])
  if (work) return <ReceiptEditor work={work} {...rest} />
  return (
    <>
      <div><Button variant="outline" onClick={onBack}>ดูร่างทั้งหมด</Button></div>
      {error && <Notice kind="warn" title={error.message} actions={<Button variant="outline" busy={isFetching} onClick={() => void refetch()}>ลองใหม่</Button>}>เปิดร่างไม่ได้</Notice>}
      {!data && !error && <p role="status">กำลังโหลด…</p>}
      {data?.status === 'confirmed' && <Empty action={<Button onClick={onConfirmed}>เปิดใบรับ</Button>}>ใบนี้รับเข้าไปแล้ว {data.receiptNo}</Empty>}
      {data?.voided && <Empty action={<Button onClick={onConfirmed}>เปิดใบรับ</Button>}><p className="font-semibold">ใบนี้ถูกยกเลิกแล้ว {data.receiptNo}</p><p className="wrap-anywhere">{voidedText(data.voided)}</p></Empty>}
      {data?.status === 'draft' && data.isMoneyHidden && <><InPlaceOf draft={data} onOpen={onReceipt} /><Notice kind="block" title="คุณทำร่างนี้ต่อไม่ได้">{data.replaces ? 'มีคนอื่นคีย์ร่างนี้หรือใบเดิม และคุณไม่มีสิทธิ์เห็นทุน ให้คนที่เห็นทุนทำต่อ' : ofOther}</Notice><ReceiptView receipt={data} /></>}
    </>
  )
}
