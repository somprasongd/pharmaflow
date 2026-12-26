import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { FieldProblem, ProductPrice, UnitPrices } from '@/api/api.gen.schemas'
import { cancelProductPrice, getGetProductQueryKey, getListProductPricesQueryKey, listProductPrices, setProductPrice } from '@/api/catalog'
import { Button } from '@/ui/button'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { formatDateTime } from '@/ui/dates'
import { Notice } from '@/ui/notice'
import { useFocusKept } from '@/ui/use-focus-kept'
import { PriceForm, refusedBecause, StillToCome, WhatChanged, type SeenUnit } from './price-form'
import { PriceHistory } from './price-history'
import { amountOf, baseOf, nameOf, same, whoAndSince, whoSet, type Which } from './price-words'
import { Part } from './product-facts'
import { inTime, loaded, problemOf, resultOf, unitWords } from './words'

type Ask = { form: 'set'; which: Pick<Which, 'priceType'> & { minQty?: number }; before?: SeenUnit } | { form: 'stop' | 'cancel'; price: ProductPrice }
/** What came of the last thing that was sent. It stands at its unit. Without a title it is done. */
type Said = { unitId: number; text?: string; title?: string; isUnsure?: boolean; /** What was asked for. */ what?: string; /** From what, when that is not so any more. */ before?: SeenUnit }

/** The prices of a product in this shop. mayPrice: without it nothing is asked. */
export function PricesPart({ productId, mayPrice }: { productId: number; mayPrice: boolean }) {
  const [couldPrice] = useState(mayPrice)
  if (!mayPrice && !couldPrice) return null
  return <Part title="ราคาขายในสาขานี้">{mayPrice ? <Prices productId={productId} /> : <RightIsGone />}</Part>
}

function RightIsGone() {
  const words = useRef<HTMLParagraphElement>(null)
  // The form or the button that had the focus went with the right.
  useEffect(() => { if (!document.activeElement || document.activeElement === document.body) words.current?.focus() }, [])
  return <p ref={words} role="status" tabIndex={-1} className="rounded-sm">สิทธิ์แก้ราคาขายของคุณถูกถอนแล้ว ถ้าเพิ่งกดบันทึกราคา ให้คนที่มีสิทธิ์ดูว่าบันทึกแล้วหรือยัง</p>
}

function Prices({ productId }: { productId: number }) {
  const client = useQueryClient()
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: getListProductPricesQueryKey(productId),
    queryFn: ({ signal }) => loaded(listProductPrices(productId, { signal: AbortSignal.any([signal, inTime()]) })),
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false,
    gcTime: 0,
  })
  const [asking, setAsking] = useState<Ask & SeenUnit>()
  const [said, setSaid] = useState<Said>()
  /** Nobody knows what the server has now, so nothing else is sent until it was loaded. */
  const [mustLook, setMustLook] = useState(false)
  const [isHistoryOpen, setIsHistoryOpen] = useState(false)
  const status = useRef<HTMLParagraphElement>(null)
  const keepFocus = useFocusKept(status)
  const place = useRef<HTMLDivElement>(null)
  // With many units the answer may stand below what is seen.
  useEffect(() => { if (said) place.current?.scrollIntoView({ block: 'nearest' }) }, [said])
  const isGone = useRef(false)
  useEffect(() => { isGone.current = false; return () => { isGone.current = true } }, [])

  const isRefused = problemOf(error).code === 'forbidden'
  const units = isRefused ? undefined : data?.units
  const baseUnit = baseOf(units ?? [])
  const isStale = mustLook || !!error
  const isBusy = isStale || isFetching

  async function look() {
    if (isGone.current) return undefined
    const { isSuccess, data: now } = await refetch()
    if (isSuccess) setMustLook(false)
    return isSuccess ? now.units : undefined
  }

  /** Sends once. Whatever comes of it, somebody looks at what there is now before they send anything else. */
  async function send(asked: Ask & SeenUnit, request: Promise<{ status: number; data: unknown }>, what: string, done = `${what} แล้ว`): Promise<FieldProblem[] | undefined> {
    const unitId = asked.unit.id
    const { isDone, isUnsure, problem } = resultOf(await request.catch(() => undefined))
    if (!isDone && !isUnsure && problem.fields?.length && asked.form === 'set') return problem.fields
    // It may be a name, which stands with the units and barcodes too. Asked only for who may see those, and a form that is open keeps what it had.
    if (problem.code === 'changed' && !isGone.current) void client.invalidateQueries({ queryKey: getGetProductQueryKey(productId) }, { cancelRefetch: false })
    // From the first one that was seen: a name can change more than once.
    const before = problem.code === 'changed' ? ('before' in asked && asked.before) || asked : undefined
    if (before) {
      const now = await look()
      const unit = now?.find(({ id }) => id === unitId)
      if (now && unit && asked.form === 'set') {
        setAsking({ ...asked, unit, baseUnit: baseOf(now), before })
        return undefined
      }
    } else if (isUnsure) setMustLook(true)
    else void look()
    setSaid(isDone ? { unitId, text: done } : {
      unitId, isUnsure, what, before,
      title: isUnsure ? 'ไม่ทราบว่าบันทึกราคาแล้วหรือยัง' : before ? refusedBecause(before) : `ยังไม่ได้บันทึก ${problem.fields?.map(({ message }) => message).join(' ') || problem.message}`,
    })
    setAsking(undefined)
    return undefined
  }

  function ask(unit: UnitPrices, what: Ask) {
    keepFocus()
    setSaid(undefined)
    setAsking({ ...what, unit, baseUnit })
  }

  async function lookAgain() {
    keepFocus()
    if (!(await look())) return
    // Only now it can be told what changed.
    setSaid(said?.before ? { ...said, text: 'นี่คือราคาตอนนี้' } : { unitId: said?.unitId ?? 0, text: said?.isUnsure ? 'นี่คือราคาตอนนี้ ดูก่อนว่าครั้งก่อนบันทึกแล้วหรือยัง ถ้ายัง ให้กดใหม่' : 'นี่คือราคาตอนนี้' })
  }

  const again = <Button variant="outline" busy={isFetching} onClick={() => void lookAgain()}>โหลดราคาตอนนี้</Button>
  const saidAt = units?.find(({ id }) => id === said?.unitId)?.id
  /** Stands at the unit, where the button was pressed. When the unit is not there any more, above all of them. */
  const answer = (unit?: UnitPrices) => {
    const here = unit?.id === saidAt
    const [before, seen] = [said?.before, unit && { unit, baseUnit }]
    return (
      <div ref={here ? place : undefined} className="flex flex-col gap-3 has-[>p:only-child:empty]:absolute">
        {here && said?.title && (
          <Notice kind={said.isUnsure ? 'unknown' : 'block'} title={before ? refusedBecause(before, seen) : said.title} actions={isStale && again}>
            {before && seen && <WhatChanged before={before} seen={seen} />}
            {said.what && <p className="wrap-anywhere">ที่คุณส่งไป: {said.what}</p>}
            <p>{isStale ? 'ราคาที่เห็นอาจเป็นค่าเก่า โหลดราคาตอนนี้มาดูก่อน จึงจะตั้งต่อได้' : isFetching ? 'กำลังโหลดราคาตอนนี้…' : 'ที่เห็นคือราคาตอนนี้ ดูก่อน ถ้ายังต้องการเปลี่ยน ให้กดใหม่'}</p>
          </Notice>
        )}
        <p ref={here ? status : undefined} role="status" tabIndex={-1} className="rounded-sm text-sm text-muted-foreground empty:absolute">{here && said?.text}</p>
      </div>
    )
  }

  if (isRefused) return <Notice kind="block" title="ดูและตั้งราคาไม่ได้ สิทธิ์แก้ราคาขายของคุณถูกถอนแล้ว">{said?.what && <p className="wrap-anywhere">{said.title} · ที่คุณส่งไป: {said.what}</p>}<p>ให้เจ้าของปรับสิทธิ์ที่หน้าพนักงาน หรือสลับคน</p></Notice>
  return (
    <>
      {answer()}
      {error && !said?.title && <Notice kind="warn" title={error.message} actions={again}>{units ? 'โหลดราคาตอนนี้ไม่ได้ ที่เห็นอาจเป็นค่าเก่า' : 'โหลดราคาไม่ได้'}</Notice>}
      {!data && !error && <p role="status">กำลังโหลดราคา…</p>}
      {data && units && <WhatIsUsed usesMember={data.usesMember} usesQuantity={data.usesQuantity} />}
      {data && units && (
        <ul aria-label="ราคาของแต่ละหน่วย" className="flex flex-col gap-3">
          {units.map((unit) => (
            <li key={unit.id} className="flex flex-col gap-3 rounded-md border border-border px-3 py-2.5">
              <p className="font-semibold wrap-anywhere">{unitWords(unit, baseUnit)}</p>
              <PricesNow unit={unit} isUsed={({ priceType, minQty }) => (priceType === 'member' ? data.usesMember : minQty === 1 || data.usesQuantity)} isBusy={isBusy} onAsk={(what) => ask(unit, what)} />
              {unit.later.length > 0 && <PricesLater unit={unit} isBusy={isBusy} onAsk={(what) => ask(unit, what)} />}
              {answer(unit)}
            </li>
          ))}
        </ul>
      )}
      {units && <div><Button variant="ghost" size="sm" onClick={() => setIsHistoryOpen(true)}>ดูประวัติราคา</Button></div>}
      {isHistoryOpen && <PriceHistory productId={productId} baseUnit={baseUnit} onClose={() => setIsHistoryOpen(false)} />}
      {asking?.form === 'set' && (
        <PriceForm seen={asking} which={asking.which} before={asking.before} onCancel={() => setAsking(undefined)}
          onSend={(body, typed) => send(asking, setProductPrice(productId, asking.unit.id, body, { signal: inTime() }), typed, `บันทึก${typed} แล้ว`)} />
      )}
      {asking && asking.form !== 'set' && <EndPrice asking={asking} form={asking.form} price={asking.price} onCancel={() => setAsking(undefined)} onSend={(request, what) => send(asking, request, what)} productId={productId} />}
    </>
  )
}

/** As the server says it. It also decides what a sale costs. */
function WhatIsUsed({ usesMember, usesQuantity }: { usesMember: boolean; usesQuantity: boolean }) {
  if (usesMember && usesQuantity) return null
  if (usesQuantity) return <Notice kind="warn" quiet title="ร้านเปิดให้ราคาตามจำนวนใช้กับยาแล้ว แต่ราคาสมาชิกยังไม่ถูกใช้">สินค้านี้เป็นยา หรือยังรอเภสัชกรยืนยันว่าไม่ใช่ยา ราคาสมาชิกที่ตั้งไว้จะเก็บไว้เฉย ๆ</Notice>
  return <Notice kind="warn" quiet title={usesMember ? 'ราคาตามจำนวนยังไม่ถูกใช้' : 'สินค้านี้ใช้ราคาปลีกอย่างเดียว'}>สินค้านี้เป็นยา หรือยังรอเภสัชกรยืนยันว่าไม่ใช่ยา ตั้งราคาสมาชิกและราคาตามจำนวนไว้ได้ แต่ยังไม่ถูกใช้ตอนขาย</Notice>
}

type RowsProps = { unit: UnitPrices; isBusy: boolean; onAsk: (what: Ask) => void }
const retail: Which = { priceType: 'retail', minQty: 1 }
const member: Which = { priceType: 'member', minQty: 1 }

function PricesNow({ unit, isUsed, isBusy, onAsk }: RowsProps & { isUsed: (which: Which) => boolean }) {
  const steps = unit.now.filter(({ priceType, minQty }) => priceType === 'retail' && minQty > 1)
  return (
    <>
      <ul className="flex flex-col gap-3">
        {[retail, member, ...steps].map((which) => {
          const price = unit.now.find(same(which))
          const name = nameOf(which, unit.name)
          return (
            <Row key={`${which.priceType} ${which.minQty}`} name={name} note={price && !isUsed(which) && 'ยังไม่ถูกใช้ตอนขาย'} amount={price && amountOf(price, unit.name)} about={price && `ตั้ง${whoAndSince(price)}`}>
              <Button variant="outline" size="sm" busy={isBusy} aria-label={`${price ? 'เปลี่ยน' : 'ตั้ง'}${name}: ${unit.name}`} onClick={() => onAsk({ form: 'set', which: { priceType: which.priceType, minQty: which.minQty } })}>{price ? 'เปลี่ยน' : 'ตั้งราคา'}</Button>
              {price && <Button variant="ghost" size="sm" busy={isBusy} aria-label={`เลิกใช้${name}: ${unit.name}`} onClick={() => onAsk({ form: 'stop', price })}>เลิกใช้</Button>}
            </Row>
          )
        })}
      </ul>
      <div><Button variant="outline" size="sm" busy={isBusy} aria-label={`เพิ่มราคาตามจำนวน: ${unit.name}`} onClick={() => onAsk({ form: 'set', which: { priceType: 'retail' } })}>เพิ่มราคาตามจำนวน</Button></div>
    </>
  )
}

function PricesLater({ unit, isBusy, onAsk }: RowsProps) {
  return (
    <section aria-label={`ราคาที่ตั้งล่วงหน้า: ${unit.name}`} className="flex flex-col gap-3 border-t border-border pt-3">
      <p className="font-display text-sm font-semibold text-muted-foreground">ตั้งล่วงหน้าไว้ ยังไม่เริ่มใช้</p>
      <ul className="flex flex-col gap-3">
        {unit.later.map((price) => {
          const [name, begins] = [nameOf(price, unit.name), formatDateTime(price.startsAt)]
          return (
            <Row key={price.id} name={`${name} ตั้งแต่ ${begins}`} amount={amountOf(price, unit.name)} about={`ตั้ง${whoSet(price)}`}>
              <Button variant="ghost" size="sm" busy={isBusy} aria-label={`ยกเลิก${name} ที่จะเริ่ม ${begins}: ${unit.name}`} onClick={() => onAsk({ form: 'cancel', price })}>ยกเลิก</Button>
            </Row>
          )
        })}
      </ul>
    </section>
  )
}

function Row({ name, amount, note, about, children }: { name: string; /** Undefined: there is none, which is not 0. */ amount?: string; note?: string | false; about?: string; children: ReactNode }) {
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
      <div className="min-w-48 flex-1 wrap-anywhere">
        <p>{name}: {amount ? <span className="font-semibold tabular-nums">{amount}</span> : <span className="rounded-sm border border-dashed border-unknown-border bg-unknown-surface px-2 py-0.5 font-display text-sm font-semibold text-unknown-foreground">ยังไม่ได้ตั้ง</span>}{note && <span className="text-sm text-muted-foreground"> · {note}</span>}</p>
        {about && <p className="text-sm text-muted-foreground">{about}</p>}
      </div>
      <div className="flex gap-2">{children}</div>
    </li>
  )
}

type EndPriceProps = { asking: SeenUnit; form: 'stop' | 'cancel'; price: ProductPrice; productId: number; onSend: (request: Promise<{ status: number; data: unknown }>, what: string) => Promise<unknown>; onCancel: () => void }

function EndPrice({ asking, form, price, productId, onSend, onCancel }: EndPriceProps) {
  const { unit, baseUnit } = asking
  const { priceType, minQty, startsAt } = price
  const [name, amount] = [nameOf(price, unit.name), amountOf(price, unit.name)]
  const body = { version: unit.version, readAt: unit.readAt, unit: unit.name, baseUnit, priceType, minQty }
  if (form === 'cancel') {
    const begins = formatDateTime(startsAt)
    return (
      <ConfirmDialog title={`ยกเลิก${name}ที่ตั้งล่วงหน้า: ${unitWords(unit, baseUnit)}`} description={`${amount} ที่จะเริ่ม ${begins} จะไม่เริ่มใช้ ${unit.now.some(same(price)) ? 'ราคาตอนนี้ใช้ต่อ' : `ตอนนี้ยังไม่ได้ตั้ง${name}`}`} confirm="ยกเลิกราคาล่วงหน้า" cancel="ไม่ยกเลิก" onCancel={onCancel}
        onConfirm={async () => { await onSend(cancelProductPrice(productId, unit.id, { ...body, startsAt }, { signal: inTime() }), `ยกเลิก${name}ที่จะเริ่ม ${begins}`) }} />
    )
  }
  const until = unit.later.some((each) => same(price)(each) && each.priceSatang !== null) ? 'ราคาที่ตั้งล่วงหน้าจะเริ่ม' : 'จะตั้งใหม่'
  return (
    <ConfirmDialog title={`เลิกใช้${name}: ${unitWords(unit, baseUnit)}`} description={`${amount} จะเลิกใช้ทันทีในสาขานี้ ประวัติยังอยู่${same(retail)(price) ? ` หน่วยนี้จะไม่มีราคาปลีกจนกว่า${until}` : ''}`} confirm="เลิกใช้ราคานี้" cancel="ยังไม่เลิกใช้" onCancel={onCancel}
      onConfirm={async () => { await onSend(setProductPrice(productId, unit.id, { ...body, priceSatang: null, isTotal: false }, { signal: inTime() }), `เลิกใช้${name}`) }}>
      <StillToCome of={asking} which={price} />
    </ConfirmDialog>
  )
}
