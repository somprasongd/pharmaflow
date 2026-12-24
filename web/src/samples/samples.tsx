// Every component on one page, to try by hand while developing: test/manual/ui-keyboard.md.
// make dev serves it at /samples.html. The app is built from index.html only, so shops never get it.
import { Printer } from 'lucide-react'
import { StrictMode, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Button, IconButton } from '@/ui/button'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { columnsOf, DataTable } from '@/ui/data-table'
import { formatExpiry } from '@/ui/dates'
import { CheckboxField, RadioField, SelectField, TextField } from '@/ui/form-fields'
import { Notice } from '@/ui/notice'
import '../app/styles.css'
import './samples.css'

const themes = ['mangosteen', 'butterfly', 'cinnamon', 'contrast', 'graphite', 'lotus', 'navy', 'pandan', 'ruby', 'sea', 'sky'].map((theme): [string, string] => [theme, theme])
const units: [string, string][] = [['strip', 'แผง'], ['box', 'กล่อง'], ['bottle', 'ขวด']]
const payments: [string, string][] = [['cash', 'เงินสด'], ['promptpay', 'PromptPay'], ['card', 'บัตร']]

type Item = { id: string; name: string; lot: string | null; expiry: string | null; left: number | null }
const items: Item[] = [
  { id: '1', name: 'Demo Drug A (สมมติ)', lot: 'DEMO-1', expiry: '2027-08-31', left: 120 },
  { id: '2', name: 'Demo Sunscreen (สมมติ)', lot: 'DEMO-2', expiry: '2028-02-29', left: 0 },
  { id: '3', name: 'Demo New Item (สมมติ)', lot: null, expiry: null, left: null },
]
const column = columnsOf<Item>()
const columns = column.columns([
  column.accessor('name', { header: 'สินค้า' }),
  column.accessor('lot', { header: 'Lot' }),
  column.accessor('expiry', { header: 'หมดอายุ', cell: (cell) => formatExpiry(cell.getValue()) }),
  column.accessor('left', { header: 'คงเหลือ', meta: { number: true } }),
])

// More columns than a screen is wide.
const wide = column.columns([
  column.accessor('name', { header: 'สินค้า' }),
  ...Array.from({ length: 16 }, (_, index) => column.accessor('left', { id: `day${index + 1}`, header: `วันที่ ${index + 1}`, meta: { number: true } })),
])

type Open = 'plain' | 'reason' | 'choice' | 'slow'

function Samples() {
  const [dark, setDark] = useState(false)
  const [theme, setTheme] = useState('mangosteen')
  const [open, setOpen] = useState<Open>()
  const [confirmed, setConfirmed] = useState(0)
  const [unit, setUnit] = useState<string | null>('box')
  const [unknownUnit, setUnknownUnit] = useState<string | null>(null)
  const [label, setLabel] = useState<boolean | null>(true)
  const [retail, setRetail] = useState<boolean | null>(null)
  const [payment, setPayment] = useState<string | null>('promptpay')
  const [unknownPayment, setUnknownPayment] = useState<string | null>(null)
  const [selected, setSelected] = useState('2')

  const close = () => setOpen(undefined)
  const confirm = async () => {
    if (open === 'slow') await new Promise((done) => setTimeout(done, 3000))
    setConfirmed((times) => times + 1)
    close()
  }
  const same = { onConfirm: confirm, onCancel: close }

  return (
    <main className="samples">
      <h1>ตัวอย่างส่วนประกอบ</h1>
      <section>
        <CheckboxField label="โหมดมืด" checked={dark} onChange={(next) => { setDark(next); document.documentElement.dataset.mode = next ? 'dark' : 'light' }} />
        <SelectField label="ธีม" options={themes} value={theme} onChange={(next) => { setTheme(next); document.documentElement.dataset.theme = next }} />
      </section>
      <section>
        <Button variant="action" shortcut="F4">รับเงิน 135.00</Button>
        <Button>บันทึก</Button>
        <Button variant="secondary">พักบิล</Button>
        <Button variant="outline">ลบรายการ</Button>
        <Button variant="ghost">ดูทั้งหมด</Button>
        <Button variant="outline" size="sm">แก้</Button>
        <IconButton label="พิมพ์ฉลาก"><Printer /></IconButton>
        <Button disabledReason="ยังมีบิลพักอยู่ 2 ใบ">ปิดรอบขาย</Button>
      </section>
      <section>
        <Button variant="outline" onClick={() => setOpen('plain')}>กล่องไม่มีช่องกรอก</Button>
        <Button variant="outline" onClick={() => setOpen('reason')}>กล่องต้องกรอกเหตุผล</Button>
        <Button variant="outline" onClick={() => setOpen('choice')}>กล่องมีตัวเลือก</Button>
        <Button variant="outline" onClick={() => setOpen('slow')}>กล่องบันทึกช้า 3 วินาที</Button>
        <output>ยืนยัน {confirmed} ครั้ง</output>
      </section>
      <section className="fields">
        <TextField label="เลข Lot" hint="ดูที่กล่อง" />
        <TextField label="วันหมดอายุ" defaultValue="13/70" error="เดือนต้องเป็น 01 ถึง 12" />
        <TextField label="ทุนต่อหน่วย" value={null} />
        <SelectField label="หน่วย" options={units} value={unit} onChange={setUnit} />
        <SelectField label="หน่วยที่ไม่รู้" options={units} value={unknownUnit} onChange={setUnknownUnit} />
        <CheckboxField label="พิมพ์ฉลากหลังรับเงิน" checked={label} onChange={setLabel} />
        <CheckboxField label="ขายปลีกได้" checked={retail} onChange={setRetail} />
        <RadioField label="วิธีรับเงิน" options={payments} value={payment} onChange={setPayment} />
        <RadioField label="วิธีรับเงินที่ไม่รู้" options={payments} value={unknownPayment} onChange={setUnknownPayment} />
      </section>
      <Notice kind="block" title="ขายไม่ได้">ข้อความสมมติ</Notice>
      <Notice kind="warn" title="ใกล้หมดอายุ">ข้อความสมมติ</Notice>
      <Notice kind="unknown" title="ตรวจไม่ได้">ข้อความสมมติ ไม่มีข้อมูลตัวยา</Notice>
      <DataTable label="Lot ตัวอย่าง" columns={columns} rows={items} rowKey={(item) => item.id} selected={selected} onSelect={setSelected} />
      <DataTable label="ตารางกว้าง" columns={wide} rows={items} rowKey={(item) => item.id} />
      <DataTable label="ตารางว่าง" columns={columns} rows={[]} rowKey={(item) => item.id} />

      {open === 'plain' && <ConfirmDialog title="ยกเลิกบิลตัวอย่าง?" description="บิลเดิมยังดูได้" confirm="ยกเลิกบิล คืน 135.00" cancel="ไม่ยกเลิก" {...same} />}
      {open === 'reason' && <ConfirmDialog title="ยกเลิกบิลตัวอย่าง?" confirm="ยกเลิกบิล คืน 135.00" cancel="ไม่ยกเลิก" {...same}><TextField label="เหตุผล" name="reason" required /></ConfirmDialog>}
      {open === 'choice' && <ConfirmDialog title="คืนเงินตัวอย่าง" confirm="คืนเงิน 90.00" {...same}><RadioField label="คืนเป็น" options={payments} value={payment} onChange={setPayment} /></ConfirmDialog>}
      {open === 'slow' && <ConfirmDialog title="บันทึกตัวอย่าง?" confirm="บันทึก" {...same} />}
    </main>
  )
}

const root = document.getElementById('root')
if (!root) throw new Error('samples.html has no #root')
createRoot(root).render(<StrictMode><Samples /></StrictMode>)
