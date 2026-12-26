import type { Supplier, SupplierAdded, SupplierDetails } from '@/api/api.gen.schemas'
import { addSupplier, addSupplierLicense, changeCreditDays, changeSupplier } from '@/api/purchase'
import { countOf, inTime, withDigits } from '@/ui/answers'
import { formatDate, wrongYear } from '@/ui/dates'
import { TextField } from '@/ui/form-fields'
import { UNKNOWN } from '@/ui/unknown'
import { EditForm, type Draft } from './edit-form'

export const detailNames: Record<keyof SupplierDetails, string> = {
  name: 'ชื่อ', taxId: 'เลขผู้เสียภาษี 13 หลัก', contact: 'ผู้ติดต่อ', phone: 'โทร', fdaPartnerType: 'ประเภทคู่ค้าในระบบ Track and Trace', fdaPartnerCode: 'รหัสคู่ค้าในระบบ Track and Trace', address: 'ที่อยู่',
}
export type DetailsDraft = Draft<keyof SupplierDetails>
const fields = Object.keys(detailNames) as (keyof SupplierDetails)[]
const blank = Object.fromEntries(fields.map((name) => [name, ''])) as DetailsDraft

export const draftOf = (details: SupplierDetails) => Object.fromEntries(fields.map((name) => [name, details[name] ?? ''])) as DetailsDraft
const detailsOf = (draft: DetailsDraft): SupplierDetails => ({
  name: draft.name.trim(), taxId: draft.taxId.trim() || null, phone: draft.phone.trim() || null, contact: draft.contact.trim() || null, address: draft.address.trim() || null,
  fdaPartnerType: draft.fdaPartnerType.trim() || null, fdaPartnerCode: draft.fdaPartnerCode.trim() || null,
})

// The same as in internal/modules/org/text.go, where it says why. DI: what Unicode says to show nothing for.
const invisible = /[\p{DI}\u2800\uFFF9-\uFFFB]/gu
const am = /(?:\u0E4D([\u0E48-\u0E4B]*)\u0E32|\u0E33)([\u0E48-\u0E4B]*)/g
const early = /([\u0E48-\u0E4C]+)([\u0E31\u0E34-\u0E3A\u0E47\u0E4D]+)/g
const plain = (typed: string) => typed.replace(invisible, '').normalize('NFC').replace(am, (_, inside = '', after = '') => `${inside}${after}\u0E33`).replace(early, '$2$1').replaceAll('\u0E40\u0E40', '\u0E41').trim().replace(/\s+/g, ' ')

/** What was typed, as the server keeps it (Detail and TaxID in internal/modules/org/shop.go). Only to compare: the server decides. */
export function asKept(name: string, typed: string) {
  const text = plain(typed)
  if (name === 'taxId') return withDigits(text.replace(/[ -]/g, ''))
  return /^[-–— ]*$/.test(text) ? '' : text
}

type FieldsProps = { draft: DetailsDraft; put: (part: Partial<DetailsDraft>) => void; errorOf: (name: keyof SupplierDetails) => string | undefined }

function DetailFields({ draft, put, errorOf }: FieldsProps) {
  const own = (name: keyof SupplierDetails) => ({ label: detailNames[name], value: draft[name], onChange: (value: string) => put({ [name]: value }), error: errorOf(name), autoComplete: 'off' })
  return (
    <>
      <TextField {...own('name')} />
      <p className="text-sm text-muted-foreground">ช่องอื่นเว้นว่างได้ถ้าไม่ทราบ แล้วกลับมาเติมทีหลัง</p>
      <div className="grid items-start gap-4 sm:grid-cols-2">
        <TextField {...own('taxId')} inputMode="numeric" />
        <TextField {...own('contact')} />
        <TextField {...own('phone')} inputMode="tel" />
        <TextField {...own('fdaPartnerType')} hint="ใส่ตามที่ระบบ อย. แสดง" />
        <TextField {...own('fdaPartnerCode')} hint="ใส่ตามที่ระบบ อย. แสดง" />
        <TextField {...own('address')} />
      </div>
    </>
  )
}

/** start: what somebody searched for before that. */
export function AddSupplier({ start, onDone, onCancel }: { start: string; onDone: (added: SupplierAdded, draft: DetailsDraft) => void; onCancel: () => void }) {
  return (
    <EditForm title="เพิ่มผู้ขาย" confirm="เพิ่มผู้ขาย" names={detailNames} seen={undefined} valuesOf={() => ({ ...blank, name: start })} onCancel={onCancel}
      send={(draft) => addSupplier(detailsOf(draft), { signal: inTime() })} onDone={(data, draft) => onDone(data as SupplierAdded, draft)}>
      {(draft, put, errorOf) => <DetailFields draft={draft} put={put} errorOf={errorOf} />}
    </EditForm>
  )
}

type OfOne = { seen: Supplier; /** What the server has now. */ look: () => Promise<Supplier | undefined>; onDone: () => void; onCancel: () => void }

export function EditDetails({ seen, ...rest }: OfOne) {
  return (
    <EditForm {...rest} title={`แก้ข้อมูล: ${seen.details.name}`} confirm="บันทึกผู้ขาย" names={detailNames} seen={seen} valuesOf={({ details }) => draftOf(details)}
      send={(draft, { version }) => changeSupplier(seen.id, { version, details: detailsOf(draft) }, { signal: inTime() })} asKept={asKept}>
      {(draft, put, errorOf) => <DetailFields draft={draft} put={put} errorOf={errorOf} />}
    </EditForm>
  )
}

const creditNames = { creditDays: 'วันเครดิต' }

export function EditCredit({ seen, ...rest }: OfOne) {
  return (
    <EditForm {...rest} title={`แก้วันเครดิต: ${seen.details.name}`} confirm="บันทึกวันเครดิต" names={creditNames} seen={seen} valuesOf={({ creditDays }) => ({ creditDays: creditDays === null ? '' : `${creditDays}` })}
      check={({ creditDays }) => (countOf(creditDays) === undefined ? [{ field: 'creditDays', message: 'ใส่จำนวนวันเป็นเลขเต็ม เช่น 30 หรือเว้นว่างถ้าไม่ทราบ' }] : [])}
      send={({ creditDays }, { version }) => changeCreditDays(seen.id, { version, creditDays: countOf(creditDays) ?? null }, { signal: inTime() })}
      asKept={(_, typed) => { const days = countOf(typed); return days === undefined ? typed : `${days ?? ''}` }}>
      {(draft, put, errorOf) => <TextField label={creditNames.creditDays} hint="0 คือเงินสด · เว้นว่างถ้าไม่ทราบ" inputMode="numeric" autoComplete="off" value={draft.creditDays} onChange={(creditDays) => put({ creditDays })} error={errorOf('creditDays')} />}
    </EditForm>
  )
}

const licenseNames = { licenseNo: 'เลขใบอนุญาตขาย ผลิต หรือนำเข้า', expiresOn: 'วันหมดอายุใบอนุญาต' }

export function AddLicense({ seen, ...rest }: OfOne) {
  return (
    <EditForm {...rest} title={`เพิ่มใบอนุญาต: ${seen.details.name}`} confirm="เพิ่มใบอนุญาต" names={licenseNames} seen={seen} valuesOf={() => ({ licenseNo: '', expiresOn: '' })}
      send={({ licenseNo, expiresOn }) => addSupplierLicense(seen.id, { licenseNo: licenseNo.trim(), expiresOn: expiresOn || null }, { signal: inTime() })}
      isThere={({ licenses }, draft) => licenses.some((each) => !each.isRetired && each.licenseNo.toLowerCase() === asKept('licenseNo', draft.licenseNo).toLowerCase() && (each.expiresOn ?? '') === draft.expiresOn)}>
      {(draft, put, errorOf) => {
        const day = formatDate(draft.expiresOn || null)
        return (
          <>
            <p className="text-md text-muted-foreground">ต่ออายุแล้วให้เพิ่มเป็นใบใหม่ ใบเก่ายังดูได้</p>
            <TextField label={licenseNames.licenseNo} hint="พิมพ์ตามที่เขียนในใบ" autoComplete="off" value={draft.licenseNo} onChange={(licenseNo) => put({ licenseNo })} error={errorOf('licenseNo')} />
            <TextField label={licenseNames.expiresOn} type="date" value={draft.expiresOn} onChange={(expiresOn) => put({ expiresOn })} hint={wrongYear(draft.expiresOn) ?? (day === UNKNOWN ? 'เว้นว่างถ้าไม่ทราบ แต่จะขึ้นงานค้างจนกว่าจะใส่วัน' : `ใช้ได้ถึงวันที่ ${day}`)} error={errorOf('expiresOn')} />
          </>
        )
      }}
    </EditForm>
  )
}
