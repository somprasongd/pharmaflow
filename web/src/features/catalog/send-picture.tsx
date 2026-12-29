import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ListSentPicturesParams, SentPicture } from '@/api/api.gen.schemas'
import { getListSentPicturesQueryKey, listSentPictures } from '@/api/catalog'
import { Button } from '@/ui/button'
import { formatDateTime } from '@/ui/dates'
import { FileButton } from '@/ui/file-button'
import { Notice } from '@/ui/notice'
import { isRoundOver } from '@/ui/round'
import { pictureTypes, shrink, type Unusable } from '@/ui/shrink'
import { Picture, storedFile } from '@/ui/stored-file'
import { useFocusKept } from '@/ui/use-focus-kept'
import { sendsOf, type Unsent, type Wrong } from './picture-sends'
import { inTime, loaded } from './words'

function useSends() {
  const sends = sendsOf(useQueryClient())
  return { sends, ...useSyncExternalStore(sends.subscribe, sends.get, sends.get) }
}

const askFor = (which: ListSentPicturesParams) => ({
  queryKey: getListSentPicturesQueryKey(which),
  queryFn: ({ signal }: { signal: AbortSignal }) => loaded(listSentPictures(which, { signal: AbortSignal.any([signal, inTime()]) })),
  retry: false,
  networkMode: 'always' as const,
  staleTime: 30_000,
})
/** The last picture that this person sent of a product. Many lines of a receipt ask together: only for what is not in their one answer each asks itself. */
function useLastSent(productId: number) {
  const all = useQuery(askFor({}))
  const found = all.data?.pictures.find((each) => each.productId === productId)
  const isLeft = !found && all.data?.next !== undefined
  const own = useQuery({ ...askFor({ productId }), enabled: isLeft })
  const { error, isFetching, refetch } = all.error || !isLeft ? all : own
  return { last: found ?? (isLeft ? own.data?.pictures[0] : undefined), isKnown: !error && !!(isLeft ? own : all).data, error, isFetching, refetch }
}

const outcomes: Record<SentPicture['outcome'], string> = {
  waiting: 'รอคนกดรับ ยังไม่ขึ้นเป็นรูปสินค้า', taken: 'รับแล้ว', declined: 'ไม่รับ ถ่ายใหม่แล้วส่งอีกได้', replaced: 'มีรูปใหม่กว่าส่งมาแทนแล้ว',
}
const wordsOf = ({ sentAt, outcome, endedAt }: SentPicture) => `รูปที่คุณส่ง ${formatDateTime(sentAt)}: ${outcomes[outcome]}${endedAt ? ` · ${formatDateTime(endedAt)}` : ''}`

/** Never one that blocks: the goods are taken in all the same. */
const kindOf = ({ isUnsure }: Wrong) => (isUnsure ? 'unknown' : 'warn')

type SendPictureProps = {
  productId: number
  /** With the strength, as the page shows it now. */
  name: string
  /** Of the product as the page shows it now. */
  version: number
  /** The picture that everybody sees, 0 for none. Undefined: not known here. */
  pictureId?: number | undefined
  /** Between other things, such as the lines of a receipt. */
  isSmall?: boolean
}

/** For who may not change the picture of a product but has the box in their hand: pick, look, send. It waits until somebody takes it. */
export function SendPicture({ productId, name, version, pictureId, isSmall }: SendPictureProps) {
  const { sends, unsent, sent } = useSends()
  const one = unsent.get(productId)
  const { last: listed, isKnown, error, isFetching, refetch } = useLastSent(productId)
  const [isOpening, setIsOpening] = useState(false)
  const [unusable, setUnusable] = useState<Unusable>()
  const said = useRef<HTMLParagraphElement>(null)
  const keepFocus = useFocusKept(said)
  useEffect(() => sends.show(productId), [sends, productId])

  async function pick(file: File) {
    setUnusable(undefined)
    setIsOpening(true)
    const picture = await shrink(file)
    setIsOpening(false)
    if (picture instanceof Blob) sends.pick(productId, { name, version, picture })
    else setUnusable(picture)
  }
  const isSending = one?.step === 'sending'
  const [isSent, sentId = 0] = [sent.has(productId), sent.get(productId)]
  // Until the list comes again, it may be of a picture before.
  const last = listed && listed.pictureId >= sentId ? listed : undefined
  const size = isSmall ? 'sm' as const : 'default' as const
  const look = isSmall ? 'max-h-28 max-w-full self-start' : 'max-h-40 max-w-full self-start'
  const files = { size, variant: 'outline' as const, accept: pictureTypes.join(), busy: isSending || isOpening, onPick: (file: File) => void pick(file) }
  // After a try the message says it: nobody may know whether that one arrived.
  const picked = one?.wrong ? 'รูปที่เลือก' : 'รูปที่เลือก ยังไม่ได้ส่ง'
  // Nothing that is only known from before counts as what became of the last one.
  const isLost = !!error && !one && (isSent || !!last || !isSmall)
  const words = isOpening ? 'กำลังเปิดรูป…' : isSending ? 'กำลังส่งรูป ทำอย่างอื่นต่อได้' : one ? picked
    : isLost ? `${isSent ? 'เซิร์ฟเวอร์ได้รับรูปที่คุณส่งแล้ว แต่' : ''}โหลดไม่ได้ว่ารูปที่คุณส่งรออยู่หรือรับแล้ว`
    : last && !error ? wordsOf(last) : isSent ? 'เซิร์ฟเวอร์ได้รับรูปที่คุณส่งแล้ว' : ''
  return (
    <div role="group" aria-label={`ส่งรูปของ ${name}`} className="flex flex-col gap-2">
      {!isSmall && pictureId !== undefined && !one && <p className="text-sm">{pictureId ? 'ถ้ารูปนี้ไม่ตรงกับกล่อง ถ่ายกล่องแล้วส่งได้' : 'ช่วยถ่ายกล่องนี้แล้วส่งได้'} รูปขึ้นเมื่อคนที่แก้ทะเบียนสินค้าได้กดรับ</p>}
      <p ref={said} role="status" tabIndex={-1} className="rounded-sm text-sm text-muted-foreground empty:absolute">{words}</p>
      {one ? <Picture key={one.event} blob={one.picture} words={picked} className={look} /> : last?.outcome === 'waiting' && !error && <Waiting key={last.pictureId} id={last.pictureId} className={look} />}
      {unusable ? <Notice kind="warn" title={unusable.title}>{unusable.next}</Notice> : one?.wrong && <Notice kind={kindOf(one.wrong)} title={one.wrong.title}>{one.wrong.next}</Notice>}
      <div className="flex flex-wrap items-center gap-2">
        {isSmall && pictureId === 0 && !one && !isSent && isKnown && last?.outcome !== 'waiting' && last?.outcome !== 'taken' && <span className="text-sm">ยังไม่มีรูป</span>}
        {one && one.wrong?.again !== false && <Button size={size} busy={isSending || isOpening} onClick={() => { keepFocus(); setUnusable(undefined); void sends.send(productId) }}>{one.wrong ? 'ส่งอีกครั้ง' : 'ส่งรูปนี้'}</Button>}
        {!one?.wrong?.noRight && <FileButton {...files} isCamera className="pointer-fine:hidden">{one ? 'ถ่ายใหม่' : 'ถ่ายรูปสินค้า'}</FileButton>}
        {!one?.wrong?.noRight && <FileButton {...files}>{one ? 'เลือกรูปอื่น' : 'เลือกรูปสินค้า'}</FileButton>}
        {one && !isSending && <Button size={size} variant="outline" onClick={() => { keepFocus(); setUnusable(undefined); sends.drop(productId) }}>ไม่ใช้รูปนี้</Button>}
        {isLost && <Button size={size} variant="outline" busy={isFetching} onClick={() => { keepFocus(); void refetch() }}>ลองโหลดใหม่</Button>}
      </div>
    </div>
  )
}

/** Only who sent it and who may take it can open it. */
function Waiting({ id, className }: { id: number; className: string }) {
  const { data, error } = useQuery({ ...storedFile('product_picture', id), retry: false, networkMode: 'always', staleTime: Infinity })
  if (error) return <p className="text-sm">เปิดรูปที่คุณส่งไม่ได้ {error.message}</p>
  return data && <Picture blob={data} words="รูปที่คุณส่ง รอคนกดรับ" className={className} />
}

/** For the program, above every page: pictures whose own place is closed. isHidden: not on this page, but what is on its way goes on. */
export function UnsentPictures({ isHidden }: { isHidden: boolean }) {
  const client = useQueryClient()
  const { sends, unsent, shown } = useSends()
  useEffect(() => () => { if (isRoundOver(client)) sends.end() }, [client, sends])
  const left = [...unsent].filter(([id, { step }]) => step !== 'picked' && !shown.includes(id))
  if (isHidden || !left.length) return null
  return <div className="flex flex-col gap-2 px-4 pt-4 md:px-6">{left.map(([id, one]) => <Left key={id} one={one} onAgain={() => void sends.send(id)} onDrop={() => sends.drop(id)} />)}</div>
}

const Left = ({ one: { name, wrong }, onAgain, onDrop }: { one: Unsent; onAgain: () => void; onDrop: () => void }) => (wrong
  ? <Notice kind={kindOf(wrong)} title={`รูปของ ${name}: ${wrong.title}`} actions={<>{wrong.again && <Button size="sm" onClick={onAgain}>ส่งอีกครั้ง</Button>}<Button size="sm" variant="outline" onClick={onDrop}>ไม่ใช้รูปนี้</Button></>}>{wrong.next}</Notice>
  : <p role="status" className="text-sm wrap-anywhere">กำลังส่งรูปของ {name}</p>)
