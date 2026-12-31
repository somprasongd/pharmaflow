import { useContext, useEffect, useRef, useState } from 'react'
import type { CutoffMode, CutoffPlan } from '@/api/api.gen.schemas'
import { saveCutoffPlan } from '@/api/cash'
import { countOf, withDigits } from '@/ui/answers'
import { inTime } from '@/ui/attempt'
import { Button } from '@/ui/button'
import { formatDateTime } from '@/ui/dates'
import { CheckboxField, RadioField, TextField } from '@/ui/form-fields'
import { Saving } from '@/ui/saving'
import { textIn } from './settings-info'

// When the shop wants its shifts cut (test/scenarios/PAY-08.md, from S13 on). No till does that yet.

/** The plan as a form has it, and as one text for SettingForm. */
interface Typed { mode: string; countMinutes: string; times: { time: string; weekdays: number[]; isOn: boolean }[] }
const read = (value: string) => JSON.parse(value) as Typed

const days: [short: string, name: string][] = [['จ', 'จันทร์'], ['อ', 'อังคาร'], ['พ', 'พุธ'], ['พฤ', 'พฤหัสบดี'], ['ศ', 'ศุกร์'], ['ส', 'เสาร์'], ['อา', 'อาทิตย์']]
const everyDay = days.map((_, i) => i + 1)
const cutoffModes: [CutoffMode, string][] = [['cut', 'ตัดยอดเอง (ค่าเริ่มต้น)'], ['remind', 'เตือนอย่างเดียว']]

const clock = (minute: number) => [Math.floor(minute / 60), minute % 60].map((part) => `${part}`.padStart(2, '0')).join(':')
/** The minute of the day. NaN: not a time. */
function minuteOf(typed: string) {
  const [, hour, minute] = /^([01]?\d|2[0-3])[:.]([0-5]\d)$/.exec(withDigits(typed).trim()) ?? []
  return Number(hour) * 60 + Number(minute)
}

export const storedCutoffs = ({ version, mode, countMinutes, times }: CutoffPlan) =>
  ({ version, value: JSON.stringify({ mode, countMinutes: `${countMinutes}`, times: times.map(({ minute, weekdays, isOn }) => ({ time: clock(minute), weekdays, isOn })) } satisfies Typed) })

export function cutoffsInWords(value: string) {
  const { mode, countMinutes, times } = read(value)
  const each = times.map(({ time, weekdays, isOn }) => `${time} ${weekdays.length === 7 ? 'ทุกวัน' : weekdays.map((day) => days[day - 1]?.[0]).join(' ')}${isOn ? '' : ' (ปิดใช้)'}`)
  return [...(each.length ? each : ['ไม่มีเวลาปิดยอด']), textIn(cutoffModes, mode), `บอกเจ้าของเมื่อไม่นับเงินเกิน ${countMinutes} นาที`].join(' · ')
}

/** What is not a number yet is refused here, in the same form as the server does. */
export async function saveCutoffs({ value, version }: { value: string; version: number }) {
  const { mode, countMinutes, times } = read(value)
  const plan = { version, mode: mode as CutoffMode, countMinutes: countOf(countMinutes) ?? NaN, times: times.map(({ time, ...rest }) => ({ ...rest, minute: minuteOf(time) })) }
  const wrong = plan.times.flatMap(({ minute, weekdays }, i) => [Number.isNaN(minute) && `ชุดที่ ${i + 1}: ใส่เวลาแบบ 24 ชั่วโมง เช่น 18:00`, !weekdays.length && `ชุดที่ ${i + 1}: เลือกวันอย่างน้อยหนึ่งวัน`])
  const fields = [...wrong, !(plan.countMinutes >= 5 && plan.countMinutes <= 720) && 'ใส่จำนวนนาทีที่ค้างนับได้ เป็นจำนวนเต็ม 5 ถึง 720'].filter((message) => message !== false).map((message) => ({ field: '', message }))
  return fields.length ? { status: 422, data: { code: 'invalid', message: 'ยังไม่ได้บันทึก แก้ส่วนที่ผิดก่อน', fields } } : saveCutoffPlan(plan, inTime())
}

const [aDay, thai] = [86_400_000, 7 * 3_600_000]
/** The first time after now that is on. Thailand has no summer time. */
export function nextCutoff(times: Typed['times'], now: number) {
  const today = Math.floor((now + thai) / aDay)
  const all = times.filter(({ isOn }) => isOn).flatMap(({ time, weekdays }) => Array.from({ length: 8 }, (_, ahead) => today + ahead)
    .filter((day) => weekdays.includes((day + 3) % 7 + 1)).map((day) => day * aDay + minuteOf(time) * 60_000 - thai)) // day 0 was a Thursday
  return all.filter((at) => at > now).toSorted((a, b) => a - b)[0]
}

export function CutoffFields({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const isSaving = useContext(Saving)
  const add = useRef<HTMLButtonElement>(null)
  const [now, setNow] = useState(Date.now)
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(timer) }, [])
  const typed = read(value)
  const put = (change: Partial<Typed>) => onChange(JSON.stringify({ ...typed, ...change }))
  const next = nextCutoff(typed.times, now)
  return (
    <>
      {typed.times.map(({ time, weekdays, isOn }, i) => {
        const change = (its: Partial<Typed['times'][number]>) => put({ times: typed.times.with(i, { time, weekdays, isOn, ...its }) })
        const toggle = (day: number) => change({ weekdays: weekdays.includes(day) ? weekdays.filter((each) => each !== day) : [...weekdays, day].toSorted((a, b) => a - b) })
        const dayButton = (text: string, name: string, isPressed: boolean, press: () => void) => <Button key={name} size="sm" variant={isPressed ? 'default' : 'outline'} className="min-w-control-sm" aria-label={name} aria-pressed={isPressed} busy={isSaving} onClick={press}>{text}</Button>
        return (
          <fieldset key={i} className="flex min-w-0 flex-col gap-3 rounded-md border border-border p-3">
            <legend className="px-1 font-display font-semibold">ชุดที่ {i + 1}</legend>
            <div className="w-32"><TextField label="เวลา (24 ชั่วโมง)" inputMode="numeric" autoComplete="off" placeholder="18:00" maxLength={5} value={time} onChange={(text) => change({ time: text })} /></div>
            <div role="group" aria-label="วัน" className="flex flex-wrap gap-2">
              {days.map(([short, name], at) => dayButton(short, name, weekdays.includes(at + 1), () => toggle(at + 1)))}
              {dayButton('ทุกวัน', 'ทุกวัน', weekdays.length === 7, () => change({ weekdays: everyDay }))}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CheckboxField label="เปิดใช้" checked={isOn} onChange={(is) => change({ isOn: is })} />
              <Button size="sm" variant="outline" aria-label={`ลบชุดที่ ${i + 1}`} busy={isSaving} onClick={() => { put({ times: typed.times.toSpliced(i, 1) }); add.current?.focus() }}>ลบ</Button>
            </div>
          </fieldset>
        )
      })}
      <div><Button ref={add} variant="outline" busy={isSaving} disabledReason={typed.times.length >= 20 ? 'ตั้งได้ไม่เกิน 20 ชุด' : undefined} onClick={() => put({ times: [...typed.times, { time: '', weekdays: everyDay, isOn: true }] })}>เพิ่มเวลา</Button></div>
      <p>{next === undefined ? 'ไม่มีเวลาปิดยอดที่เปิดใช้' : `ครั้งถัดไปตามที่ตั้งไว้ข้างบน: วัน${days[(Math.floor((next + thai) / aDay) + 3) % 7]?.[1]} ${formatDateTime(new Date(next).toISOString())}`}</p>
      <RadioField label="เมื่อถึงเวลา" hint="ตัดยอดเอง: เปิดรอบถัดไปต่อทันทีและขายต่อได้ รอบเดิมรอนับเงิน · เตือนอย่างเดียว: รอบเดิมเดินต่อจนกว่าคนกดปิด" options={cutoffModes} value={typed.mode} onChange={(mode) => put({ mode })} />
      <div className="max-w-sm"><TextField label="บอกเจ้าของเมื่อไม่นับเงินเกินกี่นาที" hint="5 ถึง 720 นาที ค่าเริ่มต้น 30" inputMode="numeric" autoComplete="off" value={typed.countMinutes} onChange={(countMinutes) => put({ countMinutes })} /></div>
    </>
  )
}
