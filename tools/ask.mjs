// make ask: what the owner has to allow, as make merge will ask it. It takes nothing in, sends nothing and merges nothing,
// whatever .verify/owner.md says (docs/design/11-ai-sdlc.md section 4). What must hold is in test/scenarios/merge.md.
import { pathToFileURL } from 'node:url'
import { isIn, ownerSaid } from './merge.mjs'
import { git, refuse, Refused, root as here } from './run.mjs'
import { changeSince, receiptFor } from './verify.mjs'

export function ask(root, main = 'origin/main') {
  let away = false
  try { git(root, ['fetch', '--quiet', 'origin', 'main']) } catch { away = true }
  const change = changeSince(root, main)
  if (!change.changed.length) refuse('ไม่มีไฟล์ใดต่างจาก main')
  const { weakened } = receiptFor(root, change) ?? refuse('โค้ดชุดนี้ยังไม่ผ่านด่านวันนี้ จึงยังไม่รู้รายการ ให้รัน make verify ก่อน')
  const { asked, missing } = ownerSaid(root, { ...change, weakened })
  const part = (title, items) => (items.length ? [title, ...items.map((i) => `- ${i}`)] : [])
  return [
    ...(asked.length ? [] : ['ไม่มีรายการที่อาจลดด่าน']),
    ...part('อาจลดด่าน ต้องถามเจ้าของก่อน make merge:', missing),
    ...part('อนุญาตแล้วใน .verify/owner.md:', asked.filter((q) => !missing.includes(q))),
    ...(away ? ['ติดต่อ GitHub ไม่ได้ ไม่รู้ว่า main ขยับหรือไม่ เทียบกับ main ที่มีในเครื่อง'] : []),
    ...(isIn(root, main, 'HEAD') ? [] : ['main ขยับแล้ว รายการอาจต่างหลังรวม main ให้รวมและผ่านด่านด้วย make ready แล้วรันคำสั่งนี้อีกครั้ง']),
  ].join('\n')
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    console.log(ask(here))
  } catch (e) {
    if (!(e instanceof Refused)) throw e
    console.error(e.message)
    process.exitCode = 1
  }
}
