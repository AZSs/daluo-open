/**
 * **LSP server 自动探测**（`G2-59`，spec/c3-lsp.md 演进）。
 *
 * **要解决什么**：在这条之前，想知道「这个工作区能不能用 LSP」只有一条路 —— 用户自己写
 * `DALUO_LSP_SERVERS` 的 JSON。可**该配哪个 server 不是用户该知道的事**：仓库里有 `tsconfig.json`
 * 就该用 TypeScript 的语言服务器，有 `go.mod` 就该用 gopls；而用户配错一个命令名，表现是
 * 「LSP 工具永远报错」或「改完没有诊断」，很难查到是配置那一步。
 *
 * **探测不是猜**（这条决定了整个模块的形状）：只看两件事 —— ①仓库根有**哪个标记文件**，
 * ②对应的那个二进制**真的在 PATH 上**。两条都成立才登记。猜出来的 server（没装）会变成
 * 「配了但永远注不上线」，那是比没配更坏的状态。
 *
 * **不向上找**：标记文件只在**工作区根**看一眼。向上找会把「上级目录里某个与此项目无关的
 * `go.mod`」算进来（monorepo 的父目录尤其容易），错配的代价远大于漏配。
 */
import { accessSync, constants, statSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import type { LspServerConfig } from './client.ts'

/** 一条探测规则：见到 `标记` 文件 + `command` 在 PATH 上 ⇒ 登记一个 server。 */
export interface 探测规则 {
  /** 工作区根下的标记文件（相对路径，可有子目录）。 */
  标记: string
  command: string
  args?: readonly string[]
  /** 这个 server 负责的扩展名（只认这些）。 */
  extensions: readonly string[]
}

/** 探测表（按 `标记` 逐条看；顺序即「谁先被 pick」的顺序）。 */
export const 探测表: readonly 探测规则[] = [
  { 标记: 'tsconfig.json', command: 'typescript-language-server', args: ['--stdio'], extensions: ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'] },
  { 标记: 'jsconfig.json', command: 'typescript-language-server', args: ['--stdio'], extensions: ['.js', '.jsx', '.mjs', '.cjs'] },
  { 标记: 'go.mod', command: 'gopls', extensions: ['.go'] },
  { 标记: 'Cargo.toml', command: 'rust-analyzer', extensions: ['.rs'] },
  { 标记: 'pyproject.toml', command: 'pyright-langserver', args: ['--stdio'], extensions: ['.py'] },
  { 标记: 'requirements.txt', command: 'pyright-langserver', args: ['--stdio'], extensions: ['.py'] },
]

/** 探测选项（测试注入「在不在 PATH」与「文件存不存在」，判据不必真装一个语言服务器）。 */
export interface 探测选项 {
  cwd: string
  env?: NodeJS.ProcessEnv | Record<string, string | undefined>
  /** 命令 → 绝对路径（缺省走真 PATH 查找）。 */
  找命令?: (命令: string, env: NodeJS.ProcessEnv | Record<string, string | undefined>) => string | undefined
  /** 标记文件在不在（缺省真看盘）。 */
  有文件?: (路径: string) => boolean
}

/**
 * 命令在 PATH 上吗（返回解析到的绝对路径）。**可执行位也要看**：一个 644 的同名文件不是能跑的 server
 * （`accessSync(X_OK)`；Windows 不看这一位，靠扩展名）。
 */
export function 命令在路径(命令: string, env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env): string | undefined {
  // 已经是**绝对/带路径**的命令（用户显式配的那种，也可能来自探测解析后的结果）⇒ 直接看它本身。
  // 这条不是优化而是正确性：`join(dir, '/abs/x')` 会把绝对路径**拼到 PATH 项后面**，
  // 一个好端端的绝对命令会被判成「不在 PATH 上」（doctor 上实测红过）。
  if (命令.includes('/') || 命令.includes('\\')) {
    if (!是文件(命令)) return undefined
    if (process.platform === 'win32') return 命令
    try {
      accessSync(命令, constants.X_OK)
      return 命令
    } catch {
      return undefined
    }
  }
  const path = env.PATH ?? ''
  const 后缀 = process.platform === 'win32' ? ['', '.cmd', '.exe', '.bat'] : ['']
  for (const dir of path.split(delimiter)) {
    if (dir === '') continue
    for (const 尾 of 后缀) {
      const 全 = join(dir, 命令 + 尾)
      if (!是文件(全)) continue
      if (process.platform === 'win32') return 全
      try {
        accessSync(全, constants.X_OK)
        return 全
      } catch {
        continue // 有这个名字但没有可执行位：不算「装好了」
      }
    }
  }
  return undefined
}

/** 是不是一个文件（目录同名不算；不抛）。 */
function 是文件(path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

/**
 * 探测：标记文件 + 二进制都在 ⇒ 一条配置（`cwd` = 工作区根，服务端据此拿到项目根 —— `G2-68` 那条教训）。
 * 同一个命令被多条规则命中（`tsconfig` + `jsconfig`）只登记**一次**，扩展名取并集。
 */
export function 探测lsp服务(选项: 探测选项): LspServerConfig[] {
  const env = 选项.env ?? process.env
  const 找 = 选项.找命令 ?? 命令在路径
  const 有 = 选项.有文件 ?? 是文件
  const 出 = new Map<string, { command: string; args?: readonly string[]; extensions: string[] }>()
  for (const 规则 of 探测表) {
    if (!有(join(选项.cwd, 规则.标记))) continue
    const 在哪 = 找(规则.command, env)
    if (在哪 === undefined) continue // 没装 ⇒ **不登记**（配了也注不上线，比没配更坏）
    const 已 = 出.get(规则.command)
    if (已 === undefined) {
      出.set(规则.command, { command: 在哪, ...(规则.args !== undefined ? { args: 规则.args } : {}), extensions: [...规则.extensions] })
      continue
    }
    for (const e of 规则.extensions) if (!已.extensions.includes(e)) 已.extensions.push(e)
  }
  return [...出.values()].map((v) => ({ command: v.command, ...(v.args !== undefined ? { args: [...v.args] } : {}), extensions: v.extensions, cwd: 选项.cwd }))
}

/**
 * 显式配置 + 探测结果合并：**显式排前面**（`pick` 取首匹配 ⇒ 重叠的扩展名归显式），
 * 探测项在「它还有**没被覆盖**的扩展名」时才加 —— 全被覆盖的**整条丢掉**。
 *
 * 为什么不整个换成探测：显式配置是用户**说出口的意图**（可能要一份特殊的 args/cwd/env），
 * 而探测只是「这台机器上看起来合适的那个」。两者冲突时按意图走。
 * 为什么**部分**重叠的探测项留着：它还能补上显式没覆盖的扩展名（显式只配 `.ts`、探测那条
 * 还管 `.js` —— 丢掉的话 `.js` 就没人管了）；重叠的那部分由**顺序**保证仍归显式。
 */
export function 合并lsp配置(显式: readonly LspServerConfig[], 探测: readonly LspServerConfig[]): LspServerConfig[] {
  const 被覆盖 = new Set<string>()
  for (const c of 显式) for (const e of c.extensions ?? []) 被覆盖.add(e)
  const 加进来的 = 探测.filter((c) => (c.extensions ?? []).some((e) => !被覆盖.has(e)))
  return [...显式, ...加进来的]
}
