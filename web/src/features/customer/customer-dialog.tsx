import { useQuery, useQueryClient } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { useRef, useState } from 'react'
import type { Customer, CustomerInList, DifferentAnswer, MergedCustomer } from '@/api/api.gen.schemas'
import { getListCustomerDifferencesQueryKey, getOpenCustomerQueryKey, openCustomer } from '@/api/customer'
import { getListPendingQueryKey } from '@/api/report'
import { inTime, loaded } from '@/ui/answers'
import { Button, IconButton } from '@/ui/button'
import { formatDateTime } from '@/ui/dates'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/ui/dialog'
import { Notice } from '@/ui/notice'
import { List, Part } from '@/ui/part'
import { UNKNOWN } from '@/ui/unknown'
import { useFocusKept } from '@/ui/use-focus-kept'
import { asKept, EditCustomer, splitSince, wordsOf, type Typed } from './edit-customer'
import { barring } from './find-customers'
import { MergeCustomer } from './merge-customer'
import { SplitCustomer } from './split-customer'
import { DifferentHere, phoneOf, Withdraw, type Said } from './withdraw-different'

type CustomerDialogProps = { id: string; name: string; /** To compare with it at once. */ mergeWith?: Pick<CustomerInList, 'key' | 'name'>; /** It was added just before this opened. */ isNew: boolean; mayMerge: boolean; focusAfter: () => HTMLElement | null; onChanged: () => void; /** They may not see customers any more. */ onBarred: () => void; /** They may not merge or split any more. */ onRefused?: () => void; onClose: () => void }

/** Every time that it loads, the trace says who opened the file. So it loads only when it opens, and after somebody may have changed it. */
export function CustomerDialog({ id, name, mergeWith, isNew, mayMerge, focusAfter, onChanged, onBarred, onRefused, onClose }: CustomerDialogProps) {
  /** What it loads: the file that somebody last worked on here. The one that was opened may be split from that one meanwhile, and is then of somebody else. */
  const at = useRef(id)
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: getOpenCustomerQueryKey(id),
    queryFn: ({ signal }) => loaded(openCustomer(at.current, { signal: AbortSignal.any([signal, inTime()]) })).catch(barring(onBarred)),
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    gcTime: 0,
  })
  const [editing, setEditing] = useState<Customer>()
  const [merging, setMerging] = useState<Customer>()
  const [splitting, setSplitting] = useState<{ one: MergedCustomer; main: Customer }>()
  const [said, setSaid] = useState(isNew && 'เพิ่มลูกค้าแล้ว')
  const [withdrawing, setWithdrawing] = useState<DifferentAnswer>()
  const [told, setTold] = useState<{ kind?: 'warn' | 'unknown'; title: string; text: string }>()
  /** What somebody typed for a file that counts as another one since. */
  const [left, setLeft] = useState<Left>()
  /** The server said so before the page knew. */
  const [isRefused, setIsRefused] = useState(false)
  const mayDo = mayMerge && !isRefused
  const refused = () => { setIsRefused(true); onRefused?.() }
  const [chosen, setChosen] = useState(mergeWith)
  /** Once, and not when the file counts as another one since: somebody has to see that first. */
  const [isToMerge, setIsToMerge] = useState(!!mergeWith)
  if (isToMerge && data) {
    setIsToMerge(false)
    if (!data.isMerged) setMerging(data)
  }
  // At once: what stands in the box is for a pharmacist.
  if ((merging || splitting) && !mayDo) {
    setMerging(undefined)
    setSplitting(undefined)
    setTold({ title: 'คุณรวมหรือแยกแฟ้มไม่ได้แล้ว', text: 'ให้เภสัชกรที่มีเลขใบประกอบทำ ถ้าเพิ่งกดยืนยันไป ให้เปิดแฟ้มนี้ใหม่เพื่อดูผล' })
  }
  if (withdrawing && !mayDo) {
    setWithdrawing(undefined)
    setTold({ title: 'คุณดูหรือถอนคำตอบไม่ได้แล้ว', text: 'ถ้าเพิ่งกดถอนไป ไม่ทราบว่าถอนแล้วหรือยัง ให้เภสัชกรที่มีเลขใบประกอบดูในแฟ้มนี้' })
  }
  const client = useQueryClient()
  const status = useRef<HTMLParagraphElement>(null)
  const keepFocus = useFocusKept(status)
  async function look() {
    onChanged()
    const { isSuccess, data: now } = await refetch()
    if (now) void client.invalidateQueries({ queryKey: getListCustomerDifferencesQueryKey(now.key) })
    return isSuccess ? now : undefined
  }
  /** Only when something was sent: every look is in the trace. */
  async function leave(isOld: boolean) {
    setEditing(undefined)
    if (isOld && await look()) setSaid('นี่คือค่าตอนนี้ ตรวจดูก่อนแก้อีกครั้ง')
  }
  const begin = (main: Customer) => { at.current = main.key; keepFocus(); setSaid(false); setTold(undefined) }
  /** The file itself is as it was, and another look at it would be in the trace. */
  function withdrew(of: Customer, its?: Said) {
    setWithdrawing(undefined)
    if (!its) return
    if (its.kind === 'done') setSaid(`${its.title} · ${its.text}`)
    else setTold({ ...its, kind: its.kind })
    for (const queryKey of [getListCustomerDifferencesQueryKey(of.key), getListPendingQueryKey()]) void client.invalidateQueries({ queryKey })
    onChanged()
  }
  /** unsure: what nobody knows, and what to look for in the file as it is now. */
  async function closeBox(isOld: boolean, unsure?: 'รวม' | 'แยก') {
    setMerging(undefined)
    setSplitting(undefined)
    if (unsure) setSaid(`ไม่ทราบว่า${unsure}แล้วหรือยัง`)
    if (isOld && await look() && unsure) setSaid(`นี่คือแฟ้มตอนนี้ ดูว่า${unsure}แล้วหรือยัง`)
  }
  async function saved(was: Customer) {
    setEditing(undefined)
    setLeft(undefined)
    setSaid('บันทึกแล้ว')
    const apart = splitSince(was, await look())
    if (apart) setSaid(`บันทึกแล้ว · ${apart}`)
  }
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent startAtTop finalFocus={focusAfter} className="sm:max-w-[38rem]">
        <DialogHeader>
          <DialogTitle className="min-w-0 flex-1 text-lg font-semibold wrap-anywhere">{data?.name ?? name}</DialogTitle>
          <IconButton label="ปิด" onClick={onClose}><X className="size-5" /></IconButton>
        </DialogHeader>
        <div className="flex min-h-0 flex-col gap-5 overflow-y-auto px-5 py-4" tabIndex={0} role="region" aria-label="แฟ้มลูกค้า">
          <p ref={status} role="status" tabIndex={-1} className="self-start rounded-sm text-sm text-muted-foreground empty:absolute">{!isFetching ? said : data ? 'กำลังโหลดค่าตอนนี้ ที่เห็นอาจเป็นค่าเก่า' : 'กำลังโหลด…'}</p>
          {error && <Notice kind="warn" title={error.message} actions={<Button variant="outline" busy={isFetching} onClick={() => void refetch()}>ลองใหม่</Button>}>{data ? 'ที่เห็นด้านล่างอาจเป็นค่าเก่า' : 'เปิดแฟ้มนี้ไม่ได้'}</Notice>}
          {told && <Notice kind={told.kind ?? 'block'} title={told.title}>{told.text}</Notice>}
          {left && <LeftOver its={left} now={isFetching || error ? undefined : data} />}
          {data && (
            <>
              {data.isMerged && <p className="font-semibold">แฟ้มที่เปิดรวมอยู่กับแฟ้มนี้แล้ว ด้านล่างคือแฟ้มหลัก</p>}
              <List rows={[['เบอร์', data.phone ?? UNKNOWN], ...added(data)]} />
              <Notice kind="unknown" title="แฟ้มนี้ไม่มีข้อมูลแพ้ยา โรค หรือยาที่กินอยู่">โปรแกรมยังไม่เก็บเรื่องเหล่านี้ จึงไม่ทราบว่าลูกค้าแพ้ยาหรือไม่ ให้ถามทุกครั้ง</Notice>
              {!!data.merged?.length && <MergedHere all={data.merged} isBusy={isFetching || !!error} onSplit={mayDo ? (one) => { begin(data); setSplitting({ one, main: data }) } : undefined} />}
              {mayDo && <DifferentHere of={data.key} isBusy={isFetching || !!error} status={status} onWithdraw={(one) => { begin(data); setWithdrawing(one) }} onBarred={onBarred} onRefused={refused} />}
              {data.changes.length > 0 && <Changes of={data} />}
            </>
          )}
        </div>
        <DialogFooter>
          {data && mayDo && <Button variant="outline" busy={isFetching || !!error} onClick={() => { begin(data); setChosen(undefined); setMerging(data) }}>รวมกับแฟ้มอื่น</Button>}
          {data && <Button variant="outline" busy={isFetching || !!error} onClick={() => { begin(data); setEditing(data) }}>แก้ชื่อหรือเบอร์</Button>}
          <Button variant="outline" onClick={onClose}>ปิด</Button>
        </DialogFooter>
        {editing && <EditCustomer seen={editing} left={left} look={look} onBarred={onBarred} onMerged={(its, isHere) => { setEditing(undefined); setLeft(its); if (!isHere) void look() }} onCancel={(isOld) => void leave(isOld)} onDone={() => void saved(editing)} />}
        {merging && mayDo && <MergeCustomer of={merging} chosen={chosen} look={look} onBarred={onBarred} onRefused={refused} onCancel={(isOld, isUnsure) => void closeBox(isOld || isUnsure, isUnsure ? 'รวม' : undefined)} onDone={(words, isLooked) => { setMerging(undefined); setSaid(words); if (!isLooked) void look() }} />}
        {withdrawing && data && mayDo && <Withdraw answers={[withdrawing.id]} where="แฟ้มนี้" onDone={(its) => withdrew(data, its)} onBarred={onBarred} onRefused={refused}><p className="wrap-anywhere">“{data.name}” กับ “{withdrawing.name}” {phoneOf(withdrawing)}</p></Withdraw>}
        {splitting && mayDo && <SplitCustomer {...splitting} onBarred={onBarred} onRefused={refused} onDone={() => { if (left?.key === splitting.one.key) setLeft(undefined); setSaid('แยกแล้ว'); void closeBox(true) }} onOld={(its) => { setTold(its); void closeBox(true) }} onCancel={(isUnsure) => void closeBox(isUnsure, isUnsure ? 'แยก' : undefined)} />}
      </DialogContent>
    </Dialog>
  )
}

export type Left = { /** Of the file that the form was for. */ key: string; typed: Typed; /** Nobody knows whether the server kept it. */ isUnsure: boolean }

/** What somebody typed stays to be read. Whether it was saved before the merge only the file itself says. */
function LeftOver({ its: { key, typed, isUnsure }, now }: { its: Left; now: Customer | undefined }) {
  const own = now?.key === key ? now : now?.merged?.find((each) => each.key === key)
  // A phone of another country stands in the form as the server sent it.
  const isKept = !!own && asKept('name', typed.name) === own.name && [typed.phone, asKept('phone', typed.phone)].includes(own.phone ?? '')
  const isUnknown = !isKept && (isUnsure || !now)
  const isApart = !!now && !now.merged?.some((each) => each.key === key)
  return (
    <Notice kind={isUnknown ? 'unknown' : 'warn'} title={isApart ? 'แฟ้มที่แก้อยู่ถูกแยกออกไปแล้ว' : 'แฟ้มที่แก้อยู่รวมกับแฟ้มอื่นแล้ว'}>
      <p>{isKept ? 'ที่พิมพ์ไว้บันทึกในแฟ้มเดิมแล้ว' : isUnknown ? 'ไม่ทราบว่าที่พิมพ์ไว้บันทึกแล้วหรือยัง' : 'ที่พิมพ์ไว้ครั้งนี้ยังไม่ได้บันทึก'}</p>
      <p className="wrap-anywhere">{wordsOf(typed)}</p>
      <p className="wrap-anywhere">{isApart ? `ด้านล่างเป็นแฟ้มของ “${now.name}” ดูก่อนว่าที่พิมพ์ไว้เป็นของคนนี้` : 'ดูแฟ้มหลักด้านล่างก่อน'} ถ้ายังต้องแก้ ให้กด “แก้ชื่อหรือเบอร์”</p>
    </Notice>
  )
}

/** The files that count as this one now. */
function MergedHere({ all, isBusy, onSplit }: { all: MergedCustomer[]; isBusy: boolean; /** Missing: they may not. */ onSplit: ((one: MergedCustomer) => void) | undefined }) {
  return (
    <Part title={`แฟ้มที่รวมอยู่กับแฟ้มนี้ ${all.length} แฟ้ม`}>
      <ul className="flex flex-col gap-3">
        {all.map((one) => (
          <li key={one.mergeId} className="flex flex-col gap-1 rounded-md border border-border px-3 py-2.5 wrap-anywhere">
            <p className="font-semibold">{one.name}</p>
            <p>เบอร์ {one.phone ?? UNKNOWN} · รวมเมื่อ {formatDateTime(one.mergedAt)} โดย {one.mergedBy ?? UNKNOWN}</p>
            {onSplit && <div><Button variant="outline" size="sm" busy={isBusy} aria-label={`แยก ${one.name}`} onClick={() => onSplit(one)}>แยก</Button></div>}
          </li>
        ))}
      </ul>
      {!onSplit && <p className="text-sm text-muted-foreground">แยกได้เฉพาะเภสัชกรที่มีเลขใบประกอบ</p>}
    </Part>
  )
}

const said = (its?: string) => (its ? `${its} ตามที่เครื่องขายบอก` : `${UNKNOWN} · เพิ่มที่เครื่องขาย`)
/** Who and when. Of one from a till only the till says so, and the server may have got it days later. */
function added({ addedAt, addedBy, isFromTill, addedAtSaid, addedBySaid }: Customer): [string, string][] {
  const got = formatDateTime(addedAt)
  if (!isFromTill) return [['เพิ่มเมื่อ', got], ['เพิ่มโดย', addedBy ?? UNKNOWN]]
  const at = addedAtSaid && formatDateTime(addedAtSaid)
  return [['เพิ่มเมื่อ', said(at)], ...(at === got ? [] : [['เซิร์ฟเวอร์ได้รับเมื่อ', got] as [string, string]]), ['เพิ่มโดย', said(addedBySaid)]]
}

/** The server keeps what was there before each change. What it became is in the change after it, or in the file now. */
function Changes({ of }: { of: Customer }) {
  return (
    <Part title="ประวัติการแก้">
      <ul className="flex flex-col gap-3">
        {of.changes.map((was, index) => {
          const next = of.changes[index - 1] ?? of
          return (
            <li key={of.changes.length - index} className="wrap-anywhere">
              <p className="text-sm text-muted-foreground">{formatDateTime(was.changedAt)} · {was.changedBy ?? UNKNOWN}</p>
              {was.name !== next.name && <p>ชื่อ: “{was.name}” แก้เป็น “{next.name}”</p>}
              {was.phone !== next.phone && <p>เบอร์: {was.phone ?? UNKNOWN} แก้เป็น {next.phone ?? UNKNOWN}</p>}
            </li>
          )
        })}
      </ul>
      {of.hasOlderChanges && <p className="text-sm text-muted-foreground">แสดง {of.changes.length} ครั้งล่าสุด ยังมีเก่ากว่านี้</p>}
    </Part>
  )
}
