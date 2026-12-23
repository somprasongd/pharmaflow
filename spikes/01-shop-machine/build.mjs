// node build.mjs                    -> dist/PharmaFlowSetup.exe and dist/pharmaflow-linux-amd64
// node build.mjs next|broken [DIR]  -> dist/next or dist/broken: a made-up later version, for test/update.mjs.
//                                      PF_PGSQL chooses the PostgreSQL that goes into it.
import { exec, execSync } from 'node:child_process'
import { mkdirSync, statSync } from 'node:fs'
const kind = process.argv[2] ?? ''
const env2 = kind ? { PF_VERSION: '2', PF_NEXT: '1' } : {}
Object.assign(process.env, env2)
const out = kind ? `dist/${kind}` : 'dist', mid = kind ? `build/${kind}` : 'build'
const tags = kind ? '-tags next ' : ''
const ld = `-s -w -X github.com/somprasongd/pharmaflow/spikes/shopmachine/internal/app.Version=${kind ? 2 : 1}` + (kind === 'broken' ? ' -X github.com/somprasongd/pharmaflow/spikes/shopmachine/internal/app.Break=1' : '')
const run = (cmd, env = {}) => execSync(cmd, { stdio: 'inherit', env: { ...process.env, CGO_ENABLED: '0', ...env } })
mkdirSync(mid, { recursive: true })
mkdirSync(out, { recursive: true })
const bg = (cmd, env = {}) => new Promise((ok, no) => exec(cmd, { env: { ...process.env, CGO_ENABLED: '0', ...env } }, (e, out, err) => (process.stdout.write(out + err), e ? no(e) : ok())))
// PF_SAME_WEB=1: the page was just built for the same version (next, then broken).
if (!process.env.PF_SAME_WEB) await Promise.all([bg('npx --prefix web tsc --noEmit -p web/tsconfig.json'), bg('npm --prefix web run build --silent')])
const linux = kind ? null : bg(`go build -trimpath -ldflags "${ld}" -o dist/pharmaflow-linux-amd64 ./cmd/pharmaflow`, { GOOS: 'linux', GOARCH: 'amd64' })
run(`go build -trimpath ${tags}-ldflags "${ld} -H windowsgui" -o ${mid}/pharmaflow.exe ./cmd/pharmaflow`)
run(`go run ./cmd/pack -exe ${mid}/pharmaflow.exe` + (process.env.PF_PGSQL ? ` -pg "${process.env.PF_PGSQL}"` : ''))
await bg(`go build -trimpath -ldflags "-s -w -H windowsgui" -o ${out}/PharmaFlowSetup.exe ./cmd/setup`)
if (!kind) await Promise.all([bg('go test -c -o build/helper.test.exe ./internal/helper'), bg('go test -c -o build/lan.test.exe ./internal/lan')])
await linux
console.log(`${out}/PharmaFlowSetup.exe`, (statSync(`${out}/PharmaFlowSetup.exe`).size / 2 ** 20).toFixed(1), 'MB')
