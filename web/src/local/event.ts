import type { Dexie } from 'dexie'
import type { Here } from './origin'

/** What the device did with its screen without the server, or what somebody approved on it, and waits for it (unlock-store.ts). id: the event_id. seq: the device_seq. at: when, by the clock
 *  of the device. text: what is to be sent, always the very same, with the sealed PIN in it. Without one it can never be sent. isNotKept: the
 *  server did not keep it. isProven: this person unlocked with the server since. */
export interface EventRow extends Here { id: string; series: string; seq: number; staffId: number | null; at: string; text?: string; isNotKept?: true; isProven?: true }
export const eventsOf = (db: Dexie) => db.table<EventRow, string>('events')

/** In a transaction. Those that no server takes any more keep who, when and which one, and nothing with a PIN in it. */
export const dropSeals = (db: Dexie, isOver: (e: EventRow) => boolean = () => true) =>
  eventsOf(db).filter((e) => 'text' in e && isOver(e)).modify((e) => { delete e.text })
