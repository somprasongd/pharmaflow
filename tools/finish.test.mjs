// Tests of make finish. See test/scenarios/chores.md.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { finish } from './finish.mjs'
import { tools } from './gate-repo.mjs'
import { work } from './merge-repo.mjs'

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
  job.commit('job')
  job.git('push', '--quiet', 'origin', 'job')
  const merged = () => {
    const head = job.git('rev-parse', 'HEAD').trim()
    job.git('push', '--quiet', 'origin', `${job.git('commit-tree', `${head}^{tree}`, '-p', 'origin/main', '-p', head, '-m', 'merge').trim()}:refs/heads/main`)
  }
  const calls = []
  const lines = []
  const boxes = { 5: '- [x] done\n- [ ] ลองกับเครื่องจริง\n', 6: '- [x] done\n' }
  const gh = (args) => { calls.push(args); return JSON.stringify({ body: boxes[args[2]] ?? assert.fail('no such issue') }) }
  const state = () => [w, job, other].map((x) => existsSync(x.root)).concat(w.git('for-each-ref', 'refs/heads'))
  return { w, job, other, merged, calls, lines, state, run: (folder = job.root) => finish(folder, { gh, log: (l) => lines.push(l) }) }
}
const branches = (r) => r.git('for-each-ref', '--format=%(refname:short)', 'refs/heads').trim().split('\n')

test('chores/S15 the worktree and its local branch go, and nothing else', (t) => {
  const { w, job, other, merged, run, lines, calls } = jobs(t)
  merged()
  job.write('.verify/pr.md', 'Add job\n\nPart of #5\nCloses #6\n')
  other.write('docs/busy.md', 'busy\n')
  const main = w.git('rev-parse', 'main')
  mkdirSync(join(job.root, 'docs/deeper'))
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
  renameSync(w.remote, `${w.remote}-away`)
  stays(/ติดต่อ GitHub ไม่ได้/)
  renameSync(`${w.remote}-away`, w.remote)
  run()
  assert.equal(existsSync(job.root), false)
})
