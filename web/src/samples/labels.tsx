import { useState } from 'react'
import { LabelPaper, LabelPreview, type OnLabel } from '@/ui/label-paper'

// A label with nothing real on it. What is not known is a line to write on.
const on: OnLabel = {
  shop: 'ร้านสมมติ', address: '', phone: '02-000-0000', day: '1 ส.ค. 2569', taker: '', drug: 'Demo Alpha (สมมติ)', generic: 'ตัวยาสมมติ', strength: '', quantity: '1 กล่อง', pharmacist: 'สมมติ เภสัชกร',
  texts: { used_for: 'ข้อความสมมติ', dose: 'ข้อความสมมติ', frequency: '', meal: '', warning: 'ข้อความสมมติ' },
}
export function LabelSample() {
  const [size, setSize] = useState<number | null>(null)
  return <section className="flex flex-wrap gap-4"><LabelPreview on={on} size={size} onFit={setSize} /><div className="paper-preview border border-border"><LabelPaper on={{ ...on, taker: 'สมมติ ผู้รับยา' }} size={8} /></div></section>
}
