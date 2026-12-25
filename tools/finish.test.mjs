// Tests of make finish. See test/scenarios/chores.md.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { finish } from './finish.mjs'
import { tools } from './gate-repo.mjs'
import { work } from './merge-repo.mjs'
import { root } from './run.mjs'

/** A main folder with two worktrees, and what GitHub does when a PR is merged there. */
function jobs(t) {
  const w = work(t)
  const around = realpathSync(mkdtempSync(join(tmpdir(), 'pf-finish-')))
  t.after(() => rmSync(around, { recursive: true, force: true }))
  w.git('switch', '--quiet', 'main')
  const [job, other] = ['job', 'other'].map((name) => {
    w.git('worktree', 'add', '--quiet', '--no-track', join(around, name), '-b', name, 'origin/main')
    return tools(join(around, name))
  })
  job.write('docs/job.md', 'job\n')
  for (const f of ['.gitignore', 'design-system/.gitignore']) job.write(f, readFileSync(join(root, f), 'utf8'))
  job.commit('job')
  job.git('push', '--quiet', 'origin', 'job')
  const merged = () => {
    const head = job.git('rev-parse', 'HEAD').trim()
    job.git('push', '--quiet', 'origin', `${job.git('commit-tree', `${head}^{tree}`, '-p', 'origin/main', '-p', head, '-m', 'merge').trim()}:refs/heads/main`)
  }
  const calls = []
  const lines = []
  const boxes = { 5: '- [x] done\n- [ ] ลองกับเครื่องจริง\n', 6: '- [x] done\n' }
  const gh = (args) => { calls.push(args); job.asked?.(); return JSON.stringify({ body: boxes[args[2]] ?? assert.fail('no such issue') }) }
  const state = () => [w, job, other].map((x) => existsSync(x.root)).concat(w.git('for-each-ref', 'refs/heads'))
  return { w, job, other, merged, calls, lines, state, run: (folder = job.root) => finish(folder, { root: w.root, gh, log: (l) => lines.push(l) }) }
}
const branches = (r) => r.git('for-each-ref', '--format=%(refname:short)', 'refs/heads').trim().split('\n')

test('chores/S15 the worktree and its local branch go, and nothing else', (t) => {
  const { w, job, other, merged, run, lines, calls } = jobs(t)
  merged()
  job.write('.verify/pr.md', 'Add job\n\nPart of #5\nCloses #6\n')
  other.write('docs/busy.md', 'busy\n')
  const main = w.git('rev-parse', 'main')
  mkdirSync(join(job.root, 'docs/deeper'))
  // What can be made again goes without a word.
  for (const file of ['node_modules/a/.env', 'web/node_modules/a/x', '.tools/x', 'bin/x', 'web/dist/assets/x', 'design-system/.build/x']) job.write(file, 'x\n')
  run(join(job.root, 'docs/deeper'))
  assert.equal(existsSync(job.root), false)
  assert.deepEqual(branches(w), ['main', 'other', 'work'])
  assert.ok(existsSync(join(other.root, 'docs/busy.md')))
  assert.equal(w.git('rev-parse', 'main'), main, 'the main folder is not touched')
  assert.doesNotMatch(w.git('worktree', 'list'), /\[job\]/)
  assert.notEqual(w.onGitHub('job'), '', 'the branch on GitHub is not ours to remove')
  assert.match(lines.join('\n'), /#5 ยังไม่ติ๊ก 1 ข้อ.*\n- \[ \] ลองกับเครื่องจริง\n#6 ไม่มีข้อที่ยังไม่ติ๊ก/)
  assert.ok(calls.every((c) => c.slice(0, 2).join(' ') === 'issue view'), 'it only reads')
})

test('chores/S15 a branch that was sent under its own name goes too', (t) => {
  const { w, job, merged, run } = jobs(t)
  job.git('branch', '--quiet', '--set-upstream-to=origin/job')
  merged()
  // GitHub removed the branch after the merge, and the main folder is behind and on the work of somebody else.
  w.git('--git-dir', w.remote, 'update-ref', '-d', 'refs/heads/job')
  w.git('switch', '--quiet', 'work')
  const [head, main] = [w.git('rev-parse', 'HEAD'), w.git('rev-parse', 'main')]
  run()
  assert.deepEqual(branches(w), ['main', 'other', 'work'])
  assert.deepEqual([w.git('rev-parse', 'HEAD'), w.git('rev-parse', 'main'), w.git('symbolic-ref', '--short', 'HEAD').trim()], [head, main, 'work'])
  assert.doesNotMatch(w.git('config', '--list', '--local'), /branch\.job\./)
})

test('chores/S15 a branch that cannot go is said, and so are the boxes', (t) => {
  const { w, job, merged, run, lines } = jobs(t)
  merged()
  job.write('.verify/pr.md', 'Add job\n\nCloses #5\n')
  const head = job.git('rev-parse', 'HEAD').trim()
  // As when another Git is busy with it.
  writeFileSync(join(w.root, '.git/refs/heads/job.lock'), '')
  assert.throws(() => run(), new RegExp(`git update-ref -d refs/heads/job ${head}`))
  assert.equal(existsSync(job.root), false)
  assert.ok(branches(w).includes('job'))
  assert.match(lines.join('\n'), /ลองกับเครื่องจริง/)
})

test('chores/S15 what is not known about the boxes is said', (t) => {
  const { job, merged, run, lines } = jobs(t)
  merged()
  job.write('.verify/pr.md', 'Add job\n\nCloses #7\n')
  run()
  assert.match(lines.join('\n'), /อ่าน issue #7 ไม่ได้/)
})

test('chores/S16 nothing goes while something would be lost, or when nobody can tell', (t) => {
  const { w, job, other, merged, run, state } = jobs(t)
  const stays = (why, folder) => {
    const before = state()
    assert.throws(() => run(folder), why)
    assert.deepEqual(state(), before)
  }
  stays(/ยังไม่อยู่ใน origin\/main[\s\S]*job/)
  merged()
  stays(/โฟลเดอร์หลัก/, w.root)
  stays(/ยังไม่มีงานของตัวเอง/, other.root)
  job.write('docs/later.md', 'x\n')
  stays(/ยังไม่ commit/)
  job.commit('one more')
  stays(/ยังไม่อยู่ใน origin\/main/)
  job.git('reset', '--quiet', '--hard', 'HEAD~1')
  // Git was told to say nothing about changes in this file.
  job.git('update-index', '--assume-unchanged', 'docs/job.md')
  job.write('docs/job.md', 'changed\n')
  stays(/ยังไม่ commit/)
  job.write('docs/job.md', 'job\n')
  job.git('switch', '--quiet', '--detach')
  stays(/ไม่ได้อยู่บน branch/)
  job.git('switch', '--quiet', 'job')
  // This machine alone hides it.
  writeFileSync(join(w.root, '.git/info/exclude'), 'secret.txt\n')
  job.write('secret.txt', 'x\n')
  stays(/secret\.txt/)
  job.remove('secret.txt')
  // The repository hides these, and nobody can make them again.
  for (const file of ['.env', 'web/.env', '.claude/worktrees/notes.txt', 'docs/bin/.env']) {
    job.write(file, 'x\n')
    stays(new RegExp(`สร้างใหม่ไม่ได้.*\n${file.replaceAll('.', '\\.')}$`))
    job.remove(file)
  }
  // Another worktree in a folder that the repository ignores.
  job.write('.verify/x', '')
  w.git('worktree', 'add', '--quiet', '--detach', join(job.root, '.verify/inside'), 'main')
  stays(/อยู่ข้างใน[\s\S]*inside/)
  w.git('worktree', 'remove', join(job.root, '.verify/inside'))
  // A repository of its own, in folders that would go without a word, and where Git sees it.
  for (const [at, ...how] of [['.verify/clone'], ['node_modules/a/clone'], ['.verify/copy.git', '--bare'], ['docs/clone']]) {
    w.git('clone', '--quiet', ...how, w.root, join(job.root, at))
    stays(new RegExp(`อยู่ข้างใน[\\s\\S]*${at.split('/').at(-1)}$`))
    rmSync(join(job.root, at), { recursive: true })
  }
  w.git('worktree', 'add', '--quiet', '--force', join(w.root, '.verify/twice'), 'job')
  stays(/branch เดียวกัน/)
  w.git('worktree', 'remove', join(w.root, '.verify/twice'))
  const theirs = jobs(t)
  theirs.merged()
  stays(/ไม่ใช่ worktree ของ repo นี้/, theirs.job.root)
  assert.ok(existsSync(theirs.job.root))
  // Written while the tool was looking.
  job.write('.verify/pr.md', 'Add job\n\nCloses #5\n')
  job.asked = () => job.write('docs/late.md', 'x\n')
  stays(/late|untracked/)
  job.asked = undefined
  job.remove('docs/late.md')
  renameSync(w.remote, `${w.remote}-away`)
  stays(/ติดต่อ GitHub ไม่ได้/)
  renameSync(`${w.remote}-away`, w.remote)
  run()
  assert.equal(existsSync(job.root), false)
})
