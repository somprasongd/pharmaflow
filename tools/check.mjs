// make check: everything that needs no database.
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { bin, root, together } from './run.mjs'

const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '*.go', ':!spikes'], { cwd: root, encoding: 'utf8' })
const unformatted = execFileSync('gofmt', ['-l', ...files.trim().split('\n')], { cwd: root, encoding: 'utf8' }).trim()
if (unformatted) {
  console.error(`ยังไม่ได้จัดรูปแบบด้วย gofmt:\n${unformatted}`)
  process.exit(1)
}
await together([
  ['go', ['vet', './...']],
  ['go', ['test', './tools/...']],
  [process.execPath, [bin('typescript', 'tsc'), '--noEmit'], { cwd: join(root, 'web') }],
  [process.execPath, [bin('oxlint'), '--config', '.oxlintrc.json', '--deny-warnings', 'src'], { cwd: join(root, 'web') }],
  [process.execPath, ['design-system/lint.mjs']],
])
