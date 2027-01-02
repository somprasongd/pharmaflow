import { useState } from 'react'
import type { Customer, MergedCustomer, Problem } from '@/api/api.gen.schemas'
import { splitCustomer } from '@/api/customer'
import { useGone } from '@/ui/after-press'
import { inTime, resultOf } from '@/ui/answers'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { Notice } from '@/ui/notice'
import { UNKNOWN } from '@/ui/unknown'

/** It is below what a small screen shows. */
const bringUp = (place: HTMLElement | null) => place?.scrollIntoView({ block: 'nearest' })

type SplitCustomerProps = {
  one: MergedCustomer
  main: Customer
  onDone: () => void
  /** Not as it is shown any more. */
  onOld: (told: { title: string; text: string }) => void
  onCancel: (isUnsure: boolean) => void
  /** They may not do this any more. */
  onRefused: (problem: Partial<Problem>) => void
  onBarred: () => void
}

/** Says first what does not go back to where it was (test/scenarios/CUS-03.md, S24 and S25). */
export function SplitCustomer({ one, main, onDone, onOld, onCancel, onRefused, onBarred }: SplitCustomerProps) {
  const [isUnsure, setIsUnsure] = useState(false)
  const [why, setWhy] = useState<string>()
  const isGone = useGone()
  const ofMain = `“${main.name}”`

  async function split() {
    setWhy(undefined)
    const answer = await splitCustomer(one.key, { mergeId: one.mergeId }, { signal: inTime() }).catch(() => undefined)
    if (isGone.current) return // what comes next would be for who is there now
    const { isDone, isUnsure: isLost, problem } = resultOf(answer)
    setIsUnsure(isLost)
    if (isDone) return onDone()
    if (isLost) return
    if (answer?.status === 403) return problem.code === 'pharmacist_only' ? onRefused(problem) : onBarred()
    if (problem.code === 'changed') return onOld({ title: 'แฟ้มนี้ถูกแยกแล้วรวมใหม่ ครั้งนี้จึงยังไม่ได้แยก', text: 'ด้านล่างคือการรวมล่าสุด ดูก่อนว่าใครรวมเมื่อไร ถ้ายังต้องแยก ให้กด “แยก” อีกครั้ง' })
    if (problem.code === 'merge_not_found') return onOld({ title: 'ไม่พบการรวมนี้แล้ว', text: 'ด้านล่างคือแฟ้มตอนนี้ ดูว่ายังมีแฟ้มใดรวมอยู่ ถ้ายังต้องแยก ให้กด “แยก” ที่แฟ้มนั้น' })
    setWhy(problem.message)
  }
  return (
    <ConfirmDialog startAtTop title={`แยก “${one.name}” ออกจาก ${ofMain}`} description={`สองแฟ้มจะเป็นคนละคน “${one.name}” กลับไปใช้ชื่อเดิม และเบอร์ ${one.phone ?? UNKNOWN} บิลที่ขายด้วยแฟ้มนั้นกลับไปด้วย`} confirm={isUnsure ? 'กดแยกอีกครั้ง' : 'แยกแฟ้ม'} cancel={isUnsure ? 'ปิด' : 'ไม่แยก'} onConfirm={split} onCancel={() => onCancel(isUnsure)}>
      <section aria-label="ที่จะอยู่กับแฟ้มหลักต่อ">
        <p className="font-semibold wrap-anywhere">ที่จะอยู่กับ {ofMain} ต่อ</p>
        <ul className="list-disc pl-5 wrap-anywhere">
          <li>{one.mainChanged ? `ชื่อหรือเบอร์ที่แก้หลังรวม ตอนนี้คือชื่อ ${ofMain} เบอร์ ${main.phone ?? UNKNOWN}` : `ชื่อและเบอร์ของ ${ofMain} ซึ่งไม่มีการแก้หลังรวม`}</li>
          <li>{one.mainBills === null ? 'บิลหลังรวมที่ขายด้วยแฟ้มหลัก ไม่ทราบว่ามีกี่ใบ เพราะคุณไม่มีสิทธิ์ดูบิล' : one.mainBills === 0 ? 'ไม่มีบิลหลังรวมที่ขายด้วยแฟ้มหลัก นับเฉพาะบิลที่คุณดูได้' : `บิลหลังรวมที่ขายด้วยแฟ้มหลัก ${one.mainBills.toLocaleString('en-US')} ใบ นับเฉพาะบิลที่คุณดูได้`}</li>
        </ul>
      </section>
      {isUnsure && <div ref={bringUp}><Notice kind="unknown" title="ไม่ทราบว่าแยกแล้วหรือยัง">กดอีกครั้งได้ ไม่แยกซ้ำ หรือปิดแล้วดูที่แฟ้ม</Notice></div>}
      {why && <div ref={bringUp}><Notice kind="block" title="ยังไม่ได้แยก">{why}</Notice></div>}
    </ConfirmDialog>
  )
}
