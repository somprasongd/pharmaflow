import { roundCash } from '@pharmaflow/rules'
import { useQuery } from '@tanstack/react-query'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { PayChannel, PayChannelToSave, PayMethod, Problem } from '@/api/api.gen.schemas'
import { getListPayChannelsQueryKey, listPayChannels, savePayChannel } from '@/api/org'
import { firstChannels } from '@/local/sale-data'
import { withDigits } from '@/ui/answers'
import { inTime } from '@/ui/attempt'
import { Button } from '@/ui/button'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { columnsOf, DataTable } from '@/ui/data-table'
import { CheckboxField, RadioField, TextField } from '@/ui/form-fields'
import { bahtOf } from '@/ui/money'
import { Notice } from '@/ui/notice'
import { failureOf, loaded, wrongHere, type Failure } from './shop-form'
import { NoRight } from './shop-page'

// How cash is rounded, and what the shop calls its other ways to pay (test/scenarios/PAY-05.md, from S30 on, and PAY-02.md).

export const tillsLater = 'เครื่องขายได้ค่าใหม่เมื่อดึงข้อมูลครั้งถัดไป'
/** Not of the ways to pay: a bill with one that the shop does not use any more is not checked again (BIL-01/S115). */
export const roundingLater = `${tillsLater} บิลของเครื่องที่ยังไม่ได้ค่าใหม่อาจเข้าคิวตรวจ`

/** In satang, as the server keeps it. */
const steps: [string, string][] = [['0', 'ไม่ปัด (ค่าเริ่มต้น)'], ['25', '0.25 บาท'], ['50', '0.50 บาท'], ['100', '1 บาท']]
const isStep = (value: string) => steps.some(([step]) => step === value)
export const stepName = (value: string) => steps.find(([step]) => step === value)?.[1] ?? `ค่า “${value}” ที่หน้านี้ไม่รู้จัก`

const example = 10_090
/** now: what the server has. It may be one that only a newer page knows, and is a choice of its own then. */
export function RoundingField({ now, value, onChange }: { now: string; value: string; onChange: (value: string) => void }) {
  const others = [...new Set([now, value])].filter((each) => !isStep(each))
  const cash = isStep(value) ? roundCash({ totalSatang: example, otherSatang: 0, stepSatang: Number(value) }) : null
  const about = !cash ? 'หน้านี้ไม่รู้ว่าค่านี้ปัดอย่างไร เครื่องขายรุ่นเดียวกับหน้านี้จะไม่ปัด'
    : `ตัวอย่าง: บิล ${bahtOf(example)} บาท ลูกค้าจ่ายเงินสด ${bahtOf(cash.cashSatang)} บาท${cash.roundingSatang ? ` ร้านปัดออก ${bahtOf(-cash.roundingSatang)} บาท` : ''}`
  return <RadioField label="ปัดเงินสดลงทีละ" hint={about} options={[...steps, ...others.map((each): [string, string] => [each, stepName(each)])]} value={value} onChange={onChange} />
}

const methods: [PayMethod, string][] = [['promptpay', 'พร้อมเพย์'], ['transfer', 'โอน'], ['card', 'บัตร'], ['other', 'อื่น ๆ']]
const methodName = (method: string) => methods.find(([each]) => each === method)?.[1] ?? `หน้านี้ไม่รู้จัก (${method})`
const referenceWords = (isNeeded: boolean) => (isNeeded ? 'ให้ใส่' : 'ไม่ต้องใส่')

/** The kind of a number of PromptPay that is complete. The server says what is wrong with any other. */
const kindOf = (digits: string) => (/^0[689]\d{8}$/.test(digits) ? 'เบอร์มือถือ' : /^\d{13}$/.test(digits) ? 'เลขผู้เสียภาษีหรือเลขประจำตัวประชาชน' : /^\d{15}$/.test(digits) ? 'เลข e-Wallet' : null)
const digitsOf = (typed: string) => withDigits(typed).replace(/[\s\p{Pd}]/gu, '')

type Content = Pick<PayChannel, 'name' | 'method' | 'needsReference' | 'isRetired'> & { promptpayId?: string | null }
/** As the server writes it. */
const plain = (name: string) => name.normalize('NFC').trim().replace(/\s+/g, ' ')
const isSame = (a: Content, b: Content) => plain(a.name) === plain(b.name) && a.method === b.method && a.needsReference === b.needsReference && a.isRetired === b.isRetired && (a.promptpayId || null) === (b.promptpayId || null)
/** With the whole number, as the last four of two may be the same. */
const inWords = ({ name, method, promptpayId, needsReference, isRetired }: Content) => `“${name}” · ${methodName(method)}${method === 'promptpay' ? ` เลข ${promptpayId || '(ไม่มี)'}` : ''} · ${referenceWords(needsReference)}เลขอ้างอิง${isRetired ? ' · เลิกใช้แล้ว' : ''}`

/** Undefined when that did not work. */
type Reload = () => Promise<PayChannel[] | undefined>
type About = 'add' | 'edit' | 'retire' | 'restore'
type Asking = { about: About; channel?: PayChannel } | { about: 'first' }
type Open = (next: Asking) => void

const noRight: Failure = { title: 'ไม่มีสิทธิ์จัดการร้านแล้ว จึงยังไม่ได้บันทึก', lines: ['ให้เจ้าของปรับสิทธิ์ที่หน้าพนักงานแล้วกดอีกครั้ง ที่พิมพ์ไว้ยังอยู่จนกว่าจะปิดกล่องนี้'], fields: {} }
/** As it is sent. For PromptPay also that there is no number: the server takes a page that does not say so for an older one, and does not tell it of a number that somebody else gave. */
const toSend = ({ promptpayId, ...its }: PayChannel): PayChannelToSave => ({ ...its, ...(its.method === 'promptpay' && { promptpayId: promptpayId ?? '' }) })
/** What the server said to one save. isLost: nobody knows whether it did that. */
async function send(channel: PayChannelToSave) {
  const answer = await savePayChannel(channel, inTime()).catch(() => undefined)
  const problem = answer?.data as Partial<Problem> | undefined
  const isSaved = !!answer && answer.status < 300
  return { isSaved, isLost: !isSaved && !problem?.message, isForbidden: answer?.status === 403, problem }
}
/** Whether the page went away since: it was left, or the screen was locked. Somebody else may use the device by now, and nothing more is sent in that name. */
export function useGone() {
  const isGone = useRef(false)
  useLayoutEffect(() => { isGone.current = false; return () => { isGone.current = true } }, [])
  return () => isGone.current
}
export const Failed = ({ failure }: { failure: Failure | undefined }) => failure && !Object.keys(failure.fields).length && <Notice kind="block" title={failure.title}>{failure.lines.map((line) => <p key={line}>{line}</p>)}</Notice>

/** Only for who may manage the shop: the server refuses anybody else. isOpen: somebody looks at it. onNoRight: the server said so to a save, and what was typed is gone now. */
export function PayChannels({ isOpen, onNoRight }: { isOpen: boolean; onNoRight: () => void }) {
  const { data, error, isFetching, refetch } = useQuery({ queryKey: [...getListPayChannelsQueryKey(), 'page'], queryFn: () => loaded(listPayChannels(inTime())), retry: false, networkMode: 'always', enabled: isOpen })
  const [asking, setAsking] = useState<Asking & { opener: Element | null }>()
  const [done, setDone] = useState('')
  const said = useRef<HTMLParagraphElement>(null)
  const [open, inUse, retired] = useMemo(() => {
    const show: Open = (next) => { setDone(''); setAsking({ ...next, opener: document.activeElement }) }
    return [show, columns(show, false), columns(show, true)]
  }, [])

  const onReload: Reload = async () => { const { isSuccess, data: fresh } = await refetch(); return isSuccess ? fresh : undefined }
  const shared = {
    onReload,
    onDone: (what: string) => { setAsking(undefined); setDone(`${what} · ${tillsLater}`) },
    onCancel: (hasNoRight: boolean) => { setAsking(undefined); if (hasNoRight) onNoRight() },
    // The row of the button that opened it may have gone to the other list. In Safari the mouse gives a button no focus.
    focusAfter: () => (asking?.opener instanceof HTMLElement && asking.opener.isConnected && asking.opener !== document.body ? asking.opener : said.current),
  }
  if (error?.cause === 'forbidden' && !asking) return <NoRight />
  const used = data?.filter((each) => !each.isRetired) ?? []
  const old = data?.filter((each) => each.isRetired) ?? []
  return (
    <>
      <p ref={said} role="status" tabIndex={-1} className="rounded-sm text-md empty:absolute">{done}</p>
      {!data && !error && <p role="status" className="text-muted-foreground">กำลังโหลด…</p>}
      {error && <Notice kind="unknown" title="ไม่ทราบว่าตอนนี้ร้านมีช่องทางใด" actions={<Button variant="outline" busy={isFetching} onClick={() => void refetch()}>ลองใหม่</Button>}>{error.message}</Notice>}
      {data && !error && (
        <>
          {used.length > 0 ? <DataTable label="ช่องทางที่ใช้อยู่" columns={inUse} rows={used} rowKey={({ id }) => `${id}`} /> : (
            <div className="flex flex-col items-start gap-3">
              <p>ร้านไม่มีช่องทางที่ใช้อยู่ ตอนนี้หน้ารับเงินใช้พร้อมเพย์ โอนเงิน และบัตรให้เอง เมื่อเพิ่มช่องทางแรก หน้ารับเงินจะแสดงเฉพาะที่ตั้งไว้ ถ้ายังใช้สามอันนี้ด้วย ให้ตั้งไว้ก่อน</p>
              <Button variant="outline" onClick={() => open({ about: 'first' })}>ตั้งพร้อมเพย์ โอนเงิน และบัตร</Button>
            </div>
          )}
          <div><Button variant="outline" onClick={() => open({ about: 'add' })}>เพิ่มช่องทาง</Button></div>
          {old.length > 0 && (
            <>
              <h3 className="font-display font-semibold">เลิกใช้แล้ว</h3>
              <DataTable label="ช่องทางที่เลิกใช้แล้ว" columns={retired} rows={old} rowKey={({ id }) => `${id}`} />
            </>
          )}
        </>
      )}
      {asking?.about === 'first' && <FirstDialog channels={data ?? []} {...shared} />}
      {asking && asking.about !== 'first' && <ChannelDialog {...asking} {...shared} all={data ?? []} />}
    </>
  )
}

const row = columnsOf<PayChannel>()
const columns = (open: Open, isRetired: boolean) => row.columns([
  row.accessor('name', { header: 'ช่องทาง', cell: ({ getValue }) => <span className="wrap-anywhere">{getValue()}</span> }),
  row.accessor(({ method }) => methodName(method), { id: 'method', header: 'วิธี', cell: ({ getValue, row: { original: { method, promptpayId } } }) => (
    <>{getValue()}{method === 'promptpay' && <span className="block text-sm text-muted-foreground">{promptpayId ? `เลขลงท้าย ${promptpayId.slice(-4)}` : 'ยังไม่มีเลขพร้อมเพย์ จึงไม่มี QR'}</span>}</>
  ) }),
  row.accessor(({ needsReference }) => referenceWords(needsReference), { id: 'reference', header: 'เลขอ้างอิง' }),
  row.display({ id: 'actions', header: () => <span className="sr-only">ทำอะไรได้</span>, cell: ({ row: { original: channel } }) => {
    const button = (about: About, text: string) => <Button variant="outline" size="sm" aria-label={`${text} ${channel.name}`} onClick={() => open({ about, channel })}>{text}</Button>
    return <span className="flex justify-end gap-2">{isRetired ? button('restore', 'เปิดใช้') : <>{button('edit', 'แก้')}{button('retire', 'เลิกใช้')}</>}</span>
  } }),
])

type DialogProps = { onReload: Reload; onDone: (what: string) => void; onCancel: (hasNoRight: boolean) => void; focusAfter: () => HTMLElement | null }

const words: Record<About, { title: string; confirm: string; done: string }> = {
  add: { title: 'เพิ่มช่องทางรับเงิน', confirm: 'บันทึกช่องทาง', done: 'เพิ่มแล้ว' },
  edit: { title: 'แก้ช่องทาง', confirm: 'บันทึกช่องทาง', done: 'บันทึกแล้ว' },
  retire: { title: 'เลิกใช้', confirm: 'เลิกใช้ช่องทางนี้', done: 'เลิกใช้แล้ว' },
  restore: { title: 'เปิดใช้', confirm: 'เปิดใช้ช่องทางนี้', done: 'เปิดใช้แล้ว' },
}

/** To bring one back is a form too: another one may have its name by now. all: what the page shows. */
function ChannelDialog({ about, channel, all, onReload, onDone, onCancel, focusAfter }: DialogProps & { about: About; channel?: PayChannel; all: PayChannel[] }) {
  const [typed, setTyped] = useState<{ name: string; method: PayMethod | null; needsReference: boolean; number: string }>({ name: '', method: null, needsReference: false, ...channel, number: channel?.promptpayId ?? '' })
  // What this person was told of last. Nothing newer is overwritten without a word. Undefined: a new one.
  const [seen, setSeen] = useState(channel)
  const [failure, setFailure] = useState<Failure>()
  /** Those that were there before this one was added. */
  const [before] = useState(() => new Set(all.map(({ id }) => id)))
  /** The last save that nobody knows the result of. */
  const unsure = useRef<PayChannelToSave>(undefined)
  const isGone = useGone()
  const { title, confirm, done } = words[about]
  const isForm = about !== 'retire'
  const digits = digitsOf(typed.number)
  const kind = kindOf(digits)
  const isLast = !isForm && !all.some((each) => !each.isRetired && each.id !== channel?.id)
  const foundIn = (list: PayChannel[] | undefined, { id, ...sent }: PayChannelToSave) => list?.find((each) => (id ? each.id === id : !before.has(each.id) && isSame(each, sent)))
  const fail = (what: string, line: string) => setFailure({ title: what, lines: [line], fields: {} })

  async function save() {
    setFailure(undefined)
    const { method } = typed
    if (!method) return setFailure(wrongHere({ method: 'เลือกวิธีก่อน' }))
    const next: PayChannelToSave = !isForm && seen ? { ...toSend(seen), isRetired: true }
      : { ...(seen && { id: seen.id }), name: plain(typed.name), method, needsReference: typed.needsReference, version: seen?.version ?? 0, isRetired: about !== 'restore' && !!seen?.isRetired,
        ...((seen?.promptpayId || method === 'promptpay') && { promptpayId: method === 'promptpay' ? digits : '' }) }
    const last = unsure.current
    // A new one that may be there already is changed. Under another name the server would take it for a second one.
    if (last && !last.id && !isSame(last, next)) {
      const list = await onReload()
      if (isGone()) return
      if (!list) return fail('ยังไม่ทราบว่าครั้งก่อนเพิ่มช่องทางแล้วหรือยัง', 'โหลดรายการมาดูไม่ได้ ที่พิมพ์ไว้ยังอยู่ ลองอีกครั้งเมื่อต่อเซิร์ฟเวอร์ได้')
      unsure.current = undefined
      const found = foundIn(list, last)
      if (found) {
        setSeen(found)
        return fail(`ครั้งก่อนเพิ่ม “${found.name}” ไว้แล้ว`, `กด “${confirm}” อีกครั้งเพื่อเปลี่ยนอันนั้นเป็นที่พิมพ์ไว้`)
      }
    }
    const { isSaved, isLost, isForbidden, problem } = await send(next)
    if (isGone()) return
    if (isForbidden) return setFailure(noRight)
    const now = foundIn(await onReload(), next)
    if (isSaved || (isLost && now && isSame(now, next))) return onDone(`${done}: ${next.name}`)
    const failed = failureOf(isForm ? ['name', 'method', 'needsReference', 'promptpayId'] : [], problem, last?.version === next.version)
    if (problem?.code === 'name_used' && isForm) failed.fields = { name: failed.title }
    if (isLost) {
      unsure.current = next
      failed.lines = [`ไม่ทราบว่าครั้งนี้สำเร็จหรือไม่ กด “${confirm}” อีกครั้งได้ ไม่มีผลสองครั้ง`]
    }
    if (failed.isOld) {
      if (now) setSeen(now)
      failed.lines = [now ? `ตอนนี้เป็น ${inWords(now)} · กด “${confirm}” อีกครั้งถ้ายังจะทำ` : `โหลดค่าตอนนี้ไม่ได้ กด “${confirm}” อีกครั้งเพื่อลองใหม่`]
    }
    setFailure(failed)
  }
  return (
    <ConfirmDialog
      title={channel ? `${title} ${channel.name}` : title}
      description={isForm ? undefined : 'หน้ารับเงินจะไม่แสดงช่องทางนี้ บิลเก่าไม่เปลี่ยน และเปิดใช้ใหม่ได้'}
      confirm={confirm} cancel={isForm ? 'ไม่บันทึก' : 'ใช้ต่อ'} onConfirm={save} onCancel={() => onCancel(failure === noRight)} focusAfter={focusAfter}
    >
      {isLast && <Notice kind="warn" title="เป็นช่องทางสุดท้ายที่ใช้อยู่">เลิกใช้แล้ว หน้ารับเงินจะกลับไปใช้พร้อมเพย์ โอนเงิน และบัตรให้เอง</Notice>}
      {isForm && (
        <>
          <TextField label="ชื่อที่ร้านเรียก" hint="ห้ามใส่เลขบัญชี เลขบัตร หรือเลขพร้อมเพย์ ถ้าต้องแยกบัญชี ใส่แค่ 4 ตัวท้าย" autoComplete="off" value={typed.name} error={failure?.fields.name} onChange={(name) => setTyped({ ...typed, name })} />
          <RadioField label="วิธี" options={typed.method && !methods.some(([each]) => each === typed.method) ? [...methods, [typed.method, methodName(typed.method)]] : methods} value={typed.method} error={failure?.fields.method} onChange={(method) => setTyped({ ...typed, method: method as PayMethod })} />
          {typed.method === 'promptpay' && (
            <>
              <TextField label="เลขพร้อมเพย์" inputMode="numeric" autoComplete="off" value={typed.number} error={failure?.fields.promptpayId} onChange={(number) => setTyped({ ...typed, number })}
                hint={kind ? `เป็น${kind}` : 'เบอร์มือถือ 10 หลัก เลขผู้เสียภาษีหรือเลขประจำตัวประชาชน 13 หลัก หรือ e-Wallet 15 หลัก · เว้นว่างได้ แต่จะไม่มี QR'} />
              {digits.length === 13 && kind && <Notice kind="warn" title="ลูกค้าที่สแกน QR อ่านเลขนี้ได้">ถ้าเป็นเลขบัตรประชาชน ควรใช้เบอร์มือถือหรือเลขผู้เสียภาษีของร้านแทน</Notice>}
            </>
          )}
          {seen?.promptpayId && typed.method !== 'promptpay' && <Notice kind="warn" title="เลขพร้อมเพย์ของช่องทางนี้จะหายไป">{`เมื่อบันทึก เลขที่ลงท้าย ${seen.promptpayId.slice(-4)} จะไม่อยู่ในช่องทางนี้ ถ้าเปลี่ยนกลับเป็นพร้อมเพย์ต้องใส่ใหม่`}</Notice>}
          <CheckboxField label="ให้ใส่เลขอ้างอิงตอนรับเงิน" hint="ไม่ได้ใส่ หน้ารับเงินเตือน แต่ยังรับเงินได้" checked={typed.needsReference} onChange={(needsReference) => setTyped({ ...typed, needsReference })} />
        </>
      )}
      <Failed failure={failure} />
    </ConfirmDialog>
  )
}

/** The ways that the page to pay on has by itself, as ways of the shop. One after the other: whatever is there already is left as it is. */
function FirstDialog({ channels, onReload, onDone, onCancel, focusAfter }: DialogProps & { channels: PayChannel[] }) {
  const [failure, setFailure] = useState<Failure & { hasNoRight?: boolean }>()
  const isGone = useGone()
  const confirm = 'ตั้งสามช่องทางนี้'

  async function save() {
    setFailure(undefined)
    const ready: string[] = []
    for (const { name, method, needsReference } of firstChannels) {
      const its = (list: PayChannel[] | undefined) => list?.filter((each) => plain(each.name) === name && each.method === method) ?? []
      const isThere = (list: PayChannel[] | undefined) => its(list).some(({ isRetired }) => !isRetired)
      if (!isThere(channels)) {
        const { isSaved, isLost, isForbidden, problem } = await send({ name, method: method as PayMethod, needsReference, version: 0, ...its(channels).map(toSend).at(-1), isRetired: false })
        if (isGone()) return
        if (isForbidden || (!isSaved && !isThere(await onReload()))) {
          const left = isForbidden ? `ยังไม่ได้ตั้ง “${name}” ให้เจ้าของปรับสิทธิ์ที่หน้าพนักงานแล้วกดอีกครั้งเพื่อตั้งที่เหลือ` : isLost ? `ไม่ทราบว่าตั้ง “${name}” แล้วหรือยัง กดอีกครั้งได้ ไม่เพิ่มซ้ำ` : `ยังไม่ได้ตั้ง “${name}” กดอีกครั้งเพื่อตั้งที่เหลือ`
          const saved = ready.length ? [`ตั้งแล้ว: ${ready.join(' · ')}`, 'ถ้าหยุดแค่นี้ หน้ารับเงินจะมีเฉพาะช่องทางที่ตั้งแล้ว ไม่ให้อันที่เหลือเอง'] : ['ยังไม่ได้ตั้งอันใด']
          return setFailure({ ...failureOf([], problem), ...(isForbidden && { title: 'ไม่มีสิทธิ์จัดการร้านแล้ว จึงตั้งไม่ครบ', hasNoRight: true }), lines: [...saved, left] })
        }
        if (isGone()) return
      }
      ready.push(name)
    }
    await onReload()
    onDone(`ตั้งแล้ว: ${ready.join(' · ')}`)
  }
  return (
    <ConfirmDialog title="ตั้งพร้อมเพย์ โอนเงิน และบัตร" description="หน้ารับเงินใช้สามอันนี้อยู่แล้ว ตั้งเป็นของร้านแล้วแก้ชื่อ ให้ใส่เลขอ้างอิง และเพิ่มอันอื่นได้โดยสามอันนี้ไม่หาย" confirm={confirm} cancel="ไม่ตั้ง" onConfirm={save} onCancel={() => onCancel(!!failure?.hasNoRight)} focusAfter={focusAfter}>
      <Failed failure={failure} />
    </ConfirmDialog>
  )
}
