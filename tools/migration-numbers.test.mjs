// Tests of the numbers of new migrations. See test/scenarios/gate.md.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { repo, verified } from './gate-repo.mjs'

const code = 'internal/platform/db/db.go'

test('gate/S47 a new migration needs a number above those of main as it is now', async (t) => {
  const r = repo(t)
  r.git('switch', '--quiet', 'main')
  r.write('db/migrations/00001_a.sql', 'x\n')
  r.write(code, 'package db\n\nvar a = goose.NewGoMigration(3, nil)\n')
  r.commit('released')
  r.git('switch', '--quiet', '--force-create', 'work')
  const refused = async (file, newest, how) => {
    const { ok, calls, text } = await verified(r)
    assert.equal(ok, false, how)
    assert.deepEqual(calls, ['publishable', 'sameAsRepo'], 'nothing slow ran')
    assert.match(text, new RegExp(`สูงกว่า ${newest} [^\\n]*\\n +${RegExp.escape(file)}\\n +ให้รวม main แล้วเปลี่ยนเป็นเลข ${newest + 1} ขึ้นไป`), how)
  }
  r.write('db/migrations/00004_b.sql', 'x\n')
  assert.equal((await verified(r)).ok, true)

  // Another job is merged first. This branch does not have it yet.
  r.commit('ours')
  r.git('switch', '--quiet', 'main')
  r.write('db/migrations/00004_other.sql', 'x\n')
  r.commit('theirs')
  r.git('switch', '--quiet', 'work')
  await refused('db/migrations/00004_b.sql', 4, 'the same number')
  r.git('merge', '--quiet', '--no-edit', 'main')
  await refused('db/migrations/00004_b.sql', 4, 'merged, and still the same number')

  r.git('mv', 'db/migrations/00004_b.sql', 'db/migrations/00002_b.sql')
  await refused('db/migrations/00002_b.sql', 4, 'a gap below')
  r.git('mv', 'db/migrations/00002_b.sql', 'db/migrations/00005_b.sql')
  assert.equal((await verified(r)).ok, true)

  r.write(code, 'package db\n\nvar a, b = goose.NewGoMigration(3, nil), goose.NewGoMigration(2, nil)\n')
  await refused(`${code} NewGoMigration(2`, 4, 'in Go')
  r.write(code, 'package db\n\nvar a, b = goose.NewGoMigration(3, nil), goose.NewGoMigration(6, nil)\n')
  assert.equal((await verified(r)).ok, true)
  // A change of a migration that is released is not a new one.
  r.write('db/migrations/00001_a.sql', 'y\n')
  assert.equal((await verified(r)).ok, true)
})
