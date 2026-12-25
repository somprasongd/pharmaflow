// make finish: removes a worktree and its local branch, once main on GitHub has all of its work
// (docs/design/11-ai-sdlc.md section 2). It asks Git and never forces, and it changes nothing on GitHub.
// What must hold is in test/scenarios/chores.md.
import { readFileSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { github } from './ready.mjs'
import { git, refuse, Refused, root as here } from './run.mjs'
import { treeOf } from './verify.mjs'

const main = 'origin/main'
const quietly = (run) => { try { return run() } catch { return undefined } }
const isIn = (root, commit, branch) => quietly(() => git(root, ['merge-base', '--is-ancestor', commit, branch])) !== undefined

const worktrees = (root) => git(root, ['worktree', 'list', '--porcelain', '-z']).split('\0\0').filter(Boolean).map((w) => Object.fromEntries(w.split('\0').filter(Boolean).map((l) => [l.split(' ')[0], l.slice(l.indexOf(' ') + 1)])))

/** The boxes that are still open, from the issues that the text of the PR names. Has to be read before the folder goes. */
function open(folder, gh) {
  const pr = quietly(() => readFileSync(join(folder, '.verify/pr.md'), 'utf8')) ?? ''
  const issues = [...new Set([...pr.matchAll(/\b(?:Closes|Part of) #(\d+)/gi)].map((m) => m[1]))]
  if (!issues.length) return ['ไม่รู้ว่าเป็นงานของ issue ใด ให้ดูข้อ "เสร็จเมื่อ" เอง']
  return issues.flatMap((n) => {
    const body = quietly(() => JSON.parse(gh(['issue', 'view', n, '--json', 'body'])).body)
    if (body === undefined) return [`อ่าน issue #${n} ไม่ได้ ให้ดูข้อ "เสร็จเมื่อ" เอง`]
    const boxes = body.split(/\r?\n/).filter((l) => /^\s*[-*] \[ \]/.test(l))
    return boxes.length ? [`#${n} ยังไม่ติ๊ก ${boxes.length} ข้อ ติ๊กเฉพาะที่ทำจริง:`, ...boxes] : [`#${n} ไม่มีข้อที่ยังไม่ติ๊ก`]
  })
}

/** folder: any path of the worktree to remove. */
export function finish(folder, { gh, log = console.log }) {
  const all = worktrees(folder)
  const top = realpathSync(git(folder, ['rev-parse', '--show-toplevel']))
  const mine = all.findIndex((w) => quietly(() => realpathSync(w.worktree)) === top)
  if (mine < 0) refuse(`${top} ไม่ใช่ worktree ของ repo นี้`)
  if (mine === 0) refuse('นี่คือโฟลเดอร์หลัก ลบไม่ได้ ให้ระบุ worktree ด้วย DIR=<โฟลเดอร์>')
  const { branch: ref } = all[mine]
  const branch = ref?.replace(/^refs\/heads\//, '')
  if (!branch || branch === 'main') refuse('worktree นี้ไม่ได้อยู่บน branch ของงาน')
  if (git(top, ['rev-parse', 'HEAD^{tree}']) !== treeOf(top)) refuse(`มีไฟล์ที่ยังไม่ commit ใน ${top}`)

  // What this machine remembers of main may be old.
  try { git(top, ['fetch', '--quiet', '--prune', 'origin']) } catch (e) { refuse(`ติดต่อ GitHub ไม่ได้ จึงไม่รู้ว่า merge แล้วหรือยัง:\n${e.stderr || e.message}`) }
  const head = git(top, ['rev-parse', 'HEAD'])
  if (!isIn(top, head, main)) refuse(`${branch} มี commit ที่ยังไม่อยู่ใน ${main}:\n${git(top, ['log', '--oneline', '-10', `${main}..HEAD`])}`)
  // A branch that nothing was done on yet is in main too.
  if (git(top, ['rev-list', '--first-parent', main]).split('\n').includes(head)) refuse(`${branch} ยังไม่มีงานของตัวเองที่ merge แล้ว`)

  const boxes = open(top, gh)
  const [{ worktree: home }] = all
  // Without --force and with -d, Git looks once more itself. It is told to compare with main on GitHub, because
  // the main folder may be behind.
  git(home, ['worktree', 'remove', top])
  git(home, ['-c', `branch.${branch}.remote=origin`, '-c', `branch.${branch}.merge=refs/heads/main`, 'branch', '--quiet', '-d', branch])
  log(`ลบ ${top} และ branch ${branch} ในเครื่องแล้ว\n${boxes.join('\n')}`)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    finish(process.env.DIR ? resolve(here, process.env.DIR) : here, { gh: github(here) })
  } catch (e) {
    console.error(e instanceof Refused ? `ยังไม่ลบอะไร\n${e.message}` : `ทำไม่สำเร็จ: ${e.stderr || e.message}`)
    process.exitCode = 1
  }
}
