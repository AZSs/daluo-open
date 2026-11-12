/**
 * 自动相关记忆的注入面（从 `runner.ts` 的 `RunInput` 抽出）。
 *
 * **为什么单独一个文件**：runner.ts 已顶在源码预算 ceiling 上（1313 行，只降不升），
 * 第 3 刀（语义召回）要往 `autoRecall` 里加 `prefetchRecall`，加在 runner 里必然超线。
 * 这段是**纯类型声明**、零运行时逻辑，搬出来既满足棘轮，也让「记忆注入面」有个可读的落点
 * ——它本来就是跨包契约（实现在 @daluo/memory，core 按层序只认结构）。
 *
 * **结构化而非 import**：`recallRanked` 第 4 参是人格过滤，具体实现在 @daluo/memory 的
 * `PersonaFilter`，core 不 import 它——结构即契约，两边漂移时这里先红（同 MemberRunStatus 的口径）。
 */
import type { RecalledFact } from './context-block.ts'

/** 记忆 store 的注入形状（鸭子类型；@daluo/memory 的 MemoryLog 结构上满足它）。 */
export interface AutoRecallStore {
  recallRanked(
    query: string,
    memoryType?: 'user' | 'feedback' | 'project' | 'reference',
    includeHistory?: boolean,
    personaFilter?: { persona?: string },
  ): readonly RecalledFact[]
  /**
   * 语义召回预取（第 3 刀，**可选**）：run 入口在进 scheduler 前调一次，把这一轮 query 的向量备好
   * ——`recallRanked` 是同步的，网络只能提前发。不实现即无操作（纯词法路径，与第 3 刀之前一致）。
   */
  prefetchRecall?(query: string): void
}

/** `RunInput.autoRecall`：装配方注入记忆 store，request 以当前提问为 query 取 top-N。 */
export interface AutoRecallInput {
  store: AutoRecallStore
  /** 每轮注入条数上限（缺省 5）。 */
  limit?: number
  /** 会话级去重/预算状态（chat 传同一对象实现跨轮去重与累计预算；缺省每 run 新建）。 */
  session?: { injected: Set<string>; used: number }
  /** 授权判定（与 autoExtract 同形）：撤销 projects ⇒ 自动注入整段跳过；缺省 = 不设闸（零回归）。 */
  authorization?: (scope: 'projects' | 'global') => { allowed: boolean; reason?: string }
}
