import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { BillPayMethod, BillReturnable, BillReturnedLineCondition } from '@/api/api.gen.schemas'
import { Button } from './button'
import { ConfirmDialog } from './confirm-dialog'
import { RadioField, SelectField, TextField } from './form-fields'
import { bahtOf } from './money'
import { Notice } from './notice'
import { english } from './scan'
import { asPaid, base, comesTo, goodsOf, inCoins, qtyIn, qtyWords, refundedOf, restOf, stuckOf, whyStuck, type Goods, type Paid, type ToGive } from './return-money'
import { conditions, lotName, noLot, Told, waysOf, whyNotKnown, whyRefused, type Giver, type Outcome, type Returns, type ToReturn } from './return-told'
import { count, methods } from './said'

/** In milliseconds. The button says something else since a moment, and a second press was meant for what it said before. A slow scanner sends its Enter in the same time. */
const rest = 600
const reasons = ['ลูกค้าเปลี่ยนใจ', 'หยิบหรือคิดเงินผิด', 'สินค้าชำรุด', 'เปลี่ยนเป็นสินค้าอื่น']
const goesTo: Record<BillReturnedLineCondition, string> = {
  unchecked: 'ไปที่กักสินค้า ขายไม่ได้จนกว่าจะมีคนตรวจ', unsellable: 'ไปที่กักสินค้า รอทำลายหรือคืนผู้ขาย',
  sellable: 'กลับล็อตเดิมและขายได้ทันที · ยา หรือของที่อาจเป็นยา ต้องให้เภสัชกรของสาขาตรวจและกดคืนเอง',
}
/** Of goods without a lot, which are in no list of what is kept apart. */
const staysOut: typeof goesTo = {
  unchecked: 'แยกไว้ ห้ามขายจนกว่าจะมีคนตรวจ เมื่อรับของนี้เข้าแล้ว ให้ย้ายจำนวนนี้ไปที่กัก', unsellable: 'แยกไว้ ห้ามขาย เมื่อรับของนี้เข้าแล้ว ให้ย้ายจำนวนนี้ไปที่กัก',
  sellable: 'วางขายได้ทันที · ยา หรือของที่อาจเป็นยา ต้องให้เภสัชกรของสาขาตรวจและกดคืนเอง',
}
const held = <Notice kind="warn" title="ล็อตที่คนขายบอกมีของถูกกักหรือรอทำลายอยู่">ดูเหตุที่กักก่อนเลือกว่าขายต่อได้</Notice>
type Lot = BillReturnable['lots'][number]
interface Typed { text: string; isBase: boolean; condition: BillReturnedLineCondition }
const keyOf = (line: number, { lotId }: Lot) => `${line}:${lotId}`

type ReturnDialogProps = {
  billId: number; billNo: string | null; lines: readonly Goods[]; payments: readonly Paid[]; data: ToGive
  /** Whether it is known already that these can be sold again, or not. Missing: whoever is asked decides. */
  maySell?: (line: number, lotId: number) => boolean
  /** All that is left of the bill comes back, and nothing is chosen. */
  isVoid: boolean
  giver: Giver; returns: Returns
  /** The bill may not be as it was when it was loaded. */
  onChanged: () => void
  onClose: () => void
  focusAfter: () => HTMLElement | null
  /** What was scanned over this. */
  children?: ReactNode
}
/** Goods of one bill come back, and the customer gets money (test/scenarios/BIL-03.md, from S41 on). */
export function ReturnDialog({ billId, billNo, lines, payments, data, maySell, isVoid, giver, returns, onChanged, onClose, focusAfter, children }: ReturnDialogProps) {
  const left = restOf(data)
  const cannotSell = (line: number, lot: Lot) => lot.isExpired || maySell?.(line, lot.lotId) === false
  const goTo = (condition: BillReturnedLineCondition, those: readonly Lot[]) => (returns.isHere ? (condition === 'sellable' ? 'กลับล็อตเดิมเมื่อใบคืนถึงเซิร์ฟเวอร์' : goesTo[condition])
    : [those.some((lot) => lot.lotId !== noLot) && goesTo[condition], those.some((lot) => lot.lotId === noLot) && `${those.length > 1 ? 'ของที่ไม่ทราบล็อต ' : ''}${staysOut[condition]}`].filter(Boolean).join(' · '))
  const goods = goodsOf(lines)
  const anew = (line: number, lot: Lot): Typed => ({ text: '', isBase: lot.leftQty < goods(line).unit.per, condition: 'unchecked' })
  const [typed, setTyped] = useState((): Record<string, Typed> => {
    const [one, more] = left
    // Nothing else can be meant.
    const isOne = one && !more && data.lines.every((its) => !stuckOf(its)) && data.lines.find(({ line }) => line === one.line)?.lots.length === 1 && one.lot.leftQty === goods(one.line).unit.per
    return isOne ? { [keyOf(one.line, one.lot)]: { ...anew(one.line, one.lot), text: '1' } } : {}
  })
  const [all, setAll] = useState<BillReturnedLineCondition>('unchecked')
  const [reason, setReason] = useState('')
  const [chosen, setChosen] = useState<string>()
  const [isPressed, setPressed] = useState(false)
  /** Without a title it is about the amount that changed. */
  const [note, setNote] = useState<{ title?: string; text: string }>()
  /** What the server says that a choice comes to, until what it says of the bill is loaded. */
  const [said, setSaid] = useState<{ of: string; satang: number }>()
  /** What was asked for and is not over: no answer yet, or the money is to be given. */
  const [last, setAsked] = useState<{ its: ToReturn; outcome: Outcome }>()
  const row = last && returns.untold?.find((each) => each.id === last.its.id)
  // The answer may come by itself.
  const asked = last && row && last.outcome.is === 'unknown' && row.outcome.is !== 'unknown' ? { ...last, outcome: row.outcome } : last
  /** Somebody was told that people still have to look at another return of this bill, and may press again. */
  const [isLooked, setLooked] = useState(false)
  /** Somebody was told in another tab, and may have given the money. */
  const [isTold, setTold] = useState(false)
  const box = useRef<HTMLDivElement>(null)

  const rows = left.map(({ line, lot }) => {
    const { unit } = goods(line)
    const its = typed[keyOf(line, lot)] ?? anew(line, lot)
    return { line, lot, unit, its, qty: isVoid ? lot.leftQty : qtyIn(its.text, its.isBase ? 1 : unit.per, lot.leftQty) }
  })
  const parts = rows.flatMap(({ line, lot, its, qty }) => (qty ? [{ line, lotId: lot.lotId, qty, condition: !isVoid ? its.condition : all === 'sellable' && cannotSell(line, lot) ? 'unchecked' as const : all }] : []))
  const stuck = isVoid ? data.lines.filter((its) => stuckOf(its)) : []
  const of = JSON.stringify(parts.map(({ line, lotId, qty }) => [line, lotId, qty]))
  /** Before the cash of it is raised. */
  const worth = !parts.length ? null : said?.of === of ? said.satang : comesTo(data, parts)
  const paid = worth === null ? null : asPaid(payments, data.returns, worth)
  const way = (chosen === 'paid' && !paid ? undefined : chosen) ?? (paid ? 'paid' : '')
  const gives = inCoins(!worth || !way ? [] : way === 'paid' ? paid! : [{ method: way as BillPayMethod, channel: null, amountSatang: worth }], data)
  const amount = worth === null ? null : worth + gives.up
  const wrong = {
    goods: !parts.length ? 'ใส่จำนวนของที่ลูกค้านำมาคืน' : rows.some(({ qty }) => qty === undefined) ? 'แก้จำนวนที่ใส่ไม่ถูกก่อน' : amount === null ? 'คิดเงินคืนไม่ได้ ปิดแล้วเปิดบิลใหม่' : undefined,
    reason: /\p{L}/u.test(reason) && !/^\d{6,}$/.test(english(reason.trim())) ? undefined : 'กดเลือกหรือพิมพ์เหตุผลเป็นคำ ไม่ใช่ขีดหรือบาร์โค้ด', // a scanner may have written here, also with a Thai keyboard
    way: way ? undefined : 'เลือกวิธีคืนเงิน',
  }
  const confirm = isTold ? undefined : asked ? (asked.outcome.is === 'unknown' ? 'ถามอีกครั้ง' : undefined) : stuck.length ? undefined : `${isVoid ? 'ยกเลิกบิล' : 'คืนสินค้า'}${amount === null ? '' : ` คืนเงิน ${bahtOf(amount)}`}`
  const since = useRef({ of: '', at: Infinity })
  const before = refundedOf(data.returns)
  const now = `${said?.satang} ${data.cashStepSatang} ${before} ${asked?.outcome.is}`
  useEffect(() => { if (since.current.of !== now) since.current = { of: now, at: performance.now() } }, [now])

  /** What is not known yet stays, and what was refused can be put right here. */
  async function settle(its: ToReturn, outcome: Outcome) {
    const is = await returns.store()?.standing(its.id)
    if (!box.current) return
    const as = is && 'as' in is ? is.as : undefined
    if (as === 'seen') { onChanged(); setTold(true); return }
    if (outcome.is === 'refused') {
      void returns.store()?.see(its.id)
      setAsked(undefined)
      const { code, amountSatang } = outcome.because
      if (code === 'waits_for_people') setLooked(true)
      if (code === 'amount_changed' && typeof amountSatang === 'number') {
        setSaid({ of: JSON.stringify(its.asks.lines.map(({ line, lotId, qty }) => [line, lotId, qty])), satang: amountSatang })
        setNote({ text: 'ดูยอดใหม่ แล้วกดอีกครั้งถ้าจะคืนตามนี้' })
      } else setNote({ title: 'ยังไม่ได้คืน ห้ามจ่ายเงิน', text: whyRefused(outcome) })
      onChanged()
    } else if (outcome.is === 'unknown' && as === 'none' && ['no_room', 'storage', 'newer_page'].includes(outcome.because)) {
      // What this device could not keep was never sent.
      setAsked(undefined)
      setNote({ title: 'ยังไม่ได้ส่ง ห้ามจ่ายเงิน', text: whyNotKnown(outcome) })
    } else setAsked({ its, outcome })
    box.current?.focus()
  }
  async function ask(its: ToReturn) {
    const outcome = await returns.store()?.giveBack(its)
    // Closed meanwhile: it stays untold, and is shown with the bill.
    if (outcome && box.current) await settle(its, outcome)
  }
  async function save() {
    if (performance.now() - since.current.at < rest) return
    if (asked) return ask(asked.its)
    setPressed(true)
    if (wrong.goods || wrong.reason || wrong.way || amount === null) return
    setNote(undefined)
    const till = await returns.store()?.till()
    if (!till || 'is' in till || till.shopId !== giver.shopId) return setNote({ title: 'ยังไม่ได้ส่ง ห้ามจ่ายเงิน', text: 'ไม่ทราบว่าเบราว์เซอร์นี้เป็นเครื่องใดของสาขานี้ เปิดหน้าขายหนึ่งครั้งขณะต่อเซิร์ฟเวอร์ แล้วลองใหม่' })
    await ask({ till, id: returns.newKey(), billId, billNo, isLooked, staffId: giver.staffId, at: giver.now(), asks: { reason: reason.trim(), amountSatang: amount, lines: parts, payments: gives.payments, isVoid } })
  }

  // When it is gone, somebody was told: here, or in another tab, and then nobody may pay again.
  const wasThere = useRef(false)
  useEffect(() => {
    if (row || !last) wasThere.current = !!row
    else if (wasThere.current && returns.untold) onClose()
  })

  // Enter never gives money back, but on the button for it, and there not after a letter: a scanner ends with one, and a slow one looks like a person.
  const letter = useRef(-Infinity)
  function onKey(event: KeyboardEvent) {
    const isOnButton = event.target instanceof HTMLButtonElement
    if (event.key.length === 1 && event.key !== ' ') letter.current = event.timeStamp
    else if (event.key === 'Enter' ? !isOnButton || event.timeStamp - letter.current < rest : event.key === ' ' && isOnButton && event.timeStamp - letter.current < rest) event.preventDefault()
  }
  const change = (line: number, lot: Lot, its: Typed) => { setNote(undefined); setTyped({ ...typed, [keyOf(line, lot)]: its }) }
  const field = ({ line, lot, unit, its, qty }: (typeof rows)[number]) => {
    const [per, name] = its.isBase ? [1, base] : [unit.per, unit.name]
    const only = conditions.filter(([each]) => each !== 'sellable' || !cannotSell(line, lot))
    return (
      <div key={lot.lotId} role="group" aria-label={`${goods(line).name} ${lotName(lot)}`} className="flex flex-col gap-2">
        <p className="text-sm">{lotName(lot)}{!lot.expiresOn && lot.lotId !== noLot && ' ดูที่กล่อง'}</p>
        <TextField label={`จำนวนที่คืน (${name})`} inputMode="numeric" autoComplete="off" value={its.text} onChange={(text) => change(line, lot, { ...its, text })} onFocus={(event) => event.target.select()}
          hint={`${qty && unit.per > 1 ? `คืน ${qtyWords(qty, unit)} · ` : ''}คืนได้อีก ${qtyWords(lot.leftQty, unit)}`} error={qty === undefined ? `ใส่จำนวนเต็มตั้งแต่ 1 ไม่เกิน ${count(Math.floor(lot.leftQty / per))} ${name}` : undefined} />
        <div className="flex flex-wrap gap-2">
          {lot.leftQty > per && <Button size="sm" variant="outline" onClick={() => change(line, lot, { ...its, text: '1' })}>1 {name}</Button>}
          <Button size="sm" variant="outline" onClick={() => { const isBase = its.isBase || lot.leftQty % unit.per > 0; change(line, lot, { ...its, isBase, text: `${lot.leftQty / (isBase ? 1 : unit.per)}` }) }}>ทั้งหมดที่เหลือ</Button>
          {unit.per > 1 && <Button size="sm" variant="outline" onClick={() => change(line, lot, { ...its, isBase: !its.isBase, text: '' })}>ใส่เป็น{its.isBase ? ` ${unit.name}` : base}</Button>}
        </div>
        {lot.isHeld && held}
        {!!qty && <RadioField label="สภาพของ" options={only} value={its.condition} hint={`${goTo(its.condition, [lot])}${lot.isExpired ? ` · ${lot.lotId === noLot ? 'ของ' : 'ล็อต'}นี้หมดอายุแล้ว จึงขายต่อไม่ได้` : ''}`} onChange={(to) => change(line, lot, { ...its, condition: to as BillReturnedLineCondition })} />}
      </div>
    )
  }
  return (
    // Around it, as the buttons of the dialog are not among its children.
    <div className="contents" onKeyDownCapture={onKey}>
      <ConfirmDialog title={isVoid ? 'ยกเลิกทั้งบิล' : 'คืนสินค้า'} startAtTop confirm={confirm} cancel={asked || isTold ? 'ปิด' : 'ไม่ทำ'} onConfirm={save} onCancel={onClose} focusAfter={focusAfter}>
        <div ref={box} tabIndex={-1} className="flex flex-col gap-4 rounded-md">
          {children}
          {isTold ? <Notice kind="block" title="มีคนรับทราบผลของใบคืนนี้ในอีกหน้าต่างแล้ว ห้ามจ่ายซ้ำ">อาจจ่ายเงินไปแล้ว ปิดหน้าต่างนี้ แล้วดูใบคืนในบิลก่อน</Notice> : asked ? (
            <Told isFresh isHere={returns.isHere} its={{ cashSatang: asked.its.asks.payments.reduce((sum, each) => sum + (each.method === 'cash' ? each.amountSatang : 0), 0), over: (asked.outcome.is === 'returned' && asked.outcome.over) || null, billId, staffId: giver.staffId, at: asked.its.at, ...row, amountSatang: asked.outcome.is === 'returned' ? asked.outcome.amountSatang : asked.its.asks.amountSatang, outcome: asked.outcome }}
              onSeen={async () => { if (asked.outcome.is === 'refused') return settle(asked.its, asked.outcome); const is = await returns.store()?.see(asked.its.id); if (typeof is === 'number') onClose(); return is }} />
          ) : <>
            {note && <Notice kind="block" title={note.title ?? `ยอดคืนเปลี่ยนเป็น ${bahtOf(amount ?? 0)} บาท ยังไม่ได้คืน ห้ามจ่ายเงิน`}>{note.text}</Notice>}
            {isVoid ? <>
              <p>ของทั้งหมดที่ยังไม่เคยคืนจะเข้าใบคืนใบเดียว บิลเดิมยังอยู่ให้ดูได้</p>
              <ul className="list-disc pl-5 wrap-anywhere">{rows.map(({ line, lot, unit, qty }) => <li key={keyOf(line, lot)}>{goods(line).name} {qtyWords(qty ?? 0, unit)} · {lotName(lot)}</li>)}</ul>
              {left.some(({ lot }) => lot.isHeld) && held}
              {stuck.length > 0 && <Notice kind="block" title="ยกเลิกทั้งบิลยังไม่ได้"><ul className="list-disc pl-5">{stuck.map((its) => <li key={its.line}>{goods(its.line).name}: {whyStuck(its)}</li>)}</ul>ของอื่นในบิลใช้ปุ่มคืนสินค้าได้</Notice>}
              {!stuck.length && <RadioField label="สภาพของทั้งบิล" options={conditions.filter(([each]) => each !== 'sellable' || left.some(({ line, lot }) => !cannotSell(line, lot)))} value={all} hint={`${goTo(all, left.filter(({ line, lot }) => all !== 'sellable' || !cannotSell(line, lot)).map(({ lot }) => lot))}${all !== 'sellable' ? '' : maySell && left.some(({ line, lot }) => cannotSell(line, lot)) ? ' · ของที่เครื่องนี้ให้ขายต่อไม่ได้เข้าที่กักสินค้าเป็น “ยังไม่ตรวจ”' : `${left.some(({ lot }) => lot.isExpired && lot.lotId !== noLot) ? ' · ล็อตที่หมดอายุแล้วไปที่กักสินค้า' : ''}${left.some(({ lot }) => lot.isExpired && lot.lotId === noLot) ? ` · ของหมดอายุที่ไม่ทราบล็อต ${staysOut.unchecked}` : ''}`}`} onChange={(to) => setAll(to as BillReturnedLineCondition)} />}
            </> : data.lines.map((its) => {
              const mine = rows.filter(({ line }) => line === its.line)
              const isMany = its.lots.length > 1
              return (
                <section key={its.line} aria-label={goods(its.line).name} className="flex flex-col gap-3 not-first:border-t not-first:border-border not-first:pt-4">
                  <h3 className="font-semibold wrap-anywhere">{goods(its.line).name}</h3>
                  {stuckOf(its) > 0 && <p>{whyStuck(its)}</p>}
                  {!stuckOf(its) && !mine.length && <p>คืนครบแล้ว</p>}
                  {isMany && mine.length > 0 && <p>ดู{returns.isHere ? 'วันหมดอายุ' : 'เลข Lot '}บนกล่องที่ลูกค้านำมา แล้วใส่จำนวนที่ Lot นั้น{mine.some(({ lot }) => lot.lotId === noLot) && ' ถ้าไม่ตรงกับ Lot ใด ใส่ที่ไม่ทราบล็อต'}</p>}
                  {mine.map(field)}
                </section>
              )
            })}
            {!stuck.length && <>
              <div className="flex flex-col gap-2">
                <TextField label={isVoid ? 'เหตุผลที่ยกเลิก' : 'เหตุผลที่คืน'} hint="ห้ามใส่ชื่อหรืออาการของลูกค้า เพราะบันทึกแล้วลบไม่ได้" error={isPressed ? wrong.reason : undefined} autoComplete="off" maxLength={200} value={reason} onChange={setReason} />
                <div role="group" aria-label="เหตุผลที่ใช้บ่อย" className="flex flex-wrap gap-2">{reasons.map((each) => <Button key={each} size="sm" variant="outline" onClick={() => setReason(each)}>{each}</Button>)}</div>
              </div>
              {!!amount && <SelectField label="คืนเงินเป็น" options={[...(paid ? [['paid', `ตามที่จ่ายมา: ${waysOf(inCoins(paid, data).payments)}`] as [string, string]] : [['', 'ไม่ทราบว่าควรคืนทางใด เลือกวิธี'] as [string, string]]), ...methods.map(([each, name]): [string, string] => [each, `${name}ทั้งหมด`])]} value={way} error={isPressed ? wrong.way : undefined} onChange={setChosen} />}
              {isPressed && wrong.goods && <Notice kind="block" title={wrong.goods} />}
              <p role="status" className="text-lg font-semibold empty:absolute">{amount !== null && (amount > 0 ? `ต้องคืนเงินลูกค้า ${bahtOf(amount)} บาท จ่ายหลังกดคืนสำเร็จ${gives.up ? ` · ปัดเงินสดขึ้น ${bahtOf(gives.up)} บาท` : ''}` : `ไม่มีเงินต้องคืน${before && data.paidSatang ? ` · คืนเงินไปแล้ว ${bahtOf(before)} จากที่จ่ายมา ${bahtOf(data.paidSatang)} บาท` : ''}`)}</p>
              {returns.isHere && <p className="text-sm text-muted-foreground">ยอดสินค้าจะเปลี่ยนเมื่อใบคืนถึงเซิร์ฟเวอร์</p>}
            </>}
          </>}
        </div>
      </ConfirmDialog>
    </div>
  )
}
