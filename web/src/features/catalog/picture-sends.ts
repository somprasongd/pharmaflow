import type { QueryClient } from '@tanstack/react-query'
import type { PictureSent, Problem } from '@/api/api.gen.schemas'
import { getListSentPicturesQueryKey } from '@/api/catalog'
import { sendProductPicture } from '@/api/files'
import { newKey } from '@/local/new-key'
import { formatDateTime } from '@/ui/dates'
import { isRoundOver } from '@/ui/round'
import { forFile, isResultUnknown } from '@/ui/stored-file'

/** What went wrong. again: the same picture can go once more. */
export type Wrong = { title: string; next: string; again: boolean; /** The right to send went. */ noRight?: true; /** Nobody knows whether it arrived. */ isUnsure?: true }
/** A picture that somebody picked, until the server has it. */
export type Unsent = {
  /** Of the product, with its strength, as the page showed it then. */
  name: string
  version: number
  picture: Blob
  /** The same for every try, so that they are one picture. */
  event: string
  step: 'picked' | 'sending' | 'failed'
  wrong?: Wrong
}
type View = {
  /** By the number of the product. */
  unsent: ReadonlyMap<number, Unsent>
  /** By the number of the product: the last picture that the server took, whatever the list of it says. */
  sent: ReadonlyMap<number, number>
  /** The products that have their own place on the page, which says all of this. */
  shown: readonly number[]
}

/** Pictures go on their way while the person does something else, also after the page or the dialog closed. Only in memory: with the lock of the screen all of it is gone, and nothing more is sent. */
class PictureSends {
  #view: View = { unsent: new Map(), sent: new Map(), shown: [] }
  readonly #told = new Set<() => void>()
  #stop = new AbortController()
  readonly #client: QueryClient
  constructor(client: QueryClient) { this.#client = client }

  readonly subscribe = (told: () => void) => { this.#told.add(told); return () => { this.#told.delete(told) } }
  readonly get = () => this.#view
  #show(part: Partial<View>) { this.#view = { ...this.#view, ...part }; for (const told of this.#told) told() }
  #put(id: number, one?: Unsent) {
    const unsent = new Map(this.#view.unsent)
    if (one) unsent.set(id, one)
    else unsent.delete(id)
    this.#show({ unsent })
  }

  /** The place of this product is on the page until what it gives is called. */
  show(id: number) {
    this.#show({ shown: [...this.#view.shown, id] })
    return () => this.#show({ shown: this.#view.shown.toSpliced(this.#view.shown.indexOf(id), 1) })
  }
  pick(id: number, one: Pick<Unsent, 'name' | 'version' | 'picture'>) { this.#put(id, { ...one, event: newKey(), step: 'picked' }) }
  /** An earlier try may have arrived all the same, so the list is asked. */
  drop(id: number) { this.#put(id); this.#look() }
  /** The person is gone. */
  end() { this.#stop.abort() }

  async send(id: number) {
    const one = this.#view.unsent.get(id)
    if (!one || one.step === 'sending' || isRoundOver(this.#client)) return
    if (this.#stop.signal.aborted) this.#stop = new AbortController() // React closes and opens everything once more while developing
    this.#put(id, { ...one, step: 'sending', wrong: undefined })
    addEventListener('beforeunload', this.#ask)
    const answer = await sendProductPicture(id, one.picture, { event: one.event, version: one.version }, { headers: { 'Content-Type': one.picture.type }, signal: AbortSignal.any([this.#stop.signal, forFile()]) }).catch(() => undefined)
    if (answer?.status === 200) {
      this.#show({ sent: new Map(this.#view.sent).set(id, answer.data.pictureId) })
      this.#put(id)
      this.#look()
    } else this.#put(id, { ...one, step: 'failed', wrong: wrongOf(answer) })
    if (![...this.#view.unsent.values()].some(({ step }) => step === 'sending')) removeEventListener('beforeunload', this.#ask)
  }
  readonly #ask = (event: BeforeUnloadEvent) => event.preventDefault()
  #look() { if (!isRoundOver(this.#client)) void this.#client.invalidateQueries({ queryKey: getListSentPicturesQueryKey() }) }
}

function wrongOf(answer?: { status: number; data: PictureSent | Problem }): Wrong {
  const { code, message = 'ติดต่อเซิร์ฟเวอร์ไม่ได้', fields, retryAfterSeconds } = (answer?.data ?? {}) as Partial<Problem>
  if (isResultUnknown(answer)) return { title: `ไม่ทราบว่าส่งแล้วหรือยัง ${message}`, next: 'รูปยังอยู่ ส่งอีกครั้งได้ เซิร์ฟเวอร์จะได้รูปเดียว', again: true, isUnsure: true }
  if (code === 'forbidden') return { title: 'ยังไม่ได้ส่งรูป คุณไม่มีสิทธิ์ส่งรูปสินค้าแล้ว', next: 'ให้เจ้าของปรับสิทธิ์ที่หน้าพนักงาน หรือสลับคน', again: false, noRight: true }
  if (fields?.length || code === 'not_this_type') return { title: `ยังไม่ได้ส่งรูป ${fields?.[0]?.message ?? message}`, next: 'ถ่ายใหม่ หรือเลือกรูปอื่น', again: false }
  return { title: `ยังไม่ได้ส่งรูป ${message}`, next: `รูปยังอยู่ ส่งอีกครั้งได้${retryAfterSeconds ? `หลัง ${formatDateTime(new Date(Date.now() + retryAfterSeconds * 1000).toISOString())}` : ''}`, again: true }
}

/** One for each person who unlocks the screen, as what was loaded: Round. */
const all = new WeakMap<QueryClient, PictureSends>()
export function sendsOf(client: QueryClient) {
  const sends = all.get(client) ?? new PictureSends(client)
  all.set(client, sends)
  return sends
}
