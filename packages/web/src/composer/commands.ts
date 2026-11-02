/**
 * 斜杠命令菜单（旧 `page.js:4502-4542` + `4788-4830`）的纯逻辑：
 * 从光标位置判「是不是在敲命令名」、过滤候选、选中后往输入框里填什么。
 *
 * 与 `@` 弹层同族：候选来自 `GET /commands`（一次拉取后缓存——命令集是装配期的东西），
 * 插入的是**命令名**（参数由用户接着写，不替他决定）。
 */
import { activeCmdName } from '../core/slash.ts'

import type { CommandInfo } from '../lib/types.ts'

/** 光标处正在敲的命令名（行首 `/` + 名字形态）；不在命令位置返回 null。 */
export function commandQueryAt(value: string, caret: number): string | null {
  const head = value.slice(0, Math.max(0, Math.min(caret, value.length)))
  const line = head.split('\n').pop() ?? ''
  return activeCmdName(line) as string | null
}

/** 候选过滤：名字前缀匹配（大小写敏感——命令名规定是小写字母/数字/连字符）。 */
export function filterCommands(all: readonly CommandInfo[], query: string): CommandInfo[] {
  return all.filter((command) => command.name.indexOf(query) === 0)
}

/** 选中一条命令：整行替换成 `/名字 `，光标放到末尾（旧页 `acceptCmd` 的原样行为）。 */
export function completeCommand(name: string): { value: string; caret: number } {
  const value = `/${name} `
  return { value, caret: value.length }
}

/** `GET /commands` 回包 → 候选项；只认 `{commands: [{name, description?}]}`，形状不对就是空列表。 */
export function mapCommands(payload: unknown): CommandInfo[] {
  if (typeof payload !== 'object' || payload === null) return []
  const raw = (payload as { commands?: unknown }).commands
  if (!Array.isArray(raw)) return []
  const out: CommandInfo[] = []
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) continue // 坏条目跳过（不读 null 上的字段）
    const item = entry as { name?: unknown; description?: unknown }
    if (typeof item.name !== 'string' || item.name === '') continue
    out.push({
      name: item.name,
      ...(typeof item.description === 'string' ? { description: item.description } : {}),
    })
  }
  return out
}
