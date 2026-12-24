// Development tools with a fixed version, kept in .tools/. Change a version and its checksums together.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { root } from './run.mjs'

const windows = process.platform === 'win32'
const os = windows ? 'windows' : process.platform
const goarch = process.arch === 'x64' ? 'amd64' : process.arch
// The tar that comes with Windows also opens zip files. The one in Git Bash does not.
const tar = windows ? join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar'

// Every worktree uses the tools of the main folder: they are large and slow to install.
function toolsFolder() {
  try {
    return join(dirname(execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()), '.tools')
  } catch {
    return join(root, '.tools')
  }
}
const folder = toolsFolder()

function tool(name, version, install) {
  const dir = join(folder, `${name}-${version}`)
  const file = join(dir, windows ? `${name}.exe` : name)
  let once
  // Callers that ask at the same moment share one installation.
  return () => (once ??= get())
  async function get() {
    if (existsSync(file)) return file
    console.log(`installing ${name} ${version}`)
    // Fill another folder first, so a stopped download never looks like an installed tool.
    const half = `${dir}.${process.pid}`
    mkdirSync(half, { recursive: true })
    try {
      await install(half)
      // Another worktree may have been faster.
      if (existsSync(file)) return file
      rmSync(dir, { recursive: true, force: true })
      renameSync(half, dir)
    } catch (e) {
      if (!existsSync(file)) throw e
    } finally {
      rmSync(half, { recursive: true, force: true })
    }
    return file
  }
}

const goInstall = (pkg, version) => (dir) =>
  execFileSync('go', ['install', `${pkg}@${version}`], { cwd: root, stdio: 'inherit', env: { ...process.env, GOBIN: dir } })

function release(name, address, platform, sha256, inside = '.') {
  return async (dir) => {
    if (!sha256[platform]) throw new Error(`ไม่มี ${name} สำหรับ ${platform}`)
    const res = await fetch(address)
    if (!res.ok) throw new Error(`ดาวน์โหลด ${name} ไม่ได้: ${res.status}`)
    const data = Buffer.from(await res.arrayBuffer())
    if (createHash('sha256').update(data).digest('hex') !== sha256[platform]) throw new Error(`ไฟล์ ${name} ไม่ตรงกับ SHA-256 ที่กำหนดไว้`)
    writeFileSync(join(dir, 'archive'), data)
    execFileSync(tar, ['-xf', 'archive'], { cwd: dir, stdio: 'inherit' })
    rmSync(join(dir, 'archive'))
    if (inside !== '.') renameSync(join(dir, inside, windows ? `${name}.exe` : name), join(dir, windows ? `${name}.exe` : name))
  }
}

export const oapiCodegen = tool('oapi-codegen', 'v2.9.0', goInstall('github.com/oapi-codegen/oapi-codegen/v2/cmd/oapi-codegen', 'v2.9.0'))

// Installed inside this repo, so it is built with the Go version in go.mod. It cannot read newer code otherwise.
export const govulncheck = tool('govulncheck', 'v1.11.0', goInstall('golang.org/x/vuln/cmd/govulncheck', 'v1.11.0'))

// These take many minutes to build from source, so use the projects' own release files.
const sqlcPlatform = `${os}_${goarch}`
export const sqlc = tool('sqlc', 'v1.32.0', release('sqlc',
  `https://github.com/sqlc-dev/sqlc/releases/download/v1.32.0/sqlc_1.32.0_${sqlcPlatform}.tar.gz`, sqlcPlatform, {
    darwin_amd64: '55161761d83de672a0ab072073c0957747dcc17ed69d6e9f696ab2c42a93d597',
    darwin_arm64: '24aaddc2fc89f51d041d124b2a11941b88b66ddec31360d616b2b8112c1f2f88',
    linux_amd64: '5e7d5d0b13627b92b57f742a7ffeec3bcbf55ffbd99d7df3b70db4a38546fd91',
    linux_arm64: 'ee7d51e5c61fe5dc8a55d86b783c5bc4a9a9f6537c0222380221fb9c51825c5b',
    windows_amd64: 'a40783859c4841481b200640a29694da1d3dba5d98f4026e16674f50f6cf9b14',
    windows_arm64: '4b0a0cfcad19b418f000f3640a498abf0e0b976c4069b2276092a253632c44e7',
  }))

const archive = windows ? 'zip' : 'tar.gz'
const lintPlatform = `${os}-${goarch}`
export const golangciLint = tool('golangci-lint', 'v2.16.0', release('golangci-lint',
  `https://github.com/golangci/golangci-lint/releases/download/v2.16.0/golangci-lint-2.16.0-${lintPlatform}.${archive}`, lintPlatform, {
    'darwin-amd64': '7710ab59de86192b35ec8426689c2f872a76ee4bd9bb32d1b5250a46bcdbe073',
    'darwin-arm64': '8f3104e0d219eab74e020263cc3b7a19f5b8868bbf4778ccce2eaaa86bfe5bcf',
    'linux-amd64': '9bb2f6f4a1d527a30f4dbf185efcb6435e86578f3bef62eb0a476467ca15e758',
    'linux-arm64': '528fd13315d32c624407cbd1f8e0193cbb469c3911ff5c998fbc5a40091e1066',
    'windows-amd64': '56481aba18cd0c47d93598c85e369090375e83c0ee1da0b4e08f381d6cec8219',
    'windows-arm64': 'f0441ab6d2510278e337ef9e5d62ad4e5bcc3ffc52828016054a19750448e420',
  }, `golangci-lint-2.16.0-${lintPlatform}`))

const leaksPlatform = `${os}_${process.arch}`
export const gitleaks = tool('gitleaks', 'v8.30.1', release('gitleaks',
  `https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_${leaksPlatform}.${archive}`, leaksPlatform, {
    darwin_arm64: 'b40ab0ae55c505963e365f271a8d3846efbc170aa17f2607f13df610a9aeb6a5',
    darwin_x64: 'dfe101a4db2255fc85120ac7f3d25e4342c3c20cf749f2c20a18081af1952709',
    linux_arm64: 'e4a487ee7ccd7d3a7f7ec08657610aa3606637dab924210b3aee62570fb4b080',
    linux_x64: '551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb',
    windows_arm64: 'b95f5e4f5c425cedca7ee203d9afd29597e692c4924a12ed42f970537c72cc0f',
    windows_x64: 'd29144deff3a68aa93ced33dddf84b7fdc26070add4aa0f4513094c8332afc4e',
  }))
