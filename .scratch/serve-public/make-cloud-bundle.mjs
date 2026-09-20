#!/usr/bin/env node
/**
 * 生成云托管部署包（spec/web-transport.md §8「对外模式」）。
 *
 * 用法：`node .scratch/serve-public/make-cloud-bundle.mjs <输出目录> [公开源] [主机后缀] [token]`
 *
 * 为什么要有这个脚本（三件在本地看不出来的事，都是实测得出）：
 * ① 托管平台**没有 env 传参入口**，且上传时**排除点文件**（探针实测：`.env` 不在、`.env.example` 在）
 *    ⇒ 运行期配置只能由启动包装写进 `process.env`，再加载产物；
 * ② 产物顶层只**静态** import `ink / ink-text-input / react / zod`——
 *    `node-pty` / `@xterm/headless` / `@trycua/cua-driver` 都是懒加载带降级，
 *    所以部署包**不声明它们**（顺带免掉沙箱里的原生编译，少一个装包失败面）；
 * ③ 沙箱 node 比本仓 engines 低（实测 v22.13.1），分发物是 bundle 后的 `.js`，不依赖原生 TS 执行。
 *
 * **凭据只从仓库 `.env` 读**（它已在 `.gitignore` 里）；本脚本自身不落下任何密钥。
 */
import { execSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const outDir = resolve(process.argv[2] ?? '/tmp/daluo-cloud')
const origin = process.argv[3] ?? 'https://daluo.app.workbuddy.host'
const hostSuffix = process.argv[4] ?? '.sandbox.cloudstudio.club'
const tokenArg = process.argv[5]?.trim() ?? ''

/** 读 `.env`（只认 `KEY=VALUE`；值可带一层引号）。 */
function readDotEnv(path) {
  if (!existsSync(path)) return {}
  const out = {}
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const t = line.trim()
    if (t === '' || t.startsWith('#')) continue
    const i = t.indexOf('=')
    if (i === -1) continue
    out[t.slice(0, i).trim()] = t.slice(i + 1).trim().replace(/^["']|["']$/g, '')
  }
  return out
}

const distPath = join(root, 'packages', 'cli', 'dist', 'run.js')
if (!existsSync(distPath)) {
  console.error('先跑 `npm run build`（缺 packages/cli/dist/run.js）')
  process.exit(2)
}
// **交付断点闸**（三次踩到的教训：dist 停在旧提交——如 X1 提交 13:20 而 dist 12:49，
// 不重建打包带上去的就是旧 unshare 形态）：dist 必须产自**当前 HEAD**（build 会写
// dist/BUILD-STAMP）；戳缺失/拿不到 git/与 HEAD 不一致 ⇒ 拒绝打包，先 `npm run build`。
{
  const stampPath = join(root, 'packages', 'cli', 'dist', 'BUILD-STAMP')
  const head = (() => { try { return execSync('git rev-parse HEAD', { cwd: root }).toString().trim() } catch { return null } })()
  const stamp = existsSync(stampPath) ? readFileSync(stampPath, 'utf8').trim() : null
  if (stamp === null || head === null || stamp !== head) {
    console.error(`交付断点：dist 不是当前 HEAD 构建的（stamp=${stamp ?? '缺'}，HEAD=${head ?? '拿不到'}）——先 npm run build 再打包`)
    process.exit(2)
  }
}

// 产物：**去掉 shebang**——包装脚本用 import 加载它，别让一行 shebang 成为部署期变量
let bundle = readFileSync(distPath, 'utf8')
if (bundle.startsWith('#!')) bundle = bundle.slice(bundle.indexOf('\n') + 1)

const creds = readDotEnv(join(root, '.env'))
for (const k of ['DALUO_LLM_BASE_URL', 'DALUO_LLM_API_KEY', 'DALUO_LLM_MODEL']) {
  if (!creds[k]) {
    console.error(`缺 ${k} —— 它从 ${join(root, '.env')} 读（该文件不入 git）`)
    process.exit(2)
  }
}
const token = tokenArg !== '' ? tokenArg : randomBytes(32).toString('hex')
if (token.length < 32) {
  console.error(`token 过短（${token.length} < 32）——它是唯一的口令，弱口令等于没有闸`)
  process.exit(2)
}

const cliPkg = JSON.parse(readFileSync(join(root, 'packages', 'cli', 'package.json'), 'utf8'))
const STATIC_DEPS = ['ink', 'ink-text-input', 'react', 'zod']
const deps = Object.fromEntries(STATIC_DEPS.map((n) => {
  const v = cliPkg.dependencies?.[n]
  if (typeof v !== 'string') throw new Error(`cli 的 dependencies 里没有 ${n}（先跑 npm run build 同步）`)
  return [n, v]
}))

const wrapper = `/**
 * 云托管的启动包装（spec/web-transport.md §8）。
 *
 * 为什么需要它：平台既没有 env 传参入口，上传又排除点文件（实测 .env 不在、.env.example 在）
 * ⇒ 运行期配置只能写在这里，再加载产物。
 *
 * **已记档的残余风险**：这份凭证落在 cwd 内，而 read 工具的作用域正是 cwd
 * ⇒ 能进页面的人可以让模型把它读出来。当前威胁模型下"能进页面的人＝操作员本人"，
 * 故可接受；一旦要开多人访问，第一件事就是把凭证移出 cwd。
 */
process.env.DALUO_SERVE_PUBLIC_ORIGIN ||= ${JSON.stringify(origin)}
process.env.DALUO_SERVE_TRUST_HOST_SUFFIX ||= ${JSON.stringify(hostSuffix)}
process.env.DALUO_SERVE_HOST ||= '0.0.0.0'
process.env.DALUO_SERVE_TOKEN ||= ${JSON.stringify(token)}
// **fail-closed 门**（spec/sandbox.md 演进节：「云端由启动包装打开」）：本次没有 OS 沙箱
// 就拒绝执行 bash/terminal，而不是裸跑。缺省必须关（否则 Windows 与无后端环境全断）——故只在云端开。
process.env.DALUO_REQUIRE_SANDBOX ||= '1'
process.env.DALUO_LLM_BASE_URL ||= ${JSON.stringify(creds.DALUO_LLM_BASE_URL)}
process.env.DALUO_LLM_API_KEY ||= ${JSON.stringify(creds.DALUO_LLM_API_KEY)}
process.env.DALUO_LLM_MODEL ||= ${JSON.stringify(creds.DALUO_LLM_MODEL)}

await import('./cli.js')
`

rmSync(outDir, { recursive: true, force: true })
mkdirSync(outDir, { recursive: true })
writeFileSync(join(outDir, 'cli.js'), bundle)
writeFileSync(join(outDir, 'index.js'), wrapper)
writeFileSync(join(outDir, 'package.json'), `${JSON.stringify({
  name: 'daluo-cloud',
  private: true,
  type: 'module',
  version: '0.1.0',
  scripts: { start: 'node index.js serve' },
  dependencies: deps,
}, null, 2)}\n`)

// token 写在**上传目录之外**：它不该进打包物（也是操作员唯一需要留的东西）
writeFileSync(join(outDir, '..', 'daluo-cloud-token.txt'), `${token}\n`, { mode: 0o600 })

console.log(`✓ 部署包：${outDir}`)
console.log(`  公开源：${origin}`)
console.log(`  主机后缀：${hostSuffix}`)
console.log(`  依赖：${Object.entries(deps).map(([k, v]) => `${k}@${v}`).join(', ')}`)
console.log(`  token：已写入 ${resolve(outDir, '..', 'daluo-cloud-token.txt')}（上传目录之外）`)
