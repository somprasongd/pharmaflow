import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { GoodsReceiptDetails, GoodsReceiptStarted } from '@/api/api.gen.schemas'
import { getListGoodsReceiptsQueryKey, startGoodsReceipt } from '@/api/purchase'
import { inTime, resultOf } from '@/ui/answers'
import { Button } from '@/ui/button'
import { Empty } from '@/ui/empty'
import { Notice } from '@/ui/notice'
import { Page } from '@/ui/page'
import { OpenDraft, ofOther } from './open-draft'
import { ReceiptEditor } from './receipt-editor'
import { ReceiptList } from './receipt-list'
import { ReceiptView } from './receipt-view'
import { idIn, useReceipt } from './receipts-page'

type ReceivePageProps = { title: string; search: string; onSearch: (search: string) => void; /** Shows a receipt that is confirmed. */ onConfirmed: (id: number) => void }

/** Who opens it may receive goods. The draft that is open stands in the address. */
export function ReceivePage({ title, search, onSearch, onConfirmed }: ReceivePageProps) {
  const id = idIn(search, 'draft')
  const client = useQueryClient()
  const toList = () => { void client.invalidateQueries({ queryKey: getListGoodsReceiptsQueryKey() }); onSearch('') }
  return (
    <Page title={title}>
      {id ? <Draft key={id} id={id} onBack={toList} onConfirmed={() => { void client.invalidateQueries({ queryKey: getListGoodsReceiptsQueryKey() }); onConfirmed(id) }} /> : <Drafts onOpen={(draft) => onSearch(`?draft=${draft}`)} />}
    </Page>
  )
}

/** The Thai day of now, as the server counts it. */
const today = () => new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10)
const nothing = (): GoodsReceiptDetails => ({ supplierId: null, billNo: null, receivedOn: today(), dueOn: null, taxMode: 'unknown', vatRate: null, billDiscount: null, billTotal: null, lines: [] })

function Drafts({ onOpen }: { onOpen: (id: number) => void }) {
  const client = useQueryClient()
  const [left] = useState(() => [...opened.get(client)?.values() ?? []].filter(isLeft))
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<{ title: string; isUnsure: boolean }>()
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
      <ReceiptList label="ร่างที่ยังไม่ได้รับเข้า" status="draft" empty="ไม่มีร่างค้างอยู่" onOpen={onOpen} />
    </>
  )
}

/** A draft that was closed before all of it was saved. While this shows it, it goes on trying. */
function Left({ work, onOpen }: { work: OpenDraft; onOpen: (id: number) => void }) {
  const view = useSyncExternalStore(work.subscribe, work.get)
  useEffect(() => { work.resume(); return () => work.leave() }, [work])
  if (!isLeft(work)) return null
  return <Notice kind="unknown" title={`ร่างที่เพิ่งปิด${view.draft.billNo && ` บิล ${view.draft.billNo}`} ยังบันทึกไม่ครบ`} actions={<Button variant="outline" onClick={() => onOpen(view.seen.id)}>กลับไปทำต่อ</Button>}>ที่พิมพ์ไว้ยังอยู่ในหน้าต่างนี้เท่านั้น ถ้าปิดโปรแกรมหรือล็อกจอจะหาย</Notice>
}

/** crypto.randomUUID is only there with https or on this machine, and the shop may use neither. */
function newKey() {
  const hex = [...crypto.getRandomValues(new Uint8Array(16))].map((each, i) => (i === 6 ? (each & 15) | 64 : i === 8 ? (each & 63) | 128 : each).toString(16).padStart(2, '0')).join('')
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-')
}

/** The drafts that were open. They go with the client, so with the lock of the screen. */
const opened = new WeakMap<QueryClient, Map<number, OpenDraft>>()
/** Something of it is not saved, or nobody knows whether it is. */
const isLeft = (work: OpenDraft) => !work.isSaved && work.view.message?.stops !== 'over'

function Draft({ id, onBack, onConfirmed }: { id: number; onBack: () => void; onConfirmed: () => void }) {
  const client = useQueryClient()
  const [all] = useState(() => opened.get(client) ?? new Map<number, OpenDraft>())
  opened.set(client, all)
  const [kept] = useState(() => { const one = all.get(id); return one && isLeft(one) ? one : undefined })
  const keep = useCallback((work: OpenDraft) => { all.set(id, work) }, [all, id])
  if (kept) return <ReceiptEditor work={kept} onBack={onBack} onConfirmed={onConfirmed} />
  return <Loaded id={id} onOpen={keep} onBack={onBack} onConfirmed={onConfirmed} />
}

function Loaded({ id, onOpen, onBack, onConfirmed }: { id: number; onOpen: (work: OpenDraft) => void; onBack: () => void; onConfirmed: () => void }) {
  const { data, error, isFetching, refetch } = useReceipt(id, 'edit')
  const [work, setWork] = useState<OpenDraft>()
  if (!work && data?.status === 'draft' && !data.isMoneyHidden) setWork(new OpenDraft(data))
  useEffect(() => { if (work) onOpen(work) }, [work, onOpen])
  if (work) return <ReceiptEditor work={work} onBack={onBack} onConfirmed={onConfirmed} />
  return (
    <>
      <div><Button variant="outline" onClick={onBack}>ดูร่างทั้งหมด</Button></div>
      {error && <Notice kind="warn" title={error.message} actions={<Button variant="outline" busy={isFetching} onClick={() => void refetch()}>ลองใหม่</Button>}>เปิดร่างไม่ได้</Notice>}
      {!data && !error && <p role="status">กำลังโหลด…</p>}
      {data?.status === 'confirmed' && <Empty action={<Button onClick={onConfirmed}>เปิดใบรับ</Button>}>ใบนี้รับเข้าไปแล้ว {data.receiptNo}</Empty>}
      {data?.status === 'draft' && data.isMoneyHidden && <><Notice kind="block" title="คุณทำร่างนี้ต่อไม่ได้">{ofOther}</Notice><ReceiptView receipt={data} /></>}
    </>
  )
}
