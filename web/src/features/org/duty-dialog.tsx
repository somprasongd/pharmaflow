import { useEffect, useRef, useState, type RefObject } from 'react'
import type { PharmacistPost, PharmacistPostInput, PharmacistPosts, PharmacistPostType } from '@/api/api.gen.schemas'
import { addPharmacistPost, cancelPharmacistPost, changePharmacistPost } from '@/api/org'
import { thaiDay } from '@/local/clock'
import { inTime, plainText, resultOf } from '@/ui/answers'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { formatDate, formatDateTime, isDay, wrongYear } from '@/ui/dates'
import { DateField, SelectField, TextField } from '@/ui/form-fields'
import { Notice } from '@/ui/notice'
import { UNKNOWN } from '@/ui/unknown'
import { Failed, useGone } from './pay-settings'
import { failureOf, type Failure } from './shop-form'

export const postNames: Record<PharmacistPostType, string> = { in_charge: 'ผู้มีหน้าที่ปฏิบัติการ', substitute: 'ผู้แทน' }
/** Those that count today. The server gives none to a device of who is not in pharmacists any more, whatever the state. */
export const workingIn = ({ posts, pharmacists }: PharmacistPosts) => posts.filter(({ state, post }) => state === 'now' && pharmacists.some(({ id }) => id === post.staffId))

const names = ['staffId', 'replacesStaffId', 'startsOn', 'endsOn', 'notifiedOn', 'noticeRef'] as const
const isSame = (a: PharmacistPostInput, b: PharmacistPostInput) => a.type === b.type && names.every((name) => a[name] === b[name])
const dayHint = (day: string, without: string) => wrongYear(day) ?? (isDay(day) ? `คือ ${formatDate(day)}` : without)
const choices = (from: Map<number, string>, none: string): [string, string][] => [['', none], ...[...from].map(([id, name]): [string, string] => [`${id}`, name])]
const mayStayEmpty = `เว้นได้ถ้า${UNKNOWN} ใส่ภายหลังได้`
/** Not one that was changed or cancelled since. */
const counts = ({ state }: PharmacistPost) => state !== 'replaced' && state !== 'cancelled'

/** What took the place of one like its, or cancelled it, last. */
const endOf = ({ posts }: PharmacistPosts, its: PharmacistPostInput) => posts.filter(({ replacesId }) => posts.some(({ id, post }) => id === replacesId && isSame(post, its))).toSorted((a, b) => b.id - a.id)[0]

/** What it is opened for: to add one, or to change or cancel the one that was there. */
export type Duty = { type: PharmacistPostType; was?: PharmacistPost; isCancel?: boolean }
type DutyDialogProps = Duty & {
  known: PharmacistPosts
  /** The last one that nobody knows the result of. The page has it: this dialog may be closed and opened again before anybody does. */
  unsureRef: RefObject<PharmacistPostInput | undefined>
  /** Undefined when that did not work. */
  onReload: () => Promise<PharmacistPosts | undefined>
  onDone: (what: string) => void
  onCancel: () => void
  focusAfter: () => HTMLElement | null
}

/** The server knows every rule, and says what is wrong with which field. */
export function DutyDialog({ type, was, isCancel = false, known, unsureRef, onReload, onDone, onCancel, focusAfter }: DutyDialogProps) {
  const stands = type === 'substitute'
  const [typed, setTyped] = useState(() => {
    if (was) {
      const { staffId, replacesStaffId, startsOn, endsOn, notifiedOn, noticeRef } = was.post
      return { staffId: `${staffId}`, replacesStaffId: `${replacesStaffId ?? ''}`, startsOn, endsOn: endsOn ?? '', notifiedOn: notifiedOn ?? '', noticeRef: noticeRef ?? '', reason: '' }
    }
    const inCharge = new Set(workingIn(known).filter(({ post }) => post.type === 'in_charge').map(({ post }) => post.staffId))
    const only = (ids: number[]) => (ids.length === 1 ? `${ids[0]}` : '')
    return { staffId: stands ? '' : only(known.pharmacists.map(({ id }) => id)), replacesStaffId: stands ? only([...inCharge]) : '', startsOn: stands ? '' : thaiDay(Date.now()), endsOn: '', notifiedOn: '', noticeRef: '', reason: '' }
  })
  const [today, setToday] = useState(() => thaiDay(Date.now()))
  const [failure, setFailure] = useState<Failure>()
  const isGone = useGone()
  /** Whether nobody knows the result of a change from here: the next answer may be that it was changed already. */
  const isMaybeMine = useRef(false)
  /** The end of one like these, which was told here. Only who knows of it may save the same one again. */
  const told = useRef<{ its: PharmacistPostInput; seen: number }>(undefined)
  const body = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!failure) return
    const wrong = body.current?.querySelector<HTMLElement>('[aria-invalid=true]')
    if (wrong) wrong.focus()
    else body.current?.lastElementChild?.scrollIntoView({ block: 'nearest' }) // the form is longer than the screen
  }, [failure])

  const people = new Map(known.pharmacists.map(({ id, name }) => [id, name]))
  /** Also who left since: somebody may still stand in for them. */
  const everybody = new Map([...known.posts.flatMap(({ post, staff, replacesStaff }): [number, string][] => [[post.staffId, staff], ...(post.replacesStaffId && replacesStaff ? [[post.replacesStaffId, replacesStaff] as [number, string]] : [])]), ...people])
  // Who left stays in their own post, so that it can get an end.
  const staff = was ? new Map([[was.post.staffId, was.staff], ...people]) : people
  const confirm = isCancel ? 'ยกเลิกรายการ' : was ? 'บันทึกที่แก้' : `บันทึก${stands ? 'ผู้แทน' : 'ผู้มีหน้าที่'}`
  const stillHolds = !isCancel && people.has(Number(typed.staffId)) && typed.startsOn <= today && (!isDay(typed.endsOn) || typed.endsOn >= today)
  const working = workingIn(known)
  const leavesNobody = working.length > 0 && working.every(({ id }) => id === was?.id) && !stillHolds
  const own = (name: keyof typeof typed) => ({ value: typed[name], error: failure?.fields[name], onChange: (value: string) => { setToday(thaiDay(Date.now())); setTyped((old) => ({ ...old, [name]: value })) } })
  const fail = (title: string, line: string) => setFailure({ title, lines: [line], fields: {} })
  const failEnded = (end: PharmacistPost, more: string) => fail(`รายการเหมือนกันนี้เคยบันทึกไว้แล้ว และถูก${end.state === 'cancelled' ? 'ยกเลิก' : 'แก้'}ไปแล้ว ครั้งนี้จึงยังไม่ได้บันทึก`,
    `${end.savedBy} ${end.state === 'cancelled' ? 'ยกเลิก' : 'แก้'}เมื่อ ${formatDateTime(end.savedAt)} เหตุผล: ${end.reason ?? UNKNOWN} · ปิดกล่องนี้ถ้าถูกแล้ว กด “${confirm}” อีกครั้ง${more}`)

  async function save() {
    setFailure(undefined)
    const next: PharmacistPostInput = {
      staffId: Number(typed.staffId), type, replacesStaffId: Number(typed.replacesStaffId) || null,
      startsOn: typed.startsOn, endsOn: typed.endsOn || null, notifiedOn: typed.notifiedOn || null, noticeRef: plainText(typed.noticeRef) || null,
    }
    const reason = plainText(typed.reason)
    if (was && !isCancel && isSame(was.post, next)) return fail('ยังไม่ได้แก้อะไร', 'แก้ช่องที่ต้องการก่อน หรือปิดกล่องนี้')
    const last = unsureRef.current
    // The server takes the same one once. Another one would be a second one. What was there is changed or cancelled only once.
    if (!was && last && !isSame(last, next)) {
      const list = await onReload()
      if (isGone()) return
      if (!list) return fail('ยังไม่ทราบว่าครั้งก่อนบันทึกแล้วหรือยัง จึงยังไม่ได้ส่งที่กรอกตอนนี้', 'โหลดรายการมาดูไม่ได้ ที่กรอกไว้ยังอยู่ ลองอีกครั้งเมื่อต่อเซิร์ฟเวอร์ได้')
      unsureRef.current = undefined
      const found = list.posts.find((each) => counts(each) && isSame(each.post, last))
      if (found) return fail('ครั้งก่อนบันทึกไว้แล้ว ที่กรอกตอนนี้ยังไม่ได้บันทึก', `ครั้งก่อนคือ ${found.staff} เป็น${postNames[last.type]} ตั้งแต่ ${formatDate(last.startsOn)} ปิดกล่องนี้ถ้าถูกแล้ว กด “${confirm}” อีกครั้งจะเพิ่มอีกรายการตามที่กรอกไว้ตอนนี้`)
      const end = endOf(list, last)
      if (end) return failEnded(end, 'จะเพิ่มตามที่กรอกไว้ตอนนี้')
    }
    const seen = told.current && isSame(told.current.its, next) ? told.current.seen : undefined
    const { isDone, isUnsure, problem } = resultOf(await (!was ? addPharmacistPost(next, { seen }, { signal: inTime() }) : isCancel ? cancelPharmacistPost(was.id, { reason }, { signal: inTime() }) : changePharmacistPost(was.id, { reason, details: next }, { signal: inTime() })).catch(() => undefined))
    if (isGone()) return
    const list = await onReload()
    const isThere = (each: PharmacistPost) => isSame(each.post, next) && (was ? each.replacesId === was.id && each.reason === reason && each.state !== 'replaced' && (each.state === 'cancelled') === isCancel : counts(each))
    if (isDone || (isUnsure && list?.posts.some(isThere))) {
      if (!was) unsureRef.current = undefined
      return onDone(`${isCancel ? 'ยกเลิกแล้ว' : was ? 'แก้แล้ว' : 'บันทึกแล้ว'}: ${staff.get(next.staffId)} เป็น${postNames[type]} ตั้งแต่ ${formatDate(next.startsOn)}`)
    }
    if (!was && problem?.code === 'ended') {
      unsureRef.current = undefined
      const end = list && endOf(list, next)
      if (end) {
        told.current = { its: next, seen: end.id }
        return failEnded(end, 'ถ้าตั้งใจให้นับอีก')
      }
    }
    if (isUnsure && !was) unsureRef.current = next
    const its = failureOf([...names, 'reason'], isUnsure ? undefined : problem, isMaybeMine.current)
    setFailure(its.isOld ? { ...its, lines: ['ปิดกล่องนี้แล้วดูรายการล่าสุดก่อน ถ้ายังต้องแก้ ให้เริ่มจากรายการนั้น'] } : its)
    isMaybeMine.current ||= isUnsure
  }

  return (
    <ConfirmDialog title={isCancel ? 'ยกเลิกรายการ' : `${was ? 'แก้' : 'บันทึก'}${postNames[type]}`} confirm={confirm} cancel={isCancel ? 'ไม่ยกเลิก' : 'ไม่บันทึก'} onConfirm={save} onCancel={onCancel} focusAfter={focusAfter}
      description={isCancel && was ? `${was.staff} เป็น${postNames[type]} ตั้งแต่ ${formatDate(was.post.startsOn)} จะไม่นับอีก แต่ยังเปิดดูได้` : was ? 'รายการใหม่จะนับแทน ของเดิมยังเปิดดูได้' : 'เพิ่มเป็นรายการใหม่ รายการเดิมไม่เปลี่ยน'}>
      <div ref={body} className="flex flex-col gap-4">
        {!isCancel && (
          <>
            <SelectField label={stands ? 'ผู้แทน' : 'เภสัชกร'} hint="เภสัชกรของสาขานี้ที่ทำงานอยู่และมีเลขใบประกอบ" options={choices(staff, 'เลือกเภสัชกร')} {...own('staffId')} onChange={(staffId) => setTyped((old) => ({ ...old, staffId, replacesStaffId: old.replacesStaffId === staffId ? '' : old.replacesStaffId }))} />
            {stands && <SelectField label="แทนใคร" options={choices(everybody, 'เลือกคนที่ถูกแทน').filter(([id]) => !id || id !== typed.staffId)} {...own('replacesStaffId')} />}
            <DateField label="วันเริ่ม" hint={dayHint(typed.startsOn, 'ต้องใส่ ย้อนหลังได้')} {...own('startsOn')} />
            <DateField label="วันสิ้นสุด" hint={dayHint(typed.endsOn, stands ? 'ต้องใส่ เป็นวันสุดท้ายที่แทน' : mayStayEmpty)} {...own('endsOn')} />
            <DateField label="วันที่แจ้ง" hint={dayHint(typed.notifiedOn, stands ? 'ต้องใส่ เป็นวันที่แจ้งหน่วยงาน' : mayStayEmpty)} {...own('notifiedOn')} />
            <TextField label="เลขอ้างการแจ้ง" autoComplete="off" hint={mayStayEmpty} {...own('noticeRef')} />
          </>
        )}
        {/* Above the reason, which has to be filled in, so that nobody confirms without passing it. */}
        {leavesNobody && <Notice kind="warn" title={`${isCancel ? 'ยกเลิก' : 'แก้แบบนี้'}แล้ววันนี้จะไม่มีเภสัชกรผู้มีหน้าที่ สาขานี้จะขายยาอันตรายและยาควบคุมพิเศษไม่ได้`} />}
        {was && <TextField label={isCancel ? 'เหตุผลที่ยกเลิก' : 'เหตุผลที่แก้'} autoComplete="off" hint="ต้องใส่ สั้น ๆ · เก็บไว้ตลอด ห้ามใส่ข้อมูลสุขภาพ" {...own('reason')} />}
        <Failed failure={failure} />
      </div>
    </ConfirmDialog>
  )
}
