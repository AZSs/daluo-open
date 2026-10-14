/**
 * 同步热路径的**慢操作探针**（`G8-31`，`spec/perf-probe.md`）。
 *
 * **缺陷对象**：会话一大，`JSON.stringify(历史)` / 深拷贝 / 同步写盘会把主线程卡住数秒，而
 * `agent/stall-watchdog.ts` 只能报「**停顿**」——它知道**卡了**，说不出**卡在哪**。归因信息本来就在
 * 调用栈里，缺的是一个「只在真慢时才付代价」的探针。
 *
 * **参考实现**：claudecode `utils/slowOperations.ts`——阈值 env > dev 20ms > 其余 `Infinity`（**默认不测**）；
 * `using _ = slowLogging\`...\``，**只在真慢时**才构描述、才读 `.stack`；`isLogging` **重入守卫**防
 * 「日志慢 ⇒ 写日志 ⇒ 再测」自激；取**第一帧非本文件的**调用者，让报警指向真凶。
 *
 * **本仓的取舍**：① 不用 `using`（本仓 target 与 TS 配置没开 `Symbol.dispose` 的语法糖），改成
 * `measureSync(label, fn)` 这一层薄包装——**语义相同**（慢才记），代价是一次函数调用 + 一次阈值比较；
 * ② 默认阈值是 `Infinity` ⇒ 连 `Date.now()` 都不调（**不测 = 不花钱**，有判据钉住这一点）；
 * ③ 产物只进调用方给的 sink（CLI 走 stderr），**不进会话日志**（它不是会话语义，是运行期诊断）。
 */

export interface SlowOpRecord {
  /** 调用点给的标签（如 `fingerprintPrompt`）。 */
  label: string
  /** 实测耗时（ms）。 */
  ms: number
  /** 第一帧非本文件的调用者（`文件:行:列`；读不出给 `unknown`，不编）。 */
  caller: string
}

/** 默认阈值：`Infinity` = **不测**。要开就显式配（CLI 的 `--debug` 会配）。 */
export const SLOW_OP_DEFAULT_THRESHOLD_MS = Number.POSITIVE_INFINITY

let thresholdMs: number = SLOW_OP_DEFAULT_THRESHOLD_MS
let sink: ((r: SlowOpRecord) => void) | undefined
/** 重入守卫：sink 自己（或它触发的路径）又调进探针时，**不再测**——否则「日志慢 ⇒ 写日志 ⇒ 再测」会自激。 */
let logging = false

export function configureSlowProbe(opts: { thresholdMs?: number; sink?: (r: SlowOpRecord) => void }): void {
  if (opts.thresholdMs !== undefined) {
    // 坏值（NaN / 负数）**不当 0** —— 那会把「配错了」变成「什么都测」，反而制造噪声。按不测处理。
    thresholdMs = Number.isFinite(opts.thresholdMs) && opts.thresholdMs > 0 ? opts.thresholdMs : SLOW_OP_DEFAULT_THRESHOLD_MS
  }
  sink = opts.sink
}

/** 当前阈值（判据用；也给 CLI 打一行「探针开着，阈值 N ms」）。 */
export function slowProbeThresholdMs(): number {
  return thresholdMs
}

/** 测试隔离用（模块级单例，同 `cache-break` 的既有做法）。 */
export function resetSlowProbe(): void {
  thresholdMs = SLOW_OP_DEFAULT_THRESHOLD_MS
  sink = undefined
  logging = false
}

/**
 * 测一段**同步**操作。默认路径只做一次 `!==` 比较就直通（**不读时钟**）。
 *
 * 为什么只在慢时构描述：构字符串与读 `.stack` 本身就不便宜 —— 「观测手段不能变成被观测的问题」
 * （上游那条纪律的原话是「少了任何一点，探针自己就变成要观测的那个问题」）。
 */
export function measureSync<T>(label: string, fn: () => T): T {
  if (thresholdMs === SLOW_OP_DEFAULT_THRESHOLD_MS) return fn()
  const t0 = Date.now()
  try {
    return fn()
  } finally {
    const ms = Date.now() - t0
    if (ms >= thresholdMs && sink !== undefined && !logging) {
      logging = true
      try {
        sink({ label, ms, caller: callerFrame() })
      } finally {
        logging = false
      }
    }
  }
}

/** 第一帧**非本文件**的调用者（读不出给 `unknown`，不编一个位置出来）。 */
function callerFrame(): string {
  const stack = new Error().stack ?? ''
  for (const line of stack.split('\n').slice(1)) {
    if (line.includes('perf/slow.')) continue
    const hit = /\(?([^\s()]+):(\d+):(\d+)\)?$/.exec(line.trim())
    if (hit !== null) return `${hit[1]}:${hit[2]}:${hit[3]}`
  }
  return 'unknown'
}
