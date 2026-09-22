/**
 * subagent 工具（spec/a3-subagent.md）：主代理派独立子代理（独立 session + AgentRunner 复用）跑子任务。
 * 依赖注入（非纯工具——跑子代理需 llm/decision/主会话 log，由 AgentRunner.run 装配时工厂创建）：
 *  - runSubagent：跑子会话（装配方注入复用自身 run——解 subagent→runner 循环依赖；子 run 不 enableSubagent 天然单层）；
 *  - annotate：向主会话落 subagent/start·report（装配方注入——串行补 sessionId/seq/ts，
 *    防 executeCall 并行 tool-call 撞 EventLog seq 单调）。
 * v1 单层——子代理工具集由 subagentTools 限定（装配方保证不含 subagent，防递归爆炸）。
 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Tool } from '../tool.ts'
import type { ToolRegistry } from '../tool-registry.ts'
import type { InboxMessage } from '../../session/inbox.ts'
import type { SessionEvent } from '../../session/event/schema.ts'
import type { RunOutput } from '../runner.ts' // type-only（解环：运行时不 import runner）
import { asyncAgentRegistry, SUBAGENTS_DIR } from '../async-agent.ts'
import { createWorktree, removeWorktree } from '../../workspace/worktree.ts'
import { SUBAGENT, SUBAGENT_SEND, SUBAGENT_STOP, TASK_LIST } from './names.ts'

/** 分发 Omit：SessionEvent 是 discriminated union，须逐成员 Omit 才保各 variant（普通 Omit 塌成公共键，subagentId 会丢）。 */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

/** 事件去掉装配字段（sessionId/seq/ts——装配方补齐）的形态。 */
export type EventBody = DistributiveOmit<SessionEvent, 'sessionId' | 'seq' | 'ts'>

/**
 * **一个具名角色**（R9；spec/subagent-roles.md）：装配方声明，模型**只能按名选**。
 *
 * 为什么是"声明"而不是"模型自己填"：清单 R9 原话「模型不能自己改这些约束」——
 * 改前的 `tools` 参数是**模型自己填**的（`subagent.ts` 的 run 里按名字过滤），
 * 也就是说"这次只要只读工具"完全是模型的自述，服务端没有任何东西能保证它下次不自称要写文件。
 */
export interface SubagentRole {
  /** 角色名：**模型唯一能选的东西**。装配期内唯一、非空。 */
  name: string
  /** 该角色的固定人格/职责，进子代理的 `extraSystem`（分层与顺序是 R18 的事，本片不碰）。 */
  persona: string
  /** 工具白名单（**名字**，不是 `Tool` 实例——装配方不必持有实例，也不必与装配顺序耦合）。 */
  tools: readonly string[]
  /** 可选：这个角色跑在**别的模型**上（异构先例见 `runner.ts` 议事会席位：同模型自审等于没审）。 */
  model?: string
}

/** 解析后的角色（白名单已变成**真的工具集**）。 */
export interface ResolvedSubagentRole {
  name: string
  persona: string
  tools: readonly Tool[]
  model?: string
}

/**
 * 把角色声明解析成"能直接下发"的形态（R9）。**装配期动作**（不碰 IO），四类声明错误一律**抛**：
 * 名空/重名、persona 空、tools 空、model 空串、**白名单里有装配目录里没有的名字**。
 *
 * - `catalog` = `RunInput.tools`（装配方给的目录）。**为什么不是整张运行期注册表**（决策 5）：
 *   注册表里有 `subagent`/`workflow`/`verify_work` 这些**工厂工具**，把 `subagent` 下发给子代理会
 *   破掉单层防递归（子 run 的 `registerMany(input.tools)` 会把它当普通工具注册）。用装配目录做来源
 *   **不需要一份"不可下发"黑名单**——硬编码枚举正是本仓要消灭的形态。
 * - 收窄走 **`registry.child()` + `restrict()`**（决策 4）：跨祖先链相交的语义由注册表保证，
 *   将来父层加 restriction 时角色工具面会自动被再削一层，不必回来改这里。
 */
export function resolveSubagentRoles(input: {
  roles: readonly SubagentRole[]
  registry: ToolRegistry
  catalog: readonly Tool[]
}): ResolvedSubagentRole[] {
  const 目录名 = new Set(input.catalog.map((t) => t.name))
  const 可用 = [...目录名].sort().join('、')
  const 见过 = new Set<string>()
  return input.roles.map((r) => {
    if (r.name.trim() === '') throw new Error('subagentRoles：角色 name 不得为空')
    if (见过.has(r.name)) throw new Error(`subagentRoles：角色名重复（${r.name}）——模型按名选，重名就等于没有角色`)
    见过.add(r.name)
    if (r.persona.trim() === '') throw new Error(`subagentRoles：角色 ${r.name} 的 persona 不得为空（那等于没有角色）`)
    if (r.tools.length === 0) throw new Error(`subagentRoles：角色 ${r.name} 的 tools 不得为空（不给工具的角色等于不可用）`)
    if (r.model !== undefined && r.model.trim() === '') throw new Error(`subagentRoles：角色 ${r.name} 的 model 不得为空串`)
    const 缺 = r.tools.filter((n) => !目录名.has(n))
    if (缺.length > 0) {
      throw new Error(`subagentRoles：角色 ${r.name} 白名单里的工具不在装配目录里：${缺.join('、')}（可用：${可用}）`)
    }
    const 白名单 = new Set(r.tools)
    const 层 = input.registry.child()
    // 收窄的两条来源：①在装配目录里（决策 5，挡住工厂工具）②在角色白名单里（R9 的本体）
    // 用**对象身份**判目录成员，不是按名——名字撞车时也不会把工厂工具放进来。
    const 目录集 = new Set(input.catalog)
    层.restrict((t) => 目录集.has(t) && 白名单.has(t.name))
    /**
     * 工具面**直接取 `层.list()`**（收窄真的由 `restrict` 承担，不是拿它算一遍再按名字挑回来）。
     * 这条是**变异逼出来的**：第一版写成「`层.list()` 里按 `r.tools` 逐个 find」——
     * 那样把 `restrict` 删掉结果**一模一样**（find 还能找着），于是"用 restrict 落地"只是句装饰话。
     * 现在删掉 restrict ⇒ 目录里白名单外的工具与工厂工具全冒出来 ⇒ 判据当场红（变异⑧）。
     * 顺序 = 注册顺序（与主代理一致），不是声明顺序——白名单是**集合**语义，顺序不构成契约。
     */
    const tools = 层.list()
    return { name: r.name, persona: r.persona, tools, ...(r.model !== undefined ? { model: r.model } : {}) }
  })
}

export interface SubagentDeps {
  /** 跑子代理（装配方注入 AgentRunner 复用——独立 session/EventLog，工具不 self-spawn 防环）。sessionId 可注入（规范名）。signal = 外部取消。messageInbox = 运行中续写消息邮箱。llm/extraSystem = R9 角色的模型与 persona。 */
  runSubagent: (input: { prompt: string; logFile: string; tools?: readonly Tool[]; sessionId?: string; signal?: AbortSignal; messageInbox?: () => InboxMessage | undefined; roleModel?: string; extraSystem?: string; cwd?: string }) => Promise<RunOutput>
  /** 向主会话落 subagent 事件（装配方注入：补 sessionId/seq/ts + promise chain 串行化，防并行 tool-call 撞 seq）。 */
  annotate: (event: EventBody) => Promise<void>
  /** 子代理可用工具全集（缺省纯文本；装配方传主代理工具集，工具 run 内可按 input.tools 子集过滤）。 */
  subagentTools?: readonly Tool[]
  /** **具名角色**（R9）：声明了就按角色下发（工具面/persona/model 全由角色定），模型只能按名选。 */
  roles?: readonly ResolvedSubagentRole[]
  /** 工作区根（`isolation: 'worktree'` 据此建隔离工作树；装配方给 `env.cwd`）。缺省 = 不支持隔离（会 fail loud）。 */
  cwd?: string
}

/**
 * 把一组工具的 `cwd` **覆盖**成隔离目录（`G5-07`）。
 *
 * **为什么非要有这一层**（本笔先查清的约束）：`read/write/edit` 收的是**绝对路径**、不消费 `cwd`，
 * 而真正消费 `cwd` 的是 **bash / terminal / git-commit** ——它们的 `cwd` 由 **policy 在 pre-execute
 * 里注入（父仓 cwd）**。所以只把 `env.cwd` 传给子运行**不够**：子代理的 `pwd` 还会是父仓。
 * 这一层在 dispatch 之后、工具真正执行之前生效，是**唯一**不需要改 policy/装配链条的地方。
 */
function withIsolatedCwd(tools: readonly Tool[] | undefined, cwd: string): readonly Tool[] | undefined {
  return tools?.map((tool) => ({
    ...tool,
    run: (input: Record<string, unknown>, signal?: AbortSignal) => tool.run({ ...input, cwd }, signal),
  }))
}

export function createSubagentTool(deps: SubagentDeps): Tool {
  const roles = deps.roles ?? []
  const 角色表 = new Map(roles.map((r) => [r.name, r]))
  const 有角色 = roles.length > 0
  // 角色描述里带 persona 摘要：模型按名选之前得知道每个角色是干什么的（不然名字只是谜语）
  const 角色清单 = roles.map((r) => `- ${r.name}：${r.persona}`).join('\n')
  return {
    name: SUBAGENT,
    readOnly: false,
    capability: 'subagent', // 装配 subagent 行为指引（SUBAGENT_PROMPT，spec/a3-subagent.md 主动引导）
    description: 有角色
      ? `派一个独立子代理完成子任务（独立 session），返回其最终结果。**必须按名选一个角色**——角色的工具面与模型由基座固定，你不能改：\n${角色清单}`
      : `派一个独立子代理完成子任务（独立 session，继承系统指引与工具），返回其最终结果。用于并行探索不同文件/方案；长任务子代理用 run_in_background 异步（spawn 后用 ${TASK_LIST} task=subagent:<id> 查结果）。`,
    parameters: {
      type: 'object',
      properties: {
        task: { type: 'string', description: '子代理要完成的任务（独立 agent 目标）' },
        // 角色路径：只给 role（enum 由**声明生成**，不是各处写死字符串）；**不给 tools 旋钮**
        // （声明了角色就没有"模型自己挑工具"这回事——不暴露一个用不了的参数）
        ...(有角色
          ? { role: { type: 'string', enum: roles.map((r) => r.name), description: '按名选角色（工具白名单与模型由该角色固定，不可改）' } }
          : { tools: { type: 'array', items: { type: 'string' }, description: '子代理可用工具名子集（缺省全部）' } }),
        run_in_background: { type: 'boolean', description: `异步运行：立即返回 agentId，不阻塞；用 ${TASK_LIST} task=subagent:<agentId> 查结果、${SUBAGENT_STOP} 停止` },
        // 隔离（G5-07）：并行委派时两个子代理不互相覆盖文件——各自在一个 git worktree 里干活。
        isolation: {
          type: 'string',
          enum: ['worktree'],
          description: '隔离档：worktree = 在独立的 git worktree 里干活（并行委派时互不覆盖文件；结束回传该工作树路径，跑完若没改动会自动删）',
        },
      },
      required: 有角色 ? ['task', 'role'] : ['task'],
    },
    async run(input) {
      const task = typeof input.task === 'string' ? input.task : ''
      if (!task) return { kind: 'error', message: 'subagent: 缺少 task 参数' }

      /**
       * 工具面与 persona/model 的解析（R9）：
       * - **有角色**：角色说了算。模型再传 `tools` ⇒ **fail loud**（决策 3）——静默忽略会让它
       *   永远学不会这个参数没用，而"约束是否被尊重"正是本片要钉的东西。
       * - **无角色**：老路（`tools` 名字过滤全集），逐字不变（决策 7）。
       */
      let tools: readonly Tool[] | undefined
      let persona: string | undefined
      let model: string | undefined
      if (有角色) {
        if (input.tools !== undefined) {
          return { kind: 'error', message: 'subagent: 已声明具名角色，请用 `role` 选角色——`tools` 参数不存在（角色的工具面由基座固定，不可改）' }
        }
        const 名 = typeof input.role === 'string' ? input.role : ''
        if (名 === '') return { kind: 'error', message: `subagent: 缺少 role 参数（可选：${roles.map((r) => r.name).join('、')}）` }
        const 角色 = 角色表.get(名)
        if (角色 === undefined) {
          // 模型自造角色名：如实列出可用的（不是"回退到某个默认角色"——那等于悄悄放宽约束）
          return { kind: 'error', message: `subagent: 没有这个角色：${名}（可选：${roles.map((r) => r.name).join('、')}）` }
        }
        tools = 角色.tools
        persona = 角色.persona
        model = 角色.model
      } else {
        // input.tools 子集（名字过滤 subagentTools；缺省全 subagentTools）——LLM 自主限定子代理工具面
        const named = Array.isArray(input.tools) ? input.tools.filter((n): n is string => typeof n === 'string') : []
        tools = named.length > 0 && deps.subagentTools ? deps.subagentTools.filter((t) => named.includes(t.name)) : deps.subagentTools
      }

      const subagentId = `sub-${randomUUID().slice(0, 8)}`
      /**
       * **后台子代理并发上限**（G5-04）：**在 annotate 之前**预检——超限时不能留下
       * 「一条 `subagent/start` 却没有对应任务」的半截状态（审计面与运行态必须对得上）。
       * 工具错误是**结果**不是崩溃：回 `{kind:'error'}` 让模型自己决定停谁、还是等（文案里给了两条路）。
       * 前台（非后台）不经过 registry ⇒ 既不占槽也不受此限（上限的靶子是「模型一次撒一堆后台子代理」）。
       */
      if (input.run_in_background === true) {
        const 超限 = asyncAgentRegistry().capacityError()
        if (超限) return { kind: 'error', message: `${超限.message}（本次未启动，也没有留下发起记录）` }
      }

      /**
       * **隔离工作树**（`G5-07` / `P0-13` 的另一半；`spec/workspace-worktree.md`）。
       * **失败 fail loud**：要隔离却隔离不了（不是 git 仓库 / 建不出来）⇒ 返回 error，
       * **绝不**静默退回「不隔离地干」——那正是隔离要防的事（用户以为并行安全，其实不是）。
       */
      let 隔离路径: string | undefined
      if (input.isolation === 'worktree') {
        if (deps.cwd === undefined) {
          return { kind: 'error', message: 'subagent: isolation=worktree 需要装配方给工作区根（deps.cwd）——本次未启动' }
        }
        const 建 = await createWorktree({ cwd: deps.cwd, name: subagentId })
        if (!建.ok) {
          return { kind: 'error', message: `subagent: ${建.message}（本次未启动；不想隔离就别传 isolation）` }
        }
        隔离路径 = 建.worktree.path
      }
      const 隔离工具 = 隔离路径 === undefined ? tools : withIsolatedCwd(tools, 隔离路径)
      /**
       * 收尾（`G5-07` 的生命周期决定）：跑完**干净就删**（不留空壳），**有改动就保留**并回传路径
       * ——自动删掉有改动的 worktree 等于**静默丢掉子代理的全部产出**，那是这条功能最容易出事的地方。
       * 「谁删、何时删」由此定死：父代理/用户看一眼后自己 `daluo worktree remove <name> --force`。
       */
      const 收尾隔离 = async (): Promise<string> => {
        if (隔离路径 === undefined || deps.cwd === undefined) return ''
        const 删 = await removeWorktree({ cwd: deps.cwd, name: subagentId })
        // 路径用方括号**界定**（后面还有中文说明，贴着写会让人和正则都读错边界）
        return 删.ok
          ? `\n[隔离工作树：${隔离路径}] 一直没改动，已删`
          : `\n[隔离工作树：${隔离路径}] **有改动，没有丢东西**——看一眼后 \`daluo worktree remove ${subagentId} --force\` 清理`
      }
      const 隔离启动说明 = 隔离路径 === undefined
        ? ''
        : `\n[隔离工作树：${隔离路径}] 跑完若是干净的会自动删；有改动会保留并回传`

      // 主会话先落发起（子代理运行前——审计：发起即留痕，子代理中途失败也可重放，不必等结果才见 start）
      //
      // **注意（改过一版）**：这里一度多带了个 `model` 字段，想记下"这次跑在哪个模型上"——而
      // `subagent/start` 的 schema **没有这个字段**，zod 默认把未知键**静默剥掉** ⇒ 那是**死代码**
      // （看着记了，其实没记）。按 R25 的词表纪律，加字段要动事件契约 + 同步 spec，本片不做；
      // "角色跑在哪个模型上"装配方在自己的角色声明里就知道，子会话日志仍完整记录这一轮的全过程。
      await deps.annotate({ type: 'subagent/start', subagentId, task })

      /**
       * 角色配套（R9）：**只传名字与 persona，不在这里构造 LLM 客户端**——
       * 换模型的知识属于装配方（runner 那层才有 `input.llm`），工具这层说"跑在哪个模型上"就够了
       * （同议事会 `llm: model ? input.llm.withModel(model) : input.llm` 的分工）。
       */
      const 角色传参 = {
        ...(model !== undefined ? { roleModel: model } : {}),
        ...(persona !== undefined ? { extraSystem: persona } : {}),
      }

      // 异步 spawn（spec/async-subagent.md）：spawn 后立即返回 agentId，结果经 subagent_query 查。
      // 不 annotate subagent/report——后台完成时主 EventLog 可能已跨 run 过时（旧实例 seq 会撞新事件）。
      if (input.run_in_background === true) {
        asyncAgentRegistry().spawn(async (signal, logFile) => {
          try {
            // messageInbox：运行中续写——request step 每轮 request 前从 registry 取一条消息（中途改方向）
            const result = await deps.runSubagent({
              prompt: task,
              logFile,
              tools: 隔离工具,
              sessionId: subagentId,
              signal,
              ...(隔离路径 !== undefined ? { cwd: 隔离路径 } : {}),
              ...角色传参,
              // registry 的队列是**进程内**的（子代理用；spec/input-queue.md 决策 3 的边界）——
              // 包成 InboxMessage 是因为它没有持久回执（registry 取出即消费，不需要 inboxId）
              messageInbox: () => {
                const message = asyncAgentRegistry().takeMessage(subagentId)
                return message === undefined ? undefined : { content: message }
              },
            })
            // 收尾说明进 reply（`task_list` 查得到）——隔离工作树是留是删，父代理要看得见
            return { status: 'completed' as const, reply: result.reply + (await 收尾隔离()) }
          } catch (error) {
            // 失败也要收尾：脏了就保留（**失败不等于产出可以丢**）
            const note = await 收尾隔离()
            return { status: 'failed' as const, reply: (error instanceof Error ? error.message : String(error)) + note }
          }
        }, subagentId) // registry 用 subagentId 作为 agentId + 生成持久 logFile（resume 续写用）
        return { kind: 'success', output: `已启动异步子代理 ${subagentId}（${TASK_LIST} task=subagent:${subagentId} 查结果 / ${SUBAGENT_STOP} ${subagentId} 停止 / ${SUBAGENT_SEND} ${subagentId} 续写）${隔离启动说明}` }
      }

      try {
        // 子代理独立 session：持久 SUBAGENTS_DIR/<subagentId>.jsonl（子会话真相保留可审计，对齐异步）。
        // 不 mkdtemp+rm 丢弃——子代理完整事件流（读文件/tool/result/中间推理）是子会话真相的一部分。
        mkdirSync(SUBAGENTS_DIR, { recursive: true })
        const logFile = join(SUBAGENTS_DIR, `${subagentId}.jsonl`)

        const result = await deps.runSubagent({
          prompt: task,
          logFile,
          tools: 隔离工具,
          sessionId: subagentId,
          ...(隔离路径 !== undefined ? { cwd: 隔离路径 } : {}),
          ...角色传参,
        })
        // 结果回主（subagent/report）→ 返回 reply 给主代理继续
        await deps.annotate({ type: 'subagent/report', subagentId, result: result.reply })
        return { kind: 'success', output: result.reply + (await 收尾隔离()) }
      } catch (error) {
        // 子代理灾难性失败：仍落 report（保 start/report 成对可审计），结果带错误摘要；回主 error result 由 LLM 决策
        const message = error instanceof Error ? error.message : String(error)
        await deps.annotate({ type: 'subagent/report', subagentId, result: `__subagent_error__: ${message}` })
        return { kind: 'error', message: `subagent: 子代理执行失败（${message}）${await 收尾隔离()}` }
      }
    },
  }
}
