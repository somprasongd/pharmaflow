import { useState } from 'react'
import type { TickList } from '@/local/label-store'
import { plainText } from '@/ui/answers'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { FieldError } from '@/ui/field'
import { isFilled, ofShop, Phrases, textOf, type Ticked } from '@/ui/phrases'

/** Whether the words stand in a field, and not only as a part of longer ones. */
const isIn = (field: string, words: string) => ` ${plainText(field)} `.includes(` ${plainText(words)} `)

/** Warnings for one label as it is printed (test/scenarios/LBL-05.md, from S13 on). list: null: this device has none. here: what the field says now. onAdd: what it is to say. */
export function WarningPicker({ drug, list, here, onAdd, onCancel }: { drug: string; list: TickList | null; here: string; onAdd: (text: string) => void; onCancel: () => void }) {
  const [picked, setPicked] = useState<Ticked[]>([])
  const [isTried, setTried] = useState(false)
  if (!list) return <ConfirmDialog title={`คำเตือน: ${drug}`} description="เครื่องนี้ยังไม่มีรายการคำเตือน รายการมาเองเมื่อดึงข้อมูลจากเซิร์ฟเวอร์รอบถัดไป ระหว่างนี้พิมพ์เองในช่องคำเตือนได้" cancel="ปิด" onConfirm={onCancel} onCancel={onCancel} />
  function add() {
    setTried(true)
    if (!picked.length || !picked.every(isFilled)) return
    onAdd(picked.map(textOf).reduce((all, words) => (isIn(all, words) ? all : `${all} ${words}`.trim()), here.trim()))
  }
  return (
    <ConfirmDialog title={`คำเตือน: ${drug}`} confirm="ใส่ในช่อง" cancel="ไม่ใส่" onConfirm={add} onCancel={onCancel}>
      <Phrases listed={[...list.warnings.map(ofShop), ...list.phrases]} picked={picked} onPick={setPicked} isHere={({ text }) => isIn(here, text)} isTried={isTried} />
      {isTried && !picked.length && <FieldError role="alert">ติ๊กข้อความก่อน</FieldError>}
    </ConfirmDialog>
  )
}
