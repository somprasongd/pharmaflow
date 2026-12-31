import { getSendDeviceEventsUrl } from '@/api/org'
import { askServer, json } from './ask'
import { isObject } from './cart'
import { thaiTime } from './clock'
import type { Failed } from './store'

// Gives the server some of the events that wait here, once. event-send.ts goes on until all are there, and event-first.ts sends before a bill what comes before it.

/** What waits here. answered: gives those that the server does not have. giveUp: this device was revoked. */
export interface Events<Its> {
  toSend: () => Promise<Its[] | Failed>; answered: (sent: Its[], results: readonly unknown[]) => Promise<string[] | Failed>
  /** What is sent, when it is not events. */
  body?: (texts: string[]) => object
  /** Another way than to send the texts. */
  give?: (some: Its[], signal: AbortSignal) => Promise<Left>
  giveUp?: (its: Its) => Promise<unknown>; watchEvents: (tell: () => void) => () => void
}
export type Left = string[] | 'later' | 'bad' | 'busy'
export type One = { id: string; text: string }
export const screenUrl = getSendDeviceEventsUrl()

/** Gives what of it stays here. later: nobody knows what became of it. bad: the server is there, and does not take what was sent. busy: it cannot now, whatever was sent. */
export async function give<Its extends One>(url: string, store: Omit<Events<Its>, 'toSend' | 'watchEvents'>, some: Its[], signal: AbortSignal): Promise<Left> {
  if (store.give) return store.give(some, signal)
  const texts = some.map(({ text }) => text)
  const { status, data } = await askServer(url, { ...json(store.body?.(texts) ?? { events: texts, ...(url !== screenUrl && { clock: thaiTime(Date.now()) }) }), cache: 'no-store', signal })
  if (status === 401 && isObject(data) && data.code === 'device_revoked') await store.giveUp?.(some[0]!)
  const results: unknown = status === 200 && isObject(data) && data.results
  if (!Array.isArray(results) || results.length !== some.length) return !status || status === 401 ? 'later' : status >= 500 ? 'busy' : 'bad'
  const left = await store.answered(some, results)
  return 'is' in left ? 'later' : left
}
