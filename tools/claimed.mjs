// Lint leaves out every file that says it is generated. So such a file has to come from a generator.
import { existsSync, readFileSync, statSync, utimesSync } from 'node:fs'
import { join } from 'node:path'
import { git, refuse } from './run.mjs'

export const saysGenerated = (root, f) => f.endsWith('.go') && existsSync(join(root, f)) && /^\/\/ Code generated\b/m.test(readFileSync(join(root, f), 'utf8'))

/** Generates, and refuses files that say they are generated but that no generator wrote. */
export async function generateAll(root, generate) {
  const claimed = git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '*.go', ':!spikes']).split('\0')
    .filter((f) => saysGenerated(root, f))
    .sort()
  // Generators write every file, also when nothing in it changes. An old date shows which ones they left alone.
  const old = new Date('2000-01-01')
  for (const f of claimed) utimesSync(join(root, f), old, old)
  let left
  try {
    await generate()
  } finally {
    left = claimed.filter((f) => statSync(join(root, f), { throwIfNoEntry: false })?.mtimeMs === old.getTime())
    for (const f of left) utimesSync(join(root, f), new Date(), new Date())
  }
  if (left.length) refuse(`ไฟล์เหล่านี้บอกว่าสร้างอัตโนมัติ แต่ไม่มีตัวสร้างใดเขียน ให้ลบไฟล์ หรือลบบรรทัด "Code generated":\n${left.join('\n')}`)
}
