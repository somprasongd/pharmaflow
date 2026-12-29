import { Printer, X } from 'lucide-react'
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal, flushSync } from 'react-dom'
import type { KeptBill } from '@/local/bill'
import type { Here } from '@/local/origin'
import { keepPaper, keptPaper, receiptStore, type Found, type PaperSize } from '@/local/receipt'
import { openStore } from '@/local/store'
import { Button, IconButton } from '@/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/ui/dialog'
import { Notice } from '@/ui/notice'
import { RadioGroup, RadioGroupItem } from '@/ui/radio-group'
import { receiptOf, type NoReceipt, type Receipt } from './receipt-words'
import { useStray } from './use-scans'

// The receipt of a bill that is still on this device, on the screen and on paper, through the page to print on of the browser (test/scenarios/BIL-02.md).

/** In mm. side: most printers leave that much white on each side. */
const sizes: Record<PaperSize, { name: string; width: number; side: number; text: string }> = {
  80: { name: '80 มม.', width: 80, side: 4, text: '9.5pt' }, 58: { name: '58 มม.', width: 58, side: 5, text: '8pt' }, a4: { name: 'A4', width: 210, side: 12, text: '11pt' },
}
const noReceipt: Record<NoReceipt | 'none' | 'unread', [kind: 'block' | 'warn' | 'unknown', title: string, text: string]> = {
  vat: ['block', 'ออกใบเสร็จของบิลนี้ไม่ได้', 'ร้านจด VAT หรือบิลไม่ได้บอกว่าจดหรือไม่ ต้องออกเป็นใบกำกับภาษี ซึ่งโปรแกรมรุ่นนี้ยังทำไม่ได้ · บิลขายแล้วตามปกติ'],
  sums: ['block', 'ออกใบเสร็จของบิลนี้ไม่ได้', 'ยอดในบิลที่เก็บไว้รวมกันไม่ตรง ให้เจ้าของร้านดูบิลนี้ในหน้าบิลก่อน'],
  none: ['warn', 'เครื่องนี้ยังไม่มีบิล', 'ขายก่อน แล้วเปิดใบเสร็จได้ที่นี่'],
  unread: ['unknown', 'อ่านบิลในเครื่องนี้ไม่ได้', 'จึงยังไม่มีใบเสร็จให้พิมพ์ · บิลไม่ได้หายเพราะเรื่องนี้ และขายต่อได้ ปิดหน้านี้แล้วลองใหม่'],
}

interface ReceiptDialogProps {
  /** The id of a bill, or the device whose last bill it is. */
  of: string | Here
  staffName: (id: number) => string | null
  focusAfter: () => HTMLElement | null
  onClose: () => void
  /** What was scanned over this. */
  children?: ReactNode
}
export function ReceiptDialog({ of, staffName, focusAfter, onClose, children }: ReceiptDialogProps) {
  const [found, setFound] = useState<Found>()
  const store = useRef<ReturnType<typeof receiptStore>>(undefined)
  const [asked] = useState(of)
  useEffect(() => {
    const opened = openStore()
    const its = store.current = receiptStore(opened)
    void (typeof asked === 'string' ? its.find(asked) : its.last(asked)).then((what) => { if (store.current === its) setFound(what) })
    return () => { store.current = undefined; opened.db.close() }
  }, [asked])
  const isStray = useStray()
  const receipt = found?.is === 'found' ? receiptOf(found.bill, staffName) : found?.is
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent startAtTop className="sm:max-w-[36rem]!" finalFocus={focusAfter} onKeyDown={(event) => { if (isStray(event) && (event.key === 'Enter' || event.key === ' ')) event.preventDefault() }}>
        <DialogHeader>
          <DialogTitle className="min-w-0 flex-1 text-lg font-semibold">ใบเสร็จ</DialogTitle>
          <IconButton label="ปิด" onClick={onClose}><X className="size-5" /></IconButton>
        </DialogHeader>
        {typeof receipt === 'object' && found?.is === 'found'
          ? <Printing bill={found.bill} receipt={receipt} isFirst={async (id) => { const its = store.current; const is = await its?.isFirst(id); return its && its === store.current ? is : undefined }}>{children}</Printing>
          : <div className="flex flex-col gap-3 px-5 py-4">{children}{typeof receipt === 'string' ? <Notice kind={noReceipt[receipt][0]} title={noReceipt[receipt][1]}>{noReceipt[receipt][2]}</Notice> : <p role="status">กำลังอ่านบิล…</p>}</div>}
      </DialogContent>
    </Dialog>
  )
}

/** The rule for the length of the roll. The server tells browsers to refuse a style in the page, and this is none. */
let roll: CSSStyleSheet | undefined
function setRoll(width: number, height: number) {
  if (!roll) {
    const sheet = new CSSStyleSheet()
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]
    roll = sheet
  }
  // In px of the screen, 96 to the inch. Never wider than high, or it would be printed on its side.
  const mm = Math.max(width + 1, Math.ceil((height * 25.4) / 96) + 2)
  roll.replaceSync(`@page receipt { size: ${width}mm ${mm}mm; margin: 0 }`)
}

/** False when the browser refuses. Nothing of the bill or of the page may fail with that. */
export function openPrint() {
  let isOpened = false
  const onPrint = () => { isOpened = true }
  addEventListener('beforeprint', onPrint)
  try { window.print() } catch { /* Told as refused. */ } finally { removeEventListener('beforeprint', onPrint) }
  return isOpened
}

/** isFirst: undefined when the dialog is gone. */
function Printing({ bill, receipt, isFirst, children }: { bill: KeptBill; receipt: Receipt; isFirst: (id: string) => Promise<boolean | undefined>; children: ReactNode }) {
  const [size, setSize] = useState(keptPaper)
  const [isCopy, setCopy] = useState(bill.hasReceipt !== undefined)
  /** Whether the paper has the receipt. Before the first one whoever prints from the menu of the browser would get one that is not kept. After it, it has the copy. */
  const [isOut, setOut] = useState(false)
  const [isBusy, setBusy] = useState(false)
  const [isUnsized, setUnsized] = useState(false)
  const [told, setTold] = useState<'opened' | 'refused'>()
  const sheet = useRef<HTMLDivElement>(null)
  const { name, width, side, text } = sizes[size]
  /** False when the browser refuses the rule, as an old one may. It prints all the same. */
  function fit() {
    try { if (size !== 'a4') setRoll(width, sheet.current!.offsetHeight); return true } catch { return false }
  }
  async function print() {
    setBusy(true)
    setTold(undefined)
    const first = await isFirst(bill.id)
    if (first === undefined) return
    flushSync(() => { setCopy(!first); setOut(true) })
    const hasSize = fit()
    flushSync(() => setUnsized(!hasSize))
    const isOpened = openPrint()
    // A browser that comes back at once, as on a phone, may read the paper only later, so the receipt stays there, as a copy: too much of that word is safe.
    flushSync(() => setCopy(true))
    fit()
    setTold(isOpened ? 'opened' : 'refused')
    setBusy(false)
  }
  const inside: CSSProperties = { width: `${width}mm`, padding: `${side}mm`, fontSize: text }
  return (
    <>
      <div className="flex min-h-0 flex-col gap-3 overflow-y-auto px-5 py-4">
        {children}
        {told === 'refused' && <Notice kind="warn" title="เบราว์เซอร์ไม่เปิดหน้าต่างพิมพ์">บิลยังอยู่และขายต่อได้ กดพิมพ์อีกครั้ง หรือโหลดหน้าใหม่แล้วเปิดใบเสร็จล่าสุด</Notice>}
        {isUnsized && <Notice kind="warn" title="โปรแกรมตั้งขนาดกระดาษให้ไม่ได้">เลือกกระดาษ {name} ในหน้าต่างพิมพ์เอง</Notice>}
        <DialogDescription className="text-sm text-muted-foreground">{isCopy ? 'บิลนี้อาจเคยมีใบเสร็จแล้ว ใบต่อไปจึงมีคำว่าสำเนา' : 'ใบแรกของบิลนี้ ใบต่อไปจะมีคำว่าสำเนา'}</DialogDescription>
        <RadioGroup aria-label="ขนาดกระดาษ" value={size} disabled={isBusy} onValueChange={(to) => { setSize(to as PaperSize); setOut(false); setUnsized(false); keepPaper(to as PaperSize) }}>
          {Object.entries(sizes).map(([its, { name: words }]) => <RadioGroupItem key={its} value={its}>{words}</RadioGroupItem>)}
        </RadioGroup>
        <div tabIndex={0} role="region" aria-label={`ตัวอย่างใบเสร็จ ${name}`} className="max-h-[50dvh] min-h-40 overflow-auto rounded-md border border-border bg-muted p-3">
          <div className={`mx-auto w-fit ${size === 'a4' ? '[zoom:.38] sm:[zoom:.6]' : ''}`}><div ref={sheet} style={inside} className="paper-preview"><Sheet receipt={receipt} isCopy={isCopy} /></div></div>
        </div>
      </div>
      <DialogFooter>
        <p role="status" className="mr-auto min-w-0 flex-1 basis-60 text-sm text-muted-foreground">{told === 'opened' && 'เปิดหน้าต่างพิมพ์ให้แล้ว โปรแกรมไม่รู้ว่ากระดาษออกหรือไม่ ถ้าไม่ออก ตรวจเครื่องพิมพ์ก่อน จากนั้นกดพิมพ์อีกครั้ง'}</p>
        <Button size="lg" busy={isBusy} onClick={() => void print()}><Printer className="size-5" />พิมพ์</Button>
      </DialogFooter>
      {createPortal(
        <div className={`paper ${isOut && size !== 'a4' ? 'on-roll' : ''}`}>
          {isOut ? <div style={size === 'a4' ? { fontSize: text } : inside}><Sheet receipt={receipt} isCopy={isCopy} /></div> : <p>ยังไม่ใช่ใบเสร็จ กดปุ่ม “พิมพ์” ในหน้าใบเสร็จของโปรแกรม</p>}
        </div>, document.body)}
    </>
  )
}

/** The same on every paper, and the same for a program that prints without the browser later. Black on white, as a printer of receipts has no other colours. */
function Sheet({ receipt: { shop, about, facts, lines, sums }, isCopy }: { receipt: Receipt; isCopy: boolean }) {
  const row = 'flex justify-between gap-x-3'
  const rule = 'mt-[.5em] border-t border-dashed border-current pt-[.5em]'
  return (
    <div className="leading-normal wrap-anywhere tabular-nums">
      <div className="text-center">
        <p className="text-[1.3em] font-semibold">{shop}</p>
        {about.map((each) => <p key={each}>{each}</p>)}
        <p className="mt-[.5em] text-[1.15em] font-semibold">ใบเสร็จรับเงิน</p>
        {isCopy && <p className="font-semibold">สำเนา</p>}
      </div>
      <dl className={rule}>{facts.map(([name, value]) => <div key={name} className={row}><dt className="shrink-0">{name}</dt><dd className="text-right">{value}</dd></div>)}</dl>
      <ul className={rule}>
        {lines.map(({ name, qty, price, amount }, i) => (
          <li key={i} className="mb-[.3em] break-inside-avoid">
            <p>{name}</p>
            <p className={row}><span>{qty}{price && ` × ${price}`}</span><span className="shrink-0">{amount}</span></p>
          </li>
        ))}
      </ul>
      <dl className={rule}>{sums.map(({ name, value, isMain }, i) => <div key={i} className={`${row} break-inside-avoid ${isMain ? 'text-[1.15em] font-semibold' : ''}`}><dt>{name}</dt><dd className="shrink-0">{value}</dd></div>)}</dl>
    </div>
  )
}

/** The receipt of the last bill, also after the page was loaded again. */
export function LastReceipt({ till, staffName, onOpen, children }: { till: Here; onOpen: () => void } & Pick<ReceiptDialogProps, 'staffName' | 'children'>) {
  const [isOpen, setOpen] = useState(false)
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => { onOpen(); setOpen(true) }}>ใบเสร็จล่าสุด</Button>
      {isOpen && <ReceiptDialog of={till} staffName={staffName} focusAfter={() => document.querySelector<HTMLElement>('[role=combobox]')} onClose={() => setOpen(false)}>{children}</ReceiptDialog>}
    </>
  )
}
