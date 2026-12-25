// A reporter for node --test next to the usual one: a file in which no test ran did not pass. See steps.mjs.
import { resolve } from 'node:path'

export default async function* (events) {
  // By how deep a test is: whether one that ran is among the parts reported so far. Parts come before their whole.
  const ran = []
  let file
  for await (const { type, data } of events) {
    if (type !== 'test:pass' && type !== 'test:fail') continue
    file ??= data.file
    // A file without tests is reported as a test with the name of the file.
    const itself = data.details.type !== 'suite' && data.skip === undefined && data.todo === undefined && resolve(data.name) !== data.file
    // A test with parts ran when one of them did.
    ran[data.nesting] ||= ran[data.nesting + 1] ?? itself
    ran.length = data.nesting + 1
  }
  if (ran[0]) return
  process.exitCode = 1
  yield `ไม่มีการทดสอบใดได้รันใน ${file ?? 'ไฟล์นี้'}\n`
}
