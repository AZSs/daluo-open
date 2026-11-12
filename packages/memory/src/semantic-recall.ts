/**
 * 语义召回层（第 3 刀，`spec/a4-memory.md` 演进节）：把向量相似度接进 `MemoryLog.recallRanked`。
 *
 * **为什么是「同步 rank + 异步 prefetch」而不是 async**：`recallRanked` 被四处**同步**路径调用
 * （runner 两处、cli chat、记忆工具），签名一改就牵动四个装配点。所以本层对外只有一个同步的
 * `rank()`：**算得出来就出序，算不出来返回 `undefined`**，调用方原样退回词法。
 * 真正的网络往返全在 `prefetch()` 里——run 入口按当前 query 预取，用户思考与模型出首个 token
 * 的这段时间就是预取窗口。
 *
 * **没有绝对阈值**（2026-11-12 实测，`qwen3-embedding:8b`）：无关提问对记忆池的余弦首位可达
 * 0.64（「我要写一个新功能」→ changelog-rule 0.637），而真实同义改写的命中只有 0.35
 * （`02-reply-signature` 0.352）——两个分布在余弦空间里**重叠**，「不相关就别注入」判不出来。
 * 因此本层只负责排序，节流交给调用方的注入上限（缺省 5 条，`MAX_AUTO_MEMORY_TURN_FACTS`）。
 * 这条读数同时否掉了「加阈值抑制噪声」的设计分支，别再回来加。
 *
 * **降级是默认路径而不是异常路径**：模型没装、ollama 没起、首轮索引没建好，都只是
 * `rank()` 返回 `undefined`。失败后进冷却（缺省 60s），期间不再打网络——否则每轮请求都付一次
 * 连接超时的代价。冷却与失败数都从 `status()` 读得到，装配方可据此如实告知（不静默）。
 */

/** 向量化器：实现方负责超时与重试策略，抛错即视为**本次不可用**。 */
export interface Vectorizer {
  /** 批量 embed。返回顺序必须与入参一一对应。 */
  embed(texts: readonly string[]): Promise<readonly (readonly number[])[]>
}

export interface SemanticRecallOptions {
  embed: Vectorizer
  /** query 向量缓存条数（LRU）。真实对话里 query 每次都不同，缓存只为「同一轮被查多次」提速。 */
  queryCacheSize?: number
  /** 一次失败后的冷却毫秒数：期间 `rank()` 一律返回 `undefined`，不再打网络。 */
  cooldownMs?: number
  now?: () => number
}

export interface SemanticRecallStatus {
  /** 索引是否已就绪（就绪后 `rank()` 才可能返回次序）。 */
  ready: boolean
  /** 已建立向量的事实条数。 */
  indexed: number
  /** 已缓存向量的 query 条数。 */
  queries: number
  /** 累计失败次数。 */
  failures: number
  /** 是否处于失败冷却中。 */
  cooling: boolean
}

export interface SemanticRecallLayer {
  /**
   * 给候选事实排**语义序**。返回 key 数组（顺序即相关度降序，含全部候选）。
   * 返回 `undefined` = 本层此刻给不出序（未就绪 / 冷却中 / 向量缺失），调用方退回词法。
   */
  rank(query: string, candidates: readonly { key: string; content: string }[]): string[] | undefined
  /** 异步预取：把 query 向量与事实索引备好。**不抛错、不阻塞**。 */
  prefetch(query: string, candidates?: readonly { key: string; content: string }[]): void
  status(): SemanticRecallStatus
}

/** 候选事实的最小形状（与 `MemoryFact` 的结构子集相容，避免本文件 import 具体类型）。 */
export interface RecallCandidate {
  key: string
  content: string
}

interface 索引条目 {
  /** 建立向量时的正文；正文变了就重建（记忆会被 supersede 改写）。 */
  text: string
  vec: readonly number[]
}

const 缺省缓存条数 = 8
const 缺省冷却毫秒 = 60_000
/** 一批 embed 多少条：与离线探针一致，也让 ollama 端的批处理开销摊得开。 */
const 批大小 = 16

function 余弦(a: readonly number[], b: readonly number[]): number {
  const n = Math.min(a.length, b.length)
  let 点 = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < n; i += 1) {
    点 += a[i]! * b[i]!
    na += a[i]! * a[i]!
    nb += b[i]! * b[i]!
  }
  return na === 0 || nb === 0 ? 0 : 点 / Math.sqrt(na * nb)
}

export function createSemanticRecall(opts: SemanticRecallOptions): SemanticRecallLayer {
  const 嵌入器 = opts.embed
  const 缓存上限 = opts.queryCacheSize ?? 缺省缓存条数
  const 冷却毫秒 = opts.cooldownMs ?? 缺省冷却毫秒
  const now = opts.now ?? Date.now

  const 事实索引 = new Map<string, 索引条目>()
  const query缓存 = new Map<string, readonly number[]>()
  /** 串行队列：同一时刻只打一个 embed 请求，避免首轮同时触发「建索引 + 多 query」把 ollama 打满。 */
  let 队列: Promise<void> = Promise.resolve()
  let 冷却到 = 0
  let 失败数 = 0

  function 记失败(): void {
    失败数 += 1
    冷却到 = now() + 冷却毫秒
  }

  function 取query(q: string): readonly number[] | undefined {
    const v = query缓存.get(q)
    if (v !== undefined) {
      // 触碰即刷新 LRU 位置（Map 保持插入序）
      query缓存.delete(q)
      query缓存.set(q, v)
    }
    return v
  }

  function 存query(q: string, v: readonly number[]): void {
    query缓存.delete(q)
    query缓存.set(q, v)
    while (query缓存.size > 缓存上限) {
      const 最老 = query缓存.keys().next().value
      if (最老 === undefined) break
      query缓存.delete(最老)
    }
  }

  /** 把任务挂到串行队列尾部；失败只记状态，不冒泡（预取失败不该影响任何主流程）。 */
  function 排队(task: () => Promise<void>): void {
    const 下一个 = 队列.then(() => {
      if (now() < 冷却到) return // 冷却中：已在排队的任务也直接放弃
      return task()
    })
    队列 = 下一个.catch(() => 记失败())
  }

  /** 补建缺失/过期的向量。`缺` 由调用方算好，避免重复遍历。 */
  function 补建(缺: readonly RecallCandidate[]): void {
    if (缺.length === 0) return
    排队(async () => {
      for (let i = 0; i < 缺.length; i += 批大小) {
        const 片 = 缺.slice(i, i + 批大小)
        const 向量 = await 嵌入器.embed(片.map((c) => c.content))
        片.forEach((c, j) => {
          const v = 向量[j]
          if (v !== undefined) 事实索引.set(c.key, { text: c.content, vec: v })
        })
      }
    })
  }

  function 预取query(q: string): void {
    if (q === '') return
    if (query缓存.has(q)) return
    排队(async () => {
      const 向量 = await 嵌入器.embed([q])
      const v = 向量[0]
      if (v !== undefined) 存query(q, v)
    })
  }

  function 缺哪些(candidates: readonly RecallCandidate[]): RecallCandidate[] {
    return candidates.filter((c) => 事实索引.get(c.key)?.text !== c.content)
  }

  return {
    rank(query, candidates): string[] | undefined {
      const q = query.trim()
      if (q === '' || candidates.length === 0) return undefined
      if (now() < 冷却到) return undefined
      const qv = 取query(q)
      if (qv === undefined) {
        // 没 query 向量：顺手排一次预取（下一轮就绪），本轮交给词法
        预取query(q)
        补建(缺哪些(candidates))
        return undefined
      }
      const 缺 = 缺哪些(candidates)
      if (缺.length > 0) {
        补建(缺)
        return undefined
      }
      const 打分 = candidates.map((c) => ({ key: c.key, score: 余弦(qv, 事实索引.get(c.key)!.vec) }))
      return 打分.sort((a, b) => b.score - a.score).map((s) => s.key)
    },

    prefetch(query, candidates): void {
      const q = query.trim()
      if (q === '') return
      if (now() >= 冷却到) 预取query(q)
      if (candidates !== undefined) 补建(缺哪些(candidates))
    },

    status(): SemanticRecallStatus {
      return {
        ready: 事实索引.size > 0 && query缓存.size > 0,
        indexed: 事实索引.size,
        queries: query缓存.size,
        failures: 失败数,
        cooling: now() < 冷却到,
      }
    },
  }
}
