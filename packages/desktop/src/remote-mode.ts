/**
 * **远端模式**的单源判定（`V-09` P1）：`DALUO_REMOTE` 的解析、preload 参数标记、切项目策略。
 *
 * 为什么单独一个模块：远端边界（拖入/选目录/Finder/最近项目/切项目）有多个消费者，
 * 判定散在 `main.ts`/`preload.ts` 里就会漂（一处认 `DALUO_REMOTE`、一处认 argv）。
 * 这里全是**纯函数**：`main.ts` 负责弹框与 IO，preload 负责把标记暴露给页面。
 */

/** 窗口槽注入给 preload 的标记参数（与 `window-slot.ts` 同一字面量）。 */
export const 远端参数 = '--daluo-remote'

/** 远端入口的环境变量名（`user@host:端口:launchToken`）。 */
export const 远端模式环境变量 = 'DALUO_REMOTE'

/** 解析后的远程入口配置（与 `remote-host.ts` 的 `远程配置` 结构兼容）。 */
export interface 远程入口 {
  目标: string
  远端端口: number
  令牌: string
}

/**
 * 解析 `DALUO_REMOTE=user@host:端口:launchToken`。
 *
 * **格式不完整 ⇒ null（按本地启动）**：与改动前逐字一致（首片只认三段式；坏值不猜测）。
 */
export function 解析远程入口(env: Record<string, string | undefined>): 远程入口 | null {
  const 原文 = env[远端模式环境变量] ?? ''
  if (原文 === '') return null
  const 段 = 原文.split(':')
  if (段.length !== 3) return null
  const 端口 = Number(段[1])
  if (!Number.isInteger(端口) || 端口 <= 0) return null
  return { 目标: 段[0]!, 远端端口: 端口, 令牌: 段[2]! }
}

/**
 * 这次启动是不是「首个窗口直连远端」。
 *
 * **与 `解析远程入口` 同源**：格式坏 ⇒ false（走本地），不会出现「本地 host + 远端标记」的半态。
 */
export function 远程模式(env: Record<string, string | undefined>): boolean {
  return 解析远程入口(env) !== null
}

/** preload 参数里有远端标记吗（窗口槽通过 `additionalArguments` 注入）。 */
export function 是远端参数(argv: readonly string[]): boolean {
  return argv.includes(远端参数)
}

/** 远端模式下尝试切换本机项目/目录时的说明（用户可见）。 */
export const 远端项目切换提示 = '远端窗口不能切换本机项目'

/**
 * 能不能把本机路径发给当前 host（纯函数，`V-09` P1-2/P1-3）。
 *
 * 远端模式的 host 在远端：本机路径对它没有意义（菜单最近项目、Dock 拖入的目录都走这条）。
 */
export function 可切换本机项目(远程: boolean): { ok: true } | { ok: false; message: string } {
  if (远程) return { ok: false, message: 远端项目切换提示 }
  return { ok: true }
}

/**
 * 主窗口要带的 preload 标记参数（`DALUO_REMOTE` 的首个窗口也是远端窗口）。
 * 空数组 = 本地主窗口保持与改动前逐字相同（不写 `additionalArguments`）。
 */
export function 主窗口附加参数(远程: boolean): readonly string[] {
  return 远程 ? [远端参数] : []
}

/**
 * 本机最近项目要不要记这次项目（`V-09` P1-2）：远端模式**不写**——远端根在本机不存在。
 */
export function 可记录本机最近(远程: boolean): boolean {
  return !远程
}
