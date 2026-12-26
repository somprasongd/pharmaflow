import type { LegalEntityDetails, Problem, ShopDetails } from '@/api/api.gen.schemas'
import { UNKNOWN } from '@/ui/unknown'
import { unreachable } from './staff-form'

/** What a form shows, by the name of the field on the server. Empty: not known. */
export type Texts = Record<string, string>

export type FieldInfo = {
  name: string
  label: string
  hint?: string
  /** Takes the whole width. */
  wide?: true
  inputMode?: 'tel' | 'numeric' | 'decimal'
  /** A choice between these instead of a text. */
  options?: [value: string, text: string][]
  /** Stands after the value. */
  unit?: string
  isShown?: (texts: Texts) => boolean
  /** Why it is not used when it is not shown. */
  whyNot?: string
}

/** One form of the page: its fields, and the way from the server and back. */
export type FormInfo<Details> = {
  fields: FieldInfo[]
  textsOf: (details: Details) => Texts
  /** What to send, or what is wrong in which field. */
  read: (texts: Texts) => { details: Details } | { wrong: Record<string, string> }
}

const known = (text: string | undefined) => text?.trim() || null

export const shopForm: FormInfo<ShopDetails> = {
  fields: [
    { name: 'name', label: 'ชื่อร้าน' },
    { name: 'phone', label: 'เบอร์โทร', inputMode: 'tel' },
    { name: 'addressShort', label: 'ที่อยู่บนใบเสร็จและฉลาก', wide: true },
    { name: 'taxAddress', label: 'ที่อยู่บนเอกสารภาษี', wide: true },
    { name: 'province', label: 'จังหวัด' },
    { name: 'licenseNo', label: 'เลขใบอนุญาตขายยา' },
    { name: 'licenseHours', label: 'เวลาทำการตามใบอนุญาต' },
    { name: 'taxBranch', label: 'สาขาภาษี', hint: 'สำนักงานใหญ่ หรือเลขสาขา' },
  ],
  textsOf: (details) => Object.fromEntries(Object.entries(details).map(([name, value]) => [name, value ?? ''])),
  read: (texts) => ({
    details: {
      name: texts.name ?? '',
      addressShort: known(texts.addressShort),
      taxAddress: known(texts.taxAddress),
      province: known(texts.province),
      phone: known(texts.phone),
      licenseNo: known(texts.licenseNo),
      licenseHours: known(texts.licenseHours),
      taxBranch: known(texts.taxBranch),
    },
  }),
}

const hasVat = (texts: Texts) => texts.vatRegistered === 'yes'

export const entityForm: FormInfo<LegalEntityDetails> = {
  fields: [
    { name: 'kind', label: 'ประเภทผู้เสียภาษี', wide: true, options: [['person', 'บุคคลธรรมดา'], ['company', 'นิติบุคคล'], ['', UNKNOWN]] },
    { name: 'name', label: 'ชื่อผู้เสียภาษี' },
    { name: 'taxId', label: 'เลขประจำตัวผู้เสียภาษี', hint: '13 หลัก ของบุคคลธรรมดาคือเลขบัตรประชาชน', inputMode: 'numeric' },
    { name: 'vatRegistered', label: 'VAT', options: [['yes', 'จด VAT'], ['no', 'ไม่จด VAT'], ['', UNKNOWN]] },
    { name: 'vatRate', label: 'อัตรา VAT (%)', unit: '%', inputMode: 'decimal', isShown: hasVat, whyNot: 'ไม่ได้ตั้งว่าจด VAT' },
  ],
  textsOf: ({ kind, name, taxId, vatRegistered, vatRate }) =>
    ({ kind: kind ?? '', name, taxId: taxId ?? '', vatRegistered: vatRegistered === null ? '' : vatRegistered ? 'yes' : 'no', vatRate: vatRate === null ? '' : percentOf(vatRate) }),
  read: (texts) => {
    const vatRate = hasVat(texts) ? rateOf(texts.vatRate ?? '') : null
    if (vatRate === undefined) return { wrong: { vatRate: 'ใส่เป็นตัวเลข ทศนิยมไม่เกิน 2 ตำแหน่ง หรือเว้นว่างถ้าไม่ทราบ' } }
    return { details: { kind: known(texts.kind), name: texts.name ?? '', taxId: known(texts.taxId), vatRegistered: texts.vatRegistered ? hasVat(texts) : null, vatRate } }
  },
}

/** 700 is 7, and 725 is 7.25. Digits are moved, never divided: a floating point number would not be exact. */
export function percentOf(rate: number) {
  const digits = `${rate}`.padStart(3, '0')
  return `${digits.slice(0, -2)}.${digits.slice(-2)}`.replace(/\.?0+$/, '')
}

/** Null: left empty. Undefined: not a percentage that the server can keep. */
export function rateOf(typed: string): number | null | undefined {
  const text = typed.replace(/[๐-๙]/g, (digit) => `${digit.charCodeAt(0) - 0x0e50}`).replace(/%\s*$/, '').trim()
  if (!text) return typed.trim() ? undefined : null
  const [, whole, part = ''] = /^(\d{1,5})(?:\.(\d{1,2}))?$/.exec(text) ?? []
  return whole ? Number(whole + part.padEnd(2, '0')) : undefined
}

/** The value in words, for reading only. */
export function inWords({ options, unit = '' }: FieldInfo, text = '') {
  return options?.find(([value]) => value === text)?.[1] ?? (text ? `${text}${unit}` : UNKNOWN)
}

/** A refusal is an error here, with its code as the cause, so the forms and what was typed in them outlive an answer that went wrong. */
export async function loaded<Answer extends { status: number; data: unknown }>(asked: Promise<Answer>): Promise<Extract<Answer, { status: 200 }>['data']> {
  // What the browser says when nothing answers is in English.
  const answer = await asked.catch(() => undefined)
  if (answer?.status !== 200) {
    const { message, code } = (answer?.data ?? {}) as Partial<Problem>
    throw new Error(message || unreachable, { cause: code })
  }
  return answer.data
}

export type Failure = {
  title: string
  lines: string[]
  /** What is wrong, by the name of the field. */
  fields: Record<string, string>
  /** Somebody else saved this since. */
  isOld?: boolean
}

export const wrongHere = (fields: Failure['fields']): Failure => ({ title: 'ยังไม่ได้บันทึก แก้ช่องที่ผิดก่อน', lines: [], fields })

/**
 * Without an answer, or with one from a proxy, nobody knows whether the server did it. shown: the fields on the screen.
 * isMaybeMine: what changed may be the save before this one, from here.
 */
export function failureOf(shown: string[], problem?: Partial<Problem>, isMaybeMine = false): Failure {
  if (!problem?.message) return { title: unreachable, lines: ['ไม่ทราบว่าบันทึกแล้วหรือยัง ที่พิมพ์ไว้ยังอยู่ กดบันทึกอีกครั้งได้ ไม่บันทึกซ้ำ'], fields: {} }
  if (problem.code === 'changed') return { title: isMaybeMine ? 'ข้อมูลเปลี่ยนไปแล้ว อาจเป็นครั้งก่อนที่บันทึกจากหน้านี้เอง ครั้งนี้จึงยังไม่ได้บันทึก' : 'มีคนแก้ข้อมูลนี้ไปก่อน ครั้งนี้จึงยังไม่ได้บันทึก', lines: [], fields: {}, isOld: true }
  const failure: Failure = { title: problem.message, lines: [], fields: {} }
  for (const { field, message } of problem.fields ?? []) {
    const name = field.replace(/^details\./, '')
    if (shown.includes(name)) failure.fields[name] = [failure.fields[name], message].filter(Boolean).join(' · ')
    else failure.lines.push(message)
  }
  return failure
}
