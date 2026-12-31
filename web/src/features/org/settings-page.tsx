import { useQuery } from '@tanstack/react-query'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import type { ColorMode, Problem, Settings } from '@/api/api.gen.schemas'
import { getCutoffPlan, getGetCutoffPlanQueryKey } from '@/api/cash'
import { changeColorMode, changeSetting, getGetSettingsQueryKey, getSettings } from '@/api/org'
import { inTime } from '@/ui/attempt'
import { Button } from '@/ui/button'
import { useScanGuard } from '@/ui/dialog'
import { Empty } from '@/ui/empty'
import { RadioField, SelectField, TextField } from '@/ui/form-fields'
import { Notice } from '@/ui/notice'
import { Page } from '@/ui/page'
import { RadioCard, RadioCards } from '@/ui/radio-group'
import { Saving } from '@/ui/saving'
import { Tabs } from '@/ui/tabs'
import { UNKNOWN } from '@/ui/unknown'
import { card } from './card'
import { CutoffFields, cutoffsInWords, saveCutoffs, storedCutoffs } from './cutoff-fields'
import { Devices } from './devices'
import { OwnerPassword, passwordHash } from './owner-password'
import { PayChannels, roundingLater, RoundingField, stepName, tillsLater } from './pay-settings'
import { isFound, lockTimes, modes, onOrOff, pictureChoices, strictSettings, textIn, themes, type SettingId } from './settings-info'
import { failureOf, loaded, type Failure } from './shop-form'
import { ShopLogo } from './shop-logo'
import { NoRight, ShopForms } from './shop-page'
import { Topics } from './topics'
import { Trace } from './trace'

function useSettings() {
  const { data, error, isFetching, refetch } = useQuery({ queryKey: [...getGetSettingsQueryKey(), 'forms'], queryFn: () => loaded(getSettings(inTime())), retry: false, networkMode: 'always' })
  const onReload = async () => { const { isSuccess, data: fresh } = await refetch(); return isSuccess ? fresh : undefined }
  const problem = error && <Notice kind="warn" title={error.message} actions={<Button variant="outline" busy={isFetching} onClick={() => void onReload()}>ลองใหม่</Button>}>{data ? 'โหลดค่าตั้งล่าสุดไม่ได้ ที่เห็นอาจเป็นค่าเก่า' : 'โหลดค่าตั้งไม่ได้'}</Notice>
  return { settings: data, problem, onReload }
}

const keyIn = (key: string) => (from: Settings) => from.shop?.find((each) => each.key === key)

type TabId = 'shop' | 'sale' | 'devices' | 'device' | 'topics' | 'trace'
const tabs: { id: TabId; title: string; holds: SettingId[] }[] = [
  { id: 'shop', title: 'ข้อมูลร้าน', holds: ['shop', 'entity', 'logo', 'theme'] },
  { id: 'sale', title: 'การขาย', holds: ['rounding', 'channels', 'cutoffs', 'pictures', 'strict', 'lock'] },
  { id: 'devices', title: 'เครื่องขาย', holds: ['devices', 'password'] },
  { id: 'device', title: 'เครื่องนี้', holds: ['mode', 'storage'] },
  { id: 'topics', title: 'เรื่องที่ยังไม่มีคนยืนยัน', holds: ['topics'] },
  { id: 'trace', title: 'ร่องรอยการใช้งาน', holds: ['trace'] },
]

/** The end of the address names a part, such as #topics. With one that nobody knows: the first part. */
const tabInAddress = () => (location.hash === passwordHash ? 'devices' : tabs.find(({ id }) => location.hash === `#${id}`)?.id ?? 'shop')

export function SettingsPage({ title, top }: { title: string; /** What this person has to know first. */ top?: ReactNode }) {
  const { settings, problem, onReload } = useSettings()
  const [typed, setTyped] = useState('')
  const [picked, setPicked] = useState<string>(tabInAddress)
  const shop = settings?.shop
  const mayNot = settings && !shop
  const storedOf = (key: string) => settings && keyIn(key)(settings)
  const rounding = storedOf('cash_rounding')
  const pictures = storedOf('show_pictures')
  // A server without that setting does not know the ways to pay or when to cut either.
  const has: Record<SettingId, boolean> = { shop: !mayNot, entity: !mayNot, logo: !mayNot, theme: !!storedOf('theme'), rounding: !!rounding, channels: !!rounding, cutoffs: !!rounding, pictures: !!pictures, strict: strictSettings.some(({ key }) => storedOf(key)), lock: lockTimes.some(({ key }) => storedOf(key)), devices: !!shop, password: !!shop, mode: !!settings, storage: !!settings, topics: !!shop, trace: !!shop }
  const shows = (id: SettingId) => has[id] && isFound(id, typed)

  const found = tabs.filter(({ holds }) => holds.some(shows))
  const current = found.some(({ id }) => id === picked) ? picked : found[0]?.id
  const theme = storedOf('theme')
  const contents: Record<TabId, ReactNode> = {
    shop: (
      <>
        <ShopForms shows={shows} />
        <div hidden={!shows('logo')} className="empty:hidden"><ShopLogo /></div>
        {theme && (
          <Card title="สีของร้าน" isHidden={!shows('theme')} about="ใช้กับทุกเครื่องในสาขานี้ สีเตือน สีกั้นการขาย ฉลากยา และใบเสร็จไม่เปลี่ยน ส่วนโหมดสว่างหรือมืดเลือกแยกแต่ละเครื่อง">
            <SettingForm name="สีของร้าน" now={theme} nameOf={(id) => themes.find((each) => each.id === id)?.name ?? id} save={(change) => changeSetting({ key: 'theme', ...change }, inTime())} onReload={onReload} read={keyIn('theme')}>
              {(value, onChange) => <ThemeField value={value} onChange={onChange} />}
            </SettingForm>
          </Card>
        )}
      </>
    ),
    sale: (
      <>
        {rounding && (
          <Card title="ปัดเศษเงินสด" isHidden={!shows('rounding')} about="ใช้กับทุกเครื่องในสาขานี้ ปัดลงอย่างเดียว ลูกค้าไม่จ่ายเกินราคาที่เห็น · ปัดเฉพาะส่วนที่จ่ายเป็นเงินสด ยอดบิลไม่เปลี่ยน">
            <SettingForm name="การปัดเศษเงินสด" now={rounding} nameOf={stepName} later={roundingLater} save={(change) => changeSetting({ key: 'cash_rounding', ...change }, inTime())} onReload={onReload} read={keyIn('cash_rounding')}>
              {(value, onChange) => <RoundingField now={rounding.value} value={value} onChange={onChange} />}
            </SettingForm>
          </Card>
        )}
        {rounding && <Card title="ช่องทางรับเงิน" isHidden={!shows('channels')} about="ปุ่มที่หน้ารับเงินของสาขานี้ นอกจากเงินสดซึ่งมีเสมอ · เลิกใช้ได้แต่ลบไม่ได้ เพราะบิลเก่าใช้ชื่อนั้น"><PayChannels isOpen={current === 'sale'} onNoRight={() => void onReload()} /></Card>}
        {rounding && <Card title="เวลาปิดยอด" isHidden={!shows('cutoffs')} about="ใช้กับทุกเครื่องในสาขานี้ ตั้งได้หลายชุด · แก้แล้วมีผลตั้งแต่ครั้งถัดไป ไม่ตัดย้อนหลัง · โปรแกรมไม่ปิดรอบแทนคน เงินในลิ้นชักต้องมีคนนับเสมอ"><Cutoffs isOpen={current === 'sale'} onNoRight={() => void onReload()} /></Card>}
        {pictures && (
          <Card title="แสดงรูปบนหน้าขาย" isHidden={!shows('pictures')} about="ใช้กับทุกเครื่องในสาขานี้ รูปในผลค้นและตะกร้าช่วยเทียบกับกล่อง ปิดได้ถ้าร้านไม่ใช้รูปสินค้า">
            <SettingForm name="การแสดงรูปบนหน้าขาย" now={pictures} nameOf={(value) => textIn(pictureChoices, value)} later={tillsLater} save={(change) => changeSetting({ key: 'show_pictures', ...change }, inTime())} onReload={onReload} read={keyIn('show_pictures')}>
              {(value, onChange) => <RadioField label="รูปสินค้าบนหน้าขาย" options={pictureChoices} value={value} onChange={onChange} />}
            </SettingForm>
          </Card>
        )}
        <Card title="ความเข้มของการขาย" isHidden={!shows('strict')} about="ใช้กับทุกเครื่องในสาขานี้ เปิดได้ทีละข้อ · ข้อที่กฎหมายห้ามและยาที่ร้านไม่เปิดให้ลด กั้นเหมือนเดิมไม่ว่าตั้งอย่างไร">
          {strictSettings.map(({ key, label, hint }) => {
            const now = storedOf(key)
            return now && (
              <SettingForm key={key} name={label} now={now} nameOf={(value) => textIn(onOrOff, value)} later={tillsLater} save={(change) => changeSetting({ key, ...change }, inTime())} onReload={onReload} read={keyIn(key)}>
                {(value, onChange) => <RadioField label={label} hint={hint} options={onOrOff} value={value} onChange={onChange} />}
              </SettingForm>
            )
          })}
        </Card>
        <Card title="ล็อกจอเมื่อไม่มีคนใช้" isHidden={!shows('lock')} about="ใช้กับทุกเครื่องในสาขานี้ ใส่ PIN แล้วใช้ต่อได้ ปิดการล็อกไม่ได้ ตั้งให้สั้นลงแล้ว จอที่ว่างเกินเวลาใหม่ล็อกด้วย">
          {lockTimes.map(({ key, label, options }) => {
            const now = storedOf(key)
            return now && (
              <SettingForm key={key} name={`เวลาล็อกจอ ${label}`} now={now} nameOf={(value) => textIn(options, value)} save={(change) => changeSetting({ key, ...change }, inTime())} onReload={onReload} read={keyIn(key)}>
                {(value, onChange) => (
                  <>
                    <SelectField label={label} options={options} value={value} onChange={onChange} />
                    {key === 'pharmacist_lock_minutes' && Number(value) > 2 && (
                      <Notice kind="warn" title="จอของเภสัชกรเปิดค้างนานขึ้น">
                        เมื่อเภสัชกรเดินออกไป คนอื่นมีเวลานานขึ้นที่จะขายยาอันตรายในชื่อเภสัชกร และเห็นข้อมูลสุขภาพที่เภสัชกรเห็น · ถ้ามีคนใช้จอต่อเนื่อง จอไม่ล็อกไม่ว่าตั้งไว้กี่นาที{storedOf('ask_pin_again') && ' · ถ้ากังวล เปิด “ให้เภสัชกรที่ขายเองใส่ PIN ใหม่ทุก 30 นาที” ในส่วนความเข้มของการขาย'}
                      </Notice>
                    )}
                  </>
                )}
              </SettingForm>
            )
          })}
        </Card>
      </>
    ),
    devices: (
      <>
        <Card title="เครื่องขาย" isHidden={!shows('devices')} about="ทุกเครื่องของสาขานี้ เครื่องหาย ถูกขโมย หรือเลิกใช้แล้ว ให้เพิกถอน · เพิ่มเครื่องโดยเปิดโปรแกรมที่เครื่องใหม่แล้วเข้าใช้ร้าน"><Devices /></Card>
        <Card title="รหัสผ่านของเจ้าของ" isHidden={!shows('password')} about="รหัสที่เจ้าของใช้ให้เครื่องเข้าใช้ร้าน เปลี่ยนเมื่อเครื่องที่เคยพิมพ์รหัสนี้หาย หรือมีคนอื่นรู้ · เครื่องที่เข้าใช้ร้านอยู่ไม่หลุด ถ้ามีเครื่องที่ไม่รู้จัก ให้เพิกถอนด้วย"><OwnerPassword /></Card>
      </>
    ),
    device: (
      <>
        <Card title="โหมดสี" isHidden={!shows('mode')} about="เฉพาะเครื่องนี้ เครื่องอื่นของร้านไม่เปลี่ยน เปลี่ยนที่ชื่อผู้ใช้มุมบนก็ได้">{settings && <ColorModeSetting settings={settings} onReload={onReload} />}</Card>
        <Card title="ที่เก็บข้อมูลของเครื่องนี้" isHidden={!shows('storage')} about="ข้อมูลขายและบิลที่ยังไม่ได้ส่งอยู่ในเบราว์เซอร์นี้ จึงขายได้ตอนเน็ตหลุด"><Storage /></Card>
      </>
    ),
    topics: (
      <Card title="เรื่องที่ยังไม่มีคนยืนยัน" isHidden={!shows('topics')} about="ใช้กับทุกเครื่องในสาขานี้ ร้านใหม่เริ่มที่ปิดทุกเรื่อง ปิดไว้ก็ใช้งานได้ · แต่ละเรื่องขึ้นว่า “ยังไม่ยืนยัน” จนกว่าจะมีคำตอบว่าทำได้หรือมีเงื่อนไข พร้อมเลขที่หนังสือและไฟล์ของหนังสือ"><Topics isOpen={current === 'topics'} /></Card>
    ),
    trace: (
      <Card title="ร่องรอยการใช้งาน" isHidden={!shows('trace')} about="ใครแก้อะไรในสาขานี้ เมื่อไร จากอะไรเป็นอะไร ใหม่สุดอยู่บน · แก้และลบไม่ได้"><Trace isOpen={current === 'trace'} /></Card>
    ),
  }
  return (
    <Page title={title}>
      {top}
      <div className="w-full max-w-md"><TextField label="ค้นหาค่าตั้ง" type="search" autoComplete="off" placeholder="เช่น vat, ล็อกจอ, มืด" value={typed} onChange={setTyped} /></div>
      {problem}
      {mayNot && <NoRight />}
      <div role="status" className="empty:hidden">{settings && found.length === 0 && <Empty>ไม่พบค่าตั้งที่ตรงกับ “{typed.trim()}” ลองคำอื่น</Empty>}</div>
      {/* Those that are not found stay too, with what somebody typed in them. */}
      <Tabs label="หมวดของค่าตั้ง" tabs={tabs.filter(({ holds }) => holds.some((id) => has[id])).map((each) => ({ ...each, content: contents[each.id], isHidden: !found.includes(each) }))} value={current} onChange={setPicked} />
    </Page>
  )
}

function Card({ title, about, isHidden, children }: { title: string; about: string; isHidden: boolean; children: ReactNode }) {
  const id = useId()
  return (
    <section aria-labelledby={id} hidden={isHidden} className={card}>
      <h2 id={id} className="text-lg font-semibold">{title}</h2>
      <p className="text-md text-muted-foreground">{about}</p>
      {children}
    </section>
  )
}

/** Only for who may manage the shop: the server refuses anybody else. isOpen: somebody looks at it. onNoRight: it said so to a save. */
function Cutoffs({ isOpen, onNoRight }: { isOpen: boolean; onNoRight: () => void }) {
  const { data, error, isFetching, refetch } = useQuery({ queryKey: [...getGetCutoffPlanQueryKey(), 'form'], queryFn: () => loaded(getCutoffPlan(inTime())), retry: false, networkMode: 'always', enabled: isOpen })
  const onReload = async () => {
    const { isSuccess, data: fresh, error: now } = await refetch()
    if (now?.cause === 'forbidden') onNoRight()
    return isSuccess ? fresh : undefined
  }
  if (error?.cause === 'forbidden') return <NoRight />
  return (
    <>
      <Notice kind="warn" title="รอบที่ตัดยอดแล้วยังนับเงินที่เครื่องขายไม่ได้">เครื่องขายตัดยอดหรือเตือนตามเวลาที่ตั้งแล้ว แต่ยังไม่มีที่นับเงินของรอบที่ตัด และยังไม่บอกเจ้าของเมื่อไม่นับเงิน ถ้าต้องนับเงินทุกรอบ ให้เลือกเตือนอย่างเดียวไปก่อน</Notice>
      {!data && !error && <p role="status" className="text-muted-foreground">กำลังโหลด…</p>}
      {error && <Notice kind="warn" title={error.message} actions={<Button variant="outline" busy={isFetching} onClick={() => void refetch()}>ลองใหม่</Button>}>{data ? 'โหลดเวลาปิดยอดล่าสุดไม่ได้ ที่เห็นอาจเป็นค่าเก่า' : 'โหลดเวลาปิดยอดไม่ได้'}</Notice>}
      {data && (
        <SettingForm name="เวลาปิดยอด" now={storedCutoffs(data)} nameOf={cutoffsInWords} choices={['บันทึกที่แก้ไว้แทน', 'ใช้ที่คนอื่นแก้']} later={tillsLater} save={saveCutoffs} onReload={onReload} read={storedCutoffs}>
          {(value, onChange) => <CutoffFields value={value} onChange={onChange} />}
        </SettingForm>
      )}
    </>
  )
}

/** Whether the browser promised to keep what is on this device. The page to sell on asks it to (keepSaleData). undefined: no answer yet. null: it cannot say. */
function Storage() {
  const [isLasting, setLasting] = useState<boolean | null>()
  useEffect(() => { void Promise.resolve(navigator.storage?.persisted?.()).then((is = false) => setLasting(is), () => setLasting(null)) }, [])
  if (isLasting === undefined) return null
  if (isLasting) return <p>เบราว์เซอร์นี้รับปากว่าจะเก็บข้อมูลไว้ถาวร</p>
  return <Notice kind={isLasting === null ? 'unknown' : 'warn'} title={isLasting === null ? `${UNKNOWN}ว่าเบราว์เซอร์นี้จะเก็บข้อมูลไว้ถาวรหรือไม่` : 'เบราว์เซอร์นี้ไม่รับปากว่าจะเก็บข้อมูลไว้ถาวร'}>เมื่อดิสก์ของเครื่องใกล้เต็ม เบราว์เซอร์อาจลบข้อมูลนี้เอง ดูแลให้เครื่องมีที่ว่าง และดูที่หน้าขายว่าไม่มีบิลรอส่งก่อนปิดเครื่อง</Notice>
}

/** Of the device that asks. Everybody who unlocked it may change it, so it is in the menu of the person too. */
export function ColorModeForm() {
  const { settings, problem, onReload } = useSettings()
  return (
    <>
      {problem}
      {settings && <ColorModeSetting settings={settings} onReload={onReload} />}
    </>
  )
}

function ColorModeSetting({ settings, onReload }: { settings: Settings; onReload: Reload }) {
  return (
    <SettingForm name="โหมดสีของเครื่องนี้" now={settings.colorMode} nameOf={(value) => textIn(modes, value)} save={({ version, value }) => changeColorMode({ version, value: value as ColorMode }, inTime())} onReload={onReload} read={({ colorMode }) => colorMode}>
      {(value, onChange) => <RadioField label="โหมดสีของเครื่องนี้" hint="ค่าเริ่มต้นคือสว่าง · ตามเครื่อง คือสว่างหรือมืดตามที่ตั้งไว้ใน Windows หรือระบบของเครื่อง" options={modes} value={value} onChange={onChange} />}
    </SettingForm>
  )
}

function ThemeField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <RadioCards aria-label="สีของร้าน" value={value} onChange={onChange}>
      {themes.map(({ id, name, use }) => (
        <RadioCard key={id} value={id}>
          <span data-theme={id} aria-hidden className="flex size-9 shrink-0 overflow-hidden rounded-sm border border-border"><span className="flex-1 bg-primary" /><span className="flex-1 bg-action" /></span>
          <span className="min-w-0 flex-1"><span className="block font-display font-semibold">{name}</span><span className="block text-sm text-muted-foreground">{use}</span></span>
        </RadioCard>
      ))}
    </RadioCards>
  )
}

/** value: what somebody chose. version: the one that they saw then, so nothing newer is overwritten without a word. */
type Stored = { value: string; version: number }
/** Undefined when that did not work. */
type Reload<From = Settings> = () => Promise<From | undefined>
type SettingFormProps<From> = {
  /** For somebody who hears the page: its button says no more than save. */
  name: string
  now: Stored
  nameOf: (value: string) => string
  save: (change: Stored) => Promise<{ status: number; data: unknown }>
  /** On the two buttons when somebody else was first, where nameOf is too long: for what is on the screen, and for what the server has. */
  choices?: [mine: string, other: string]
  onReload: Reload<From>
  /** This setting in what was loaded. */
  read: (from: From) => Stored | undefined
  /** What else to say once, when another value than before was saved. */
  later?: string
  children: (value: string, onChange: (value: string) => void) => ReactNode
}

/** One setting with its own button. */
function SettingForm<From>({ name, now, nameOf, choices, save, onReload, read, later, children }: SettingFormProps<From>) {
  const [chosen, setMine] = useState<Stored & { isSaved?: true }>()
  // Saved, and what the server has came later.
  const mine = chosen?.isSaved && chosen.version !== now.version ? undefined : chosen
  const [failure, setFailure] = useState<Failure>()
  const [done, setDone] = useState('')
  const [busy, setBusy] = useState(false)
  // The state only changes with the next render, which is too late for a second press.
  const running = useRef(false)
  /** The version that was sent with a save that nobody knows the result of. */
  const unsure = useRef<number>(undefined)
  const message = useRef<HTMLDivElement>(null)
  const said = useRef<HTMLParagraphElement>(null)
  /** What the page has by the time an answer comes. */
  const latest = useRef(now)
  useEffect(() => { latest.current = now })
  useEffect(() => { if (failure) message.current?.focus() }, [failure])

  function choose(value?: string) {
    setFailure(undefined)
    setDone('')
    setMine(value === undefined || value === now.value ? undefined : { value, version: mine?.version ?? now.version })
  }

  // Also what the page shows already: the server may have something else by now.
  async function submit({ value, version }: Stored = mine ?? now) {
    if (running.current) return
    running.current = true
    setMine({ value, version })
    setBusy(true)
    setFailure(undefined)
    setDone('')
    const send = () => save({ value, version }).catch(() => undefined)
    let answer = await send()
    if (answer?.status === 409 && version === now.version && unsure.current !== version) {
      // The colour mode and the name of the device have one version. The value on the screen is still there: nobody else changed it.
      // Not when a save of ours may have come in between: then somebody else put this value back.
      const all = await onReload()
      const again = all && read(all)
      if (again && again.value === now.value && again.version !== version) {
        version = again.version
        setMine({ value, version })
        answer = await send()
      }
    }
    const problem = answer?.data as Partial<Problem> | undefined
    const isLost = !(answer && answer.status < 300) && !problem?.message
    const failed = answer && answer.status < 300 ? undefined : failureOf([], problem, unsure.current === version)
    // Without the right, the settings of the shop go with the new answer.
    const all = !failed || failed.isOld || isLost || answer?.status === 403 ? await onReload() : undefined
    const fresh = all && read(all)
    // The server also takes a value that it has already, whatever the version. So this one may not be what was sent.
    const shown = latest.current.version
    if (isLost) unsure.current = version
    else if (!failed && !fresh) unsure.current = shown
    if (failed && !(isLost && fresh?.value === value)) setFailure(failed)
    else {
      setMine(fresh ? undefined : { value, version: shown, isSaved: true })
      setDone(later && value !== now.value ? `บันทึกแล้ว · ${later}` : 'บันทึกแล้ว')
      said.current?.focus()
    }
    running.current = false
    setBusy(false)
  }

  // Not when the value of the other one could not be loaded. Then saving again asks once more.
  const other = failure?.isOld && mine && mine.version !== now.version ? now : undefined
  return (
    <form className="flex flex-col gap-3" {...useScanGuard()} onSubmit={(event) => { event.preventDefault(); if (!other) void submit() }}>
      <Saving value={busy}>{children(mine?.value ?? now.value, choose)}</Saving>
      {failure && (
        <div ref={message} tabIndex={-1} className="rounded-md">
          {other && mine ? (
            <Notice
              kind="block"
              title={failure.title}
              actions={
                <>
                  <Button variant="outline" onClick={() => { said.current?.focus(); void submit({ value: mine.value, version: other.version }) }}>{choices?.[0] ?? `เปลี่ยนเป็น ${nameOf(mine.value)}`}</Button>
                  <Button variant="outline" onClick={() => { choose(); said.current?.focus() }}>{choices?.[1] ?? `ใช้ ${nameOf(other.value)} ต่อ`}</Button>
                </>
              }
            >
              ตอนนี้เป็น {nameOf(other.value)}
            </Notice>
          ) : <Notice kind="block" title={failure.title}>{failure.isOld ? 'โหลดค่าตอนนี้ไม่ได้ กดบันทึกอีกครั้งเพื่อลองใหม่' : failure.lines.map((line) => <p key={line}>{line}</p>)}</Notice>}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Button type="submit" aria-label={`บันทึก ${name}`} busy={busy} disabledReason={other && 'เลือกก่อนว่าจะใช้ค่าใด'}>บันทึก</Button>
        <p ref={said} role="status" tabIndex={-1} className="rounded-sm text-sm text-muted-foreground empty:absolute">{busy ? 'กำลังบันทึก…' : done}</p>
      </div>
    </form>
  )
}
