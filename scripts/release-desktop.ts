/**
 * 桌面版发布：构建 → 打 DMG/zip → 可选发 GitHub Releases。
 *
 * **资产命名是更新检查器的协议**（`packages/desktop/src/update.ts`），发布到公开源码镜像仓库：
 * `大罗-<x.y.z>-mac-<arm64|x64>.dmg`。手改名会让「检查更新」找不到新版本，所以统一由本脚本产出。
 *
 * 用法：
 *   npm run release:desktop            # 只构建并产包
 *   npm run release:desktop -- --publish  # 再发 `desktop-v<x.y.z>` Release（gh 已登录）
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const 仓根 = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const 桌面包 = join(仓根, 'packages', 'desktop')
const 发布目录 = join(桌面包, 'release')
const 应用 = join(发布目录, '大罗.app')
const 仓库 = 'AZSs/daluo-open'

function 跑(命令: string, 参数: string[], 选项: { cwd?: string } = {}): void {
  execFileSync(命令, 参数, { cwd: 选项.cwd ?? 仓根, stdio: 'inherit' })
}

const 版本 = (JSON.parse(readFileSync(join(桌面包, 'package.json'), 'utf8')) as { version: string }).version
if (!/^\d+\.\d+\.\d+$/u.test(版本)) throw new Error(`桌面版本不是三段 semver：${版本}`)
const 架构 = (() => {
  const raw = process.env.DALUO_DESKTOP_ARCH?.trim()
  if (raw !== undefined && raw !== '') {
    if (raw !== 'arm64' && raw !== 'x64') throw new Error(`DALUO_DESKTOP_ARCH 只认 arm64 / x64，收到 ${raw}`)
    return raw
  }
  return process.arch === 'arm64' ? 'arm64' : process.arch === 'x64' ? 'x64' : undefined
})()
if (架构 === undefined) throw new Error(`不支持的打包架构：${process.arch}`)
if (process.platform !== 'darwin') throw new Error('当前 release:desktop 只支持 macOS')

// **ASCII 文件名**：GitHub 上传会剥掉中文前缀，资产名必须能稳定被 update.ts 认出。
const dmg = join(发布目录, `daluo-${版本}-mac-${架构}.dmg`)
const zip = join(发布目录, `daluo-${版本}-mac-${架构}.zip`)

console.log(`▸ 构建 Web/CLI 与桌面 app（${版本} / ${架构}）`)
跑('npm', ['run', 'build'])
跑('npm', ['run', 'desktop:pack'])

const 暂存 = mkdtempSync(join(tmpdir(), 'daluo-dmg-'))
try {
  console.log('▸ 生成 DMG 与 zip')
  const 拷贝 = (参数: string[]): void => 跑('ditto', 参数)
  拷贝([应用, join(暂存, '大罗.app')])
  跑('ln', ['-s', '/Applications', join(暂存, 'Applications')])
  跑('hdiutil', ['create', '-volname', `大罗 ${版本}`, '-srcfolder', 暂存, '-ov', '-format', 'UDZO', dmg])
  try { 跑('codesign', ['--force', '--sign', '-', dmg]) } catch { /* DMG 外层签名失败不拦发布；app 自身已签 */ }
  拷贝(['-c', '-k', '--sequesterRsrc', '--keepParent', 应用, zip])
  console.log(`✓ ${dmg}`)
  console.log(`✓ ${zip}`)
} finally {
  rmSync(暂存, { recursive: true, force: true })
}

if (process.argv.includes('--publish')) {
  const 标签 = `desktop-v${版本}`
  console.log(`▸ 发布 GitHub Release：${标签}`)
  跑('gh', [
    'release', 'create', 标签, dmg, zip,
    '--repo', 仓库,
    '--title', `大罗桌面版 ${版本}`,
    '--notes', `大罗桌面版 ${版本}（macOS ${架构}）。\n\n更新检查只提示并打开下载页，不自动替换应用。`,
    '--latest=false',
  ])
  console.log(`✓ https://github.com/${仓库}/releases/tag/${标签}`)
} else {
  console.log('\n未发布。确认无误后运行：npm run release:desktop -- --publish')
}
