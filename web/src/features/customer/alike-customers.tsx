import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import type { AlikeCustomer, AlikeGroup } from '@/api/api.gen.schemas'
import { getListAlikeCustomersQueryKey, listAlikeCustomers, sayCustomersDiffer } from '@/api/customer'
import { getListPendingQueryKey } from '@/api/report'
import { useGone, useTooSoon } from '@/ui/after-press'
import { inTime, loaded, problemOf, resultOf } from '@/ui/answers'
import { Button } from '@/ui/button'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { useScanGuard } from '@/ui/dialog'
import { Empty } from '@/ui/empty'
import { CheckboxField } from '@/ui/form-fields'
import { Notice } from '@/ui/notice'
import { UNKNOWN } from '@/ui/unknown'
import { useFocusKept } from '@/ui/use-focus-kept'
import { CustomerDialog } from './customer-dialog'
import { barring } from './find-customers'
import { bringUp, HowByKeys, MeantPress } from './meant-press'
import { OnlyTheSame } from './merge-customer'
import { phoneOf, Withdraw, type Said } from './withdraw-different'

// Files that may be of one customer (test/scenarios/CUS-03.md, from S61 on). Two tills add the same person twice, and a mother and her child share a phone: only somebody who knows them can say which it is.

/** no: its number in the group, as several files may have one name. */
type Numbered = AlikeCustomer & { no: number }
/** What one press added, to withdraw just that. */
type Added = { answers: number[]; all: Numbered[] }

const whoIs = (one: AlikeCustomer) => `“${one.name}” ${phoneOf(one)}${one.foundAs ? ` (มีแฟ้ม “${one.foundAs}” รวมอยู่)` : ''}`
/** Another one once a file in it is not as it was: then nothing that was chosen stays. */
const idOf = ({ by, phoneEnd, customers }: AlikeGroup) => JSON.stringify([by, phoneEnd, customers.map(({ key, version, foundAs }) => [key, version, foundAs]).toSorted()])

/** For who may not do this any more, and may have sent something just before. */
export const mayBeSaved = 'ถ้าเพิ่งกดตอบ ถอนคำตอบ หรือรวมไป ไม่ทราบว่าบันทึกแล้วหรือยัง ให้เภสัชกรดูในรายการหรือที่แฟ้มลูกค้า'

/** Only for who may see customers and is a pharmacist. onBarred: they may not see customers any more. */
export function AlikeCustomers({ onBarred }: { onBarred: () => void }) {
  const client = useQueryClient()
  const { data, error, isFetching, isFetchNextPageError, hasNextPage, fetchNextPage, refetch } = useInfiniteQuery({
    queryKey: getListAlikeCustomersQueryKey(),
    queryFn: ({ pageParam, signal }) => loaded(listAlikeCustomers(pageParam ? { after: pageParam } : {}, { signal: AbortSignal.any([signal, inTime()]) })).catch(barring(onBarred)),
    initialPageParam: 0,
    getNextPageParam: (last) => last.next,
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false, // what somebody looks at would change under the finger
    gcTime: 0, // names stay no longer than they are looked at
  })
  const [answering, setAnswering] = useState<Numbered[]>()
  const [merging, setMerging] = useState<[AlikeCustomer, AlikeCustomer]>()
  const [told, setTold] = useState<Said & { added?: Added | undefined }>()
  const [withdrawing, setWithdrawing] = useState<Added>()
  const [isRefused, setIsRefused] = useState(false)
  /** How many answers there were. With the next one nothing that was chosen for the last stays. */
  const [round, setRound] = useState(0)
  const place = useRef<HTMLDivElement>(null)
  const opener = useRef<Element>(null)
  const keepFocus = useFocusKept(place)
  const guard = useScanGuard()
  if (isRefused || problemOf(error).code === 'pharmacist_only') return <Notice kind="block" title="คุณดูหรือตอบรายการนี้ไม่ได้แล้ว">รายการนี้สำหรับเภสัชกรที่มีเลขใบประกอบ ให้เภสัชกรมาทำต่อ · {mayBeSaved}</Notice>

  const groups = data?.pages.flatMap((page) => page.groups)
  const ids = groups?.map(idOf) ?? []
  const begin = () => { keepFocus(); opener.current = document.activeElement; setTold(undefined) }
  /** From the first page on, as an answer may move the groups. */
  const look = () => { void client.invalidateQueries({ queryKey: getListPendingQueryKey() }); void refetch() }
  const focusAfter = () => (opener.current instanceof HTMLElement && opener.current.isConnected ? opener.current : place.current)
  function answered(its?: Said, added?: Added) {
    setAnswering(undefined)
    setWithdrawing(undefined)
    if (!its) return
    opener.current = null // it may go with the group
    setRound(round + 1)
    setTold({ ...its, added })
    look()
  }
  return (
    <>
      <p className="text-md">แฟ้มที่ใช้เบอร์หรือชื่อเดียวกัน อาจเป็นคนเดียวกันที่เพิ่มซ้ำ หรือคนละคน เช่น แม่กับลูกที่ใช้เบอร์เดียวกัน โปรแกรมไม่รวมให้เอง</p>
      <OnlyTheSame />
      <div ref={place} role="status" tabIndex={-1} className="flex flex-col gap-2 rounded-md">
        {told && (told.kind === 'done' ? <p className="wrap-anywhere"><span className="font-semibold">{told.title}</span> {told.text}</p> : <Notice quiet kind={told.kind} title={told.title}>{told.text}</Notice>)}
        <p className="text-sm text-muted-foreground empty:absolute">{isFetching ? (data ? 'กำลังโหลดค่าตอนนี้…' : 'กำลังโหลด…') : groups && !error && `แสดง ${groups.length} กลุ่ม ${hasNextPage ? 'ยังมีอีก' : 'ครบแล้ว'}`}</p>
      </div>
      {/* Not in there: a dialog that closes would give the focus to the button, and not to what came of the press. */}
      {told?.added && <div {...guard}><Button variant="outline" size="sm" onClick={() => { keepFocus(); opener.current = document.activeElement; setWithdrawing(told.added) }}>ถอนคำตอบครั้งนี้</Button></div>}
      {error && (
        <Notice kind={groups ? 'warn' : 'unknown'} title={error.message} actions={<Button variant="outline" busy={isFetching} onClick={() => { keepFocus(); void (isFetchNextPageError ? fetchNextPage() : refetch()) }}>ลองใหม่</Button>}>
          {isFetchNextPageError ? 'ยังมีกลุ่มอีก แต่โหลดต่อไม่ได้' : groups ? 'ที่เห็นอาจเป็นค่าเก่า' : 'จึงไม่ทราบว่ามีแฟ้มที่อาจเป็นคนเดียวกันหรือไม่'}
        </Notice>
      )}
      {groups?.length === 0 && !error && !isFetching && <Empty>ไม่มีแฟ้มที่รอดูว่าเป็นคนเดียวกันหรือไม่</Empty>}
      {/* Two groups may look the same, and React would leave one on the screen for ever. */}
      {groups?.map((group, i) => <Group key={[round, ids.slice(0, i).filter((id) => id === ids[i]).length, ids[i]].join(' ')} group={group} isBusy={isFetching} onDiffer={(all) => { begin(); setAnswering(all) }} onCompare={(...two) => { begin(); setMerging(two) }} />)}
      {hasNextPage && !error && <div><Button variant="outline" busy={isFetching} onClick={() => { keepFocus(); void fetchNextPage() }}>ดูเพิ่ม</Button></div>}
      {answering && <Differ all={answering} focusAfter={focusAfter} onDone={answered} onBarred={onBarred} onRefused={() => setIsRefused(true)} />}
      {withdrawing && <Withdraw answers={withdrawing.answers} where="รายการ" focusAfter={focusAfter} onDone={answered} onBarred={onBarred} onRefused={() => setIsRefused(true)}><WhoTheyAre {...withdrawing} /></Withdraw>}
      {merging && <CustomerDialog id={merging[0].key} name={merging[0].name} mergeWith={merging[1]} isNew={false} mayMerge onRefused={() => setIsRefused(true)} focusAfter={focusAfter} onChanged={look} onBarred={onBarred} onClose={() => setMerging(undefined)} />}
    </>
  )
}

type GroupProps = { group: AlikeGroup; isBusy: boolean; onDiffer: (all: Numbered[]) => void; onCompare: (one: AlikeCustomer, other: AlikeCustomer) => void }

function Group({ group: { by, phoneEnd, customers, isMore }, isBusy, onDiffer, onCompare }: GroupProps) {
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set())
  const all = customers.map((each, i) => ({ ...each, no: i + 1 }))
  const its = chosen.size ? all.filter(({ key }) => chosen.has(key)) : all
  const [one, other] = its
  const title = `${by === 'phone' ? `เบอร์เดียวกัน ลงท้าย ${phoneEnd ?? UNKNOWN}` : 'ชื่อเดียวกัน'} · ${isMore ? 'มากกว่า ' : ''}${customers.length} แฟ้ม`
  return (
    <section aria-label={title} {...useScanGuard()} className="flex max-w-4xl flex-col gap-3 rounded-lg border border-border bg-card px-4 py-3 text-card-foreground">
      <h2 className="text-lg font-semibold">{title}</h2>
      {isMore && <p className="text-sm text-muted-foreground">แสดง {customers.length} แฟ้มแรก ยังมีอีก ตอบหรือรวมชุดนี้แล้วแฟ้มที่เหลือจะขึ้น</p>}
      <ul className="flex flex-col gap-1">
        {all.map((each) => (
          <li key={each.key} className="wrap-anywhere">
            <CheckboxField label={`${each.no}. ${each.name} · ${phoneOf(each)}`} checked={chosen.has(each.key)} onChange={(is) => setChosen((old) => new Set(is ? [...old, each.key] : [...old].filter((key) => key !== each.key)))}
              hint={[each.foundAs && `พบจากแฟ้ม “${each.foundAs}” ที่รวมอยู่กับแฟ้มนี้`, each.differentFrom.length > 0 && `ตอบแล้วว่าคนละคนกับแฟ้มที่ ${all.filter(({ key }) => each.differentFrom.includes(key)).map(({ no }) => no).join(', ')}`].filter(Boolean).join(' · ') || undefined} />
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" busy={isBusy} disabledReason={its.length < 2 ? 'เลือกอย่างน้อย 2 แฟ้ม' : undefined} onClick={() => onDiffer(its)}>{chosen.size ? `${its.length} แฟ้มที่เลือกเป็นคนละคน` : `ทั้ง ${its.length} แฟ้ม${isMore ? 'ที่แสดง' : ''}เป็นคนละคน`}</Button>
        <Button variant="outline" busy={isBusy} disabledReason={its.length === 2 ? undefined : 'เลือก 2 แฟ้มก่อนเทียบ'} onClick={() => { if (one && other) onCompare(one, other) }}>เทียบสองแฟ้ม</Button>
      </div>
    </section>
  )
}

const lookThere = 'ดูในรายการว่ากลุ่มนั้นยังรอคำตอบอยู่หรือไม่ ถ้ายังอยู่ ตอบอีกครั้งได้ ได้ผลเดียว'
type DifferProps = { all: Numbered[]; focusAfter: () => HTMLElement | null; /** Nothing: it was never sent. */ onDone: (said?: Said, added?: Added) => void; onBarred: () => void; /** They may not do this any more. */ onRefused: () => void }

/** How many of the pairs somebody had answered before. */
const before = ({ answers, all }: Added) => (all.length * (all.length - 1)) / 2 - answers.length
const Names = ({ of, name }: { of: Numbered[]; name: string }) => <ol aria-label={name} className="list-decimal pl-7 wrap-anywhere">{of.map((one) => <li key={one.key} value={one.no}>{whoIs(one)}</li>)}</ol>
const WhoTheyAre = (its: Added) => (
  <>
    <Names name="แฟ้มที่กำลังถอนคำตอบ" of={its.all} />
    {before(its) > 0 && <p>ถอนเฉพาะ {its.answers.length} คู่ที่ครั้งนั้นเพิ่ม อีก {before(its)} คู่มีคำตอบอยู่ก่อนแล้ว จึงยังเป็นคนละคน</p>}
  </>
)

/** Shows first of whom it is. */
function Differ({ all, focusAfter, onDone, onBarred, onRefused }: DifferProps) {
  const [isUnsure, setIsUnsure] = useState(false)
  const [why, setWhy] = useState<string>()
  const isGone = useGone()
  const isTooSoon = useTooSoon(all)
  const name = isUnsure ? 'กดตอบอีกครั้ง' : 'เป็นคนละคนทุกแฟ้ม'

  async function say() {
    if (isTooSoon()) return
    setWhy(undefined)
    const answer = await sayCustomersDiffer({ customers: all.map(({ key, version }) => ({ key, version })) }, { signal: inTime() }).catch(() => undefined)
    if (isGone.current) return // what comes next would be for who is there now
    const { isUnsure: isLost, problem } = resultOf(answer)
    if (answer?.status === 200) {
      const added = { answers: answer.data.answers, all }
      const isNew = added.answers.length > 0
      const how = !isNew ? `${isUnsure ? 'ที่กดครั้งหลังไม่ได้เพิ่มคำตอบ' : 'ครั้งนี้จึงไม่ได้เพิ่มคำตอบ'} ถ้าต้องถอน เปิดแฟ้มที่หน้าลูกค้า` : before(added) > 0 ? `ถอนครั้งนี้ได้เฉพาะ ${added.answers.length} คู่ที่เพิ่ม อีก ${before(added)} คู่มีคำตอบอยู่ก่อนแล้ว` : ''
      return onDone({ kind: 'done', title: isNew || isUnsure ? 'บันทึกคำตอบแล้ว' : 'มีคำตอบอยู่ก่อนแล้ว', text: [`เป็นคนละคน: ${all.map(whoIs).join(' · ')} · ถ้าตอบผิด ยังค้นแล้วรวมได้ที่หน้าลูกค้า`, how].filter(Boolean).join(' · ') }, isNew ? added : undefined)
    }
    if (isLost) return setIsUnsure(true)
    if (answer?.status === 403) return problem.code === 'pharmacist_only' ? onRefused() : onBarred()
    const title = problem.code === 'changed' ? 'มีแฟ้มที่ถูกแก้หรือรวมกับแฟ้มอื่นไปก่อน' : problem.code === 'customer_not_found' && 'ไม่พบแฟ้มใดแฟ้มหนึ่งแล้ว'
    // What is refused now says nothing of the one before.
    if (isUnsure) return onDone({ kind: 'unknown', title: 'ไม่ทราบว่าคำตอบที่กดครั้งแรกบันทึกแล้วหรือยัง', text: `เซิร์ฟเวอร์ไม่รับที่กดครั้งหลัง${title ? ` เพราะ${title}` : ''} ${lookThere}` })
    if (title) return onDone({ kind: 'warn', title, text: 'ครั้งนี้จึงไม่ได้บันทึกคำตอบของแฟ้มใด ดูค่าใหม่ในรายการ แล้วตอบอีกครั้ง' })
    setWhy(problem.message)
  }
  const close = () => onDone(isUnsure ? { kind: 'unknown', title: 'ไม่ทราบว่าบันทึกคำตอบแล้วหรือยัง', text: lookThere } : undefined)
  return (
    <MeantPress isTooSoon={isTooSoon}><ConfirmDialog startAtTop title={`ตอบว่า ${all.length} แฟ้มนี้เป็นคนละคน`} description="แต่ละแฟ้มเป็นคนละคนกับทุกแฟ้มในรายชื่อนี้" confirm={name} cancel={isUnsure ? 'ปิด' : 'ยังไม่ตอบ'} onConfirm={say} onCancel={close} focusAfter={focusAfter}>
      <Names name="แฟ้มที่กำลังตอบ" of={all} />
      <p>ตอบแล้วโปรแกรมไม่ถามคู่เหล่านี้อีกจนกว่าชื่อหรือเบอร์จะเปลี่ยน หรือมีคนถอนคำตอบ ถอนได้ทันทีหลังตอบ หรือภายหลังที่แฟ้มลูกค้า · ไม่แน่ใจให้ถามลูกค้าก่อน</p>
      {/* Seen also when the names take all of a small screen. */}
      {isUnsure && <div ref={bringUp}><Notice kind="unknown" title="ไม่ทราบว่าบันทึกแล้วหรือยัง">กดอีกครั้งได้ ได้ผลเดียว หรือปิดแล้วดูในรายการ</Notice></div>}
      {why && <div ref={bringUp}><Notice kind="block" title="ยังไม่ได้บันทึก">{why}</Notice></div>}
      <HowByKeys name={name} />
    </ConfirmDialog></MeantPress>
  )
}
