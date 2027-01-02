import { asksOfWarfarin, topics, warfarinIn, type Answer, type OfWarfarin, type Topic } from '@pharmaflow/rules'
import { X } from 'lucide-react'
import { useMemo, useRef, useState, type ReactNode } from 'react'
import { areOfAnother, askAgain, askAnew, putAside, setAnswer, setNames, setWarfarin, stillAside, withoutOldAnswers, type Aside, type Cart } from '@/local/cart'
import type { Drugs } from '@/local/drug-data'
import { countOf, withDigits } from '@/ui/answers'
import { Button, IconButton } from '@/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/ui/dialog'
import { RadioField, TextField } from '@/ui/form-fields'
import { Notice } from '@/ui/notice'
import { inrText, topicsAsked, warfarinAsked } from './gate-words'
import { HistoryPicker } from './history-picker'
import { codeWords, finderOf, hasCode, isList, isOfSomebody, listTopics, partsOf, summaryOf, withParts, type ListTopic, type Part } from './history-words'
import type { Sale } from './use-sale'

/** What was typed and does not count yet. It goes with the dialog: nothing else has it. */
type Typed = Partial<Record<'receiver' | 'buyer' | 'years' | 'months' | 'inr' | ListTopic, string>>
/** Up to this many years somebody is asked for the months too. Not from any rule: a pharmacist has to look at it. */
export const mostWithMonths = 5
const choices: [string, string][] = [['none', 'ไม่มี'], ['yes', 'มี'], ['unknown', 'ไม่ทราบ'], ['not_asked', 'ยังไม่ได้ถาม']]
const what = 'คำตอบซักประวัติ'
const anew = 'เริ่มถามคนใหม่'

/** undefined: it cannot be an age. null: nothing is typed. */
export function ageOf(typedYears: string, typedMonths: string) {
  const years = countOf(typedYears)
  const months = (years ?? Infinity) > mostWithMonths ? null : countOf(typedMonths)
  if (years === null) return null
  return years === undefined || years > 150 || months === undefined || (months ?? 0) > 11 ? undefined : { years, months }
}

/** In hundredths. undefined: it cannot be an INR. null: nothing is typed. */
export function inrOf(typed: string) {
  const text = withDigits(typed.trim()).replace(',', '.')
  const its = /^(\d{1,2})(?:\.(\d{0,2}))?$/.exec(text)
  return text ? (its && Number(its[1]) * 100 + Number((its[2] ?? '').padEnd(2, '0'))) || undefined : null
}

/** drugs null: this device has none. onAnew: somebody else is asked from here on. children: what was scanned over this. isOfTaker: opened for what is asked of whoever takes warfarin. */
interface HistoryDialogProps { sale: Sale; isOfTaker?: boolean | undefined; drugs: Drugs['data'] | null; children?: ReactNode; onAnew: () => void; focusAfter: () => HTMLElement | null; onClose: () => void }

/** Asks who takes the drug, for this bill alone. Each answer counts at once, so there is nothing to save and nothing to lose (test/scenarios/POS-05.md, from S12 on). */
export function HistoryDialog({ sale, isOfTaker, drugs, children, onAnew, focusAfter, onClose }: HistoryDialogProps) {
  const { cart, cart: { answers, isForAnother }, run, result: { isSeller, checked, bill, facts } } = sale
  const finder = useMemo(() => finderOf(drugs), [drugs])
  const years = useRef<HTMLDivElement>(null)
  const [typed, setTyped] = useState<Typed>({})
  /** What was typed at a close that waits until somebody chooses. */
  const [toChoose, setToChoose] = useState<string>()
  /** Somebody said that there is one, and not yet which. */
  const [unnamed, setUnnamed] = useState<readonly Topic[]>([])
  /** What stood in a list before somebody chose another answer, which one press of an arrow does, and whose it is: the cart says whether that one still takes the drug, whatever was pressed since. */
  const [left, setLeft] = useState<Aside<Partial<Record<ListTopic, readonly Part[]>>> | null>(null)
  const stillLeft = stillAside(left, cart)
  if (stillLeft !== left) setLeft(stillLeft)
  const isMoved = areOfAnother(cart)
  const fields = useRef<HTMLDivElement>(null)
  const type = (its: Typed) => setTyped((now) => ({ ...now, ...its }))

  const shownOf = (topic: Topic) => (answers[topic].is === 'unknown' && unnamed.includes(topic) ? 'yes' : answers[topic].is)
  const answer = (topic: Topic, to: { is: string }) => run(what, (its, now) => setAnswer(its, now, topic, to as Answer<Topic>))
  /** With nothing in the list nobody knows what it is, which is not the same as none. */
  function change(topic: ListTopic, to: (parts: readonly Part[], of: Cart) => readonly Part[]) {
    run(what, (its, now) => {
      const of = withoutOldAnswers(its, now)
      const these = to(partsOf(of.answers, topic), of)
      return setAnswer(its, now, topic, (these.length ? { is: 'yes', these } : { is: 'unknown' }) as Answer<ListTopic>)
    })
    setUnnamed((all) => [...all, topic])
  }
  function choose(topic: Topic, to: string) {
    if (isList(topic) && to === 'yes') return change(topic, (parts, of) => withParts(parts, stillAside(left, of)?.its[topic] ?? []))
    if (isList(topic) && shownOf(topic) === 'yes') setLeft(putAside(cart, { ...stillLeft?.its, [topic]: partsOf(answers, topic) }))
    type({ [topic]: undefined })
    setUnnamed((all) => all.filter((each) => each !== topic))
    answer(topic, { is: to })
  }

  const age = answers.age.is === 'yes' ? answers.age : null
  const shown = { years: typed.years ?? `${age?.years ?? ''}`, months: typed.months ?? `${age?.months ?? ''}` }
  const read = ageOf(shown.years, shown.months)
  function takeAge() {
    if ((typed.years === undefined && typed.months === undefined) || hasCode(shown.years) || hasCode(shown.months)) return
    if (read) { answer('age', { is: 'yes', ...read }); type({ years: undefined, months: undefined }) }
    // What was there before is not what somebody typed over it.
    else if (age) answer('age', { is: 'not_asked' })
  }
  function chooseAge(to: string) {
    if (to === 'yes') return years.current?.querySelector('input')?.focus()
    type({ years: undefined, months: undefined })
    answer('age', { is: to })
  }

  const warfarin = warfarinIn(answers)
  const inr = useRef<HTMLDivElement>(null)
  const ofWarfarin = (its: Partial<OfWarfarin>) => run(what, (now, around) => setWarfarin(now, around, its))
  const typedInr = typed.inr ?? (warfarin.inr.is === 'yes' ? inrText(warfarin.inr.hundredths) : '')
  function takeInr() {
    if (typed.inr === undefined || hasCode(typed.inr)) return
    const hundredths = inrOf(typed.inr)
    if (hundredths) { ofWarfarin({ inr: { is: 'yes', hundredths } }); type({ inr: undefined }) }
    // What cannot be read is no answer, and not the one before it.
    else if (warfarin.inr.is === 'yes' || (warfarin.inr.is === 'unknown' && hundredths === undefined)) ofWarfarin({ inr: { is: 'not_asked' } })
  }
  function chooseInr(to: string) {
    if (to === 'yes') return inr.current?.querySelector('input')?.focus()
    type({ inr: undefined })
    ofWarfarin({ inr: { is: to } as OfWarfarin['inr'] })
  }

  /** Only for the books of the law, so when gate 9 misses it (docs/adr/0039-ask-history-while-selling.md). What somebody is in or has filled in stays, whatever the gate says by then. */
  const asksBuyer = !!cart.buyer || typed.buyer !== undefined || checked.findings.some(({ because }) => because === 'no_buyer')
  function takeName(of: 'receiver' | 'buyer') {
    const name = typed[of]?.trim() || null
    if (typed[of] === undefined || hasCode(typed[of])) return
    if (name !== cart[of]) run(of === 'buyer' ? 'ชื่อผู้ซื้อ' : 'ชื่อผู้รับยา', (now, around) => setNames(now, around, { ...now, [of]: name }))
    type({ [of]: undefined })
  }
  function chooseWho(to: boolean) {
    // What whoever buys said of themselves comes back with them, and nothing of the other one may (setNames).
    if (!to && (cart.buyer || cart.ownAnswers)) { setTyped({}); setUnnamed([]) }
    run('ใครใช้ยา', (now, around) => setNames(now, around, { ...now, isForAnother: to }))
  }
  /** Whoever was just chosen from the files stays. A name that was only typed goes (LBL-01/S27). */
  function startAnew() {
    onAnew()
    run(what, (now, around) => (isMoved && cart.customer ? askAgain(now, around) : askAnew(now, around, isMoved || cart.buyer ? isForAnother : null)))
    setTyped({})
    setUnnamed([])
    fields.current?.querySelector<HTMLElement>('[role=radio][tabindex="0"]')?.focus()
  }
  /** Whoever closes it means what they typed. A lock takes the dialog away without this. */
  function close() {
    const taken = typed.medicines?.trim()
    if (isSeller && taken && !hasCode(taken) && finder.mayBeWarfarin(taken, sale)) {
      // The answers may have become too old, and the field went with them.
      if (shownOf('medicines') !== 'yes') change('medicines', (parts) => parts)
      setToChoose(typed.medicines)
      return fields.current?.querySelector<HTMLElement>('[data-topic=medicines] [role=combobox]')?.focus()
    }
    const ofInr = inr.current?.querySelector('input')
    if (isSeller && ofInr && !hasCode(typedInr) && inrOf(typedInr) === undefined) {
      takeInr()
      return ofInr.focus()
    }
    if (isSeller) {
      takeName('receiver')
      takeName('buyer')
      takeAge()
      takeInr()
      for (const topic of listTopics) {
        const text = typed[topic]?.trim()
        if (text && !hasCode(text)) change(topic, (parts) => withParts(parts, [{ text }]))
      }
      if (Object.values(typed).some((text) => text && hasCode(text))) sale.warn({ kind: 'warn', title: 'ไม่ได้ใช้เลขที่อยู่ในช่องซักประวัติ', text: 'เหมือนเลข Barcode · ยังไม่ได้ใส่สินค้าในบิล ให้ยิงใหม่' })
    }
    onClose()
  }

  const nameField = (of: 'receiver' | 'buyer', label: string, hint: string) => {
    const value = typed[of] ?? cart[of] ?? ''
    return <TextField label={label} hint={hint} error={hasCode(typed[of] ?? '') ? codeWords : undefined} autoComplete="off" spellCheck={false} maxLength={100} value={value} onChange={(text) => type({ [of]: text })} onFocus={() => type({ [of]: value })} onBlur={() => takeName(of)} />
  }
  const number = (of: 'years' | 'months', label: string, most: number) =>
    <TextField label={label} error={hasCode(shown[of]) ? codeWords : (countOf(shown[of]) ?? (shown[of].trim() ? Infinity : 0)) > most ? `0 ถึง ${most}` : undefined} inputMode="numeric" autoComplete="off" maxLength={100} value={shown[of]} onChange={(text) => type({ [of]: text })} onBlur={takeAge} />

  return (
    <Dialog open onOpenChange={close}>
      <DialogContent className="sm:max-w-[46rem]!" startAt={isOfTaker ? '[data-topic=warfarin] [role=radio][tabindex="0"]' : undefined} finalFocus={focusAfter}>
        <DialogHeader>
          <DialogTitle className="min-w-0 flex-1 text-lg font-semibold">ซักประวัติ</DialogTitle>
          <IconButton label="ปิด" onClick={close}><X className="size-5" /></IconButton>
        </DialogHeader>
        <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 py-4">
          {children}
          {!isSeller ? <Notice kind="block" title="บิลนี้เป็นของคนอื่น จึงซักประวัติไม่ได้" quiet>รับช่วงบิลก่อน</Notice> : <>
            <DialogDescription className="text-sm text-muted-foreground">ตอบแทนคนใช้ยา ไม่ใช่คนที่มาซื้อแทน · แต่ละคำตอบใช้กับบิลนี้ทันที และหายไปเมื่อจบบิล</DialogDescription>
            {cart.areAnswersCleared && <Notice kind="warn" title="คำตอบเดิมถูกล้างแล้ว ให้ซักประวัติใหม่" />}
            {!drugs && <Notice kind="unknown" title="เครื่องนี้ยังไม่มีข้อมูลตัวยา">พิมพ์ชื่อเองได้ แต่เครื่องตรวจให้ไม่ได้ ให้ต่อเน็ตเพื่อรับข้อมูล</Notice>}
            <div ref={fields} className="grid items-start gap-x-6 gap-y-4 sm:grid-cols-2">
              <RadioField label="ใครใช้ยา" options={[['self', 'คนที่มาซื้อ'], ['another', 'ซื้อให้คนอื่น']]} value={isForAnother ? 'another' : 'self'} onChange={(to) => chooseWho(to === 'another')} />
              <div className="flex flex-col gap-4">
                {cart.customer ? <TextField label="ชื่อผู้รับยา" hint="มาจากช่องลูกค้า · ยังไม่ได้ตรวจกับประวัติแพ้ยาในแฟ้ม" readOnly value={cart.customer.name} onChange={() => {}} /> : nameField('receiver', 'ชื่อผู้รับยา', 'ไม่ใส่ก็ได้ ใส่ตอนพิมพ์ฉลากได้')}
                {cart.buyerCustomer ? <TextField label="ชื่อผู้ซื้อ" hint="มาจากช่องลูกค้า" readOnly value={cart.buyerCustomer.name} onChange={() => {}} /> : asksBuyer && nameField('buyer', 'ชื่อผู้ซื้อ (ไม่ใส่ก็ได้)', 'สำหรับบัญชี ขย.')}
              </div>
              {isMoved && <div className="sm:col-span-2"><Notice kind="warn" title="คำตอบที่ถามไว้จะใช้กับคนที่เพิ่งเลือก" actions={<Button variant="outline" onClick={startAnew}>{anew}</Button>}>ถ้าเป็นคำตอบของคนเดิม ให้เริ่มถามใหม่</Notice></div>}
              <RadioField label={topicsAsked.age} options={[['yes', 'ใส่อายุ'], ...choices.slice(2)]} value={answers.age.is} onChange={chooseAge} />
              <div ref={years} className="grid grid-cols-2 gap-3">
                {number('years', 'อายุ (ปี)', 150)}
                {shown.years.trim() !== '' && (countOf(shown.years) ?? Infinity) <= mostWithMonths && number('months', 'เดือน', 11)}
              </div>
              {topics.filter((topic) => topic !== 'age').map((topic) => {
                const value = shownOf(topic)
                return (
                  <div key={topic} data-topic={topic} className="flex min-w-0 flex-col gap-2">
                    <RadioField label={topicsAsked[topic]} options={choices} value={value} onChange={(to) => choose(topic, to)} />
                    {isList(topic) && value === 'yes' && (
                      <HistoryPicker
                        topic={topic} label={topicsAsked[topic]} sale={sale} finder={finder} parts={partsOf(answers, topic)} onChange={(to) => change(topic, to)}
                        typed={typed[topic] ?? ''} hasToChoose={topic === 'medicines' && !!toChoose && typed.medicines === toChoose} onType={(text) => type({ [topic]: text })}
                      />
                    )}
                  </div>
                )
              })}
              {asksOfWarfarin(bill, facts) && (
                <section data-topic="warfarin" aria-label="ถามเพิ่ม เพราะยาที่กินอยู่" className="grid items-start gap-x-6 gap-y-4 rounded-md border border-border p-3 sm:col-span-2 sm:grid-cols-2">
                  <p className="font-semibold sm:col-span-2">ถามเพิ่ม เพราะยาที่กินอยู่</p>
                  {(['bleeding', 'headInjury'] as const).map((each) => <RadioField key={each} label={warfarinAsked[each]} options={choices} value={warfarin[each]} onChange={(to) => ofWarfarin({ [each]: to })} />)}
                  <RadioField label={warfarinAsked.inr} options={[['yes', 'ใส่ผล'], ...choices.slice(2)]} value={warfarin.inr.is} onChange={chooseInr} />
                  <div ref={inr}><TextField label="ค่า INR" hint="เช่น 2.5" error={hasCode(typedInr) ? codeWords : inrOf(typedInr) === undefined ? 'ใส่ตัวเลข 0.01 ถึง 99.99 หรือล้างช่องนี้ก่อนปิด' : undefined} inputMode="decimal" autoComplete="off" maxLength={100} value={typedInr} onChange={(text) => type({ inr: text })} onBlur={takeInr} /></div>
                </section>
              )}
            </div>
          </>}
        </div>
        <DialogFooter>
          {isSeller && !isMoved && (isOfSomebody(cart) || Object.values(typed).some(Boolean)) && <Button variant="outline" className="sm:mr-auto" onClick={startAnew}>{anew}</Button>}
          <Button onClick={close}>กลับไปขายต่อ</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** How much was asked, in words that others may see, and the way to ask. Of the same height without words, so that nothing beside it moves. */
export function HistoryRow({ sale: { cart, around, result, run }, shortcut, isPaying, onOpen, keepFocus }: { sale: Sale; shortcut: string; isPaying: boolean; onOpen: () => void; keepFocus: () => void }) {
  const summary = summaryOf(cart, around.codes, result.checked.findings.some(({ because }) => because === 'history_incomplete'))
  return (
    <div role="group" aria-label="ซักประวัติของบิล" className="flex min-h-control-sm min-w-0 grow flex-wrap items-center justify-end gap-2 text-sm">
      {summary && <span className="min-w-0 flex-[1_1_9rem] wrap-anywhere">{summary}</span>}
      {/* Whoever was asked may have gone without buying. With something in the bill it is in the dialog. */}
      {!cart.lines.length && result.isSeller && isOfSomebody(cart) && <Button size="sm" variant="outline" busy={isPaying} onClick={() => { keepFocus(); run(what, askAnew) }}>{anew}</Button>}
      <Button size="sm" variant="outline" shortcut={shortcut} busy={isPaying} onClick={onOpen}>ซักประวัติ</Button>
    </div>
  )
}
