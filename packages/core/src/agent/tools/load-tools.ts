/**
 * `load_tools` 元工具（`V-07`，spec/tool-groups.md 决策 3）：**仅当配置了工具组时注册**。
 *
 * 激活不是进程内开关：本工具成功时经会话 annotator 追加 `tools/activated` 事件；下一轮 request 从
 * fold 读激活态过滤工具面（可见即已记录）。**本轮不会临时出现**——描述里如实写清。
 */
import type { Tool } from '../tool.ts'
import { LOAD_TOOLS } from './names.ts'

export interface LoadToolsDeps {
  /** 配置里的组声明（组名 → 工具名）。 */
  readonly groups: ReadonlyMap<string, readonly string[]>
  /** 当前激活态（**来自 fold**：`log.state.activatedToolGroups`）。 */
  activated: () => readonly string[]
  /** 落激活事件（走 runner 的 annotator：保证 seq 串行、且与 tool-call 的其它事件同一条链）。 */
  append: (groups: readonly string[]) => Promise<void>
}

export function createLoadToolsTool(deps: LoadToolsDeps): Tool {
  const 可用 = [...deps.groups.keys()]
  return {
    name: LOAD_TOOLS,
    description:
      '激活工具组：这些组里的工具**在下一轮请求才会出现在工具面**（本轮不会临时出现）。'
      + '参数 groups 是组名数组；未知组会报错并列出可用组。只能在已配置的工具组里选择。',
    parameters: {
      type: 'object',
      properties: {
        groups: {
          type: 'array',
          items: { type: 'string' },
          description: `要激活的组名（可用：${可用.join(' / ')}）`,
        },
      },
      required: ['groups'],
    },
    // 只追加会话事件、不改外部世界（与 goal/todo 这类元数据工具同口径）。
    readOnly: true,
    async run(input) {
      const 原始 = (input as { groups?: unknown }).groups
      if (!Array.isArray(原始) || 原始.some((g) => typeof g !== 'string' || g.trim() === '')) {
        return { kind: 'error', message: `${LOAD_TOOLS}: groups 必须是非空字符串数组（可用组：${可用.join(' / ')}）` }
      }
      const 请求 = [...new Set((原始 as string[]).map((g) => g.trim()))]
      const 未知 = 请求.filter((g) => !deps.groups.has(g))
      if (未知.length > 0) {
        return { kind: 'error', message: `${LOAD_TOOLS}: 未知组 ${未知.join(' / ')}（可用组：${可用.join(' / ')}）` }
      }
      const 已有 = new Set(deps.activated())
      const 新增 = 请求.filter((g) => !已有.has(g))
      // **空增量不写**：重复激活同一组不重复落事件（幂等）。
      if (新增.length > 0) await deps.append(新增)
      const 已激活 = 请求.filter((g) => 已有.has(g))
      const 行 = [
        ...(新增.length > 0 ? [`已激活：${新增.join(' / ')}（这些组的工具在**下一轮**请求才可见）`] : []),
        ...(已激活.length > 0 ? [`已是激活态：${已激活.join(' / ')}`] : []),
      ]
      return { kind: 'success', output: `${LOAD_TOOLS}: ${行.join('；') || '没有变化'}` }
    },
  }
}
