/**
 * 记忆事实的**时间口径**（内核唯一一份）：语义时间 + 给模型看的年龄。
 *
 * 为什么年龄要进注入文本（`G4-53`）：自动召回此前只给模型 `key: content`，**时间是丢掉的**——
 * 一条 2026-09 的约定和一条上周的约定在模型眼里同样新。而 `recallRanked` 的打分是
 * `命中分 × confidence`，`ts`/`validFrom` **完全不参与**，于是「哪条更可能已经过时」这个判断
 * 模型没有任何输入可依。年龄进文本解决的是**判断**，不是排序（排序另说）。
 *
 * 口径对齐 claudecode 的 memdir：它注入时把文件 mtime 翻成 `47 days ago`，理由是
 * **模型不擅长日期算术**——给绝对日期（`2026-09-24`）它得先减今天，给 `47 天前` 它直接比大小。
 */

/**
 * 召回结果的**结构契约**（runner / scheduler / request-step 三处共用一份声明）。
 *
 * 时间两个字段都可选：只要 `key`/`content` 的实现（测试里的假 store、只读投影）仍能接上，
 * 缺时间就不显示年龄——**不编造**年龄比编一个准。
 */
export interface RecalledFact {
  key: string
  content: string
  /** 落盘时刻（ISO）。 */
  ts?: string
  /** 语义时间（回填场景下早于 `ts`）。 */
  validFrom?: number
}

/**
 * 该事实的「语义时间」：显式 `validFrom` 优先（回填场景），否则用落盘时刻。
 *
 * **唯一一份**：`@daluo/memory` 的覆盖判定（`pickMemoryWinner`）与这里的年龄显示都读它——
 * 口径分家会出现「覆盖按 A 判、年龄按 B 显」这种自相矛盾的读数。
 */
export function 语义时间(fact: { validFrom?: number; ts: string }): number {
  return fact.validFrom ?? Date.parse(fact.ts)
}

const 一天 = 86_400_000

/**
 * 年龄的人话形式：`今天` / `昨天` / `47 天前` / `2 个月前` / `1 年前`（粒度刻意粗）。
 *
 * 粗粒度不只是为了好看：注入块按**逐字**去重（`shouldInjectContext`），秒级时间戳会让块每轮都变、
 * 每轮追加一条 `context/injected` 并炸掉前缀缓存。会话内同一个 key 只注入一次，所以「天」这粒度
 * 在会话里恒定。
 *
 * 未来时间（时钟漂移 / 回填写错）不报负数，一律 `今天`；解析不出的 `ts` 返回 `undefined`（不显示）。
 */
export function formatMemoryAge(at: number, now: number = Date.now()): string | undefined {
  if (!Number.isFinite(at)) return undefined
  const 天 = Math.floor((now - at) / 一天)
  if (天 <= 0) return '今天'
  if (天 === 1) return '昨天'
  if (天 < 60) return `${天} 天前`
  if (天 < 365) return `${Math.floor(天 / 30)} 个月前`
  return `${Math.floor(天 / 365)} 年前`
}

/** 注入/检索文本里的年龄后缀（空串 = 不显示；调用方直接模板拼接即可）。 */
export function 记忆年龄后缀(fact: { ts?: string; validFrom?: number }, now: number = Date.now()): string {
  const ts = fact.ts
  const at = fact.validFrom ?? (ts === undefined ? undefined : Date.parse(ts))
  if (at === undefined || !Number.isFinite(at)) return ''
  const 年龄 = formatMemoryAge(at, now)
  return 年龄 === undefined ? '' : `（${年龄}记录）`
}
