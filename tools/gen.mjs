// make gen: write every generated file from its source. CI runs it and fails when git sees a change.
import { execFileSync } from 'node:child_process'
import { globSync } from 'node:fs'
import { generateAll } from './claimed.mjs'
import { oapiCodegen, sqlc } from './pinned.mjs'
import { bin, refuse, Refused, root, together } from './run.mjs'

const run = (file, ...args) => execFileSync(file, args, { cwd: root, stdio: 'inherit' })

const configs = globSync('internal/modules/*/internal/*api/oapi-codegen.yaml', { cwd: root }).sort()
const commands = [
  [await sqlc(), ['generate']],
  ...await Promise.all(configs.map(async (config) => [await oapiCodegen(), ['-config', config, 'api/openapi.yaml']])),
  [process.execPath, [bin('orval'), '--config', 'web/orval.config.ts']],
]
try {
  await generateAll(root, async () => {
    await together(commands)
    if (process.exitCode) refuse('ตัวสร้างไม่ผ่าน ดูข้อความด้านบน')
  })
} catch (e) {
  if (!(e instanceof Refused)) throw e
  console.error(e.message)
  process.exit(1)
}
// These read what the others wrote.
run('go', 'mod', 'tidy')
run(process.execPath, 'tools/notices.mjs')
