/**
 * 权限选项（`spec/permission-response.md` 决策 1）：**效果预置在选项里**——呈现方回 `optionId` 即可，
 * 不必知道 `allow-session` 是什么意思（对齐 `ZCode/.../zcode-protocol/index.ts:589-597`
 * 的 `zcodePermissionOptionSchema`）。
 *
 * **为什么单独一个文件**：`session/event/schema.ts` 已触到自己的行数天花板（`spec/source-budget.md`
 * 的只降不升），而这块是**自足**的契约叶子——只依赖 zod、不引用同目录任何别的 schema。
 * 拆出来是治本的分法（按契约边界切），不是为了凑行数把两个不相干的定义挤在一起。
 *
 * `effect` 是**四条**放行方向 + 拒的判别联合：混成一个 `allow` 就再也分不出「这个按钮的语义是什么」。
 * `allow-persist`（刀67b）多带一个 `rule`——**这一档要写进设置的那条规则**，形状逐字对齐
 * `agent/permission-rules.ts` 的 `PermissionRule`（这里内联而不 import：本文件只依赖 zod，
 * 是契约的单一来源，不跟着实现模块的依赖走）。
 */
import { z } from 'zod'

export const PermissionRuleSchema = z.object({
  action: z.enum(['allow', 'deny']),
  tool: z.string(),
  prefix: z.string().optional(),
})

export const PermissionOptionSchema = z.object({
  optionId: z.enum(['allow-once', 'allow-session', 'allow-persist', 'modify', 'deny']),
  label: z.string(),
  description: z.string().optional(),
  effect: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('allow') }),
    z.object({ kind: z.literal('allow-session') }),
    z.object({ kind: z.literal('allow-persist'), rule: PermissionRuleSchema }),
    z.object({ kind: z.literal('modify') }),
    z.object({ kind: z.literal('deny') }),
  ]),
})
