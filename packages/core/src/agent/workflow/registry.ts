/**
 * 项目级流程注册表（`spec/workflow.md` 演进节「流程注册表」）：跨会话复用的 DAG 模板。
 *
 * **判据**：「删掉它，agent 还能不能跑完一轮」——`enableWorkflow=false` / 不注册任何流程就是这个
 * 状态的持续验证：注册表是**旁路增强**（编排能力已在 workflow 工具里），不是内核责任。
 *
 * **形状仿 MemoryLog**（同一套 `log-io.ts` 纪律）：定义是**事件**（defined / removed），
 * 当前态由全量重放 fold 算出——重启水合零额外机制、不存第二份「当前状态」、可回放审计。
 * 与 mastra `workflowDefinitions` 的 storage domain 不同，本仓单机、无多后端：一个
 * `.daluo/workflows.jsonl` 就是全部（照抄 store 适配层会造出 ownerless abstraction）。
 *
 * **为什么是独立领域日志而不是会话事件**：注册表要**跨会话**复用；会话日志是每会话一份，
 * 放进去就复用了不了。与 memory 的划法一致（`memory.jsonl` 的 MemoryEvent 从不是 SessionEvent），
 * 事件词汇表（45 type 双向棘轮）零影响。
 *
 * **校验**（define 时前置，fail loud）：结构（zod）→ 语义（复用 orchestrator 的
 * `validateWorkflow`：重复 id / 上限 / 依赖存在 / 环 + 工具层的 parseSpec 同名口径）。
 */
import { z } from 'zod'

import { WorkflowNodeSchema, type WorkflowNode } from '../../session/event/schema.ts'
import { projectWorkflowsFile } from '../../session/project-paths.ts'
import { appendEventLine, loadEventLinesRepairing } from '../../session/storage/log-io.ts'
import { compareNodeIds, validateWorkflow, WORKFLOW_MAX_NODES, WORKFLOW_MAX_RETRIES, type WorkflowSpec } from './orchestrator.ts'

/** 流程名长度上限（模型可见的标识；过长名字在回显与列表里不可读）。 */
export const WORKFLOW_DEF_NAME_MAX = 64

/** 注册表条目上限（防单文件无限增长；远超实际需要——一个项目不会有 200 条可复用流程）。 */
export const WORKFLOW_DEF_MAX = 200

/**
 * 注册用的 node schema：事件的 `WorkflowNodeSchema` **收窄**。
 *
 * 事件词汇表只管「形状对」（id/task 是字符串即可——回放历史事件不能被新校验拦住）；
 * 注册表要管「**可用**」：空 id/task 的 DAG 存进去，之后每次 run 都派不出任务。
 * 内联路径的 `parseSpec` 本来就 trim 后判非空——两条路径必须同一判据，否则「注册能过、内联不过」。
 * `.trim()` 同时让落盘值干净（注册表是模型手写名字的地方，前后空白最容易混进来）。
 */
const RegisteredNodeSchema = WorkflowNodeSchema.extend({
  id: z.string().trim().min(1),
  task: z.string().trim().min(1),
  /**
   * `tools` 与内联路径**同一契约**（⑤续，2026-11-29 对抗审查）：`[]` 不可执行、名字前后空白
   * 会让「内联能跑、注册后跑不了」（内联 parseSpec 会 trim）。存储侧就归一，别把脏定义留给 run 期。
   */
  tools: z.array(z.string().trim().min(1, '工具名不能为空')).optional(),
  model: z.string().trim().min(1).optional(),
  writes: z.array(z.string().trim().min(1)).optional(),
  retries: z.number().int().nonnegative().max(WORKFLOW_MAX_RETRIES).optional(),
})

/** 一条注册定义：名字 + DAG 纯数据（node 复用事件词汇表的同一份 schema 再收窄——类型单一来源）。 */
export const WorkflowDefinitionSchema = z.object({
  name: z.string().min(1).max(WORKFLOW_DEF_NAME_MAX),
  nodes: z.array(RegisteredNodeSchema),
  dependsOn: z.record(z.string(), z.array(z.string())),
})
export type WorkflowDefinition = z.infer<typeof WorkflowDefinitionSchema>

/**
 * 注册表事件（独立于 SessionEvent 的领域词汇表）。
 *
 * **演进法则**（同 `spec/a4-memory.md` 的 MemoryEvent）：加新事件 = ①加 schema
 * ②并进本 union ③fold 里处理——三件事同一 commit，缺一不可（fold 不认的事件是静默黑洞）。
 */
export const WorkflowDefEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('workflow-def/defined'), definition: WorkflowDefinitionSchema }),
  z.object({ type: z.literal('workflow-def/removed'), name: z.string() }),
])
export type WorkflowDefEventType = z.infer<typeof WorkflowDefEvent>

/**
 * fold：事件序即版本序——同名 `defined` **后写者胜**（覆盖 = 新事件，不是原地改写）；
 * `removed` 从投影里删掉（墓碑语义：删除也是事件，「删过什么」可审计）。
 */
export function foldWorkflowDefinitions(events: readonly WorkflowDefEventType[]): Map<string, WorkflowDefinition> {
  const definitions = new Map<string, WorkflowDefinition>()
  for (const event of events) {
    if (event.type === 'workflow-def/defined') definitions.set(event.definition.name, event.definition)
    else definitions.delete(event.name)
  }
  return definitions
}

/** 读注册表（ENOENT → 空；坏行策略沿用 log-io：中间坏行 throw、末行 torn tail 容忍）。 */
export async function readWorkflowDefinitions(file: string): Promise<Map<string, WorkflowDefinition>> {
  // 读侧容忍残行 + **立即物理截断**：不修的话，下一次 append 会把残行变成中间坏行（B1）
  const events = await loadEventLinesRepairing(file, (raw) => {
    /**
     * **读侧也拦 `__proto__` 依赖键**：zod 4.6.7 的 `z.record` 对该键**静默跳过、不报 issue**
     * （实测：`{"__proto__":["a"],"b":["a"]}` 解析后只剩 `b`）。若只在 define 侧拦，
     * 手写/旧日志里的这条边会被静默抹掉——与 ① 同一条失败形态「依赖边消失」，故读到就 fail loud。
     */
    const 依赖 = (raw as { definition?: { dependsOn?: unknown } }).definition?.dependsOn
    if (依赖 !== null && typeof 依赖 === 'object' && Object.hasOwn(依赖, '__proto__')) {
      throw new Error("workflow-defs: 定义含 '__proto__' 依赖键——该键会命中对象原型、无法保真读取，拒绝静默丢边")
    }
    return WorkflowDefEvent.parse(raw)
  }, { label: 'workflow-defs' })
  return foldWorkflowDefinitions(events)
}

/** 名字合法性（读写两侧同一口径；空白/超长在写入前拒——脏名字会让 `workflow({name})` 永远找不到）。 */
export function workflowNameRefusal(name: string): string | undefined {
  const trimmed = name.trim()
  if (trimmed === '') return '流程名不能为空'
  if (trimmed.length > WORKFLOW_DEF_NAME_MAX) return `流程名超长（${trimmed.length} > ${WORKFLOW_DEF_NAME_MAX}）`
  if (trimmed !== name) return '流程名首尾不能有空白'
  return undefined
}

/**
 * 注册（或覆盖）一条流程定义。
 *
 * **覆盖是显式语义**：同名已存在 ⇒ 新事件，fold 后旧定义被替换（事件日志保留旧版本可审计）。
 * 返回 `replaced` 让调用方能如实回告「覆盖了」而不是「新建了」。
 */
export async function defineWorkflow(
  file: string,
  input: { name: string; nodes: unknown; dependsOn?: unknown },
): Promise<{ ok: true; replaced: boolean } | { ok: false; error: string }> {
  const nameRefusal = workflowNameRefusal(input.name)
  if (nameRefusal !== undefined) return { ok: false, error: nameRefusal }
  /**
   * `dependsOn` 的 `__proto__` 键必须在 zod **之前**拦：`z.record` 会静默丢掉它（读侧同因），
   * 于是「内联报错、define 却成功」——一条依赖边就这样无声消失。见 `readWorkflowDefinitions` 的读侧同一判据。
   */
  const rawDependsOn = input.dependsOn
  if (
    rawDependsOn !== null && typeof rawDependsOn === 'object' && !Array.isArray(rawDependsOn)
    && Object.hasOwn(rawDependsOn, '__proto__')
  ) {
    return { ok: false, error: "workflow_defs: dependsOn 不可含 '__proto__' 键（会命中对象原型，依赖边会静默丢失）——改用普通 node id" }
  }
  // 结构校验在写入前（脏定义落盘 = 之后每次读都 throw，等于把注册表整体废掉）。
  const parsed = WorkflowDefinitionSchema.safeParse({
    name: input.name,
    nodes: input.nodes,
    dependsOn: input.dependsOn ?? {},
  })
  if (!parsed.success) {
    const 第一 = parsed.error.issues[0]
    return { ok: false, error: `流程定义结构非法：${第一 === undefined ? parsed.error.message : `${第一.path.join('.')}: ${第一.message}`}` }
  }
  const definition = parsed.data
  if (definition.nodes.length === 0) return { ok: false, error: 'workflow_defs: nodes 须为非空数组' }
  if (definition.nodes.length > WORKFLOW_MAX_NODES) {
    return { ok: false, error: `node 数 ${definition.nodes.length} 超上限 ${WORKFLOW_MAX_NODES}` }
  }
  // 语义校验复用编排器同一份（重复 id / 依赖存在 / 环）——注册与内联执行不该有两套判据。
  const validation = validateWorkflow(definition as WorkflowSpec)
  if (!validation.ok) return { ok: false, error: validation.error }
  // S7：写集冲突自动加边落进注册表（DAG 的「最终图」是真相；重读/重跑同一张图）
  const 最终定义 = { ...definition, dependsOn: validation.spec.dependsOn }

  const 现有 = await readWorkflowDefinitions(file)
  if (!现有.has(definition.name) && 现有.size >= WORKFLOW_DEF_MAX) {
    return { ok: false, error: `注册表已达上限 ${WORKFLOW_DEF_MAX} 条——先移除不再使用的流程（action:remove）` }
  }
  const replaced = 现有.has(definition.name)
  // 尾换行：与 memory/workspace 的 append 同一纪律（appendEventLine 的「一行」以换行结尾；
  // 缺它会让残行修复的 stale 行号 fallback 有可乘之机——最终对抗审查 P1）
  await appendEventLine(file, JSON.stringify({ type: 'workflow-def/defined', definition: 最终定义 }) + '\n')
  return { ok: true, replaced }
}

/** 移除一条流程。不存在 ⇒ 报错（暴露「记错名字」，比幂等静默更能自我纠正）。 */
export async function removeWorkflow(file: string, name: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const 现有 = await readWorkflowDefinitions(file)
  if (!现有.has(name)) {
    return { ok: false, error: `流程 '${name}' 未注册（action:list 查看已注册的流程）` }
  }
  await appendEventLine(file, JSON.stringify({ type: 'workflow-def/removed', name }) + '\n')
  return { ok: true }
}

/**
 * 宿主侧的流程资产入口（`spec/sdk-surface.md` 策展判据①：嵌入 daluo 绕不开的能力）。
 *
 * **为什么要有这一层**：上面四个函数都以 `file` 为第一参数——那是本仓内部的路径约定
 * （`<cwd>/.daluo/workflows.jsonl`）。把裸函数摊给宿主，等于要求宿主自己算这个路径，
 * 而路径一旦改了就是 breaking；宿主若自己拼 `.daluo/workflows.jsonl` 又成了**第二份口径**。
 * 所以对外的形状是「按 cwd 拿到一个注册表对象」，路径是它的实现细节（只读暴露用于排查）。
 *
 * **不做的事（如实划界）**：这里只管**资产**（定义/移除/查），不管**执行**。跑一套流程要么让
 * 会话里的模型调 `workflow({name})`（走完整装配：工具面 + 子代理 + 事件），要么用 CLI 的
 * `daluo run --workflow <name>`。在此处加一个 `run()` 就要连带背上子代理装配与事件记账，
 * 那是产品装配（`setupSession` 的职责），不是契约（同 `spec/embedding-sdk.md` 的 Out of Scope）。
 *
 * **不复制任何判据**：四个方法全部委托上面既有函数——校验、fold、覆盖语义、上限、落盘纪律
 * 只有一份实现（`EVIDENCE`：本文件内无人重写一遍 zod/环检测）。
 */
export interface WorkflowRegistry {
  /** 落盘文件（排查用）。**别自己往里写**：格式是内部事件日志，绕过 `define` 会跳掉全部校验。 */
  readonly file: string
  /** 注册或覆盖一条定义。`replaced` 如实区分「覆盖」与「新建」（同 `defineWorkflow`）。 */
  define(input: {
    name: string
    nodes: readonly WorkflowNode[]
    dependsOn?: Readonly<Record<string, readonly string[]>>
  }): Promise<{ ok: true; replaced: boolean } | { ok: false; error: string }>
  /** 移除一条。名字不存在 ⇒ `{ ok: false }`，不幂等静默（同 `removeWorkflow`）。 */
  remove(name: string): Promise<{ ok: true } | { ok: false; error: string }>
  /** 当前全部定义，**按名字排序**（宿主做 diff / 渲染列表时顺序稳定）。 */
  list(): Promise<WorkflowDefinition[]>
  /** 取一条；未注册 ⇒ `undefined`（读不到不是错误，与 `list` 一致）。 */
  get(name: string): Promise<WorkflowDefinition | undefined>
}

/**
 * 按 `cwd` 造一个注册表对象（缺省 `process.cwd()`，与 runner 装配 workflow 工具时的口径一致：
 * 注册表是**项目级**资产，跟着工作目录走）。
 */
export function createWorkflowRegistry(opts: { cwd?: string } = {}): WorkflowRegistry {
  const file = projectWorkflowsFile(opts.cwd ?? process.cwd())
  return {
    file,
    define: (input) => defineWorkflow(file, { name: input.name, nodes: input.nodes, dependsOn: input.dependsOn }),
    remove: (name) => removeWorkflow(file, name),
    list: async () => [...(await readWorkflowDefinitions(file)).values()].sort((a, b) => compareNodeIds(a.name, b.name)),
    get: async (name) => (await readWorkflowDefinitions(file)).get(name),
  }
}
