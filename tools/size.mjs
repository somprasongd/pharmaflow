// node tools/size.mjs: how many lines this job adds so far, also those that are not committed yet. It changes nothing.
// Whoever writes runs it while there is still time to stop (docs/design/11-ai-sdlc.md section 2, test/scenarios/chores.md).
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isGenerated } from './impact.mjs'
import { git, root as here } from './run.mjs'

// Lines that nobody wrote. The folder of generated Go code also holds the query and the settings it is made from.
const isMade = (f) => (isGenerated(f) && !/\/(queries\.sql|oapi-codegen\.yaml)$/.test(f)) || /(^|\/)(go\.sum|package-lock\.json)$/.test(f)
const quietly = (run) => { try { return run() } catch { return undefined } }

/** How many lines there are more than in before, a version, without the files that tools write. Undefined when nobody can count. */
export const addedSince = (root, before, ...to) => quietly(() => git(root, ['diff', '--numstat', '--no-renames', '-z', before, ...to]))
  ?.split('\0').filter(Boolean).map((l) => l.split('\t')).filter(([, , f]) => !isMade(f)).reduce((sum, [n]) => sum + (Number(n) || 0), 0)

/** What to tell somebody who still writes. New files are read here, as git does not compare those before they are added. */
export function sizeSoFar(root, main = 'origin/main') {
  const lines = quietly(() => {
    // While main is being merged in, what it brings is not of this job.
    const taken = quietly(() => git(root, ['rev-parse', '--verify', '--quiet', 'MERGE_HEAD']).trim()) ?? 'HEAD'
    const known = addedSince(root, git(root, ['merge-base', main, taken]).trim())
    // As git does: a picture has no lines, and a link is not what it leads to.
    const fresh = git(root, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0')
      .filter((f) => f && !isMade(f) && lstatSync(join(root, f)).isFile()).map((f) => readFileSync(join(root, f), 'utf8')).filter((text) => !text.includes('\0'))
    return known === undefined ? undefined : fresh.reduce((sum, text) => sum + text.split('\n').length - (text.endsWith('\n') || !text ? 1 : 0), known)
  })
  if (lines === undefined) return `นับไม่ได้ ดูว่ามี ${main} หรือไม่`
  const what = lines > 800 ? ' · เกิน 800 แล้ว ให้หยุดและแบ่งงานตามเอกสาร 11 ข้อ 2'
    : lines >= 600 ? ' · ใกล้เต็ม ให้จบตรงส่วนที่ใช้ได้ ที่เหลือเผื่อแก้ตามรีวิว' : ''
  return `เพิ่ม ${lines.toLocaleString('en')} บรรทัด รวมที่ยังไม่ commit ไม่นับไฟล์ที่สร้างอัตโนมัติ${what}`
}

if (import.meta.url === pathToFileURL(realpathSync(process.argv[1] ?? '.')).href) console.log(sizeSoFar(here))
