// Every component on one page, to try by hand while developing: test/manual/ui-keyboard.md.
// samples.test.tsx fails when a component or a look of one is missing here.
// make dev serves it at /samples.html. The app is built from index.html only, so shops never get it.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Printer, X } from 'lucide-react'
import { useState } from 'react'
import { Refused, useAttempt } from '@/ui/attempt'
import { Button, IconButton } from '@/ui/button'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { columnsOf, DataTable } from '@/ui/data-table'
import { formatExpiry } from '@/ui/dates'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/ui/dialog'
import { Empty } from '@/ui/empty'
import { FileButton } from '@/ui/file-button'
import { CheckboxField, DateField, RadioField, SelectField, TextField } from '@/ui/form-fields'
import { Notice, StatusBadge } from '@/ui/notice'
import { ofShop, Phrases, type Phrase, type Ticked } from '@/ui/phrases'
import { Page } from '@/ui/page'
import { List, Part } from '@/ui/part'
import { PictureSlot } from '@/ui/picture-slot'
import { PinPad } from '@/ui/pin-pad'
import { RadioCard, RadioCards } from '@/ui/radio-group'
import { Sheet, SheetContent } from '@/ui/sheet'
import { shrink } from '@/ui/shrink'
import { SmallPicture } from '@/ui/small-picture'
import { Picture } from '@/ui/stored-file'
import { Tabs } from '@/ui/tabs'
import { UNKNOWN } from '@/ui/unknown'
import { EditSample } from './edit'
import { LabelSample } from './labels'
import { ReturnSample } from './returns'
import { SaleGates } from './sale-gates'

const client = new QueryClient()
/** A box that nobody sells. */
async function drawBox() {
  const canvas = document.createElement('canvas')
  canvas.width = 400
  canvas.height = 300
  const pen = canvas.getContext('2d')
  if (pen) {
    pen.fillStyle = 'white'
    pen.fillRect(0, 0, 400, 300)
    pen.fillStyle = 'gray'
    pen.font = '32px sans-serif'
    pen.fillText('กล่องสมมติ 10 mg', 60, 160)
  }
  return new Promise<Blob>((done, fail) => { canvas.toBlob((blob) => (blob ? done(blob) : fail(new Error('วาดรูปไม่ได้'))), 'image/jpeg') })
}

/** Nothing goes anywhere: what is sent is kept here. */
function PictureSample() {
  const [pictures, setPictures] = useState<Blob[]>([])
  const [id, setId] = useState(1)
  return (
    <QueryClientProvider client={client}>
      <section>
        <PictureSlot
          what="รูปตัวอย่าง" id={id} words="กล่องสมมติ" mayChange hasCamera hint="รูป JPEG, PNG หรือ WebP"
          stored={(at) => ({ queryKey: ['sample', at], queryFn: async () => pictures[at - 2] ?? drawBox() })}
          prepare={shrink}
          change={async (picture) => { setPictures([...pictures, picture]); setId(pictures.length + 2); return { status: 204, data: undefined } }}
          remove={async () => { setId(0); return { status: 204, data: undefined } }}
          removal="รูปอยู่ในหน้านี้เท่านั้น"
          onReload={async () => id}
        />
        {[box, undefined].map((source, index) => <div key={index} className="flex items-center gap-3"><SmallPicture source={source} />Demo Drug {source ? 'A (สมมติ)' : 'B (สมมติ) ยังไม่มีรูป'}</div>)}
        <Picture blob={broken} words="ไฟล์ที่ไม่ใช่รูป" />
      </section>
    </QueryClientProvider>
  )
}
const box = { queryKey: ['sample', 1], queryFn: drawBox }
const broken = new Blob(['ไม่ใช่รูป'])

const themes = ['mangosteen', 'butterfly', 'cinnamon', 'contrast', 'graphite', 'lotus', 'navy', 'pandan', 'ruby', 'sea', 'sky'].map((theme): [string, string] => [theme, theme])
const units: [string, string][] = [['strip', 'แผง'], ['box', 'กล่อง'], ['bottle', 'ขวด']]
const payments: [string, string][] = [['cash', 'เงินสด'], ['promptpay', 'PromptPay'], ['card', 'บัตร']]
const conditions: [string, string][] = [['good', 'ขายต่อได้'], ['damaged', 'เสียหาย']]
const amounts: [string, string][] = [['1', '1 แผง'], ['10', '10 แผง'], ['100', '100 แผง']]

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

type Open = 'plain' | 'reason' | 'choice' | 'slow' | 'sheet' | 'pin'

/** Every PIN is wrong here. */
function PinSample({ onClose }: { onClose: () => void }) {
  const attempt = useAttempt()
  const refuse = async () => void (await attempt.send(async () => ({ status: 403, data: { code: 'wrong_pin', message: 'PIN ไม่ถูกต้อง' } })))
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent>
        <DialogHeader><DialogTitle className="text-lg font-semibold">ช่องใส่ PIN</DialogTitle></DialogHeader>
        <div className="flex flex-col gap-3 overflow-y-auto px-5 py-4">
          <PinPad label="PIN 6 หลักของ เภสัชกรสมมติ" attempt={attempt} onFull={refuse} />
          <Refused refusal={{ code: '', message: 'พักไว้ก่อน (สมมติ)' }} secondsLeft={65} shown={[]} />
        </div>
      </DialogContent>
    </Dialog>
  )
}

const phrases: Phrase[] = [ofShop({ id: 1, text: 'คำเตือนของร้าน (สมมติ)' }), { code: 'DEMO', part: 'warning', text: 'ข้อความกลาง (สมมติ) {n} ครั้ง', marks: ['n'] }]
function PhrasesSample() {
  const [picked, setPicked] = useState<Ticked[]>([])
  return <section><Phrases listed={phrases} picked={picked} onPick={setPicked} isHere={() => false} isTried /></section>
}

export function Samples() {
  const [dark, setDark] = useState(false)
  const [theme, setTheme] = useState('mangosteen')
  const [open, setOpen] = useState<Open>()
  const [confirmed, setConfirmed] = useState(0)
  const [day, setDay] = useState('')
  const [unit, setUnit] = useState<string | null>('box')
  const [unknownUnit, setUnknownUnit] = useState<string | null>(null)
  const [label, setLabel] = useState<boolean | null>(true)
  const [retail, setRetail] = useState<boolean | null>(null)
  const [counted, setCounted] = useState<boolean | null>(false)
  const [payment, setPayment] = useState<string | null>('promptpay')
  const [unknownPayment, setUnknownPayment] = useState<string | null>(null)
  const [condition, setCondition] = useState<string | null>(null)
  const [amount, setAmount] = useState<string | null>(null)
  const [returned, setReturned] = useState<boolean | null>(null)
  const [selected, setSelected] = useState('2')
  const [tab, setTab] = useState('cards')
  const [card, setCard] = useState('a')

  const close = () => setOpen(undefined)
  const confirm = async () => {
    if (open === 'slow') await new Promise((done) => setTimeout(done, 3000))
    setConfirmed((times) => times + 1)
    close()
  }
  const same = { onConfirm: confirm, onCancel: close }
  const choices = (
    <>
      <RadioField label="คืนเป็น" options={payments} value={payment} onChange={setPayment} />
      <RadioField label="สภาพของ" options={conditions} value={condition} onChange={setCondition} />
      <SelectField label="จำนวนที่คืน" options={amounts} value={amount} onChange={setAmount} />
      <CheckboxField label="รับของคืนแล้ว" checked={returned} onChange={setReturned} />
    </>
  )

  return (
    <main className="samples">
      <Page title="ตัวอย่างส่วนประกอบ">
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
          <FileButton variant="outline" accept="image/png" onPick={() => {}}>เลือกไฟล์</FileButton>
          <IconButton label="พิมพ์ฉลาก"><Printer /></IconButton>
          <IconButton label="เอาออก" shortcut="Alt+X"><X /></IconButton>
          <Button disabledReason="ยังมีบิลพักอยู่ 2 ใบ">ปิดรอบขาย</Button>
          <span className="samples-bar on-plum"><IconButton label="ปุ่มบนแถบบน" onBar><Printer /></IconButton></span>
        </section>
        <section>
          <Button variant="outline" onClick={() => setOpen('plain')}>กล่องไม่มีช่องกรอก</Button>
          <Button variant="outline" onClick={() => setOpen('reason')}>กล่องต้องกรอกเหตุผล</Button>
          <Button variant="outline" onClick={() => setOpen('choice')}>กล่องมีตัวเลือก</Button>
          <Button variant="outline" onClick={() => setOpen('slow')}>กล่องบันทึกช้า 3 วินาที</Button>
          <Button variant="outline" onClick={() => setOpen('sheet')}>แผงด้านซ้าย</Button>
          <Button variant="outline" onClick={() => setOpen('pin')}>ช่องใส่ PIN</Button>
          <output>ยืนยัน {confirmed} ครั้ง</output>
        </section>
        <PictureSample />
        <PhrasesSample />
        <SaleGates />
        <ReturnSample />
        <EditSample />
        <LabelSample />
        <Tabs
          label="หมวดตัวอย่าง"
          value={tab}
          onChange={setTab}
          tabs={[
            { id: 'cards', title: 'การ์ดให้เลือก', content: <RadioCards aria-label="การ์ดให้เลือก" value={card} onChange={setCard}>{['a', 'b', 'c'].map((each) => <RadioCard key={each} value={each}><span className="flex-1">แบบ {each}</span></RadioCard>)}</RadioCards> },
            { id: 'text', title: 'พิมพ์ค้างไว้ได้', content: <TextField label="เปลี่ยนหมวดแล้วยังอยู่" /> },
          ]}
        />
        <section className="fields">
          <TextField label="เลข Lot" hint="ดูที่กล่อง" />
          <TextField label="วันหมดอายุ" defaultValue="13/70" error="เดือนต้องเป็น 01 ถึง 12" />
          <TextField label="ทุนต่อหน่วย" value={null} />
          <DateField label="วันที่รับ" hint="เว้นว่างถ้าไม่ทราบ" value={day} onChange={setDay} />
          <SelectField label="หน่วย" options={units} value={unit} onChange={setUnit} />
          <SelectField label="หน่วยที่ไม่รู้" options={units} value={unknownUnit} onChange={setUnknownUnit} />
          <CheckboxField label="พิมพ์ฉลากหลังรับเงิน" checked={label} onChange={setLabel} />
          <CheckboxField label="ขายปลีกได้" checked={retail} onChange={setRetail} />
          <RadioField label="วิธีรับเงิน" options={payments} value={payment} onChange={setPayment} />
          <RadioField label="วิธีรับเงินที่ไม่รู้" options={payments} value={unknownPayment} onChange={setUnknownPayment} />
          <SelectField label="หน่วยที่ผิด" error="เลือกหน่วยที่เล็กกว่ากล่อง" options={units} value={unit} onChange={setUnit} />
          <CheckboxField label="ตรวจของแล้ว" hint="นับให้ครบก่อน" error="ต้องตรวจของก่อนรับเข้า" checked={counted} onChange={setCounted} />
          <RadioField label="วิธีรับเงินที่ผิด" error="ร้านนี้ยังไม่รับบัตร" options={payments} value="card" onChange={setPayment} />
        </section>
        <Notice kind="block" title="ขายไม่ได้">ข้อความสมมติ</Notice>
        <Notice kind="warn" title="ใกล้หมดอายุ">ข้อความสมมติ</Notice>
        <Notice kind="unknown" title="ตรวจไม่ได้">ข้อความสมมติ ไม่มีข้อมูลตัวยา</Notice>
        <Notice kind="warn" title="มีปุ่มในกล่อง" quiet actions={<Button variant="outline" size="sm">ดู Lot</Button>}>ข้อความสมมติ</Notice>
        <Part title="สถานะและรายละเอียดตัวอย่าง">
          <div className="flex flex-wrap gap-2">
            <StatusBadge kind="done">ใช้ได้ (สมมติ)</StatusBadge>
            <StatusBadge kind="warn">หมดอายุ (สมมติ)</StatusBadge>
            <StatusBadge kind="block">หมดอายุ ห้ามขาย (สมมติ)</StatusBadge>
            <StatusBadge kind="unknown">ไม่ทราบวันหมดอายุ (สมมติ)</StatusBadge>
          </div>
          <List rows={[['ชื่อ', 'สมมติ ค้าส่งยา'], ['โทร', UNKNOWN]]} />
        </Part>
        <Empty icon={Printer} action={<Button variant="outline">ตั้งค่าเครื่องพิมพ์</Button>}>ยังไม่มีเครื่องพิมพ์</Empty>
        <DataTable label="Lot ตัวอย่าง" columns={columns} rows={items} rowKey={(item) => item.id} selected={selected} onSelect={setSelected} />
        <DataTable label="ตารางกว้าง" columns={wide} rows={items} rowKey={(item) => item.id} />
        <DataTable label="ตารางว่าง" columns={columns} rows={[]} rowKey={(item) => item.id} />
      </Page>

      {open === 'pin' && <PinSample onClose={close} />}
      {open === 'plain' && <ConfirmDialog title="ยกเลิกบิลตัวอย่าง?" description="บิลเดิมยังดูได้" confirm="ยกเลิกบิล คืน 135.00" cancel="ไม่ยกเลิก" {...same} />}
      {open === 'reason' && <ConfirmDialog title="ยกเลิกบิลตัวอย่าง?" confirm="ยกเลิกบิล คืน 135.00" cancel="ไม่ยกเลิก" {...same}><TextField label="เหตุผล" name="reason" required /></ConfirmDialog>}
      {open === 'choice' && <ConfirmDialog title="คืนเงินตัวอย่าง" confirm="คืนเงิน 90.00" {...same}>{choices}</ConfirmDialog>}
      {open === 'slow' && <ConfirmDialog title="บันทึกตัวอย่าง?" confirm="บันทึก" {...same}><TextField label="เหตุผล" />{choices}</ConfirmDialog>}
      {open === 'sheet' && (
        <Sheet open onOpenChange={close}>
          <SheetContent aria-label="แผงตัวอย่าง" className="samples-bar on-plum">
            <IconButton label="ปิดแผง" onBar onClick={close}><X /></IconButton>
            <a href="#top">ลิงก์ในแผง</a>
          </SheetContent>
        </Sheet>
      )}
    </main>
  )
}
