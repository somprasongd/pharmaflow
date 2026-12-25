// Tests of when an earlier result must not be used. See test/scenarios/gate.md.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { always, isGo, repo, shop, verified } from './gate-repo.mjs'
import { root } from './run.mjs'
import { checks, everyStepReads, memory, reads } from './steps.mjs'
import { pass } from './verify.mjs'
import { anything, readsOfTests, realVitest, vitestRun, webTests } from './web-tests.mjs'

const quiet = () => {}

test('gate/S14 a result is not used when something the step reads changed', async (t) => {
  const r = shop(t)
  await verified(r)
  r.write('internal/a.go', 'package a\n\nconst A = 1\n')
  assert.deepEqual((await verified(r)).calls, [...always, 'generate', 'scenarios', 'lint', 'goTests', 'vulnerabilities', 'build'])
  for (const file of ['compose.yaml', 'something/new.txt', 'tools/steps.mjs']) {
    r.write(file, 'changed\n')
    assert.deepEqual((await verified(r)).calls, [...always, 'generate', 'scenarios', 'lint', 'goTests', 'all web tests: sale.test.tsx stock.test.tsx', 'vulnerabilities', 'build'], file)
  }
})

test('gate/S14 the name of a result', (t) => {
  const r = shop(t)
  const { tree } = r.change()
  const today = memory(r.root, tree, '2026-01-01')
  const key = today.key('lint', isGo)
  today.keep(key, true)
  assert.equal(memory(r.root, tree, '2026-01-01').passed(key), true)
  assert.notEqual(today.key('test', isGo), key)
  assert.notEqual(today.key('lint', isGo, 'other base'), key)
  const url = process.env.PF_DATABASE_URL
  process.env.PF_DATABASE_URL = 'postgres://other'
  assert.notEqual(memory(r.root, tree, '2026-01-01').key('lint', isGo), key, 'another database')
  if (url === undefined) delete process.env.PF_DATABASE_URL
  else process.env.PF_DATABASE_URL = url
  const tomorrow = memory(r.root, tree, '2026-01-02')
  assert.notEqual(tomorrow.key('lint', isGo), key)
  assert.deepEqual(readdirSync(join(r.root, '.verify', 'steps')), [], 'yesterday is gone')
})

test('gate/S14 which files a step reads', (t) => {
  for (const f of ['compose.yaml', 'Makefile', '.gitattributes', 'new/thing.txt', 'tools/run.mjs', 'tools/pinned.mjs', 'tools/verify.mjs', 'tools/web-tests.mjs', 'tools/impact.mjs']) assert.ok(everyStepReads(f), f)
  for (const f of ['docs/a.md', 'README.md', 'spikes/x/a.go', 'internal/a.go', 'web/src/a.ts', 'tools/guard.mjs', 'DESIGN.md']) assert.ok(!everyStepReads(f), f)
  for (const f of ['go.sum', 'db/migrations/1.sql', 'internal/modules/a/internal/adb/queries.sql', 'web/embed.go', 'test/cases/price.json', 'api/openapi.yaml']) assert.ok(reads.go(f), f)
  for (const f of ['api/openapi.yaml', 'sqlc.yaml', 'web/src/api/ops.ts', 'tools/gen.mjs', 'THIRD-PARTY-NOTICES.md', 'package-lock.json']) assert.ok(reads.generated(f), f)
  const r = repo(t)
  for (const f of ['tools/a.test.mjs', 'tools/b.test.mjs', 'tools/a.mjs']) r.write(f, '')
  const [a] = checks(r.root).filter((c) => c.name === 'tools/a.test.mjs')
  assert.deepEqual(['tools/a.test.mjs', 'tools/a.mjs', '.gitleaks.toml', 'tools/b.test.mjs'].map(a.reads), [true, true, true, false])

  const lint = checks(root).find((c) => c.name === 'tools/gate-lint.test.mjs')
  assert.deepEqual(['.golangci.yml', 'go.mod', 'tools/testdata/sql/sql.go', 'internal/a.go'].map(lint.reads), [true, true, true, false])

  const stop = checks(root).find((c) => c.name === 'tools/shortcuts.test.mjs')
  assert.deepEqual(['.claude/settings.json', 'tools/shortcuts.mjs', '.claude/skills/x/SKILL.md'].map(stop.reads), [true, true, false])

  const files = { 'web/src/a.test.ts': "import './a'", 'web/src/a.ts': '', 'web/src/b.ts': '', 'web/src/c.test.ts': "import './c'", 'web/src/c.ts': "import.meta.glob('./*.ts')", 'web/src/a.css': '', 'web/vite.config.ts': '' }
  for (const [f, text] of Object.entries(files)) r.write(f, `${text}\n`)
  const tests = readsOfTests(r.root, Object.keys(files))
  const of = (test) => Object.keys(files).filter(tests.get(test))
  assert.deepEqual(of('web/src/a.test.ts'), ['web/src/a.test.ts', 'web/src/a.ts', 'web/src/a.css', 'web/vite.config.ts'])
  assert.deepEqual(of('web/src/c.test.ts'), Object.keys(files), 'the paths do not show what it reads')
  for (const text of ["import './b.js'", 'import(`./b.ts`)', "import fs from 'fs'", "import { b, // the shop's own\n} from './b'", "vi.mock('./b')", "new URL('./b.ts', import.meta.url)"]) {
    r.write('web/src/a.ts', text)
    assert.ok(readsOfTests(r.root, Object.keys(files)).get('web/src/a.test.ts')('web/src/b.ts'), text)
  }
  r.write('web/src/a.ts', '')
  r.write('web/vite.config.ts', "test: { setupFiles: ['./src/b.ts'] }")
  assert.ok(readsOfTests(r.root, Object.keys(files)).get('web/src/a.test.ts')('web/src/b.ts'), 'set up for every test')
})

test('gate/S14 results are not kept when the code moves or the web tests end in an error', async (t) => {
  const r = shop(t)
  const change = r.change()
  const remember = memory(r.root, change.tree)
  const moved = await pass(r.root, change, [[{ name: 'edit', key: 'k', run: async (parts) => { parts.push({ key: 'part', ok: true }); r.write('internal/a.go', 'package b\n') } }]], {}, quiet, remember)
  assert.deepEqual([moved.ok, remember.passed('k'), remember.passed('part')], [false, false, false])
  const parts = []
  await assert.rejects(webTests(r.root, remember, undefined, parts, async (_, tests) => ({ errors: 1, results: new Map(tests.map((f) => [f, true])) })))
  assert.deepEqual(parts, [])
  await assert.rejects(webTests(r.root, remember, undefined, parts, async (_, tests) => ({ errors: 0, results: new Map(tests.map((f) => [f, false])) })), /ไม่มีการทดสอบในไฟล์/)
  assert.ok(parts.every((p) => !p.ok))
  await assert.rejects(webTests(r.root, remember, undefined, parts, async () => ({ errors: 0, results: new Map() })), /ไม่ได้รัน/)
})

test('gate/S14 results are not kept when a file changed and changed back', async (t) => {
  const r = shop(t)
  const change = r.change()
  const remember = memory(r.root, change.tree)
  const gate = (key, run, writes) => pass(r.root, change, [[{ name: key, key, writes, run }]], {}, quiet, remember)
  const there = async () => {
    const text = readFileSync(join(r.root, 'internal/a.go'), 'utf8')
    r.write('internal/a.go', 'package good\n')
    await new Promise((resolve) => setTimeout(resolve, 20))
    r.write('internal/a.go', text)
  }
  assert.equal((await gate('and back', there)).ok, false)
  assert.equal(remember.passed('and back'), false)
  assert.equal((await gate('writes it itself', there, (f) => f === 'internal/a.go')).ok, true)
})

test('gate/S14 Vitest reports errors outside the tests', async (t) => {
  const r = repo(t)
  symlinkSync(join(root, 'node_modules'), join(r.root, 'node_modules'), 'junction')
  const head = "import { expect, test } from 'vitest'\n"
  r.write('web/a.test.ts', `${head}test('a', () => { expect(1).toBe(2) })\n`)
  r.write('web/b.test.ts', `${head}test('b', () => { expect(1).toBe(1) })\n`)
  const tests = ['web/a.test.ts', 'web/b.test.ts']
  const first = await realVitest(r.root, tests)
  assert.deepEqual([first.errors, [...first.results].sort()], [0, [['web/a.test.ts', false], ['web/b.test.ts', true]]])
  assert.ok(first.failure)
  r.write('web/b.test.ts', `${head}test('b', async () => { Promise.reject(new Error('late')); await new Promise((r) => setTimeout(r, 50)) })\n`)
  assert.equal((await realVitest(r.root, tests)).errors, 1)
  r.write('web/a.test.ts', 'export {}\n')
  r.write('web/b.test.ts', `${head}test('b', () => {})\n`)
  const empty = await realVitest(r.root, tests)
  assert.deepEqual([...empty.results].sort(), [['web/a.test.ts', false], ['web/b.test.ts', true]], 'a file without tests did not pass')
})

const checksA = "import { expect, test } from 'vitest'\nimport { a } from './a'\ntest('a', () => { expect(a).toBe(1) })\n"

// Runs make verify with the web tests as they are, and other gates that do nothing. The files are on main.
function vitestRepo(t, files) {
  const r = repo(t)
  symlinkSync(join(root, 'node_modules'), join(r.root, 'node_modules'), 'junction')
  r.write('.gitignore', '/.verify/\nnode_modules\n')
  for (const [f, text] of Object.entries(files)) r.write(f, text)
  r.commit('files')
  r.git('branch', '--force', 'main')
  const web = async (at = r.root) => {
    const { receipt, text } = await verified({ root: at }, {}, {}, { webTests })
    return { ok: Boolean(receipt), text: text.slice(text.indexOf('การทดสอบเว็บ')) }
  }
  return { ...r, web }
}

test('gate/S24 a web test that did not run does not count as passed', async (t) => {
  const r = vitestRepo(t, { 'web/src/a.test.ts': checksA, 'web/src/a.ts': 'export const a = 1\n', 'web/src/c.test.ts': checksA.replace('./a', './c'), 'web/src/c.ts': 'export const a = 1\n' })
  const link = `${r.root}-link`
  symlinkSync(r.root, link, 'junction')
  t.after(() => rmSync(link))
  for (const at of [r.root, link]) {
    r.write('docs/a.md', `${at}\n`)
    const none = await r.web(at)
    assert.ok(none.ok, none.text)
    assert.match(none.text, /รัน 0 ไฟล์/, 'no test has to do with the change')
    r.write('web/src/a.ts', 'export const a = 2\n')
    const failed = await r.web(at)
    assert.equal(failed.ok, false)
    assert.match(failed.text, /FAIL +src\/a\.test\.ts/, at)
    r.write('web/src/a.ts', `export const a = 1\n// good again in ${at}\n`)
    assert.match((await r.web(at)).text, /รัน 1 ไฟล์/, at)
    r.write('web/src/a.ts', 'export const a = 1\n')
  }

  const missing = /Vitest ไม่ได้รัน web\/src\/a\.test\.ts$/m
  r.write('web/vitest.config.mjs', "export default { test: { exclude: ['**/a.test.ts'] } }\n")
  const left = await r.web()
  assert.ok(!left.ok && missing.test(left.text), left.text)
  r.write('web/src/c.ts', 'export const a = 2\n')
  const both = await r.web()
  assert.ok(!both.ok && /FAIL +src\/c\.test\.ts/.test(both.text) && missing.test(both.text), both.text)
})

const settings = `import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': \`\${import.meta.dirname}/src\` } },
  // Why this is here.
  test: { css: true },
})
`

test('gate/S25 a web test that may read files in another way than by plain imports runs every time', async (t) => {
  const r = repo(t)
  const start = {
    'web/package.json': JSON.stringify({ dependencies: { 'react-dom': '19.3.1', react: '^19.3.1', '@pharmaflow/design-system': '*', '@pharmaflow/rules': '1.0.0' }, devDependencies: { vite: '8.4.5' } }),
    'package-lock.json': JSON.stringify({ packages: {
      'node_modules/react-dom': { version: '19.3.1', resolved: 'https://registry.npmjs.org/react-dom/-/react-dom-19.3.1.tgz' },
      'web/node_modules/react': { version: '19.3.1', resolved: 'https://registry.npmjs.org/react/-/react-19.3.1.tgz' },
      'node_modules/vite': { version: '8.4.5', resolved: 'https://registry.npmjs.org/vite/-/vite-8.4.5.tgz' },
      'node_modules/@pharmaflow/design-system': { resolved: 'design-system', link: true },
      'node_modules/@pharmaflow/rules': { resolved: 'packages/rules', link: true },
    } }),
    'web/src/plain.test.tsx': "import { expect, test, vi } from 'vitest'\nimport { renderToStaticMarkup } from 'react-dom/server'\nimport type { A } from './types'\nimport { b } from '@/b'\nexport * from './folder'\nvi.fn(Array.from('x'))\n",
    'web/vite.config.ts': settings,
    'web/src/types.ts': '', 'web/src/b.ts': "import 'react'\n", 'web/src/folder/index.tsx': '', 'web/src/other.ts': '',
  }
  // What the test, or a file that it imports, holds.
  const open = {
    cwd: "import { readFileSync } from 'node:fs'\nreadFileSync('../api/openapi.yaml')",
    fs: "import fs from 'fs'",
    builtin: "process.getBuiltinModule('fs')",
    require: "require('fs')",
    glob: "import.meta.glob('../../api/*.yaml')",
    worker: "new Worker(new URL('./other.ts', import.meta.url))",
    dynamic: "const load = (f) => import(f)",
    template: 'await import(`./other`)',
    build: "import { build } from 'vite'\nawait build({ logLevel: 'silent' })",
    unknown: "import { glob } from 'some-reader'",
    workspace: "import '@pharmaflow/design-system/tokens.css'",
    pinned: "import '@pharmaflow/rules'",
    sheet: "import './a.css'",
    raw: "import text from './other.ts?raw'",
    json: "import data from './data.json'",
    outside: "import rules from '../../packages/rules/a'",
    lost: "import './nothing'",
    two: "import './twice'",
    comment: "import x from /* why */ './other'",
    comments: "import { x } // the first one.\nfrom /* why */ './other'",
    script: "import './script.js'",
    mock: "import { vi } from 'vitest'\nvi.mock('./other')",
    actual: "import { vi } from 'vitest'\nawait vi.importActual('./other')",
    window: "window.happyDOM.settings.fetch.virtualServers = [{ url: 'http://a', directory: '..' }]",
    saved: "import { expect } from 'vitest'\nexpect('').toMatchFileSnapshot('../../docs/a.md')",
    environment: '// @vitest-environment ./other.ts',
    options: '// @vitest-environment-options { "url": "http://a" }',
    jsx: '/** @jsxImportSource ./other */',
  }
  for (const [f, text] of Object.entries({ ...start, 'web/src/a.css': '', 'web/src/data.json': '{}', 'web/src/twice.ts': '', 'web/src/twice.js': '', 'web/src/script.js': '', 'packages/rules/a.ts': '' })) r.write(f, `${text}\n`)
  for (const [name, text] of Object.entries(open)) {
    r.write(`web/src/${name}.test.ts`, name === 'glob' ? `import './deep/${name}'\n` : `${text}\n`)
    if (name === 'glob') r.write(`web/src/deep/${name}.ts`, `${text}\n`)
  }
  // Any account may link a folder on Windows, but not a file. Git may list what is behind the link, so nothing else is there.
  r.write('docs/linked/b.ts', '')
  symlinkSync(join(r.root, 'docs/linked'), join(r.root, 'web/src/linked'), 'junction')
  r.write('web/src/link.test.ts', "import './linked/b'\n")
  assert.equal(readsOfTests(r.root, ['web/src/link.test.ts', 'web/src/linked/b.ts']).get('web/src/link.test.ts'), anything)
  r.write('docs/a.md', 'a\n')
  r.commit('files')
  r.git('branch', '--force', 'main')
  const opened = [...Object.keys(open), 'link'].map((n) => `${n}.test.ts`).sort()
  const ran = async () => {
    const { ok, calls } = await verified(r)
    assert.equal(ok, true)
    return calls.filter((c) => c.includes('web tests')).flatMap((c) => c.split(': ')[1].split(' ')).sort()
  }
  for (const file of ['docs/a.md', 'DESIGN.md', 'drug-content/a.yaml', 'internal/a.go', 'deploy/a.txt', 'api/openapi.yaml']) {
    r.write(file, 'changed\n')
    assert.deepEqual(await ran(), opened, file)
    assert.deepEqual(await ran(), opened, `${file}, with nothing changed since`)
  }
  r.write('web/src/other.ts', 'changed\n')
  assert.deepEqual(await ran(), [...opened, 'plain.test.tsx'].sort(), 'every test after a change in the web')
  r.write('web/src/other.ts', 'changed again\n')
  assert.deepEqual(await ran(), opened, 'the others have a result, and do not read the change')
  for (const file of ['web/src/types.ts', 'web/src/b.ts', 'web/src/folder/index.tsx', 'web/index.html']) {
    r.write(file, 'changed\n')
    assert.deepEqual(await ran(), [...opened, 'plain.test.tsx'].sort(), file)
    assert.deepEqual(await ran(), opened, `${file}, with nothing changed since`)
  }
  assert.equal((await verified(r, { 'web/src/cwd.test.ts': true })).ok, false)
  r.write('web/vite.config.ts', "export default { test: { environment: './src/other.ts' } }\n")
  assert.ok((await ran()).includes('plain.test.tsx'))
  assert.ok((await ran()).includes('plain.test.tsx'), 'the settings may read anything')
})

test('gate/S25 settings that may lead outside the web make every web test run every time', async (t) => {
  const r = vitestRepo(t, {
    'web/package.json': JSON.stringify({ dependencies: { react: '19.3.1' } }),
    'package-lock.json': JSON.stringify({ packages: { 'node_modules/react': { resolved: 'https://registry.npmjs.org/react/-/react-19.3.1.tgz' } } }),
    'web/src/library.test.ts': checksA.replace('./a', 'react'),
    'web/src/ours.test.ts': checksA.replace('./a', '@/a'),
    'web/src/a.ts': 'export const a = 1\n',
    'web/a.ts': 'export const a = 1\n',
    'api/a.ts': 'export const a = 1\n',
  })
  const alias = {
    library: "{ react: `${import.meta.dirname}/../api/a.ts`, '@': `${import.meta.dirname}/src` }",
    ours: "{ react: `${import.meta.dirname}/a.ts`, '@': join(import.meta.dirname, '..', 'api') }",
  }
  for (const [name, to] of Object.entries(alias)) {
    r.write('web/vitest.config.mjs', `import { join } from 'node:path'\nexport default { resolve: { alias: ${to} } }\n`)
    r.write('api/a.ts', 'export const a = 1\n')
    r.commit(name)
    r.git('branch', '--force', 'main')
    r.write('docs/a.md', `${name}\n`)
    const good = await r.web()
    assert.ok(good.ok, good.text)
    r.write('api/a.ts', 'export const a = 2\n')
    const { ok, text } = await r.web()
    assert.ok(!ok && text.includes(`src/${name}.test.ts`) && /FAIL/.test(text), `${name}: ${text}`)
  }

  const files = ['web/vite.config.ts', 'web/src/ours.test.ts', 'web/src/a.ts']
  const open = (text) => { r.write(files[0], text); return readsOfTests(r.root, files).get(files[1]) === anything }
  assert.equal(open(settings), false)
  assert.equal(open(settings.replaceAll('\n', '\r\n')), false)
  const line = "resolve: { alias: { '@': `${import.meta.dirname}/src` } },"
  for (const other of ["resolve: { alias: { '@': dirname(import.meta.dirname) } },", "resolve: { alias: { '@': '\\x2e\\x2e/api' } },", "resolve: { alias: { '@': '/api' } },", 'resolve: { tsconfigPaths: true },', `${line} define: { a: read('a') },`, `// why\u2028${line}`]) assert.ok(open(settings.replace(line, () => other)), other)
  r.write(files[0], settings)
  const type = (file, text) => { r.write(file, text); return readsOfTests(r.root, [...files, file]).get(files[1]) === anything }
  assert.equal(type('web/tsconfig.json', '{ "include": ["src"] }'), false)
  for (const [file, text] of [['web/tsconfig.json', '{ "references": [{ "path": "./other" }] }'], ['web/tsconfig.json', '{ "compilerOptions": { "jsxImport\\u0053ource": "@/jsx" } }'], ['tsconfig.json', '{ "extends": "./api/a.json" }'], ['web/src/deep/tsconfig.app.json', '{}'], ['web/src/package.json', '{}']]) assert.ok(type(file, text), `${file} ${text}`)
})

// Each case: what the test holds, the files that decide what it reads, and the one that then changes.
const good = 'export const a = 1\n'
const element = "import { expect, test } from 'vitest'\ntest('a', () => { expect(<b />).toBe(1) })\n"
const runtime = 'export const jsx = () => 1\nexport const jsxs = jsx\nexport const jsxDEV = jsx\nexport const Fragment = 1\n'
const tags = { 'web/src/jsx/jsx-runtime.ts': runtime, 'web/src/jsx/jsx-dev-runtime.ts': "export * from './jsx-runtime'\n", 'web/vite.config.ts': settings }
const source = '{ "compilerOptions": { "jsx": "react-jsx", "jsxImportSource": "@/jsx" } }\n'
const elsewhere = {
  'package.json in a folder of the web': [checksA.replace('./a', './x'), { 'web/src/x/package.json': '{ "main": "./real.ts" }\n', 'web/src/x/index.ts': good, 'web/src/x/real.ts': good }, 'web/src/x/real.ts'],
  'package.json that names a file outside the web': [checksA.replace('./a', './x'), { 'web/src/x/package.json': '{ "main": "../../../api/a.ts" }\n', 'web/src/x/index.ts': good, 'api/a.ts': good }, 'api/a.ts'],
  'a name in .js': [checksA.replace('./a', './a.js'), { 'web/src/a.ts': good, 'web/src/a.js.ts': good }, 'web/src/a.ts'],
  'comments around from': [checksA.replace("from './a'", "// the first one.\nfrom /* why */ './a'"), { 'web/src/a.ts': good }, 'web/src/a.ts'],
  'jsxImportSource in web/tsconfig.json': [element, { ...tags, 'web/tsconfig.json': source }, 'web/src/jsx/jsx-runtime.ts'],
  'jsxImportSource in web/src/tsconfig.json': [element, { ...tags, 'web/src/tsconfig.json': source }, 'web/src/jsx/jsx-runtime.ts'],
  'jsxImportSource in a file that web/tsconfig.json extends': [element, { ...tags, 'web/tsconfig.json': '{ "extends": "./base.json" }\n', 'web/base.json': source }, 'web/src/jsx/jsx-runtime.ts'],
}
for (const [name, [holds, files, target]] of Object.entries(elsewhere)) {
  test(`gate/S25 an earlier result is not used after a change behind: ${name}`, async (t) => {
    const r = vitestRepo(t, { 'web/src/a.test.tsx': holds, ...files })
    r.write('web/src/other.ts', 'export {}\n')
    const before = await r.web()
    assert.ok(before.ok && /รัน 1 ไฟล์/.test(before.text), before.text)
    r.write(target, files[target].replace('1', '2'))
    const { ok, text } = await r.web()
    assert.ok(!ok && /FAIL +src\/a\.test\.tsx/.test(text), text)
  })
}

test('gate/S25 Vitest does not go on with an old style sheet', async (t) => {
  const r = vitestRepo(t, {
    'web/src/part.css': '.a { color: red }\n',
    'web/src/whole.css': "@import './part.css';\n",
    'web/src/whole.test.ts': "import { expect, test } from 'vitest'\nimport css from './whole.css?inline'\ntest('a', () => { expect(css).toContain('color'); expect(css).not.toContain('bad') })\n",
    'web/vitest.config.mjs': 'export default { test: { css: true } }\n',
  })
  r.write('docs/a.md', 'a\n')
  const good = await r.web()
  assert.ok(good.ok, good.text)
  r.write('web/src/part.css', '.bad { color: red }\n')
  assert.match((await r.web()).text, /FAIL +src\/whole\.test\.ts/)
})

test('gate/S25 make test and npm test keep no web code on disk either', (t) => {
  const r = vitestRepo(t, { 'a.go': 'package a\n', 'web/src/a.test.ts': checksA, 'web/src/a.ts': 'export const a = 1\n' })
  cpSync(join(root, 'tools'), join(r.root, 'tools'), { recursive: true, filter: (f) => !/\.\w+$/.test(f) || f.endsWith('.mjs') })
  const kept = join(r.root, 'kept')
  mkdirSync(kept)
  // The database is never asked for.
  const env = { ...process.env, PF_DEV_DATABASE_URL: 'postgres://nowhere', VITEST_FS_MODULE_CACHE_PATH: kept }
  delete env.NODE_TEST_CONTEXT
  assert.match(spawnSync(process.execPath, ['tools/test.mjs'], { cwd: r.root, encoding: 'utf8', env }).stdout, /Test Files +1 passed/)
  assert.deepEqual(readdirSync(kept), [])
  const { scripts } = JSON.parse(readFileSync(join(root, 'web/package.json'), 'utf8'))
  assert.deepEqual(scripts.test.split(' '), ['vitest', ...vitestRun().slice(1)])
})

test('gate/S26 a web test file in which every test was skipped did not pass', async (t) => {
  const r = vitestRepo(t, { 'web/src/a.ts': 'export const a = 1\n', 'web/src/b.ts': 'export const a = 1\n' })
  const skipped = /ข้ามทั้งไฟล์.*: web\/src\/a\.test\.ts$/m
  const body = '{ expect(a).toBe(2) }'
  for (const text of [`test('a', ({ skip }) => { skip(); expect(a).toBe(2) })`, `test('a', (ctx) => { ctx.skip(); expect(a).toBe(2) })`, `test.skip('a', () => ${body})`, `describe.skip('a', () => { test('a', () => ${body}) })`, "test.todo('a')", `beforeEach((ctx) => ctx.skip())\ntest('a', () => ${body})`]) {
    r.write('web/src/a.test.ts', `import { beforeEach, describe, expect, test } from 'vitest'\nimport { a } from './a'\n${text}\n`)
    const { ok, text: said } = await r.web()
    assert.ok(!ok && skipped.test(said), said)
  }
  r.write('web/src/b.test.ts', checksA.replace('./a', './b').replace('toBe(1)', 'toBe(2)'))
  const both = await r.web()
  assert.ok(!both.ok && /FAIL +src\/b\.test\.ts/.test(both.text) && skipped.test(both.text), both.text)
  r.remove('web/src/b.test.ts')
  r.write('web/src/a.test.ts', `${checksA}test.skip('b', () => {})\n`)
  const some = await r.web()
  assert.ok(some.ok, 'one test ran, and the skipped one is on the list for the owner')
})

test('gate/S14 the tests of the web gate run again after an update of Vitest or a change of npm test', () => {
  const { reads } = checks(root).find((c) => c.name === 'tools/gate-memory.test.mjs')
  assert.ok(reads('package-lock.json') && reads('web/package.json'))
})
