import { useEffect, useRef, useState } from 'react'
import type { Problem } from '@/api/api.gen.schemas'
import { Notice } from '@/ui/notice'

export type Refusal = Pick<Problem, 'code' | 'message' | 'fields' | 'retryAfterSeconds'>
/** Nobody knows whether the server did it. */
export const noAnswer: Refusal = { code: '', message: 'ติดต่อเซิร์ฟเวอร์ไม่ได้ ตรวจว่าเครื่องต่อกับเซิร์ฟเวอร์อยู่แล้วลองอีกครั้ง' }

/** Long enough for a slow server. After it nobody knows whether the server did it. */
export const inTime = () => ({ signal: AbortSignal.timeout(10_000) })

export type Attempt = ReturnType<typeof useAttempt>

/** Sends a PIN or a password: one at a time, and none during the pause after too many wrong ones. */
export function useAttempt() {
  const [refusal, setRefusal] = useState<Refusal>()
  const [busy, setBusy] = useState(false)
  // The state only changes with the next render, which is too late for a second key.
  const running = useRef(false)
  // Counted with performance.now, which does not move when somebody sets the clock of the till.
  const [until, setUntil] = useState(0)
  const [now, setNow] = useState(0)
  useEffect(() => {
    if (!until) return
    const timer = setInterval(() => {
      setNow(performance.now())
      if (performance.now() < until) return
      setUntil(0)
      setRefusal(undefined)
    }, 250)
    return () => clearInterval(timer)
  }, [until])

  /** Why it was refused, or undefined: accepted, or not sent. onLost: no answer came, and nothing else is sent until this ends. */
  async function send(request: () => Promise<{ status: number; data: unknown }>, onLost?: () => Promise<void>) {
    if (running.current || until) return
    running.current = true
    setBusy(true)
    setRefusal(undefined)
    const refused = await request().then(({ status, data }) => (status < 300 ? undefined : (data as Refusal | undefined)?.message ? (data as Refusal) : noAnswer), () => noAnswer)
    if (refused === noAnswer) await onLost?.()
    running.current = false
    setBusy(false)
    setRefusal(refused)
    if (refused?.retryAfterSeconds) {
      const start = performance.now()
      setNow(start)
      setUntil(start + refused.retryAfterSeconds * 1000)
    }
    return refused
  }
  function endPause() {
    setUntil(0)
    setRefusal(undefined)
  }
  return { send, refusal, setRefusal, endPause, busy, secondsLeft: until ? Math.max(1, Math.ceil(Math.round(until - now) / 1000)) : 0 }
}

/** Not read out every second. What refused it is said once, next to this. */
export function Countdown({ seconds }: { seconds: number }) {
  if (!seconds) return null
  const minutes = Math.ceil(seconds / 60)
  const left = seconds < 3600 ? `${Math.floor(seconds / 60)}:${`${seconds % 60}`.padStart(2, '0')} นาที` : `${Math.floor(minutes / 60)} ชั่วโมง ${minutes % 60} นาที`
  return <p role="timer" className="text-md tabular-nums">ลองใหม่ได้ในอีก {left}</p>
}

/** For a form. shown: the fields that say themselves what is wrong with them. */
export function Refused({ refusal, secondsLeft, shown }: { refusal?: Refusal; secondsLeft: number; shown: string[] }) {
  if (!refusal || (refusal.fields?.length && refusal.fields.every(({ field }) => shown.includes(field)))) return null
  return <><Notice kind="block" title={refusal.message} /><Countdown seconds={secondsLeft} /></>
}

export const wrongWith = (refusal: Refusal | undefined, name: string) => refusal?.fields?.find(({ field }) => field === name)?.message
