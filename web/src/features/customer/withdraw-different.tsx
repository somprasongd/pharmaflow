import { useQuery } from '@tanstack/react-query'
import { useState, type ReactNode, type RefObject } from 'react'
import type { DifferentAnswer } from '@/api/api.gen.schemas'
import { getListCustomerDifferencesQueryKey, listCustomerDifferences, withdrawDifferentCustomers } from '@/api/customer'
import { useGone, useTooSoon } from '@/ui/after-press'
import { inTime, loaded, problemOf, resultOf } from '@/ui/answers'
import { Button } from '@/ui/button'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { formatDateTime } from '@/ui/dates'
import { Notice } from '@/ui/notice'
import { Part } from '@/ui/part'
import { UNKNOWN } from '@/ui/unknown'
import { useFocusKept } from '@/ui/use-focus-kept'
import { barring } from './find-customers'
import { bringUp, HowByKeys, MeantPress } from './meant-press'

// Somebody said that two files are of two people, and that was wrong (test/scenarios/CUS-03.md, from S80 on).

/** What came of a press. */
export type Said = { kind: 'done' | 'warn' | 'unknown'; title: string; text: string }
export const phoneOf = ({ phoneEnd }: { phoneEnd: string | null }) => (phoneEnd ? `เบอร์ลงท้าย ${phoneEnd}` : `เบอร์${UNKNOWN}`)
const unknown = 'ไม่ทราบว่าถอนคำตอบแล้วหรือยัง'

type WithdrawProps = { answers: number[]; /** Of whom they are. */ children: ReactNode; /** Where somebody sees what holds now. */ where: string; focusAfter?: () => HTMLElement | null; /** Nothing: it was never sent. */ onDone: (said?: Said) => void; onBarred: () => void; /** They may not do this any more. */ onRefused: () => void }

/** Says first whom it is about. It takes back only these answers, and never one that somebody gave since. */
export function Withdraw({ answers, children, where, focusAfter, onDone, onBarred, onRefused }: WithdrawProps) {
  const [isUnsure, setIsUnsure] = useState(false)
  const [why, setWhy] = useState<string>()
  const isGone = useGone()
  const isTooSoon = useTooSoon(true)
  const name = isUnsure ? 'กดถอนอีกครั้ง' : 'ถอนคำตอบ'
  const look = `ดูค่าตอนนี้ใน${where}`

  async function withdraw() {
    if (isTooSoon()) return
    setWhy(undefined)
    const answer = await withdrawDifferentCustomers({ answers }, { signal: inTime() }).catch(() => undefined)
    if (isGone.current) return // what comes next would be for who is there now
    const { isUnsure: isLost, problem } = resultOf(answer)
    if (answer?.status === 200) {
      const n = answer.data.withdrawn
      if (n === answers.length) return onDone({ kind: 'done', title: 'ถอนคำตอบแล้ว', text: 'ถ้ายังใช้เบอร์หรือชื่อเดียวกัน โปรแกรมจะถามอีกครั้งในรายการแฟ้มที่อาจเป็นคนเดียวกัน' })
      // The press before may have done it.
      if (isUnsure) return onDone({ kind: 'warn', title: 'คำตอบที่ขอถอนไม่ใช้แล้ว', text: `อาจถอนไปตั้งแต่ที่กดครั้งแรก หรือมีคนเปลี่ยนไปก่อน ${look}` })
      return onDone({ kind: 'warn', title: 'มีคนเปลี่ยนคำตอบหรือแก้แฟ้มไปก่อน', text: `${n ? `ครั้งนี้ถอนได้ ${n} จาก ${answers.length} คู่` : 'ครั้งนี้จึงไม่ได้ถอนคำตอบใด'} ${look}` })
    }
    if (isLost) return setIsUnsure(true)
    if (answer?.status === 403) return problem.code === 'pharmacist_only' ? onRefused() : onBarred()
    // What is refused now says nothing of the one before.
    if (isUnsure) return onDone({ kind: 'unknown', title: unknown, text: `เซิร์ฟเวอร์ไม่รับที่กดครั้งหลัง ${look}` })
    if (problem.code === 'answer_not_found') return onDone({ kind: 'warn', title: 'ไม่พบคำตอบที่จะถอน', text: `ครั้งนี้จึงไม่ได้ถอนคำตอบใด ${look}` })
    setWhy(problem.message)
  }
  return (
    <MeantPress isTooSoon={isTooSoon}><ConfirmDialog startAtTop title="ถอนคำตอบว่าเป็นคนละคน" description="ถอนแล้วโปรแกรมจะถามเรื่องแฟ้มเหล่านี้อีก ยังไม่รวมแฟ้มใด ประวัติว่าใครตอบและใครถอนยังอยู่" confirm={name} cancel={isUnsure ? 'ปิด' : 'ไม่ถอน'} onConfirm={withdraw} onCancel={() => onDone(isUnsure ? { kind: 'unknown', title: unknown, text: look } : undefined)} {...(focusAfter && { focusAfter })}>
      {children}
      {/* Seen also when the names take all of a small screen. */}
      {isUnsure && <div ref={bringUp}><Notice kind="unknown" title={unknown}>กดอีกครั้งได้ ไม่ถอนคำตอบที่มีคนตอบใหม่ หรือปิดแล้ว{look}</Notice></div>}
      {why && <div ref={bringUp}><Notice kind="block" title="ยังไม่ได้ถอน">{why}</Notice></div>}
      <HowByKeys name={name} />
    </ConfirmDialog></MeantPress>
  )
}

type DifferentHereProps = { /** The main file. */ of: string; isBusy: boolean; /** Gets the focus when a button goes. */ status: RefObject<HTMLElement | null>; onWithdraw: (one: DifferentAnswer) => void; onBarred: () => void; onRefused: () => void }

/** Of which files somebody said that they are of other people than this one. Only for who may withdraw that. */
export function DifferentHere({ of, isBusy, status, onWithdraw, onBarred, onRefused }: DifferentHereProps) {
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: getListCustomerDifferencesQueryKey(of),
    queryFn: ({ signal }) => loaded(listCustomerDifferences(of, { signal: AbortSignal.any([signal, inTime()]) })).catch(barring(onBarred)).catch((why: Error) => { if (problemOf(why).code === 'pharmacist_only') onRefused(); throw why }),
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    gcTime: 0, // names stay no longer than they are looked at
  })
  const keepFocus = useFocusKept(status)
  const all = data?.answers ?? []
  if (!error && !all.length) return null
  return (
    <Part title={all.length ? `ตอบแล้วว่าเป็นคนละคนกับแฟ้มนี้ ${data?.isMore ? 'มากกว่า ' : ''}${all.length} แฟ้ม` : 'แฟ้มที่ตอบแล้วว่าเป็นคนละคน'}>
      {error && <Notice kind={data ? 'warn' : 'unknown'} title={error.message} actions={<Button variant="outline" busy={isFetching} onClick={() => { keepFocus(); void refetch() }}>โหลดคำตอบใหม่</Button>}>{data ? 'คำตอบที่เห็นอาจเป็นค่าเก่า' : 'จึงไม่ทราบว่าเคยตอบว่าเป็นคนละคนกับแฟ้มใดหรือไม่'}</Notice>}
      <ul className="flex flex-col gap-3 empty:hidden">
        {all.map((one) => (
          <li key={one.id} className="flex flex-col gap-1 rounded-md border border-border px-3 py-2.5 wrap-anywhere">
            <p className="font-semibold">{one.name}</p>
            <p>{phoneOf(one)} · ตอบเมื่อ {formatDateTime(one.saidAt)} โดย {one.saidBy ?? UNKNOWN}</p>
            {one.isBeforeMerge && <p className="text-sm text-muted-foreground">ตอบไว้ก่อนมีแฟ้มอื่นรวมเข้ามาในแฟ้มนี้หรือแฟ้มนั้น คนที่ตอบจึงยังไม่เห็นแฟ้มที่รวมเข้ามา</p>}
            <div><Button variant="outline" size="sm" busy={isBusy || isFetching} aria-label={`ถอนคำตอบกับ ${one.name} ${phoneOf(one)}`} onClick={() => { keepFocus(); onWithdraw(one) }}>ถอนคำตอบ</Button></div>
          </li>
        ))}
      </ul>
      {data?.isMore && <p className="text-sm text-muted-foreground">แสดง {all.length} คำตอบล่าสุด ยังมีเก่ากว่านี้</p>}
    </Part>
  )
}
