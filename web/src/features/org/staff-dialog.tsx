import { useQueryClient } from '@tanstack/react-query'
import { useContext, useEffect, useId, useRef, useState, type ComponentProps, type RefObject } from 'react'
import type { Problem, RightInfo, Staff, StaffInput, StaffRole } from '@/api/api.gen.schemas'
import { addStaff, changeStaff, deactivateStaff, getListStaffQueryKey, reactivateStaff } from '@/api/org'
import { Button } from '@/ui/button'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { formatDate } from '@/ui/dates'
import { FieldError } from '@/ui/field'
import { CheckboxField, TextField } from '@/ui/form-fields'
import { Notice } from '@/ui/notice'
import { Saving } from '@/ui/saving'
import { GiveCode, LiftPause } from './owner-dialog'
import { failureOf, formOf, hasEnded, holds, inputOf, isChanged, ofOnePerson, roleNames, seen, withRight, type Failure, type Form } from './staff-form'

type StaffDialogProps = {
  /** Nobody: add a person. */
  staff?: Staff
  /** Undefined when they could not be loaded. */
  rights?: RightInfo[]
  /** What was done, in words. The list is new by then. */
  onSaved: (what: string) => void
  onCancel: () => void
  /** Shows the person as they are now. False when that did not work. */
  onReload?: () => Promise<boolean>
}

export function StaffDialog({ staff, rights, onSaved, onCancel, onReload }: StaffDialogProps) {
  const queries = useQueryClient()
  const [form, setForm] = useState(() => formOf(staff))
  const [failure, setFailure] = useState<Failure>()
  const [asking, setAsking] = useState(false)
  const [pin, setPin] = useState<'code' | 'lift' | 'lifted'>()
  const body = useRef<HTMLDivElement>(null)
  const lastDays = useRef<LastDays>({})
  useEffect(() => {
    if (!failure) return
    const wrong = body.current?.querySelector<HTMLElement>('[aria-invalid=true], [data-wrong]')
    if (wrong) wrong.focus()
    else body.current?.querySelector('[role=alert]')?.scrollIntoView({ block: 'nearest' })
  }, [failure])

  async function send(request: () => Promise<{ status: number; data: unknown }>, what: string, sent?: StaffInput) {
    setFailure(undefined)
    const failed = await request().then(({ status, data }) => (status < 300 ? undefined : failureOf(status, data as Partial<Problem>, sent)), () => failureOf())
    // Also after a failure: somebody else may have changed the list, or the answer got lost on the way.
    const refreshed = queries.invalidateQueries({ queryKey: getListStaffQueryKey() })
    if (failed) return setFailure(failed)
    await refreshed
    onSaved(what)
  }

  const { now, left } = staff ?? {}
  const name = staff ? seen(staff).name : ''
  const isDirty = !!staff && isChanged(form, staff)
  const notice = failure && (
    <Notice
      kind="block"
      title={failure.title}
      actions={failure.isOld && onReload && <WhenIdle onClick={async () => { if (!(await onReload())) setFailure({ ...failure, title: 'โหลดข้อมูลล่าสุดไม่ได้ ลองอีกครั้ง' }) }}>โหลดข้อมูลล่าสุด</WhenIdle>}
    >
      {failure.lines.map((line) => <p key={line}>{line}</p>)}
      {failure.isOld && isDirty && <p>โหลดแล้วที่แก้ไว้ในกล่องนี้จะหาย จดไว้ก่อนถ้ายังต้องใช้</p>}
    </Notice>
  )

  if (staff && now && asking) {
    const [title, description, act] = now.active
      ? ['ปิดการใช้งาน', 'เข้าใช้ไม่ได้ทุกสาขา บิลและประวัติเดิมยังอยู่ และเปิดใช้งานอีกครั้งได้', deactivateStaff] as const
      : ['เปิดใช้งานอีกครั้ง', 'กลับมาใช้งานได้ทุกสาขา ด้วยบทบาทและสิทธิ์เดิมที่ยังไม่หมดเขต', reactivateStaff] as const
    return (
      <ConfirmDialog key="ask" title={`${title}: ${name}`} description={description} confirm={title} onConfirm={() => send(() => act(staff.id, { version: staff.version }), `${title}แล้ว: ${name}`)} onCancel={() => { setFailure(undefined); setAsking(false) }}>
        <div ref={body}>{notice}</div>
      </ConfirmDialog>
    )
  }

  if (staff && pin === 'code') return <GiveCode person={{ id: staff.id, name }} onClose={() => setPin(undefined)} />
  if (staff && pin === 'lift') return <LiftPause person={{ id: staff.id, name }} onDone={() => setPin('lifted')} onCancel={() => setPin(undefined)} />

  function save() {
    const input = inputOf(form, staff)
    return staff
      ? send(() => changeStaff(staff.id, { version: staff.version, person: input }), `บันทึกแล้ว: ${input.name}`, input)
      : send(() => addStaff(input), `เพิ่มแล้ว: ${input.name}`, input)
  }
  const about = [
    staff?.isYou && 'นี่คือคุณ ลดสิทธิ์หรือปิดการใช้งานของตัวเองไม่ได้',
    now?.isElsewhere && 'ทำงานในอีกสาขาที่คุณไม่ได้เป็นเจ้าของ หรือเป็นได้ไม่นานเท่าเขา จึงแก้ได้เฉพาะบทบาทและสิทธิ์ของสาขานี้',
    left && 'เลิกทำสาขานี้แล้ว ให้กลับมาทำโดยเปลี่ยนหรือลบวันสุดท้าย หรือเลือกบทบาทใหม่',
    'พนักงานตั้ง PIN เองที่จอล็อก ด้วยรหัสที่เจ้าของออกให้',
  ].filter(Boolean).join(' · ')
  return (
    <ConfirmDialog key="form" title={staff ? name : 'เพิ่มพนักงาน'} description={about} confirm={staff ? 'บันทึกพนักงาน' : 'เพิ่มพนักงาน'} cancel="ไม่บันทึก" onConfirm={save} onCancel={onCancel}>
      <div ref={body} className="flex flex-col gap-5">
        {notice}
        <Fields form={form} stored={staff ? seen(staff).changes : []} lastDays={lastDays} onChange={(part) => setForm((old) => ({ ...old, ...part }))} errors={failure?.fields ?? {}} rights={rights} hasLeft={!!left} isElsewhere={!!now?.isElsewhere} />
        {now?.active && (
          <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4">
            <WhenIdle onClick={() => setPin('code')}>ออกรหัสตั้ง PIN</WhenIdle>
            <WhenIdle onClick={() => setPin('lift')}>ปลดพัก PIN</WhenIdle>
            <p className="w-full text-sm text-muted-foreground">ต้องใช้บัญชีของเจ้าของ · ออกรหัสได้เฉพาะเจ้าของทุกสาขาที่เขาทำงาน</p>
            <p role="status" className="w-full text-sm empty:absolute">{pin === 'lifted' && 'ปลดพักแล้ว ใส่ PIN เดิมได้ทันที'}</p>
          </div>
        )}
        {now && !staff?.isYou && (
          <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4">
            <WhenIdle disabledReason={now.isElsewhere ? 'ให้คนที่เป็นเจ้าของทุกสาขาที่เขาทำงานเป็นคนปิด' : isDirty ? 'บันทึกที่แก้ไว้ก่อน' : undefined} onClick={() => { setFailure(undefined); setAsking(true) }}>
              {now.active ? 'ปิดการใช้งาน' : 'เปิดใช้งานอีกครั้ง'}
            </WhenIdle>
          </div>
        )}
      </div>
    </ConfirmDialog>
  )
}

/** Off while the dialog around it saves, and while its own work goes on. */
function WhenIdle({ onClick, ...rest }: Omit<ComponentProps<typeof Button>, 'onClick' | 'busy' | 'variant'> & { onClick: () => void | Promise<void> }) {
  const [busy, setBusy] = useState(false)
  return <Button {...rest} variant="outline" busy={useContext(Saving) || busy} onClick={async () => { setBusy(true); await onClick(); setBusy(false) }} />
}

/** The browser shows the day in its own way, with a year that a Thai reader may take for another one. */
function dayHint(held: StaffRole) {
  if (!held.validUntil) return 'เว้นว่างคือไม่มีกำหนด'
  if (held.validUntil > '2400') return 'ปีในช่องนี้เป็น ค.ศ. เช่น 2027 คือ พ.ศ. 2570'
  return `${hasEnded(held) ? 'หมดเขตแล้ว' : 'ทำได้ถึงสิ้นวัน'} ${formatDate(held.validUntil)}`
}

/** Of the roles that were taken away in this dialog, for when they are given back. */
type LastDays = Partial<Record<StaffRole['role'], StaffRole['validUntil']>>

type FieldsProps = { form: Form; stored: Form['changes']; lastDays: RefObject<LastDays>; onChange: (part: Partial<Form>) => void; errors: Failure['fields']; rights?: RightInfo[]; hasLeft: boolean; isElsewhere: boolean }

function Fields({ form, stored, lastDays, onChange, errors, rights, hasLeft, isElsewhere }: FieldsProps) {
  const [unfolded, setUnfolded] = useState(false)
  const id = useId()
  // Of somebody who left, the server knows whether there is a number and this shop does not.
  const hasNoNumber = !hasLeft && !form.licenseNo.trim()
  const setRole = (role: StaffRole['role'], next?: StaffRole) =>
    onChange({ roles: roleNames.flatMap(([each]) => (each === role ? next : form.roles.find((old) => old.role === each)) ?? []) })
  const inRights = Object.keys(errors).filter((key) => key === 'salesScope' || key.startsWith('right:'))
  const numberHint = hasLeft ? 'สาขานี้ไม่เห็นเลขแล้ว เว้นว่างคือใช้เลขเดิมในทะเบียน'
    : `${form.roles.some(({ role }) => role === 'pharmacist') ? 'จำเป็นสำหรับเภสัชกร' : 'เว้นว่างถ้าไม่มีหรือไม่ทราบ'} · พิมพ์แค่ตัวเลขได้ ระบบเติม ภ. ให้`
  return (
    <>
      <TextField label="ชื่อ" autoComplete="off" disabled={isElsewhere} value={form.name} onChange={(name) => onChange({ name })} error={errors.name} />
      <fieldset tabIndex={-1} data-wrong={errors.roles ? '' : undefined} aria-describedby={errors.roles && id} className="flex min-w-0 flex-col gap-1">
        <legend className="mb-1 font-display text-sm font-semibold">บทบาท</legend>
        {errors.roles && <FieldError id={id}>{errors.roles}</FieldError>}
        {roleNames.map(([role, title]) => {
          const held = form.roles.find((each) => each.role === role)
          return (
            <div key={role} className="flex flex-col gap-1">
              <CheckboxField label={title} checked={!!held} error={errors[`role:${role}`]} onChange={(on) => { if (held) lastDays.current[role] = held.validUntil; setRole(role, on ? { role, validUntil: lastDays.current[role] ?? null } : undefined) }} />
              {held && (
                <div className="pb-2 pl-7.5">
                  <TextField type="date" label={`วันสุดท้ายของบทบาท${title}`} value={held.validUntil ?? ''} hint={dayHint(held)} onChange={(day) => setRole(role, { role, validUntil: day || null })} />
                </div>
              )}
            </div>
          )
        })}
      </fieldset>
      <TextField label="เลขใบประกอบวิชาชีพ" autoComplete="off" disabled={isElsewhere} value={isElsewhere ? form.licenseNo || null : form.licenseNo} onChange={(licenseNo) => onChange({ licenseNo })} hint={isElsewhere ? undefined : numberHint} error={errors.licenseNo} />
      <details open={unfolded || inRights.length > 0} onToggle={(event) => setUnfolded(event.currentTarget.open)}>
        <summary className="cursor-pointer py-1.5 font-display font-semibold text-link underline underline-offset-3">ปรับสิทธิ์รายคน ({ofOnePerson(form)})</summary>
        <div className="flex flex-col gap-1 pt-2">
          <CheckboxField label="เห็นเฉพาะบิลของตัวเอง" disabled={isElsewhere || hasLeft} checked={hasLeft ? null : form.salesScope === 'own'} error={errors.salesScope} onChange={(own) => onChange({ salesScope: own ? 'own' : 'all' })} />
          {rights?.map((right) => {
            const needsNumber = right.licensed && hasNoNumber
            const on = holds(form, right, needsNumber)
            const own = form.changes.find((each) => each.right === right.id)
            return <CheckboxField key={right.id} label={right.name} checked={on} disabled={needsNumber && !on} hint={needsNumber ? 'ต้องมีเลขใบประกอบก่อน' : own && (own.allowed ? 'เพิ่มเฉพาะคนนี้' : 'ลดเฉพาะคนนี้')} error={errors[`right:${right.id}`]} onChange={(allowed) => onChange(withRight(form, right, allowed, stored))} />
          })}
          {!rights && <p className="text-sm text-muted-foreground">โหลดรายการสิทธิ์ไม่ได้ ที่ปรับไว้เดิมยังอยู่</p>}
          {inRights.filter((key) => key !== 'salesScope' && !rights?.some((right) => key === `right:${right.id}`)).map((key) => <FieldError key={key}>{errors[key]}</FieldError>)}
        </div>
      </details>
    </>
  )
}
