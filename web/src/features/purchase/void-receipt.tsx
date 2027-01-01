import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState, type RefObject } from 'react'
import type { GoodsReceipt, GoodsReceiptCorrected, GoodsReceiptSetPrice, GoodsReceiptShortLine, GoodsReceiptUnit, GoodsReceiptVoidConflict, GoodsReceiptVoided, Problem } from '@/api/api.gen.schemas'
import { getGetShopQueryKey, getShop } from '@/api/org'
import { correctGoodsReceipt, getPreviewGoodsReceiptVoidQueryKey, previewGoodsReceiptVoid, voidGoodsReceipt } from '@/api/purchase'
import { newKey } from '@/local/new-key'
import { inTime, loaded, problemOf, resultOf } from '@/ui/answers'
import { Button } from '@/ui/button'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { TextField } from '@/ui/form-fields'
import { bahtOf } from '@/ui/money'
import { Notice } from '@/ui/notice'
import { UNKNOWN } from '@/ui/unknown'
import { quickestReader } from './decide-proposal'
import { hasVAT, priceUnit } from './receipt-draft'
import { asked } from './receipt-prices'
import { useProducts, useReceipt } from './receipt-view'

const n = (count: number) => count.toLocaleString('en-US')
/** 23 tablets that came in boxes of 10: 2 boxes and 3 tablets. */
function amountOf(count: number, { unitName, unitFactor, baseUnit }: GoodsReceiptUnit) {
  const [all, whole, rest] = [`${n(count)} ${baseUnit}`, Math.floor(count / unitFactor), count % unitFactor]
  return whole === 0 || unitName === baseUnit ? all : `${n(whole)} ${unitName}${rest ? ` ${n(rest)} ${baseUnit}` : ''} (${all})`
}

/** Every list that shows the receipt, or what it brought into stock. Not what voiding it would do. */
const showNew = (client: QueryClient) => client.invalidateQueries({ predicate: ({ queryKey: [path] }) => /^\/api\/(goods-receipts(\/\d+)?|expiring-lots|pending|price-proposals|products(\/.*)?)$/.test(`${path}`) })

/** Why not, and what to do next. The server has one text for both requests, and that does not always fit. */
function refusalOf({ code, message = '' }: Partial<Problem>, isCorrecting: boolean, isVoided: boolean) {
  if (code === 'receipt_of_other') return `คุณไม่มีสิทธิ์เห็นทุน และใบนี้มีคนอื่นคีย์หรือยืนยันด้วย หรือไม่ทราบว่าใครคีย์ ร่างใหม่จะแสดงยอดเงินที่คุณดูไม่ได้ ให้คนที่มีสิทธิ์เห็นทุนแก้ หรือ${isVoided ? '' : 'ยกเลิกใบแล้ว'}เริ่มใบใหม่ที่หน้ารับเข้า`
  if (code === 'receipt_not_found') return isCorrecting ? 'ร่างที่มาแทนอาจเพิ่งถูกทิ้ง ลองอีกครั้ง' : 'ไม่พบใบนี้ในสาขานี้ กลับไปดูทุกใบ'
  if (code === 'receipt_discarded') return 'ร่างที่เริ่มไว้ถูกทิ้งไปแล้ว กดอีกครั้งเพื่อเริ่มร่างใหม่'
  if (code === 'request_reused') return 'คำขอซ้ำกับงานอื่น กดอีกครั้ง โปรแกรมจะส่งเป็นคำขอใหม่'
  if (code === 'receipt_draft') return 'ใบนี้ยังเป็นร่าง ไม่มีของในสต็อกให้ยกเลิก ทำต่อหรือทิ้งร่างที่หน้ารับเข้า'
  return message
}

/** They stay as they are after the receipt is voided, so somebody has to see whether they still fit. */
export function SetPrices({ prices, nameOf }: { prices: GoodsReceiptSetPrice[]; nameOf: (productId: number) => string }) {
  if (prices.length === 0) return null
  return (
    <Notice kind="warn" title={`ราคาขายที่ตั้งจากใบนี้ ${n(prices.length)} หน่วยไม่ย้อนกลับ`}>
      <ul className="list-disc pl-5 wrap-anywhere">
        {prices.map(({ productId, unit, beforeSatang, priceSatang, nowSatang }) => <li key={unit.unitId}>{nameOf(productId)} · {priceUnit(unit)}: ก่อนใบนี้ {asked(beforeSatang)} · ใบนี้ตั้ง {bahtOf(priceSatang)} · ตอนนี้ {nowSatang === null ? 'ไม่มีราคา หรือเลิกใช้หน่วยนี้แล้ว' : `${bahtOf(nowSatang)}${nowSatang === priceSatang ? '' : ' (เปลี่ยนหลังจากใบนี้ตั้ง)'}`}</li>)}
      </ul>
      <p>ดูว่าต้องตั้งใหม่หรือไม่ คนที่มีสิทธิ์แก้ราคาตั้งที่หน้ารายการสินค้า</p>
    </Notice>
  )
}

/** now: what is known of the receipt since. */
export type VoidCame = { said?: string; now?: Partial<GoodsReceipt>; /** No answer came: it may be done. */ isLost?: boolean; prices?: GoodsReceiptSetPrice[] }
type VoidReceiptProps = { receipt: GoodsReceipt; /** Begins a draft in its place too. */ isCorrecting: boolean; /** The same for every try of one receipt, also after the dialog was closed, so that they begin one draft. */ keyRef: RefObject<string | undefined>; /** An earlier try got no answer. */ wasLost: boolean; onDraft: (id: number) => void; onClose: (came: VoidCame) => void }

/** Voids a receipt or corrects it. One that is voided already only gets a draft. What was typed goes with the dialog, so with the lock too. */
export function VoidReceipt({ receipt, isCorrecting, keyRef, wasLost, onDraft, onClose }: VoidReceiptProps) {
  const { id, details: { lines } } = receipt
  const client = useQueryClient()
  const [isVoided] = useState(receipt.status === 'voided')
  const { nameOf, isLoaded: isNamed, error: noNames, refetch: refetchNames } = useProducts(lines.map(({ productId }) => productId))
  const { data, error, refetch } = useQuery({
    queryKey: getPreviewGoodsReceiptVoidQueryKey(id),
    queryFn: ({ signal }) => loaded(previewGoodsReceiptVoid(id, { signal: AbortSignal.any([signal, inTime()]) })),
    enabled: !isVoided, retry: false, networkMode: 'always', refetchOnWindowFocus: false, staleTime: Infinity, gcTime: 0,
  })
  const [reason, setReason] = useState('')
  const [wrong, setWrong] = useState<string>()
  const [refused, setRefused] = useState<string>()
  const [isUnsure, setIsUnsure] = useState(false)
  /** What the server said when it was sent. It may differ from what it said before. */
  const [gone, setGone] = useState<GoodsReceiptShortLine[]>()
  const short = gone ?? data?.short ?? []
  const isReady = isVoided || (!!data && !error && short.length === 0 && isNamed)
  const isTooLate = problemOf(error).code === 'receipt_voided'
  const isMaybeMine = wasLost || isUnsure
  const already = isMaybeMine ? 'ใบนี้ถูกยกเลิกแล้ว อาจเป็นคำขอก่อนหน้าของคุณ' : 'มีคนยกเลิกใบนี้ไปก่อนแล้ว'
  /** When the button last became another one. A press right after it is the second one of a double click. */
  const lookedAt = useRef(-Infinity)

  const body = useRef<HTMLDivElement>(null)
  // On a small screen somebody may have scrolled down to the button.
  useEffect(() => { if (refused || isUnsure || gone) body.current?.scrollIntoView({ block: 'start' }) }, [refused, isUnsure, gone])
  useEffect(() => { if (wrong) body.current?.querySelector<HTMLElement>('[aria-invalid=true]')?.focus() }, [wrong])
  /** The page is closed or the screen is locked: another person may use the device by now, so it must not move under them. */
  const isGone = useRef(false)
  useEffect(() => { isGone.current = false; return () => { isGone.current = true } }, [])

  function close(came: VoidCame) {
    onClose(came)
    void showNew(client)
  }
  const tooLate = () => close({ said: isMaybeMine ? `${already} ${isCorrecting ? 'ถ้ามีร่างที่มาแทนแล้ว เปิดจากปุ่มข้างบน' : 'ดูว่าใครยกเลิกและเหตุผล'}` : `${already} ${isCorrecting ? 'จึงยังไม่ได้เริ่มร่าง' : 'ไม่ได้ยกเลิกซ้ำ'}` })
  async function send() {
    if (isTooLate) return tooLate()
    if (!isReady) { await Promise.all([refetch(), isNamed || refetchNames()]); lookedAt.current = performance.now(); return setGone(undefined) }
    if (performance.now() - lookedAt.current < quickestReader) return
    const why = reason.trim()
    setRefused(undefined)
    setWrong(isVoided || why ? undefined : 'ใส่เหตุผลที่ยกเลิก')
    if (!isVoided && !why) return body.current?.querySelector('input')?.focus()
    keyRef.current ??= newKey()
    const answer = await (isCorrecting ? correctGoodsReceipt(id, isVoided ? {} : { reason: why }, { signal: inTime(), headers: { 'Idempotency-Key': keyRef.current } }) : voidGoodsReceipt(id, { reason: why }, { signal: inTime() })).catch(() => undefined)
    if (isGone.current) return void showNew(client)
    const { isDone, isUnsure: isLost, problem } = resultOf(answer)
    if (!answer || isLost) return setIsUnsure(true)
    if (isDone || problem.code === 'request_reused' || problem.code === 'receipt_discarded') keyRef.current = undefined
    if (isDone) {
      const { voided, draft, prices } = answer.data as GoodsReceiptVoided & Partial<GoodsReceiptCorrected>
      if (!draft) return close({ said: `ยกเลิกใบแล้ว ของออกจากสต็อก ${n(lines.length)} บรรทัด${voided.waitAgain ? ` · ของที่ขายไปก่อนรับเข้า ${n(voided.waitAgain)} รายการกลับไปค้างรับเข้า` : ''}`, now: { status: 'voided', voided }, prices })
      // The server takes the reason again only from who voided it, so then the draft is theirs too.
      if (draft.isNew || (isUnsure && !isVoided)) { void showNew(client); return onDraft(draft.id) }
      return close({ said: `${isMaybeMine ? 'มีร่างที่มาแทนอยู่แล้ว อาจเป็นของคุณหรือของคนอื่น' : 'ไม่ได้เริ่มร่างเพิ่ม เพราะมีคนเริ่มไว้แล้ว'} เปิดดูก่อนว่าจะทำต่อหรือไม่`, now: { status: 'voided', voided, replacedBy: { id: draft.id, status: draft.status, receiptNo: null } }, prices })
    }
    if (problem.code === 'receipt_voided') return tooLate()
    if (problem.code === 'goods_gone') { setIsUnsure(false); return setGone((answer.data as GoodsReceiptVoidConflict).short ?? []) }
    const field = problem.fields?.find((each) => each.field === 'reason')?.message
    setWrong(field)
    if (field) setIsUnsure(false) // the same reason was refused before too, so nothing was done
    else setRefused(refusalOf(problem, isCorrecting, isVoided))
  }

  const did = isVoided ? 'เริ่มร่าง' : isCorrecting ? 'แก้ใบ' : 'ยกเลิกใบ'
  const unsure = `ไม่ทราบว่า${did}แล้วหรือยัง`
  const lineOf = (line: number, productId: number, lotNo: string | null) => `${line + 1}. ${nameOf(productId)} · Lot ${lotNo ?? UNKNOWN} · `
  return (
    <ConfirmDialog startAtTop title={isVoided ? 'เริ่มร่างใหม่จากใบที่ยกเลิก' : `${did} ${receipt.receiptNo ?? ''}`} onConfirm={send} onCancel={() => (isUnsure ? close({ said: `${unsure} ดูสถานะของใบก่อนทำต่อ`, isLost: true }) : isTooLate ? tooLate() : onClose({}))}
      description={isVoided ? 'ร่างมีทุกบรรทัดตามใบเดิม สต็อกไม่เปลี่ยนจนกว่าจะยืนยันร่าง' : isCorrecting ? 'ยกเลิกใบนี้ แล้วเริ่มร่างใหม่ที่มีทุกบรรทัดตามเดิมให้แก้ ของกลับเข้าสต็อกเมื่อยืนยันร่าง' : 'ของทุกบรรทัดออกจากสต็อก ใบเดิมยังดูได้ ยกเลิกแล้วเอากลับไม่ได้'}
      confirm={isTooLate ? 'ดูใบล่าสุด' : !isReady ? (short.length > 0 ? 'ตรวจอีกครั้ง' : 'ลองใหม่') : isUnsure ? 'ส่งอีกครั้ง' : isVoided ? 'เริ่มร่างใหม่' : isCorrecting ? 'ยกเลิกใบนี้แล้วเริ่มร่าง' : `ยกเลิกใบ ของออก ${n(lines.length)} บรรทัด`}>
      <div ref={body} className="flex flex-col gap-4">
        {isUnsure && <Notice kind="unknown" title={unsure}>ไม่ได้คำตอบจากเซิร์ฟเวอร์ กดส่งอีกครั้งได้ ผลไม่ซ้ำ</Notice>}
        {refused && <Notice kind="block" title={isUnsure ? refused : `ยังไม่ได้${did} ${refused}`} />}
        {!isVoided && !error && (!data || (!isNamed && !noNames)) && <p role="status">กำลังโหลด…</p>}
        {error && <Notice kind={isTooLate ? 'warn' : 'block'} title={isTooLate ? already : error.message}>{!isTooLate && `โหลดไม่ได้ว่าของยังอยู่ครบหรือไม่ จึงยัง${did}ไม่ได้`}</Notice>}
        {!isVoided && !isTooLate && !isNamed && noNames && <Notice kind="block" title={`โหลดชื่อสินค้าไม่ได้ จึงยัง${did}ไม่ได้`}>{noNames.message}</Notice>}
        {!error && short.length > 0 && (
          <Notice kind="block" title={`${did}ไม่ได้ ของออกจากร้านไปแล้ว ${n(short.length)} บรรทัด`}>
            <ul className="wrap-anywhere">{short.map(({ line, productId, lotNo, missing, unit }) => <li key={line}>{lineOf(line, productId, lotNo)}ขาด {amountOf(missing, unit)}</li>)}</ul>
            <p>ยังไม่มีอะไรเปลี่ยน ทำได้เมื่อของกลับมาครบ ถ้าผิดแค่เลข Lot หรือวัน แก้ที่บรรทัดนั้นได้โดยไม่ต้องยกเลิกใบ</p>
          </Notice>
        )}
        {isReady && !isVoided && (
          <>
            <section aria-label="ของที่จะออกจากสต็อก" className="text-md">
              <h3 className="font-display text-sm font-semibold">ของที่จะออกจากสต็อก รวมของแถม</h3>
              <ul className="wrap-anywhere">{lines.map(({ productId, lotNo, qty, freeQty, unitId, unitName, unitFactor, baseUnit }, i) => <li key={i}>{lineOf(i, productId, lotNo)}ออก {unitId === null || !unitFactor || qty === null || freeQty === null ? UNKNOWN : amountOf((qty + freeQty) * unitFactor, { unitId, unitName: unitName ?? UNKNOWN, unitFactor, baseUnit: baseUnit ?? UNKNOWN })}</li>)}</ul>
            </section>
            {!!data?.waitAgain && <p className="text-md">ตอนนี้จะมี {n(data.waitAgain)} รายการกลับไปค้างรับเข้า เพราะขายไปก่อนแล้วตัดจากใบนี้ จำนวนข้างบนรวมส่วนนี้ด้วย บิลไม่เปลี่ยน</p>}
            {!isCorrecting && !!data?.keptApart?.length && (
              <Notice kind="warn" title={`ในนี้กักหรือรอทำลายอยู่ ${n(data.keptApart.length)} รายการ`}>
                <ul className="list-disc pl-5 wrap-anywhere">{data.keptApart.map(({ productId, qty }) => <li key={productId}>{nameOf(productId)} · {n(qty)} {lines.find((each) => each.productId === productId)?.baseUnit ?? 'หน่วยฐาน'}</li>)}</ul>
                <p>ถ้าจะคีย์ใบนี้ใหม่ ให้กดไม่ทำ แล้วใช้ “แก้ใบ” ของส่วนนี้จะยังแยกไว้ในใบใหม่ ถ้าคีย์ใบใหม่เอง โปรแกรมจะนับเป็นของขายได้ทั้งหมด</p>
              </Notice>
            )}
            {data && <SetPrices prices={data.prices} nameOf={nameOf} />}
            <TextField label="เหตุผลที่ยกเลิก" hint="เก็บไว้กับใบ แก้ทีหลังไม่ได้ · อย่าใส่ชื่อหรือข้อมูลของลูกค้า" autoComplete="off" maxLength={200} value={reason} error={wrong} readOnly={isUnsure} onChange={(next) => { setReason(next); setWrong(undefined) }} />
          </>
        )}
      </div>
    </ConfirmDialog>
  )
}

const rate = (hundredths: number | null | undefined) => (typeof hundredths === 'number' ? `${bahtOf(hundredths)}%` : UNKNOWN)

/** Of a draft that somebody began from a voided receipt. */
export function InPlaceOf({ draft, onOpen }: { draft: GoodsReceipt; onOpen: (id: number) => void }) {
  const old = useReceipt(draft.replaces?.id ?? 0, 'beside', !!draft.replaces)
  const isAsked = hasVAT(draft.details.taxMode) && draft.details.vatRate === null
  const shop = useQuery({ queryKey: getGetShopQueryKey(), queryFn: ({ signal }) => loaded(getShop({ signal: AbortSignal.any([signal, inTime()]) })), enabled: !!draft.replaces && isAsked, retry: false, networkMode: 'always', refetchOnWindowFocus: false })
  if (!draft.replaces) return null
  const [was, now] = [old.data?.details, isAsked ? shop.data?.printed.vatRate : draft.details.vatRate]
  const isLoaded = (!!was || !!old.error) && (!isAsked || !shop.isPending)
  const isOther = !draft.isMoneyHidden && hasVAT(draft.details.taxMode) && isLoaded && (!was || hasVAT(was.taxMode)) && (rate(was?.vatRate) !== rate(now) || rate(now) === UNKNOWN)
  return (
    <Notice kind="warn" title={`ร่างนี้แทนใบ ${draft.replaces.receiptNo ?? UNKNOWN} ที่ยกเลิกแล้ว`} actions={<Button variant="outline" size="sm" onClick={() => onOpen(draft.replaces?.id ?? 0)}>เปิดใบเดิม</Button>}>
      <p>ของในร่างยังไม่อยู่ในสต็อกจนกว่าจะยืนยัน</p>
      {!!old.data?.voided?.waitAgain && <p>ตอนยกเลิกใบเดิม {n(old.data.voided.waitAgain)} รายการกลับไปค้างรับเข้า ยืนยันร่างนี้แล้วโปรแกรมตัดให้อีกครั้งเท่าที่ตรงกัน</p>}
      {isOther && <p>อัตรา VAT ใบเดิม {rate(was?.vatRate)} ร่างนี้ {rate(now)}{isAsked && ' (อัตราของร้านตอนนี้)'} ดูบิลแล้วใส่อัตราที่ถูกในช่องอัตรา VAT</p>}
    </Notice>
  )
}
