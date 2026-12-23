import { getKV, type Device } from './db'
import { LABEL } from './label'

let ws: WebSocket | undefined
const waiting = new Map<string, { ok: (v: any) => void; no: (e: Error) => void }>()

async function connect(port: number): Promise<WebSocket> {
  if (ws?.readyState === WebSocket.OPEN) return ws
  return new Promise((ok, no) => {
    const s = new WebSocket(`ws://127.0.0.1:${port}`)
    const t = setTimeout(() => s.close(), 4000)
    s.onopen = () => { clearTimeout(t); ws = s; ok(s) }
    s.onmessage = (m) => {
      const r = JSON.parse(m.data)
      const w = waiting.get(r.id)
      waiting.delete(r.id)
      r.error ? w?.no(new Error(r.error)) : w?.ok(r.result)
    }
    s.onclose = () => {
      const e = new Error('ไม่พบโปรแกรมช่วยพิมพ์บนเครื่องนี้')
      no(e)
      waiting.forEach((w) => w.no(e))
      waiting.clear()
    }
  })
}

export async function helper<T = unknown>(cmd: string, args: object = {}): Promise<T> {
  const dev = await getKV<Device>('device')
  if (!dev) throw new Error('เครื่องนี้ยังไม่ได้ลงทะเบียน')
  const s = await connect(dev.helperPort)
  const id = crypto.randomUUID()
  return new Promise<T>((ok, no) => {
    const t = setTimeout(() => { waiting.delete(id); no(new Error('เครื่องพิมพ์ไม่ตอบ')) }, 20000)
    waiting.set(id, { ok: (v) => { clearTimeout(t); ok(v) }, no: (e) => { clearTimeout(t); no(e) } })
    s.send(JSON.stringify({ id, token: dev.helperToken, cmd, ...args }))
  })
}

export type HelperStatus = { printers: string[]; labelPrinter: string; drawer: string; pin: number; offsite: string; offsiteLast: string; offsiteError: string }
export const printLabel = (c: HTMLCanvasElement) =>
  helper('print', { png: c.toDataURL('image/png').split(',')[1], widthMm: LABEL.widthMm, heightMm: LABEL.heightMm })
