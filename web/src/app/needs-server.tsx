import { CloudOff, KeyRound } from 'lucide-react'
import { useAttempt } from '@/ui/attempt'
import { Button } from '@/ui/button'
import { Empty } from '@/ui/empty'
import { Page } from '@/ui/page'
import { PinPad } from '@/ui/pin-pad'
import type { Server } from './gate'
import { navigate } from './location'

/** For whoever this device let in by itself, in place of a page that only the server can fill. With their PIN the page opens. */
export function NeedsServer({ title, name, maySell, server: { isAway, onPin }, onLock }: { title?: string | undefined; name: string; maySell: boolean; server: Server; onLock: () => void }) {
  const attempt = useAttempt()
  return (
    <Page {...(title && { title })}>
      <Empty icon={isAway ? CloudOff : KeyRound} action={maySell ? <Button variant="outline" onClick={() => navigate('/sale')}>ไปหน้าขาย</Button> : <Button variant="outline" onClick={onLock}>สลับคน</Button>}>
        <p className="font-semibold">{isAway ? 'หน้านี้ต้องใช้เซิร์ฟเวอร์ ซึ่งตอนนี้ติดต่อไม่ได้' : 'ต่อเซิร์ฟเวอร์ได้แล้ว ใส่ PIN เพื่อเปิดหน้านี้'}</p>
        <p>{maySell ? 'ขายต่อได้ที่หน้าขาย ของในตะกร้ายังอยู่' : 'คุณไม่มีสิทธิ์ขาย จึงทำอะไรที่เครื่องนี้ไม่ได้จนกว่าจะใส่ PIN กับเซิร์ฟเวอร์ ให้คนที่มีสิทธิ์ขายสลับเข้ามาขายต่อได้'}</p>
      </Empty>
      {!isAway && <PinPad label={`PIN 6 หลักของ ${name}`} attempt={attempt} onFull={async (pin) => { await attempt.send(() => onPin!(pin)) }} />}
    </Page>
  )
}
