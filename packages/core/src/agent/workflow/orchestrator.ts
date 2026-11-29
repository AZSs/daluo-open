/**
 * workflow 确定性调度器（spec/workflow.md）：声明式 DAG（纯数据）→ 拓扑分波 → 波内并行 → barrier join → 失败传播。
 * 纯函数可单测（execute 注入）；对齐 dsh agent-team「声明式任务 DAG + 确定性调度」。
 * 调度器自身的拓扑队列/当前波是进程内运行态——但 DAG 定义 + node 结果走事件进日志（工具层负责 annotate）。
 */
import type { WorkflowNode } from '../../session/event/schema.ts'

/** 声明式 DAG：nodes + dependsOn（nodeId -> 依赖的 nodeId 列表，blockedBy 语义）。 */
export interface WorkflowSpec {
  nodes: WorkflowNode[]
  dependsOn: Record<string, string[]>
}

export type WorkflowNodeStatus = 'completed' | 'failed' | 'skipped'

export interface WorkflowNodeResult {
  status: WorkflowNodeStatus
  result?: string
}

export type WorkflowResults = Record<string, WorkflowNodeResult>

/**
 * 硬闸（codex 三重硬闸启示，口径见 `spec/workflow.md` 的「硬闸」一条）。**三件的失败形态不同，别混成一句**：
 *
 * - `WORKFLOW_MAX_NODES`：`validateWorkflow` 里真判（注册表 `defineWorkflow` 复用同一份校验），超限 **fail loud**（编排错误 fatal）；
 * - `WORKFLOW_MAX_CONCURRENCY`：**软节流**（`runWorkflow` 的缺省值 + 逐批填满到上限的排队，**不是**校验闸）——
 *   调用方传更大的数就照它跑，本仓没有「超 8 报错」这条判据；
 * - `maxConcurrency < 1`：`runWorkflow` 里 fail loud。
 */
export const WORKFLOW_MAX_NODES = 100
export const WORKFLOW_MAX_CONCURRENCY = 8
/**
 * node id 长度上限（字符）。
 *
 * 为什么要有：子会话日志文件名 = `wf-<uuid>/<nodeId>` sanitize + 摘要，Linux `NAME_MAX` 是 256 字节；
 * 超长 id 会让 `EventLog` 抛 ENAMETOOLONG（节点 failed 而不是崩，但归因绕）。128 给文件名留足余量。
 */
export const WORKFLOW_NODE_ID_MAX = 128

/**
 * execute 注入：跑单个 node（workflow 工具注入 runSubagent）。返回 failed 而非抛错（fatal/non-fatal 分离）。
 *
 * `ctx.upstream` = **这条依赖边的本义**（`G5-18`）：该 node 声明的上游 node（只含**已完成**的那些）
 * 的产出，按 `dependsOn` 声明顺序给出。此前 `dependsOn` 只是 barrier（等它跑完），下游拿不到上游产出 ——
 * 而工具描述与行为指引都写着「上游产出喂下游」，**声明与实现不符**。上游失败的 node 会被级联 skipped
 * （根本不会 execute），所以这里只会出现 completed 的产出。
 */
export type ExecuteNode = (
  node: WorkflowNode,
  ctx: { upstream: Readonly<Record<string, string>> },
) => Promise<{ status: 'completed' | 'failed'; result?: string }>

/**
 * node id 的**确定性排序**（码点序）。
 *
 * 为什么不用 `localeCompare`：它随运行环境 locale/ICU 变（大小写、中文混排的相对序会变），
 * 而「同一条 DAG 两次跑/两台机器跑，日志正文逐字相同」是本仓确定性的判据之一。
 * 排序口径只有这一份：结果回显、`workflow/end`、复现摘要、注册表列表都调它。
 */
export function compareNodeIds(a: string, b: string): number {
  // 按**码点**比，而不是 JS 字符串的 UTF-16 码元序（emoji 等星面字符在码元序里会排错位）。
  const 甲 = [...a]
  const 乙 = [...b]
  const 共 = Math.min(甲.length, 乙.length)
  for (let i = 0; i < 共; i += 1) {
    const 差 = 甲[i]!.codePointAt(0)! - 乙[i]!.codePointAt(0)!
    if (差 !== 0) return 差 < 0 ? -1 : 1
  }
  return 甲.length - 乙.length
}

/** 校验：node id 唯一 + dependsOn 引用存在 + 无环 + node 数上限。环 → fail loud（不静默）。 */
export function validateWorkflow(spec: WorkflowSpec): { ok: true } | { ok: false; error: string } {
  // 空 DAG 没有可调度的工作：工具层 parseSpec 与注册表 define 都拒，直调导出函数也要同一口径
  // （否则 runWorkflow 返回 `{}`、回显「(空 workflow)」，看起来像成功跑完）。
  if (spec.nodes.length === 0) return { ok: false, error: 'workflow: nodes 须为非空数组' }
  const ids = new Set<string>()
  for (const n of spec.nodes) {
    /**
     * `__proto__` **明确拒收**（不是「顺手支持一下」）：它作为对象键会命中 `Object.prototype.__proto__`
     * 的 setter——`parseSpec` 用普通对象建 dependsOn 时赋值会改原型而不是建自有键（依赖边被静默抹掉，
     * 再被 validate 误报成「有环」）；即便绕过这一层，`workflow/start` 的 zod `z.record` 落盘也会丢它。
     * 名字本身没有业务含义，fail loud + 点名比「看起来能跑、回放对不上」好。
     */
    if (n.id === '__proto__') {
      return { ok: false, error: "workflow: node id 不可为 '__proto__'（会命中对象原型，DAG 事件无法保真落盘）——换个名字" }
    }
    if (n.id.length > WORKFLOW_NODE_ID_MAX) {
      return { ok: false, error: `workflow: node id 超长（${n.id.length} > ${WORKFLOW_NODE_ID_MAX}）——它要进子会话日志文件名` }
    }
    if (ids.has(n.id)) return { ok: false, error: `workflow: 重复 node id '${n.id}'` }
    ids.add(n.id)
  }
  if (spec.nodes.length > WORKFLOW_MAX_NODES) {
    return { ok: false, error: `workflow: node 数 ${spec.nodes.length} 超上限 ${WORKFLOW_MAX_NODES}` }
  }
  for (const [id, deps] of Object.entries(spec.dependsOn)) {
    if (!ids.has(id)) return { ok: false, error: `workflow: dependsOn 引用不存在的 node '${id}'` }
    for (const d of deps) {
      if (!ids.has(d)) return { ok: false, error: `workflow: node '${id}' 依赖不存在的 '${d}'` }
    }
  }
  // 无环（拓扑排序计数）
  const indegree = new Map<string, number>()
  const dependents = new Map<string, string[]>()
  for (const n of spec.nodes) indegree.set(n.id, 依赖列(spec, n.id).length)
  for (const [id, deps] of Object.entries(spec.dependsOn)) {
    for (const d of deps) dependents.set(d, [...(dependents.get(d) ?? []), id])
  }
  const queue = spec.nodes.filter((n) => indegree.get(n.id) === 0).map((n) => n.id)
  let count = 0
  while (queue.length > 0) {
    const id = queue.shift()!
    count += 1
    for (const d of dependents.get(id) ?? []) {
      const ni = (indegree.get(d) ?? 1) - 1
      indegree.set(d, ni)
      if (ni === 0) queue.push(d)
    }
  }
  if (count !== spec.nodes.length) return { ok: false, error: 'workflow: 依赖图存在环' }
  return { ok: true }
}

/** 空依赖列表的共享常量（`依赖列` 的零分配返回）。 */
const 无依赖: readonly string[] = Object.freeze([])

/**
 * **只读 dependsOn 的自有属性**。
 *
 * 为什么不能直接 `spec.dependsOn[id] ?? []`：node id 可以是 `toString` / `constructor` 这类名字，
 * 方括号读会命中 `Object.prototype` 上的继承成员（函数不是 nullish，`??` 兜不住）——
 * 于是「有没有依赖」「有没有结果」全被一个原型函数顶成「有」。调度器因此漏掉级联 skipped、
 * 跳过波间门、末位兜底也不填。同一份判据在 `validateWorkflow` 与 `runWorkflow` 都用它。
 */
function 依赖列(spec: WorkflowSpec, id: string): readonly string[] {
  return Object.hasOwn(spec.dependsOn, id) ? (spec.dependsOn[id] ?? 无依赖) : 无依赖
}

/**
 * 确定性调度执行：**逐批 barrier**（每轮把 `ready` 填到并发上限，`Promise.all` 跑完**整批**才结算并补位；
 * 批内单条先完成不抽人——波间门需要确定性边界，见 `spec/workflow.md` 决策 2 的 2026-11-29 定案）→
 * 波内并行（受并发上限）→ barrier join → 失败传播。node failed → 依赖它的 node 级联合成 skipped
 * （不 execute，绝不静默丢弃）。
 *
 * 波边界门（spec/workflow.md 演进「波间门」）：**还有 node 待派**（即本批非末波）时调用；
 * 返回 `!ok` ⇒ 余下未运行的 node 全部 `skipped`，不再派下一波（**不静默放行**）。
 */
export type WaveGateFn = (wave: { wave: number; nodeIds: readonly string[] }) =>
  Promise<{ ok: true } | { ok: false; reason: string }>

export async function runWorkflow(
  spec: WorkflowSpec,
  execute: ExecuteNode,
  opts: { maxConcurrency?: number; gate?: WaveGateFn; signal?: AbortSignal } = {},
): Promise<WorkflowResults> {
  const validation = validateWorkflow(spec)
  if (!validation.ok) throw new Error(validation.error)

  const maxConcurrency = opts.maxConcurrency ?? WORKFLOW_MAX_CONCURRENCY
  // NaN/小数是**静默全 skip**的入口（`running.size < NaN` 恒 false ⇒ 一条都不派 ⇒ 末尾全标
  // 「未调度」却返回成功）。与 `< 1` 同一条 fail loud，别让非法并发数伪装成「跑完了」。
  if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1) {
    throw new Error(`workflow: maxConcurrency 须为 ≥ 1 的整数（收到 ${String(maxConcurrency)}）`)
  }
  const nodes = new Map(spec.nodes.map((n) => [n.id, n]))
  const dependents = new Map<string, string[]>()
  for (const [id, deps] of Object.entries(spec.dependsOn)) {
    for (const d of deps) dependents.set(d, [...(dependents.get(d) ?? []), id])
  }

  const results: WorkflowResults = Object.create(null) as WorkflowResults
  /** 「这个 node 有结果了吗」的**唯一**判据：自有属性。`results[id]` 直读会撞 `Object.prototype`。 */
  const 有结果 = (id: string): boolean => Object.hasOwn(results, id)
  const skipped = new Set<string>()
  const markSkipped = (id: string): void => {
    if (有结果(id) || skipped.has(id)) return
    skipped.add(id)
    results[id] = { status: 'skipped', result: '上游 node 失败，跳过' }
    for (const d of dependents.get(id) ?? []) markSkipped(d)
  }

  const indegree = new Map<string, number>()
  for (const n of spec.nodes) indegree.set(n.id, 依赖列(spec, n.id).length)
  const ready = spec.nodes.filter((n) => indegree.get(n.id) === 0).map((n) => n.id)
  const running = new Set<string>()
  const gate = opts.gate
  let wave = 0

  /** 中断收尾（`G5-21`）：父 run 已停 ⇒ 未开跑的 node 一律标 `skipped`（如实说原因，不静默丢）。 */
  const 中断收尾 = (): WorkflowResults => {
    for (const n of spec.nodes) {
      if (!有结果(n.id)) results[n.id] = { status: 'skipped', result: '编排被中断（父 run 已停止）：本 node 未执行' }
    }
    return results
  }

  for (;;) {
    if (opts.signal?.aborted === true) return 中断收尾()
    while (running.size < maxConcurrency && ready.length > 0) {
      const id = ready.shift()!
      if (skipped.has(id)) continue // 已被级联 skip
      running.add(id)
    }
    if (running.size === 0) break

    const ids = [...running]
    const outcomes = await Promise.all(
      ids.map(async (id): Promise<{ id: string; status: 'completed' | 'failed' }> => {
        const node = nodes.get(id)!
        // 上游产出（`G5-18`）：只取**本 node 声明依赖**且已 completed 的那些，按声明顺序
        const upstream: Record<string, string> = {}
        for (const dep of 依赖列(spec, id)) {
          // `results` 是空原型表 ⇒ 直读不会撞 `Object.prototype`（判据仍统一走 `有结果`/`依赖列`）
          const r = results[dep]
          if (r?.status === 'completed' && typeof r.result === 'string') upstream[dep] = r.result
        }
        const r = await execute(node, { upstream })
        results[id] = { status: r.status, result: r.result }
        return { id, status: r.status }
      }),
    )

    for (const { id, status } of outcomes) {
      running.delete(id)
      if (status === 'completed') {
        for (const dep of dependents.get(id) ?? []) {
          const ni = (indegree.get(dep) ?? 1) - 1
          indegree.set(dep, ni)
          if (ni === 0 && !skipped.has(dep)) ready.push(dep)
        }
      } else {
        for (const dep of dependents.get(id) ?? []) markSkipped(dep)
      }
    }

    // 波间门（spec/workflow.md 演进「波间门」）：**本批既非末波**（还有 node 没结果）才评估——
    // 末波之后没有「下一波」可拦（对齐上游 `wave-gate.ts:8`）。不过 ⇒ 余下未运行的 node 全部
    // skipped 并立即收尾，**不静默放行**。
    if (gate !== undefined && spec.nodes.some((n) => !有结果(n.id))) {
      const verdict = await gate({ wave, nodeIds: ids })
      if (!verdict.ok) {
        for (const n of spec.nodes) {
          if (!有结果(n.id)) {
            results[n.id] = { status: 'skipped', result: `波间门未通过：${verdict.reason}` }
          }
        }
        return results
      }
    }
    wave += 1
  }

  // 兜底：未调度的 node（validate 已保证无环，此处防脏输入）标 skipped 而非静默丢
  for (const n of spec.nodes) {
    if (!有结果(n.id)) results[n.id] = { status: 'skipped', result: '未调度' }
  }
  return results
}
