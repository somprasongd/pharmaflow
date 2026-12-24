// make gen: write every generated file from its source. CI runs it and fails when git sees a change.
import { execFileSync } from 'node:child_process'
import { globSync } from 'node:fs'
import { oapiCodegen, sqlc } from './pinned.mjs'
import { bin, root, together } from './run.mjs'

const run = (file, ...args) => execFileSync(file, args, { cwd: root, stdio: 'inherit' })

const configs = globSync('internal/modules/*/internal/*api/oapi-codegen.yaml', { cwd: root }).sort()
await together([
  [await sqlc(), ['generate']],
  ...await Promise.all(configs.map(async (config) => [await oapiCodegen(), ['-config', config, 'api/openapi.yaml']])),
  [process.execPath, [bin('orval'), '--config', 'web/orval.config.ts']],
])
if (process.exitCode) process.exit()
// These read what the others wrote.
run('go', 'mod', 'tidy')
run(process.execPath, 'tools/notices.mjs')
