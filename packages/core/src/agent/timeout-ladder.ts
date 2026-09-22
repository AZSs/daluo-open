/**
 * **超时开枪次序**（`spec/timeout-ladder.md`；`P0-03` 第四件，对齐 tianshu `agent/timeout-ladder.ts:25`）。
 *
 * **缺陷对象**（本笔亲读，是**真**踩到的那一类）：内层与外层各有超时，但**没人校验次序**。
 * 两条真实形态：
 * ①**外层早于内层开枪** ⇒ 内层那条*可诊断*的错误（`LlmTimeoutError` / 退出码）被换成笼统的
 *   「没进展」，且**部分产出被丢**（上游事故：外层 30s 早于内层预算，`delegate` 调用被 reject，
 *   partial 输出全丢）；
 * ②**内外层等值** ⇒ 谁先开枪是**竞态**（本仓实测：新增的停顿看门狗默认阈值 120s 与 LLM 首字节
 *   超时 120s **完全相等**——同一毫秒两枪齐发）。
 * 上游口径（E §3#3）：外层必须**严格晚于**内层，并留一个 grace。
 *
 * **声明方向是契约**：数组**从内到外**（`[0]` 最内）。方向反了会被判违规——这正是我们要的
 * （把「我以为的层级」写错也当场报出来，而不是静默通过）。
 */

/** 外层必须比内层多留的余量（对齐上游 `WORKER_EXIT_GRACE_MS = 30_000`）。 */
export const DEFAULT_GRACE_MS = 30_000

export interface TimeoutLayer {
  /** 层名（报错文案要用它说清「谁被谁抢先」）。 */
  name: string
  /** 该层判定超时的毫秒数。 */
  ms: number
}

export interface LadderViolation {
  /** 抢先（或同时）开枪的那层。 */
  outer: string
  outerMs: number
  /** 本该先开枪的那层。 */
  inner: string
  innerMs: number
  /** 外层至少要多少才合规。 */
  needMs: number
  detail: string
}

/**
 * 一条**超时链**：真正**嵌套**在一起的层，**从内到外**。
 *
 * **为什么必须分链**（本笔踩过、当场纠）：扁平数组会把**兄弟层**当成嵌套层——
 * 实测抓出「bash 命令超时 120s == LLM 首字节 120s」被报成违规，而这两层**从不相嵌套**
 * （一个是命令、一个是模型请求，在不同的步骤里）。分链之后只比**同一链内**的相邻层。
 */
export interface TimeoutChain {
  name: string
  /** **从内到外**；方向反了会被判违规（把「我以为的层级」写错也当场报出来）。 */
  layers: readonly TimeoutLayer[]
}

/**
 * 校验次序（纯函数；**按链**，每条链从内到外）。返回空数组 = 合规。
 *
 * 规则：**同一链内**每一对相邻层，**外层 ≥ 内层 + grace**（严格晚于；等值也算违规）。
 */
export function checkTimeoutLadder(
  chains: readonly TimeoutChain[],
  graceMs: number = DEFAULT_GRACE_MS,
): LadderViolation[] {
  if (!Number.isFinite(graceMs) || graceMs < 0) throw new Error(`超时阶梯：grace 非法（${graceMs}）`)
  const violations: LadderViolation[] = []
  for (const chain of chains) {
    for (const layer of chain.layers) {
      if (!Number.isFinite(layer.ms) || layer.ms <= 0) {
        throw new Error(`超时阶梯：链「${chain.name}」的层「${layer.name}」毫秒数非法（${layer.ms}）`)
      }
    }
    for (let i = 1; i < chain.layers.length; i += 1) {
      const inner = chain.layers[i - 1]!
      const outer = chain.layers[i]!
      const needMs = inner.ms + graceMs
      if (outer.ms >= needMs) continue
      const 等值 = outer.ms === inner.ms
      violations.push({
        outer: outer.name,
        outerMs: outer.ms,
        inner: inner.name,
        innerMs: inner.ms,
        needMs,
        detail: 等值
          ? `链「${chain.name}」：「${outer.name}」与「${inner.name}」都是 ${outer.ms}ms——**同时开枪是竞态**，外层每赢一次就吃掉内层那条可诊断的错误与部分产出`
          : `链「${chain.name}」：「${outer.name}」(${outer.ms}ms) 比「${inner.name}」(${inner.ms}ms) **只多 ${outer.ms - inner.ms}ms**，不足 grace ${graceMs}ms——外层会抢先开枪；至少要 ${needMs}ms`,
      })
    }
  }
  return violations
}

/** 装配期 fail loud 版（装配方在启动时校验一次；违约就别跑）。 */
export function assertTimeoutLadder(
  chains: readonly TimeoutChain[],
  graceMs: number = DEFAULT_GRACE_MS,
): void {
  const violations = checkTimeoutLadder(chains, graceMs)
  if (violations.length === 0) return
  throw new Error(`超时开枪次序违规（外层必须严格晚于内层 + ${graceMs}ms grace）：\n${violations.map((v) => `- ${v.detail}`).join('\n')}`)
}

/**
 * 外层阈值的**阶梯下限**：`max(内层) + grace`。
 *
 * 用它把外层阈值**抬**到合规位置（而不是让装配方各自记得加 grace——那就是下次漏掉的地方）。
 * 无内层 ⇒ 0（调用方按自己的公式走）。
 */
export function outerFloorMs(layers: readonly TimeoutLayer[], graceMs: number = DEFAULT_GRACE_MS): number {
  if (layers.length === 0) return 0
  // 这些「内层」是**兄弟**（各自独立地嵌在外层里，彼此不嵌套）⇒ 只校验每条各自的合法性，
  // 不要求它们互相排出次序（那会把 bash 120s 与 LLM 120s 这种无关层报成违规）。
  for (const layer of layers) {
    if (!Number.isFinite(layer.ms) || layer.ms <= 0) {
      throw new Error(`超时阶梯：层「${layer.name}」的毫秒数非法（${layer.ms}）`)
    }
  }
  return Math.max(...layers.map((l) => l.ms)) + graceMs
}
