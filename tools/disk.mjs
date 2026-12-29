// Looks at the room on the disk before make verify and make test begin: a disk that fills up halfway stops the database
// of every worktree. Removes nothing. What must hold is in test/scenarios/gate.md.
import { execFileSync } from 'node:child_process'
import { existsSync, statfsSync } from 'node:fs'
import { dirname } from 'node:path'

const [warn, stop] = [20, 5]

/** Says when there is little room where the code or the build cache of Go is. Returns whether the tests can begin. */
export function enoughRoom(root, log = console.log) {
  const free = [() => root, () => execFileSync('go', ['env', 'GOCACHE'], { cwd: root, encoding: 'utf8' }).trim()].flatMap((where) => {
    try {
      const path = where()
      // Go makes its folder when it first needs it.
      let there = path
      while (!existsSync(there) && dirname(there) !== there) there = dirname(there)
      const { bavail, blocks, bsize } = statfsSync(there)
      return blocks ? [{ path, gb: (bavail * bsize) / 1e9 }] : []
    } catch { return [] } // Unknown room is no reason to stop.
  })
  const [least] = free.sort((a, b) => a.gb - b.gb)
  if (!least || least.gb >= warn) return true
  const room = `ดิสก์ของ ${least.path} เหลือที่ว่าง ${(Math.floor(least.gb * 10) / 10).toFixed(1)} GB`
  const look = 'ดูที่เก็บผลสร้างของ Go ด้วย go env GOCACHE'
  if (least.gb >= stop) log(`เตือน: ${room} ต่ำกว่า ${warn} GB · ${look}`)
  else log(`หยุดก่อนเริ่ม: ${room} ต่ำกว่า ${stop} GB ถ้าดิสก์เต็มระหว่างรัน ฐานข้อมูลจะหยุด ให้เพิ่มที่ว่างแล้วรันใหม่ · ${look}`)
  return least.gb >= stop
}
