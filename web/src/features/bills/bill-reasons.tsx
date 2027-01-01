import { useQuery } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import type { GateReason } from '@/api/api.gen.schemas'
import { getGateReasons, getGetGateReasonsQueryKey, getGetKeptGateReasonsQueryKey, getKeptGateReasons } from '@/api/sale'
import { readyReasons } from '@/local/approval'
import { inTime, loaded } from '@/ui/answers'
import { Button } from '@/ui/button'
import { Notice } from '@/ui/notice'
import { Part } from '@/ui/part'
import { called } from '@/ui/said'
import { useStray } from '@/ui/scan'
import { UNKNOWN } from '@/ui/unknown'

// Why a pharmacist went past gate 6 or 7 in a bill (test/scenarios/BIL-01.md, from S264 on). Health data: whoever sees it is in the trace, so nothing is asked
// for before somebody presses, and who may not see it is told no more than that there is some.

const gateWords: Record<number, string> = { 6: 'แพ้ยา', 7: 'ยาตีกันหรือห้ามใช้' }
const whyOf = ({ code, text }: GateReason) =>
  text !== null ? called(text) || UNKNOWN : code !== null ? readyReasons.find((each) => each.code === code)?.words ?? `เหตุผลสำเร็จรูปที่โปรแกรมนี้ไม่มีข้อความ (${code})` : 'เครื่องส่งเหตุผลมา แต่อ่านไม่ได้'

type Props = {
  /** entry: ref of what is in the queue and is no bill. mayBeOfOther: more than what stands there came under its number. */
  of: { bill: number } | { entry: string; count: number | undefined; mayBeOfOther: boolean }
  /** As hasGateReasons of it. */
  has: boolean
  seesHealth: boolean
  rights: string
}

export function BillReasons({ of, has, seesHealth, rights }: Props) {
  const [isOpen, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const isStray = useStray()
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: [...('bill' in of ? getGetGateReasonsQueryKey(of.bill) : getGetKeptGateReasonsQueryKey({ ref: of.entry })), rights],
    queryFn: ({ signal }) => { const how = { signal: AbortSignal.any([signal, inTime()]) }; return loaded('bill' in of ? getGateReasons(of.bill, how) : getKeptGateReasons({ ref: of.entry }, how)) },
    enabled: isOpen && seesHealth, gcTime: 0, retry: false, networkMode: 'always', refetchOnWindowFocus: false, refetchOnReconnect: false,
  })
  const some = `มีเหตุผลบันทึกไว้${'entry' in of && of.count !== undefined ? ` ${of.count.toLocaleString('en-US')} ข้อ` : ''}`
  return (
    <Part title="เหตุผลที่ข้ามด่านความปลอดภัย">
      {!has ? <p>ไม่มีเหตุผลบันทึกไว้</p> : !seesHealth ? <p>มีเหตุผลบันทึกไว้ แต่เป็นข้อมูลสุขภาพ คุณไม่มีสิทธิ์ดู · คนที่มีสิทธิ์ “ดูข้อมูลสุขภาพทั้งหมด” เช่น เภสัชกร เปิดดูได้</p> : (
        <div ref={box} tabIndex={-1} onKeyDown={(event) => { if (isStray(event) && event.target instanceof HTMLButtonElement && (event.key === 'Enter' || event.key === ' ')) event.preventDefault() }} className="flex flex-col gap-4 wrap-anywhere">
          {!isOpen && <><p className="text-sm">{some} เป็นข้อมูลสุขภาพ การเปิดดูลงร่องรอยไว้ว่าใครเปิด</p><div><Button variant="outline" onClick={() => { box.current?.focus(); setOpen(true) }}>เปิดดูเหตุผล</Button></div></>}
          {isOpen && !data && !error && <p role="status">กำลังโหลด…</p>}
          {error && <Notice kind="unknown" title={error.message} actions={<Button variant="outline" busy={isFetching} onClick={() => void refetch()}>ลองใหม่</Button>}>เปิดเหตุผลไม่ได้</Notice>}
          {data && !error && 'entry' in of && (of.mayBeOfOther || data.reasons.length !== of.count) && <p className="text-sm">มีของมามากกว่าหนึ่งฉบับด้วยเลขภายในเดียวกัน เหตุผลบางข้ออาจเป็นของฉบับอื่น</p>}
          {data && !error && <ul className="flex list-disc flex-col gap-2 pl-5">{data.reasons.map((each, i) => (
            <li key={i}>
              <p>{each.gates.length ? `${each.gates.map((gate) => gateWords[gate] ?? `ด่าน ${gate}`).join(' และ ')}: ` : ''}{whyOf(each)}</p>
              <p className="text-sm">คนยืนยันตามที่บิลบอก {called(each.staffName) || UNKNOWN}</p>
              {each.isLate && <p className="text-sm">มาหลังบิลนี้ พร้อมเนื้อหาอีกแบบที่ใช้เลขภายในเดียวกัน จึงอาจไม่ใช่ของบิลนี้</p>}
            </li>
          ))}</ul>}
        </div>
      )}
    </Part>
  )
}
