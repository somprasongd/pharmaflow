import { useQuery } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { UnconfirmedFile, UnconfirmedFileReason, UnconfirmedTopic } from '@/api/api.gen.schemas'
import { attachToUnconfirmed, getFile, getGetFileQueryKey } from '@/api/files'
import { Countdown, type Attempt } from '@/ui/attempt'
import { Button, IconButton } from '@/ui/button'
import { formatDate, formatDateTime } from '@/ui/dates'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/ui/dialog'
import { FileButton } from '@/ui/file-button'
import { SelectField } from '@/ui/form-fields'
import { Notice } from '@/ui/notice'
import { Saving } from '@/ui/saving'
import { forFile, maxSize, Picture, readable } from '@/ui/stored-file'
import { UNKNOWN } from '@/ui/unknown'
import { textIn } from './settings-info'
import { loaded } from './shop-form'

/** The server takes the same, and looks into the file too: internal/platform/files/accept.go. */
const types = ['application/pdf', 'image/jpeg', 'image/png']
const reasons: [UnconfirmedFileReason, string][] = [['wrong_file', 'ไฟล์เดิมแนบผิด'], ['incomplete', 'ไฟล์เดิมไม่ครบ'], ['more', 'มีเอกสารเพิ่ม']]
const sizeOf = ({ size }: Blob) => (size < 1024 * 1024 ? `${Math.ceil(size / 1024)} KB` : `${(size / 1024 / 1024).toFixed(1)} MB`)

/** The files of the last answer, the last one first. */
export function StoredFiles({ title, files, onShow }: { title: string; files: UnconfirmedFile[]; onShow: (what: { id: number; words: string }) => void }) {
  return (
    <ul aria-label={`ไฟล์หลักฐานของ ${title}`} className="flex flex-col gap-2 text-md empty:hidden">
      {files.map(({ id, reason, attachedBy, attachedAt }, at) => {
        const name = `ไฟล์ที่ ${files.length - at}`
        return (
          <li key={id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="wrap-anywhere">{name} · แนบโดย {attachedBy} · {formatDateTime(attachedAt)}{reason && ` · ${textIn(reasons, reason)}`}</span>
            <Button variant="outline" size="sm" aria-label={`เปิดดู${name} ${title}`} onClick={() => onShow({ id, words: `${name} ของ ${title}` })}>เปิดดู</Button>
          </li>
        )
      })}
    </ul>
  )
}

type AttachProps = {
  topic: UnconfirmedTopic
  attempt: Attempt
  /** Closes this, except after a refusal that says that nothing was saved. */
  onSend: (answer: number, request: () => ReturnType<typeof attachToUnconfirmed>) => Promise<void>
  onCancel: () => void
}

/** The file is only here, and goes with the dialog. */
export function AttachFile({ topic, attempt: { busy, refusal, secondsLeft, setRefusal }, onSend, onCancel }: AttachProps) {
  // The answer that somebody reads here. After a newer one the server refuses this file.
  const [{ title, answers: [last] }] = useState(topic)
  const [file, setFile] = useState<File>()
  const [reason, setReason] = useState('')
  const [wrong, setWrong] = useState<{ file?: string; reason?: string }>({})
  const sending = useRef<AbortController>(undefined)
  const lastPicked = useRef<File>(undefined)
  const place = useRef<HTMLDivElement>(null)
  useEffect(() => () => sending.current?.abort(), [])
  useEffect(() => { if (wrong.file || refusal) place.current?.focus() }, [wrong, refusal])
  if (!last) return null
  const { id, files, answeredBy, answeredOn, letterNo } = last

  async function pick(picked: File) {
    // During the pause it stays, with the time that is left.
    if (!secondsLeft) setRefusal(undefined)
    lastPicked.current = picked
    setFile(undefined)
    setWrong({})
    if (!types.includes(picked.type)) return setWrong({ file: 'ไฟล์นี้ไม่ใช่ PDF, JPEG หรือ PNG' })
    if (picked.size > maxSize) return setWrong({ file: 'ไฟล์นี้ใหญ่เกิน 10 MB' })
    // It cannot be taken away again, and the server does not draw it.
    const opens = !picked.type.startsWith('image/') || await createImageBitmap(picked).then((bitmap) => { bitmap.close(); return true }, () => false)
    // Another one was chosen while this one was being opened.
    if (lastPicked.current !== picked) return
    setWrong({})
    if (!opens) return setWrong({ file: 'เปิดรูปนี้ไม่ได้ ไฟล์อาจเสียหรือไม่ใช่รูป' })
    setFile(picked)
  }
  async function send() {
    const missing = { ...(!file && { file: 'เลือกไฟล์ก่อน' }), ...(files.length && !reason && { reason: 'เลือกเหตุผล' }) }
    setWrong(missing)
    if (!file || missing.reason) return
    const stop = new AbortController()
    await onSend(id, () => {
      sending.current = stop
      return attachToUnconfirmed(file, { answer: id, after: files[0]?.id ?? 0, reason: (reason || undefined) as UnconfirmedFileReason | undefined }, { headers: { 'Content-Type': file.type }, signal: AbortSignal.any([stop.signal, forFile()]) })
    })
  }
  return (
    <Dialog open onOpenChange={() => { if (!busy) onCancel() }}>
      <DialogContent startAtTop>
        <DialogHeader>
          <DialogTitle className="min-w-0 flex-1 text-lg font-semibold">แนบไฟล์: {title}</DialogTitle>
          <IconButton label="ปิด" busy={busy} onClick={onCancel}><X className="size-5" /></IconButton>
        </DialogHeader>
        <form className="flex min-h-0 flex-col" onSubmit={(event) => { event.preventDefault(); void send() }}>
          <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 py-4 wrap-anywhere">
            <p>แนบกับคำตอบจาก {answeredBy} · {formatDate(answeredOn)} · เลขที่หนังสือ: {letterNo ?? UNKNOWN}</p>
            <p>แนบแล้วแก้หรือลบไม่ได้ ถ้าผิดให้แนบเพิ่ม</p>
            {(wrong.file || refusal) && (
              <div ref={place} tabIndex={-1} className="rounded-md">
                <Notice kind="block" title={wrong.file ?? refusal?.fields?.[0]?.message ?? refusal?.message ?? ''}>{wrong.file ? 'ยังไม่ได้ส่งอะไร' : 'ไฟล์ยังไม่ได้เก็บ'}<Countdown seconds={secondsLeft} /></Notice>
              </div>
            )}
            {file && <p>ไฟล์ที่เลือก ยังไม่ได้แนบ: <strong>{file.name}</strong> · {sizeOf(file)}</p>}
            <div className="flex flex-col items-start gap-1">
              <FileButton variant="outline" accept={types.join()} busy={busy} onPick={(picked) => void pick(picked)}>{file ? 'เลือกไฟล์อื่น' : 'เลือกไฟล์'}</FileButton>
              <p className="text-xs text-muted-foreground">PDF, JPEG หรือ PNG ไม่เกิน 10 MB</p>
            </div>
            <Saving value={busy}>{files.length > 0 && <SelectField label="ทำไมจึงแนบเพิ่ม" options={[['', 'เลือกเหตุผล'], ...reasons]} value={reason} onChange={setReason} error={wrong.reason} />}</Saving>
          </div>
          <DialogFooter>
            <p role="status" className="text-sm text-muted-foreground empty:absolute">{busy && 'กำลังส่งไฟล์…'}</p>
            <Button variant="outline" onClick={() => (busy ? sending.current?.abort() : onCancel())}>{busy ? 'หยุดส่ง' : 'ไม่แนบ'}</Button>
            <Button type="submit" busy={busy} disabledReason={secondsLeft ? 'รอให้ครบเวลาก่อน' : undefined}>แนบไฟล์</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** Inside the page, so that it goes when the screen locks. gcTime 0: nothing keeps the file after this is closed. */
export function ShowFile({ id, words, onClose }: { id: number; words: string; onClose: () => void }) {
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: getGetFileQueryKey('authority_answer', id) as readonly unknown[],
    queryFn: ({ signal }) => loaded(readable(getFile('authority_answer', id, { signal: AbortSignal.any([signal, forFile()]) }))),
    retry: false,
    networkMode: 'always',
    staleTime: Infinity,
    gcTime: 0,
  })
  const address = useRef<string>(undefined)
  useEffect(() => () => { if (address.current) URL.revokeObjectURL(address.current) }, [])

  function download(file: Blob) {
    address.current ??= URL.createObjectURL(file)
    const link = document.createElement('a')
    link.href = address.current
    link.download = `หลักฐาน-${id}.pdf`
    link.click()
  }
  const isPicture = data?.type.startsWith('image/')
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className={isPicture ? 'sm:max-w-[60rem]' : ''}>
        <DialogHeader>
          <DialogTitle className="min-w-0 flex-1 text-lg font-semibold wrap-anywhere">{words}</DialogTitle>
          <IconButton label="ปิด" onClick={onClose}><X className="size-5" /></IconButton>
        </DialogHeader>
        <div className="flex min-h-0 flex-col items-start gap-4 overflow-auto px-5 py-4">
          {!data && !error && <p role="status" className="text-muted-foreground">กำลังโหลดไฟล์…</p>}
          {error && <Notice kind="unknown" title={error.message} actions={<Button variant="outline" busy={isFetching} onClick={() => void refetch()}>ลองใหม่</Button>}>เปิดไฟล์นี้ไม่ได้</Notice>}
          {/* Wider than a phone: a letter that fits there cannot be read. */}
          {data && isPicture && <Picture blob={data} words={words} height={2400} className="w-full min-w-[40rem]" />}
          {data && !isPicture && (
            <>
              <p>ไฟล์นี้เป็น PDF ขนาด {sizeOf(data)} แสดงในหน้านี้ไม่ได้ ต้องดาวน์โหลดไปเปิดเอง</p>
              <Notice kind="warn" title="ไฟล์ที่ดาวน์โหลดจะอยู่ในเครื่องนี้ต่อ" quiet>แม้ล็อกจอหรือออกจากโปรแกรมแล้ว คนอื่นที่ใช้เครื่องนี้เปิดได้ ลบไฟล์เองเมื่อใช้เสร็จ</Notice>
              <Button variant="outline" onClick={() => download(data)}>ดาวน์โหลด PDF</Button>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
