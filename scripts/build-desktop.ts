/**
 * 桌面端构建（`spec/web-desktop-shell.md` 决策 6）：Electron 壳 + 前端产物 + 宿主 bundle。
 *
 * 与 `scripts/build.ts` 的策略差异：CLI 把 npm 依赖 external（由 npm 装），桌面端要**自包含**，
 * 所以纯 JS 依赖全部 inline，只留三类别 external：
 * - `electron`（运行时由 Electron 提供）；
 * - 可选原生依赖（`node-pty` / `@trycua/cua-driver` / `fsevents`）——它们在自己的加载器里做
 *   「拿不到就退」的降级，不能打进 bundle，也不该拦构建。
 *
 * 产物：
 *   packages/desktop/dist/main.cjs   主进程（CJS，Electron 入口）
 *   packages/desktop/dist/host.mjs   宿主（ESM，@daluo/* + 纯 JS 依赖 inline）
 *   packages/desktop/dist/ui-web/    前端产物（从 packages/web/dist 拷）
 *   packages/desktop/dist/package.json
 */
import { execFileSync, spawn } from 'node:child_process'

import { 能打这个目标, macBundleInfo, macCodeSignArgs, type 打包目标 } from '../packages/desktop/src/packaging.ts'
import { existsSync } from 'node:fs'
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { build } from 'esbuild'

const 仓根 = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const 桌面包 = join(仓根, 'packages', 'desktop')
const 产物 = join(桌面包, 'dist')
const 前端产物 = join(仓根, 'packages', 'web', 'dist')

/** 不进 bundle 的模块：electron 由运行时提供；原生依赖留 external（加载不到会自行降级）。 */
const 外部 = ['electron', 'node-pty', '@trycua/cua-driver', 'fsevents', 'esbuild', '@esbuild/*']

/** 目标架构：默认本机；CI 可在 Intel runner 上交叉组装 arm64（Electron/esbuild 由 workflow 预置）。 */
const 目标架构 = (() => {
  const raw = process.env.DALUO_DESKTOP_ARCH?.trim()
  if (raw === undefined || raw === '') return process.arch === 'arm64' ? 'arm64' : 'x64'
  if (raw !== 'arm64' && raw !== 'x64') throw new Error(`DALUO_DESKTOP_ARCH 只认 arm64 / x64，收到 ${raw}`)
  return raw
})()

export async function buildDesktop(): Promise<void> {
  await rm(产物, { recursive: true, force: true })
  await mkdir(产物, { recursive: true })

  // 宿主：ESM。@daluo/* 与纯 JS 依赖 inline —— 桌面端不依赖仓库外的 node_modules 布局。
  await build({
    entryPoints: [join(桌面包, 'src', 'host-entry.ts')],
    outfile: join(产物, 'host.mjs'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    external: 外部,
    logLevel: 'warning',
  })

  // **mods 隔离宿主**：单独打包成 ESM（main.cjs 是 CJS，不能指望 import.meta.url 定位源码）。
  await build({
    entryPoints: [join(仓根, 'packages', 'core', 'scripts', 'mods-host.ts')],
    outfile: join(产物, 'mods-host.mjs'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    external: 外部,
    logLevel: 'warning',
  })

  /**
   * **esbuild 必须 external + 随产物带**（对抗审查 P0-1）：
   * 它的 JS API 不能被打包（CJS 里 `require("fs")`，进 ESM 产物就是
   * `Dynamic require of "fs" is not supported`），且 `generateBinPath()` 依赖自身包内路径。
   * 复制到 `dist/node_modules/`，dev 与打包态都由 host.mjs 就近解析。
   */
  const 平台包 = `@esbuild/${process.platform}-${目标架构}`
  for (const 包 of ['esbuild', 平台包]) {
    const 源 = join(仓根, 'node_modules', ...包.split('/'))
    if (!existsSync(源)) {
      throw new Error(`缺 ${包}：${源} —— esbuild 是桌面宿主的运行时依赖，缺了会产出「启动即坏」的 app`)
    }
    const 目标 = join(产物, 'node_modules', ...包.split('/'))
    await cp(源, 目标, { recursive: true, verbatimSymlinks: true })
  }

  // 主进程：CJS（Electron 主进程入口）。同样把纯 JS 依赖 inline，只 external electron。
  await build({
    entryPoints: [join(桌面包, 'src', 'main.ts')],
    outfile: join(产物, 'main.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: ['electron'],
    logLevel: 'warning',
  })

  // preload：沙箱里只跑最小桥，CJS（Electron preload 的既定格式）。
  await build({
    entryPoints: [join(桌面包, 'src', 'preload.ts')],
    outfile: join(产物, 'preload.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: ['electron'],
    logLevel: 'warning',
  })

  // 壳自己的静态资源：启动页 + 图标（dev 态 Dock 用 png，打包态装 icns）。
  await cp(join(桌面包, 'src', 'splash.html'), join(产物, 'splash.html'))
  await cp(join(桌面包, 'assets', 'icon.icns'), join(产物, 'icon.icns'))
  await cp(join(桌面包, 'assets', 'icon.png'), join(产物, 'icon.png'))
  // macOS 菜单栏模板图（@2x 由 Electron 按同名兄弟文件自动选择）。
  await cp(join(桌面包, 'assets', 'trayTemplate.png'), join(产物, 'trayTemplate.png'))
  await cp(join(桌面包, 'assets', 'trayTemplate@2x.png'), join(产物, 'trayTemplate@2x.png'))

  if (!existsSync(join(前端产物, 'index.html'))) {
    throw new Error(`缺前端产物：${前端产物}/index.html —— 先跑 npm run build（或 npm run dev 的 web 构建）`)
  }

  // 打包器（electron-builder / 手工装 .app）从这个 manifest 读入口与运行时依赖。
  const 版本 = JSON.parse(await readFile(join(桌面包, 'package.json'), 'utf8')) as { version: string }
  /**
   * **esbuild 与平台包必须写进 `dependencies`**（决策 28，实测事故 2026-12-06）。
   *
   * electron-builder 不按 `files` 通吃 `node_modules/**`：它读这个 manifest 的**生产依赖树**去裁，
   * 清单里没声明的模块一律当 devDependency 丢掉。原来的 `dependencies: {}` 于是让上面刚拷进
   * `dist/node_modules/esbuild` 的那份在安装包里消失 —— 装完是「启动卡在启动页」，宿主抛
   * `ERR_MODULE_NOT_FOUND: Cannot find package 'esbuild'`。绿色目录（`win-pack.ts` 整目录拷）不受影响，
   * 所以只有 NSIS 安装包坏，最难发现。声明成真依赖，裁剪就会留着它。
   */
  const esbuild版本 = (JSON.parse(await readFile(join(仓根, 'node_modules', 'esbuild', 'package.json'), 'utf8')) as { version: string }).version
  await writeFile(join(产物, 'package.json'), `${JSON.stringify({
    name: 'daluo',
    productName: '大罗',
    version: 版本.version,
    main: 'main.cjs',
    // 需要在 app 里出现的是「运行时按自身路径解析」的包（esbuild 的 generateBinPath 就是）；其余已 inline。
    dependencies: { esbuild: esbuild版本, [平台包]: esbuild版本 },
    optionalDependencies: { 'node-pty': '^1.1.0' },
  }, null, 2)}\n`, 'utf8')

  console.log('✓ 桌面产物：packages/desktop/dist/（main.cjs / preload.cjs / host.mjs / mods-host.mjs / splash.html / icon / trayTemplate）')
}


/**
 * 打包 unsigned macOS `.app`（`spec/web-desktop-shell.md` 决策 6）。
 *
 * 不用 electron-builder：我们的宿主已经 inline 了全部纯 JS 依赖，app 里只需
 * `Contents/Resources/app/`（main.cjs / host.mjs / ui-web / package.json）+ 可选的原生 node-pty。
 * 手工组装的另一个好处是**每一步都看得见**，不需要为一个 4MB 的应用引入整套打包器。
 *
 * 改过 Resources 之后 Electron 自带的签名必然失效，所以最后做一次 ad-hoc 签名（`-`）。
 */
export async function packDesktop(打包到: 打包目标 = 'mac'): Promise<void> {
  /**
   * **先判「这台机器能不能打这个目标」**（`D-21`）：Electron 运行时是按平台分发的二进制，
   * 跨平台组装需要交叉下载运行时（未做）。不判的话症状是「缺 Electron.app」这种说不清的错，
   * 或者在 macOS 上误以为能出 Windows 包。
   */
  const 判 = 能打这个目标(打包到, process.platform === 'win32' ? 'win32' : process.platform === 'linux' ? 'linux' : 'darwin')
  if (!判.ok) throw new Error(判.原因)
  if (打包到 === 'win') {
    // **组装步骤已实现**（`win-pack.ts`）；这里把它接到构建流水线上。
    // 只在 Windows 上会走到（上面那句平台判定已经把跨平台挡掉）。
    const { 组装Windows包 } = await import('../packages/desktop/src/win-pack.ts')
    /**
     * **Electron 的 dist 可能被 npm 提升到两处之一**：仓根 `node_modules/electron/dist`，
     * 或 `packages/desktop/node_modules/electron/dist`（workspace 内不提升时）。
     * 找错地方会得到一句「缺 electron.exe」，用户会以为是打包逻辑坏了 —— 所以两处都试，都不在就把两处都列出来。
     */
    const 候选 = [
      join(仓根, 'node_modules', 'electron', 'dist'),
      join(桌面包, 'node_modules', 'electron', 'dist'),
    ]
    const electronDist = 候选.find((p) => existsSync(join(p, 'electron.exe')))
    if (electronDist === undefined) {
      throw new Error(`找不到 Windows 版 electron.exe，试过：\n${候选.map((p) => `  · ${p}`).join('\n')}\n先在该平台跑 npm install`)
    }
    const 结果 = await 组装Windows包({
      electronDist,
      产物,
      前端产物,
      发布: join(桌面包, 'release'),
    })
    console.log(`✓ 打包完成：${结果.根}（unsigned ⇒ 首次运行会被 SmartScreen 拦，见同目录 Windows-已知差异.md）`)
    return
  }
  const 模板 = join(仓根, 'node_modules', 'electron', 'dist', 'Electron.app')
  if (!existsSync(模板)) throw new Error(`缺 Electron.app：${模板}（先 npm install）`)
  const 发布 = join(桌面包, 'release')
  const 目标 = join(发布, '大罗.app')
  await rm(发布, { recursive: true, force: true })
  await mkdir(发布, { recursive: true })
  await cp(模板, 目标, { recursive: true, verbatimSymlinks: true })

  const 应用资源 = join(目标, 'Contents', 'Resources', 'app')
  await mkdir(应用资源, { recursive: true })
  await cp(产物, 应用资源, { recursive: true })
  // 前端产物只在打包态出现（dev 态 server 直接读 packages/web/dist），它也是打包态判定依据。
  await cp(前端产物, join(应用资源, 'ui-web'), { recursive: true })

  // 可选原生依赖：装好就带上（终端工具用），没有就按既有降级路径报不可用。
  const pty = join(仓根, 'node_modules', 'node-pty')
  // 交叉组装时本机 node-pty 是 runner 架构的原生二进制，不能带进 arm64 包（会加载即崩）；
  // 目标机自行装可选依赖或走降级路径。
  if (目标架构 === process.arch && existsSync(pty)) {
    await cp(pty, join(应用资源, 'node_modules', 'node-pty'), { recursive: true, verbatimSymlinks: true })
  }

  // Dock/访达图标：覆盖 Electron 自带的 electron.icns（Info.plist 的 CFBundleIconFile 就指它）。
  await cp(join(桌面包, 'assets', 'icon.icns'), join(目标, 'Contents', 'Resources', 'electron.icns'))

  const plist = join(目标, 'Contents', 'Info.plist')
  const 版本 = (JSON.parse(await readFile(join(桌面包, 'package.json'), 'utf8')) as { version: string }).version
  for (const [键, 值] of macBundleInfo(版本)) {
    execFileSync('plutil', ['-replace', 键, '-string', 值, plist])
  }
  execFileSync('codesign', [...macCodeSignArgs(目标)], { stdio: 'inherit' })

  console.log(`✓ 打包完成：packages/desktop/release/大罗.app（unsigned / ad-hoc 签名）`)
}

/** `--run`：构建后直接起 Electron（开发闭环）。 */
function 起窗口(): void {
  const 可执行 = join(仓根, 'node_modules', '.bin', 'electron')
  if (!existsSync(可执行)) {
    throw new Error('没装 electron：在仓根跑 `npm install`（或只装 desktop workspace 的 devDependency）')
  }
  const env: NodeJS.ProcessEnv = { ...process.env }
  // 本机环境有这个变量时 Electron 会以纯 Node 运行，主进程里的 require('electron') 直接失效。
  delete env.ELECTRON_RUN_AS_NODE
  const 子进程 = spawn(可执行, [产物], { stdio: 'inherit', env })
  子进程.on('exit', (code) => { process.exit(code ?? 0) })
}

const 直接跑 = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href
if (直接跑) {
  buildDesktop()
    .then(async () => {
      const 目标参数 = process.argv.find((a) => a.startsWith('--target='))
      const 目标值 = 目标参数?.slice('--target='.length) ?? 'mac'
      if (目标值 !== 'mac' && 目标值 !== 'win') throw new Error(`--target 只认 mac / win，收到 ${目标值}`)
      if (process.argv.includes('--pack')) {
        await packDesktop(目标值)
      } else if (process.argv.includes('--run')) {
        起窗口()
      }
    })
    .catch((error: unknown) => {
      console.error(`桌面构建失败：${error instanceof Error ? error.message : String(error)}`)
      process.exit(1)
    })
}
