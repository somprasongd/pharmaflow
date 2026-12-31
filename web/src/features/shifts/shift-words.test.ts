import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { type Shift, ShiftUnsureWhy } from '@/api/api.gen.schemas'
import { countHelps, keptWords, known, lookWords, removedWords, unsureWords } from './shift-words'

const said = (name: string, rule: RegExp) => [...readFileSync(new URL(`../../../../internal/modules/sale/${name}`, import.meta.url), 'utf8').matchAll(rule)].map(([, why = '']) => why)

test('PAY-03/S108 PAY-03/S109 PAY-08/S31 PAY-08/S42 PAY-08/S90 every reason that the server has is told in Thai, and none that it has not', () => {
  const [ofEvents = [], ofShifts = [], ofLater = []] = ['shift_event.go', 'shifts.go', 'shift_later.go'].map((name) => said(name, /^\t[A-Z]\w+ += "(\w+)"/gm))
  expect([ofEvents.length, ofShifts.length, ofLater.length]).toEqual([13, 7, 5])
  expect(known.looks.toSorted()).toEqual([...ofEvents, ...ofShifts, ...ofLater, 'unknown_fields'].toSorted())
  expect([...known.unsure, ...ofShifts].toSorted()).toEqual(Object.values(ShiftUnsureWhy).toSorted())
  expect(known.kept.filter((why) => !said('sale.go', /"(\w+)"/g).includes(why))).toEqual([])
  const all = [...known.looks.flatMap(lookWords), ...Object.values(ShiftUnsureWhy).flatMap((why) => [...unsureWords({ why, count: 1234 }), ...unsureWords({ why, count: 0 })]), ...known.kept.map(keptWords)]
  expect(all.filter((each) => !/[ก-๙]/.test(each) || /undefined|ยังไม่มีคำอธิบาย/.test(each))).toEqual([])
})

test('PAY-03/S108 how many is told where it is known, and a word from a later version is never left out', () => {
  for (const why of known.unsure as ShiftUnsureWhy[]) expect(unsureWords({ why, count: 1234 })[0]).toContain('1,234')
  expect(unsureWords({ why: 'by_time', count: 0 })[0]).not.toMatch(/\d/)
  for (const why of ['made_up', 'constructor']) expect([lookWords(why)[0], unsureWords({ why: why as ShiftUnsureWhy, count: 1 })[0], keptWords(why)].filter((each) => !each.includes(why))).toEqual([])
})

const words = (isClosed: boolean, removedSatang: number | null) => removedWords({ isClosed, removedSatang } as Shift)

test('PAY-03/S121 cash that was taken out: not closed yet, left empty and nothing are not the same words', () => {
  expect([words(false, null), words(true, null), words(true, 0), words(true, 12345)]).toEqual(['ยังไม่ปิด', 'ไม่ได้ใส่', '0.00', '123.45'])
})

const helps = (isClosed: boolean, isPassed: boolean) => countHelps({ isClosed, isPassed } as Shift)

test('PAY-03/S121 only one that somebody can still close is helped by a count', () => {
  expect([helps(false, false), helps(false, true), helps(true, false)]).toEqual([true, false, false])
})
