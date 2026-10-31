/**
 * 权限询问的**执行侧收口**（`spec/permission-response.md` 决策 2/3、`spec/ask-channel.md`）。
 *
 * 为什么独立成文件：`tool-dispatch.ts` 触到 800 行红线（`check:source-budget` 的 `new-boulder`），
 * 而这块是**语义内聚的一整片**（选项补齐 / 改后批准重检 / 有界 / 中止赛跑），挪出来是治本
 * （照 `stale-asks.ts` 从 ask-channel 拆出的先例），不是往账本里记一笔。
 *
 * 2026-10-31 加的那条：ask 等待**绑定 run 生命周期**——`signal` 原样进宿主请求，且这里自己与
 * abort 赛跑（宿主不认这个字段时 run 也不能被拖到 5 分钟超时）。
 */
import type { Context } from '@daluo/cordis'

import { dispatchPreExecute, type ToolPreExecution } from '../hooks/decision-points.ts'
import type { AskOrigin } from '../session/event/schema.ts'
import type { PermissionAnswer, PermissionRequest } from '../session/ask-channel.ts'
import { POLICY_DENY_PREFIX } from './denial.ts'
import { permissionOptionsFor, type PermissionOption, type RiskLevel } from './permission-options.ts'
import { parametersToZod } from './tool-schema.ts'
import type { Tool } from './tool.ts'

/**
 * 「改后批准」的轮数上限（`spec/permission-response.md` 决策 2）。
 *
 * 参考实现**没有**上限（它的循环由人 + GUI 驱动，每一轮都要人动手）；daluo 的通道是
 * **程序可调**的（`/answer` 是 HTTP 端点）⇒ 无上限等于**一个客户端 bug 就能让会话永久挂住**。
 * 到顶即拒（fail-safe 偏拒），**不是放行**。
 */
const MAX_MODIFY_ROUNDS = 3

/** ask 的一轮（重检后可能换一份：新的 question / 新的注入 input / 新的选项）。 */
interface AskRound {
  question: string
  input?: unknown
  options?: PermissionOption[]
  allowModify?: boolean
  /** 这次确认的风险档（`spec/permission-response.md` 演进 S-03）——请求方声明，随请求上 wire。 */
  riskLevel?: RiskLevel
}

/** 一轮确认的结果（执行侧只看这三种）。 */
type AskOutcome =
  | { kind: 'allow'; input: unknown }
  | { kind: 'modify'; input: unknown }
  | { kind: 'deny'; reason: string }

/**
 * 解决一次权限询问（`spec/permission-response.md` 决策 2/3）——**唯一**的 ask 收口。
 *
 * 三件事在这里同时成立，缺一不可：
 * ①**选项由请求方给出**：policy 给了就用它；第三方 policy 插件没给就补一套**最保守**的
 *   （`once` 档：不给会话选项——没人声明过这次确认能被记住，我们不替请求方发明会话语义）。
 * ②**改后批准必须重过 policy**：改写后的输入**不许沿用改写前的放行**（参考
 *   `permission-flow.ts:240-255` 的注释原文「修改后的输入不能沿用修改前的权限结果」），
 *   且重检后仍是 ask 就**再问一轮**（不是「改了就放」），并**有界**（见 `MAX_MODIFY_ROUNDS`）。
 * ③**改写后的输入先过 schema**：否则它会一路走到段3 才以普通参数错误收尾——
 *   那是把「用户改的」与「模型写错的」混成一种失败。
 */
export async function resolvePermissionAsk(args: {
  decision: import('@daluo/cordis').Context
  preExec: ToolPreExecution
  first: AskRound
  callInput: unknown
  toolName: string
  tool?: Tool
  askUser?: (question: string) => Promise<boolean>
  askPermission?: (request: PermissionRequest) => Promise<PermissionAnswer>
  /**
   * 本次判定的**来源**（`spec/permission-provenance.md`）：本次 run 是某个子运行（子代理 / workflow node /
   * 团队成员）时由装配方给出，**原样贴进每一次请求**（含「改后批准」的后续轮——是**谁**在问不随轮次变）。
   * 主 run 不传 ⇒ 请求不带来源（不替请求方发明）。
   */
  permissionOrigin?: AskOrigin
  /**
   * 本次 run 的中止信号（2026-10-31，`spec/ask-channel.md` 演进节）：确认等待**绑定 run 生命周期**。
   *
   * 两件事都要做：①原样塞进每一轮 `askPermission` 请求（宿主据此提前收口——事件真相那边由
   * `session/ask-channel.ts` 写 `reason:'abandoned'`）；②**这里自己**与 abort 赛跑。第二件不是重复：
   * 宿主通道可能不认这个字段（第三方实现 / TUI 自绘面板），那时 run 也不能被拖到 5 分钟超时。
   */
  signal?: AbortSignal
}): Promise<{ kind: 'allow'; input: unknown } | { kind: 'complete'; output: unknown } | { kind: 'deny'; error: string }> {
  // 一条通道都没有 ⇒ 现状逐字不变（fail-safe deny，且**不写事件**——这条路径本来就不经过通道）
  if (args.askPermission === undefined && args.askUser === undefined) {
    return { kind: 'deny', error: `${POLICY_DENY_PREFIX}无交互通道，已拒绝——fail-safe（${args.first.question}）` }
  }

  /**
   * 中止 ⇒ fail-safe 拒绝。方向与超时一致（宁拒不放行），但**文案点名「中止」**：
   * 「用户拒绝了」与「这一轮被取消了」对模型是两种完全不同的信息，混成一句会教它错误归因。
   */
  const 中止拒绝 = (): { kind: 'deny'; error: string } => ({
    kind: 'deny',
    error: `${POLICY_DENY_PREFIX}运行已中止，权限确认未完成——已按拒绝收尾`,
  })
  /** 与 run 的中止信号赛跑：abort 胜出 ⇒ `undefined`（调用方按 fail-safe 收口）。 */
  const 赛跑 = async <T>(工作: Promise<T>): Promise<T | undefined> => {
    const signal = args.signal
    if (signal === undefined) return await 工作
    if (signal.aborted) return undefined
    return await new Promise<T | undefined>((resolve, reject) => {
      const 摘 = (): void => { signal.removeEventListener('abort', 到点) }
      const 到点 = (): void => { 摘(); resolve(undefined) }
      signal.addEventListener('abort', 到点, { once: true })
      工作.then((v) => { 摘(); resolve(v) }, (错: unknown) => { 摘(); reject(错) })
    })
  }
  if (args.signal?.aborted) return 中止拒绝()
  /** 一轮的选项：请求方给了就用它；没给补最保守的一套（见函数头注①）。 */
  const 选项 = (轮: AskRound): PermissionOption[] =>
    轮.options ?? permissionOptionsFor({ 可会话记忆: false, 允许改写: 轮.allowModify === true })
  let 轮 = args.first
  for (let 次数 = 0; ; 次数 += 1) {
    // 每轮开头都看一次：改后批准的重检轮不跑询问，但同样不许在一轮已中止的 run 里继续往前走
    if (args.signal?.aborted === true) return 中止拒绝()
    /**
     * 上限判在**问之前**：连续改写把轮数耗光时，**不再白问一次注定失败的确认**
     * （用户在这一轮只有「允许」或「拒」两种能成功的答案，而他要的正是「再改一次」）。
     */
    if (次数 >= MAX_MODIFY_ROUNDS) {
      return { kind: 'deny', error: `${POLICY_DENY_PREFIX}改后批准次数超过上限（${MAX_MODIFY_ROUNDS}）——已拒绝` }
    }
    let 结果: AskOutcome
    if (args.askPermission !== undefined) {
      const 赛 = await 赛跑(args.askPermission({
        question: 轮.question,
        toolName: args.toolName,
        input: 轮.input ?? args.callInput,
        options: 选项(轮),
        ...(轮.allowModify === true ? { allowModify: true } : {}),
        ...(轮.riskLevel !== undefined ? { riskLevel: 轮.riskLevel } : {}),
        // 来源（S-06）：本次 run 是谁的子运行——每一轮都带（「谁在问」不随改写轮次变）
        ...(args.permissionOrigin !== undefined ? { origin: args.permissionOrigin } : {}),
        // 中止信号（2026-10-31）：宿主可据此提前收口（事件真相那边写 reason:'abandoned'）
        ...(args.signal !== undefined ? { signal: args.signal } : {}),
      }))
      if (赛 === undefined) return 中止拒绝()
      const 答 = 赛
      结果 = 答.kind === 'deny'
        // `reason` 可由通道给（刀67b）：例如「写不进设置」——那时**不是**用户拒绝，混为一谈会误导。
        ? { kind: 'deny', reason: 答.reason ?? `用户拒绝（${轮.question}）` }
        : 答.kind === 'modify'
          ? { kind: 'modify', input: 答.input }
          // 三种 allow 都**只放这一次**：会话账本 / 持久规则的副作用写在**通道**那一侧（下一次判定在 policy 里读到就免问），执行侧再记一份就会漂——通道没接落盘时兜底也不放宽。
          : { kind: 'allow', input: 轮.input ?? args.callInput }
    } else {
      const 放s = await 赛跑(args.askUser!(轮.question))
      if (放s === undefined) return 中止拒绝()
      const 放 = 放s
      结果 = 放
        ? { kind: 'allow', input: 轮.input ?? args.callInput }
        : { kind: 'deny', reason: `用户拒绝（${轮.question}）` }
    }
    if (结果.kind === 'deny') return { kind: 'deny', error: `${POLICY_DENY_PREFIX}${结果.reason}` }
    if (结果.kind === 'allow') return { kind: 'allow', input: 结果.input }

    // —— 改后批准（modify）——
    const 不合规 = 校验改写输入(args.tool, 结果.input)
    if (不合规 !== undefined) {
      return { kind: 'deny', error: `${POLICY_DENY_PREFIX}改后批准的输入不合法（${不合规}）——已拒绝` }
    }
    const 重 = await dispatchPreExecute(args.decision, { ...args.preExec, input: 结果.input })
    if (重.kind === 'deny') {
      return { kind: 'deny', error: `${POLICY_DENY_PREFIX}改后的输入命中策略拒绝（${重.reason}）` }
    }
    if (重.kind === 'complete') return { kind: 'complete', output: 重.output }
    if (重.kind === 'allow') return { kind: 'allow', input: 重.input }
    // 重检后**仍是 ask** ⇒ 再问一轮（换上新的一轮：新 question / 新注入 input / 新选项）
    轮 = {
      question: 重.question,
      input: 重.input ?? 结果.input,
      ...(重.options !== undefined ? { options: 重.options } : {}),
      ...(重.allowModify !== undefined ? { allowModify: 重.allowModify } : {}),
      ...(重.riskLevel !== undefined ? { riskLevel: 重.riskLevel } : {}),
    }
  }
}

/**
 * 这次 ask 能不能被**会话授予**直接免掉（`spec/permission-response.md` 决策 3）。
 *
 * 两个条件都要满足：
 * ①**请求方给了会话选项**（`options` 里有 `allow-session`）——`plan` 只读约束与交互式终端那两档不给，
 *   于是「临时约束不许被一个按钮掀翻」是**选项表**保证的，不靠这里记得；
 * ②该工具在本会话里**真的被授予过**（账本说的）。
 *
 * **为什么读门在这一层而不是 policy**：policy 按根装配一份，会话授予是每会话一份——
 * 在 policy 里查就得引入「当前会话」这种可变全局，两个会话并发时会串权；而这里的 ctx 天然是会话级。
 * **它碰不到 `deny` 硬规则**：policy 的 deny 在 ask 之前就返回了，根本走不到这一段（有判据）。
 */
export function 会话已授予(
  pre: { options?: PermissionOption[] },
  grants: { has(toolName: string): boolean } | undefined,
  toolName: string,
): boolean {
  if (grants === undefined) return false
  if (!(pre.options ?? []).some((o) => o.optionId === 'allow-session')) return false
  return grants.has(toolName)
}

/**
 * schema 校验（**与段3 的 innermost 同一份实现**：`parametersToZod`——不抄第二套）。
 * 不合法 ⇒ 返回原因（可读的 issues 串）；合法 ⇒ `undefined`。
 */
function 校验改写输入(tool: Tool | undefined, input: unknown): string | undefined {
  if (tool === undefined) return '未注册的工具'
  const parse = parametersToZod(tool.parameters).safeParse(input as Record<string, unknown>)
  return parse.success ? undefined : parse.error.issues.map((i) => i.message).join('; ')
}
