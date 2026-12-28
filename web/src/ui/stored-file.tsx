import { useEffect, useRef, useState } from 'react'
import { getFile, getGetFileQueryKey } from '@/api/files'
import { loaded } from './answers'
import type { Refusal } from './attempt'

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

/** For useQuery. Kept only with the other loaded data, which the gate throws away when the screen locks or somebody else comes. */
export const storedFile = (kind: Parameters<typeof getFile>[0], id: number) => ({
  queryKey: getGetFileQueryKey(kind, id) as readonly unknown[],
  queryFn: ({ signal }: { signal: AbortSignal }) => loaded(readable(getFile(kind, id, { signal: AbortSignal.any([signal, forFile()]) }))),
})

type PictureProps = {
  blob: Blob
  /** What it shows, for who cannot see it. Without it the picture only decorates: the words are next to it, and one that does not open is left out. */
  words?: string
  /** False: it was said that it cannot be opened. */
  onShown?: (isShown: boolean) => void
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
    // Inside of a function, so a browser that cannot do this at all ends in the same words.
    const open = async () => createImageBitmap(blob)
    open().then((bitmap) => {
      try {
        const place = canvas.current
        if (isOver || !place) return
        const pen = place.getContext('2d')
        if (!pen) throw new Error('nothing to draw on') // no memory left for it
        const scale = Math.min(1, height / bitmap.height, (height * 4) / bitmap.width)
        place.width = Math.max(1, Math.round(bitmap.width * scale))
        place.height = Math.max(1, Math.round(bitmap.height * scale))
        // As on paper, whatever the colours of the screen are: a logo without a background can be black.
        pen.fillStyle = 'white'
        pen.fillRect(0, 0, place.width, place.height)
        pen.imageSmoothingQuality = 'high'
        pen.drawImage(bitmap, 0, 0, place.width, place.height)
        onShown?.(true)
      } finally {
        bitmap.close()
      }
    }).catch(() => {
      if (isOver) return
      setBroken(true)
      onShown?.(false)
    })
    return () => { isOver = true }
  }, [blob, onShown, height])
  if (isBroken) return words && <p>เปิดรูปไม่ได้ ไฟล์อาจเสีย</p>
  return <canvas ref={canvas} {...(words ? { role: 'img', 'aria-label': words } : { 'aria-hidden': true })} className={`rounded-sm border border-border ${className}`} />
}
