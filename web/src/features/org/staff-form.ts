import type { Problem, RightInfo, Role, Staff, StaffInput, StaffLeft, StaffRole } from '@/api/api.gen.schemas'

export const roleNames: [Role, string][] = [['owner', 'เจ้าของ'], ['pharmacist', 'เภสัชกร'], ['assistant', 'ผู้ช่วย'], ['accountant', 'บัญชี']]

/** "ภ." and the number, however it was typed or stored. Any other form stays as it is: nobody knows them all. */
export const licence = (no: string) => no.trim().replace(/^(ภ[^\p{L}\p{N}]*)?(?=\p{Nd})/u, 'ภ.')

/** What this shop sees of a person. Of somebody who left: no licence number and no view of bills. */
export const seen = (staff: Staff): StaffLeft & Partial<StaffInput> => staff.now?.person ?? staff.left ?? { name: '', roles: [], changes: [] }

/** The licence number is a text here. Empty: not known. */
export type Form = Omit<StaffInput, 'licenseNo'> & { licenseNo: string }

export function formOf(staff?: Staff): Form {
  const { name, licenseNo, salesScope = 'all', roles, changes } = staff ? seen(staff) : { name: '', licenseNo: null, roles: [], changes: [] }
  return { name, licenseNo: licence(licenseNo ?? ''), salesScope, roles, changes }
}

/** What to send. A licence number that nobody changed goes back as it was stored: another way to write it is a change. */
export function inputOf(form: Form, staff?: Staff): StaffInput {
  const stored = (staff && seen(staff).licenseNo) ?? null
  const typed = licence(form.licenseNo)
  return { ...form, licenseNo: typed === licence(stored ?? '') ? stored : typed || null }
}

export function isChanged(form: Form, staff: Staff) {
  const text = (one: Form) => JSON.stringify([one.name, licence(one.licenseNo), one.salesScope, one.roles.map((each) => `${each.role} ${each.validUntil}`).toSorted(), one.changes.map((each) => `${each.right} ${each.allowed}`).toSorted()])
  return text(form) !== text(formOf(staff))
}

/** The last day counts until its end in Thai time, which is always seven hours ahead. */
export const hasEnded = ({ validUntil }: StaffRole) => validUntil !== null && validUntil < new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10)

const fromRoles = (form: Form, right: RightInfo) => form.roles.some((each) => !hasEnded(each) && right.roles.includes(each.role))

/** needsNumber: the right is only for a person with a licence number, and there is none. */
export const holds = (form: Form, right: RightInfo, needsNumber: boolean) =>
  form.changes.find((each) => each.right === right.id)?.allowed ?? (!needsNumber && fromRoles(form, right))

/** Keeps only what differs from the roles, and what was stored: a role that has ended gives nothing, and a denial still counts when it comes back. */
export function withRight(form: Form, right: RightInfo, allowed: boolean, stored: Form['changes']): Form {
  const others = form.changes.filter((each) => each.right !== right.id)
  const isStored = stored.some((each) => each.right === right.id && each.allowed === allowed)
  return { ...form, changes: allowed === fromRoles(form, right) && !isStored ? others : [...others, { right: right.id, allowed }] }
}

/** How many rights are not those of the roles, in words. */
export const ofOnePerson = ({ changes, salesScope }: Pick<StaffInput, 'changes'> & Partial<StaffInput>) =>
  `${changes.length || 'ตามบทบาท'}${salesScope === 'own' ? ' · เฉพาะบิลของตัวเอง' : ''}`

export type Failure = {
  title: string
  /** What is wrong and has no field on the screen. */
  lines: string[]
  /** What is wrong with name, licenseNo, salesScope, roles, role:owner or right:refund. */
  fields: Record<string, string>
  /** Somebody else changed this person since. */
  isOld: boolean
}

export const unreachable = 'ติดต่อเซิร์ฟเวอร์ไม่ได้'

/** Without an answer, or with one from a proxy, nobody knows whether the server did it. */
export function failureOf(status?: number, problem?: Partial<Problem>, sent?: StaffInput): Failure {
  if (!problem?.message) return { title: unreachable, lines: ['ไม่ทราบว่าบันทึกแล้วหรือยัง ลองอีกครั้งได้ ถ้าขึ้นว่าชื่อซ้ำหรือมีคนแก้ไปก่อน อาจเป็นเพราะครั้งนี้บันทึกไปแล้ว'], fields: {}, isOld: false }
  const failure: Failure = { title: problem.message, lines: [], fields: {}, isOld: status === 409 }
  for (const { field, message } of problem.fields ?? []) {
    const [, name = '', index] = /^(?:person\.)?(\w+)(?:\.(\d+))?$/.exec(field) ?? []
    const role = name === 'roles' && index && sent?.roles[Number(index)]?.role
    const right = name === 'changes' && index && sent?.changes[Number(index)]?.right
    const key = role ? `role:${role}` : right ? `right:${right}` : !index && ['name', 'licenseNo', 'salesScope', 'roles'].includes(name) ? name : ''
    if (sent && key) failure.fields[key] = [failure.fields[key], message].filter(Boolean).join(' · ')
    else failure.lines.push(message)
  }
  return failure
}
