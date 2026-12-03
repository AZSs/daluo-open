/**
 * 工具组按需激活（`V-07`，spec/tool-groups.md）：`DALUO_TOOL_GROUPS` 的**解析与可见性判定**。
 *
 * 全部是纯函数/不可变结构：配置只在 runner 启动时解析一次，**激活态不在这里**——它来自会话日志
 * 的 fold（`log.state.activatedToolGroups`），本模块只回答「这个组声明里，某个工具属于哪些组」
 * 与「在给定激活集下它可见吗」。两道门（request 过滤 / dispatch 拒绝）读同一份 fold 激活态。
 *
 * **未配置 = undefined ⇒ 零变化**：不注册 `load_tools`、不过滤、请求逐字节不变。
 */
import { createLoadToolsTool } from './tools/load-tools.ts'
import { 规范工具名 } from './tools/names.ts'
import { resolveToolName } from './tool-aliases.ts'
import type { ToolRegistry } from './tool-registry.ts'
import type { EventLog } from '../session/event-log.ts'

export const TOOL_GROUPS_ENV = 'DALUO_TOOL_GROUPS'

/** 组名规则：小写字母开头，允许小写字母/数字/`_`/`-`，最长 32。 */
const 组名规则 = /^[a-z][a-z0-9_-]{0,31}$/u

/** 解析后的工具组声明（不可变；`groups` 保持配置里的组顺序）。 */
export interface ToolGroupsConfig {
  readonly groups: ReadonlyMap<string, readonly string[]>
  /** 这个工具属于哪些组（未分组 ⇒ 空数组）。 */
  组们(toolName: string): readonly string[]
  /**
   * 在给定激活集下可见吗：未分组工具**始终可见**；分组工具**任一所属组激活**即可见（并集）。
   */
  可见(toolName: string, activated: ReadonlySet<string>): boolean
}

/**
 * 解析 `DALUO_TOOL_GROUPS`（JSON object：组名 → 工具名数组）。
 *
 * 失败一律 fail loud 并点名（与 profile 白名单同一条纪律）：
 * - 坏 JSON / 顶层不是对象；
 * - 组名非法（规则见 `组名规则`）；
 * - 重复组名（JSON 允许重复键、后者静默覆盖 —— 这里在 parse 前扫键名，不放过静默丢一组）；
 * - 组值不是「非空字符串数组」；
 * - 工具名不在**装配面已注册集合**里（`knownToolNames`）。
 *
 * `undefined` / 空串 / `{}` ⇒ undefined（未配置 ⇒ 零变化）。**空对象也不注册 `load_tools`**：
 * 没有组可激活的元工具是空壳。
 */
export function 解析工具组(
  raw: string | undefined,
  /**
   * 全量装配目录里的工具名。
   * **传了才校验「工具名存在」**：子会话（验证者/子代理/角色/workflow node）的工具面是**收窄子集**，
   * 拿它当判据会把组里的 `write` 误判成不存在（`V-07` 对抗审查 P0）。校验因此只在
   * `assembleTools`（全量装配目录、任何 restrict 之前）做一次；runner/子 run 只解析结构。
   */
  已知工具?: readonly string[],
): ToolGroupsConfig | undefined {
  const 原文 = (raw ?? '').trim()
  if (原文 === '') return undefined

  // 重复组名：JSON.parse 会把同名键**静默后者覆盖前者**（等于凭空少一组），先扫顶层键名。
  const 组名s: string[] = []
  for (const m of 原文.matchAll(/"((?:[^"\\]|\\.)*)"\s*:/gu)) {
    let 名: unknown
    try {
      名 = JSON.parse(`"${m[1]!}"`)
    } catch {
      continue // 畸形转义交给下面的 JSON.parse 统一报
    }
    if (typeof 名 === 'string') 组名s.push(名)
  }
  const 重复 = 组名s.filter((名, i) => 组名s.indexOf(名) !== i)
  if (重复.length > 0) {
    throw new Error(`${TOOL_GROUPS_ENV} 有重复组名：${[...new Set(重复)].join(' / ')}（JSON 会静默覆盖前一组，不许）`)
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(原文)
  } catch (error) {
    throw new Error(`${TOOL_GROUPS_ENV} 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`)
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${TOOL_GROUPS_ENV} 必须是 JSON 对象（组名 → 工具名数组），得到 ${JSON.stringify(parsed)}`)
  }

  const 已知 = new Set(已知工具 ?? [])
  const 校验工具名 = 已知工具 !== undefined
  const groups = new Map<string, readonly string[]>()
  const 反查 = new Map<string, string[]>()
  const 未知: string[] = []
  for (const [组, 值] of Object.entries(parsed as Record<string, unknown>)) {
    if (!组名规则.test(组)) {
      throw new Error(`${TOOL_GROUPS_ENV} 组名非法：${JSON.stringify(组)}（小写字母开头，只含小写字母/数字/_/-，最长 32）`)
    }
    if (!Array.isArray(值) || 值.some((t) => typeof t !== 'string' || t.trim() === '')) {
      throw new Error(`${TOOL_GROUPS_ENV} 的组 ${JSON.stringify(组)} 必须是「非空工具名数组」`)
    }
    // 名字归一（T-04/T-05）：旧名（`write_file`）、别名（`Task`）、大小写（`Write`）都按装配目录归一；
    // 没有已知目录（子 run 只解析结构）时至少做旧名映射。
    const 工具 = [...new Set((值 as string[]).map((t) => {
      const raw = t.trim()
      return 已知工具 !== undefined ? (resolveToolName(raw, 已知工具) ?? raw) : 规范工具名(raw)
    }))]
    for (const 名 of 工具) {
      if (校验工具名 && !已知.has(名)) {
        未知.push(`${组}:${名}`)
        continue
      }
      const 组们 = 反查.get(名) ?? []
      组们.push(组)
      反查.set(名, 组们)
    }
    groups.set(组, 工具)
  }
  if (未知.length > 0) {
    throw new Error(
      `${TOOL_GROUPS_ENV} 里有不存在的工具名：${未知.join(' / ')}`
      + `（已注册工具：${(已知工具 ?? []).join(', ')}）`,
    )
  }
  if (groups.size === 0) return undefined // `{}` = 没有组可激活 ⇒ 未配置

  return {
    groups,
    组们(toolName: string): readonly string[] {
      return 反查.get(toolName) ?? []
    },
    可见(toolName: string, activated: ReadonlySet<string>): boolean {
      const 组们 = 反查.get(toolName)
      if (组们 === undefined) return true // 未分组工具始终可见
      return 组们.some((g) => activated.has(g))
    },
  }
}

/**
 * **装备工具组**（`V-07`）：解析 `DALUO_TOOL_GROUPS`，配置了就把声明挂到注册表、并注册 `load_tools`。
 *
 * 抽在这里而不是 runner 内联：`runner.ts` 顶在自己的源码预算 ceiling 上；且这段是自包含装配
 * （解析 → 挂声明 → 注册元工具），与 run 的其它逻辑无关。**未配置 ⇒ 什么都不做**（零变化）。
 *
 * 必须在**所有工具注册之后**调用：组里写了不存在的工具名要当场 fail loud（AC-5）。
 */
export function 装配工具组(input: {
  registry: ToolRegistry
  log: EventLog
  annotate: (event: { type: 'tools/activated'; groups: string[] }) => Promise<void>
  raw: string | undefined
}): ToolGroupsConfig | undefined {
  // **不校验工具名**（P0）：这里拿到的 `registry.list()` 可能已被 profile/子代理收窄；
  // 工具名存在性只在 `assembleTools` 的全量装配目录校验一次（`校验工具组目录`）。
  const 工具组 = 解析工具组(input.raw)
  if (工具组 === undefined) return undefined
  // 声明挂注册表：request/dispatch 都从 `ctx.tools` 读（同一份激活态来自 log fold）。
  input.registry.toolGroups = 工具组
  input.registry.register(createLoadToolsTool({
    groups: 工具组.groups,
    activated: () => input.log.state.activatedToolGroups,
    append: (groups) => input.annotate({ type: 'tools/activated', groups: [...groups] }),
  }))
  return 工具组
}

/**
 * **全量装配目录校验**（`V-07` P0 的「只做一次」入口）：在 `assembleTools` 里、任何 restrict
 * 之前调用——子会话/子代理/验证者不会再拿收窄后的工具面去当「存在的工具」判据。
 */
export function 校验工具组目录(raw: string | undefined, knownToolNames: readonly string[]): ToolGroupsConfig | undefined {
  return 解析工具组(raw, knownToolNames)
}

/**
 * **无会话载体的暴露面**（`V-07` 审查 P1-3）：MCP server 没有会话、没有 `load_tools` 激活通道
 * ⇒ 配置了分组时**不暴露分组内工具**（暴露 = 永远不可用）。未分组工具照常暴露；未配置 ⇒ 原样。
 */
export function 无会话暴露面<T extends { name: string }>(
  tools: readonly T[],
  config: ToolGroupsConfig | undefined,
): T[] {
  if (config === undefined) return [...tools]
  return tools.filter((t) => config.组们(t.name).length === 0)
}
