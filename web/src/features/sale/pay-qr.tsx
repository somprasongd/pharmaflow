import qrcode from 'qrcode-generator'
import { useEffect, useMemo, useRef, useState } from 'react'
import { isPromptPayId, promptPayText } from '@/local/promptpay'
import type { PayChannel } from '@/local/sale-data'
import { Button } from '@/ui/button'
import { bahtOf } from '@/ui/money'
import { Notice, StatusBadge } from '@/ui/notice'

/** What an app of a bank needs around the code, in dots. */
const margin = 4
/** Black on white in every theme: some apps read no other. */
function QrCode({ text, label }: { text: string; label: string }) {
  const { size, dots } = useMemo(() => {
    const code = qrcode(0, 'M')
    code.addData(text)
    code.make()
    const all = Array.from({ length: code.getModuleCount() }, (_, i) => i)
    return { size: all.length + 2 * margin, dots: all.flatMap((y) => all.filter((x) => code.isDark(y, x)).map((x) => `M${x + margin} ${y + margin}h1v1h-1z`)).join('') }
  }, [text])
  return <svg role="img" aria-label={label} viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges" className="size-full"><rect width={size} height={size} className="fill-qr-surface" /><path d={dots} className="fill-qr" /></svg>
}

/** In milliseconds. Whoever types an amount is done with it after so long, or when they leave the field. */
export const doneTyping = 500
/** Which way has an amount that somebody may not be done with: half of one must not be there to scan. */
export function useTyping() {
  const [typing, setTyping] = useState<number>()
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  function done() {
    clearTimeout(timer.current)
    setTyping(undefined)
  }
  function begin(key: number) {
    clearTimeout(timer.current)
    setTyping(key)
    timer.current = setTimeout(done, doneTyping)
  }
  return { typing, begin, done }
}

const right = (id: string | null | undefined) => (id && isPromptPayId(id) ? id : null)

interface PromptPayQrProps {
  /** As it was when the page to pay on was opened. */
  channel: PayChannel
  /** Those of the shop as this device knows them now. */
  now: readonly PayChannel[]
  /** Null: not an amount that can be paid. */
  satang: number | null
  isTyping: boolean
  /** Only one at a time, or the buyer may scan the wrong one. */
  isShown: boolean
  /** Somebody pressed to take the money, so nobody may pay again. */
  isPressed: boolean
  mayManageShop: boolean
  onShow: () => void
}
/** To whom the money of one way to pay goes. It never becomes another code by itself, as the buyer may be scanning it: whoever sells hears of it first. */
export function PromptPayQr({ channel: { name, method, promptpayId: before }, now, satang, isTyping, isShown, isPressed, mayManageShop, onShow }: PromptPayQrProps) {
  const channel = now.find((each) => each.name === name && each.method === method)
  const known = right(channel?.promptpayId)
  /** The number that the code is of. */
  const [id, setId] = useState(known ?? right(before))
  if (!id) {
    if (known) setId(known)
    return mayManageShop && <p className="text-sm text-muted-foreground">ไม่มี QR เพราะยังไม่มีเลขพร้อมเพย์ที่ใช้ได้ ตั้งได้ที่ “ร้าน เครื่อง และระบบ” หมวดการขาย</p>
  }
  const news = known === id ? null : !channel ? 'ช่องทางนี้เลิกใช้หรือเปลี่ยนชื่อแล้ว' : known ? 'เลขพร้อมเพย์เพิ่งเปลี่ยน' : 'เลขพร้อมเพย์ถูกเอาออกแล้ว'
  if (!isShown) return <div className="flex flex-wrap items-center gap-2">{news && <StatusBadge kind="warn">{news}</StatusBadge>}<Button variant="outline" onClick={onShow}>แสดง QR ช่องทางนี้</Button></div>
  const text = satang === null || isTyping ? null : promptPayText(id, satang)
  return (
    // Beside the dialog where there is room, so that the button to pay stays where it is. As high whatever is in it.
    <div role="group" aria-label={`QR ของ ${name}`} className="flex flex-col items-center gap-2 text-center lg:absolute lg:right-full lg:bottom-0 lg:mr-3 lg:w-70 lg:rounded-xl lg:bg-popover lg:p-5 lg:shadow-overlay">
      <div className="flex size-60 flex-col justify-center">
        {isPressed ? <p role="status">ซ่อน QR แล้วเพราะกดรับเงินไปแล้ว อย่าให้ลูกค้าสแกนซ้ำ ถ้ายังไม่ได้จ่าย กลับไปที่บิลแล้วรับเงินใหม่</p>
          : news ? <div className="text-left"><Notice kind="warn" title={news} actions={known && <Button variant="outline" onClick={() => { setId(known); onShow() }}>แสดง QR ของเลขใหม่</Button>}>เอา QR เดิมออกแล้ว ถ้าลูกค้าสแกนไปก่อน ดูว่าเงินเข้าบัญชีใด</Notice></div>
            : text ? <QrCode text={text} label={`QR พร้อมเพย์ ${name} ${bahtOf(satang!)} บาท`} />
              : <p>{satang === null ? 'ใส่ยอดของช่องทางนี้ให้ถูกก่อน จึงมี QR' : 'QR ขึ้นเมื่อพิมพ์ยอดเสร็จ'}</p>}
      </div>
      <p className="max-w-full font-semibold wrap-anywhere max-lg:hidden">{name}</p>
      <p className="font-display text-amount font-semibold text-link tabular-nums">{text && !news && !isPressed ? bahtOf(satang!) : '–'}</p>
      <p className="text-sm text-muted-foreground">พร้อมเพย์ลงท้าย {(news && known ? known : id).slice(-4)}</p>
    </div>
  )
}
