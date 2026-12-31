import type { DrugLabel } from '@/api/api.gen.schemas'
import { doseFrom, isOfShop } from '@/local/label-words'
import { plainText } from '@/ui/answers'
import { Notice } from '@/ui/notice'

/** most: as the server takes it (internal/modules/label). Nothing is cut off as somebody types or pastes, because nobody would see what is not there any more. */
export const tooLong = (words: string, most = 300) => { const n = [...plainText(words)].length; return n > most ? `ยาว ${n} ตัวอักษร เกินไป ${n - most} ช่องนี้ใส่ได้ไม่เกิน ${most}` : undefined }

/** Word for word, and with the lines as they were written. */
export const Texts = ({ title, rows }: { title: string; rows: [name: string, text: string | null][] }) => (
  <div>
    <h5 className="text-sm font-semibold text-muted-foreground">{title}</h5>
    {rows.map(([name, text], at) => <p key={at} className="whitespace-pre-line">{name && <span className="text-muted-foreground">{name}: </span>}{text ?? <span className="text-muted-foreground">ต้นฉบับไม่บอก</span>}</p>)}
  </div>
)

/** What somebody has to know before they use a label. where: the whole text stands. */
export const Lacks = ({ label, where = 'ด้านล่าง' }: { label: DrugLabel; where?: string }) => <>
  {!label.hasDose && <Notice kind="warn" quiet title="บรรทัดที่พิมพ์ไม่มีขนาดยา คนจ่ายต้องใส่เอง">{isOfShop(label) ? 'ร้านเขียนฉลากนี้ไว้โดยไม่มีบรรทัดขนาด' : `อ่านข้อความเต็มและแหล่งอ้างอิง${where}ก่อนใส่ · ${doseFrom[label.doseSource]}`}</Notice>}
  {label.hasUnsourced && <Notice kind="warn" quiet title="มีข้อความที่ไม่มีเอกสารอ้างอิง">ดูหมายเหตุของผู้ร่างว่าเป็นส่วนใด</Notice>}
</>
