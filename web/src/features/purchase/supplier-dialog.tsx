import { useQuery, useQueryClient } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { Supplier, SupplierAdded, SupplierLicense } from '@/api/api.gen.schemas'
import { getGetSupplierQueryKey, getListSuppliersQueryKey, getSupplier, resumeSupplier, retireSupplier, retireSupplierLicense } from '@/api/purchase'
import { inTime, loaded, resultOf } from '@/ui/answers'
import { Button, IconButton } from '@/ui/button'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { formatDate } from '@/ui/dates'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/ui/dialog'
import { Notice } from '@/ui/notice'
import { List, Part } from '@/ui/part'
import { UNKNOWN } from '@/ui/unknown'
import { useFocusKept } from '@/ui/use-focus-kept'
import { AddLicense, asKept, detailNames, draftOf, EditCredit, EditDetails, type DetailsDraft } from './supplier-forms'
import { creditOf, LicenseBadge, pendingBecause, Retired } from './supplier-words'

/** What came of adding one just before this opened. */
export type Added = SupplierAdded & { draft: DetailsDraft }
type Ask = { form: 'details' | 'credit' | 'license' | 'retire' | 'resume' } | { form: 'retireLicense'; license: SupplierLicense }
type Said = { text: string } | { title: string; isUnsure: boolean }

type SupplierDialogProps = {
  id: number
  /** Until the rest is there. */
  name: string
  /** Receives goods: may change everything but the days to pay. */
  mayEdit: boolean
  /** Pays suppliers: may change only the days to pay. */
  mayPay: boolean
  added?: Added
  focusAfter: () => HTMLElement | null
  onClose: () => void
}

export function SupplierDialog({ id, name, mayEdit, mayPay, added, focusAfter, onClose: leave }: SupplierDialogProps) {
  const client = useQueryClient()
  const { data: supplier, error, isFetching, refetch } = useQuery({
    queryKey: getGetSupplierQueryKey(id),
    queryFn: ({ signal }) => loaded(getSupplier(id, { signal: AbortSignal.any([signal, inTime()]) })),
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false,
    gcTime: 0, // opened again, it shows nothing of before
  })
  const [asking, setAsking] = useState<Ask & { seen: Supplier }>()
  const [said, setSaid] = useState<Said | undefined>(added?.isNew ? { text: 'เพิ่มผู้ขายแล้ว' } : undefined)
  const [isThere, setIsThere] = useState(added && !added.isNew)
  /** Nobody knows what the server has now, so nothing else is sent until it was loaded. */
  const [mustLook, setMustLook] = useState(false)
  const status = useRef<HTMLParagraphElement>(null)
  const keepFocus = useFocusKept(status)
  const isGone = useRef(false)
  useEffect(() => { isGone.current = false; return () => { isGone.current = true } }, [])

  const lookAtList = () => client.invalidateQueries({ queryKey: getListSuppliersQueryKey() })
  /** Both what is here and the list behind it. Asks nothing after the screen was locked. */
  async function look() {
    if (isGone.current) return undefined
    void lookAtList()
    const { isSuccess, data: now } = await refetch()
    setMustLook(!isSuccess)
    return isSuccess ? now : undefined
  }

  /** Sends once. verb: what was asked for, such as เลิกใช้. */
  async function send(request: Promise<{ status: number; data: unknown }>, verb: string) {
    const { isDone, isUnsure, problem } = resultOf(await request.catch(() => undefined))
    setAsking(undefined)
    setSaid(isDone ? { text: `${verb}แล้ว` } : { isUnsure, title: isUnsure ? `ไม่ทราบว่า${verb}แล้วหรือยัง` : `ยังไม่ได้${verb} ${problem.message}` })
    if (isUnsure) setMustLook(true)
    else void look()
  }

  function ask(what: Ask) {
    if (!supplier) return
    keepFocus()
    setSaid(undefined)
    setIsThere(false)
    setAsking({ ...what, seen: supplier })
  }
  async function lookAgain() {
    keepFocus()
    if (await look()) setSaid({ text: said && 'title' in said && said.isUnsure ? 'นี่คือค่าตอนนี้ ดูก่อนว่าครั้งก่อนสำเร็จหรือไม่ ถ้ายัง ให้กดใหม่' : 'นี่คือค่าตอนนี้' })
  }
  function saved(text: string) {
    setAsking(undefined)
    setSaid({ text })
    void look()
  }
  /** The server may have been slower than the list that was loaded then. */
  function onClose() {
    if (mustLook) void lookAtList()
    leave()
  }

  const isStale = mustLook || !!error
  const isBusy = isStale || isFetching
  const again = <Button variant="outline" busy={isFetching} onClick={() => void lookAgain()}>โหลดค่าตอนนี้</Button>
  const close = () => setAsking(undefined)
  const why = supplier && !supplier.isRetired && !isBusy ? pendingBecause(supplier) : undefined
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent startAtTop finalFocus={focusAfter} className="sm:max-w-[42rem]">
        <DialogHeader>
          <DialogTitle className="min-w-0 flex-1 text-lg font-semibold wrap-anywhere">{supplier?.details.name ?? name}</DialogTitle>
          <IconButton label="ปิด" onClick={onClose}><X className="size-5" /></IconButton>
        </DialogHeader>
        <div className="flex min-h-0 flex-col gap-5 overflow-y-auto px-5 py-4" tabIndex={0} role="region" aria-label="รายละเอียดผู้ขาย">
          {!supplier && !error && <p role="status">กำลังโหลด…</p>}
          {isThere && (
            <Notice kind="warn" title="มีผู้ขายชื่อนี้อยู่แล้ว จึงเปิดตัวเดิม ไม่ได้เพิ่มซ้ำ">
              {supplier?.isRetired && <p>ตัวนี้เลิกใช้แล้ว ถ้าจะใช้อีก ให้กด “กลับมาใช้” ด้านล่าง</p>}
              {supplier && added && <NotSaved typed={added.draft} supplier={supplier} />}
            </Notice>
          )}
          {supplier && (
            <>
              <div className="flex flex-wrap items-center gap-2">
                {supplier.isRetired && <Retired />}
                <span>ใบอนุญาต:</span><LicenseBadge status={supplier.licenseStatus} />
              </div>
              {why && <Notice kind="warn" title={why[0]}>ไม่กั้นการรับยาจากผู้ขายนี้ แต่ขึ้นงานค้างจนกว่าจะ{why[1]}</Notice>}
              <List rows={[...(Object.keys(detailNames) as (keyof DetailsDraft)[]).map((key): [string, string] => [detailNames[key], supplier.details[key] ?? UNKNOWN]), ['วันเครดิต', creditOf(supplier.creditDays)]]} />
              <Licenses all={supplier.licenses} mayEdit={mayEdit} isBusy={isBusy} onAdd={() => ask({ form: 'license' })} onRetire={(license) => ask({ form: 'retireLicense', license })} />
            </>
          )}
        </div>
        <div className="flex flex-col gap-2 px-5 not-empty:pb-3">
          {said && 'title' in said && (
            <Notice kind={said.isUnsure ? 'unknown' : 'block'} title={said.title} actions={isStale && again}>
              {isStale ? 'ที่เห็นด้านบนอาจเป็นค่าเก่า โหลดค่าตอนนี้มาดูก่อน จึงจะทำต่อได้' : isFetching ? 'กำลังโหลดค่าตอนนี้…' : 'ด้านบนคือค่าตอนนี้'}
            </Notice>
          )}
          {isStale && !(said && 'title' in said) && <Notice kind="warn" title={error?.message ?? 'โหลดค่าตอนนี้ไม่ได้'} actions={again}>{supplier ? 'ที่เห็นด้านบนอาจเป็นค่าเก่า' : 'โหลดรายละเอียดของผู้ขายไม่ได้'}</Notice>}
          <p ref={status} role="status" tabIndex={-1} className="rounded-sm text-sm text-muted-foreground empty:absolute">{said && 'text' in said && said.text}</p>
        </div>
        <DialogFooter>
          {supplier && mayEdit && <Button variant="outline" busy={isBusy} onClick={() => ask({ form: supplier.isRetired ? 'resume' : 'retire' })}>{supplier.isRetired ? 'กลับมาใช้' : 'เลิกใช้'}</Button>}
          {supplier && mayPay && <Button variant="outline" busy={isBusy} onClick={() => ask({ form: 'credit' })}>แก้วันเครดิต</Button>}
          {supplier && mayEdit && <Button variant="outline" busy={isBusy} onClick={() => ask({ form: 'details' })}>แก้ข้อมูล</Button>}
          <Button variant="outline" onClick={onClose}>ปิด</Button>
        </DialogFooter>
        {asking && <Forms asking={asking} look={look} onCancel={() => { close(); void look() }} onSaved={saved} />}
        {asking?.form === 'retire' && <ConfirmDialog title={`เลิกใช้ผู้ขาย: ${asking.seen.details.name}`} description="จะไม่อยู่ในรายชื่อปกติ ข้อมูลและใบอนุญาตยังอยู่ และกลับมาใช้ได้" confirm="เลิกใช้ผู้ขายนี้" cancel="ยังไม่เลิกใช้" onCancel={close} onConfirm={() => send(retireSupplier(id, {}, { signal: inTime() }), 'เลิกใช้ผู้ขาย')} />}
        {asking?.form === 'resume' && <ConfirmDialog title={`กลับมาใช้ผู้ขาย: ${asking.seen.details.name}`} description="จะกลับไปอยู่ในรายชื่อปกติพร้อมข้อมูลเดิม ตรวจใบอนุญาตด้วยว่ายังใช้ได้" confirm="กลับมาใช้ผู้ขายนี้" onCancel={close} onConfirm={() => send(resumeSupplier(id, {}, { signal: inTime() }), 'กลับมาใช้ผู้ขาย')} />}
        {asking?.form === 'retireLicense' && <ConfirmDialog title={`เลิกใช้ใบอนุญาต: ${asking.license.licenseNo}`} description="จะไม่นับใบนี้ในสถานะใบอนุญาต แต่ยังดูได้ในใบที่เลิกใช้แล้ว ยกเลิกไม่ได้ ถ้าจะใช้อีกต้องเพิ่มใหม่" confirm="เลิกใช้ใบนี้" cancel="ยังไม่เลิกใช้" onCancel={close} onConfirm={() => send(retireSupplierLicense(id, asking.license.id, {}, { signal: inTime() }), 'เลิกใช้ใบอนุญาต')} />}
      </DialogContent>
    </Dialog>
  )
}

function Forms({ asking: { form, seen }, onSaved, ...rest }: { asking: Ask & { seen: Supplier }; look: () => Promise<Supplier | undefined>; onCancel: () => void; onSaved: (text: string) => void }) {
  if (form === 'details') return <EditDetails {...rest} seen={seen} onDone={() => onSaved('บันทึกผู้ขายแล้ว')} />
  if (form === 'credit') return <EditCredit {...rest} seen={seen} onDone={() => onSaved('บันทึกวันเครดิตแล้ว')} />
  if (form === 'license') return <AddLicense {...rest} seen={seen} onDone={() => onSaved('เพิ่มใบอนุญาตแล้ว')} />
  return null
}

/** What was typed for a new one and is not in the one that has the name. */
function NotSaved({ typed, supplier }: { typed: DetailsDraft; supplier: Supplier }) {
  const now = draftOf(supplier.details)
  const lost = (Object.keys(detailNames) as (keyof DetailsDraft)[]).filter((key) => key !== 'name' && asKept(key, typed[key]) && asKept(key, typed[key]) !== now[key])
  if (lost.length === 0) return null
  return <><p>ที่พิมพ์มาและไม่ตรงกับข้อมูลเดิม ไม่ได้บันทึก:</p>{lost.map((key) => <p key={key} className="wrap-anywhere">{detailNames[key]}: {typed[key].trim()}</p>)}</>
}

type LicensesProps = { all: SupplierLicense[]; mayEdit: boolean; isBusy: boolean; onAdd: () => void; onRetire: (license: SupplierLicense) => void }

function Licenses({ all, mayEdit, isBusy, onAdd, onRetire }: LicensesProps) {
  const [inUse, old] = [all.filter(({ isRetired }) => !isRetired), all.filter(({ isRetired }) => isRetired)]
  return (
    <Part title="ใบอนุญาต">
      {inUse.length === 0 ? <p>ไม่มีใบอนุญาตที่ใช้อยู่</p> : (
        <ul aria-label="ใบที่ใช้อยู่" className="flex flex-col gap-2">
          {inUse.map((each) => (
            <li key={each.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-md border border-border px-3 py-2">
              <License of={each} />
              {mayEdit && <Button variant="ghost" size="sm" busy={isBusy} aria-label={`เลิกใช้ใบอนุญาต ${each.licenseNo}`} onClick={() => onRetire(each)}>เลิกใช้ใบนี้</Button>}
            </li>
          ))}
        </ul>
      )}
      {mayEdit && <div><Button variant="outline" size="sm" busy={isBusy} onClick={onAdd}>เพิ่มใบอนุญาต</Button></div>}
      {old.length > 0 && (
        <details>
          <summary className="cursor-pointer rounded-sm py-2 font-display text-md font-semibold">ใบที่เลิกใช้แล้ว {old.length} ใบ</summary>
          <ul aria-label="ใบที่เลิกใช้แล้ว" className="flex flex-col gap-2 text-muted-foreground">{old.map((each) => <li key={each.id} className="flex px-3 py-1"><License of={each} /></li>)}</ul>
        </details>
      )}
    </Part>
  )
}

const License = ({ of: { licenseNo, expiresOn, isExpired } }: { of: SupplierLicense }) => (
  <div className="min-w-48 flex-1 wrap-anywhere">
    <p className="font-semibold">{licenseNo}</p>
    <p className="text-sm">{expiresOn ? `${isExpired ? 'หมดอายุแล้วเมื่อ' : 'ใช้ได้ถึง'} ${formatDate(expiresOn)}` : 'ไม่ทราบวันหมดอายุ'}</p>
  </div>
)
