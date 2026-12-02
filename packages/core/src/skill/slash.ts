/**
 * 技能作为**斜杠命令**（`/code-review --fix`）：解析 + 提示词改写。
 *
 * 为什么是改写而不是宿主动作：斜杠命令在 CLI/TUI 里走的是「宿主动作」通道（命令执行、不回模型）。
 * 技能恰恰相反——它要**进入模型回合**（加载正文、跑钩子、调工具）。所以 `/code-review x` 的正确语义
 * 是「把这一行换成一句让模型调用该技能的提示词」，而不是宿主动作。
 *
 * 命令名冲突时**宿主命令优先**：`/help`、`/model` 这些不能被同名技能顶掉（用户敲 `/model` 期望换模型，
 * 不是加载一个叫 model 的技能）。调用方负责先查宿主命令表。
 */
import { 斜杠可见的 } from './invocation-flags.ts'
import type { SkillCandidate } from './provider.ts'

/** 命令表里的一行（形状对齐 CLI 的 `SlashCommand`：name/args/describe）。 */
export interface 技能命令行 {
  readonly name: string
  readonly args?: string
  readonly describe: string
}

const 描述上限 = 80

/** 从技能候选里取「可斜杠触发」的那部分（`user-invocable` 为真的）。 */
export function 技能命令们(候选: readonly SkillCandidate[]): readonly 技能命令行[] {
  return 斜杠可见的(候选).map((c) => {
    const d = c.description.replace(/\s+/g, ' ').trim()
    return {
      name: c.name,
      // 技能参数是自由文本（力度档 / PR 号 / 路径），给个通用占位而不是编具体语法
      args: '[参数…]',
      describe: d.length > 描述上限 ? `${d.slice(0, 描述上限)}…` : d,
    }
  })
}

export interface 技能行 {
  readonly name: string
  readonly args: string
}

const 命令形 = /^([a-z][a-z0-9-]*)(?:[ \t]+([\s\S]*))?$/

/** 解析 `/name args…`（不是斜杠行 / 名字形态不对 ⇒ undefined）。 */
export function 解析技能行(line: string): 技能行 | undefined {
  if (!line.startsWith('/')) return undefined
  const m = 命令形.exec(line.slice(1))
  if (m === null) return undefined
  return { name: m[1]!, args: (m[2] ?? '').trim() }
}

/**
 * 把一条技能斜杠行改写成提示词。
 *
 * 要求模型**调用该技能**（而不是照着技能名猜该干什么），并把参数原样带上——技能钩子会按参数拼段落。
 */
export function 技能提示词Of(name: string, args: string): string {
  return args === ''
    ? `使用 ${name} 技能执行这次任务。`
    : `使用 ${name} 技能执行这次任务。参数：${args}`
}

/** 这行是不是「某个可斜杠技能」的调用（调用方已排除宿主命令）。 */
export function 是技能命令(候选: readonly SkillCandidate[], line: string): 技能行 | undefined {
  const 解析 = 解析技能行(line)
  if (解析 === undefined) return undefined
  return 斜杠可见的(候选).some((c) => c.name === 解析.name) ? 解析 : undefined
}

/**
 * 把一行输入按「是否命中可斜杠技能」改写：命中 ⇒ 提示词；否则原样返回。
 *
 * 四个入口（chat/TUI/headless/server）共用这一处，避免各写一遍判定后漂移。
 */
export function 改写技能行(line: string, 候选: readonly SkillCandidate[]): string {
  const 解析 = 解析技能行(line)
  if (解析 === undefined) return line
  return 是技能命令(候选, line) === undefined ? line : 技能提示词Of(解析.name, 解析.args)
}
