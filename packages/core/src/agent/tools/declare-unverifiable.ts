/**
 * declare_unverifiable 工具（spec/a2-plan-goal.md A2b-4 补充：结构化豁免通道）。
 *
 * **为什么需要它**：A2b-4 把「自述未验证」从免责变成待办，但当时只有**文本匹配**一种判据——
 * 判不出「确实无法验证（缺 key/无网络/无对照样本）」与「懒得验证」的区别。两条路都不对：
 * ①只按文本拦 → 逼模型**删掉诚实的保留意见**（用说谎换绿灯）；②只按文本放 → 等于免责。
 * 所以开出这条**结构化**通道：模型必须把「是什么、为什么不可验证、试过什么」写成结构化字段，
 * harness 显式接受并把声明记进会话（可审计），**不靠猜文本**。
 *
 * **它不是免死金牌**：声明只在「本轮没有可执行验证手段」这一类判据上生效
 * （`unverifiedClaimed`）；**改过文件却没有成功验证**、**没有独立验证** 这两条不受豁免
 * （那条路的诚实出口是 `goal update status=blocked`——显式承认没干完，而不是声称完成）。
 */
import type { Tool } from '../tool.ts'
import { DECLARE_UNVERIFIABLE } from './names.ts'

/** 不可验证的**结构化分类**（枚举而非自由文本：便于审计与统计，也逼模型选一个而不是含糊其辞）。 */
export const UNVERIFIABLE_CATEGORIES = [
  'missing-credential', // 缺凭证（API key / token / 账号）
  'no-network', // 无网络或目标不可达
  'environment', // 本机/当前平台不具备（如 Linux only、缺系统依赖）
  'no-baseline', // 没有对照样本/基线可比
  'no-means', // 项目没有任何可执行的验证手段（无测试/无构建/未装依赖）
  'out-of-scope', // 该主张超出本轮任务范围
] as const

export type UnverifiableCategory = (typeof UNVERIFIABLE_CATEGORIES)[number]

export interface UnverifiableDeclaration {
  /** 哪一条主张/事实无法验证。 */
  what: string
  /** 为什么不可验证（具体原因，不是「没法验证」四个字）。 */
  why: string
  /** 结构化分类。 */
  category: UnverifiableCategory
  /** 试过什么；没试就说明为什么没试（防「没试就声明不了」）。 */
  attempted: string
}

export const MIN_WHY_CHARS = 20
export const MIN_ATTEMPTED_CHARS = 8
const MAX_WHAT_CHARS = 200
const MAX_TEXT_CHARS = 2000

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * 校验并归一化声明（**唯一入口**：工具与 guard 的解析共用同一套规则，
 * 防「工具放行但守卫不认」或反之）。
 */
export function normalizeDeclaration(input: unknown): { declaration: UnverifiableDeclaration } | { error: string } {
  const rec = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>
  const what = text(rec.what)
  const why = text(rec.why)
  const attempted = text(rec.attempted)
  const category = text(rec.category)
  if (what.length < 4) return { error: 'what 必填且要具体（哪一条主张/事实无法验证，≥4 字符）' }
  if (what.length > MAX_WHAT_CHARS) return { error: `what 过长（${what.length} > ${MAX_WHAT_CHARS}）` }
  if (!(UNVERIFIABLE_CATEGORIES as readonly string[]).includes(category)) {
    return { error: `category 必须是以下之一：${UNVERIFIABLE_CATEGORIES.join(' / ')}` }
  }
  if (why.length < MIN_WHY_CHARS) return { error: `why 太短（≥${MIN_WHY_CHARS} 字符）——要写具体原因，不是「没法验证」` }
  if (why.length > MAX_TEXT_CHARS) return { error: `why 过长（${why.length} > ${MAX_TEXT_CHARS}）` }
  if (attempted.length < MIN_ATTEMPTED_CHARS) {
    return { error: `attempted 太短（≥${MIN_ATTEMPTED_CHARS} 字符）——试过什么？没试就说明为什么没试` }
  }
  if (attempted.length > MAX_TEXT_CHARS) return { error: `attempted 过长（${attempted.length} > ${MAX_TEXT_CHARS}）` }
  return { declaration: { what, why, category: category as UnverifiableCategory, attempted } }
}

/** 渲染给模型/人看的确认行（结构化字段另附，供 harness 读取）。 */
export function renderDeclaration(d: UnverifiableDeclaration): string {
  return `已登记不可验证声明（${d.category}）：${d.what}\n原因：${d.why}\n已尝试：${d.attempted}`
}

export function createDeclareUnverifiableTool(): Tool {
  return {
    name: DECLARE_UNVERIFIABLE,
    // 只 append 一条工具结果（会话元数据），无外部副作用——与 goal/todo/plan 同列
    readOnly: true,
    description:
      '登记一条**无法验证**的主张（结构化豁免通道）：确实跑不了验证时（缺凭证/无网络/环境不支持/无对照样本/项目无可执行验证手段/超出本轮范围）'
      + '用它写明 what（哪条主张）＋ category（分类）＋ why（具体原因）＋ attempted（试过什么；没试就说明为什么没试）。'
      + '**它只在「本轮没有可执行验证手段」这类判据上生效**——改过文件却没有成功验证、或没有独立验证，都不因此豁免'
      + '（那种情况该用 goal update status=blocked 显式承认没干完）。声明不是免死金牌，它会被记进会话供人核对。',
    parameters: {
      type: 'object',
      properties: {
        what: { type: 'string', description: '哪一条主张/事实无法验证（具体，≤200 字符）' },
        category: { type: 'string', enum: [...UNVERIFIABLE_CATEGORIES], description: '不可验证的分类' },
        why: { type: 'string', description: `为什么不可验证（具体原因，≥${MIN_WHY_CHARS} 字符）` },
        attempted: { type: 'string', description: `试过什么；没试就说明为什么没试（≥${MIN_ATTEMPTED_CHARS} 字符）` },
      },
      required: ['what', 'category', 'why', 'attempted'],
    },
    async run(input) {
      const result = normalizeDeclaration(input)
      if ('error' in result) return { kind: 'error', message: `${DECLARE_UNVERIFIABLE}: ${result.error}` }
      return { kind: 'success', output: { declared: result.declaration, rendered: renderDeclaration(result.declaration) } }
    },
  }
}
