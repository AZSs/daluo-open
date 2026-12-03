/**
 * daluo TUI（B2）：入口——
 * `daluo tui "<prompt>"` = 一次性 headless（无 tty，供冒烟/自动化，纯行输出）；
 * `daluo tui` = 交互面板（官方 ink 渲染，react-reconciler；壳可依赖、核心自研）。
 * 流式统一走 AgentRunner stream（onModelDelta）→ screen 模型 applyStreamDelta/finishAssistant。
 */
import { existsSync } from 'node:fs'
import { access, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { render } from 'ink'
import { Context } from '@daluo/cordis'
import {
  AgentRunner, EventLog, LlmClient, TokenEstimator, executeCall, loadLlmConfig, readGitFacts, SETTING_UI_THEME, SETTING_UI_VIM, ToolRegistry,
  type IgnoredEventInfo, type LlmConfig, type ModelDelta,
} from '@daluo/core'
import type { MemoryStores } from '@daluo/memory'
import {
  BASH, applyMods, createIsolatedModManager, ensureSession, type ModsService, globalSettingsFile, interruptedCallsReport, loadSettingsSync, normalizeTheme, normalizeVim, planRevert, 项目级忽略提示, 顶层错位提示,
  mineLessons, planRevertAnchors, renameSession, saveSettings, sessionCompactBudget, setSetting, setSessionModel, stringSetting,
  toolResultFailed, 当前工作目录,
  type CloseInterruptedTurnResult, type FileStamp,
} from '@daluo/core/internal'
import { setupSession, createConfirmChannel, charsPerTokenOf, makeNewSessionLogFile, sessionIndexFileOf, sessionsDirOf } from '../cli-shared.ts'
import { loadCliAgentProfile } from '../agent-profile.ts'
import { CliUsageError } from '../errors.ts'
import type { AgentProfile } from '@daluo/core'
import { 收尾后台任务 } from '../background-teardown.ts'
import { 未识别旋钮提示 } from '../knob-notice.ts'
import { 时长预警行 } from '../budget-notice.ts'
import { activeProvider, configFilePath, loadUserConfig, resolveLlmEnv, userConfigDir } from '../user-config.ts'
import { parseCliArgs, resolveResumeTarget } from '../args.ts'
import { InterruptController } from '../interrupt.ts'
import { resolveResumeAcrossWorktrees } from '../resume.ts'
import { listSessions } from '../ls.ts'
import { usageForLog } from '../usage.ts'
import { emptyTui, pushToolCall, renderLines, resolveTool } from './screen.ts'
import { createTuiApp } from './app.ts'
// 壳的契约面（props / 结果类型）在 `app-types.ts`（刀26 从 `app.ts` 搬出去的）——`app.ts` 只留接线与渲染。
import type { RunResult, ToolCallEvent, ToolResultEvent } from './app-types.ts'
import type { DialogItem } from './dialog.ts'
import type { UsageFacts } from './usage-panel.ts'
import { anchorChoices, rewindExtra, sessionChoices } from './sessions.ts'
import { compactNow, type CompactResult } from './compact.ts'
import { readExportSource, readMessageIndex, readSession } from './resume.ts'
import { 落导出, 转写会话, type 导出素材, type 导出结果 } from './export.ts'
import { 选复制文本, type 复制请求 } from './copy.ts'
import { 写剪贴板文本 } from './clipboard.ts'
import { 采纳教训 as 采纳教训动作, 会话目录Of } from './lessons-accept.ts'
import { 写入教训记忆 } from './lessons-memory.ts'
import { forkCurrent, rewindCurrent } from './branch.ts'
import type { ModelSwitchResult, SwitchTarget, ThemeSwitchResult } from './panels.ts'
import { 遮蔽提示 } from './permission-panel.ts'
import { modelChoices, type DeclaredProvider, type ModelChoice, type ModelChoices, type ModelTarget } from './models.ts'
import { fileIndex } from './file-index.ts'
import { createPromptBridge, type PromptBridge } from './prompt.ts'
import { buildSession, runOpts, 带遥测工具, 跑一轮, type Session } from './session.ts'
import { 技能命令们, 改写技能行 } from '@daluo/core/internal'
import { resolveTheme, THEME_CHOICES, 主题名 } from './theme.ts'
import { 标题序列, 标题文案, 清标题序列, 完成提示序列, 进度序列 } from './terminal-osc.ts'
import { 压缩设置读数 } from '../compact-settings.ts'
import { 数据摘要 } from './tool-data.ts'
import { cliVersion } from '../version.ts'


/** 一次性 headless：跑一轮并输出纯行（无 tty 依赖）。 */
export async function tuiOnce(prompt: string, cwd: string, 命令行关自动召回 = false, agent?: AgentProfile): Promise<{ reply: string; output: string }> {
  const s = await buildSession(cwd, undefined, undefined, 命令行关自动召回, false, undefined, agent)
  try {
    let model = emptyTui(`daluo TUI · model ${s.llm.model} · ${s.sessionId}`)
    const 工具 = 带遥测工具(
      s,
      (e: ToolCallEvent) => { model = pushToolCall(model, e) },
      (e: ToolResultEvent) => { model = resolveTool(model, e.toolCallId, e.ok, e.preview, 数据摘要(e.data)) },
    )
    /**
     * 技能斜杠改写（`spec/builtin-skills.md` §2）：headless `daluo tui "<prompt>"` 与交互入口同语义，
     * 否则 `-p '/code-review'` 只会给模型一个字面量。
     */
    let 本轮提示 = prompt
    if (本轮提示.startsWith('/')) {
      const 候选 = await s.skills.list({ cwd })
      本轮提示 = 改写技能行(本轮提示, 候选)
    }
    const result = await 跑一轮(s, {
      prompt: 本轮提示,
      sessionId: s.sessionId,
      logFile: s.logFile,
      ...runOpts(s, s.memorySession),
      onModelDelta: () => undefined,
      // 工具进度（G2）：headless 这条路此前**不画工具行**（只有交互面板传了 onToolCall）—— 一次性运行的输出就是「它在干什么」的全部证据，少了这两条只剩「等一会儿 → 突然有回复」。
      // 推进**同一份模型**（`pushTool`），不往 stdout 侧写：输出仍然只从 `renderLines` 一处来。
      onToolCall: 工具.onToolCall,
      onToolResult: 工具.onToolResult,
      // 时长预算预警（spec/budget-duration-observability.md）：headless 用 stderr（stdout 是渲染文本）
      onBudgetWarning: (warning) => process.stderr.write(`${时长预警行(warning)}\n`),
    })
    model.entries.push({ role: 'user', text: prompt }, { role: 'assistant', text: result.reply })
    return { reply: result.reply, output: renderLines(model).join('\n') }
  } finally {
    收尾后台任务() // issue #48：一次性入口与 `run` 同一条纪律（它跑完就 `return`，进程靠事件循环退出）
    await s.assemblyClose()
    await s.decision.fiber.dispose()
    await s.telemetry?.shutdown()
    await s.telemetry?.shutdown()
  }
}

/** 交互面板（ink）。 */
export async function tuiChat(argv: string[]): Promise<void> {
  const parsed = parseCliArgs(['tui', ...argv])
  const agentMissing = parsed.missingValues.has('agent')
  if (agentMissing) throw new CliUsageError('--agent 缺值（要省略就整个去掉 --agent）')
  if (parsed.repeated.has('agent')) throw new CliUsageError('--agent 只能给一次')
  const agentName = parsed.options.get('agent')
  const agent = agentName === undefined ? undefined : loadCliAgentProfile(agentName, { cwd: process.cwd(), env: process.env })
  const oncePrompt = parsed.positional[0]
  const cwd = process.cwd()
  // 续跑（G5）：--resume <会话文件>（裸文件名补 .daluo/sessions 前缀）
  const resumeRaw = parsed.options.get('resume')
  // G3-20：跨 worktree / 跨项目寻址（本地优先；提示走 stderr）
  const resolved = resumeRaw ? await resolveResumeAcrossWorktrees(resumeRaw, cwd) : undefined
  if (resolved?.note !== undefined) process.stderr.write(`${resolved.note}\n`)
  const resumeLog = resolved?.file
  if (oncePrompt) {
    const { output } = await tuiOnce(oncePrompt, cwd, parsed.flags.has('no-auto-recall'), agent)
    process.stdout.write(`${output}\n`)
    return
  }
  if (resumeLog && !existsSync(resumeLog)) {
    throw new Error(`daluo tui: --resume 文件不存在：${resumeLog}`)
  }
  // 提问/确认那一层的桥（刀58）：**在装配之前造**——`setupSession` 要把 `confirm` 接给 policy 的 ask 与 Guardian 的 `review`（两者都在工具执行时才会调，那时面板早已挂载）。
  const 提问 = createPromptBridge({ 可用: true })
  const s = await buildSession(cwd, resumeLog, 提问, parsed.flags.has('no-auto-recall'), parsed.flags.has('resolve-unknown'), parsed.missingValues.has('permission-mode') ? '' : parsed.options.get('permission-mode'), agent)
  /**
   * **壳这一侧的会话身份**（刀17b `/new` `/resume`）：`buildSession` 之后它是可变的一份——换会话就是换这三个字符串 + 换一份记忆注入账。
   * **为什么不重建装配**（换会话看起来该「重开一个会话」）：装配是**工作区级**的——`setupSession`
   * 建的是 LSP/MCP 子进程、cordis 决策 Context、记忆库（都按 cwd 装配，与「哪一次会话」无关），
   * 每轮 run 自己按 `sessionId` + `logFile` 重建会话态（`EventLog.restore` → `ensureSession`）。
   * 重建一套的代价是多起一套子进程 + 必须处置旧的（正是 `dispose` 那条路上的坑），换来的只是同样的字符串。
   * 装配按会话绑定的东西只有一处：`memorySession`（「这个会话注入过哪些记忆」）——故它跟着换。
   */
  const 当前 = {
    sessionId: s.sessionId,
    logFile: s.logFile,
    title: s.title,
    memorySession: s.memorySession,
  }
  /** 家目录（表头把长路径写成 `~/…`；`/status` 里仍是完整路径）。只读环境素材，只取一次。 */
  const 家目录 = process.env.HOME !== undefined && process.env.HOME !== '' ? process.env.HOME : undefined
  /**
   * 终端外提示（刀20）：**只在真 TTY 上写**（headless / 管道里没有终端可提示，写了也只是往管道塞垃圾）。
   * 三样都是零宽序列（标题 / OSC 9;4 进度 / 跑完通知），屏上一个字不动——ink 的帧渲染不受影响。
   */
  const 外提示 = (序列: string): void => {
    if (序列 !== '' && process.stdout.isTTY === true) process.stdout.write(序列)
  }
  /** 摆标题（空闲/忙碌两态）：起名之后标题跟着名字走，改名字/换会话时也要重摆（各一处调用）。 */
  const 摆标题 = (忙: boolean): string => 标题序列(标题文案(当前.title, 忙))
  /** 表头 / `/status` / 换会话回执读的**同一份**会话事实。 */
  const infoOf = (): { sessionId: string; logFile: string; cwd: string; title: string; home?: string } => ({
    sessionId: 当前.sessionId, logFile: 当前.logFile, cwd, title: 当前.title,
    ...(家目录 !== undefined ? { home: 家目录 } : {}),
  })
  /**
   * 本会话当前模型（刀16）：初值 = 配置/环境给的那个；`/model` 采纳后更新它，此后每轮都用它跑。
   * 它是**装配方这一侧的镜像**（真相在会话日志的 `session/model-changed` 里）——只此一处，不另存。
   * 换会话**不重置**它：模型是这次 TUI 的会话属性之外的东西（同一个进程里挑的模型，切会话后照样用），
   * 而真要换回来只需再 `/model` 一次。
   */
  /**
   * **本会话在用的那一家 + 那个模型**（刀16 的模型 + 刀53 的提供方）：壳的显示与切换都以它为唯一来源。
   * 初值 = 装配时那套配置（`s.llmConfig` 属于当前 active 提供方）。**真相在会话日志**
   * （`session/model-changed`，带 `provider` 字段）与 `s.llm` 那份运行件上，这里只是镜像。
   */
  let 会话选择: ModelChoice = {
    providerId: activeProvider(await loadUserConfig(configFilePath(userConfigDir())))?.id ?? '',
    providerName: activeProvider(await loadUserConfig(configFilePath(userConfigDir())))?.name ?? '',
    model: s.llm.model,
  }
  // 中断（G1）：Ctrl-C 中断进行中的回合（回空闲态）；空闲时 Ctrl-C 退出。dispose 由控制器统一走。
  let disposeFn: (() => Promise<void>) | undefined
  /** 收尾退出（空闲 Ctrl+C 与 `/exit` 同路——两处**共用一份**收尾逻辑，不抄第二份）。 */
  const exitApp = (): void => void (disposeFn?.() ?? Promise.resolve()).then(() => process.exit(0))
  const interrupt = new InterruptController({ exit: exitApp })
  /**
   * 主题（刀19 `/theme`）：偏好在设置 `ui.theme`（**与网页端同一个键**，`spec/settings.md` 决策 5）。
   *
   * **判定的三件事都在装配方**（`theme.ts` 的 `resolveTheme`）：读设置里钉的档 → `system` 档就地探终端
   * 底色 → 留下**依据**（回执原样转述，壳不编）。壳只拿一份具体主题去渲染。
   *
   * **为什么不加 env 旋钮**：一个偏好一个落点（见 `theme.ts` 文件头）。测试要注入就换 `XDG_CONFIG_HOME`。
   */
  const settingsFile = globalSettingsFile()
  /** 压缩旋钮的设置面（`P1-29`）：**每次现读**（文件可能刚被手改），走 `compact-settings.ts` 那一处读法
   *  ——`serve`/`mcp` 也吃同一份，同源才有「一处读数」。 */
  const 压缩设置 = (): Record<string, unknown> => 压缩设置读数({ settingsFile, cwd }).values
  let 主题判定 = resolveTheme(stringSetting(loadSettingsSync(settingsFile), SETTING_UI_THEME))
  /** 列三档（面板候选）：当前是哪一档按**设置里钉的**标（不是按探出来的深浅——那两件事不一样）。 */
  const 列主题 = async (): Promise<{ items: DialogItem[]; note: string }> => {
    const 钉 = normalizeTheme(stringSetting(loadSettingsSync(settingsFile), SETTING_UI_THEME))
    return {
      items: THEME_CHOICES.map((c) => ({
        label: 主题名(c),
        describe: c === 钉 ? '当前' : '',
        value: c,
      })),
      note: `当前：${主题名(钉)} · ${主题判定.依据}`,
    }
  }
  /**
   * 换主题：**先写设置，再换屏**——写不进去就当场报错、**不退化成「只在这次会话里换」**：
   * 「屏上换了、重启变回去」比「没换」更坏（那是在骗人，而且下次启动时用户已经不记得自己按过）。
   */
  const 换主题 = async (选择: string): Promise<ThemeSwitchResult> => {
    const 档 = normalizeTheme(选择)
    const 判 = resolveTheme(档)
    try {
      await saveSettings(settingsFile, setSetting(loadSettingsSync(settingsFile), SETTING_UI_THEME, 档))
    } catch (error) {
      return {
        ok: false,
        error: `设置写不进去（${settingsFile}）：${error instanceof Error ? error.message : String(error)}——主题没换（屏上换了、下次启动变回去会更难查）`,
      }
    }
    const 外观变没变 = 判.theme.name === 主题判定.theme.name
    主题判定 = 判
    return {
      ok: true,
      theme: 判.theme,
      lines: [
        `主题：${主题名(档)}${外观变没变 ? `（现在用的就是${主题名(判.theme.name)}，外观没变）` : ` ⇒ 现在用${主题名(判.theme.name)}`}`,
        `判定依据：${判.依据}`,
        `已写进 ${settingsFile}（下次启动仍是这一档）`,
      ],
    }
  }
  /**
   * vim 模式（刀24 `/vim`）：偏好在设置 `ui.vim`——**同一个落点、同样的两条纪律**（读用归一化当尺子；
   * 写是「先写设置、写不进去就不换屏」）。
   *
   * 与主题那一点不同：这里**没有「判定」这一步**——`ui.vim` 是个开关，没有「跟随终端」这种中间档，
   * 所以装配方只把那一档读出来交给壳，壳自己管两态。
   */
  const 起手键位 = normalizeVim(stringSetting(loadSettingsSync(settingsFile), SETTING_UI_VIM)) === 'on'
  const 换键位 = async (开: boolean): Promise<{ ok: true; path: string } | { ok: false; error: string }> => {
    try {
      await saveSettings(settingsFile, setSetting(loadSettingsSync(settingsFile), SETTING_UI_VIM, 开 ? 'on' : 'off'))
    } catch (error) {
      return {
        ok: false,
        error: `设置写不进去（${settingsFile}）：${error instanceof Error ? error.message : String(error)}——vim 模式没换（屏上换了、下次启动变回去会更难查）`,
      }
    }
    return { ok: true, path: settingsFile }
  }
  /**
   * 读本会话的账（刀25 `/cost` `/context`）：**派生自会话日志**（`usageForLog` = `replayFile` + core 的
   * `sumUsage` / `costForEvents` / `measureSessionTokens`），与 `daluo usage` 一行不差——同一语义不另算一份。
   *
   * 为什么不拿壳里那些实时读数凑：壳的 token 只活在这个进程里（重启就没了）、壳的金额是**每一轮的**
   * 预算态（core 每次 `run()` 新建 `BudgetState`）。会话级的账只有日志知道，所以问日志。
   * 日志损坏时 `usageForLog` 给一份 `corrupt` 报告（全 0 且没有费用）——那就照它说，不编。
   */
  const 读用量 = async (): Promise<UsageFacts> => {
    const r = await usageForLog(当前.logFile, undefined, s.pricing)
    return {
      累计: { requests: r.requests, withUsage: r.withUsage, promptTokens: r.promptTokens, completionTokens: r.completionTokens, totalTokens: r.totalTokens, ...(r.cachedTokens !== undefined ? { cachedTokens: r.cachedTokens } : {}), ...(r.reasoningTokens !== undefined ? { reasoningTokens: r.reasoningTokens } : {}) },
      ...(r.cost !== undefined ? { 费用: r.cost } : {}),
      ...(r.tokens !== undefined ? { 压力: r.tokens } : {}),
      残尾: r.truncated === true,
      定价已配: s.pricing !== undefined,
    }
  }

  /**
   * 转写要用的会话素材（刀76 从 `导出会话` 里提出来：`/export` 与 `/copy all` 看的是**同一份**事实，
   * 两份拼法迟早漂成两种说法——同 `/status` 与状态栏共用素材那条理由）。
   */
  const 导出素材 = (src: Awaited<ReturnType<typeof readExportSource>>): 导出素材 => ({
    事件: src.events,
    // 日志里没有会话 id（空日志）时说清楚，不编一个：转写头部那两行是要给人当线索用的
    会话: src.sessionId ?? '(这份日志里没有会话 id)',
    标题: src.title,
    日志: 当前.logFile,
    cwd,
    ...(src.forkedFrom !== undefined ? { 分叉来源: src.forkedFrom } : {}),
    tornTail: src.tornTail,
  })

  /**
   * 复制到系统剪贴板（刀76 `/copy`）：**只读重放**日志（同 `/export` 的读法）→ 选中一段 → 写剪贴板。
   *
   * 为什么不是「复制屏上那坨字」：屏上条目是为终端修剪过的影子（工具卡折 5 行、历史只留 200 条、
   * 混着 ANSI），复制要原文（`copy.ts` 头注）。失败一律带原因回来（没装剪贴板工具、越界、没有回复），
   * 由壳打进消息区——「按了没反应」是本仓禁止的失败静默。
   */
  const 复制会话 = async (请求: 复制请求): Promise<{ ok: true; 回执: string } | { ok: false; error: string }> => {
    let src: Awaited<ReturnType<typeof readExportSource>>
    try {
      src = await readExportSource(当前.logFile)
    } catch (error) {
      return {
        ok: false,
        error: `日志读不动（${当前.logFile}）：${error instanceof Error ? error.message : String(error)}——复制不出来；先看看 \`daluo log ${当前.logFile} --repairs\``,
      }
    }
    const 素材 = 导出素材(src)
    const 选中 = 选复制文本(src.events, 请求, () => 转写会话(素材, new Date()))
    if (!选中.ok) return { ok: false, error: 选中.error }
    const 写 = await 写剪贴板文本(选中.text)
    if (!写.ok) return { ok: false, error: 写.error }
    return { ok: true, 回执: `已复制${选中.说明}到剪贴板（${写.工具}）` }
  }

  /**
   * 采纳一条教训（刀77）：按签名重挖一遍（拿当下的计数与证据）→ 写进工作区规范文件的生成块。
   *
   * 三条纪律都在 `lessons-accept.ts`：**只写标记块之间**、**任何一步出错都不动文件**、**同一条不重复写**。
   * 这里只做装配：给它真 IO（`readFile` / 临时文件 + `rename` 的原子写 / `access`）。
   * 写的是 `CLAUDE.md`（有就用，否则 `AGENTS.md`）——它在**团队文件**里排最后、冲突以它为准
   * （本机个人文件 `*.local.md` 排在更后面但不进 git，不能当落点）；两个都没有就报错，不擅自新建。
   */
  const 采纳教训 = (签名: string): Promise<{ ok: true; 回执: string } | { ok: false; error: string }> =>
    采纳教训动作(签名, {
      mine: (目录) => mineLessons(目录),
      read: (路径) => readFile(路径, 'utf8'),
      exists: async (路径) => {
        try {
          await access(路径)
          return true
        } catch {
          return false
        }
      },
      // 原子写：这个文件每轮都整份进 system，写一半崩掉会留下半截规范
      write: async (路径, 内容) => {
        const 临时 = `${路径}.daluo-tmp`
        try {
          await writeFile(临时, 内容, 'utf8')
          await rename(临时, 路径)
        } catch (error) {
          await rm(临时, { force: true })
          throw error
        }
      },
      cwd,
      sessionsDir: 会话目录Of(当前.logFile),
      // 同一份采纳也写进长期记忆（`P2`）：跨会话/召回面可见；同一条教训按签名 key 不重复写
      记进记忆: (条) => 写入教训记忆(s.memory.projects, 条, { sessionId: 当前.sessionId, ...(s.memory.persona !== undefined ? { persona: s.memory.persona } : {}) }),
    })

  /**
   * 导出本会话（刀26 `/export`）：**只读重放**日志（`readExportSource`，与 `/resume` 的回放同一条读法）
   * → 转写成 Markdown → 落盘（`落导出`；缺省落点 `.daluo/exports/`，已存在就拒绝）。
   *
   * 时间由这里给（`new Date()`）：`落导出` 是纯函数 + 一次 `writeFile`，时钟是**它的入参**——
   * 于是「导出文件名长什么样、回执里的时间是不是那一刻」在单测里可复现，不必等到某一天才发现。
   */
  const 导出会话 = async (路径?: string): Promise<导出结果> => {
    // 损坏日志上 `readExportSource` 是 fail loud（`replayFile` 的策略，见 `corruption-policy`）——必须在这儿 兜住并**回一句原因**：面板那边是 `void … .then(…)`，抛出去就成了「按了没反应」（本仓禁止的失败静默）。
    let src: Awaited<ReturnType<typeof readExportSource>>
    try {
      src = await readExportSource(当前.logFile)
    } catch (error) {
      return {
        ok: false,
        error: `日志读不动（${当前.logFile}）：${error instanceof Error ? error.message : String(error)}——导不出来；先看看 \`daluo log ${当前.logFile} --repairs\``,
      }
    }
    return 落导出(导出素材(src), { now: new Date(), ...(路径 !== undefined ? { 路径 } : {}) })
  }

  /**
   * 正在跑的压缩（刀17e `/compact`）。
   *
   * **为什么得留住它**：压缩会 `await` 一次 LLM 摘要请求（几秒级），而那期间用户完全可能再提交一句话——
   * 于是同一份日志上会同时有两个写者（回合走 runner 的 `EventLog.restore`、压缩走自己那份），
   * `EventLog.append` 的 seq 单调校验会当场抛（那一轮白跑，而且报的是「seq 不单调」这种看不懂的话）。
   * 顺序一摆正就没这回事：压缩先落事件，回合随后 restore 到的就是**压过的**历史（也正是用户想要的次序）。
   * 第二次 `/compact` 落在压缩期间则直接拒绝——排队压两次没有意义（第二遍压的是刚压过的那份）。
   */
  let 压缩中: Promise<unknown> | undefined
  const 压缩会话 = async (摘要提示: (message: string) => void): Promise<CompactResult> => {
    if (压缩中 !== undefined) return { ok: false, error: '上一次压缩还在跑——它要发一次摘要请求，等它结束再来' }
    const 跑 = compactNow({
      logFile: 当前.logFile,
      sessionId: 当前.sessionId,
      keep: s.compact, // 与自动压缩**同一份**保留窗口（不另写一份数字）
      memorySession: 当前.memorySession,
      // 摘要那条请求只有**装配方**发得出去（llm + 本会话当前模型；改了模型就跟改后的，同一处推导）
      summarize: async (messages) => (await s.llm.complete(messages)).content,
      warn: 摘要提示, // 降级出声走消息区（缺省 console.warn 会把面板写花）
    })
    压缩中 = 跑
    try { return await 跑 } finally { 压缩中 = undefined }
  }
  const run = async (
    prompt: string,
    onDelta: (d: ModelDelta) => void,
    onToolCall: (e: ToolCallEvent) => void,
    onToolResult: (e: ToolResultEvent) => void,
    images?: readonly { path: string; mediaType: string; bytes: number; width?: number; height?: number }[],
    onAgentUsage?: (e: { agent: { kind: 'subagent' | 'workflow-node' | 'teammate' | 'verify'; id: string; label?: string; parentCallId?: string }; promptTokens: number; completionTokens: number }) => void, // 子执行体 usage（活动面板）
  ): Promise<RunResult> => {
    // 压缩还在飞就先等它（见 `压缩中` 的注释：同一份日志不能有两个写者）
    if (压缩中 !== undefined) await 压缩中
    const 工具遥测 = 带遥测工具(s, onToolCall, onToolResult)
    const signal = interrupt.beginTurn()
    // CC mods / 生命周期钩子（spec/mods-cc.md AC-5）：轮首与提示提交；结束在 finally（成败都发）
    void Promise.resolve(mods.钩子('turn.start', { session: 当前.sessionId, cwd })).catch(() => undefined)
    void Promise.resolve(mods.钩子('prompt.submit', { session: 当前.sessionId, cwd, text: prompt, origin: { kind: 'composer' } })).catch(() => undefined)
    // 刀20：这一轮开始就摆忙碌标题 + 让 tab 转起来（零宽序列，屏上的东西一个字不动）
    const 起跑 = Date.now()
    外提示(摆标题(true) + 进度序列('运行中'))
    let 失败 = false
    try {
      const r = await 跑一轮(s, {
        // 增量**原样透传**（刀15）：正文与思维链同一条通道、`kind` 在载荷里——此前这里只放行
        // `text`，把 core 已经送到的思维链白丢了（「能力在、壳没接」）。
        prompt, sessionId: 当前.sessionId, logFile: 当前.logFile,
        ...runOpts(s, 当前.memorySession), onModelDelta: onDelta, signal,
        // 用户附的图（刀72）：引用进事件、字节在磁盘（`message/user.images`）
        ...(images === undefined || images.length === 0 ? {} : { images: [...images] }),
        // 工具进度（G2/刀3）：结构透传，由 screen 的 pushToolCall/resolveTool 落行并配对状态
        onToolCall: 工具遥测.onToolCall, onToolResult: 工具遥测.onToolResult, ...(onAgentUsage !== undefined ? { onAgentUsage } : {}),
        // 时长预算预警（spec/budget-duration-observability.md）：走终端外部提示行（不打断面板）
        onBudgetWarning: (warning) => 外提示(时长预警行(warning)),
      })
      /**
       * 金额（刀25 改口径）：core 给的 `r.cost` 是**这一轮**的（`BudgetState` 每次 `run()` 新建）——
       * 拿它当状态栏的「花了多少」会与 `/cost` 面板的会话合计对不上（同一个词两个数，最难查）。
       * 所以这里改成问日志要**会话累计**：`/cost` 与状态栏由此**天然一致**（一处读数、两处显示）。
       * 没配定价 ⇒ 两边都没有金额（core 也不给 `r.cost`），一致地「不报」而不是一致地报 0。
       */
      const 账 = r.cost === undefined ? undefined : await usageForLog(当前.logFile, undefined, s.pricing)
      return {
        reply: r.reply,
        usage: r.usage,
        // 水位（刀50）：core 给的 `contextTokens` 是「最后一次请求的实测 prompt」，本轮累加在 `usage` 里
        ...(r.contextTokens !== undefined ? { contextTokens: r.contextTokens } : {}),
        ...(账?.cost !== undefined
          ? { cost: { total: 账.cost.total, currency: 账.cost.currency } }
          : {}),
      }
    } catch (error) {
      失败 = true
      throw error
    } finally {
      void Promise.resolve(mods.钩子('turn.complete', { session: 当前.sessionId, cwd, ok: !失败 })).catch(() => undefined)
      interrupt.endTurn()
      // 收尾的外提示：标题交还空闲态；失败**不**把进度条清掉（那一格留着 ✗ 才是这一轮的结果，
      // 也只有它能告诉已经切走的用户「刚才那次挂了」）；跑完了就清（一轮跑完 tab 该回到常态）。
      外提示(摆标题(false) + 进度序列(失败 && !signal.aborted ? '出错' : '完成'))
      外提示(完成提示序列({
        耗时毫秒: Date.now() - 起跑,
        会话标题: 当前.title,
        失败,
        被中断: signal.aborted,
      }))
    }
  }
  /**
   * 跑一条**本机命令**（刀21 `!`）：走 core 的同一条 `executeCall`——策略 / 确认 / 沙箱 / 结果预算
   * 与模型自己调的 bash 是**同一道门**（`mcp.ts` 是这条用法的先例）。**不落任何事件**：会话日志里
   * `tool-call` 只存在于 assistant 消息里，用户手敲的这条**没有 assistant 发起**（伪造它就是伪造溯源），
   * 故末位那个「本会话日志」**故意不传**——命令流的过程帧只属于模型发起的那条链。
   *
   * 三处与模型那条链的有意差异，都是「两条链各自成立」而不是省事：
   * · `readSet`/`fileState` **每次新起一份**（与 runner 的「单 run 内共享、跨 run 重置」同口径）——
   *   于是 `!` 里的读**不构成**模型 edit 的 read-first 依据，模型的读也不会让 `!` 的写免检；
   * · `planMode` 取**日志折叠态**（与 dispatch 同源）：计划模式只读护栏对手敲的命令一样生效；
   * · 中断信号照用（Ctrl+C 收掉整条进程组），与「一次中断、两次退出」同一套。
   */
  const 跑用户命令 = async (
    命令: string,
    onToolCall: (e: ToolCallEvent) => void,
    onToolResult: (e: ToolResultEvent) => void,
  ): Promise<{ ok: boolean; 耗时毫秒: number }> => {
    const signal = interrupt.beginTurn()
    const 起 = Date.now() // 耗时由这一层量（壳那一支不持时钟）——含 restore 那一下，口径与模型那条一致
    try {
      const log = await EventLog.restore(当前.logFile, { onTruncated: () => undefined })
      const registry = new ToolRegistry()
      registry.registerMany(s.tools) // 与模型拿到的那份同一个装配面（内置 + 插件），不另列清单
      const 结果 = await executeCall(
        s.decision, registry,
        { toolCallId: `shell-${起}`, toolName: BASH, input: { command: 命令 } },
        new Set<string>(), new Map<string, FileStamp>(),
        s.confirm, // 确认通道：与模型那条**同一个**；无通道（无 tty）时 core 自己 fail-safe 偏拒
        log.state.planMode, // 计划模式只读护栏（折叠态，与 dispatch 同源）
        signal,
        undefined, undefined, // 会话归属 / 出处：只注入给声明了那两个标记的工具，bash 不在其中
        { onToolCall, onToolResult },
        undefined, undefined, undefined, // 结构化确认 / 会话授予 / 来源：TUI 没有前两者，主会话无后者
        当前工作目录(log.state, cwd), // 执行基点（G3-43）：与 dispatch 同源（切过目录就以切后的为准）
      )
      return { ok: !toolResultFailed(结果.output), 耗时毫秒: Date.now() - 起 }
    } finally {
      interrupt.endTurn()
    }
  }

  /**
   * 给本会话起名（刀17 `/rename`）：与 `/model` **同一条路子**——restore →（空日志先补 `session/created`）
   * →core 的写入函数，事件语义与 HTTP 端点、`daluo session rename` 完全一致（校验只有 core 一处）。
   */
  const 改会话名 = async (title: string): Promise<{ ok: true } | { ok: false; error: string }> => {
    try {
      const log = await EventLog.restore(当前.logFile, { onTruncated: () => undefined })
      await ensureSession(log, 当前.sessionId)
      await renameSession(log, title)
      当前.title = title // 装配方这份与壳那份一起更新（`/resume` 候选里读的就是它）
      外提示(摆标题(false)) // 刀20：终端标题跟着新名字走（改名之前 tab 上还是旧名字）
      return { ok: true }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }
  /**
   * 列可选模型（刀16 `/model` 的候选）：候选来源装配方给，**合并规则在 `tui/models.ts`**
   * （当前恒在 / 次序 / 探不到不是错误——三条各有判据）。这里只把两份来源接上：
   * 用户配置里声明的清单（顺序即用户在界面上排的顺序）+ endpoint 现探一次（不缓存：目录是快照）。
   */
  /**
   * 可选的提供方（刀53）：`enabled === false` 的不进选择器（配置留着、随时开回来）。
   * **每次开面板现读**（不缓存）：用户可能刚在网页/`daluo config` 里改了清单，
   * 缓存住会让「改完还是老样子」（与 `listModels` 不缓存同一条理由：目录是快照）。
   */
  const 提供方们 = async (): Promise<DeclaredProvider[]> => {
    const user = await loadUserConfig(configFilePath(userConfigDir()))
    return (user.providers ?? [])
      .filter((p) => p.enabled !== false)
      .map((p) => ({ id: p.id, name: p.name, models: (p.models ?? []).filter((m) => m.enabled !== false).map((m) => m.name) }))
  }

  const loadModels = (): Promise<ModelChoices> => modelChoices({
    current: 会话选择,
    providers: 提供方们,
    probe: () => s.llm.listModels(),
  })
  /**
   * 切本会话的模型（刀16）：写一条 `session/model-changed`（core 的 `setSessionModel`——与 HTTP 端点
   * 写的是**同一个事件、同一份语义**），此后每轮请求都用 `withModel` 派生的客户端（决策 4：下一个请求生效）。
   *
   * **为什么必须空闲时写**：TUI 单线程 + 面板挡着提交 ⇒ `/model` 只可能在没跑回合时开；而 runner 每轮
   * 自己 `EventLog.restore`（拿到最新 seq），两边不抢号。空日志（还没说过话就想换模型，很常见的开局）
   * 先由 `ensureSession` 补 `session/created`——否则会写出「切不了模型」这种查不出原因的假故障。
   *
   * **与 HTTP 端点的一处有意差异**：这里**不动**用户配置里的默认模型（HTTP 那份会顺带
   * `models.default`，见决策 5）。TUI 的切换是**会话属性**；悄悄改全局默认等于让一次会话内选择
   * 影响别的项目/别的会话——那是设置页该做的事，不是这里的副作用。
   */
  /**
   * 按**指定提供方**解析一份 LLM 环境（刀53）：`resolveLlmEnv` 是唯一那条解析链——这里只是把
   * 「用哪家 + 哪个模型」告诉它，不另写一套「从 provider 拼 env」的实现（那会立刻变成两张表）。
   *
   * **连接三键的进程环境要摘掉**：`process.env` 里的 `DALUO_LLM_BASE_URL` 优先级高于用户配置，
   * 不摘的话「在面板里切了别家」会被环境变量按回原来那家——用户看到的是「切了没反应」。
   */
  const 按提供方解析 = async (target: ModelTarget): Promise<Record<string, string | undefined>> => {
    const 进程: Record<string, string | undefined> = { ...process.env }
    for (const k of ['DALUO_LLM_BASE_URL', 'DALUO_LLM_API_KEY', 'DALUO_LLM_MODEL']) delete 进程[k]
    const 解析 = await resolveLlmEnv({
      cwd,
      processEnv: 进程,
      configHome: userConfigDir(),
      providerId: target.providerId,
      model: target.model,
    })
    // 合并回去：`sessionCompactBudget` 要读 `DALUO_SESSION_KEEP_MESSAGES` 这类会话键（在进程环境里）
    return { ...进程, ...解析 }
  }
  /**
   * 把「哪家 + 哪个模型」落到运行件上：连接 + **能力位**（视觉/密度）+ **窗口**一起换。
   *
   * 只换连接（`withConfig`）不够：`vision` / `charsPerToken` / `contextWindowTokens` 都是**提供方属性**，
   * 留在旧家会让模型以为自己看得见图（请求里却没有图）、或按旧窗口算压缩阈值。
   * 传输层参数（重试/超时/fallback/注入的 fetch）**不跟着漂**——那是「这台机器怎么发请求」。
   */
  const 应用选择 = (
    cfg: LlmConfig,
    compact: ReturnType<typeof sessionCompactBudget>,
    target: ModelTarget,
    名: string,
  ): void => {
    s.llm = s.llm.withLlmConfig(cfg)
    s.llmConfig = cfg
    s.compact = compact
    // 密度是模型/词表属性：换家后旧 EMA 的比值不再代表这家（重开一个，从声明值起算）
    s.tokenEstimator = new TokenEstimator(1 / charsPerTokenOf(cfg))
    会话选择 = { providerId: target.providerId, providerName: 名, model: target.model }
  }

  const switchModel = async (target: ModelTarget): Promise<ModelSwitchResult> => {
    try {
      // ① 先把新那套算出来（配置不全/端点缺失在这里抛，日志一个字都还没写）
      const 跨家 = target.providerId !== 会话选择.providerId
      const 名 = !跨家
        ? 会话选择.providerName
        : (await 提供方们()).find((p) => p.id === target.providerId)?.name ?? target.providerId
      const env = 跨家 ? await 按提供方解析(target) : undefined
      const cfg = env === undefined ? undefined : loadLlmConfig(env)
      // 压缩预算也在这里算：`sessionCompactBudget` **会抛**（窗口装不下输出预留 + buffer 时，
      // 阈值会算成 0 ⇒ 每轮压缩，见 `P1-29`），所以它必须落在「能失败的事先做」这一批 ——
      // 放进 ③（纯内存那步）就会在日志写完 `setSessionModel` 之后才抛，留下「日志说换了、其实没换」。
      const compact = cfg !== undefined && env !== undefined
        ? sessionCompactBudget(cfg.contextWindowTokens, env, 压缩设置())
        : undefined
      // ② 事实落日志（`provider` 只存 id：会话日志会被分享/导入，baseUrl 与密钥不进去）。
      //    **同一家内换模型不写 `provider`**（那是没变的事实）；纯 env 配置（没有提供方 id）同样不写。
      const log = await EventLog.restore(当前.logFile, { onTruncated: () => undefined })
      await ensureSession(log, 当前.sessionId)
      await setSessionModel(log, target.model, 跨家 && target.providerId !== '' ? target.providerId : undefined)
      // ③ 再换运行件（纯内存，不会抛）——顺序是「能失败的事先做」，不留「日志说换了、其实没换」
      if (cfg !== undefined && compact !== undefined) {
        // 跨家：连接 + 能力位 + 窗口一起换（`withConfig` 不够，见 应用选择 的注释）
        应用选择(cfg, compact, target, 名)
      } else {
        // 同家（含纯 env 配置）：**只换模型**，连接与能力位原样——`withModel` 会带模型级能力位
        s.llm = s.llm.withModel(target.model)
        会话选择 = { ...会话选择, model: target.model }
      }
      // **整份**新预算一并交回壳：状态栏的 `ctx` 分母与 `/context` 面板读的都是它（刀25 的「一处读数」）。
      // 只交窗口+保留条数的副本会漂（`P1-29` 第二批就撞过一次），故直接给 `s.compact`。
      return { ok: true, compact: s.compact }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }
  /**
   * 列历史会话（刀17b `/resume` 的候选）：`listSessions` 是既有的纯函数（`daluo ls` 就是它），
   * 摘要走 fold 态 + 派生索引缓存——壳不重造一份「读会话目录」的实现。
   */
  const loadSessions = async (): Promise<{ items: DialogItem[]; note: string }> => {
    const dir = sessionsDirOf(cwd)
    return sessionChoices(await listSessions(dir, { indexFile: sessionIndexFileOf(cwd) }), dir, 当前.logFile)
  }
  /**
   * 列可回退的锚点（刀17d `/rewind` 的候选）：`planRevertAnchors` 是 core 的**只读**逐条计划
   * （哪些位置能当锚点、真回退时文件侧会怎样——它永不抛，不可回也是一种结果）；
   * 「那一刻说了什么」另由 `tui/resume.ts` 的 `readMessageIndex` 读**事件本体**给出
   * （fold 出的消息列表没有 seq，而锚点就是按 seq 指的）。
   */
  const loadAnchors = async (): Promise<{ items: DialogItem[]; note: string }> => {
    const 计划 = await planRevertAnchors({ sourceFile: 当前.logFile, cwd })
    return anchorChoices(计划, await readMessageIndex(当前.logFile))
  }
  /**
   * 换到一份日志（`/new` `/resume` `/fork` 三条路共用）：读出它的身份/标题/历史，换掉壳那四个会话值。
   *
   * `sessionId` 的来源一律是**日志里那条**——它才是这次会话的身份，而装配时新生成的 `t-<now>`
   * （`buildSession` 的老行为）与既有的日志对不上：`/status` 摆一个这样的 id 是**假读数**，比不显示更糟。
   * 只有「全新的空日志」才没有日志身份，那时才用 `回落`（`/new` 的新 id）。
   *
   * 标题同样以**日志投影**为准（`/rename` 写的就是它）：壳那份镜像可能还停在上一个会话的名字上。
   * `fork` 会连前缀里的 `session/renamed` 一起复制 ⇒ 分叉出来的会话**继承**源的名字（那是对日志的忠实读数）。
   */
  const 切到日志 = async (file: string, 回落: string) => {
    // 回放走 `tui/resume.ts` 的**只读**那条路（末行残行只报不修——它要交回原文，不改被看的那份日志）
    const 历史 = await readSession(file)
    当前.logFile = file
    当前.sessionId = 历史.sessionId ?? 回落
    当前.title = 历史.title
    当前.memorySession = { injected: new Set(), used: 0 } // 换了会话 = 换一份「注入过哪些记忆」的账
    外提示(摆标题(false)) // 刀20：换会话把终端标题也换过来（tab 上不该还挂着上一个会话的名字）
    // 模型/提供方**按新那份日志**重算（刀16/刀53）：`/resume` 到另一个会话时，那场对话用的是哪家哪个模型
    // 是它自己的事实（`session/model-changed`）。沿用手里这份会让状态栏显示上一个会话的选择。
    await 跟到日志的选择(历史)
    return {
      ok: true as const,
      info: infoOf(),
      model: 会话选择,
      entries: 历史.entries,
      省略: 历史.省略,
      tornTail: 历史.tornTail,
    }
  }

  /**
   * 把「这份日志最后用的那家 + 那个模型」跟到运行件上（`/resume` `/new` `/fork` `/rewind` 共用）。
   *
   * 日志里没有 `provider`（老日志，或这家内换过模型）⇒ 沿用当前提供方，只换模型；
   * 日志里连模型都没有（空会话）⇒ **什么都不动**（新会话沿用当前这套）。
   * 解析/配置出问题 ⇒ **如实说，但不阻断换会话**：换会话是主线，模型回落是次要事实
   * （与「列模型失败不是错误」同一条态度——面板该说清，而不是把用户卡在原地）。
   */
  const 跟到日志的选择 = async (历史: { model?: string; provider?: string }): Promise<void> => {
    if (历史.model === undefined) return
    const providerId = 历史.provider ?? 会话选择.providerId
    if (providerId === 会话选择.providerId && 历史.model === 会话选择.model) return
    if (providerId === '') {
      // 纯 env 配置（没有提供方 id）：只跟模型，连接不动
      s.llm = s.llm.withModel(历史.model)
      会话选择 = { ...会话选择, model: 历史.model }
      return
    }
    try {
      const env = await 按提供方解析({ providerId, model: 历史.model })
      const cfg = loadLlmConfig(env)
      const compact = sessionCompactBudget(cfg.contextWindowTokens, env, 压缩设置())
      const 名 = (await 提供方们()).find((p) => p.id === providerId)?.name ?? 会话选择.providerName
      应用选择(cfg, compact, { providerId, model: 历史.model }, 名)
    } catch (error) {
      process.stderr.write(`  ⚠ 这个会话上次用的是 ${历史.model}，但按当前配置解析不出来：${error instanceof Error ? error.message : String(error)}\n`)
    }
  }
  /**
   * 换会话（刀17b `/new` `/resume`、刀17c `/fork`）——**先备好新的，再换**：任何一步失败都原样退回，
   * 当前会话照旧能跑（换会话失败最不该付出的代价是「把手里这个也弄丢了」）。
   *
   * 三条路都只差「新文件怎么来」：`/new` 是新路径（还没落盘，回放自然是空的）、`/resume` 是用户挑的那份、
   * `/fork` 由 core 把当前日志的前缀复制成一份新日志（**源一个字不改**，想接着原来的路走就 `/resume` 回去）。
   */
  const 换会话 = async (目标: SwitchTarget) => {
    try {
      if (目标.kind === 'new') {
        const ts = Date.now()
        return await 切到日志(makeNewSessionLogFile(cwd, ts), `t-${ts}`)
      }
      if (目标.kind === 'fork') {
        const { file } = await forkCurrent({
          cwd,
          sourceFile: 当前.logFile,
          ...(目标.atSeq !== undefined ? { atSeq: 目标.atSeq } : {}),
        })
        return await 切到日志(file, '')
      }
      if (目标.kind === 'rewind') {
        // **先问只读的计划**（`planRevert` 永不抛），不能回就在动手之前把原因说清：
        // 「世界被改了一半」不该是用户错误的代价（core 的 `revertToMessage` 同一条不变量，这里只是更早说）
        const 计划 = await planRevert({ sourceFile: 当前.logFile, toSeq: 目标.toSeq, cwd })
        if (计划.status !== 'boundary') {
          const 邻 = 计划.nearestAnchor
          const 提示 = 邻 === undefined ? '' : `（最近的合法锚点：${邻.before ?? '前方无'} / ${邻.after ?? '后方无'}）`
          return { ok: false as const, error: `seq ${目标.toSeq} 不能当回退锚点：${计划.detail}${提示}` }
        }
        const { file, result } = await rewindCurrent({ cwd, sourceFile: 当前.logFile, toSeq: 目标.toSeq })
        const 载荷 = await 切到日志(file, '')
        return { ...载荷, extra: rewindExtra(result) }
      }
      return await 切到日志(目标.file, '')
    } catch (error) {
      return { ok: false as const, error: error instanceof Error ? error.message : String(error) }
    }
  }
  // 渲染模式（刀95）：**缺省内联**（普通屏，历史进 scrollback、内容自上而下），`--fullscreen` 走
  // 刀7 的 alt screen。两者不是观感差别：alt screen 会整体替换普通屏内容（退出才恢复），而内联
  // 模式不动用户的屏幕、却能看见启动前的那几行；代价是历史写出后不能再重画（屏内搜索/拖选只在
  // `fullscreen` 里成立，见 `inline.ts` 文件头）。非 TTY（CI/管道）下 ink 自动忽略 alt screen 选项。
  const 全屏 = parsed.flags.has('fullscreen')
  外提示(摆标题(false))
  /**
   * **mods**（`X-03`，spec/mods.md）：从 `<configHome>/plugins` 加载一次，把状态带的
   * `subscribe`/`getSnapshot` 交给 TUI。没有目录 / 没有 mod ⇒ 空快照（与改动前逐字一致）。
   *
   * 加载器在 **core**（mods 插件提供的 `ctx.mods` 服务），与桌面端进程内的 server 共用同一份实现；
   * 这里只在 TUI 启动时持有一个实例。它**永不抛**（坏目录按没有 mod，第一轮审查 P1-3）。
   */
  /**
   * **隔离开关**（spec/mods-isolation.md）：`DALUO_MODS_ISOLATE=1` 时执行搬到子进程，
   * TUI 只读镜像（press/run 走异步回执）。不设 = 进程内。
   */
  const 隔离管理器 = process.env.DALUO_MODS_ISOLATE === '1'
    ? createIsolatedModManager({ dir: join(userConfigDir(), 'plugins'), workspace: cwd })
    : undefined
  const modsService: ModsService = (() => {
    try {
      return applyMods(s.decision, 隔离管理器 === undefined
        ? {
            dir: join(userConfigDir(), 'plugins'),
            workspace: cwd,
            日志: (level, 文本) => { if (level !== 'log') process.stderr.write(`${文本}\n`) },
            // `$.turn.abort`（AC-34）：TUI 是单轮进程，任意 mod 回调都收得到当前轮
            收当前轮: (reason) => { interrupt.abort(reason) },
            // 热重载（AC-42）：改 plugins/ 下的文件，TUI 自己重载
            watch: true,
            // CC 渲染视口：用真实终端尺寸（spec/mods-cc.md AC-10）
            ccViewport: () => ({ columns: process.stdout.columns, rows: process.stdout.rows }),
          }
        : { dir: join(userConfigDir(), 'plugins'), workspace: cwd, manager: 隔离管理器 })
    } catch (e) {
      // `userConfigDir()` 自己抛（无 HOME 等）也要退化成「没有 mod」——mod 面不许拦 TUI 启动；
      // 但**不许静默**（对抗复核 P2）：真实配置错误要留一行，不能让人以为「本来就没装」。
      process.stderr.write(`mods 加载失败（按没有 mod 继续）：${e instanceof Error ? e.message : String(e)}\n`)
      return applyMods(s.decision, { dir: '', 日志: () => {} })
    }
  })()
  if (隔离管理器 !== undefined) await 隔离管理器.就绪
  const mods = modsService.manager
  /**
   * **生命周期钩子**（spec 决策 9）：TUI 进程里在会话起来后派发一次 `session.start`。
   * mod 的 handler 在沙箱内跑；失败只进诊断面，不影响 TUI 启动。
   */
  // **放到首帧之后**：handler 最多 5 秒/条，不能阻塞 TUI 画出来（spec 决策 9 的复核 P1）
  setTimeout(() => {
    try {
      void Promise.resolve(mods.钩子('session.start', { session: 当前.sessionId, cwd })).catch((e: unknown) => {
        process.stderr.write(`mods session.start 失败：${e instanceof Error ? e.message : String(e)}\n`)
      })
    } catch (e) {
      // 独立 macrotask 里没有调用栈接异常：这里必须兜住，否则 unhandled 会崩 TUI
      process.stderr.write(`mods session.start 失败：${e instanceof Error ? e.message : String(e)}\n`)
    }
  }, 0)
  // 可斜杠触发的技能（`spec/builtin-skills.md` §2）：工作区级装配，会话切换不影响这一份
  const 技能命令 = 技能命令们(await s.skills.list({ cwd }))
  const { unmount } = render(
    createTuiApp({
      mode: 全屏 ? 'fullscreen' : 'inline',
      技能命令,
      modBand: { subscribe: mods.订阅, getSnapshot: mods.快照 },
      modStatus: { subscribe: mods.订阅, getSnapshot: mods.状态行s },
      modToast: { subscribe: mods.订阅, getSnapshot: mods.提示s },
      modPane: {
        subscribe: mods.订阅,
        getSnapshot: mods.面板树s,
        press: (id, kind, key, value) => mods.事件(id, kind, key, value),
      },
      // `/mods`（AC-32）：命令面与执行面都在 manager，TUI 只做解析与回执
      modCommands: {
        list: mods.命令s,
        ids: () => mods.命令ids(),
        run: (id, name, args) => mods.运行命令(id, name, args),
      },
      // `/mods`（AC-33）：`$.prompt.fill/submit` 的一次性请求，壳按序消费
      modPrompt: {
        subscribe: mods.订阅,
        getSnapshot: mods.prompt请求s,
        take: (seq) => { void Promise.resolve(mods.取走prompt请求(seq)) },
      },
      meta: { model: 会话选择, plan: s.planMode, compact: s.compact, version: cliVersion() },
      // 起手要说出口的话（四条，判据都是「**你写的东西没生效**」）：
      // ① 设置**写错层级**（`spec/settings.md` 演进「顶层错位」）：写在顶层的 permission.rules
      //    文件在、规则一条不生效，症状（配了却被拒）离原因隔着整条策略链——比②更彻底，故排第一；
      // ② 项目级设置里被忽略的键（`spec/settings.md` 作用域缺口段前置②）——不静默；
      // ③ 被别的规则整个覆盖的权限规则（`P1-08`）——「你写的这条 allow 永远不会生效」，
      //    此前屏上任何地方都不说（用户以为写好了、实际还在被问）。只报**完全遮蔽**那条：
      //    部分遮蔽是「这个工具没全免问」，进面板看得到就行，不该每次启动都拦一句；
      // ④ 未识别的 `DALUO_*`（issue #45）——拼错名字/旧版本旋钮此前静默，TUI 不写 stderr 故走这里。
      bootNotices: [
        顶层错位提示(loadSettingsSync(settingsFile)),
        项目级忽略提示(s.projectSettings.被忽略),
        遮蔽提示(s.permissionShadows()),
        未识别旋钮提示(),
      ].filter((x): x is string => x !== undefined),
      // `/status` 的诚实答案（刀9）：会话 id / 事件日志落点 / 工作区——壳不自己推算，装配方给。
      // `home`（刀18）只为表头把长路径写成 `~/…`（`/status` 里仍是完整路径）。
      info: infoOf(),
      onInterrupt: () => interrupt.handleSigint(),
      onExit: exitApp,
      // 待回答那一层（刀58）：权限确认 / Guardian review / 模型提问共用这一条通道
      prompt: 提问,
      // 工作区文件索引（刀10 `@` 提及）：懒加载 + 进程内缓存（`file-index.ts`）。
      loadFiles: () => fileIndex(cwd),
      // git 事实（刀14 状态栏的分支段）：**复用 core 那一份**（`git/facts.ts` 是唯一的 git 事实来源，
      // 页面与提示词都用它）——壳不另起一条 `git rev-parse`。不是仓库 ⇒ `isRepo:false`，面板那段不出现。
      git: () => readGitFacts(cwd),
      loadModels,
      switchModel,
      renameSession: 改会话名, currentSessionId: () => 当前.sessionId,
      loadSessions,
      loadAnchors,
      switchSession: 换会话,
      runCompact: 压缩会话,
      theme: 主题判定.theme,
      loadUsage: 读用量, // 刀25 `/cost` `/context`：读日志派生（与 `daluo usage` 同一份）
      exportSession: 导出会话, // 刀26 `/export`：只读重放 + 写 Markdown（缺省落点 `.daluo/exports/`）
      copyToClipboard: 复制会话, // 刀76 `/copy`：同一份只读重放，选中一段写进系统剪贴板
      采纳教训, // 刀77 `/lessons` 回车：按签名重挖 + 写进规范文件的生成块
      loadTheme: 列主题,
      switchTheme: 换主题,
      // `/danger`（刀62）：确认走**同一块提问 UI**（`提问.confirm` 就是权限 ask 那条），
      // 开关直接接到会话装配给出的可变状态上（不写设置，退出即恢复 env 那份）。
      confirm: 提问.confirm,
      isDanger: s.isDanger,
      setDanger: s.setDanger,
      // `/allow-dir`（刀64）：可读根同样是会话装配那份可变状态（推一个进去，下一次 dispatch 即生效）
      readRoots: s.readRoots,
      // 刀71：带来源的清单 + 删一个（`/allow-dir rm <序号>`）
      readRootsWithSource: s.readRootsWithSource,
      allowReadRoot: s.allowReadRoot,
      removeReadRoot: s.removeReadRoot,
      // `/permissions`（刀69）：权限规则表与刀67 的会话账本（删/撤都在装配方那份状态上，壳只排版）
      permissionRules: s.permissionRules,
      permissionProofs: s.permissionProofs,
      permissionShadows: s.permissionShadows,
      removePermissionRule: s.removePermissionRule,
      sessionGrants: s.sessionGrants,
      initialVim: 起手键位, // vim 按键模式（刀24）
      switchVim: 换键位,
      run,
      runShell: 跑用户命令, // `!` 本机命令（刀21）
    }),
    // `exitOnCtrlC: false`（刀8）：ink 默认会**在自己内部吞掉** Ctrl+C 并直接 unmount，于是
    // `InterruptController` 永远收不到它 ⇒「回合中中断、空闲退出」是句空话（且 unmount 绕过 dispose：
    // LSP/MCP 子进程与 decision fiber 都不收尾）。关掉它，Ctrl+C 就作为普通按键进 useInput。
    { alternateScreen: 全屏, exitOnCtrlC: false },
  )
  const dispose = async (): Promise<void> => {
    // 刀20：退出时把外提示**交还**给终端（清标题 + 清进度）——否则 `daluo` 这个名字会留在
    // 用户的标签页上，跑挂过的那一格 ✗ 也一直挂着，而 daluo 已经不在了。
    外提示(清标题序列() + 进度序列('完成'))
    try { unmount() } catch { /* ignore */ }
    await s.assemblyClose()
    await s.decision.fiber.dispose()
    await s.telemetry?.shutdown()
  }
  disposeFn = dispose
  interrupt.attach() // Ctrl-C：回合中 → 中断；空闲 → dispose + 退出
  process.once('SIGTERM', () => void dispose().then(() => process.exit(0))) // SIGTERM 始终为终止（非交互中断）
}
