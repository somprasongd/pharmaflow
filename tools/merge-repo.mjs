// What the tests of make merge share: work that is ready to be merged, and a GitHub on this disk.
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { does as gates, repo, tools } from './gate-repo.mjs'
import { merge } from './merge.mjs'
import { closing, reportOf, review, writeBrief } from './review.mjs'
import { verify } from './verify.mjs'

export const passed = 'อ่านแล้ว\n\nสรุป: ต้องแก้ 0 · จดไว้ 2\n'

/** A branch with one commit that no gate has seen, and what GitHub was asked to do. */
export function work(t, file = 'internal/modules/sale/sale.go') {
  const r = repo(t)
  const remote = folder(t)
  r.write('internal/modules/stock/stock.go', 'package stock\n')
  r.write('internal/server/server.go', 'package server\n\nimport _ "github.com/somprasongd/pharmaflow/internal/modules/sale"\n')
  r.commit('start')
  r.git('branch', '--force', 'main')
  r.git('init', '--quiet', '--bare', '--initial-branch=main', remote)
  r.git('remote', 'add', 'origin', remote)
  r.git('push', '--quiet', 'origin', 'main')
  r.git('fetch', '--quiet', 'origin')
  r.write(file, 'package sale\n')
  r.commit('sale')
  r.write('.verify/pr.md', 'Add sale\n\nWhat it does\n')
  return withGitHub(r, remote)
}

// Starting Git is slow on Windows, so the work that most tests start from is made once and copied.
let first
export async function ready(t) {
  if (!first) {
    const made = []
    first = work({ after: (f) => made.push(f) })
    process.on('exit', () => made.forEach((f) => f()))
    await first.verify()
    first.reviewed()
  }
  const root = folder(t)
  const remote = folder(t)
  // A report is newer than its brief.
  cpSync(first.root, root, { recursive: true, preserveTimestamps: true })
  cpSync(first.remote, remote, { recursive: true })
  const r = tools(root)
  r.git('remote', 'set-url', 'origin', remote)
  return withGitHub(r, remote)
}

function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), 'pf-merge-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function withGitHub(r, remote) {
  const onGitHub = (branch) => { const f = join(remote, 'refs/heads', branch); return existsSync(f) ? readFileSync(f, 'utf8').trim() : '' }
  const calls = []
  let pr
  const github = {
    list: () => JSON.stringify(pr ? [{ number: 7, url: 'https://github.test/7' }] : []),
    create: () => { pr = true; return '' },
    edit: () => '',
    view: () => '{"mergeable":"MERGEABLE"}',
    run: () => '[]',
    issue: () => { throw new Error('no such issue') },
    merge: (args) => {
      assert.equal(args.at(-1), onGitHub('work'))
      r.git('fetch', '--quiet', 'origin')
      const tree = r.git('merge-tree', '--write-tree', 'origin/main', args.at(-1)).trim()
      r.git('push', '--quiet', 'origin', `${r.git('commit-tree', tree, '-p', 'origin/main', '-p', args.at(-1), '-m', 'merge').trim()}:refs/heads/main`)
      return ''
    },
  }
  const { does, calls: ran } = gates()
  const lines = []
  return {
    ...r, remote, github, calls, ran, does, lines, onGitHub,
    verify: () => verify(r.root, { does, log: () => {} }),
    reviewed: (text = passed, who = review(r.root).reviewers) => { const now = review(r.root); writeBrief(r.root, now); for (const w of who) r.write(reportOf(now, w), `${text}${closing(w)}\n`) },
    merge: (options) => merge(r.root, { gh: (args) => { const what = args[0] === 'pr' ? args[1] : args[0]; calls.push(what); return github[what](args) }, does, log: (l) => lines.push(l), wait: 0, ...options }),
    sent: () => readFileSync(join(r.root, '.verify/pr.sent.md'), 'utf8'),
    // Another machine changes main. No file and no branch here is touched.
    onMain: (files) => {
      const other = tools(mkdtempSync(join(tmpdir(), 'pf-other-')))
      try {
        other.git('-c', 'core.autocrlf=false', 'clone', '--quiet', remote, '.')
        other.git('config', 'user.name', 'other')
        other.git('config', 'user.email', 'other@localhost')
        other.git('config', 'core.autocrlf', 'false')
        for (const [f, text] of Object.entries(files)) other.write(f, text)
        other.commit('other work')
        other.git('push', '--quiet', 'origin', 'main')
      } finally {
        rmSync(other.root, { recursive: true, force: true })
      }
    },
  }
}

/** Refused, and GitHub saw nothing. */
export async function stopped(w, why) {
  const before = w.onGitHub('main')
  await assert.rejects(w.merge(), why)
  assert.equal(w.onGitHub('work'), '')
  assert.equal(w.onGitHub('main'), before)
  assert.deepEqual(w.calls, [])
}
