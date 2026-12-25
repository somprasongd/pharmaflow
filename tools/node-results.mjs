// A reporter for node --test next to the usual one: a file in which no test ran did not pass. See steps.mjs.
import { resolve } from 'node:path'

export default async function* (events) {
  let ran = 0
  let file
  for await (const { type, data } of events) {
    if (type !== 'test:pass' && type !== 'test:fail') continue
    file ??= data.file
    // A file without tests is reported as a test with the name of the file.
    if (data.details.type !== 'suite' && data.skip === undefined && data.todo === undefined && resolve(data.name) !== data.file) ran++
  }
  if (ran) return
  process.exitCode = 1
  yield `ไม่มีการทดสอบใดได้รันใน ${file ?? 'ไฟล์นี้'}\n`
}
