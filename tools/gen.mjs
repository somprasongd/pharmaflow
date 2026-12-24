// make gen: write every generated file from its source. CI runs it and fails when git sees a change.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, globSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { bin, root } from './run.mjs'

const windows = process.platform === 'win32'
const run = (file, ...args) => execFileSync(file, args, { cwd: root, stdio: 'inherit' })

// Tools are pinned and kept in .tools/. Change a version and its checksums together.
function tool(name, version, install) {
  const dir = join(root, '.tools', `${name}-${version}`)
  const file = join(dir, windows ? `${name}.exe` : name)
  return async () => {
    if (!existsSync(file)) {
      console.log(`installing ${name} ${version}`)
      mkdirSync(dir, { recursive: true })
      await install(dir)
    }
    return file
  }
}

const oapiCodegen = tool('oapi-codegen', 'v2.9.0', (dir) =>
  execFileSync('go', ['install', 'github.com/oapi-codegen/oapi-codegen/v2/cmd/oapi-codegen@v2.9.0'], { cwd: root, stdio: 'inherit', env: { ...process.env, GOBIN: dir } }))

// sqlc takes many minutes to build from source, so use the project's own release files.
const sqlcSha256 = {
  darwin_amd64: '55161761d83de672a0ab072073c0957747dcc17ed69d6e9f696ab2c42a93d597',
  darwin_arm64: '24aaddc2fc89f51d041d124b2a11941b88b66ddec31360d616b2b8112c1f2f88',
  linux_amd64: '5e7d5d0b13627b92b57f742a7ffeec3bcbf55ffbd99d7df3b70db4a38546fd91',
  linux_arm64: 'ee7d51e5c61fe5dc8a55d86b783c5bc4a9a9f6537c0222380221fb9c51825c5b',
  windows_amd64: 'a40783859c4841481b200640a29694da1d3dba5d98f4026e16674f50f6cf9b14',
  windows_arm64: '4b0a0cfcad19b418f000f3640a498abf0e0b976c4069b2276092a253632c44e7',
}
const sqlc = tool('sqlc', 'v1.32.0', async (dir) => {
  const platform = `${windows ? 'windows' : process.platform}_${process.arch === 'x64' ? 'amd64' : process.arch}`
  if (!sqlcSha256[platform]) throw new Error(`ไม่มี sqlc สำหรับ ${platform}`)
  const res = await fetch(`https://github.com/sqlc-dev/sqlc/releases/download/v1.32.0/sqlc_1.32.0_${platform}.tar.gz`)
  if (!res.ok) throw new Error(`ดาวน์โหลด sqlc ไม่ได้: ${res.status}`)
  const data = Buffer.from(await res.arrayBuffer())
  if (createHash('sha256').update(data).digest('hex') !== sqlcSha256[platform]) throw new Error('ไฟล์ sqlc ไม่ตรงกับ SHA-256 ที่กำหนดไว้')
  writeFileSync(join(dir, 'sqlc.tar.gz'), data)
  execFileSync('tar', ['-xzf', 'sqlc.tar.gz'], { cwd: dir, stdio: 'inherit' })
  rmSync(join(dir, 'sqlc.tar.gz'))
})

run(await sqlc(), 'generate')
for (const config of globSync('internal/modules/*/internal/*api/oapi-codegen.yaml', { cwd: root }).sort()) {
  run(await oapiCodegen(), '-config', config, 'api/openapi.yaml')
}
run(process.execPath, bin('orval'), '--config', 'web/orval.config.ts')
run('go', 'mod', 'tidy')
run(process.execPath, 'tools/notices.mjs')
