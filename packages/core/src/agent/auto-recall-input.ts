/**
 * 自动相关记忆的注入面（从 `runner.ts` 的 `RunInput` 抽出）。
 *
 * **为什么单独一个文件**：runner.ts 顶在源码预算 ceiling 上（只降不升）。这段是**纯类型声明**、
 * 零运行时逻辑，搬出来既满足棘轮，也让「记忆注入面」有个可读的落点——它本来就是跨包契约
 * （实现在 @daluo/memory，core 按层序只认结构）。
 *
 * **结构化而非 import**：`recallRanked` 第 4 参是人格过滤，具体实现在 @daluo/memory 的
 * `PersonaFilter`，core 不 import 它——结构即契约，两边漂移时这里先红（同 MemberRunStatus 的口径）。
 */
import { MAX_AUTO_MEMORY_TURN_FACTS, type RecalledFact } from './context-block.ts'

/** 记忆 store 的注入形状（鸭子类型；@daluo/memory 的 MemoryLog 结构上满足它）。 */
export interface AutoRecallStore {
  recallRanked(
    query: string,
    memoryType?: 'user' | 'feedback' | 'project' | 'reference',
    includeHistory?: boolean,
    personaFilter?: { persona?: string },
  ): readonly RecalledFact[]
  /**
   * 记忆索引文本（**可选**，实现即常驻目录；见 `@daluo/memory` 的 `memory-index.ts`）。
   *
   * 与 `recallRanked` 相反：**不要 query**，返回「库里有什么」——词法召回的盲区（换个词就零命中）
   * 只能靠让模型看见目录来补。返回 `''` = 空库，调用方据此不推空块。
   */
  indexText?(opts?: { personaFilter?: { persona?: string } }): string
  /**
   * **命中记账**（`P1-g`，可选）：把这次真正注入的 key 追加进记忆日志（`memory/hit`）。
   * 缺省 = 不记（旧装配零回归）。实现方应吞错——记账是遥测，不该让读路径失败。
   */
  recordHits?(keys: readonly string[]): void | Promise<void>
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

/**
 * 索引读取器（装配给 scheduler 的 `ctx.memoryIndex`）：内置授权短路与人格过滤。
 *
 * 放在这里而不是 runner.ts，理由同文件头（runner 顶在预算 ceiling 上）；它本身也只有几行。
 * 授权短路与 `autoRecall` 同一条判据——撤销后自动**读**也要停，否则工具面被拒、注入照常发生。
 */
export function memoryIndexReader(
  input: AutoRecallInput | undefined,
  personaId: string | undefined,
): (() => string) | undefined {
  const read = input?.store.indexText
  if (read === undefined) return undefined
  return () => (input!.authorization?.('projects').allowed === false ? '' : read.call(input!.store, { personaFilter: { persona: personaId } }))
}

/** scheduler ctx 上记忆相关的四个字段（`buildAutoRecall` 的产物，直接展开进 ctx）。 */
export interface AutoRecallWiring {
  autoRecall: (query: string) => readonly RecalledFact[]
  autoRecallLimit: number
  memorySession: { injected: Set<string>; used: number }
  memoryIndex?: () => string
  /** 命中记账（`P1-g`）：`request-step` 的注入面在**真正注入**后调用；不阻断注入。 */
  recordMemoryHits?: (keys: readonly string[]) => void
}

/**
 * 把 `RunInput.autoRecall` 装配成 scheduler ctx 要的形态（run 入口调一次）。
 *
 * **为什么整段搬出 runner**：这里是「注入面」的完整定义——召回闭包（含授权短路与人格过滤）、
 * 每轮上限、会话态、常驻索引。runner 只剩一句调用，且它顶在源码预算 ceiling 上。
 *
 * `undefined` = 装配方没开自动召回（本次 run 整段不注入，零回归）。
 */
export function buildAutoRecall(input: AutoRecallInput | undefined, personaId: string | undefined): AutoRecallWiring | undefined {
  if (input === undefined) return undefined
  const memoryIndex = memoryIndexReader(input, personaId)
  // 命中记账（P1-g）：包一层吞错——记账失败绝不能把注入带崩（遥测 vs 真相的边界）
  const 记命中 = input.store.recordHits
  const recordMemoryHits = 记命中 === undefined
    ? undefined
    : (keys: readonly string[]): void => {
        try {
          void Promise.resolve(记命中.call(input.store, keys)).catch(() => undefined)
        } catch {
          /* 吞：命中记账失败不影响注入 */
        }
      }
  return {
    // 返回全量——去重（filter injected）与 limit 都在 request-step 做（先 filter 后 slice，防 top-N 全命中不回填）
    autoRecall: (query: string): readonly RecalledFact[] => {
      // 撤销后自动读也要停：否则工具/自动写入被拒，注入仍照常发生。
      if (input.authorization?.('projects').allowed === false) return []
      // **人格记忆隔离**：缺省人格（personaId undefined）只召回公共记忆；人格会话召回公共 + 自己的。
      return input.store.recallRanked(query, undefined, false, { persona: personaId })
    },
    autoRecallLimit: input.limit ?? MAX_AUTO_MEMORY_TURN_FACTS,
    memorySession: input.session ?? { injected: new Set<string>(), used: 0 },
    ...(memoryIndex ? { memoryIndex } : {}),
    ...(recordMemoryHits !== undefined ? { recordMemoryHits } : {}),
  }
}
