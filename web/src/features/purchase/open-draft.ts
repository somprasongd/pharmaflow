import type { FieldProblem, GoodsReceipt, GoodsReceiptChecked, GoodsReceiptDetails, GoodsReceiptNewPrice, GoodsReceiptState, GoodsReceiptUnitChange, Problem, ProductToSell } from '@/api/api.gen.schemas'
import { acceptGoodsReceiptLine, changeGoodsReceipt, confirmGoodsReceipt, getGoodsReceipt } from '@/api/purchase'
import { inTime, resultOf, same } from '@/ui/answers'
import { asSent, detailsOf, draftOf, voidedText, type ReceiptDraft } from './receipt-draft'

/** Long enough that a field is typed in one go. */
const pause = 1_000
const askAgain = 10_000

type Refusal = Partial<Problem> & { status?: number }
/** What the server said when it refused, or one of the two. */
export type Confirmed = 'done' | 'unsure' | Refusal
type Message = {
  kind: 'warn' | 'block' | 'unknown'
  title: string
  lines: string[]
  /**
   * Why nothing is saved. unsure: no answer came. others: somebody saved something else, and this person has to choose.
   * refused: until something is typed. over: this person cannot go on with it. Without it saving goes on.
   */
  stops?: 'unsure' | 'others' | 'refused' | 'over'
}
export type View = {
  draft: ReceiptDraft
  /** What the server has, as far as this page knows. */
  seen: GoodsReceipt
  /** By the key of the line: another one may have its place by now. */
  checks: Map<string, GoodsReceiptChecked>
  unitChanges: Map<string, GoodsReceiptUnitChange>
  wrong: FieldProblem[]
  message?: Message
  /** What somebody else saved. */
  theirs?: GoodsReceipt
  savedAt?: string
  isBusy: boolean
  /** How many boxes were scanned and have no answer yet. */
  finding: number
  /** What there is to know about boxes that were scanned, the last one first. */
  boxes: BoxSaid[]
}
/** unknown: nobody knows what it is, so it may be missing here. The code is empty for those before the lock. */
export type BoxSaid = {
  code: string
  kind: 'warn' | 'block' | 'unknown'
  title: string
  text: string
  /** Nothing in the shop has this number, so a product can be added. */
  isMissing?: boolean
  /** It is this one, which this shop does not sell yet. */
  product?: ProductToSell
  /** For the reader, when the code is no number that was scanned. */
  name?: string
  /** Somebody tried to add it and it has no line yet, so it is missing here as well. */
  isLacking?: boolean
}

/** The drafts that something was typed in and not saved, as far as this window knows. Only which: what it was goes with the lock. */
const unsaved = new Set<number>()
/** The same for those that a box may be missing from: it was scanned, and nobody knows or has seen what came of it. */
let incomplete: readonly { id: number; shopId?: number }[] = []
const watching = new Set<() => void>()
function setIncomplete(id: number, isIt: boolean, shopId?: number) {
  if (incomplete.some((each) => each.id === id) === isIt) return
  incomplete = isIt ? [...incomplete, { id, shopId }] : incomplete.filter((each) => each.id !== id)
  for (const told of watching) told()
}
/** For the list of the drafts. */
export const mayLack = {
  get: () => incomplete,
  subscribe: (told: () => void) => { watching.add(told); return () => { watching.delete(told) } },
  /** It is no draft any more. */
  forget: (id: number) => setIncomplete(id, false),
}

/**
 * A draft that somebody types in. It saves itself, never two things at once, and never over what somebody else saved. It
 * is only in memory: after the screen was locked nothing of it is left, and nothing more is sent.
 */
export class OpenDraft {
  view: View
  /** What was sent, and nobody knows whether the server took it. */
  #sent: GoodsReceiptDetails[] = []
  #timer: ReturnType<typeof setTimeout> | undefined
  readonly #told = new Set<() => void>()
  readonly #id: number
  readonly #isOver: () => boolean
  readonly #shopId: number | undefined

  /** isOver: the person who types in it is gone. */
  constructor(begun: GoodsReceipt, isOver: () => boolean, shopId?: number) {
    this.#id = begun.id
    this.#shopId = shopId
    this.#isOver = isOver
    this.view = { ...this.#from(begun, draftOf(begun.details)), wrong: [], isBusy: false, finding: 0, boxes: incomplete.some(({ id }) => id === begun.id) ? [lostBox] : [], ...(unsaved.has(begun.id) && { message: lost }) }
  }

  readonly subscribe = (told: () => void) => {
    this.#told.add(told)
    return () => { this.#told.delete(told) }
  }
  readonly get = () => this.view

  get isDirty() { return !same(detailsOf(this.view.draft).details, this.view.seen.details) || detailsOf(this.view.draft).wrong.length > 0 }
  /** Somebody typed something that may be nowhere but on this screen. */
  get isLeft() { return this.view.message?.stops !== 'over' && (this.view.isBusy || this.view.finding > 0 || this.isDirty || this.view.message?.stops === 'unsure') }
  /** A box may be missing: nobody knows what it was, and nobody said that this was seen. */
  get isIncomplete() { return this.view.boxes.some(({ kind, isLacking }) => kind === 'unknown' || isLacking) }
  /** Loaded again, it would not have what this one has. */
  get isKept() { return this.isLeft || (this.view.boxes.length > 0 && this.view.message?.stops !== 'over') }
  /** What is on the screen is what the server has, so its checks and warnings are about that. No box is on its way either. */
  get isSaved() { return !this.view.isBusy && this.view.finding === 0 && !this.isDirty && !this.view.message?.stops }

  change(draft: ReceiptDraft) {
    const { message } = this.view
    this.#show({ draft, wrong: [], ...(message?.stops !== 'unsure' && message?.stops !== 'others' && message?.stops !== 'over' && { message: undefined }) })
    this.#wait()
  }

  /** A box was scanned. ask gets what was said of it before, and gives what there is to say now, after it put a line in the draft or not. */
  async find(code: string, ask: (before?: BoxSaid) => Promise<Omit<BoxSaid, 'code'> | undefined>) {
    const before = this.view.boxes.find((each) => each.code === code)
    this.boxSeen(code)
    const release = this.hold()
    const said = await ask(before)
    if (said) this.say({ code, ...said }, before)
    release()
  }
  /** From now until what it gives is called a box may be missing here. */
  hold() {
    this.#show({ finding: this.view.finding + 1 })
    return () => this.#show({ finding: this.view.finding - 1 })
  }
  /** before: what was said of it. What lacks a line still does, unless there is only something to look at now. */
  say(said: BoxSaid, before = this.view.boxes.find(({ code }) => code === said.code)) {
    this.#show({ boxes: [{ ...said, isLacking: said.isLacking || (said.kind !== 'warn' && before?.isLacking) }, ...this.view.boxes.filter(({ code }) => code !== said.code)] })
  }
  /** Where it stands, so that nothing moves. now: what is known of it by now. */
  lacks(code: string, now?: Partial<BoxSaid>) { this.#show({ boxes: this.view.boxes.map((each) => (each.code === code ? { ...each, ...now, isLacking: true } : each)) }) }
  boxSeen(code: string) { this.#show({ boxes: this.view.boxes.filter((each) => each.code !== code) }) }

  /** Somebody looks at it, or at the list that it is in. */
  resume() { this.#wait() }

  /** Does not wait any longer. */
  async save() {
    clearTimeout(this.#timer)
    const { details, wrong } = detailsOf(this.view.draft)
    if (this.view.isBusy || wrong.length > 0 || this.view.message?.stops || !this.isDirty) return
    await this.#run(async () => {
      const { draft } = this.view
      const { isDone, isUnsure, problem, data } = await this.#ask(() => changeGoodsReceipt(this.#id, { version: this.view.seen.version, details }, { signal: inTime() }))
      if (isDone) return this.#took(data as GoodsReceiptState, details, draft)
      if (isUnsure) {
        this.#sent.push(details)
        return this.#show({ message: unsure })
      }
      await this.#refused(problem)
    })
  }

  /** Asks what the server has now. refusal: what it said just before. */
  look = () => this.#run(() => this.#look())

  /** What is on this screen comes in place of what somebody else saved. */
  async keepMine() {
    if (!this.view.theirs || this.view.isBusy) return
    this.#show({ ...this.#from(this.view.theirs, this.view.draft), theirs: undefined, message: undefined })
    await this.save()
  }
  takeTheirs() {
    const { theirs } = this.view
    if (theirs && !this.view.isBusy) this.#show({ ...this.#from(theirs, draftOf(theirs.details)), theirs: undefined, message: undefined, wrong: [] })
  }

  /** Says that everything unusual in one line is right. Null: the total of the bill. */
  accept = (key: string | null) => this.#run(async () => {
    const { draft, seen, checks } = this.view
    const line = key === null ? null : draft.lines.findIndex((each) => each.key === key)
    const checked = key === null ? seen.checks.bill : checks.get(key)
    if (this.isDirty || !checked) return
    const { isDone, isUnsure, problem, data } = await this.#ask(() => acceptGoodsReceiptLine(this.#id, { version: seen.version, line, seen: checked.seen }, { signal: inTime() }))
    if (isDone) this.#took(data as GoodsReceiptState, seen.details, draft)
    else if (isUnsure) this.#show({ message: { ...unsure, title: 'ไม่ทราบว่ายืนยันบรรทัดแล้วหรือยัง', lines: ['โปรแกรมจะโหลดค่าตอนนี้มาให้ดู ถ้ายังไม่ขึ้นว่ามีคนยืนยัน ให้กดอีกครั้ง'] } })
    else await this.#refused(problem)
  })

  /** 'unsure': nobody knows whether the goods came in. The same again confirms once. seenPrices: only what the person was shown. */
  async confirm(sameBills: number[], seenPrices?: GoodsReceiptNewPrice[]): Promise<Confirmed> {
    // Something came on the screen that is not in what would be confirmed.
    if (!this.isSaved) return {}
    let came: Confirmed = 'unsure'
    await this.#run(async () => {
      const { isDone, isUnsure, problem } = await this.#ask(() => confirmGoodsReceipt(this.#id, { version: this.view.seen.version, sameBills, seenPrices }, { signal: inTime() }))
      came = isDone ? 'done' : isUnsure ? 'unsure' : problem
      if (isDone) this.#show({ boxes: [] })
      if (isDone || isUnsure) return
      await this.#look({ title: 'ยังไม่ได้รับเข้า ไม่มีอะไรเข้าสต็อก', lines: saidOf(problem) })
      this.#show({ wrong: problem.fields ?? [] })
    })
    return came
  }

  /** The page closes. What was typed is sent at once, and what comes of it is here when the person comes back. */
  leave() {
    void this.save()
    clearTimeout(this.#timer)
  }

  /** It was thrown away, so nothing of it is saved any more. */
  drop() {
    this.#show({ message: { kind: 'block', title: 'ร่างนี้ถูกทิ้งไปแล้ว', lines: [], stops: 'over' } })
  }

  #show(part: Partial<View>) {
    this.view = { ...this.view, ...part }
    // After the lock it stays as it was: what comes now is on no screen, and the next person may have seen the warning.
    if (!this.#isOver()) {
      if (this.isDirty && this.view.message?.stops !== 'over') unsaved.add(this.#id)
      else unsaved.delete(this.#id)
      setIncomplete(this.#id, this.view.finding > 0 || this.isIncomplete, this.#shopId)
    }
    for (const told of this.#told) told()
  }

  /** Nothing goes out for a person who is gone: it would be in the name of the next one. */
  async #ask(request: () => Promise<{ status: number; data: unknown }>): Promise<{ isDone: boolean; isUnsure: boolean; problem: Refusal; data: unknown }> {
    const answer = this.#isOver() ? undefined : await request().catch(() => undefined)
    const { problem, ...rest } = resultOf(answer)
    return { ...rest, problem: { ...problem, status: answer?.status }, data: answer?.data }
  }

  #wait() {
    clearTimeout(this.#timer)
    const stops = this.view.message?.stops
    if (stops === 'unsure') this.#timer = setTimeout(() => void this.look(), askAgain)
    else if (!stops && this.isDirty) this.#timer = setTimeout(() => void this.save(), pause)
  }

  async #run(work: () => Promise<void> | void) {
    if (this.view.isBusy) return
    clearTimeout(this.#timer)
    this.#show({ isBusy: true })
    try { await work() } finally {
      this.#show({ isBusy: false })
      if (this.#told.size > 0) this.#wait()
      else void this.save() // the page closed meanwhile
    }
  }

  #from(seen: GoodsReceipt, draft: ReceiptDraft) {
    return {
      draft, seen: { ...seen, details: asSent(seen.details) },
      checks: new Map(draft.lines.flatMap(({ key }, i) => { const one = seen.checks.lines[i]; return one ? [[key, one] as const] : [] })),
      unitChanges: new Map(seen.unitChanges.flatMap((each) => { const line = draft.lines[each.line]; return line ? [[line.key, each] as const] : [] })),
    }
  }

  /** sent: how the draft was on the screen when it was sent. Somebody may have typed since. */
  #took(state: GoodsReceiptState, details: GoodsReceiptDetails, sent: ReceiptDraft) {
    this.#sent = []
    const { draft } = this.view
    // These two are not in the answer when there are none.
    this.#show({ ...this.#from({ ...this.view.seen, unitPrices: undefined, stalePrices: undefined, ...state, details }, sent), draft, savedAt: new Date().toISOString(), message: undefined })
  }

  async #refused(problem: Refusal) {
    const refusal = { title: 'ยังไม่ได้บันทึก', lines: saidOf(problem) }
    // Somebody was faster, or what this page shows is old.
    if (problem.status === 409 || problem.status === 404 || problem.code === 'receipt_of_other') return this.#look(refusal)
    this.#show({ wrong: problem.fields ?? [], message: { kind: 'block', ...refusal, stops: 'refused' } })
  }

  async #look(refusal?: { title: string; lines: string[] }) {
    const { isDone, isUnsure, problem, data } = await this.#ask(() => getGoodsReceipt(this.#id, { signal: inTime() }))
    if (isUnsure) return this.#show({ message: refusal ? { kind: 'unknown', ...refusal, lines: [...refusal.lines, 'โหลดค่าตอนนี้ไม่ได้'], stops: 'unsure' } : unsure })
    if (!isDone) return this.#show({ message: { kind: 'block', title: problem.status === 404 ? 'ร่างนี้ถูกทิ้งไปแล้ว' : problem.message ?? '', lines: [left], stops: 'over' } })
    const now = data as GoodsReceipt
    const { draft, seen } = this.view
    if (now.status !== 'draft') return this.#show({ seen: now, message: { kind: 'warn', title: `${now.voided ? 'ใบนี้ถูกยกเลิกแล้ว' : 'ร่างนี้ยืนยันรับเข้าไปแล้ว'} ${now.receiptNo ?? ''}`, lines: [...(now.voided ? [voidedText(now.voided)] : []), ...(this.isDirty ? [left] : [])], stops: 'over' } })
    if (now.isMoneyHidden) return this.#show({ message: { kind: 'block', title: 'คุณทำร่างนี้ต่อไม่ได้แล้ว', lines: [ofOther(now), ...(this.isDirty ? [left] : [])], stops: 'over' } })
    // Nobody changed it since this page saved it. Whatever is written in another way there was so when it was saved.
    const there = now.version === seen.version ? seen.details : asSent(now.details)
    const mine = detailsOf(draft)
    const isShown = mine.wrong.length === 0 && same(mine.details, there)
    if (isShown || [seen.details, ...this.#sent].some((each) => same(each, there))) {
      const isNewlySaved = !same(seen.details, there)
      this.#sent = []
      return this.#show({ ...this.#from({ ...now, details: there }, this.#keysOf(now, draft)), draft, theirs: undefined, message: refusal && { kind: 'block', ...refusal }, ...(isNewlySaved && { savedAt: new Date().toISOString() }) })
    }
    this.#sent = []
    // Never on the screen by itself: the next press may be the one that takes the goods in.
    this.#show({ theirs: now, message: { kind: 'block', title: this.isDirty ? 'มีคนบันทึกร่างนี้ไปก่อน จอนี้จึงหยุดบันทึก' : 'มีคนแก้ร่างนี้ไปก่อน จอนี้ยังเป็นค่าก่อนแก้', lines: refusal ? [refusal.title] : [], stops: 'others' } })
  }

  /** The lines of the server with the keys of those on the screen, when they are the same ones. */
  #keysOf(now: GoodsReceipt, draft: ReceiptDraft): ReceiptDraft {
    const there = draftOf(now.details)
    const isLike = there.lines.length === draft.lines.length && there.lines.every((line, i) => line.productId === draft.lines[i]?.productId)
    return isLike ? { ...there, lines: draft.lines } : there
  }
}

const left = 'ที่พิมพ์ไว้และยังไม่ได้บันทึกยังอยู่บนจอนี้ แต่บันทึกลงใบนี้ไม่ได้ จดไว้ก่อนออก'
/** Why this person sees no money in a draft. Of one that came in place of a receipt nobody can tell which of the two somebody else typed. */
export const ofOther = ({ replaces }: Pick<GoodsReceipt, 'replaces'>) => (replaces ? 'มีคนอื่นคีย์ร่างนี้หรือใบเดิม และคุณไม่มีสิทธิ์เห็นทุน ให้คนที่เห็นทุนทำต่อ' : 'มีคนอื่นบันทึกร่างนี้ล่าสุด และคุณไม่มีสิทธิ์เห็นทุน จึงไม่เห็นเงินที่เขาคีย์ ให้คนที่บันทึกล่าสุด หรือเจ้าของและเภสัชกรที่เห็นทุนทำต่อ')
const lost: Message = { kind: 'warn', title: 'ก่อนล็อกจอมีที่พิมพ์ไว้ในร่างนี้ และอาจยังไม่ได้บันทึก', lines: ['จอนี้แสดงเท่าที่บันทึกไว้แล้ว ตรวจกับบิลอีกครั้งก่อนทำต่อ'] }
const lostBox: BoxSaid = { code: '', kind: 'unknown', title: 'ก่อนล็อกจอมีกล่องที่ยิงแล้วไม่ทราบผล ใบนี้อาจขาดกล่อง', text: 'เทียบกล่องจริงกับบรรทัดในใบนี้ ยิงกล่องที่ขาด แล้วกด “ดูแล้ว”' }
const unsure: Message = { kind: 'unknown', title: 'ไม่ทราบว่าบันทึกแล้วหรือยัง', lines: ['ติดต่อเซิร์ฟเวอร์ไม่ได้ ที่พิมพ์ไว้ยังอยู่บนจอนี้ โปรแกรมจะลองใหม่เอง อย่าเพิ่งปิดหน้านี้'], stops: 'unsure' }

const lineIn = (field: string) => /^details\.lines\.(\d+)\./.exec(field)?.[1]
/** Everything that a refusal says, with the line that it is about. */
function saidOf({ fields, message = '' }: Refusal) {
  return fields?.length ? [...new Set(fields.map((each) => (lineIn(each.field) ? `บรรทัด ${Number(lineIn(each.field)) + 1}: ` : '') + each.message))] : [message]
}
