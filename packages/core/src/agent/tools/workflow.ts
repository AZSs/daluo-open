/**
 * workflow 工具（spec/workflow.md）：声明式 DAG 编排——确定性调度并行 fan-out + 依赖 join + 失败传播。
 * 依赖注入（对齐 subagent 工具 deps seam）：runSubagent + annotate + subagentTools。
 * node 执行复用 subagent（独立 session + runSubagent），subagentId = `${workflowId}/${nodeId}` 规范名寻址关联。
 * 事件溯源：workflow/start（DAG 定义）→ 每 node subagent/start|report → workflow/end（结果含 skipped）——可回放重建执行轨迹。
 * **交付证据门**（spec/workflow.md 演进节）：node 的 `completed` 不再是「子 run 没抛错」的同义词——
 * 主控从子会话日志机械核验交付证据（`workflow/evidence-gate.ts`），缺证据判 failed + 下游级联 skipped。
 * **交付复现门**（同文件的下一节）：证据只证明「worker 自己**跑过并通过**」——主控在这里拿 worker 自报的
 * 那条命令**亲手再跑一遍**（`workflow/recheck-gate.ts`），不可复现则判 failed。挂在 **node 粒度**
 * ⇒ 顺带覆盖波间门够不到的**末波**。
 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import type { Tool, ToolOutcome } from '../tool.ts'
import { resolveToolName } from '../tool-aliases.ts'
import type { EventBody } from './subagent.ts'
import type { RunOutput } from '../runner.ts'
import type { AskOrigin, SessionEvent } from '../../session/event/schema.ts'
import type { InboxMessage } from '../../session/inbox.ts'
import { SUBAGENTS_DIR } from '../async-agent.ts'
import { compareNodeIds, computeWaves, maxConcurrencyRefusal, validateWorkflow, runWorkflow, WorkflowFatalError, WORKFLOW_MAX_CONCURRENCY, type WorkflowNodeStatus, type WorkflowSpec, type WorkflowResults } from '../workflow/orchestrator.ts'
import { inspectNodeEvidence, nodeDeliveryVerdict } from '../workflow/evidence-gate.ts'
import { evaluateWaveGate, formatWaveGate, type WaveGateRecord } from '../workflow/wave-gate.ts'
import { recheckNodeDelivery, formatRechecks, type RecheckRecord } from '../workflow/recheck-gate.ts'
import { defineWorkflow, readWorkflowDefinitions, removeWorkflow, workflowNameRefusal, type WorkflowDefinition } from '../workflow/registry.ts'
import { EventLog } from '../../session/event-log.ts'
import { WORKFLOW } from './names.ts'

export interface WorkflowDeps {
  runSubagent: (input: {
    prompt: string
    logFile: string
    tools?: readonly Tool[]
    sessionId?: string
    /** 中断传播（S14）：workflow 级 / node 级合并后的 signal。 */
    signal?: AbortSignal
    /** 子 run 的工作目录（S14）：宿主可给每个 node 自己的工作树，冲突从根上消失。 */
    cwd?: string
    /** 子 run 的模型（S3/D4）。 */
    roleModel?: string
    /** 子 run 的收件箱（S14）：让 node 也能被 send_message 续写/唤醒。 */
    messageInbox?: () => InboxMessage | undefined
    origin?: Omit<AskOrigin, 'childSessionId' | 'parentSessionId'>
  }) => Promise<RunOutput>
  annotate: (event: EventBody) => Promise<void>
  subagentTools?: readonly Tool[]
  /** 主控侧**所有真跑命令的门共用的一份执行器**（spec/workflow.md 演进「波间门」+「复现门」）：
   *  装配方传**既有 bash 工具**的 run。缺省 ⇒ 两门都不跑（不拦）——不是静默放行：没配执行器时本就不该有门。 */
  runCommand?: (command: string) => Promise<ToolOutcome>
  /** 项目级流程注册表文件（`.daluo/workflows.jsonl`，spec/workflow.md 演进「流程注册表」）。
   *  装配方传 `projectWorkflowsFile(cwd)`；缺省 ⇒ 按名跑/define/remove/list 返回明确错误（不静默假装有）。 */
  definitionsFile?: string
  /**
   * 编排并发上限（S5 / D5：**装配方**定，不给模型选）。缺省 = `WORKFLOW_MAX_CONCURRENCY`（8）。
   * 本地个人额度容易撞 rate limit、同工作区并发冲突也高——宿主按自己的算力/额度往下调。
   * 非法值（<1 / 非整数）由 `runWorkflow` fail loud，工具出口转 error 结果。
   */
  maxConcurrency?: number
  /**
   * **节点级中断**（S8）：按 nodeId 返回独立 signal（只停该 node，不污染 workflow 级 signal）。
   * 缺省不传 = 只有 workflow 级 signal。
   */
  nodeSignal?: (nodeId: string) => AbortSignal | undefined
  /** 子 run 的工作目录（S14）：宿主可给每个 node 自己的工作树；缺省不传（runner 用会话 cwd）。 */
  cwd?: string
  /**
   * 断点续跑（S13）：宿主从上一份 `workflow/end` 读出结果并返回；已 completed 的 node 不重跑，
   * 产出继续喂下游。缺省不传 = 全量重跑。
   */
  resumeFrom?: () => WorkflowResults | Promise<WorkflowResults>
}

/**
 * 从会话日志取「上一份 `workflow/end` 里 completed 的 node 结果」（S13 的生产入口）。
 *
 * 只取最后一条 `workflow/end`（同一次会话可能跑过多次编排）；没有 result 的 completed 条目**不取**
 * ——否则续跑会把它当完成、下游 upstream 却拿不到任何产出（饿死下游）。DAG 外的 id 由 runWorkflow
 * 按当前 spec 过滤（不会写进结果表）。
 */
export function 续跑结果自日志(events: readonly SessionEvent[]): WorkflowResults {
  const ends = events.filter((e) => e.type === 'workflow/end')
  const last = ends[ends.length - 1]
  if (last === undefined || last.type !== 'workflow/end') return Object.create(null) as WorkflowResults
  const out = Object.create(null) as WorkflowResults
  for (const r of last.results) {
    if (r.status !== 'completed' || r.result === undefined) continue
    out[r.nodeId] = { status: 'completed', result: r.result }
  }
  return out
}

/** 从工具 input 解析 WorkflowSpec（dispatch 层 schema 已校验结构，这里做语义校验）。 */
function parseSpec(input: Record<string, unknown>): WorkflowSpec | { error: string } {
  const rawNodes = input.nodes
  if (!Array.isArray(rawNodes) || rawNodes.length === 0) return { error: 'workflow: nodes 须为非空数组' }
  const nodes: WorkflowSpec['nodes'] = []
  for (const item of rawNodes) {
    const n = item as Record<string, unknown>
    const id = typeof n?.id === 'string' ? n.id.trim() : ''
    const task = typeof n?.task === 'string' ? n.task.trim() : ''
    if (!id) return { error: 'workflow: 每个 node 须有非空 id' }
    if (!task) return { error: `workflow: node '${id}' 须有非空 task` }
    /**
     * `tools` 的**三态**（S3 / D4）：`undefined` = 没声明（继承全部）；`[]` = 显式零工具（**合法**：
     * 只读/纯推理任务）；`[名字...]` = 子集。此前「非空才写入」把前两态压成一态，`tools: []`
     * 会静默放大成「继承全部」。
     */
    let tools: string[] | undefined
    if (n?.tools !== undefined) {
      if (!Array.isArray(n.tools)) return { error: `workflow: node '${id}' 的 tools 须为字符串数组` }
      tools = []
      for (const t of n.tools) {
        // 非字符串/空名以前被**静默丢掉**——名字写错就变成「零工具空跑」，仍报 completed
        if (typeof t !== 'string' || t.trim() === '') return { error: `workflow: node '${id}' 的 tools 含非字符串或空名（应填工具名）` }
        tools.push(t.trim())
      }
    }
    // 波间门的验证命令（spec/workflow.md 演进「波间门」）：可选；空白串按「没声明」处理（不当空命令去跑）
    const verify = typeof n?.verify === 'string' && n.verify.trim() !== '' ? n.verify.trim() : undefined
    /** S3/D4：node 级模型（透传子 run 的 roleModel）。 */
    let model: string | undefined
    if (n?.model !== undefined) {
      if (typeof n.model !== 'string' || n.model.trim() === '') return { error: `workflow: node '${id}' 的 model 须为非空字符串` }
      model = n.model.trim()
    }
    /** S3/D4：该 node 会改的路径/目录 glob（S7 用来算写集冲突边）。 */
    let writes: string[] | undefined
    if (n?.writes !== undefined) {
      if (!Array.isArray(n.writes)) return { error: `workflow: node '${id}' 的 writes 须为字符串数组` }
      writes = []
      for (const w of n.writes) {
        if (typeof w !== 'string' || w.trim() === '') return { error: `workflow: node '${id}' 的 writes 含非字符串或空路径` }
        writes.push(w.trim())
      }
    }
    /** S3/D4：失败重试次数（S8 消费）；只重试 failed，不重试 skipped。 */
    let retries: number | undefined
    if (n?.retries !== undefined) {
      if (typeof n.retries !== 'number' || !Number.isInteger(n.retries) || n.retries < 0) {
        return { error: `workflow: node '${id}' 的 retries 须为 ≥ 0 的整数` }
      }
      retries = n.retries
    }
    nodes.push({
      id,
      task,
      ...(tools === undefined ? {} : { tools }),
      ...(verify === undefined ? {} : { verify }),
      ...(model === undefined ? {} : { model }),
      ...(writes === undefined ? {} : { writes }),
      ...(retries === undefined ? {} : { retries }),
    })
  }
  const rawDependsOn = input.dependsOn
  /**
   * **空原型对象**（`Object.create(null)`）：模型输入的 key 可能叫 `__proto__`（JSON.parse 产出的是
   * 自有属性），对普通对象赋值会命中 `Object.prototype.__proto__` 的 setter ⇒ 依赖边被静默抹掉，
   * 随后 validate 误报「有环」。空原型上没有那个 setter，赋值就是建自有键（此后 validate 明确拒收
   * `__proto__` 这个 node id，口径在 `validateWorkflow`）。
   */
  const dependsOn: Record<string, string[]> = Object.create(null) as Record<string, string[]>
  if (rawDependsOn !== undefined) {
    if (typeof rawDependsOn !== 'object' || rawDependsOn === null || Array.isArray(rawDependsOn)) {
      return { error: 'workflow: dependsOn 须为对象 { nodeId: [依赖 nodeId...] }' }
    }
    for (const [id, deps] of Object.entries(rawDependsOn as Record<string, unknown>)) {
      if (!Array.isArray(deps)) return { error: `workflow: dependsOn['${id}'] 须为数组` }
      const filtered: string[] = []
      for (const d of deps) {
        if (typeof d !== 'string') return { error: `workflow: dependsOn['${id}'] 含非字符串依赖（应填 nodeId）` }
        filtered.push(d)
      }
      dependsOn[id] = filtered
    }
  }
  return { nodes, dependsOn }
}

/**
 * 校验 node 的 `tools` 声明能不能被**本载体**兑现（⑤：声明了就必须真生效，不能静默降级）。
 *
 * 三条判据各对应一个曾经的静默失败：
 * - `tools: []` → 以前剥成 undefined ⇒ 继承全部（声明与行为相反）；
 * - 名字写错 → 以前 filter 成 `[]` ⇒ 零工具空跑、仍报 completed；
 * - 装配方没给 `subagentTools` → 以前同样静默继承「全部」（而“全部”可能根本不存在）。
 */
function 校验节点工具声明(nodes: WorkflowSpec['nodes'], subagentTools: readonly Tool[] | undefined): string | undefined {
  for (const node of nodes) {
    if (node.tools === undefined) continue
    // 显式 `[]` = 零工具：不需要工具面也成立（S3 语义；旧实现把它当「不可执行」拒掉）
    if (node.tools.length === 0) continue
    if (subagentTools === undefined) {
      return `workflow: 本载体未装配子代理工具面（deps.subagentTools 缺失）——node '${node.id}' 声明了 tools 无法解析；去掉 tools 或补装配`
    }
    const 可用 = subagentTools.map((t) => t.name)
    // 名字归一（T-05）：节点声明也是模型写的，`Read`/`read_file` 不该被判「未注册」。
    const 未知名 = node.tools.filter((name) => typeof name !== 'string' || resolveToolName(name, 可用) === undefined)
    if (未知名.length > 0) {
      const 清单 = subagentTools.length === 0 ? '（本载体子代理工具面为空）' : `（可用：${[...可用].join('、')}）`
      return `workflow: node '${node.id}' 的 tools 含未注册的工具 ${未知名.map((n) => `'${String(n)}'`).join('、')}${清单}`
    }
  }
  return undefined
}

/** 汇总结果渲染（agent 看到的回显）。 */
/**
 * 上游产出注入下游 prompt 的**整段上限**（`G5-18`）。
 *
 * 为什么要有上限：依赖边的本义就是「上游产出当输入」，但把 5 个 node 的全文拼起来塞进下游的 prompt，
 * 会直接顶爆它的窗口（而下游自己还要干活）。超了**如实截断 + 说明原文多少字符 + 指路子会话日志** ——
 * 静默截断是这一族最坑的失败形态（模型以为拿到的是全文）。
 */
export const WORKFLOW_UPSTREAM_MAX_CHARS = 4_000

/** 拼下游 node 的 prompt：任务原文 +（有上游产出时）一段带出处的上游产出。 */
export function 下游提示(task: string, upstream: Readonly<Record<string, string>>): string {
  const 条目 = Object.entries(upstream).filter(([, v]) => v.trim() !== '')
  if (条目.length === 0) return task
  const 段: string[] = ['', '【上游产出（你依赖的 node 的返回值，当输入用——不要复述它；若这条边只是写集冲突自动加的排序边，产出可忽略）】']
  let 累计 = 0
  for (const [id, v] of 条目) {
    const 剩 = WORKFLOW_UPSTREAM_MAX_CHARS - 累计
    if (剩 <= 0) {
      段.push(`- ${id}：（略——上游产出已到 ${WORKFLOW_UPSTREAM_MAX_CHARS} 字符上限；它的全文在子会话日志里，需要就自己读）`)
      continue
    }
    const 截 = v.length > 剩 ? `${v.slice(0, 剩)}…（截断：原文 ${v.length} 字符）` : v
    累计 += 截.length
    段.push(`- ${id}：${截}`)
  }
  return `${task}\n${段.join('\n')}`
}

export function renderResults(results: WorkflowResults): string {
  const mark: Record<string, string> = { completed: '✓', failed: '✗', skipped: '⏭', unverified: '⚠' }
  // 按 id 码点序回显：`results` 的插入顺序是**完成时序**（并发 node 谁先回来谁先写），
  // 不排序则同一份 DAG 两次跑落进 `tool/result` 的正文行序会抖；`workflow/end` 已排序，
  // 同一份数据两处必须同口径（③ 对抗审查 B1）。
  const lines = Object.entries(results).sort(([a], [b]) => compareNodeIds(a, b)).map(([id, r]) => {
    const head = `${mark[r.status] ?? '?'} ${id} [${r.status}]`
    return r.result ? `${head}: ${r.result.slice(0, 500)}` : head
  })
  return lines.join('\n') || '(空 workflow)'
}

/** 注册表列表回显（模型据此挑名字跑；边用 `a→b` 紧凑表达，名字与规模足够选型）。 */
function renderDefinitions(defs: Map<string, WorkflowDefinition>): string {
  if (defs.size === 0) {
    return '注册表为空——先用 action:define 注册一条流程（name + nodes + dependsOn），之后可跨会话用 action:run + name 复跑'
  }
  // 与 SDK `createWorkflowRegistry.list` 同口径：注册表列表按名字码点序（不是 fold 事件序）
  const lines = [...defs.values()].sort((a, b) => compareNodeIds(a.name, b.name)).map((d) => {
    const 边 = Object.entries(d.dependsOn).flatMap(([to, froms]) => froms.map((from) => `${from}→${to}`))
    return `- ${d.name}（${d.nodes.length} 个 node${边.length > 0 ? `；依赖边 ${边.join('、')}` : ''}）`
  })
  return `已注册流程（${defs.size}）：\n${lines.join('\n')}`
}

/** `DALUO_WORKFLOW_MAX_CONCURRENCY`（S5）：宿主/载体共用的解析；非法值 fail loud，不静默回落 8。 */
export const WORKFLOW_MAX_CONCURRENCY_ENV = 'DALUO_WORKFLOW_MAX_CONCURRENCY'
export function resolveWorkflowMaxConcurrency(raw: string | undefined): number | undefined {
  if (raw === undefined || raw.trim() === '') return undefined
  const n = Number(raw)
  const 拒绝 = maxConcurrencyRefusal(n)
  if (拒绝 !== undefined) throw new Error(`${WORKFLOW_MAX_CONCURRENCY_ENV} 非法：${拒绝}`)
  return n
}

/** 注册表文件缺失装配时的统一错误（不静默假装有注册表）。 */
const 注册表未装配 = 'workflow: 本载体未装配流程注册表（definitionsFile 缺失）——内联 nodes 仍可用'

/**
 * node 子会话日志文件名（④）。
 *
 * **为什么不能只 sanitize**：`api/v1` 与 `api_v1` 都变成 `api_v1` ⇒ 同一条 `.jsonl`。
 * 后果不是「文件名不好看」：同批两个 node 抢同一个写入者（`WriterBusyError`，文案却甩给「另一个进程」）；
 * 先后跑则后一个 `EventLog.restore` 会把前一个 node 的事件一起重放 ⇒ 证据门可能读到**别人的**
 * 验证通过，两道门同时失效且不报错。
 *
 * **判据**：对**原 subagentId** 单射。做法 = 可读前缀（sanitize）+ 原文 sha256 前 10 位。
 * 摘要**无条件**加（不只在不安全字符出现时加）：否则 node id 恰好长成「别人的 sanitize 结果 + 摘要」
 * 仍可能撞（`api/v1` 的产物 vs 名为 `api_v1-<那个摘要>` 的 node）。10 位 = 40 bit，单次编排
 * （≤100 node）碰撞概率可忽略；真要更严就抬位数，单射性不依赖这一点。
 */
export function nodeLogFileName(subagentId: string, attempt = 1): string {
  const 净 = subagentId.replace(/[^a-zA-Z0-9._-]/g, '_')
  /**
   * **按 utf16le 编哈希，不按默认 utf8**：utf8 把孤立代理项（`\uD800` 与 `\uD801`）都编成
   * `EF BF BD`（替换字符）⇒ 两个不同的 id 得到同一摘要，**零成本撞名**（对抗审查 ④-N1）。
   * utf16le 逐码元无损，单射性交给摘要本身。
   */
  // attempt 作为**结构化参数**参与哈希（不是拼进 id 字符串）：否则 node `a#attempt-2` 的第 1 次尝试
  // 与 node `a` 的第 2 次尝试会拿到同一文件名（复刻 ④ 撞名）。JSON 数组编码对 (string,int) 单射。
  const 摘要 = createHash('sha256').update(JSON.stringify([subagentId, attempt]), 'utf16le').digest('hex').slice(0, 10)
  return `${净}${attempt === 1 ? '' : `-a${attempt}`}-${摘要}.jsonl`
}

/** `workflow/end` / 回显共用的结果排序（nodeId 码点序；防完成时序导致重放 diff 不稳）。 */
function 结果条目(results: WorkflowResults): { nodeId: string; status: WorkflowNodeStatus; result?: string }[] {
  return Object.entries(results)
    .sort(([a], [b]) => compareNodeIds(a, b))
    .map(([nodeId, r]) => ({ nodeId, status: r.status, ...(r.result ? { result: r.result } : {}) }))
}

export function createWorkflowTool(deps: WorkflowDeps): Tool {
  /** 原生工具面（run 体在下面）；导出时再包一层「工具错误是结果」的统一兜底（②）。 */
  const 原生: Tool = {
    name: WORKFLOW,
    readOnly: false,
    capability: 'workflow', // 装配 workflow 行为指引（WORKFLOW_PROMPT，spec/workflow.md 主动引导）
    // 每次调用要拿到**本次** tool-call 的 id：node 的权限请求以此标明「哪一次编排派的」
    // （`spec/permission-provenance.md` 决策 3；dispatch 注入 `input.toolCallId`）。
    toolCallScoped: true,
    description:
      '声明式 DAG 编排：并行跑多个子代理任务（node），支持依赖边（dependsOn）与失败传播（上游失败 → 下游跳过）。适合「多个独立探索 + 依赖汇总」的任务，比逐个调 subagent 更确定、更省往返。'
      + '同一工具还管**项目级流程注册表**（跨会话复用的 DAG 模板）：action=define 把 DAG 存为命名流程、action=run+name 复跑、action=list 查看、action=remove 移除。',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['run', 'list', 'define', 'remove'],
          description:
            '动作（缺省 run）：run=执行编排（内联 nodes+dependsOn，或按 name 跑注册的流程）；list=列出已注册流程；define=把 DAG 注册为项目级可复用流程（name+nodes+dependsOn，同名覆盖）；remove=移除注册的流程（name）',
        },
        name: {
          type: 'string',
          description: '流程名：run 时按名跑注册流程（与 nodes 互斥）；define / remove 时为操作对象',
        },
        nodes: {
          type: 'array',
          description: 'DAG 节点（每个 node = 一个子代理任务，独立 session 并行执行）',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: '节点 ID（workflow 内唯一）' },
              task: { type: 'string', description: '节点任务描述' },
              tools: { type: 'array', items: { type: 'string' }, description: '该节点可用工具名子集。缺省继承全部；显式 [] = 零工具（纯推理/只读任务）' },
              verify: {
                type: 'string',
                description:
                  '该节点的验证命令（形如测试/编译；波边界由主控真跑，不过则拦住下一波）。缺省不声明 ⇒ 该波不跑门',
              },
              model: { type: 'string', description: '该节点使用的模型（透传子代理 roleModel）；缺省用子代理缺省模型' },
              writes: {
                type: 'array',
                items: { type: 'string' },
                description: '该节点会改的路径/目录 glob（写集相交的 node 会自动加依赖边，避免并发覆盖）',
              },
              retries: { type: 'integer', minimum: 0, description: '失败重试次数（缺省 0；只重试 failed，不重试 skipped）' },
            },
            required: ['id', 'task'],
          },
        },
        dependsOn: {
          type: 'object',
          description: '依赖边：{ nodeId: [依赖的 nodeId...] }。依赖全部完成（completed）该 node 才跑；依赖失败 → 该 node 跳过（skipped）',
          additionalProperties: { type: 'array', items: { type: 'string' } },
        },
      },
      // 无必填：run 可由 name 触发；list 无参；define/remove 只要求 name（语义校验在 run 内逐动作做）。
      required: [],
    },
    /**
     * `signal` 是**中断传播**（`G5-21`）：编排是最长的那一类工具调用（几个子 run 串起来），
     * 此前它不接 signal ⇒ 用户按了停止，父 run 收尾了，**已经在跑的 node 仍然一路跑完**（还在花 token）。
     * 现在把同一个 signal 透给每个 node 的子 run（子 run 自己就会停），编排随之收尾。
     */
    async run(input, signal) {
      // 动作分派（spec/workflow.md 演进「流程注册表」）：注册表管理与编排执行**同一个工具面**——
      // 工具数不膨胀（终端工具的多动作先例）；`run` 是缺省 ⇒ 既有调用方零改动。
      const action = typeof input.action === 'string' && input.action !== '' ? input.action : 'run'
      if (action === 'list') {
        if (deps.definitionsFile === undefined) return { kind: 'error', message: 注册表未装配 }
        return { kind: 'success', output: renderDefinitions(await readWorkflowDefinitions(deps.definitionsFile)) }
      }
      if (action === 'define') {
        if (deps.definitionsFile === undefined) return { kind: 'error', message: 注册表未装配 }
        const name = typeof input.name === 'string' ? input.name : ''
        const refusal = workflowNameRefusal(name)
        if (refusal !== undefined) return { kind: 'error', message: `workflow: ${refusal}` }
        const defined = await defineWorkflow(deps.definitionsFile, { name, nodes: input.nodes, dependsOn: input.dependsOn })
        if (!defined.ok) return { kind: 'error', message: `workflow: ${defined.error}` }
        const 规模 = Array.isArray(input.nodes) ? input.nodes.length : 0
        return {
          kind: 'success',
          output: defined.replaced
            ? `✓ 已更新流程 '${name}'（覆盖了同名旧定义；${规模} 个 node）`
            : `✓ 已注册流程 '${name}'（${规模} 个 node）——之后可 action:run + name 跨会话复跑`,
        }
      }
      if (action === 'remove') {
        if (deps.definitionsFile === undefined) return { kind: 'error', message: 注册表未装配 }
        const name = typeof input.name === 'string' ? input.name.trim() : ''
        const removed = await removeWorkflow(deps.definitionsFile, name)
        if (!removed.ok) return { kind: 'error', message: `workflow: ${removed.error}` }
        return { kind: 'success', output: `✓ 已移除流程 '${name}'` }
      }
      // action === 'run'：内联 DAG（nodes+dependsOn）或按名跑注册流程（name，二者互斥）。
      let parsed: WorkflowSpec | { error: string }
      if (typeof input.name === 'string' && input.name.trim() !== '') {
        if (input.nodes !== undefined) {
          return { kind: 'error', message: 'workflow: name 与 nodes 互斥——按名跑注册的流程，或内联给 DAG' }
        }
        if (deps.definitionsFile === undefined) return { kind: 'error', message: 注册表未装配 }
        const name = input.name.trim()
        const def = (await readWorkflowDefinitions(deps.definitionsFile)).get(name)
        if (def === undefined) {
          return { kind: 'error', message: `workflow: 流程 '${name}' 未注册——action:list 查看已注册的流程，或先 action:define 注册` }
        }
        parsed = { nodes: def.nodes, dependsOn: def.dependsOn }
      } else {
        parsed = parseSpec(input)
      }
      if ('error' in parsed) return { kind: 'error', message: parsed.error }
      // S5：非法并发上限在落 `workflow/start` **之前**拒绝（不留半截编排事件；runWorkflow 内仍是直调后盾）
      if (deps.maxConcurrency !== undefined) {
        const 拒绝 = maxConcurrencyRefusal(deps.maxConcurrency)
        if (拒绝 !== undefined) return { kind: 'error', message: 拒绝 }
      }
      const validation = validateWorkflow(parsed)
      if (!validation.ok) return { kind: 'error', message: validation.error }
      // S7：用加过写集冲突边的最终图（workflow/start、调度与 waves 必须同一张图）
      parsed = validation.spec
      // ⑤/S3：声明的工具面必须真能兑现（错名 / 本载体无工具面 fail loud；显式 [] = 零工具，合法）
      const 工具声明错 = 校验节点工具声明(parsed.nodes, deps.subagentTools)
      if (工具声明错 !== undefined) return { kind: 'error', message: 工具声明错 }

      // 全 UUID：子日志文件名与 sessionId 都从它派生；8 hex（32bit）跨进程相撞时，
      // 「文件名/期望 sessionId」会一起撞（归属校验也失效）。36 字符成本可忽略。
      const workflowId = `wf-${randomUUID()}`
      // S12：波次进事件（按最终图 + 实际并发上限算；与 runWorkflow 的逐批 barrier 同构）
      const waves = computeWaves(parsed, deps.maxConcurrency ?? WORKFLOW_MAX_CONCURRENCY)
      await deps.annotate({ type: 'workflow/start', workflowId, nodes: parsed.nodes, dependsOn: parsed.dependsOn, waves })

      // 波间门（spec/workflow.md 演进「波间门」）：波边界上由**主控自己**跑该波声明的验证命令。
      // 装配方没给命令执行器 ⇒ 门不跑；**没声明 verify 的波也不跑门**（声明式 opt-in = 本片的逃生阀）。
      const runCommand = deps.runCommand
      const 门记录: WaveGateRecord[] = []
      /** 已被波间门评估过的 node（末波不评估，留下的 verify 在 run 之后做终态裁决）。 */
      const 已评估 = new Set<string>()
      /** **本轮真的执行过**的 node（resume 播种的 completed 不算——它们的 verify 不在本轮重跑）。 */
      const 本次执行 = new Set<string>()
      const 复现记录 = new Map<string, RecheckRecord>()
      const nodeById = new Map(parsed.nodes.map((n) => [n.id, n]))
      const gateOpts =
        runCommand === undefined
          ? {}
          : {
              gate: async ({ wave, nodeIds }: { wave: number; nodeIds: readonly string[] }) => {
                for (const id of nodeIds) 已评估.add(id)
                // 本波命令 = 该批 node 声明的 verify **去重**（对齐上游 TeamTask.verification 去重）
                const commands = [
                  ...new Set(
                    nodeIds.flatMap((id) => {
                      const v = nodeById.get(id)?.verify
                      return v === undefined ? [] : [v]
                    }),
                  ),
                ]
                if (commands.length === 0) return { ok: true as const }
                const record = await evaluateWaveGate({ wave, commands, runCommand })
                门记录.push(record)
                return record.passed
                  ? { ok: true as const }
                  : { ok: false as const, reason: formatWaveGate(record).join('\n') }
              },
            }

      let results: WorkflowResults = Object.create(null) as WorkflowResults
      try {
        const resumeFrom = deps.resumeFrom === undefined ? undefined : await deps.resumeFrom()
        results = await runWorkflow(
        parsed,
        async (node, { upstream }) => {
          const subagentId = `${workflowId}/${node.id}`
          // 持久 session（对齐 subagent）：子会话真相保留可审计；subagentId 含 / 需 sanitize 成文件名
          mkdirSync(SUBAGENTS_DIR, { recursive: true })
          /**
           * ⑤：`tools === undefined` = 没声明 ⇒ 继承全部；声明了 ⇒ 按**声明顺序**取（校验已保证每个名字
           * 都在本载体的工具面里）。不再用 `named.length > 0` 把「有没有声明」和「声明了非空」压成一条。
           */
          const 声明工具 = node.tools
          const 可用名 = (deps.subagentTools ?? []).map((t) => t.name)
          const tools = 声明工具 === undefined
            ? deps.subagentTools
            : [...new Set(声明工具.map((n) => resolveToolName(n, 可用名)).filter((n): n is string => n !== undefined))]
              .flatMap((name) => (deps.subagentTools ?? []).filter((t) => t.name === name))

          /**
           * S8：节点级重试 / 中断。
           * - `retries` 只重试 **failed**（skipped 不会进 execute；unverified 是「取不到证据」，重试也不会有）；
           * - 每次尝试用**独立子日志文件**（sessionId 仍是原 subagentId）：否则第二次 `restore` 会把第一次的
           *   证据一起读进来，证据门/复现门全被污染；
           * - `nodeSignal` 只影响本 node（与 workflow 级 signal 用 `AbortSignal.any` 合并）；已中断就**不再重试**。
           */
          const 最大尝试 = (node.retries ?? 0) + 1
          const nodeSignal = deps.nodeSignal?.(node.id)

          const 一次 = async (attempt: number, logFile: string): Promise<{ status: 'completed' | 'failed' | 'unverified'; result?: string }> => {
            本次执行.add(node.id)
            const 信号们 = [signal, nodeSignal].filter((x): x is AbortSignal => x !== undefined)
            const 本node信号 = 信号们.length === 0 ? undefined : 信号们.length === 1 ? 信号们[0] : AbortSignal.any(信号们)
            await deps.annotate({ type: 'subagent/start', subagentId, task: node.task })
            try {
              const result = await deps.runSubagent({
                // 依赖边是**数据管道**（`G5-18`）：把上游产出按声明顺序拼进下游 prompt（有上限、超了如实截断）
                prompt: 下游提示(node.task, upstream),
                // 中断传播（`G5-21`）：父 run 被叫停 / 本 node 被单独叫停 ⇒ node 的子 run 也停
                ...(本node信号 !== undefined ? { signal: 本node信号 } : {}),
                logFile,
                tools,
                sessionId: subagentId,
                ...(node.model === undefined ? {} : { roleModel: node.model }),
                ...(deps.cwd === undefined ? {} : { cwd: deps.cwd }),
                // 来源（S-06；`spec/permission-provenance.md` 决策 2/3）：node 命中的 `ask` 由此标明
                // 「哪个 workflow 的哪个 node、哪一次编排派的」。`kind` 是闭集里的 `workflow-node`
                // （不是 `subagent`——node 的寻址与生命周期与一次性子代理不同）；
                // `childSessionId` / `parentSessionId` 由 runner 那一层补全。
                origin: {
                  kind: 'workflow-node',
                  agentId: subagentId, // = `${workflowId}/${node.id}`（与它的 sessionId 同值）
                  description: node.task,
                  ...(typeof input.toolCallId === 'string' && input.toolCallId !== '' ? { parentToolCallId: input.toolCallId } : {}),
                },
              })
              /**
               * 交付证据门（spec/workflow.md 演进节，G5-47）：worker 的「干完了」**不能只凭「那次 run 没抛错」**。
               * ⑥ 两处修正：读 `RunOutput.logFile`（子 run 自报落点）；空日志不再等于「只读 node」。
               * S11/D3：取不到证据判 unverified（已结算，下游级联 skipped）。
               */
              /**
               * **被中断的 run 不能当 completed**（adv-s8s11 B2）：真实 runner 在 abort 时是**优雅返回**
               * （request-step 返回 end），子日志里已有 session/created + 部分事件；证据门会把它当
               * 「只读 node」判 completed。这里先看合并后的 signal：已中止 ⇒ failed（且不再重试）。
               */
              if (本node信号?.aborted === true) {
                await deps.annotate({
                  type: 'subagent/report', subagentId, result: '__subagent_error__: node 被中断（signal 已 abort），未完成交付',
                  status: 'failed', failureKind: 'subagent-error', attempt,
                })
                return { status: 'failed' as const, result: 'node 被中断（signal 已 abort），未完成交付' }
              }
              const 证据日志 = typeof result.logFile === 'string' && result.logFile !== '' ? result.logFile : logFile
              const 证据 = inspectNodeEvidence(
                (await EventLog.restore(证据日志)).snapshot(), 证据日志, subagentId, result.stopReason,
              )
              const 裁决 = nodeDeliveryVerdict(证据)
              if (裁决.status === 'unverified') {
                await deps.annotate({
                  type: 'subagent/report', subagentId, result: `__evidence_unverified__: ${裁决.reason}`,
                  status: 'unverified', attempt,
                })
                return { status: 'unverified' as const, result: 裁决.reason }
              }
              if (裁决.status === 'failed') {
                // 与旁边既有的 `__subagent_error__:` 同形：标记可机械识别，回放看得出「为什么这是 failed」。
                await deps.annotate({
                  type: 'subagent/report', subagentId, result: `__evidence_missing__: ${裁决.reason}`,
                  status: 'failed', failureKind: 'evidence-missing', attempt,
                })
                return { status: 'failed' as const, result: 裁决.reason }
              }
              // 交付复现门（spec/workflow.md 演进「node 交付复现门」，G5-47 第三件）：证据门证明「worker 自己
              // 跑过并通过」，主控拿 worker 自报的那条命令**亲手再跑一遍**。不可复现 ⇒ failed，下游级联 skipped。
              const 复现 = await recheckNodeDelivery({ evidence: 证据, ...(runCommand === undefined ? {} : { runCommand }) })
              if (复现.status !== 'not-run') {
                // 同一 node 重试时只留**最后一次尝试**的复现结论（否则汇总里同一 node 既 ❌ 又 ✅）
                复现记录.set(node.id, {
                  nodeId: node.id,
                  command: 复现.command,
                  ok: 复现.status === 'reproduced',
                  ...(复现.status === 'failed' ? { detail: 复现.reason } : {}),
                })
              }
              if (复现.status === 'failed') {
                await deps.annotate({
                  type: 'subagent/report', subagentId, result: `__verify_not_reproduced__: ${复现.reason}`,
                  status: 'failed', failureKind: 'verify-not-reproduced', attempt,
                })
                return { status: 'failed' as const, result: 复现.reason }
              }
              await deps.annotate({
                type: 'subagent/report', subagentId, result: result.reply, status: 'completed', attempt,
                ...(result.usage === undefined ? {} : { usage: result.usage }),
                ...(result.cost === undefined ? {} : { cost: result.cost }),
              })
              return { status: 'completed' as const, result: result.reply }
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error)
              await deps.annotate({
                type: 'subagent/report', subagentId, result: `__subagent_error__: ${message}`,
                status: 'failed', failureKind: 'subagent-error', attempt,
              })
              return { status: 'failed' as const, result: message }
            }
          }

          let 最后: { status: 'completed' | 'failed' | 'unverified'; result?: string } = { status: 'failed', result: '未执行' }
          for (let attempt = 1; attempt <= 最大尝试; attempt += 1) {
            // 第一次沿用原文件名；重试用独立文件（防上一次的事件污染证据门）
            const logFile = join(SUBAGENTS_DIR, nodeLogFileName(subagentId, attempt))
            最后 = await 一次(attempt, logFile)
            if (最后.status === 'failed' && attempt < 最大尝试) {
              if (signal?.aborted === true || nodeSignal?.aborted === true) {
                return { status: 'failed' as const, result: `${最后.result ?? ''}（node 被单独中断，不再重试）` }
              }
              continue
            }
            break
          }
          return 最后
        },
        // 中断传播（`G5-21`）：编排是最长的工具调用 —— 父 run 停了，未开跑的 node 不再派出去
        {
          ...gateOpts,
          ...(signal !== undefined ? { signal } : {}),
          ...(deps.maxConcurrency === undefined ? {} : { maxConcurrency: deps.maxConcurrency }),
            ...(resumeFrom === undefined ? {} : { resumeFrom }),
          },
        )

      /**
       * **末波 verify 的终态裁决**（边界②）：`runWorkflow` 的波间门只在「还有未跑 node」时评估，
       * 所以末波（以及**平铺 DAG** = 只有一波）声明的 `verify` 一次都不会跑。这里在 run 之后对
       * 「本轮真执行过、声明 verify、从未被门评估、且 completed」的 node 补跑一次：
       * - 通过 ⇒ 只留痕；
       * - 不过 ⇒ **按命令归属**只把声明失败命令的 node 判 failed（不整波连坐）。
       * 没有 runCommand ⇒ 门本就不跑；父 run 已中止也不跑；resume 播种的 node 不在 `本次执行`
       * ⇒ 不重跑上一轮 verify（避免上游翻红、下游已跑完）。
       */
      if (runCommand !== undefined && signal?.aborted !== true) {
        const 末波待验 = parsed.nodes.filter((n) =>
          n.verify !== undefined && 本次执行.has(n.id) && !已评估.has(n.id) && results[n.id]?.status === 'completed')
        if (末波待验.length > 0) {
          const commands = [...new Set(末波待验.map((n) => n.verify!))]
          const record = await evaluateWaveGate({ wave: Math.max(0, waves.length - 1), commands, runCommand })
          门记录.push(record)
          const 失败命令 = new Set(
            record.checks.filter((c) => c.status === 'failed' || (c.blocking === true && c.status !== 'passed')).map((c) => c.command),
          )
          for (const n of 末波待验) {
            if (!失败命令.has(n.verify!)) continue
            results[n.id] = { status: 'failed', result: `末波波间门未通过：${n.verify}` }
          }
        }
      }
      } catch (error) {
        // ③ 收尾：start 之后任何 throw（fatal / resumeFrom / 末波门执行器）都补一条 workflow/end，
        // 不再留半截轨迹；原始错误照旧上抛（G5-42 不吞）。
        const message = error instanceof Error ? error.message : String(error)
        const partial = error instanceof WorkflowFatalError
          ? error.partial
          : (Object.keys(results).length > 0
              ? results
              : (Object.fromEntries(parsed.nodes.map((n) => [n.id, { status: 'skipped' as const, result: `编排致命错误：${message}` }])) as WorkflowResults))
        try {
          await deps.annotate({ type: 'workflow/end', workflowId, results: 结果条目(partial) })
        } catch {
          // 收尾失败不遮原始错误
        }
        throw error
      }

      // results 按 nodeId 规范序（防子代理完成时序导致重放 diff 不稳）
      const resultsSorted = 结果条目(results)
      try {
        await deps.annotate({ type: 'workflow/end', workflowId, results: resultsSorted })
      } catch (error) {
        // workflow/end annotate 失败不崩整个 run——结果已在 subagent/report 可回放，降级 error result
        return { kind: 'error', message: `workflow: 落 workflow/end 失败（${error instanceof Error ? error.message : String(error)}）` }
      }

      // 门结果与 node 结果一起回给模型（**真被消费的数据**）：过了也留痕——「这一波跑了什么、结论如何」。
      // 复现记录按 nodeId **规范序**（node 是并行跑的，完成时序不同会让重放 diff 不稳——同上面 resultsSorted 的理由）。
      const 门摘要 = 门记录.length === 0 ? '' : `\n${门记录.flatMap(formatWaveGate).join('\n')}`
      const 复现摘要 =
        复现记录.size === 0
          ? ''
          : `\n${formatRechecks([...复现记录.values()].sort((a, b) => compareNodeIds(a.nodeId, b.nodeId))).join('\n')}`
      return { kind: 'success', output: renderResults(results) + 门摘要 + 复现摘要 }
    },
  }

  /**
   * ② **工具错误是结果不是崩溃**（`tool.ts:3`）：注册表读失败、`annotate` 写日志失败、
   * 波间门执行器抛错这类「可预期但会 throw」的路径，此前会穿透 `tool-dispatch` → `Scheduler.run`
   * （那里也没有兜底）把整个会话 run 崩掉。这里统一转成 `{kind:'error'}` 回给模型，并保留原始
   * 错误文案（例如 `corrupt workflow-defs log at …` / `format version 99`）让它能照着改。
   * 后缀用中性的「工具错误（已结果化）」而不是「未崩溃」：直跑入口会把这段 message 再抛成
   * CLI 错误，写「未崩溃」会与退出码自相矛盾（② 对抗审查）。
   *
   * 与编排层分工：`runWorkflow` 对 **node 失败**（worker 报错/证据不足）仍返回 `failed` 结果、
   * 同批其它 node 照跑；只有**编排层致命错**（execute 注入面抛错）才上抛——上抛到这里就被收口，
   * 所以「fatal 不溶解」是编排层的判据，不是「工具必须把异常抛给调度器」。
   */
  return {
    ...原生,
    async run(input, signal) {
      try {
        return await 原生.run(input, signal)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        const action = typeof input.action === 'string' && input.action !== '' ? input.action : 'run'
        return { kind: 'error', message: `workflow: action=${action} 执行失败（${message}）——工具错误（已结果化）` }
      }
    },
  }
}
