// make finish: removes a worktree and its local branch, once main on GitHub has all of its work
// (docs/design/11-ai-sdlc.md section 2). It asks Git and never forces, and it changes nothing on GitHub.
// What must hold is in test/scenarios/chores.md.
import { readdirSync, readFileSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { github } from './ready.mjs'
import { boxesIn, issuesIn } from './review.mjs'
import { git, given, refuse, Refused, root as here } from './run.mjs'
import { treeOf } from './verify.mjs'

const main = 'origin/main'
// Installed, built, or written by the gate: only these go without a word. Anything else that Git hides may be the only one there is.
const again = ['**/node_modules', '.tools', '.verify', 'bin', 'web/dist', 'design-system/.build']
const quietly = (run) => { try { return run() } catch { return undefined } }
const isIn = (root, commit, branch) => quietly(() => git(root, ['merge-base', '--is-ancestor', commit, branch])) !== undefined

const worktrees = (root) => git(root, ['worktree', 'list', '--porcelain', '-z']).split('\0\0').filter(Boolean).map((w) => Object.fromEntries(w.split('\0').filter(Boolean).map((l) => [l.split(' ')[0], l.slice(l.indexOf(' ') + 1)])))

/** Other repositories in a folder, worktrees and bare ones too. Git removes a link and not what it leads to, so links are not followed. */
function repositories(folder, top = folder) {
  const all = readdirSync(folder, { withFileTypes: true })
  const has = (name) => all.some((f) => f.name === name)
  if (folder !== top && (has('.git') || ['HEAD', 'objects', 'refs'].every(has))) return [folder]
  return all.filter((f) => f.isDirectory() && f.name !== '.git').flatMap((f) => repositories(join(folder, f.name), top))
}

/** For what is only told: GitHub answers in this time, or nobody can tell. */
export const soon = { timeout: 15_000 }
/** The boxes of an issue on GitHub, or undefined when nobody can tell. */
export const boxesOf = (gh, issue) => quietly(() => boxesIn(JSON.parse(gh(['issue', 'view', issue, '--json', 'body'], soon)).body))

/** The boxes that are still open, from the issues that the text of the PR names. Has to be read before the folder goes. */
function open(folder, gh) {
  const pr = quietly(() => readFileSync(join(folder, '.verify/pr.md'), 'utf8')) ?? ''
  const issues = issuesIn(pr)
  if (!issues.length) return ['ไม่รู้ว่าเป็นงานของ issue ใด ให้ดูข้อ "เสร็จเมื่อ" เอง']
  return issues.flatMap((n) => {
    const boxes = boxesOf(gh, n)?.filter((b) => !b.done).map((b) => `- [ ] ${b.what}`)
    if (!boxes) return [`อ่าน issue #${n} ไม่ได้ ให้ดูข้อ "เสร็จเมื่อ" เอง`]
    return boxes.length ? [`#${n} ยังไม่ติ๊ก ${boxes.length} ข้อ ติ๊กเฉพาะที่ทำจริง:`, ...boxes] : [`#${n} ไม่มีข้อที่ยังไม่ติ๊ก`]
  })
}

/** folder: any path of the worktree to remove. root: of the repository that it has to belong to. */
export function finish(folder, { root = here, gh, log = console.log }) {
  const all = worktrees(root)
  const top = realpathSync(git(folder, ['rev-parse', '--show-toplevel']))
  const mine = all.findIndex((w) => quietly(() => realpathSync(w.worktree)) === top)
  if (mine < 0) refuse(`${top} ไม่ใช่ worktree ของ repo นี้`)
  if (mine === 0) refuse('นี่คือโฟลเดอร์หลัก ลบไม่ได้ ให้ระบุ worktree ด้วย DIR=<โฟลเดอร์>')
  const { branch: ref } = all[mine]
  const branch = ref?.replace(/^refs\/heads\//, '')
  if (!branch || branch === 'main') refuse('worktree นี้ไม่ได้อยู่บน branch ของงาน')
  const others = all.filter((_, i) => i !== mine)
  if (others.some((w) => w.branch === ref)) refuse(`มี worktree อื่นอยู่บน branch เดียวกัน: ${branch}`)
  const inside = repositories(top)
  if (inside.length) refuse(`มี worktree หรือ repo อื่นอยู่ข้างใน ให้ย้ายหรือจบงานนั้นก่อน:\n${inside.join('\n')}`)
  if (git(top, ['rev-parse', 'HEAD^{tree}']) !== treeOf(top)) refuse(`มีไฟล์ที่ยังไม่ commit ใน ${top}`)
  const hidden = git(top, ['ls-files', '--others', '--', '.', ...again.map((f) => `:(exclude,top,glob)${f}/**`)])
  if (hidden) refuse(`มีไฟล์ที่ Git ซ่อนไว้ และอาจสร้างใหม่ไม่ได้ ให้ย้ายหรือลบเองก่อน:\n${hidden.split('\n').slice(0, 10).join('\n')}${hidden.split('\n').length > 10 ? `\nและอีก ${hidden.split('\n').length - 10} ไฟล์` : ''}`)

  // What this machine remembers of main may be old.
  try { git(top, ['fetch', '--quiet', '--prune', 'origin']) } catch (e) { refuse(`ติดต่อ GitHub ไม่ได้ จึงไม่รู้ว่า merge แล้วหรือยัง:\n${e.stderr || e.message}`) }
  const head = git(top, ['rev-parse', 'HEAD'])
  if (!isIn(top, head, main)) refuse(`${branch} มี commit ที่ยังไม่อยู่ใน ${main}:\n${git(top, ['log', '--oneline', '-10', `${main}..HEAD`])}`)
  // A branch that nothing was done on yet is in main too.
  if (git(top, ['rev-list', '--first-parent', main]).split('\n').includes(head)) refuse(`${branch} ยังไม่มีงานของตัวเองที่ merge แล้ว`)

  const boxes = open(top, gh)
  const [{ worktree: home }] = all
  // Without --force Git looks once more itself.
  git(home, ['worktree', 'remove', top])
  log(`ลบ ${top} แล้ว\n${boxes.join('\n')}`)
  // Not git branch -d, which asks what the main folder is on or where the branch was sent, and not main on GitHub.
  // This removes the branch only while it is at the commit that was looked for above.
  const last = ['update-ref', '-d', ref, head]
  try { git(home, last) } catch (e) { throw new Error(`branch ${branch} ยังอยู่ในเครื่อง ลบด้วย git ${last.join(' ')}\n${e.stderr || e.message}`) }
  quietly(() => git(home, ['config', '--local', '--remove-section', `branch.${branch}`]))
  log(`ลบ branch ${branch} ในเครื่องแล้ว`)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    finish(given.DIR ? resolve(here, given.DIR) : here, { gh: github(here) })
  } catch (e) {
    console.error(e instanceof Refused ? `ยังไม่ลบอะไร\n${e.message}` : `ทำไม่สำเร็จ: ${e.stderr || e.message}`)
    process.exitCode = 1
  }
}
