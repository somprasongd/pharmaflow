import { useEffect, useRef, useState } from 'react'
import type { getFile } from '@/api/files'
import type { Refusal } from '@/ui/attempt'

/** The server takes no more: internal/platform/files/accept.go. */
export const maxSize = 10 * 1024 * 1024
/** The server stops after a minute, and says so. */
export const forFile = () => AbortSignal.timeout(75_000)

/** With these the server says that it did nothing. After any other failure of its own nobody knows, as without an answer. */
const surelyNot = ['files_unavailable', 'files_busy', 'upload_slow']
export const isResultUnknown = (answer?: { status: number; data: unknown }) => {
  const { message, code } = (answer?.data ?? {}) as Partial<Refusal>
  return !answer || (answer.status >= 300 && !message) || (answer.status >= 500 && !surelyNot.includes(code ?? ''))
}

/** The generated function reads every answer as a Blob, also a refusal. */
export async function readable(asked: ReturnType<typeof getFile>) {
  const answer = await asked
  return answer.status === 200 ? answer : { ...answer, data: JSON.parse(await (answer.data as unknown as Blob).text()) as unknown }
}

type PictureProps = {
  blob: Blob
  words: string
  /** It is there, or it was said that it cannot be opened. */
  onShown?: () => void
  /** Of what is drawn. Twice the height on the page, for a sharp screen. */
  height?: number
  className?: string
}

/** Drawn here and not given to the browser as an address, so the page needs no right to show a blob: (pageMay in internal/server). */
export function Picture({ blob, words, onShown, height = 320, className = 'max-h-40 max-w-full self-start' }: PictureProps) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [isBroken, setBroken] = useState(false)
  useEffect(() => {
    let isOver = false
    createImageBitmap(blob).then((bitmap) => {
      const place = canvas.current
      const pen = place?.getContext('2d')
      if (!isOver && place && pen) {
        const scale = Math.min(1, height / bitmap.height, (height * 4) / bitmap.width)
        place.width = Math.max(1, Math.round(bitmap.width * scale))
        place.height = Math.max(1, Math.round(bitmap.height * scale))
        // As on paper, whatever the colours of the screen are: a logo without a background can be black.
        pen.fillStyle = 'white'
        pen.fillRect(0, 0, place.width, place.height)
        pen.imageSmoothingQuality = 'high'
        pen.drawImage(bitmap, 0, 0, place.width, place.height)
      }
      bitmap.close()
    }).catch(() => { if (!isOver) setBroken(true) }).finally(() => { if (!isOver) onShown?.() })
    return () => { isOver = true }
  }, [blob, onShown, height])
  if (isBroken) return <p>เปิดรูปไม่ได้ ไฟล์อาจเสีย</p>
  return <canvas ref={canvas} role="img" aria-label={words} className={`rounded-sm border border-border ${className}`} />
}
