/**
 * 宿主动作面：「在 Finder 里显示」与「用别的应用打开」（spec/web-ui.md 决策 50）。
 *
 * 对齐 dsh `packages/host/open-in-app/src/resolver.ts`（**逐字实读**），借的是它的三条纪律，
 * 不是它的目录表（它维护一份应用清单 + 图标路由，我们只要「打开工作区」这一件事）：
 *
 * ① **detached + stdio 'ignore' + unref**：子进程活得比本进程久，且不占管道。
 * ② **环境擦洗**：`SENSITIVE_ENV_PATTERN`（`/KEY|PASSWORD|SECRET|TOKEN/i`，逐字借）与 `DALUO_*`
 *    一律不传给子进程——它拿到的是「用户自己点一下会拿到的东西」，不是我们这个进程的凭证。
 * ③ **应用名只认枚举过的那份清单**，且**argv 传参、永不过 shell**：
 *    `open -a <name> <root>` 里没有字符串拼接，就没有注入面（`name` 也不可能是 `; rm -rf /`）。
 *
 * ④ 上游那条「**启动成功与进程退出解耦**」也借：watch 窗口内还活着 = 启动成功（解引用、不杀）；
 *    窗口内非 0 退出/ENOENT = 失败并**把启动器原话带回去**（别吞）。理由（上游注释原文）：
 *    kitty / JetBrains 这类启动器会**占着前台直到窗口关掉**，所以只能看「早期失败」。
 */
import { spawn } from 'node:child_process'
import { readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'

/** 凭证形状的环境变量名（逐字借 dsh `subprocess/src/index.ts:45`）。 */
export const SENSITIVE_ENV_PATTERN = /KEY|PASSWORD|SECRET|TOKEN/i

/** 本仓自己的环境前缀（同上游抹 `DSH_*` 的口径）。 */
const OWN_ENV_PREFIX = 'DALUO_'

/** 父进程环境**擦洗后**的那一份：给子进程的基准（`PATH` 等照常留着）。 */
export function scrubbedEnv(parent: Record<string, string | undefined> = process.env): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(parent)) {
    if (value === undefined) continue
    if (SENSITIVE_ENV_PATTERN.test(key)) continue
    if (key.toUpperCase().startsWith(OWN_ENV_PREFIX)) continue
    env[key] = value
  }
  return env
}

export interface LaunchSpec {
  command: string
  args: string[]
}

/**
 * 「打开工作区/文件」在某个平台上要跑什么。`null` = **这个平台我们做不到**（端点如实回 501，不假装成功）。
 * `app` 只接受**枚举清单里的名字**（调用方负责校验；本函数只拼 argv，永不过 shell）。
 *
 * `reveal`（在文件管理器里**选中**而不是打开）是**平台能力**而不是体验装饰：
 * - macOS：`open -R <abs>` 是选中的唯一可移植 argv；
 * - Windows：`explorer /select,<abs>`（注意 `/select,` 与路径同一个 argv，逗号后直接接路径）；
 * - Linux：文件管理器没有可移植的「选中」语义 ⇒ **null**（端点 501，不假装选中）。
 *   reveal 只对 `finder` 有意义：`target=app` 仍是「用那个应用打开这个路径」，不擅自改成选中。
 */
export function launchSpecFor(
  platform: NodeJS.Platform,
  target: { kind: 'finder' } | { kind: 'app'; app: string },
  root: string,
  options: { reveal?: boolean } = {},
): LaunchSpec | null {
  if (target.kind === 'app' && target.app.trim() === '') return null
  const reveal = options.reveal === true && target.kind === 'finder'
  if (platform === 'darwin') {
    if (target.kind === 'app') return { command: 'open', args: ['-a', target.app, root] }
    return reveal ? { command: 'open', args: ['-R', root] } : { command: 'open', args: [root] }
  }
  if (platform === 'win32') {
    // Windows 没有「用应用打开」的 argv 通道（`gtk-launch`/`open -a` 的对应物），target=app 也不假装
    if (target.kind === 'app') return { command: 'explorer', args: [root] }
    return reveal ? { command: 'explorer', args: [`/select,${root}`] } : { command: 'explorer', args: [root] }
  }
  if (platform === 'linux') {
    if (target.kind === 'app') return { command: 'gtk-launch', args: [target.app, root] }
    if (reveal) return null // 没有可移植的「选中」语义
    return { command: 'xdg-open', args: [root] }
  }
  return null
}

/** 应用清单的根（macOS）：系统、共享、用户三处（其余平台给空——我们只做 macOS 的枚举）。 */
export function applicationRoots(platform: NodeJS.Platform, home = homedir()): string[] {
  if (platform !== 'darwin') return []
  return ['/Applications', '/System/Applications', join(home, 'Applications')]
}

/**
 * 列已安装应用（macOS）：`<root>/**\/*.app` 取 basename 去 `.app`；去重排序。
 * **只看一层子目录**（`/Applications/Xcode.app`、`/Applications/Utilities/*.app` 这种），
 * 不往 `.app` 内部钻。目录不存在 = 跳过（不是错误：机器上本就没有那个根）。
 */
export async function listApplications(roots: readonly string[]): Promise<string[]> {
  const names = new Set<string>()
  for (const root of roots) {
    let entries: string[] = []
    try {
      entries = (await readdir(root)).filter((n) => n.endsWith('.app'))
    } catch {
      continue
    }
    for (const entry of entries) names.add(basename(entry, '.app'))
    // 一层子目录（Utilities 这类）
    const dirs: string[] = []
    try {
      for (const child of await readdir(root, { withFileTypes: true })) {
        if (child.isDirectory() && !child.name.endsWith('.app')) dirs.push(join(root, child.name))
      }
    } catch {
      continue
    }
    for (const dir of dirs) {
      try {
        for (const entry of (await readdir(dir)).filter((n) => n.endsWith('.app'))) names.add(basename(entry, '.app'))
      } catch {
        continue
      }
    }
  }
  return [...names].sort((a, b) => a.localeCompare(b))
}

export interface LaunchOptions {
  /** watch 窗口（ms）：窗口内还活着 = 启动成功（上游同款解耦）。 */
  watchMs?: number
  env?: Record<string, string> | undefined
  /** 注入口（判据不真的开应用；缺省走 `child_process.spawn`）。 */
  spawnImpl?: typeof spawn
}

/**
 * 启动一个 detached GUI 进程：**early-failure 才判失败**，窗口内还活着即成功并 `unref`（不杀）。
 * 失败时把启动器原话抛出去（`launcher exited with code X` / ENOENT）——吞掉就只剩"点了没反应"。
 */
export function launchDetached(spec: LaunchSpec, options: LaunchOptions = {}): Promise<void> {
  const watchMs = options.watchMs ?? 800
  const spawnImpl = options.spawnImpl ?? spawn
  return new Promise<void>((resolve, reject) => {
    const child = spawnImpl(spec.command, spec.args, {
      detached: true,
      stdio: 'ignore',
      env: { ...scrubbedEnv(), ...options.env },
    })
    let settled = false
    const settle = (outcome: () => void): void => {
      if (settled) return
      settled = true
      clearTimeout(watch)
      child.unref()
      outcome()
    }
    const watch = setTimeout(() => { settle(resolve) }, watchMs)
    child.on('error', (error) => { settle(() => { reject(error) }) })
    child.on('exit', (code, signal) => {
      if (code === 0) settle(resolve)
      else settle(() => { reject(new Error(`launcher exited with code ${String(code)}, signal ${String(signal)}`)) })
    })
  })
}
