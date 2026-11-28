/**
 * **Windows 包的组装**（`D-21`）。
 *
 * ## 为什么这段能配判据，而"打包"本身不能
 *
 * 打包的**运行时来源**必须同平台（`electron.exe` 只有 Windows 装了才有）——这一半只能 Windows 真机验。
 * 但**组装**是纯文件搬运：拷 dist → 换掉 `resources/app` → 把 `electron.exe` 改名 → 写差异说明。
 * 这一段用**伪造的 electron dist**（临时目录里放个 `electron.exe` 占位）就能在 macOS 上真跑，
 * 判据验的是「产物布局对不对」，不是「看起来对不对」。
 *
 * ## 布局（Electron 的标准发行版布局）
 *
 * ```
 * 大罗-win32-x64/
 *   ├─ 大罗.exe              ← 由 electron.exe 改名（用户双击的就是它）
 *   ├─ *.dll / *.pak / locales/
 *   └─ resources/
 *        └─ app/             ← 我们的：main.cjs / host.mjs / ui-web / package.json
 * ```
 */
import { cp, mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { WINDOWS_已知差异 } from './packaging.ts'

export interface 组装Windows输入 {
  /** Electron 的 dist 目录（Windows 上装的；判据里用伪造的）。 */
  readonly electronDist: string
  /** 桌面包的构建产物（`packages/desktop/dist`：main.cjs / host.mjs / preload.cjs / splash.html / icon）。 */
  readonly 产物: string
  /** 前端产物（`packages/web/dist`）。 */
  readonly 前端产物: string
  /** 输出目录（会被整体重建）。 */
  readonly 发布: string
  /** 可执行文件名（缺省 `大罗.exe`）。 */
  readonly 可执行名?: string
}

/**
 * 组装 Windows 包。返回产物根与关键路径（判据据此断言布局）。
 *
 * **先校验再动手**：缺 `electron.exe` 直接抛（不产出半个包 —— 半个包比没有更糟：
 * 用户双击会得到一个说不清的错误）。
 */
export async function 组装Windows包(input: 组装Windows输入): Promise<{ 根: string; 可执行: string; 应用资源: string }> {
  const 可执行名 = input.可执行名 ?? '大罗.exe'
  const 源exe = join(input.electronDist, 'electron.exe')
  if (!existsSync(源exe)) {
    throw new Error(`缺 electron.exe：${源exe}（Windows 包只能在装了 Windows 版 electron 的机器上组装）`)
  }

  const 根 = join(input.发布, '大罗-win32-x64')
  /**
   * **只在"看起来是上次我们自己的产物"时才覆盖**：`发布` 目录万一指错（比如指到用户的项目目录），
   * 下面那句 `rm(根, recursive)` 就是灾难。判：目录里已有 `大罗-win32-x64` 且里面有 `.exe` 才认。
   * 不是安全边界，是防手滑。
   */
  if (existsSync(根)) {
    const 内容 = await readdir(根)
    const 像我们的 = 内容.some((n) => n.endsWith('.exe'))
    if (!像我们的) throw new Error(`拒绝覆盖 ${根}：里面有内容但不像上一次的 Windows 产物（防手滑）`)
  }
  await rm(根, { recursive: true, force: true })
  await mkdir(根, { recursive: true })
  await cp(input.electronDist, 根, { recursive: true, verbatimSymlinks: true })

  // electron 自带一个 default_app.asar；我们的 app 覆盖它（Electron 优先加载 resources/app/）
  const 应用资源 = join(根, 'resources', 'app')
  await rm(join(根, 'resources', 'default_app.asar'), { force: true })
  await rm(应用资源, { recursive: true, force: true })
  await mkdir(应用资源, { recursive: true })
  await cp(input.产物, 应用资源, { recursive: true })
  await cp(input.前端产物, join(应用资源, 'ui-web'), { recursive: true })

  // 改名：用户双击的应该是「大罗.exe」，不是「electron.exe」
  const 可执行 = join(根, 可执行名)
  await rename(join(根, 'electron.exe'), 可执行)

  // 差异说明随产物走（用户才不会以为"怎么没有 Dock 图标 / 为什么被 SmartScreen 拦"）
  await writeFile(join(根, 'Windows-已知差异.md'), `# 大罗 for Windows —— 已知差异\n\n${WINDOWS_已知差异.map((l) => `- ${l}`).join('\n')}\n`, 'utf8')

  return { 根, 可执行, 应用资源 }
}
