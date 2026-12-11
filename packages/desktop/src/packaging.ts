/**
 * **打包目标的平台校验**（`D-21` Windows 支持）。
 *
 * ## 为什么单独成纯函数
 *
 * 打包脚本（`build-desktop.ts`）在**哪台机器上跑**决定了它能产出什么：
 * `node_modules/electron/dist/Electron.app` 是 **macOS** 的产物，`electron.exe` 只有 Windows 装了才有。
 * 第一版只有 macOS 一条路，于是在 Windows 上跑会得到一个说不清的错（`缺 Electron.app`），
 * 更糟的是**在 macOS 上误以为能出 Windows 包**。
 *
 * 所以把「当前机器能不能出这个目标」抽成纯函数：判据喂各种 (目标, 平台) 组合，
 * 打包脚本只负责照结论 fail loud 或继续。
 */

export type 打包目标 = 'mac' | 'win'
export type 打包平台 = 'darwin' | 'win32' | 'linux'

export type 目标可打 =
  | { ok: true; 产物: string }
  | { ok: false; 原因: string }

/**
 * 判定「这台机器能不能打这个目标」。
 *
 * **只有同平台才能打**：Electron 的运行时二进制是**按平台分发**的（`Electron.app` / `electron.exe`），
 * 而我们的手工组装是「拷一份运行时 + 塞进 app 资源」—— 跨平台组装需要交叉下载运行时，
 * 那是另一件事（要联网、要校验），**不在这一刀**。
 */
export function 能打这个目标(目标: 打包目标, 平台: 打包平台): 目标可打 {
  if (目标 === 'mac') {
    if (平台 !== 'darwin') {
      return {
        ok: false,
        原因: `macOS 包只能在 macOS 上打（当前平台 ${平台}）：运行时模板是 node_modules/electron/dist/Electron.app，只有 macOS 装出来才有`,
      }
    }
    return { ok: true, 产物: 'packages/desktop/release/大罗.app' }
  }
  if (平台 !== 'win32') {
    return {
      ok: false,
      原因: `Windows 包只能在 Windows 上打（当前平台 ${平台}）：需要 node_modules/electron/dist/electron.exe。` +
        ' 想在 macOS 上出 Windows 包，得先做「交叉下载各平台运行时」，那是另一件事（未做）',
    }
  }
  return { ok: true, 产物: 'packages/desktop/release/大罗-win32-x64' }
}

/**
 * macOS 包要写进 Info.plist 的产品字段。
 *
 * Electron 模板自带的 `CFBundleShortVersionString` 是 **Electron 的版本**（例如 45.5.0）；
 * 不覆盖就会出现「关于页 45.5.0、产物叫 0.6.0」的谎。版本只从 desktop manifest 取。
 */
export function macBundleInfo(version: string): readonly (readonly [string, string])[] {
  if (!/^\d+\.\d+\.\d+(?:[-+].*)?$/.test(version)) throw new Error(`桌面版本不是合法 semver：${version}`)
  return [
    ['CFBundleDisplayName', '大罗'],
    ['CFBundleName', '大罗'],
    ['CFBundleIdentifier', 'com.daluo.desktop'],
    ['CFBundleShortVersionString', version],
    ['CFBundleVersion', version],
  ] as const
}

/**
 * Windows 包的**已知差异**（打包产物旁边要写清，用户才不会以为坏了）。
 *
 * 这些不是"待修"，是**平台事实**：Windows 没有 Dock、菜单栏在窗口里、未签名的 exe 会被 SmartScreen 拦。
 */
export const WINDOWS_已知差异: readonly string[] = [
  '未签名：首次运行会被 SmartScreen 拦（「更多信息 → 仍要运行」）；这与 macOS 走网络安装的诚实口径一致',
  '没有 Dock 徽标（macOS 专属 API）；**有托盘图标**（`决策 27`：macOS 用 trayTemplate.png 单色模板，Windows 用 icon.png 缩放，不需要单独的 .ico）',
  '**关窗 = 收进托盘，不是退出**（与 macOS 同一套语义：正在跑的回合不会因为你关窗被掐）；真退出用托盘图标右键菜单的「退出大罗」，第一次收进托盘时会弹一次通知说明',
  '菜单栏在窗口内（Windows 约定），macOS 的「隐藏应用」三个角色在 Windows 上没有对应动作',
  '沙箱：Windows 无 OS 隔离后端（policy 字符串匹配仍在）—— 运行时会有明确说明',
  '路径分隔符与 `app.getPath` 取值不同；pty 依赖 node-pty 的 win32 prebuild',
]

/**
 * macOS 包的签名参数（GitHub：每次重装都重新问「文稿」权限）。
 *
 * 默认 `codesign --sign -` 生成的是 **ad-hoc** 签名，其隐式 designated requirement 含 CDHash；
 * 每次重打 CDHash 都变 ⇒ macOS TCC 把新包当新应用，已允许的「文稿/桌面/下载」权限全部失效。
 * 这里显式写一个**只按 bundle identifier** 的 designated requirement：同一 `com.daluo.desktop`
 * 的后续构建复用同一条授权。仍是 ad-hoc（未公证），首次运行/首次访问受保护目录仍会问一次。
 */
export function macCodeSignArgs(目标: string): readonly string[] {
  return [
    '--force',
    '--deep',
    '--sign', '-',
    '--identifier', 'com.daluo.desktop',
    '--requirements', '=designated => identifier "com.daluo.desktop"',
    目标,
  ]
}
