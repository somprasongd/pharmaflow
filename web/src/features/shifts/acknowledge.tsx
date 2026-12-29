import { useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { getListPendingQueryKey } from '@/api/report'
import { acknowledgeShift, getGetShiftQueryKey, getListShiftsQueryKey } from '@/api/sale'
import { inTime, resultOf } from '@/ui/answers'
import { Button } from '@/ui/button'
import { TextField } from '@/ui/form-fields'
import { Notice } from '@/ui/notice'

/** With these there is nothing left to do for whoever pressed. */
const over = ['shift_acknowledged', 'shift_not_passed', 'not_found']

/**
 * Says that somebody looked, and why that is enough. id: as acknowledgeShift wants it. onCame: what came of it, to be told where this is not, as it goes with
 * what is loaded again. onPress: before the button may go.
 */
export function Acknowledge({ id, of, onCame, onPress }: { id: number; of: string; onCame: (said: string) => void; onPress: () => void }) {
  const client = useQueryClient()
  const [reason, setReason] = useState('')
  const [wrong, setWrong] = useState<string>()
  /** Null: nobody knows whether the server did it. */
  const [refusal, setRefusal] = useState<string | null>()
  const [busy, setBusy] = useState(false)
  const running = useRef(false) // the state only changes with the next render, which is too late for a second press
  async function send() {
    if (running.current) return
    setRefusal(undefined)
    if (!reason.trim()) return setWrong('ใส่เหตุผลก่อน เช่น ดูแล้วพบอะไร')
    setWrong(undefined)
    onPress()
    running.current = true
    setBusy(true)
    const { isDone, isUnsure, problem } = resultOf(await acknowledgeShift(id, { reason: reason.trim() }, { signal: inTime() }).catch(() => undefined))
    if (isDone || over.includes(problem.code ?? '')) {
      onCame(isDone ? 'รับทราบแล้ว' : `${problem.message}`)
      if (isDone) setReason('')
      await Promise.all([getListShiftsQueryKey(), getGetShiftQueryKey(id), getListPendingQueryKey()].map((queryKey) => client.invalidateQueries({ queryKey })))
    } else {
      const field = problem.fields?.find((each) => each.field === 'reason')?.message
      setWrong(field)
      if (!field) setRefusal(isUnsure ? null : problem.message)
    }
    running.current = false
    setBusy(false)
  }
  return (
    <div role="group" aria-label={`รับทราบ ${of}`} className="mt-1 flex max-w-xl flex-col items-start gap-2 text-foreground">
      <TextField label="เหตุผลที่รับทราบ" hint="บอกว่าดูแล้วพบอะไร ไม่เกิน 200 ตัวอักษร แก้ทีหลังไม่ได้ · อย่าใส่ชื่อหรือข้อมูลของลูกค้า" autoComplete="off" maxLength={200} error={wrong} value={reason} onChange={setReason} readOnly={busy || refusal === null} />
      <div role="status" className="empty:hidden">
        {refusal === null ? <Notice quiet kind="unknown" title="ไม่ทราบว่ารับทราบแล้วหรือยัง">ไม่ได้คำตอบจากเซิร์ฟเวอร์ กดรับทราบอีกครั้งได้ ผลไม่ซ้ำ</Notice> : refusal && <Notice quiet kind="block" title="ยังไม่ได้รับทราบ">{refusal}</Notice>}
      </div>
      <Button variant="outline" busy={busy} onClick={() => void send()}>รับทราบ</Button>
    </div>
  )
}
