// Tests of the room on the disk before make verify and make test. See test/scenarios/gate.md.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { copyTools, repo } from './gate-repo.mjs'

test('gate/S64 little room on the disk is told before the tests, and too little stops them', (t) => {
  const r = repo(t)
  copyTools(r.root)
  r.write('.gitignore', '/.verify/\n/room.mjs\n')
  r.write('a_test.go', 'package a\n\nimport "testing"\n\nfunc TestA(t *testing.T) {}\n')
  r.git('update-ref', 'refs/remotes/origin/main', 'main')
  // Go has not made this one yet when the first command looks.
  const cache = join(r.root, '.verify', 'new', 'cache')
  r.write('.verify/a', '')
  // code, build: how many GB are free where each of them is, or nothing when that cannot be read.
  const run = (tool, code, build) => {
    r.write('room.mjs', `import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
fs.statfsSync = (path) => {
  const gb = path.includes('.verify') ? ${build} : ${code}
  if (gb === undefined || !fs.existsSync(path)) throw new Error('cannot be read')
  return { bavail: gb * 1e6, bfree: 1e9, blocks: 1e9, bsize: 1000 }
}
syncBuiltinESMExports()
`)
    const env = { ...process.env, GOCACHE: cache, PF_DEV_DATABASE_URL: 'postgres://nowhere', NODE_OPTIONS: `--import=${pathToFileURL(join(r.root, 'room.mjs'))}` }
    delete env.NODE_TEST_CONTEXT
    const { status, stdout, stderr } = spawnSync(process.execPath, [`tools/${tool}.mjs`], { cwd: r.root, encoding: 'utf8', env })
    return { ok: status === 0, text: stdout + stderr }
  }
  const told = (text) => text.split('\n').filter((l) => l.includes('GB'))
  // What each says once it has begun.
  for (const [tool, began] of [['test', 'เขตเวลาของการทดสอบ'], ['verify', 'แก้ ']]) {
    for (const [code, build, gb] of [[50, 5, '5.0'], [19.96, 50, '19.9'], [undefined, 12, '12.0']]) {
      const { text } = run(tool, code, build)
      assert.ok(text.includes(began), text)
      assert.deepEqual(told(text), [`เตือน: ดิสก์ของ ${code < build ? r.root : cache} เหลือที่ว่าง ${gb} GB ต่ำกว่า 20 GB · ดูที่เก็บผลสร้างของ Go ด้วย go env GOCACHE`])
    }
    for (const [code, build] of [[20, 20], [undefined, undefined]]) {
      const { text } = run(tool, code, build)
      assert.ok(text.includes(began) && !told(text).length, text)
    }
    for (const [code, build] of [[4.99, 50], [50, 0]]) {
      const { ok, text } = run(tool, code, build)
      assert.ok(!ok && !text.includes(began), text)
      assert.match(told(text).join('\n'), /^หยุดก่อนเริ่ม: .* เหลือที่ว่าง (4\.9|0\.0) GB ต่ำกว่า 5 GB ถ้าดิสก์เต็มระหว่างรัน ฐานข้อมูลจะหยุด .* go env GOCACHE$/)
    }
  }
})
