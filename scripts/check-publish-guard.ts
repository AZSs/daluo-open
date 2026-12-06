/**
 * **发布防护闸**（issue #72）：非发布包一律 `private: true`；确需发布的包必须有
 * `publishConfig`（registry + access）与 `LICENSE`。
 *
 * **为什么需要**：仓库里 9 个包此前没有 `private`（其中只有 cli/core 带 publishConfig）——
 * 一次手滑的 `npm publish` 会把内部协议层与上游 fork 发到公共 registry（`cordis`/`cosmokit`/`protocol`
 * 连 LICENSE 都没有）。`private: true` 让 `npm publish --dry-run` 直接拒绝（npm 的机械保证），
 * 这道闸兜的是「有人把 private 删了 / 新包忘了加」的形状。
 *
 * 判据（逐包，`packages/* /package.json`）：
 * 1. `private !== true` ⇒ 必须有 `publishConfig.registry` + `publishConfig.access`，且包目录有 `LICENSE`；
 * 2. `private === true` ⇒ 通过（npm 自己会拒发布）；
 * 3. 扫描面下限：至少 10 个包（空集上的通过不是检查通过）；
 * 4. 内建自检：合法样本不红、违规样本必红（否则 exit 2——闸门自身失效）。
 *
 * 退出码：0 通过 / 1 违规 / 2 闸门自身失效（自检没红、扫描面低于下限、manifest 读不出）。
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const 仓根 = process.cwd()
export const MIN_包数 = 10

export interface 发布问题 {
  package: string
  detail: string
}

interface 包清单 {
  name?: unknown
  private?: unknown
  publishConfig?: { registry?: unknown; access?: unknown }
}

/** 在给定的包目录集合里判定（纯函数；夹具可直接调）。 */
export function 判定发布防护(
  条目s: readonly { 目录: string; manifest: 包清单; 有License: boolean }[],
): 发布问题[] {
  const 问题: 发布问题[] = []
  for (const 条目 of 条目s) {
    const 名 = typeof 条目.manifest.name === 'string' ? 条目.manifest.name : 条目.目录
    if (条目.manifest.private === true) continue
    const 配置 = 条目.manifest.publishConfig
    if (typeof 配置?.registry !== 'string' || 配置.registry === '') {
      问题.push({ package: 名, detail: '非 private 包没有 publishConfig.registry —— 一次 `npm publish` 就可能发到公共 registry' })
    }
    if (配置?.access !== 'public') {
      问题.push({ package: 名, detail: '非 private 包没有 publishConfig.access=public（发布面不明确）' })
    }
    if (!条目.有License) 问题.push({ package: 名, detail: '非 private 包缺 LICENSE（发布物必须带许可）' })
  }
  return 问题
}

/** 内建自检：合法样本不红、违规样本必红。返回失败原因（undefined = 通过）。 */
export function 自检(): string | undefined {
  const 合法 = 判定发布防护([{ 目录: 'a', manifest: { name: '@x/a', private: true }, 有License: false }])
  if (合法.length !== 0) return '合法样例被判违规（private 包本该通过）'
  const 违规 = 判定发布防护([{ 目录: 'b', manifest: { name: '@x/b' }, 有License: false }])
  if (违规.length === 0) return '违规样例没有被抓到 —— 判定已失效'
  if (!违规.some((p) => p.detail.includes('publishConfig.registry'))) return '违规样例没点到 registry 那条'
  return undefined
}

function main(): void {
  const 自检失败 = 自检()
  if (自检失败 !== undefined) {
    console.error(`✗ 闸门失效（发布防护自检没红）：${自检失败}`)
    process.exit(2)
  }
  const 包目录 = join(仓根, 'packages')
  if (!existsSync(包目录)) {
    console.error(`✗ 闸门失效：找不到 ${包目录}`)
    process.exit(2)
  }
  const 条目s: { 目录: string; manifest: 包清单; 有License: boolean }[] = []
  for (const 项 of readdirSync(包目录, { withFileTypes: true })) {
    if (!项.isDirectory()) continue
    const manifestPath = join(包目录, 项.name, 'package.json')
    if (!existsSync(manifestPath)) continue
    let manifest: 包清单
    try {
      manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as 包清单
    } catch (error) {
      console.error(`✗ 闸门失效：${manifestPath} 读不出或不是 JSON：${error instanceof Error ? error.message : String(error)}`)
      process.exit(2)
    }
    条目s.push({ 目录: 项.name, manifest, 有License: existsSync(join(包目录, 项.name, 'LICENSE')) })
  }
  if (条目s.length < MIN_包数) {
    console.error(`✗ 闸门失效：只扫到 ${条目s.length} 个包（下限 ${MIN_包数}）——受检面塌陷`)
    process.exit(2)
  }
  const 问题 = 判定发布防护(条目s)
  if (问题.length > 0) {
    console.error(`✗ 发布防护闸失败：${问题.length} 处`)
    for (const p of 问题) console.error(`  [${p.package}] ${p.detail}`)
    console.error('\n处理：内部包加 `"private": true`；确需发布就补 publishConfig（registry + access:public）与包内 LICENSE。')
    process.exit(1)
  }
  console.log(`✓ 发布防护闸通过：已扫 ${条目s.length} 个包（非 private 的都有 publishConfig + LICENSE）`)
}

/**
 * 只在**被直接执行**时跑闸（判据要 `import` 本模块拿纯函数）。
 * 用 `pathToFileURL` 比绝对 URL 比较——按 `file://${argv[1]}` 或 `new URL(argv[1],'file:')` 拼在 Windows 上恒假
 * （argv[1] 是 `D:\...`，拼出来是 `file://D:\...` / `d:/...`，而 `import.meta.url` 是 `file:///D:/...`），
 * 那会让 `npm run check:xxx` 在 Windows 上**静默什么都不做**、退出码照样 0——
 * 2026-12-06 `check:gates` 一次抓到 8 个闸都是这个形状（它们全被判「塞了违规样本却拿到 0」）。
 */
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) main()
