/**
 * 技能的**调用面**声明（`spec/builtin-skills.md` §2）：一个技能对谁可见。
 *
 * 字段来自 frontmatter，语义按 CC 的既有口径：
 *
 * - `user-invocable: false` —— 不进斜杠命令表（`skill/slash.ts` 的 `技能命令们` 是它的消费者）；
 * - `disable-model-invocation: true` —— **不进模型侧清单**（listing / 工具说明），但显式按名调用仍可加载
 *   （用户写在 `skills:` 白名单里、或斜杠触发）。它管的是「别让模型自己挑到」，不是「不许用」。
 *
 * **为什么只在消费者处过滤、不在注册表里裁**：注册表回答的是「有哪些技能」，不是「谁看得见」。
 * 把它裁在注册表里，白名单/斜杠/显式调用就会各有一份口径，迟早漂。
 */
import type { SkillCandidate, SkillMetadata } from './provider.ts'

export interface SkillInvocationFlags {
  /** 模型侧清单是否列出（`disable-model-invocation: true` ⇒ false）。 */
  readonly modelVisible: boolean
  /** 斜杠命令表是否列出（`user-invocable: false` ⇒ false）。 */
  readonly userInvocable: boolean
}

const 真值 = new Set(['true', '1', 'on', 'yes'])
const 假值 = new Set(['false', '0', 'off', 'no'])

/** 读一个布尔声明；缺失 / 空 / 认不出的值一律回落缺省（声明面按「坏形状当没写」，与 `skillDeclarationsOf` 同口径）。 */
function 布尔声明(metadata: SkillMetadata | undefined, 键: string, 缺省: boolean): boolean {
  const raw = metadata?.[键]
  const v = (typeof raw === 'string' ? raw : Array.isArray(raw) ? raw[0] : undefined)?.trim().toLowerCase()
  if (v === undefined || v === '') return 缺省
  if (真值.has(v)) return true
  if (假值.has(v)) return false
  return 缺省
}

export function skillInvocationFlagsOf(metadata: SkillMetadata | undefined): SkillInvocationFlags {
  return {
    modelVisible: !布尔声明(metadata, 'disable-model-invocation', false),
    userInvocable: 布尔声明(metadata, 'user-invocable', true),
  }
}

/** 模型侧清单可见的那部分（listing / 工具说明用）。 */
export function 模型可见的(候选: readonly SkillCandidate[]): readonly SkillCandidate[] {
  return 候选.filter((c) => skillInvocationFlagsOf(c.metadata).modelVisible)
}

/** 斜杠命令表里列出的那部分（消费者：`skill/slash.ts`）。 */
export function 斜杠可见的(候选: readonly SkillCandidate[]): readonly SkillCandidate[] {
  return 候选.filter((c) => skillInvocationFlagsOf(c.metadata).userInvocable)
}
