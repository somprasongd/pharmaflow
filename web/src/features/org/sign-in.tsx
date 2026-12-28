import { useState } from 'react'
import type { ShopToSignIn } from '@/api/api.gen.schemas'
import { signInDevice } from '@/api/org'
import { Refused, useAttempt, wrongWith } from '@/ui/attempt'
import { Button } from '@/ui/button'
import { CheckboxField, SelectField, TextField } from '@/ui/form-fields'
import { Notice } from '@/ui/notice'
import { Saving } from '@/ui/saving'
import { AccountFields } from './account-fields'

const NEW = 'new'
const nothing = { shopId: '', device: '', newDevice: '', takeOver: false }

/** Makes this browser a device of the shop. The server says which shops and devices there are once the password is right. */
export function SignIn({ onTry, onDone }: { /** Just before the server is asked. */ onTry?: () => Promise<unknown>; /** As which device. Null: one that is new. */ onDone: (till: { shopId: number | null; deviceId: number | null }) => Promise<void> }) {
  const [account, setAccount] = useState({ login: '', password: '' })
  const [shops, setShops] = useState<ShopToSignIn[]>()
  const [choice, setChoice] = useState(nothing)
  // Somebody signed in as this device after the list was made.
  const [takenSince, setTakenSince] = useState('')
  const { send, refusal, setRefusal, busy, secondsLeft } = useAttempt()

  const shop = shops?.length === 1 ? shops[0] : shops?.find(({ id }) => `${id}` === choice.shopId)
  const device = shop?.devices.find(({ id }) => `${id}` === choice.device)
  const isInUse = !!device && (device.inUse || takenSince === choice.device)
  const missing = missingWords()
  function missingWords() {
    if (!shops) return
    if (!shop) return 'เลือกสาขาก่อน'
    if (!choice.device) return 'เลือกเครื่องก่อน'
    if (choice.device === NEW && !choice.newDevice.trim()) return 'ตั้งชื่อเครื่องก่อน'
    if (isInUse && !choice.takeOver) return 'ยืนยันการแทนที่ก่อน'
  }

  async function submit() {
    if (missing) return
    const refused = await send(async () => {
      await onTry?.()
      const answer = await signInDevice({
        ...account,
        shopId: shop?.id ?? null,
        deviceId: device?.id ?? null,
        newDevice: choice.device === NEW ? choice.newDevice : null,
        takeOver: isInUse && choice.takeOver,
      })
      if (answer.status === 204) await onDone({ shopId: shop?.id ?? null, deviceId: device?.id ?? null })
      if (answer.status === 200) {
        setShops(answer.data)
        setChoice(nothing)
      }
      return answer
    })
    if (refused?.code === 'device_in_use') {
      setTakenSince(choice.device)
      setChoice({ ...choice, takeOver: false })
    }
  }
  function choose(change: Partial<typeof nothing>) {
    if (!secondsLeft) setRefusal(undefined)
    setChoice({ ...choice, ...change })
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={(event) => { event.preventDefault(); void submit() }}>
      <div>
        <h1 className="text-2xl font-semibold">เข้าใช้ร้าน</h1>
        <p className="text-sm text-muted-foreground">ทำครั้งเดียวต่อเครื่อง หลังจากนี้พนักงานสลับกันด้วย PIN</p>
      </div>
      <Saving value={busy}>
        <AccountFields value={account} refusal={refusal} onChange={(next) => { setAccount(next); setShops(undefined); setChoice(nothing); setTakenSince('') }} />
        {shops && shops.length > 1 && (
          <SelectField label="สาขา" value={choice.shopId} onChange={(shopId) => choose({ ...nothing, shopId })} options={[['', 'เลือกสาขา'], ...shops.map(({ id, name }): [string, string] => [`${id}`, name])]} error={wrongWith(refusal, 'shopId')} />
        )}
        {shop && (
          <SelectField
            label="เครื่องนี้คือ"
            value={choice.device}
            onChange={(chosen) => choose({ device: chosen, takeOver: false })}
            options={[['', 'เลือกเครื่อง'], ...shop.devices.map(({ id, code, name, inUse }): [string, string] => [`${id}`, `เครื่อง ${code} · ${name}${inUse ? ' · มีเบราว์เซอร์ใช้อยู่' : ''}`]), [NEW, 'เครื่องใหม่']]}
            error={wrongWith(refusal, 'deviceId')}
          />
        )}
        {choice.device === NEW && <TextField label="ชื่อเครื่องใหม่" hint="ชื่อที่คนในร้านเรียก เช่น หน้าร้าน" value={choice.newDevice} onChange={(newDevice) => choose({ newDevice })} error={wrongWith(refusal, 'newDevice')} />}
        {isInUse && (
          <Notice kind="warn" title="มีเบราว์เซอร์อื่นเข้าใช้เป็นเครื่องนี้อยู่" actions={<CheckboxField label="แทนที่เบราว์เซอร์นั้น" checked={choice.takeOver} onChange={(takeOver) => choose({ takeOver })} />}>
            แทนที่แล้วเบราว์เซอร์นั้นใช้ไม่ได้ทันที ถ้าเป็นคนละเครื่องกัน ให้เลือกเครื่องใหม่
          </Notice>
        )}
      </Saving>
      {refusal?.code !== 'device_in_use' && <Refused refusal={refusal} secondsLeft={secondsLeft} shown={['login', 'password', ...(shops ? ['deviceId'] : []), ...(choice.device === NEW ? ['newDevice'] : [])]} />}
      <Button type="submit" variant="action" busy={busy} disabledReason={missing}>{shops ? 'เข้าใช้' : 'ต่อไป'}</Button>
    </form>
  )
}
