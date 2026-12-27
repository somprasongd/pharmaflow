import { useQuery } from '@tanstack/react-query'
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { Device, PersonToUnlock, Problem } from '@/api/api.gen.schemas'
import { getListDevicesQueryKey, listDevices, renameDevice, revokeDevice } from '@/api/org'
import { inTime } from '@/ui/attempt'
import { Button } from '@/ui/button'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { columnsOf, DataTable } from '@/ui/data-table'
import { formatDateTime } from '@/ui/dates'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/ui/dialog'
import { TextField } from '@/ui/form-fields'
import { Notice } from '@/ui/notice'
import { UNKNOWN } from '@/ui/unknown'
import { OwnerDialog } from './owner-dialog'
import { passwordHash } from './owner-password'
import { failureOf, loaded, type Failure } from './shop-form'

/**
 * hold: while this is on, a device that is signed out does not go to the sign-in screen: there is something to read first.
 * tellLost: whether this device was to be revoked and nobody knows the result, for the sign-in screen to say so.
 */
export const HoldSignIn = createContext<{ hold: (on: boolean) => void; tellLost: (isLost: boolean) => void }>({ hold: () => {}, tellLost: () => {} })

const named = ({ code, name }: Pick<Device, 'code' | 'name'>) => `เครื่อง ${code} · ${name}`

/** What is open: a dialog about this device as it was then. people: who has to change their PIN, of a device that was revoked before. */
type Asking = { about: 'rename' | 'revoke' | 'people'; device: Device }
/** What to do after revoking. people is undefined when the device that asks is out and its answer was lost. */
type After = { about: 'after'; device: Device; people?: PersonToUnlock[]; reason?: string }
type Open = (next: Asking) => void

/** The register. Only for who may manage the shop: the server refuses anybody else. */
export function Devices() {
  const { data, error, isFetching, refetch } = useQuery({ queryKey: [...getListDevicesQueryKey(), 'register'], queryFn: () => loaded(listDevices(inTime())), retry: false, networkMode: 'always' })
  const [open, setOpen] = useState<Asking | After>()
  const [done, setDone] = useState('')
  const [isSending, setSending] = useState(false)
  const [inUse, revoked] = useMemo(() => {
    const show: Open = (next) => { setDone(''); setOpen(next) }
    return [columnsInUse(show), columnsRevoked(show)]
  }, [])

  const { hold, tellLost } = useContext(HoldSignIn)
  const isHeld = !!open?.device.isThis && (open.about === 'after' || (open.about === 'revoke' && isSending))
  useEffect(() => {
    if (!isHeld) return
    hold(true)
    return () => hold(false)
  }, [isHeld, hold])

  /** The device as the server has it now, or undefined. isOut: the server does not know the device that asks any more. */
  async function reload(id: number) {
    const answer = await refetch()
    return { now: answer.isSuccess ? answer.data.find((each) => each.id === id) : undefined, isOut: answer.error?.cause === 'signed_out' }
  }
  const close = () => setOpen(undefined)
  const gone = data?.filter((each) => each.revoked) ?? []

  return (
    <>
      <p role="status" className="text-sm text-muted-foreground empty:absolute">{done}</p>
      {!data && !error && <p role="status" className="text-muted-foreground">กำลังโหลด…</p>}
      {error && <Notice kind="warn" title={error.message} actions={<Button variant="outline" busy={isFetching} onClick={() => void refetch()}>ลองใหม่</Button>}>โหลดรายการเครื่องไม่ได้</Notice>}
      {data && !error && <DataTable label="เครื่องที่ใช้ได้" columns={inUse} rows={data.filter((each) => !each.revoked)} rowKey={({ id }) => `${id}`} />}
      {!error && gone.length > 0 && (
        <>
          <h3 className="font-display font-semibold">เพิกถอนแล้ว</h3>
          <DataTable label="เครื่องที่เพิกถอนแล้ว" columns={revoked} rows={gone} rowKey={({ id }) => `${id}`} />
        </>
      )}
      {open?.about === 'rename' && <Rename device={open.device} onReload={async () => (await reload(open.device.id)).now} onDone={(what) => { setDone(what); close() }} onCancel={close} />}
      {(open?.about === 'revoke' || open?.about === 'people') && (
        <Revoke
          about={open.about}
          device={open.device}
          onReload={async () => {
            const found = await reload(open.device.id)
            if (open.device.isThis) tellLost(!found.isOut)
            return found
          }}
          onBusy={setSending}
          onDone={(people, reason) => {
            tellLost(false)
            setOpen({ about: 'after', device: open.device, people, reason })
            if (!open.device.isThis) void refetch()
          }}
          onCancel={close}
        />
      )}
      {open?.about === 'after' && <AfterRevoke {...open} now={data?.find(({ id }) => id === open.device.id)?.revoked} isOnly={!data?.some((each) => each.id !== open.device.id && !each.revoked)} onClose={close} />}
    </>
  )
}

const row = columnsOf<Device>()
const nameOnly = <span className="sr-only">ทำอะไรได้</span>
const columnsInUse = (open: Open) => row.columns([
  row.accessor((device) => named(device), { id: 'name', header: 'เครื่อง', cell: ({ row: { original }, getValue }) => <span className="wrap-anywhere">{getValue()}{original.isThis && <> <span className="inline-block">(เครื่องนี้)</span></>}</span> }),
  row.accessor('lastSeenAt', { header: 'ใช้ล่าสุด', cell: ({ getValue }) => formatDateTime(getValue()) }),
  row.accessor(({ signedIn }) => (signedIn ? 'เข้าใช้ร้านอยู่' : 'ไม่ได้เข้าใช้ร้าน'), { id: 'state', header: 'สถานะ' }),
  row.display({ id: 'actions', header: () => nameOnly, cell: ({ row: { original: device } }) => (
    <span className="flex justify-end gap-2">
      <Button variant="outline" size="sm" aria-label={`แก้ชื่อ ${named(device)}`} onClick={() => open({ about: 'rename', device })}>แก้ชื่อ</Button>
      <Button variant="outline" size="sm" aria-label={`เพิกถอน ${named(device)}`} onClick={() => open({ about: 'revoke', device })}>เพิกถอน</Button>
    </span>
  ) }),
])
const columnsRevoked = (open: Open) => row.columns([
  row.accessor((device) => named(device), { id: 'name', header: 'เครื่อง', cell: ({ getValue }) => <span className="wrap-anywhere">{getValue()}</span> }),
  row.accessor(({ revoked }) => revoked?.at, { id: 'at', header: 'เพิกถอนเมื่อ', cell: ({ getValue }) => formatDateTime(getValue() ?? null) }),
  row.accessor(({ revoked }) => revoked?.by, { id: 'by', header: 'โดย' }),
  row.accessor(({ revoked }) => revoked?.reason, { id: 'reason', header: 'เหตุผล', cell: ({ getValue }) => <span className="wrap-anywhere">{getValue()}</span> }),
  row.display({ id: 'people', header: () => nameOnly, cell: ({ row: { original: device } }) => <Button variant="outline" size="sm" aria-label={`ดูคนที่ต้องเปลี่ยน PIN ${named(device)}`} onClick={() => open({ about: 'people', device })}>ใครต้องเปลี่ยน PIN</Button> }),
])

type RenameProps = { device: Device; onReload: () => Promise<Device | undefined>; onDone: (what: string) => void; onCancel: () => void }

function Rename({ device, onReload, onDone, onCancel }: RenameProps) {
  const [name, setName] = useState(device.name)
  // What this person was told of last. A newer name is never overwritten without a word.
  const [seen, setSeen] = useState(device)
  const [failure, setFailure] = useState<Failure>()
  /** The version that was sent with a save that nobody knows the result of. */
  const unsure = useRef<number>(undefined)

  async function save() {
    setFailure(undefined)
    let { version } = seen
    const send = () => renameDevice(device.id, { version, name }, inTime()).catch(() => undefined)
    let answer = await send()
    let now = await onReload()
    // The colour mode has the same version. When the name is still the one on the screen, nobody else changed it,
    // unless a save of ours may have come in between.
    if (answer?.status === 409 && unsure.current !== version && now && !now.revoked && now.name === seen.name && now.version !== version) {
      version = now.version
      answer = await send()
      now = await onReload()
    }
    const isSaved = !!answer && answer.status < 300
    const problem = answer?.data as Partial<Problem> | undefined
    const isLost = !isSaved && !problem?.message
    if (isSaved || (isLost && now?.name === name.normalize('NFC').trim().replace(/\s+/g, ' '))) return onDone(`เปลี่ยนชื่อแล้ว: ${named(now ?? { code: device.code, name: name.trim() })}`)
    const failed = failureOf(['name'], problem, unsure.current === version)
    if (isLost) unsure.current = version
    if (failed.isOld && now) setSeen(now)
    if (failed.isOld) failed.lines = [now ? `ตอนนี้ชื่อ “${now.name}” กดบันทึกอีกครั้งถ้าจะเปลี่ยนเป็นชื่อที่พิมพ์ไว้` : 'โหลดชื่อตอนนี้ไม่ได้ กดบันทึกอีกครั้งเพื่อลองใหม่']
    setFailure(failed)
  }
  return (
    <ConfirmDialog title={`แก้ชื่อ เครื่อง ${device.code}`} description="ชื่อที่คนในร้านเรียก เช่น หน้าร้าน รหัสเครื่องไม่เปลี่ยน" confirm="บันทึกชื่อ" cancel="ไม่บันทึก" onConfirm={save} onCancel={onCancel}>
      <TextField label="ชื่อเครื่อง" autoComplete="off" value={name} onChange={setName} error={failure?.fields.name} />
      {failure && !failure.fields.name && <Notice kind="block" title={failure.title}>{failure.lines.map((line) => <p key={line}>{line}</p>)}</Notice>}
    </ConfirmDialog>
  )
}

type RevokeProps = {
  about: 'revoke' | 'people'
  device: Device
  onReload: () => Promise<{ now?: Device; isOut: boolean }>
  onBusy: (isBusy: boolean) => void
  /** Without people: this device is out, and nobody knows more. */
  onDone: (people?: PersonToUnlock[], reason?: string) => void
  onCancel: () => void
}

/** The server gives the same people again for a device that was revoked before, and changes nothing then. */
function Revoke({ about, device, onReload, onBusy, onDone, onCancel }: RevokeProps) {
  const [reason, setReason] = useState('')
  const isAgain = about === 'people'
  const confirm = isAgain ? 'ดูรายชื่อ' : `เพิกถอนเครื่อง ${device.code}`

  async function onLost() {
    const { now, isOut } = await onReload()
    if (isOut && device.isThis) onDone()
    return now?.revoked
      ? <Notice kind="warn" title="เครื่องนี้ถูกเพิกถอนแล้ว แต่ไม่ได้รายชื่อคนที่ต้องเปลี่ยน PIN">กด “{confirm}” อีกครั้งเพื่อขอรายชื่อ เหตุผลและเวลาเดิมไม่เปลี่ยน</Notice>
      : <Notice kind="unknown" title="ไม่ได้คำตอบจากเซิร์ฟเวอร์ จึงไม่ทราบว่าเพิกถอนแล้วหรือยัง">ตรวจว่าเครื่องที่คุณใช้ต่อกับเซิร์ฟเวอร์อยู่ แล้วกด “{confirm}” อีกครั้ง กดซ้ำได้ ไม่มีผลสองครั้ง</Notice>
  }
  return (
    <OwnerDialog
      title={isAgain ? `ใครต้องเปลี่ยน PIN: ${named(device)}` : `เพิกถอน ${named(device)}`}
      description={isAgain ? 'ใส่บัญชีของเจ้าของสาขานี้เพื่อดูรายชื่อ เครื่องนี้เพิกถอนไปแล้ว การดูไม่เปลี่ยนอะไร' : (
        <>
          <strong>ทำแล้วเอาคืนไม่ได้</strong> {device.isThis ? 'นี่คือเครื่องที่คุณใช้อยู่ คุณจะออกจากร้านทันที' : 'คนที่ใช้เครื่องนี้อยู่จะออกจากร้านทันที'} งานที่ทำค้างไว้บนจอนั้นหาย ถ้าจะใช้เครื่องนี้อีก ต้องตั้งเป็นเครื่องใหม่ · ใส่บัญชีของเจ้าของสาขานี้เพื่อยืนยัน
        </>
      )}
      confirm={confirm}
      request={async (account) => {
        const answer = await revokeDevice(device.id, { ...account, reason: isAgain ? device.revoked?.reason || 'ดูรายชื่อ' : reason }, inTime())
        // The same code for both: the server does not say which.
        if (answer.status !== 200 && answer.data.code === 'forbidden') answer.data.message = 'บัญชีนี้ไม่ใช่เจ้าของสาขานี้ หรือคุณไม่มีสิทธิ์จัดการร้านแล้ว ใช้บัญชีของเจ้าของสาขานี้'
        return answer
      }}
      onDone={({ status, data }) => { if (status === 200) onDone(data.changePin, isAgain ? undefined : reason) }}
      onCancel={onCancel}
      onBusy={onBusy}
      onLost={isAgain ? undefined : onLost}
      reason={isAgain ? undefined : { value: reason, onChange: setReason, hint: 'เช่น เครื่องหาย · เก็บไว้ตลอดและแก้ไม่ได้ จึงห้ามใส่ข้อมูลลูกค้า' }}
    />
  )
}

/** The server also drops what cannot be seen, so only the letters and digits tell whether two reasons are the same. */
const letters = (text: string) => text.normalize('NFKC').replace(/[^\p{L}\p{M}\p{N}]/gu, '')

/** The dialog stays: what it lists is shown once. */
const newWindow = (href: string, text: string) => <a href={href} target="_blank" className="text-link underline underline-offset-3">{text} (เปิดหน้าต่างใหม่)</a>

type AfterRevokeProps = Omit<After, 'about'> & { /** What the list says by now. */ now?: Device['revoked']; /** The shop has no other device. */ isOnly: boolean; onClose: () => void }

/** Only its button closes it: the names are nowhere in the browser, and asking again takes the password. */
function AfterRevoke({ device, people, reason, now, isOnly, onClose }: AfterRevokeProps) {
  const isOther = !!now?.reason && !!reason && letters(now.reason) !== letters(reason)
  return (
    <Dialog key="after" open>
      <DialogContent startAtTop>
        <DialogHeader>
          <DialogTitle className="min-w-0 flex-1 text-lg font-semibold wrap-anywhere">{people ? 'เพิกถอนแล้ว' : 'ออกจากร้านแล้ว'}: {named(device)}</DialogTitle>
        </DialogHeader>
        <div role="region" aria-label="สิ่งที่ต้องทำต่อ" tabIndex={0} className="flex min-h-0 flex-col gap-3 overflow-y-auto px-5 py-4 -outline-offset-2">
          {now && <p className="text-md text-muted-foreground wrap-anywhere">{isOther && <strong className="block text-foreground">มีคนเพิกถอนเครื่องนี้ไปก่อนแล้ว บันทึกเดิมไม่เปลี่ยน</strong>}{formatDateTime(now.at)} โดย {now.by ?? UNKNOWN} · เหตุผล: {now.reason ?? UNKNOWN}</p>}
          {!people && <DialogDescription>เครื่องนี้ออกจากร้านแล้ว แต่ไม่ได้คำตอบว่าเพิกถอนสำเร็จหรือไม่ และไม่ได้รายชื่อคนที่ต้องเปลี่ยน PIN ให้เข้าใช้ร้านอีกครั้งที่เครื่องใดก็ได้ แล้วดูที่ ร้าน เครื่อง และระบบ หมวดเครื่องขาย</DialogDescription>}
          {people?.length === 0 && <DialogDescription>ไม่มีใครต้องเปลี่ยน PIN เพราะไม่มีพนักงานที่ยังใช้งานอยู่เคยใส่ PIN ที่เครื่องนี้</DialogDescription>}
          {!!people?.length && (
            <>
              <DialogDescription><strong>{people.length} คนนี้ต้องเปลี่ยน PIN</strong> เพราะเคยใส่ PIN ที่เครื่องนี้ จดไว้ก่อนปิด รายชื่อนี้ไม่บอกว่าใครเปลี่ยนแล้ว</DialogDescription>
              <ul className="list-disc pl-6 font-semibold wrap-anywhere">{people.map(({ id, name }) => <li key={id}>{name}</li>)}</ul>
              <p>{isOnly ? 'เข้าใช้ร้านที่เครื่องนี้ใหม่ก่อน แล้วให้แต่ละคนปลดล็อก' : 'ให้แต่ละคนปลดล็อกเครื่องอื่นของร้าน'} กดชื่อตัวเองมุมบน แล้วเลือก “เปลี่ยน PIN” · คนที่ลืม PIN เดิม ให้เจ้าของออกรหัสตั้ง PIN ที่{device.isThis ? 'หน้าพนักงาน' : newWindow('/settings/staff', 'หน้าพนักงาน')} · คนที่เลิกทำสาขานี้แล้ว เปลี่ยนที่สาขาที่ยังทำอยู่</p>
            </>
          )}
          {people && <p><strong className="block">รหัสผ่านของเจ้าของ</strong>ถ้าเจ้าของคนใดเคยพิมพ์รหัสผ่านที่เครื่องนี้ ให้เจ้าของคนนั้นเปลี่ยนรหัสผ่าน{device.isThis ? ` โดย${isOnly ? 'เข้าใช้ร้านที่เครื่องนี้ใหม่' : 'ใช้เครื่องอื่นของร้าน'} แล้วไปที่หน้า “ร้าน เครื่อง และระบบ” หมวดเครื่องขาย` : <>ที่{newWindow(`/settings/shop${passwordHash}`, 'รหัสผ่านของเจ้าของ')}</>} · ถ้าใช้รหัสเดียวกันที่อื่น ให้เปลี่ยนที่นั่นด้วย</p>}
        </div>
        <DialogFooter><Button onClick={onClose}>{!people ? 'ไปหน้าเข้าใช้ร้าน' : people.length ? 'จดแล้ว ปิดรายชื่อ' : 'ปิด'}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
