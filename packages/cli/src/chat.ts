#!/usr/bin/env node
/**
 * daluo chat（spec/chat-continue.md）：交互式多轮会话，同一 session 续跑。
 * 用法：daluo chat [--resume <logFile>] [--resolve-unknown]
 *
 * chatLoop 与 readline I/O 解耦：接收 ask（返回输入行；null = EOF/退出）。
 * 主循环是纯逻辑（可测），readline 由 readlineChat 包装。
 */
import { createInterface } from 'node:readline/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { Context } from '@daluo/cordis'
import {
  AgentRunner, CommandRegistry, createBuiltinCommandRegistry, EventLog, LlmClient, TokenEstimator, sessionBudgetFromEnv,
} from '@daluo/core'
// 引擎边界段（@daluo/memory，第 5 刀）：自动记忆提取的「怎么做」注入。
import { autoExtractBoundary } from '@daluo/memory'
import { createTeamAssembly } from '@daluo/team'
import { 时长预警行 } from './budget-notice.ts'
import type { Tool } from '@daluo/core'
import { 技能事实Of } from '@daluo/core'
import { 改写技能行, 解析技能行 } from '@daluo/core/internal'
import { applyMods, createIsolatedModManager, interruptedCallsReport, maybeAutoTitle, renameSession, setArchived, 自动召回开着 } from '@daluo/core/internal'
import { makeNewSessionLogFile, toolResultsDirOf, setupSession, charsPerTokenOf, 设置错位出声 } from './cli-shared.ts'
import { loadCliAgentProfile } from './agent-profile.ts'
import { CliUsageError } from './errors.ts'
import { createSubtaskBoard, 生产子任务依赖 } from './subtask.ts'
import { permissionModeOf } from './permission-mode.ts'
import { 收尾后台任务 } from './background-teardown.ts'
import { 未识别旋钮出声 } from './knob-notice.ts'
import { parseCliArgs, missingValueError, resolveResumeTarget } from './args.ts'
import { InterruptController } from './interrupt.ts'
import { DEBUG_PREFIX, debugLine, enableSlowProbe } from './debug-channel.ts'
import { describeConfig } from './debug-config.ts'
import { userConfigDir } from './user-config.ts'
import { resolveResumeAcrossWorktrees } from './resume.ts'
import type { SessionEvent } from '@daluo/core'

async function parseResume(argv: string[]): Promise<string | undefined> {
  const raw = parseCliArgs(['chat', ...argv]).options.get('resume')
  if (!raw) return undefined
  // G5：裸文件名（ls 输出）补 .daluo/sessions 前缀；G3-20：跨 worktree/跨项目寻址（提示走 stderr）
  const r = await resolveResumeAcrossWorktrees(raw, process.cwd())
  if (r.note !== undefined) process.stderr.write(`${r.note}\n`)
  return r.file
}

export interface ChatLoopOptions {
  logFile: string
  /** 目标模式（spec/a2-plan-goal.md 演进）：缺省关，`DALUO_GOAL=1` 开。 */
  requireGoalCompletion?: boolean
  /** 验证者预算（spec/a2-plan-goal.md A2b-6）：缺省 60 轮 / 10 分钟——它是阻塞式调用，上限=父级墙钟。 */
  verifyBudget?: import('@daluo/core').RunBudget
  /** 小改动豁免阈值（2026-11-27；`0` = 关闭分级）。 */
  smallEditLines?: number
  /** 会话 id（新会话用 s-<ts>；续跑时 runner 自动用历史 sessionId，此值仅新会话生效）。 */
  sessionId?: string
  /** 确认「上一回合结果未知」的调用可以继续（`P0-2`，`--resolve-unknown`）；缺省拒绝推进。 */
  resolveUnknownOutcome?: boolean
  /**
   * `--permission-mode dontAsk`：**不把确认通道递给 runner**（结构性保证「不会弹」）。
   * 只改 policy 是不够的——用户插件可以在 `tools/pre-execute` 直接返回 ask，那条路不经 policy。
   */
  permissionModeAutoDeny?: boolean
  llm: LlmClient
  decision: Context
  tools?: readonly Tool[]
  agentToolAllowlist?: readonly string[]
  agentSkillAllowlist?: readonly string[]
  agentSubagentRoles?: readonly import('@daluo/core').SubagentRole[]
  agentPrompt?: string
  /** 长会话上下文预算（缺省开启，见 chatMain）：request 发送前按 token 估算自动压缩。 */
  compact?: {
    contextWindowTokens?: number
    reserveOutputTokens?: number
    bufferTokens?: number
    keepMessages?: number
    enableLlmSummary?: boolean
  }
  /** mods/CC 桥的钩子面（chat 也派发轮次钩子，spec/mods-cc.md AC-11）。 */
  modHooks?: { 钩子: (名: string, payload?: unknown) => unknown }
  /** 装配 subagent 工具（spec/a3-subagent.md）：chat 是主会话，可派子代理；缺省 true。 */
  enableSubagent?: boolean
  /** 装配 workflow 工具（spec/workflow.md）：声明式 DAG 编排；缺省 true。 */
  enableWorkflow?: boolean
  /** 装配 Agent Teams 工具面（spec/agent-team.md）：对等协作；缺省 true。 */
  enableTeam?: boolean
  /** 取下一行输入；返回 null = 退出（EOF 或用户 exit/quit）。 */
  ask: () => Promise<string | null>
  /** 权限确认通道（spec/c1-permission-ask.md）：policy ask 命中 → confirm 问用户 allow/deny；缺省无通道 fail-safe deny。 */
  confirm?: (question: string) => Promise<boolean>
  /** 问答通道（spec/ask-user-question.md）：LLM 主动问用户；缺省不提供（工具不注册）。 */
  askQuestion?: (q: import('@daluo/core').UserQuestion) => Promise<import('@daluo/core').UserAnswer>
  /** 工具结果溢出产物根（spec/result-budget.md）：超大结果落盘目录，须在 agent 可读处（policy cwd 内）。 */
  toolResultsDir?: string
  /** 请求不变式检查（spec/llm-transport.md 演进3）：缺省关，`DALUO_INVARIANTS=1` 开。 */
  invariants?: boolean
  /** 显式缓存断点（`G1-03`）：缺省关，`DALUO_LLM_CACHE_BREAKPOINTS=1` 开。 */
  cacheBreakpoints?: boolean
  /** 自动标题（`G3-41`）：缺省关，`DALUO_SESSION_AUTO_TITLE=1` 开；一轮里最多试一次。 */
  autoTitle?: boolean
  /**
   * 工作区自带的规范（`AGENTS.md` / `CLAUDE.md` / 用户级 `~/.claude/CLAUDE.md`）：
   * 进静态 system（`spec/system-prompt.md` 决策 6）。装配方在会话建立时读一次传进来。
   */
  projectDocs?: import('@daluo/core/internal').ProjectDocs
  /** `DALUO_PROJECT_DOCS=off` 生效值（与根规范同开同关，透传给 runner）。 */
  projectDocsDisabled?: boolean
  /** 本次会话附加系统指令（per-run，如角色/约束；经动态 context 块前置 user）。 */
  extraSystem?: string
  /**
   * **人格核心**（人格 Agent，spec/system-prompt.md 决策 9）：来自 `--persona` 或设置
   * `agent.personaFile`（入口从 setupSession 的 `persona` 取，不再各自读文件）。
   * 给整份身份文本 ⇒ system 首段替换缺省「你是编程 agent」；缺省不传 ⇒ 既有身份逐字不变。
   */
  coreSystem?: string
  /**
   * **人格标识**（人格记忆隔离，`spec/a4-memory.md`）：人格文件 basename 去 `.md`，与 `coreSystem` 同源。
   * 传给 runner ⇒ 记忆写入带该签名、自动召回只读公共 + 本人物格；缺省不传 ⇒ 缺省编程 agent 只读写公共记忆。
   */
  personaId?: string
  /** 自动相关记忆注入（动态 context kind=memory）：装配方传项目记忆 store + 会话共享去重状态。 */
  autoRecall?: {
    store: {
      recallRanked(
        query: string,
        memoryType?: import('@daluo/memory').MemoryType,
        includeHistory?: boolean,
        personaFilter?: { persona?: string },
      ): readonly { key: string; content: string }[]
    }
    limit?: number
    session?: { injected: Set<string>; used: number }
    authorization?: (scope: 'projects' | 'global') => { allowed: boolean; reason?: string }
  }
  /**
   * 自动记忆提取（spec/a4-memory.md Phase 4/5）：**引擎边界段**（@daluo/memory 的
   * `autoExtractBoundary` 产物）——内核保「何时」，引擎管「怎么做」（第 5 刀接缝）。
   */
  autoExtract?: { run: (ctx: import('@daluo/memory').AutoExtractContext) => Promise<void> }
  /** 环境/工作区快照（动态 context：date 自动 + cwd/gitStatus）。 */
  env?: { date?: string; cwd?: string; gitStatus?: string }
  /** 自适应 token 估算器（chat 共享单例，跨轮累积实测 tokens/字符 比值）。 */
  tokenEstimator?: TokenEstimator
  /** 流式渲染（B2）：request 走 completeStream，assistant 文本增量经 writeDelta 实时打印。 */
  stream?: boolean
  /** 流式文本增量回调（配合 stream；true 时 chatLoop 不再整段补打 reply）。 */
  writeDelta?: (text: string) => void
  write?: (s: string) => void
  /** 中断控制器（spec/agent-complete.md G1）：一次 Ctrl-C 中断当前 turn，两次退出。缺省新建（测试可注入）。 */
  interrupt?: InterruptController
  /** 技能注册表（spec/skill.md）：runner 列候选 + 装配 skill 工具。 */
  skills?: import('@daluo/core').SkillRegistry
  /** 本次会话的技能运行时授权（`spec/builtin-skills.md`）：run 开始清空、加载技能时累积。 */
  skillGrants?: import('@daluo/core').SkillGrants
  /** 插值执行器（policy 判 allow 才跑；缺省 = 不执行，正文原样保留）。 */
  skillExec?: import('@daluo/core').SkillCommandExecutor
  /** 执行器判定用的会话事实（sessionId / plan 档）：开跑前由这里写入。 */
  skillRunContext?: { sessionId?: string; mode?: 'plan' | 'normal' }
  /** 运行预算（spec/budget.md「产品入口缺省」）：缺省取 `DALUO_SESSION_MAX_TURNS`（默认 200 轮）。 */
  budget?: import('@daluo/core').RunBudget
  /** 计划模式档（spec/plan-mode.md 演进节）：缺省取 `DALUO_PLAN_MODE`（默认 auto）。 */
  planMode?: import('@daluo/core').PlanModeChoice
  /** 斜杠命令注册表（spec/commands.md）：`/` 开头的行分流到它执行（不进 runner.run）；缺省空表（一切 / 行都是未知名）。 */
  commands?: CommandRegistry
  /** 调试通道（`spec/b1-cli.md` 演进节，`G8-09`）：把事件流里的诊断逐行写调试出口。缺省关。 */
  debug?: boolean
  /** 调试行的出口（缺省 **stderr**）——与 `write`（正常输出）分开：诊断不混进对话流。 */
  writeDebug?: (s: string) => void
}

/** 主循环（纯逻辑，readline 已解耦）：逐行 ask → AgentRunner.run 续跑 → 输出。 */
export async function chatLoop(opts: ChatLoopOptions): Promise<void> {
  const write = opts.write ?? ((s: string) => process.stdout.write(s))
  /** 自动标题一轮里只试一次（`G3-41`）：成功 ⇒ 标题事件已落、下一轮 kind 不再是 replaceable；
   *  失败 ⇒ 别每轮再烧一次 LLM 调用。 */
  let 已试过自动标题 = false
  // 调试出口（G8-09）：缺省 stderr——与 `write`（正常输出）分开，别把诊断混进对话流。
  const writeDebug = opts.writeDebug ?? ((s: string) => process.stderr.write(s))
  const runner = new AgentRunner()
  // 运行预算（spec/budget.md）：chat 缺省也带预算——不带的话打转会话只能撞 Scheduler
  // 步数护栏（抛异常，用户看不到原因）。显式 opts.budget 优先，其次 env，最后产品缺省 200。
  const budget = opts.budget ?? sessionBudgetFromEnv(process.env)
  const planMode = opts.planMode
  // 中断：一次 Ctrl-C 中断当前 turn（优雅收尾、回提示符），两次退出。signal 每 turn 换新（aborted 不可复用）。
  const interrupt = opts.interrupt ?? new InterruptController({
    // Ctrl-C 退出（连按两次 / 空闲时）同样先收掉进程内后台任务——`process.exit` 会跳过 finally（issue #48）
    exit: () => {
      收尾后台任务()
      process.exit(0)
    },
  })
  const detach = interrupt.attach()
  // 斜杠命令注册表（spec/commands.md）：缺省空表——内置命令集是产品决策，由 chatMain 装配传入。
  const commands = opts.commands ?? new CommandRegistry()
  write(`daluo chat 开始。输入问题，Ctrl-D / exit / quit 退出；Ctrl-C 中断当前回合（连按两次退出）。\n`)
  write(`会话日志: ${opts.logFile}\n\n`)

  try {
    for (;;) {
      const prompt = await opts.ask()
      if (prompt === null) break // EOF / exit / quit
      if (!prompt) continue
      /**
       * 斜杠命令分流（spec/commands.md）：`/` 开头的行默认是宿主动作。
       * **例外 = 技能命令**（`spec/builtin-skills.md` §2）：`/code-review --fix` 要进模型回合，
       * 改写成「使用 code-review 技能…」；宿主命令同名时宿主优先（`/model` 不能被叫 model 的技能顶掉）。
       */
      let 本轮提示 = prompt
      if (prompt.startsWith('/')) {
        const 解析 = 解析技能行(prompt)
        if (解析 !== undefined && opts.skills !== undefined && !commands.has(解析.name)) {
          const 技能候选 = await opts.skills.list({ cwd: opts.env?.cwd ?? process.cwd() })
          本轮提示 = 改写技能行(prompt, 技能候选)
        }
      }
      if (prompt.startsWith('/') && 本轮提示 === prompt) {
        // 命令要往日志落 command/run|done，runner 只给 chatLoop 传了 logFile 字符串——
        // 在此 restore 一个共享同一日志文件的 EventLog。**时序前提（无并发 append）**：
        // 命令执行只发生在两次 ask 之间（runner 空闲），runner.run 内部持有的实例此刻不会写；
        // append 的 seq 单调与文件身份校验由此保证。
        const log = await EventLog.restore(opts.logFile)
        try {
          const result = await commands.execute(log, prompt)
          // admission miss（未知名/形态不对）不落事件——返回 undefined 提示后继续
          if (result === undefined) write(`未知命令：${prompt}（/help 查看可用命令）\n\n`)
          else write(`${result}\n\n`)
        } catch (err) {
          // execute 对「空会话还没有身份」等 fail loud——但交互循环不能因此退出
          write(`命令执行失败：${err instanceof Error ? err.message : String(err)}\n\n`)
        }
        continue
      }
      const signal = interrupt.beginTurn() // 该 turn 专用 signal
      const turnCwd = opts.env?.cwd ?? process.cwd()
      const turnSession = opts.sessionId ?? opts.logFile
      // 串行、带超时地跑轮次钩子：turn.start 先于 prompt.submit；失败只进诊断（AC-5/AC-11）
      try { await Promise.resolve(opts.modHooks?.钩子('turn.start', { session: turnSession, cwd: turnCwd })) } catch { /* 诊断面失败不影响这一轮 */ }
      try {
        const 回 = await Promise.resolve(opts.modHooks?.钩子('prompt.submit', { session: turnSession, cwd: turnCwd, text: prompt }))
        if (Array.isArray(回)) {
          for (const x of 回 as { 结果s?: readonly unknown[] }[]) {
            for (const y of x.结果s ?? []) {
              if (typeof y === 'object' && y !== null && typeof (y as { text?: unknown }).text === 'string') 本轮提示 = (y as { text: string }).text
            }
          }
        }
      } catch { /* 同上 */ }
      let 本轮ok = false
      try {
        const result = await runner.run({
          prompt: 本轮提示,
          sessionId: opts.sessionId ?? opts.logFile, // 续跑时 runner 用历史 sessionId
          ...(opts.agentToolAllowlist !== undefined ? { toolAllowlist: opts.agentToolAllowlist } : {}),
          ...(opts.agentSkillAllowlist !== undefined ? { skillAllowlist: opts.agentSkillAllowlist } : {}),
          ...(opts.agentSubagentRoles !== undefined ? { subagentRoles: opts.agentSubagentRoles } : {}),
          ...(opts.agentPrompt !== undefined ? { extraSystem: opts.agentPrompt } : {}),
          ...(opts.skills ? { skills: opts.skills } : {}), // 技能注册表（spec/skill.md）
          // 技能运行时（`spec/builtin-skills.md` §3/§4 + `spec/skill-hooks.md`）：
          // 授权是 run 级（有 grants 就开跑前清空）；钩子事实按本工作区探测（只读 .git，不联网）。
          // **facts 不绑在 grants 上**：没有授权集合时，钩子仍要能拿到真实的托管方与工具事实。
          // 执行器判定要带会话事实：sessionId（会话授权分桶）与 plan 档（plan 下 bash 拒、插值也必须拒）
          ...(opts.skillRunContext
            ? {
                skillRunContext: Object.assign(opts.skillRunContext, {
                  sessionId: opts.sessionId ?? opts.logFile,
                  mode: planMode === 'always' ? ('plan' as const) : ('normal' as const),
                }),
              }
            : {}),
          skillRuntime: {
            ...(opts.skillGrants ? { grants: (opts.skillGrants.clear(), opts.skillGrants) } : {}),
            facts: 技能事实Of(turnCwd, opts.enableSubagent ?? true),
            ...(opts.skillExec === undefined ? {} : { exec: opts.skillExec }),
          },
          logFile: opts.logFile,
          llm: opts.llm,
          decision: opts.decision,
          tools: opts.tools,
          budget, // 运行预算（spec/budget.md）：产品缺省 maxTurns 200，显式/env 可覆盖
          // 验证者预算（A2b-6）：它是**阻塞式**调用，上限=用户要等的墙钟
          ...(opts.verifyBudget ? { verifyBudget: opts.verifyBudget } : {}),
          ...(opts.smallEditLines === undefined ? {} : { smallEditLines: opts.smallEditLines }),
          planMode: planMode ?? 'auto', // 计划模式档（spec/plan-mode.md 演进节）
          ...(opts.resolveUnknownOutcome === true ? { resolveUnknownOutcome: true } : {}),
          enableSubagent: opts.enableSubagent ?? true,
          enableWorkflow: opts.enableWorkflow ?? true,
          // Agent Teams 对等协作（主会话=隐式 Lead）——第 7 刀后经注入面装配（引擎在 @daluo/team）。
          ...(opts.enableTeam ?? true ? { teamAssembly: createTeamAssembly() } : {}),
          signal, // 主会话可中断（G1）
          // 工具进度（G2）：非流式下也把工具执行外发（流式时 delta 已实时打印，工具行仍要显示）
          onToolCall: (e) => write(`  ⚙ ${e.toolName}${e.summary ? ` ${e.summary}` : ''}\n`),
          // 时长预算预警（spec/budget-duration-observability.md）：与 `daluo run` 同一条出口，
          // 否则同一个 env 在 run 有提示、在 chat 静默（同一旋钮两入口两套待遇）
          onBudgetWarning: (warning) => write(`  ${时长预警行(warning)}\n`),
          onToolResult: (e) => { if (!e.ok) write(`  ⚠ ${e.toolName} 失败\n`) },
          // 调试通道（G8-09）：复用同一份事件流，只出模型 / 计数 / 指纹（不出正文），走 stderr。
          ...(opts.debug ? { onEvent: (e: SessionEvent) => {
            const line = debugLine(e)
            if (line !== undefined) writeDebug(`${DEBUG_PREFIX}${line}\n`)
          } } : {}),
          // 崩溃残行容忍告知（G3）：不静默丢，用户知道尾部被跳过
          onTruncated: (info) => write(`  ⚠ 会话日志末行损坏（第 ${info.line} 行），已忽略该残行继续\n`),
          // 「比代码新」的条目被跳过也告知（G3-19）：续跑不许静默少一段链（spec/session-lifecycle.md 演进）
          onIgnored: (info) => write(`  ⚠ 会话日志含本版本不认识的事件（${info.type}，第 ${info.line} 行）——已跳过（它来自更新的版本）\n`),
          // 上一回合没跑完的调用（G3-16）：摆到用户面前（重跑 / 改参数 / 忽略由用户定）
          onInterruptedTurn: (info) => write(`${interruptedCallsReport(info.calls)}\n`),
          ...(opts.compact ? { compact: opts.compact } : {}),
          // `dontAsk` 下不递（同 run.ts：插件可直接返回 ask，只有不给通道才是结构保证）
          ...(opts.confirm && !opts.permissionModeAutoDeny ? { askUser: opts.confirm } : {}), // 权限 ask 确认通道（C1）
          ...(opts.askQuestion ? { askQuestion: opts.askQuestion } : {}), // LLM 主动问用户通道
          ...(opts.extraSystem ? { extraSystem: opts.extraSystem } : {}),
          ...(opts.coreSystem ? { coreSystem: opts.coreSystem } : {}), // 人格核心（整份身份替换缺省编程 agent）
          ...(opts.personaId !== undefined ? { personaId: opts.personaId } : {}), // 记忆归属（人格记忆隔离）
          ...(opts.autoRecall ? { autoRecall: opts.autoRecall } : {}),
          ...(opts.autoExtract ? { autoExtract: opts.autoExtract } : {}),
          ...(opts.env ? { env: opts.env } : {}),
          ...(opts.tokenEstimator ? { tokenEstimator: opts.tokenEstimator } : {}),
          ...(opts.stream
            ? { stream: true, onModelDelta: (d) => { if (d.kind === 'text') (opts.writeDelta ?? ((s: string) => write(s)))(d.text) } }
            : {}),
          ...(opts.toolResultsDir ? { toolResultsDir: opts.toolResultsDir } : {}), // 结果溢出产物根
          ...(opts.cacheBreakpoints ? { cacheBreakpoints: true } : {}),
          ...(opts.invariants ? { invariants: true } : {}), // 请求不变式检查（缺省关，DALUO_INVARIANTS=1 开）
          ...(opts.projectDocs ? { projectDocs: opts.projectDocs } : {}), // 项目规范（静态 system）
          ...(opts.projectDocsDisabled !== undefined ? { projectDocsDisabled: opts.projectDocsDisabled } : {}),
        })
        本轮ok = true
        // 技能授权是 run 级：这一轮跑完就撤（下一轮开跑前还会再清一次，异常路径靠它兜底）
        opts.skillGrants?.clear()
        // 流式：assistant 增量已实时打印（writeDelta），这里只收尾；非流式整段打印 reply
        if (opts.stream) write('\n\n')
        else write(`\n${result.reply}\n\n`)
        // 自动标题（`G3-41`）：**只在还没落过标题事件时**试一次（成功后 kind 变 `generated` ⇒ 永不再试；
        // 失败也只试这一轮，`已试过` 挡住重复烧调用）。缺省关；产物走 debug 出口（stderr）。
        if (opts.autoTitle === true && !已试过自动标题) {
          已试过自动标题 = true
          const autoLog = await EventLog.restore(opts.logFile)
          const r = await maybeAutoTitle({
            log: autoLog,
            llm: opts.llm!,
            enabled: true,
            debug: (line) => writeDebug(`${DEBUG_PREFIX}${line}\n`),
          })
          if (r.title !== undefined) writeDebug(`标题：${r.title}（要改：daluo session rename <文件> <名字>）\n`)
        }
      } finally {
        // 技能授权是 run 级：**异常路径也要清**（成功路径在上面已清；这里兜住 runner.run 抛错的情况）
        opts.skillGrants?.clear()
        void Promise.resolve(opts.modHooks?.钩子('turn.complete', { session: turnSession, cwd: turnCwd, ok: 本轮ok })).catch(() => undefined)
        interrupt.endTurn() // 回空闲态（此后 Ctrl-C 直接退出）
      }
    }
  } finally {
    // **退出前收掉进程内后台任务**（GitHub issue #48，与 `run` 同一条纪律，`spec/bash-background.md`
    // 决策 8）：后台任务是进程内运行态（进程死即灭、不跨进程续跑），会话结束就没有理由再等它们——
    // 否则 `daluo chat` 的退出会被任意一条后台命令的 timeout 拖住（同一个「detached 子进程是活句柄」机制）。
    收尾后台任务((message) => writeDebug(`${message}\n`))
    detach()
  }
}

/**
 * 内置命令集（spec/commands.md 决策 3）——**装配在 CLI**（产品决策不是契约），全部复用
 * 既有宿主能力、零新真相：/help 列出（经 ctx.registry 自省）、/title 与 /archive、/unarchive
 * 走 M1-3 的生命周期 core 助手（校验单一来源在 core，CLI 是薄壳）。
 */
export function createChatCommandRegistry(opts: {
  describeConfig?: () => string
  /**
   * `/subtask`（`X-04`）：把当前对话派给后台 fork。**由装配方注入**——它要 fork 出真会话、
   * 起真 runner，那是宿主的权（core 的内置集会被 Web 面复用，那边没有「当前 chat 进程」这回事）。
   * 没注入 ⇒ 命令不注册（Web/其他入口不该出现一条点了就报错的命令）。
   */
  subtask?: {
    起: (prompt: string) => Promise<{ id: string; 会话: string; 文件: string }>
    列: () => string
    停: (id: string) => string
  }
  /** mod 面（AC-43）：readline `chat` 的 `/mods`（列表 / 状态行 / 执行）。 */
  mods?: {
    命令清单: () => string
    状态行: () => string
    运行: (id: string, name: string, args?: string) => { readonly 错误?: string; readonly 提示?: string; readonly 文本?: string } | Promise<{ readonly 错误?: string; readonly 提示?: string; readonly 文本?: string }>
  }
} = {}): CommandRegistry {
  // **搬进 core 了**（2026-09-17）：Web 面（server 的 /commands 端点）要用同一份内置集，
  // 两个入口各写一份必漂移。这里保留函数名 = CLI 的调用点与判据一字不动。
  const registry = createBuiltinCommandRegistry()
  // `/debug-config`（`G8-09`，`spec/b1-cli.md` 演进节）：**宿主专属**的面 —— 要模型 / 权限档 / 预算 / 定价，
  // 而 core 的内置集会被 Web 面复用（那边的「配置面」不是同一回事：Web 没有 CLI 的 env 档位）。
  // 故注册在装配处，由宿主注入渲染器；没注入时如实说「本入口没有可展示的配置面」，不编。
  /**
   * `/subtask`（`X-04`，spec/subtask.md）：三个子命令形态，**没有参数时给用法**。
   * 为什么不做成三个命令：`/subtask list` 与 `/subtask stop <id>` 心智上属于同一件事，
   * 拆成 `/subtask-list` / `/subtask-stop` 会让 `/help` 里出现三条只差一个词的行。
   */
  if (opts.subtask !== undefined) {
    const st = opts.subtask
    registry.register({
      name: 'subtask',
      description: '把当前对话派给后台 fork：`/subtask <要做的事>` / `/subtask list` / `/subtask stop <id>`',
      handler: async ({ args }) => {
        const 原文 = args.trim()
        if (原文 === '') {
          return '用法：`/subtask <要做的事>`（起一条后台 fork）/ `/subtask list`（看本进程派过哪些）/ `/subtask stop <id>`（停一条）'
        }
        if (原文 === 'list') return st.列()
        /**
         * **只认 `stop` 这个词**（第一轮审查 P1）：`startsWith('stop')` 会把
         * `/subtask stopover 看下这个` 这种任务描述当成停命令 ⇒ 任务**静默不起**。
         * 判据：整词相等，或 `stop ` 开头。
         */
        if (原文 === 'stop' || 原文.startsWith('stop ')) {
          const id = 原文.slice('stop'.length).trim()
          if (id === '') return '用法：`/subtask stop <id>`（id 用 `/subtask list` 看）'
          return st.停(id)
        }
        const t = await st.起(原文)
        return [
          `已派给后台 fork：${t.id} → 会话 ${t.会话}`,
          `日志：${t.文件}`,
          '（它在自己的会话里跑，主线一个字不动；看进度用 `/subtask list`，或直接从上面那份日志看）',
        ].join('\n')
      },
    })
  }
  if (opts.mods !== undefined) {
    const m = opts.mods
    registry.register({
      name: 'mods',
      description: '插件命令：/mods 列出 / /mods status 看状态行 / /mods <id> <命令> [参数…] 执行',
      handler: async ({ args }) => {
        const 原文 = args.trim()
        if (原文 === '' || 原文 === 'list') return m.命令清单()
        if (原文 === 'status') return m.状态行()
        const 匹配 = /^(\S+)\s+(\S+)(?:\s+([\s\S]*))?$/.exec(原文)
        if (匹配 === null) return '用法：/mods [list|status|<id> <命令> [参数…]]'
        const [, id, 名, 参数] = 匹配
        const r = await m.运行(id!, 名!, 参数)
        if (r.提示 !== undefined) return r.提示
        if (r.文本 !== undefined) return r.文本
        return r.错误 === undefined ? `已执行 ${id} · ${名}` : `命令执行失败：${r.错误}`
      },
    })
  }
  registry.register({
    name: 'debug-config',
    description: '打印本次会话的生效配置（模型 / 档位 / 预算 / 定价）',
    handler: async () => opts.describeConfig?.() ?? '（本入口没有可展示的配置面）',
  })
  return registry
}

/** readline 包装：把 Ctrl-D / exit / quit 归一为 ask 返回 null；ask.confirm 提供权限确认二次提问；ask.askQuestion 提供问答通道。 */
function readlineChat(opts: {
  stdin?: NodeJS.ReadableStream
  stdout?: NodeJS.WritableStream
}): (() => Promise<string | null>) & {
  close(): void
  confirm(q: string): Promise<boolean>
  askQuestion(q: import('@daluo/core').UserQuestion): Promise<import('@daluo/core').UserAnswer>
} {
  const rl = createInterface({ input: opts.stdin ?? process.stdin, output: opts.stdout ?? process.stdout })
  const ask = async (): Promise<string | null> => {
    try {
      const line = await rl.question('你 > ')
      if (line === 'exit' || line === 'quit') return null
      return line
    } catch {
      return null // EOF（Ctrl-D）
    }
  }
  // 权限确认（spec/c1-permission-ask.md）：policy ask 命中 → y/yes 放行，n/no/空 拒绝（fail-safe 偏拒）
  const confirm = async (question: string): Promise<boolean> => {
    for (;;) {
      const line = await rl.question(`权限确认｜${question} [y/N] `)
      const t = line.trim().toLowerCase()
      if (t === 'y' || t === 'yes') return true
      if (t === '' || t === 'n' || t === 'no') return false
      // 其他输入重新问
    }
  }
  // 问答通道（spec/ask-user-question.md）：有 options 时编号选；否则自由文本；EOF → 抛（工具回 error result）
  const askQuestion = async (q: import('@daluo/core').UserQuestion): Promise<import('@daluo/core').UserAnswer> => {
    const opts = q.options ?? []
    if (opts.length > 0) {
      const lines = opts.map((o, i) => `  ${i + 1}. ${o.label}${o.description ? ` — ${o.description}` : ''}`).join('\n')
      const prompt = `提问｜${q.question}\n${lines}\n选择编号${q.multiSelect ? '（逗号分隔多选）' : ''} > `
      for (;;) {
        const line = await rl.question(prompt)
        const picks = line.split(',').map((s) => s.trim()).filter(Boolean)
        const selected = picks.map((p) => opts[Number(p) - 1]?.label).filter((x): x is string => !!x)
        if (selected.length > 0) return { answer: selected.join('、'), selected }
        // 空/无效输入重新问（EOF 会 throw 到工具转 error）
      }
    }
    const line = await rl.question(`提问｜${q.question}\n答 > `)
    return { answer: line.trim() }
  }
  const fn = ask as (() => Promise<string | null>) & {
    close(): void
    confirm(q: string): Promise<boolean>
    askQuestion(q: import('@daluo/core').UserQuestion): Promise<import('@daluo/core').UserAnswer>
  }
  fn.close = () => rl.close()
  fn.confirm = confirm
  fn.askQuestion = askQuestion
  return fn
}

export async function chatMain(argv: string[]): Promise<void> {
  const resume = await parseResume(argv)
  const streaming = !argv.includes('--no-stream') // G6：默认流式（--no-stream 关闭）
  const debug = argv.includes('--debug') // G8-09：调试通道（诊断走 stderr）
  if (debug) enableSlowProbe() // 慢操作探针（G8-31）：与 run 同档，卡住时能点名
  const cwd = process.cwd()
  // 人格入口（`--persona <file>`，spec/system-prompt.md 决策 9）：缺值 fail loud；
  // 文件读取与「设置里的默认人格」在 setupSession 里解析（那里同时管记忆归属签名，入口不各读一遍）。
  // `--persona` 覆盖设置 `agent.personaFile`。
  const parsedChat = parseCliArgs(['chat', ...argv])
  const agentMissing = missingValueError(parsedChat, 'agent')
  if (agentMissing !== undefined) throw new CliUsageError(agentMissing)
  if (parsedChat.repeated.has('agent')) throw new CliUsageError('--agent 只能给一次')
  const agentName = parsedChat.options.get('agent')
  const agent = agentName === undefined ? undefined : loadCliAgentProfile(agentName, { cwd: process.cwd(), env: process.env })
  const personaMissing = missingValueError(parsedChat, 'persona')
  if (personaMissing !== undefined) throw new Error(`daluo chat: ${personaMissing}`)
  const personaFile = parsedChat.options.get('persona')
  const ask = readlineChat({})

  // --resume 路径不存在 → fail loud（不静默改道新文件，丢失 resume 意图）
  if (resume && !existsSync(resume)) {
    throw new Error(`daluo chat: --resume 文件不存在：${resume}`)
  }
  const ts = Date.now()
  // 新会话：s-<ts> 目录；续跑：resume 文件（sessionId 用历史值，input 仅新会话生效）
  const isNew = !resume
  const sessionId = isNew ? `s-${ts}` : resume

  // 会话装配（G4 收口）：policy + guardian + escalation + 工具 + 确认通道一处装配，三入口共用。
  // chat 的确认通道用 readline（与主输入共用同一 rl，避免抢 stdin）+ 问答通道。
  // 设置写错层级（顶层 vs `values`）先说一句（`spec/settings.md` 演进「顶层错位」2026-10-23）
  设置错位出声((line) => process.stderr.write(`${line}\n`))
  // 未识别的 `DALUO_*` 环境变量也先说一句（issue #45）：写错名字/旧版本旋钮此前一律静默
  未识别旋钮出声((line) => process.stderr.write(`${line}\n`))
  const s = await setupSession({ cwd, sessionId, confirm: ask.confirm, cuaAsk: ask.askQuestion, ...(agent !== undefined ? { agent } : {}), permissionMode: permissionModeOf(parsedChat.missingValues.has('permission-mode') ? '' : parsedChat.options.get('permission-mode')), ...(personaFile !== undefined ? { personaFile } : {}) })
  const { llm, decision, memory, assembly } = s
  /**
   * **readline `chat` 的 mod 面**（AC-43）：与 TUI/server 同一份 core 加载器/服务；
   * 这里没有面板渲染，只提供 `/mods`（列表/状态行/执行）与启动时的一行状态输出。
   * mod 的树/面板不画——那是 TUI/桌面的面，readline 不假装有。
   */
  /**
   * **隔离模式**（spec/mods-isolation.md AC-8）：`DALUO_MODS_ISOLATE=1` 时执行搬到子进程，
   * chat 只读镜像；不设 = 进程内（行为不变）。
   */
  const 隔离管理器 = process.env.DALUO_MODS_ISOLATE === '1'
    ? createIsolatedModManager({ dir: join(userConfigDir(), 'plugins'), workspace: cwd })
    : undefined
  const modsService = applyMods(decision, {
    dir: join(userConfigDir(), 'plugins'),
    workspace: cwd,
    ...(隔离管理器 === undefined ? { watch: true } : { manager: 隔离管理器 }),
    日志: (level, 文本) => { if (level !== 'log') process.stderr.write(`${文本}\n`) },
  })
  if (隔离管理器 !== undefined) await 隔离管理器.就绪
  // **先派发 session.start，再读状态行**：handler 里设的状态行也要出现在启动输出里
  try { await modsService.manager.钩子('session.start', { session: sessionId, cwd }) } catch { /* 钩子面失败不影响 chat */ }
  const 启动状态行 = modsService.manager.状态行s()
  if (启动状态行.length > 0) process.stdout.write(`[mod] ${启动状态行.join(' / ')}\n`)
  // readline 面也派发每轮钩子（turn.start/prompt.submit/turn.complete，AC-11）
  const mod面 = {
    命令清单: (): string => {
      const 行: string[] = []
      for (const 组 of modsService.manager.命令s()) {
        for (const [名, meta] of Object.entries(组.commands)) {
          行.push(`  ${组.id} · ${名}${meta.argumentHint === undefined ? '' : ` ${meta.argumentHint}`}${meta.description === '' ? '' : ` — ${meta.description}`}`)
        }
      }
      return 行.length === 0 ? '（没有 mod 命令）' : ['mod 命令（/mods <id> <命令> [参数…]）：', ...行].join('\n')
    },
    状态行: (): string => {
      const 行 = modsService.manager.状态行s()
      return 行.length === 0 ? '（没有 mod 状态行）' : 行.join('\n')
    },
    运行: async (id: string, 名: string, 参数?: string) => {
      const 前 = modsService.manager.prompt请求s().length
      const r = await modsService.manager.运行命令(id, 名, 参数)
      const 后 = modsService.manager.prompt请求s()
      if (r.错误 === undefined && 后.length > 前) {
        // 提示词命令（CC commands/*.md）要填输入框再提交；readline 没有输入框，不能回执「已执行」
        for (const req of 后.slice(前)) await Promise.resolve(modsService.manager.取走prompt请求(req.seq))
        return { 提示: '这是提示词命令：readline 面没有输入框可填充，请用 TUI 或桌面执行' }
      }
      return r
    },
  }
  const memorySession = { injected: new Set<string>(), used: 0 } // 自动相关记忆：跨轮去重 + 会话累计预算
  // 压缩阈值 token 估算：跨轮累积实测比值。**初始密度来自配置声明**（`spec/token-meter.md` §Solution 3，
  // `P1-28`）——中文密集的模型一次说清就不用等 EMA 收敛；没声明时 `charsPerTokenOf` 回缺省 4（行为逐字不变）。
  const tokenEstimator = new TokenEstimator(1 / charsPerTokenOf(s.llmConfig))
  const logFile = isNew ? makeNewSessionLogFile(cwd, ts) : resume
  /**
   * `/subtask` 的登记表提到 try 外面（第一轮审查 P1）：退出路径要能**中止还在跑的子任务**——
   * 否则 `finally` 里已经 dispose 了共享 `decision`/关掉工具实例，而子任务还在用它们跑。
   */
  let 子任务板: ReturnType<typeof createSubtaskBoard> | undefined
  try {
    await chatLoop({
      logFile,
      sessionId,
      skills: s.skills,
      ...(s.agentToolAllowlist !== undefined ? { agentToolAllowlist: s.agentToolAllowlist } : {}),
      ...(s.agentSkillAllowlist !== undefined ? { agentSkillAllowlist: s.agentSkillAllowlist } : {}),
      ...(s.agentSubagentRoles !== undefined ? { agentSubagentRoles: s.agentSubagentRoles } : {}),
      ...(s.agentPrompt !== undefined ? { agentPrompt: s.agentPrompt } : {}),
      skillGrants: s.skillGrants,
      skillExec: s.skillExec,
      skillRunContext: s.skillRunContext,
      budget: s.budget, // 运行预算（spec/budget.md）：项目 .env / process.env 的 DALUO_SESSION_MAX_TURNS 已并入 env
      debug, // 调试通道（spec/b1-cli.md 演进节）：与 run 同一份语义
      ...(s.pricing !== undefined ? { pricing: s.pricing } : {}), // 成本预算要用的定价表（spec/pricing.md，G7-31）
      verifyBudget: s.verifyBudget,
      smallEditLines: s.smallEditLines, // 小改动豁免（2026-11-27）：单文件小改 + 跑过验证 ⇒ 不另起验证者 // 验证者预算（A2b-6）：缺省 60 轮/10 分（DALUO_VERIFY_MAX_* 可放宽）
      planMode: s.planMode, // 计划模式档（spec/plan-mode.md 演进节）
      permissionModeAutoDeny: s.permissionModeAutoDeny, // dontAsk：不递确认通道（「不弹」的结构保证）
      ...(parsedChat.flags.has('resolve-unknown') ? { resolveUnknownOutcome: true } : {}),
      // 内置斜杠命令（spec/commands.md 决策 3）+ CLI 专属的 `/debug-config`（G8-09）：
      // 后者把**本会话的生效配置**摊开（模型 / 档位 / 预算 / 定价）——值来自这里的实际装配，不另读一遍。
      commands: createChatCommandRegistry({
        // `/subtask`（`X-04`）：真 fork + 真 runner。`signal` 由 board 自己给（可单独停）。
        subtask: (子任务板 = createSubtaskBoard(生产子任务依赖({
          cwd,
          logFile,
          runner: new AgentRunner(),
          /**
           * **继承主线的运行配置**（第一轮审查 P1）：只传 llm/tools/budget 的话，子任务会
           * ①**没有自动压缩**（长任务直接撞窗口，而主线会自愈）②丢人格与项目规范（同一段对话、不同 agent）
           * ③不继承 `--resolve-unknown` ④拿不到工具结果落盘目录。这些都是「同一份会话该有的东西」。
           * **不继承**：`askUser`/`askQuestion`（子任务在后台跑，没有人在看它的确认框——
           * 需要确认的工具一律按 fail-safe 拒绝，这正是「后台」该有的语义）。
           */
          其余入参: {
            llm, decision, tools: s.tools,
            budget: sessionBudgetFromEnv(process.env),
            planMode: s.planMode,
            compact: s.compact,
            env: { cwd },
            projectDocs: s.projectDocs,
            ...(s.projectDocsDisabled !== undefined ? { projectDocsDisabled: s.projectDocsDisabled } : {}),
            ...(s.persona !== undefined ? { personaCore: s.persona } : {}),
            // **必须一起传**（第一轮审查 P1-3）：`budget` 带 `maxCost` 而没 `pricing` ⇒ 装配期抛错，
            // 配了成本预算的用户所有子任务都会 failed。`toolResultsDir` 同属「同一份会话该有的东西」。
            ...(s.pricing !== undefined ? { pricing: s.pricing } : {}),
            toolResultsDir: toolResultsDirOf(cwd), // 与主线同一个溢出根（红线同源）
            ...(parsedChat.flags.has('resolve-unknown') ? { resolveUnknownOutcome: true } : {}),
            ...(s.skills !== undefined ? { skills: s.skills } : {}),
            // 子任务与主线同一个会话：技能正文可加载，授权/执行器沿用同一份（后台 fork 不等于旁路）
            ...(s.skills === undefined
              ? {}
              : {
                  skillRuntime: {
                    grants: s.skillGrants,
                    facts: 技能事实Of(cwd, true),
                    exec: s.skillExec,
                  },
                }),
            ...(s.verifyBudget !== undefined ? { verifyBudget: s.verifyBudget } : {}),
          },
          造新文件: makeNewSessionLogFile,
        }))),
        mods: mod面,
        describeConfig: () =>
          describeConfig({
            model: llm.model,
            profile: s.profile,
            ...(s.pricing !== undefined
              ? { pricing: { currency: s.pricing.currency, models: Object.keys(s.pricing.models).length } }
              : {}),
            budget: s.budget,
            compact: s.compact,
            planMode: s.planMode,
            goalMode: s.goalMode,
            projectDocs: s.projectDocs !== undefined,
          }),
      }),
      modHooks: { 钩子: (名, payload) => modsService.manager.钩子(名, payload) },
      llm,
      decision,
      tools: s.tools, // 内置 + 插件（spec/plugin-tools.md）
      requireGoalCompletion: s.goalMode, // 目标模式（缺省关）
      // 中断（G1）：一次 Ctrl-C 中断当前回合（打印提示），两次退出
      interrupt: new InterruptController({
        // Ctrl-C 退出同样先收掉进程内后台任务（`process.exit` 跳过 finally；issue #48）
        exit: () => {
          收尾后台任务()
          process.exit(0)
        },
        onInterrupt: () => process.stdout.write('\n[已中断当前回合，可继续输入；再按 Ctrl-C 退出]\n'),
      }),
      compact: s.compact, // 长会话自愈（spec/compaction.md 演进节）：共享常量，五入口同源
      confirm: ask.confirm, // 权限 ask 确认通道（C1）
      askQuestion: ask.askQuestion, // LLM 主动问用户通道
      toolResultsDir: toolResultsDirOf(cwd), // 工具结果溢出产物根
      cacheBreakpoints: s.cacheBreakpoints,
      invariants: s.invariants, // 请求不变式检查（缺省关，DALUO_INVARIANTS=1 开）
      ...(s.projectDocs ? { projectDocs: s.projectDocs } : {}), // 项目规范（AGENTS.md/CLAUDE.md）进静态 system
      projectDocsDisabled: s.projectDocsDisabled, // 子目录懒注入与根规范同开同关
      ...(s.persona !== undefined ? { coreSystem: s.persona.text, personaId: s.persona.id } : {}), // 人格核心 + 记忆归属（--persona 或设置默认人格）
      // 自动相关记忆注入（动态 context，项目 scope）。开关见 `自动召回开着`（`--no-auto-recall` / `DALUO_AUTO_RECALL=0`）
      ...(自动召回开着(process.env, { 命令行关: parsedChat.flags.has('no-auto-recall') }) ? { autoRecall: { store: memory.projects, limit: 5, session: memorySession, ...(memory.authorization ? { authorization: memory.authorization } : {}) } } : {}),
      autoExtract: autoExtractBoundary({ store: memory.projects, ...(memory.authorization ? { authorization: memory.authorization } : {}) }), // 引擎边界段（@daluo/memory，第 5 刀）：内核保「何时」、引擎管「怎么做」
      tokenEstimator, // 压缩阈值自校准
      env: { cwd }, // date 由 runner 自动锚定会话起点
      stream: streaming, // B2 流式渲染（--stream）
      ask: () => ask(),
    })
  } finally {
    /**
     * **先停子任务，再拆资源**（第一轮审查 P1）：子任务与主线共享 `decision`/`tools`，
     * 顺序反了就是「dispose 之后还有人在用」——那会抛在一条完全无关的堆栈上。
     */
    // 每条清理各自兜错：一条抛不能连坐后面的 readline/LSP/ctx 拆除
    try { 子任务板?.收尾() } catch { /* 已尽力 */ }
    try { modsService.dispose() } catch { /* 停 watcher / 清定时器（AC-43） */ }
    if (隔离管理器 !== undefined) { try { await 隔离管理器.关闭() } catch { /* 子进程已退 */ } }
    ask.close()
    try { await assembly.close() } catch { /* LSP + MCP 外部资源 */ }
    try { await decision.fiber.dispose() } catch { /* ctx 拆除 */ }
  }
}
