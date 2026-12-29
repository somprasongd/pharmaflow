import { useEffect, useRef, useState, type RefObject } from 'react'
import type { PharmacistPostInput, PharmacistPosts, PharmacistPostType } from '@/api/api.gen.schemas'
import { addPharmacistPost } from '@/api/org'
import { thaiDay } from '@/local/clock'
import { inTime, plainText, resultOf } from '@/ui/answers'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { formatDate, isDay, wrongYear } from '@/ui/dates'
import { DateField, SelectField, TextField } from '@/ui/form-fields'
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
const mayStayEmpty = `เว้นได้ถ้า${UNKNOWN} แต่ใส่ภายหลังยังไม่ได้`

type DutyDialogProps = {
  type: PharmacistPostType
  known: PharmacistPosts
  /** The last one that nobody knows the result of. The page has it: this dialog may be closed and opened again before anybody does. */
  unsureRef: RefObject<PharmacistPostInput | undefined>
  /** Undefined when that did not work. */
  onReload: () => Promise<PharmacistPosts | undefined>
  onDone: (what: string) => void
  onCancel: () => void
  focusAfter: () => HTMLElement | null
}

/** Adds one. The server knows every rule, and says what is wrong with which field. */
export function DutyDialog({ type, known, unsureRef, onReload, onDone, onCancel, focusAfter }: DutyDialogProps) {
  const stands = type === 'substitute'
  const [typed, setTyped] = useState(() => {
    const inCharge = new Set(workingIn(known).filter(({ post }) => post.type === 'in_charge').map(({ post }) => post.staffId))
    const only = (ids: number[]) => (ids.length === 1 ? `${ids[0]}` : '')
    return { staffId: stands ? '' : only(known.pharmacists.map(({ id }) => id)), replacesStaffId: stands ? only([...inCharge]) : '', startsOn: stands ? '' : thaiDay(Date.now()), endsOn: '', notifiedOn: '', noticeRef: '' }
  })
  const [failure, setFailure] = useState<Failure>()
  const isGone = useGone()
  const body = useRef<HTMLDivElement>(null)
  useEffect(() => { if (failure) body.current?.querySelector<HTMLElement>('[aria-invalid=true]')?.focus() }, [failure])

  const people = new Map(known.pharmacists.map(({ id, name }) => [id, name]))
  /** Also who left since: somebody may still stand in for them. */
  const everybody = new Map([...known.posts.flatMap(({ post, staff, replacesStaff }): [number, string][] => [[post.staffId, staff], ...(post.replacesStaffId && replacesStaff ? [[post.replacesStaffId, replacesStaff] as [number, string]] : [])]), ...people])
  const confirm = `บันทึก${stands ? 'ผู้แทน' : 'ผู้มีหน้าที่'}`
  const own = (name: (typeof names)[number]) => ({ value: typed[name], error: failure?.fields[name], onChange: (value: string) => setTyped((old) => ({ ...old, [name]: value })) })
  const fail = (title: string, line: string) => setFailure({ title, lines: [line], fields: {} })

  async function save() {
    setFailure(undefined)
    const next: PharmacistPostInput = {
      staffId: Number(typed.staffId), type, replacesStaffId: Number(typed.replacesStaffId) || null,
      startsOn: typed.startsOn, endsOn: typed.endsOn || null, notifiedOn: typed.notifiedOn || null, noticeRef: plainText(typed.noticeRef) || null,
    }
    const last = unsureRef.current
    // The server takes the same one once. Another one would be a second one, and nobody can take back the first.
    if (last && !isSame(last, next)) {
      const list = await onReload()
      if (isGone()) return
      if (!list) return fail('ยังไม่ทราบว่าครั้งก่อนบันทึกแล้วหรือยัง จึงยังไม่ได้ส่งที่กรอกตอนนี้', 'โหลดรายการมาดูไม่ได้ ที่กรอกไว้ยังอยู่ ลองอีกครั้งเมื่อต่อเซิร์ฟเวอร์ได้')
      unsureRef.current = undefined
      const found = list.posts.find(({ post }) => isSame(post, last))
      if (found) return fail('ครั้งก่อนบันทึกไว้แล้ว ที่กรอกตอนนี้ยังไม่ได้บันทึก', `ครั้งก่อนคือ ${found.staff} เป็น${postNames[last.type]} ตั้งแต่ ${formatDate(last.startsOn)} ปิดกล่องนี้ถ้าถูกแล้ว กด “${confirm}” อีกครั้งจะเพิ่มอีกรายการตามที่กรอกไว้ตอนนี้`)
    }
    const { isDone, isUnsure, problem } = resultOf(await addPharmacistPost(next, { signal: inTime() }).catch(() => undefined))
    if (isGone()) return
    const list = await onReload()
    if (isDone || (isUnsure && list?.posts.some(({ post }) => isSame(post, next)))) {
      unsureRef.current = undefined
      return onDone(`บันทึกแล้ว: ${people.get(next.staffId)} เป็น${postNames[type]} ตั้งแต่ ${formatDate(next.startsOn)}`)
    }
    if (isUnsure) unsureRef.current = next
    setFailure(failureOf([...names], isUnsure ? undefined : problem))
  }

  return (
    <ConfirmDialog title={`บันทึก${postNames[type]}`} description="เพิ่มเป็นรายการใหม่ รายการเดิมไม่เปลี่ยน · บันทึกแล้วยังแก้หรือยกเลิกไม่ได้ ดูให้ถูกก่อนกด" confirm={confirm} cancel="ไม่บันทึก" onConfirm={save} onCancel={onCancel} focusAfter={focusAfter}>
      <div ref={body} className="flex flex-col gap-4">
        <SelectField label={stands ? 'ผู้แทน' : 'เภสัชกร'} hint="เภสัชกรของสาขานี้ที่ทำงานอยู่และมีเลขใบประกอบ" options={choices(people, 'เลือกเภสัชกร')} {...own('staffId')} onChange={(staffId) => setTyped((old) => ({ ...old, staffId, replacesStaffId: old.replacesStaffId === staffId ? '' : old.replacesStaffId }))} />
        {stands && <SelectField label="แทนใคร" options={choices(everybody, 'เลือกคนที่ถูกแทน').filter(([id]) => !id || id !== typed.staffId)} {...own('replacesStaffId')} />}
        <DateField label="วันเริ่ม" hint={dayHint(typed.startsOn, 'ต้องใส่ ย้อนหลังได้')} {...own('startsOn')} />
        <DateField label="วันสิ้นสุด" hint={dayHint(typed.endsOn, stands ? 'ต้องใส่ เป็นวันสุดท้ายที่แทน' : mayStayEmpty)} {...own('endsOn')} />
        <DateField label="วันที่แจ้ง" hint={dayHint(typed.notifiedOn, stands ? 'ต้องใส่ เป็นวันที่แจ้งหน่วยงาน' : mayStayEmpty)} {...own('notifiedOn')} />
        <TextField label="เลขอ้างการแจ้ง" autoComplete="off" hint={mayStayEmpty} {...own('noticeRef')} />
        <Failed failure={failure} />
      </div>
    </ConfirmDialog>
  )
}
