/**
 * Tool 接口（spec/tools.md 决策 1）。在 core——核心定义抽象，tool-dispatch step 调用/注册，不反向依赖实现。
 * 工具错误是结果不是崩溃：run 失败返回 {kind:'error'} 而非 throw（回 LLM 决策）。
 */
import type { ToolResultImage } from '../session/event/schema.ts'
import type { ExitSemantics } from './command-semantics.ts'
import type { FalseGreenEvidence } from './false-green.ts'

export interface Tool {
  name: string
  description: string
  /** 参数 JSON schema（OpenAI tools 格式 parameters 部分，喂 LLM 用）。 */
  parameters: Record<string, unknown>
  /**
   * 结果预算声明（字符，spec/result-budget.md）：dispatch 层对该工具产物做统一字符预算，
   * 超 `effectiveLimit` 落盘 + persisted-output stub。缺省 = DEFAULT_MAX_RESULT_SIZE_CHARS；
   * 声明更小取 min；**Infinity = 绝不落盘预算**（read——内容即代码本体，由自身语义护栏限尺寸）。
   * 执行旋钮，不喂 LLM（不进 parameters/description）。
   */
  maxResultSizeChars?: number
  /**
   * 只读 = 无外部世界副作用（不写文件/网络/进程）。**必填**——强制显式声明副作用，
   * 消除「按工具名猜只读与否」的 if 链（spec/tool-registry.md）。
   * 仅 append 会话事件日志的元数据工具（goal/todo/enter·exit_plan_mode）也标 true——
   * 它们不改外部世界，plan 模式只读护栏据此放行（spec/plan-mode.md）。
   * 消费：policy read-only profile 自动放行门 + plan 模式只读护栏。
   */
  readOnly: boolean
  /** path 参数须 cwd 白名单（路径逃逸/ask-paths/相对路径重写）。消费：policy 路径门。 */
  pathScoped?: boolean
  /** 文件状态门参与者 + dispatch 切片/后置诊断判别。消费：file-gate + tool-dispatch。 */
  fileAccess?: ToolFileAccess
  /** bash 命令工具（禁命令 + DSL + 逃逸检测 + sandbox 注入）。消费：policy bash 专支。 */
  shell?: boolean
  /**
   * **声明式高风险**（P1-09 的「声明驱动高风险集合」）：这个工具的调用要过 Guardian 审查。
   * 缺省四个（bash/edit/write_file/multiedit）**永远在**——声明只能**加**，不能摘掉内置的那四个
   * （摘掉等于用一条声明关掉安全门）。消费：`guardian.ts` 的 `isHighRiskTool(name, meta)`。
   */
  guardianReview?: boolean
  /**
   * **只许动「本会话自己写出来的文件」**（spec/web-git.md 演进节）：dispatch 会把从**事件日志**推导出的
   * 归属清单注入进 `input.sessionWrittenPaths`（Tianshu 的 `ownedFiles` 同款形状）。消费：提交工具。
   * 为什么要走注入而不是工具自己查：会话/日志不在工具手里（工具只有 input），
   * 而 tool-dispatch 那一步**同时握着 log 与 call**——那是唯一不需要新状态的地方。
   */
  ownershipScoped?: true
  /**
   * **每次调用都要一份「会话出处」**（G4-19；2026-09-22 自审修正）：dispatch 会注入
   * `input.provenance = { sessionId, seq }`——**seq 是该次 tool-call 所在事件**的那一条。
   *
   * 为什么走注入而不是进程内单例（原实现的问题）：①并发两个会话会**互相改写**，一个 run 的 `finally`
   * 会把另一个 run 的出处清成 `{kind:'user'}` ⇒ 写出**假溯源**并永久落进记忆日志；
   * ②`origin.seq` 取的是「run 开头算一次」的值（新会话恒为 1、续跑是上一轮末条），不是这次调用。
   * 与 `ownershipScoped` 同款做法：dispatch 那一步**同时握着 log 与 call**，是唯一不需要新状态的地方。
   * 消费：记忆工具（remember）据此记 `{kind:'session', sessionId, seq}`。
   */
  provenanceScoped?: true
  /**
   * **每次调用都要知道「我是哪一次调用」**（S-06；`spec/permission-provenance.md` 决策 3）：
   * dispatch 会把**本次 tool-call 的 id** 注入进 `input.toolCallId`。
   *
   * 消费：派子运行的三个工具（`subagent` / `workflow` / `spawn_teammate`）——它们把子运行发起的
   * 权限请求标上「**哪一次调用**派的」（`origin.parentToolCallId`）。
   * 与 `provenanceScoped` 同款做法（dispatch 同时握着 log 与 call，是唯一不需要新状态的地方），
   * 但**不是同一个字段**：那个给的是 `{sessionId, seq}`（会话出处），这个给的是**本次调用**的 id。
   */
  toolCallScoped?: true
  /**
   * **每次调用都要知道「在哪个目录跑」**：dispatch 会把**会话当前工作目录**注入进 `input.cwd`
   * （会话里 `cd` 过就跟到 cd 之后的位置，不是 run 的起点根）。
   *
   * 消费：委派外部 agent 的插件工具（`@daluo/plugin-external-subagent`）——它要 spawn 的子进程
   * 必须落在父会话的工作目录里。**为什么必须有这个字段**：今天 cwd 只有两条到达工具的路——
   * `shell` 类由 policy 在 pre-execute 里注入、`pathScoped` 类从参数里取路径；一个两者都不是的
   * 插件工具**没有任何办法**拿到它，只能退到 `process.cwd()`，而 HTTP server 的 `opts.cwd` 与进程
   * cwd 可以不同 ⇒ 外部 agent 会在**错的目录**里干活，且不报错。
   *
   * 与 `provenanceScoped` / `toolCallScoped` 同款：dispatch 那一步同时握着会话状态与调用，
   * 是唯一不需要新状态的地方。**不给模型选**：`cwd` 不进 `parameters`，模型填了也只会被覆盖。
   */
  cwdScoped?: true
  /**
   * **脚本执行面**（`R-01`）：dispatch 要注入「执行一次内层工具调用」的回调 + 会话级 `state`。
   * 与 `provenanceScoped` 同一条理由——只有 dispatch 那一层同时握着 log / decision / ask 通道。
   */
  replScoped?: true
  /**
   * **会向界面发请求的工具**（issue #89，spec/open-file-request.md）：dispatch 给它注入
   * `input.界面请求通道`（绑当前会话日志的进程内流）。目前只有 `open_file`。
   */
  uiRequest?: true
  /**
   * **交互式 shell 会话工具**（终端：open/send/read/signal/close，spec/policy.md 演进节）。
   *
   * 与 `shell` 的区别是**没有 `command` 字符串可判**（会话是长事务、输入是流）：所以它的门只看
   * **档位 + 沙箱**，且**复用 bash 的同一批判定函数**（`bashAutoApprove` / 沙箱规格构造）——
   * 判据里有一条**逐组合对账**：同 profile/plan/后端下，它与 bash 的 allow/ask/deny 必须一致。
   * 消费：policy 的交互式 shell 支（注入 `sandbox` + `shellTier`，后者供会话**钉档**比较）。
   */
  interactiveShell?: boolean
  /**
   * **直接触达外部世界**（网络 / 外部服务）：声明它即受 profile 档位约束（read-only / workspace 档 → ask）。
   *
   * **与 `readOnly` 的分工**（2026-09-16 补，修「read-only 档下能自由出网」那条缺口）：
   * `readOnly` 说的是**改不改状态**；`external` 说的是**跨不跨出这台机器**。两者都要有——
   * subagent / workflow / remember 等编排与记忆工具都是 `readOnly: false`（它们改本仓/会话状态），
   * 但**不**跨出去，拿"有副作用"当代理判据会把它们一起拦（那是误伤）；
   * 而 `web_fetch` 与插件写的网络工具必须拦。
   * 消费：policy 档位 gate（非路径类工具此前**没有**任何档位约束）。
   */
  external?: boolean
  /** 系统提示行为模块装配判别（memory/todo/goal/plan/subagent/workflow/session-search/skill/team）。消费：request-step 按此注入对应行为指引 prompt。 */
  capability?: 'memory' | 'todo' | 'goal' | 'plan' | 'subagent' | 'workflow' | 'session-search' | 'skill' | 'team' | 'verify' | 'code-graph' | 'working-directory' | 'computer-use'
  /** 并发安全谓词（预留：批 5/6 并发分组接线；本基不接线，工具当前全并行）。 */
  isConcurrencySafe?: (input: Record<string, unknown>) => boolean
  /** dispatch 级超时兜底（已接线，见 spec/tool-registry.md 演进节）。 */
  timeoutMs?: number
  /**
   * **呈现元数据**（spec/tool-registry.md 演进节「工具自带人话标题」）：
   * 工具自己知道自己在干什么，比「让 UI 从参数里猜」准得多（对齐 dsh 的 `{card,title}`：
   * 它的每类工具各有一套呈现，我们只借「工具负责说清这一步是什么」这一半）。
   *
   * 契约：**纯函数**（只看 input，不做 I/O、不读时间/随机），因为 dispatch 会把它写进
   * `tool/result.present` 落日志——不纯的话重放就对不上了。**执行旋钮，不喂 LLM**
   * （同 maxResultSizeChars：不进 parameters/description）。
   */
  present?: (input: Record<string, unknown>) => { title: string; kind?: string } | undefined
  /**
   * **调用它即结束本回合**（run 收尾，spec/tool-registry.md 演进节）。
   * 命中它的批仍照常执行与落盘，但 dispatch 出口走 `end`；runner 取该工具**产出**作 reply。
   * 首例：`exit_plan_mode`（交计划 = 把活儿交出去，不该继续探索）。
   */
  concludesTurn?: true
  run(input: Record<string, unknown>, signal?: AbortSignal): Promise<ToolOutcome>
}

/** 文件门操作语义（file-gate 三态：read 去重 / write·edit read-first + 防陈旧）。 */
export interface ToolFileAccess {
  op: 'read' | 'write' | 'edit'
}

/** 工具执行元数据（喂 LLM 之外的执行期字段；dispatch 提取后随 PendingToolCall 传给 policy/file-gate）。 */
export type ToolMetadata = Pick<Tool, 'readOnly' | 'pathScoped' | 'fileAccess' | 'shell' | 'interactiveShell' | 'ownershipScoped' | 'provenanceScoped' | 'capability' | 'external' | 'maxResultSizeChars' | 'guardianReview'>

/** 工具执行结果（区别于 schema.ts 的 ToolResult——那是 tool/result 事件类型）。 */
export type ToolOutcome =
  /**
   * `images`：这次产物带回的**图像引用**（截图类工具用，spec/mcp-client.md 演进节）。
   * 只给「图在哪」，字节仍在磁盘；模型能不能看到由请求侧（模型声明视觉与否 + 上限）决定。
   */
  /**
   * `exitSemantics`：**否定退出码**的语义元数据（命令类工具，现在只有 bash；G2-20）。
   * 与 `output` 分开的理由见 `session/event/schema.ts` 的 `tool/result.exitSemantics`：
   * output 会过结果预算，判定事实不能挂在会被改写的东西上。存在即「跑完了、答案是否定」。
   */
  | {
      kind: 'success'
      output: unknown
      images?: readonly ToolResultImage[]
      exitSemantics?: ExitSemantics
      /**
       * `falseGreen`：**自称跑了测试但其实零用例**的证据（命令类工具，现在只有 bash；G5-48 / P0-04）。
       * 与 `exitSemantics` 同款理由（不过结果预算）：`output` 会被预算换成 stub，挂在正文形状上的
       * 「No test files found」会被冲掉，完成门于是把「什么都没验」重新看成「验过了」。
       * 存在即「这条命令**没验到东西**」——既不算通过也不算失败（同否定退出码的处置）。
       */
      falseGreen?: FalseGreenEvidence
      /**
       * `unchanged`：**工具自报「世界没有变，我在等」**（2026-10-22，GitHub issue #1；spec/repeat-reminder.md 决策 10）。
       *
       * 为什么需要它：重复门（doom-loop 第 3 次 / repeat-guard 第 12 次）判的是**调用形状**——
       * 而「等待」的定义恰好是「同参数、同结果」，于是一个合法的轮询（`stage_status {runId}` ×20）
       * 会被当成原地打转掐掉。真实宿主为此被迫把等待改成服务端长轮询（让工具自己阻塞 60~180 秒），
       * 等于让工具实现去适配门的策略。
       *
       * **只认自报，不做 `readOnly + 结果相同` 的推断**：那种推断会把「只读工具同参同结果」整类放走，
       * 而那正是 2026-09-14 那次事故（同参同结果无限重复，三道旧防线全够不着）的形态——
       * 门的看家本领不能被「可能是等待」豁免掉。谁知道自己在等，谁来说。
       *
       * **与 `output` 分开**：这是判定事实，不是模型正文——`output` 会过结果预算被换成 stub，
       * 挂在正文形状上迟早被冲掉（与 `exitSemantics`/`falseGreen` 同款理由）。
       */
      unchanged?: true
      /**
       * **结构化载荷**（`X-01`，spec/tool-result-data.md）：给**渲染层**看的结构化事实，**不喂 LLM**。
       * 与 `output` 分开的理由同 `exitSemantics`：output 会过结果预算，结构化事实不该被字数改写。
       * 可选 ⇒ 给不出来的工具继续只用文本（不为了统一而编造结构）。
       */
      data?: unknown
    }
  | { kind: 'error'; message: string }
