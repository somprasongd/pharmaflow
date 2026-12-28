// node tools/report.mjs <report>: whether make merge can read the report of a reviewer, before the reviewer says that it is
// done. It only reads that file (docs/design/11-ai-sdlc.md section 6). What must hold is in test/scenarios/merge.md.
import { readFileSync, realpathSync } from 'node:fs'
import { basename } from 'node:path'
import { pathToFileURL } from 'node:url'
import { closedBy, closing, oddLines, openIn, plain, pointLines } from './review.mjs'

/** What is wrong with the form of a report. Nothing: make merge can read it. */
export function wrongIn(report, reviewer) {
  const open = openIn(report), found = pointLines(report)
  return [
    ...(closedBy(report, reviewer) ? [] : [`บรรทัดสุดท้ายไม่ใช่ "${closing(reviewer)}" ผู้รีวิวใส่เองหลังตรวจทานทั้งไฟล์แล้วเท่านั้น`]),
    ...(open === undefined ? ['ก่อนบรรทัดปิดท้ายไม่มีบรรทัด "สรุป: ต้องแก้ N · จดไว้ N"'] : []),
    ...(open !== undefined && open !== found ? [`สรุปบอกต้องแก้ ${open} แต่มีบรรทัด "ต้องแก้ <เลข>:" ${found} บรรทัด`] : []),
    ...oddLines(report).map((n) => `บรรทัด ${n} อ่านเป็นข้อที่ต้องแก้ซึ่งไม่มีเลขได้: ${plain(report.split(/\r\n|[\n\r\u2028\u2029]/)[n - 1]).slice(0, 80)}`),
  ]
}

if (import.meta.url === pathToFileURL(realpathSync(process.argv[1] ?? '.')).href) {
  const file = process.argv[2] ?? ''
  const reviewer = /\.([a-z-]+)\.md$/.exec(basename(file))?.[1]
  const wrong = reviewer ? wrongIn(readFileSync(file, 'utf8'), reviewer) : ['ใส่ที่อยู่ไฟล์ผลตามที่ใบสั่งบอก ซึ่งลงท้ายด้วย .<ชื่อผู้รีวิว>.md']
  console.log(wrong.length ? wrong.join('\n') : 'make merge อ่านไฟล์นี้ได้')
  process.exitCode = wrong.length ? 1 : 0
}
