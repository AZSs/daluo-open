#!/usr/bin/env node
/**
 * daluo CLI 入口（spec/b1-cli.md + chat-continue.md）：命令分发 run/chat/ls。
 * bin 直跑 TS 源码——**Node 原生**（≥22.18 的 type stripping，源码保持可擦除语法）；
 * `npm link packages/cli` 后全局 `daluo` 命令可用。
 *
 * 注：Node 拒绝剥离 `node_modules` 下的 .ts，故**分发**用 `npm run build`（esbuild bundle
 * → dist/run.js，bin 指它）+ `npm run verify:install` 验证——见 spec/tech-stack.md。
 * 用法：daluo run "<prompt>"  /  daluo chat [--resume <log>]  /  daluo ls  /  daluo mcp  /  daluo acp
 */
import { existsSync } from 'node:fs'
import { autoExtractBoundary } from '@daluo/memory'
import { createTeamAssembly } from '@daluo/team'
import { AgentRunner, 技能事实Of } from '@daluo/core'
import { 改写技能行 } from '@daluo/core/internal'
import type { SessionEvent } from '@daluo/core'
// 事件行的编码器（`stream-json`）：`serializeEvent` 就是会话日志落盘那一个 ⇒ 流与日志逐字相同。
// 走 `internal` 而不是策展面：它不是 SDK 契约（与 `errors.ts` 引 `@daluo/core/internal` 同例）。
import { EventLog, applyMods, globalSettingsFile, interruptedCallsReport, maybeAutoTitle, projectWorkflowsFile, readWorkflowDefinitions, serializeEvent } from '@daluo/core/internal'
import { join } from 'node:path'
import { sessionsDirOf, sessionIndexFileOf, toolResultsDirOf, setupSession, createConfirmChannel, 设置错位出声 } from './cli-shared.ts'
import { loadCliAgentProfile } from './agent-profile.ts'
import { userConfigDir } from './user-config.ts'
import { permissionModeOf } from './permission-mode.ts'
import { 直跑失败节点 } from './workflow-exit.ts'
import { 收尾后台任务 } from './background-teardown.ts'
import { 未识别旋钮出声 } from './knob-notice.ts'
import { parseCliArgs, missingValueError, resolveResumeTarget, VALUE_OPTIONS } from './args.ts'
import { 用法 } from './help-text.ts'
import { buildErrorPayload, buildResultPayload, isStructuredFormat, ndjsonLine, parseOutputFormat, type OutputFormat } from './output.ts'
import { 时长预警行 } from './budget-notice.ts'
import { installStdoutGuard, installStdoutQuarantine } from './stdout-guard.ts'
import { DEBUG_PREFIX, debugLine, enableSlowProbe } from './debug-channel.ts'
import { backgroundRegistry, maybeAutoGc, 命令流, 自动召回开着 } from '@daluo/core/internal'
import { resolveResumeAcrossWorktrees } from './resume.ts'
import { InterruptController } from './interrupt.ts'
import { listSessions, printSessions } from './ls.ts'
import { CliUsageError, classifyCliError, exitCodeForStopReason } from './errors.ts'
import { EXIT } from './exit-codes.ts'
import { cliVersion } from './version.ts'

/**
 * 用法文本（`daluo --help` / 无参数 / 未知命令共用）。
 *
 * 为什么抽成函数：以前只有「报错时打一遍」这一条路，于是 `daluo --help` 落成未知命令 exit 42——
 * 显式求助被当成出错（`daluo --help | less` 直接断在 42）。同一份文本两处引用，不抄第二份。
 */

/**
 * 一次性只读命令的**有界收尾**（GitHub #114）：插件/渠道 SDK 可能留下 interval、socket 等活句柄，
 * 它们不该决定 `daluo tools` 这类命令的寿命。先手动触发一次 `beforeExit`（保留 #134 的延迟日志语义），
 * 再等 stdout/stderr 写回调落定，最后显式退出——不静默 truncate，也不会被第三方句柄吊住。
 */
function 一次性命令退出(code: number, 冲刷stdout: (cb: () => void) => void = (cb) => { process.stdout.write('', cb) }): void {
  process.exitCode = code
  try { process.emit('beforeExit', code) } catch { /* listener 自己炸不阻断退出 */ }
  // beforeExit 里可能再排 setTimeout/Promise：给一个有界 drain 窗口，仍不被插件长句柄吊住。
  setTimeout(() => {
    const 最终码 = typeof process.exitCode === 'number' ? process.exitCode : code
    let 待冲刷 = 2
    const 冲刷完 = (): void => {
      待冲刷 -= 1
      if (待冲刷 === 0) process.exit(最终码)
    }
    // `--json` 时 process.stdout.write 已被隔离包装；必须用安装隔离前捕获的原始写来探 flush。
    冲刷stdout(冲刷完)
    process.stderr.write('', 冲刷完)
  }, 50)
}

async function main() {
  const args = process.argv.slice(2)
  const command = args[0]
  /**
   * 构建戳自检（2026-11-25）：跑的是**构建产物**、且从 dist 能摸到仓 HEAD、且两者不一致 ⇒ stderr 提一句。
   * 旧 dist 静默跑过一次真事故（`daluo tools` exit 1，第一反应是「产品坏了」）。判不了就静默（全局安装没 .git）。
   */
  if (process.env.DALUO_NO_STAMP_CHECK !== '1' && process.argv[1] !== undefined) {
    const { buildStampWarning } = await import('./build-stamp.ts')
    const 提醒 = buildStampWarning({ entry: process.argv[1] })
    if (提醒 !== undefined) process.stderr.write(`${提醒}\n`)
  }
  /**
   * **裸命令 `daluo` = 进 TUI**（2026-11-25 用户口径：「预期通过 daluo 命令唤醒 tui」；对齐 claude / codex）。
   *
   * 两条边都在判据里：
   * - **交互式**（stdin 与 stdout 都是 TTY）⇒ 等价于 `daluo tui`（信任门 / 凭证引导照旧先走，
   *   因为它们在下面对 `tui` 分支之前——这里只是把「没给子命令」翻译成「进面板」）；
   * - **非交互**（管道 / CI）⇒ 保持用法错 42：没有终端就起不了面板，把「忘了给子命令」静默变成
   *   挂起等输入才是更糟的失败（`spec/b1-cli.md`）。
   */
  /**
   * 裸命令带 `--fullscreen`（刀95）：`daluo --fullscreen` 也进 TUI（全屏那一档）。
   * **只认这一个显式选项**——其他未知 `--x` 仍按「未知命令」报错；把拼错的命令静默变成 TUI
   * 会让 `daluo --help` 之外的输错全部挂起等输入，那是更糟的失败（下面那段同一条理由）。
   */
  const 裸命令全屏 = args.length === 1 && args[0] === '--fullscreen'
  const 裸命令进TUI = (args.length === 0 || 裸命令全屏) && process.stdin.isTTY === true && process.stdout.isTTY === true

  // `--version` / `-V`（spec/b1-cli.md §3 演进）：报版本号后退出。
  // 放在凭证引导之前——与 ls/usage/doctor 同族：**只读、无参数、不碰配置**，
  // 装完就能验「装的是哪个版本」（此前只认子命令，`daluo --version` 报未知命令 exit 42）。
  // 版本号的单一来源是 `version.ts`（mcp serverInfo / TUI 落款共用），这里不另读 package.json。
  if ((command === '--version' || command === '-V') && args.length === 1) {
    console.log(`daluo ${cliVersion()}`)
    return
  }

  // `--help` / `-h`：**显式求助**不是错误——打到 stdout、exit 0（与「未知命令打 stderr + 42」分开）。
  // 不做这件事时 `daluo --help` 是「未知命令 --help」exit 42，`daluo --help | less` 会直接断。
  if ((command === '--help' || command === '-h') && args.length === 1) {
    console.log(用法())
    return
  }

  // 不需要 LLM 凭证的命令——先放行，不触发首次引导
  if (command === 'ls') {
    // `--archived` 显式取回视图（spec/session-lifecycle.md 决策 4）：缺省排除归档会话
    const { flags } = parseCliArgs(args)
    await printSessions(
      listSessions(sessionsDirOf(process.cwd()), {
        // 派生索引（`G3-45`）：不然「列个目录」要对**每份**日志全量 fold（成本与历史总量成正比）
        indexFile: sessionIndexFileOf(process.cwd()),
        ...(flags.has('archived') ? { includeArchived: true } : {}),
      }),
    )
    return
  }
  // `daluo usage`：会话 token 用量表（spec/session-event.md 演进节）——**只读，不需要 LLM 凭证**，
  // 故与 ls/config/mcp 一样放在凭据引导之前。
  if (command === 'usage') {
    const { usageForDir, usageForLog, printUsage, pricingFromSettings } = await import('./usage.ts')
    const target = args[1]
    // 成本（spec/pricing.md，G8-30 第 2+3 段）：定价表来自用户设置；**没配整块不出现**；
    // 配置坏 ⇒ 降级成「不显示成本」并出声（宁可不显示，也不显示算错的成本）。
    let pricing
    try {
      pricing = pricingFromSettings(globalSettingsFile(undefined, { create: false }))
    } catch (error) {
      process.stderr.write(`daluo usage: 定价表不可用（已跳过成本）：${error instanceof Error ? error.message : String(error)}\n`)
    }
    await printUsage(
      target
        ? usageForLog(resolveResumeTarget(target, process.cwd()), undefined, pricing).then((r) => [r])
        : usageForDir(sessionsDirOf(process.cwd()), pricing),
    )
    return
  }
  // `daluo log`（spec/session-log-inspect.md，G3-10）与 `daluo doctor`（spec/doctor.md，G8-07+G8-08）：
  // **本地只读、不需要 LLM 凭证**，故与 ls/usage 同组放在目录信任 / 凭证引导之前——诊断命令最该被用到的
  // 场合恰恰是「还没配好凭证」。log 走反向扫描（开销与「要看多少条」成正比、与日志多大无关；usage 才要全量账）。
  // `daluo tools`（spec/tool-registry.md 演进节，G2-26）：把**真实装配面**的工具目录导出来
  // （本地只读、不需要凭证；与 ports/log/doctor 同档放在凭证引导之前）。
  if (command === 'tools') {
    const 要JSON = args.includes('--json')
    // `--json` 是**整段文档**：不能沿用逐行 guard（多行 pretty JSON 会被当成噪声）。
    // 隔离期间所有 stdout 写（插件/SDK 日志，哪怕长得像 JSON）都进 stderr；JSON 先在内存收集，
    // 命令结束后再一次性写回真 stdout ⇒ stdout 恰好一个 JSON 文档（#134）。
    const 原始stdout写 = process.stdout.write
    const 隔离 = 要JSON ? installStdoutQuarantine({ stdout: process.stdout, stderr: process.stderr }) : undefined
    const lines: string[] = []
    let code = 0
    let 完成 = false
    try {
      const { runToolsCommand } = await import('./tools.ts')
      code = await runToolsCommand(args, {
        out: (line) => {
          if (要JSON) lines.push(line)
          else process.stdout.write(`${line}\n`)
        },
        err: (line) => process.stderr.write(`${line}\n`),
      }, { cwd: process.cwd() })
      完成 = true
    } finally {
      // 失败要还原 stdout（让顶层错误路径照旧）；成功**故意不还原**：
      // SDK/插件可能有延迟日志，JSON 写完后也不能再回到 stdout（#134 复审）。
      if (!完成) 隔离?.uninstall()
    }
    // 用安装隔离前捕获的原始 write 独占写文档；此后 stdout 仍被隔离到进程结束。
    if (要JSON && lines.length > 0) 原始stdout写.call(process.stdout, `${lines.join('\n')}\n`)
    一次性命令退出(code, 要JSON
      ? (cb) => { 原始stdout写.call(process.stdout, '', 'utf8', cb) }
      : (cb) => { process.stdout.write('', cb) })
    return
  }
  // `daluo ports`（spec/ports.md，G2-45）：本地只读、不需要凭证 —— 与 log/doctor 同档。
  // 模型也能通过 bash 直接调它（「我刚起的服务在哪个端口」是一条命令，不是去啃可能被截断的输出）。
  if (command === 'ports') {
    const { runPortsCommand } = await import('./ports.ts')
    const code = await runPortsCommand(args, {
      out: (line) => process.stdout.write(`${line}\n`),
      err: (line) => process.stderr.write(`${line}\n`),
    }, { cwd: process.cwd(), json: args.includes('--json'), setBaseline: args.includes('--set-baseline') })
    if (code !== 0) process.exit(code)
    return
  }
  if (command === 'log' || command === 'doctor') {
    const out = (line: string) => process.stdout.write(`${line}\n`)
    const err = (line: string) => process.stderr.write(`${line}\n`)
    const code =
      command === 'log'
        ? await (await import('./log.ts')).runLogCommand(args, { out, err, cwd: process.cwd(), outBytes: (b) => process.stdout.write(b) })
        : await (await import('./doctor.ts')).runDoctorCommand(args, { out, err, cwd: process.cwd() })
    if (code !== 0) process.exit(code)
    return
  }
  // `daluo auth`：授权账本的**聚合总览 + 写入口**（S-01，spec/authorization.md）——本地状态、无需凭证
  if (command === 'auth') {
    const { runAuthCommand } = await import('./auth.ts')
    const r = await runAuthCommand({ args: args.slice(1), cwd: process.cwd() })
    if (r.out !== '') process.stdout.write(r.out)
    if (r.exitCode !== 0) process.exit(r.exitCode)
    return
  }
  // `daluo memory`：记忆授权的**兼容入口**（spec/a4-memory.md 演进 + S-01 起走通用账本）
  // ——本地状态管理、不需要 LLM 凭证，故与 ls/usage/config 同组放在引导之前。
  if (command === 'memory') {
    // `daluo memory maintain`（P0-6）：记忆维护（合并 + 留存 GC）——与授权视图同一入口分流
    if (args[1] === 'maintain') {
      const { runMemoryMaintainCommand } = await import('./memory-maintain.ts')
      const r = await runMemoryMaintainCommand({ args: args.slice(2), cwd: process.cwd() })
      if (r.out !== '') process.stdout.write(r.out)
      if (r.exitCode !== 0) process.exit(r.exitCode)
      return
    }
    const { runMemoryGrantCommand } = await import('./memory-grants.ts')
    const r = await runMemoryGrantCommand({ args: args.slice(1), cwd: process.cwd() })
    if (r.out !== '') process.stdout.write(r.out)
    if (r.exitCode !== 0) process.exit(r.exitCode)
    return
  }
  // `daluo policy`：权限预检（G6-16）——**本地判定，不需要 LLM 凭证**，与 ls/usage/config 同组。
  if (command === 'policy') {
    const { runPolicyCheckCommand } = await import('./policy-check.ts')
    const r = await runPolicyCheckCommand({ args: args.slice(1), cwd: process.cwd(), env: process.env })
    process.stdout.write(r.out)
    if (r.exitCode !== 0) process.exit(r.exitCode)
    return
  }
  if (command === 'config') {
    const { runConfigCommand } = await import('./onboarding.ts')
    await runConfigCommand({ processEnv: process.env })
    return
  }
  // `daluo workspace`：工作区注册表（spec/workspace.md）——**本地状态管理，不需要 LLM 凭证**，
  // 故与 ls/usage/config/mcp 同组放在引导之前。
  if (command === 'workspace') {
    const { workspaceMain } = await import('./workspace.ts')
    await workspaceMain(args.slice(1))
    return
  }
  // `daluo session`：会话生命周期 rename/fork/archive（spec/session-lifecycle.md）——同 workspace，
  // **本地状态管理，不需要 LLM 凭证**，放在引导之前。
  // `daluo queue`：输入队列（spec/input-queue.md）——本地状态管理，同样不需要 LLM 凭证
  if (command === 'queue') {
    const { queueMain } = await import('./queue.ts')
    await queueMain(args.slice(1))
    return
  }
  if (command === 'session') {
    const { sessionMain } = await import('./session.ts')
    await sessionMain(args.slice(1))
    return
  }
  // `daluo rewind`：文件时间线（列快照 / 回退到某个快照）——spec/workspace-rewind.md。
  // **不需要 LLM 凭证**（本地状态管理），与 session/workspace 同档，故在凭证引导之前。
  if (command === 'rewind') {
    const { rewindMain } = await import('./rewind.ts')
    await rewindMain(args.slice(1))
    return
  }
  // `daluo worktree`：并行隔离的工作树（建/列/重置/删）——spec/workspace-worktree.md（G3-26）。
  // **不需要 LLM 凭证**（本地状态管理），与 session/rewind 同档，故在凭证引导之前。
  if (command === 'worktree') {
    const { worktreeMain } = await import('./worktree.ts')
    await worktreeMain(args.slice(1))
    return
  }
  // `daluo gc`：项目状态目录的回收（G8-32，spec/session-gc.md）。**本地状态命令、不需要 LLM 凭证**
  // ——与 session/rewind/worktree 同档，故在凭证引导之前；**缺省只看不动**（会删东西的命令，先给计划）。
  if (command === 'gc') {
    const { runGcCommand } = await import('./gc.ts')
    const code = await runGcCommand(args.slice(1), {
      out: (line) => process.stdout.write(`${line}\n`),
      err: (line) => process.stderr.write(`${line}\n`),
      cwd: process.cwd(),
    })
    if (code !== 0) process.exit(code)
    return
  }

  // `daluo persona`：人格预设管理（list / install <文件|URL> / update / remove / use / clear / show）——
  // spec/system-prompt.md 人格节 + spec/settings.md `agent.personaFile`。**本地状态管理、
  // 不需要 LLM 凭证**，与 session/gc 同档，故在凭证引导之前。`install <https URL>` 是人格远程分发：
  // 来源记录进 `<id>.source.json`，`update` 按来源重装。
  if (command === 'persona') {
    const { runPersonaCommand } = await import('./persona.ts')
    const code = await runPersonaCommand(args.slice(1), {
      cwd: process.cwd(),
      out: (line) => process.stdout.write(`${line}\n`),
      err: (line) => process.stderr.write(`${line}\n`),
    })
    if (code !== 0) process.exit(code)
    return
  }

  // `daluo mcp`：把工具面作为 MCP server 暴露（能力差距审计 B2）。**不需要 LLM 凭证**
  // （工具服务，不是 agent 会话）——故同样放在 LLM 引导之前。
  if (command === 'mcp') {
    const { runMcpCommand } = await import('./mcp.ts')
    await runMcpCommand({
      cwd: process.cwd(),
      env: process.env,
      ...(args.includes('--all-tools') ? { allTools: true } : {}),
    })
    return
  }

  // 目录信任（spec/onboarding.md 批次3）：先确认「这个目录的东西能读进来」，再谈配置。
  // 项目级 skills / 记忆会自动进入模型上下文——陌生仓库需先确认（对齐上游 trust dialog）。
  {
    const { ensureTrust } = await import('./trust.ts')
    const trust = await ensureTrust({
      cwd: process.cwd(),
      processEnv: process.env,
      isTTY: Boolean(process.stdin.isTTY) && Boolean(process.stderr.isTTY),
      assumeTrust: args.includes('--trust'),
    })
    if (!trust.ok) process.exit(0) // 用户拒绝 → 干净退出（对齐上游 trust 的拒绝语义）
  }

  // 首次运行引导（spec：首次体验批次2）：三键不全 + 交互式 → 问一次，写用户配置。
  // 已配好的用户（env / 用户配置 / .env）完全跳过——对齐 sirius 的 env 自动点亮。
  // 放在 chat/tui/run 之前：这三者都要 LLM 凭证，缺了直接 fail-loud 对首次用户太陡。
  {
    const { ensureCredentials } = await import('./onboarding.ts')
    await ensureCredentials({
      cwd: process.cwd(),
      processEnv: process.env,
      isTTY: Boolean(process.stdin.isTTY) && Boolean(process.stderr.isTTY),
    })
  }

  if (command === 'chat') {
    const { chatMain } = await import('./chat.ts')
    await chatMain(args.slice(1))
    return
  }

  /**
   * `daluo web`：起本机 HTTP 载体（spec/web-transport.md）——要 LLM 凭证（跑 agent 会话），
   * 故放在凭证引导之后；host 钉死 loopback（`resolveServeHost` 只接受 loopback 值）。
   *
   * **`serve` 是保留的旧名（别名）**：语义上「web」说的是用户要的东西（网页界面），而「serve」说的是
   * 实现形态（长驻载体）。改主名是为了**读起来对口**；但 `daluo serve` 已经在 spec / 文档 / 脚本里
   * 出现上百次，直接删掉旧名等于给所有既有用法制造一次静默失败——所以两个都认，只在用法里主推 `web`。
   */
  if (command === 'web' || command === 'serve') {
    const { runServeCommand } = await import('./serve.ts')
    // `--cwd <目录>` = **显式**指定工作区根（只有它才会覆盖设置里「上次选的项目」）；
    // shell 的 cwd 仍传下去，但只用于就地取 `.env`/凭证。位置参数是**端口**（`daluo serve 8080`）。
    const cwdIdx = args.indexOf('--cwd')
    const workspaceRoot = cwdIdx >= 0 ? args[cwdIdx + 1] : undefined
    if (cwdIdx >= 0 && (workspaceRoot === undefined || workspaceRoot.startsWith('--'))) {
      throw new CliUsageError('`daluo web --cwd` 后面要给一个目录（`daluo serve` 是旧名，行为一样）')
    }
    await runServeCommand({
      cwd: process.cwd(),
      ...(workspaceRoot === undefined ? {} : { workspaceRoot }),
      env: process.env,
      argPort: args[1] === '--cwd' || args[1] === workspaceRoot ? undefined : args[1],
      // 启动行跟着用户敲的名字（敲 web 就别说 serve）
      命令名: command === 'serve' ? 'serve' : 'web',
    })
    return
  }

  // `daluo acp`：把大罗作为 ACP agent（JSON-RPC over stdio）暴露给编辑器（spec/acp.md，P1-74 第一刀）。
  if (command === 'acp') {
    const { runAcpCommand } = await import('./acp.ts')
    await runAcpCommand({ cwd: process.cwd(), env: process.env })
    return
  }

  if (command === 'tui' || 裸命令进TUI) {
    const { tuiChat } = await import('./tui/tui.ts')
    // 裸命令没有任何 tui 参数可递（`args` 为空）；显式 `tui` 才转发它后面的参数。
    await tuiChat(command === 'tui' ? args.slice(1) : 裸命令全屏 ? args : [])
    return
  }

  // run：显式解析（G5/G6）——此前 `args[1]` 假设位置参数必在第二位，加选项后失效。
  // `--output-format` 是 run 自己的带值选项（G9-02）：增量注册给同一个解析器（不抄第二套）。
  // `--workflow <流程名>` 同路注册（spec/workflow.md 演进「流程注册表」的 CLI 入口）。
  const parsed = parseCliArgs(args, { valueOptions: [...VALUE_OPTIONS, 'output-format', 'workflow'] })
  const workflowName = parsed.options.get('workflow')
  const prompt = parsed.positional[0]
  if (command !== 'run' || (!prompt && workflowName === undefined)) {
    console.error(用法())
    // 冲突解决：persona 分支的内联用法文本已合并进 用法() 函数（daluo persona 行 + run/chat 的 --persona）
    // 帮助已经打在 stderr；再抛一句**短**说明，让顶层 catch 统一走 usage 档
    // （`spec/cli-structured-output.md` §6：结构化档下所有失败都要有一行可判别错误）。
    throw new CliUsageError(
      command === undefined
        ? '缺少命令（交互式终端里直接运行 `daluo` 会进 TUI；这里不是终端，请给子命令；用法见上方）'
        : command !== 'run'
          ? `未知命令 ${command}（用法见上方）`
          : '缺少 prompt（或用 --workflow <流程名> 直跑注册流程；用法见上方）',
    )
  }
  // `--workflow` 与 prompt **互斥**：直跑不经过模型，没有谁能读那句 prompt —— 同给即报错
  // （既不去猜「用哪个」，也不静默丢掉其中一个）。
  if (command === 'run' && workflowName !== undefined && prompt !== undefined) {
    throw new CliUsageError('--workflow 与 prompt 互斥：直跑注册流程不经过模型（要带 prompt 就别加 --workflow）')
  }

  // 结构化输出档（G9-02，spec/cli-structured-output.md §1/§4）：先 fail loud —— 缺值与非法值都走
  // **输入错误 42**（与 `--resume` 缺值同档）。不许静默退化成 `text`：脚本会静默拿到人读文本，
  // 那是本仓最忌讳的一类失败（非法值必须报错，不许悄悄退回缺省）。
  const formatMissing = missingValueError(parsed, 'output-format')
  if (formatMissing !== undefined) throw new CliUsageError(formatMissing)
  let outputFormat: OutputFormat
  try {
    outputFormat = parseOutputFormat(parsed.options.get('output-format'))
  } catch (error) {
    throw new CliUsageError(error instanceof Error ? error.message : String(error))
  }
  const structured = isStructuredFormat(outputFormat) // 非 text ⇒ stdout 只承载结构化数据
  // 调试通道（G8-09，spec/b1-cli.md 演进节）：**缺省关**；开了就把事件流里的诊断逐行写 stderr。
  const debug = parsed.flags.has('debug')
  // `--debug` 顺手打开**慢操作探针**（G8-31）：卡住时能说出「卡在谁身上」，而不只是「停顿了」。
  if (debug) enableSlowProbe()
  // stdout 卫生守卫（G9-06，spec/cli-stdout-guard.md）：结构化档把 stdout 包起来——非 JSON 行改道
  // stderr 并打 `[stdout-guard]`，让「stdout 只有 JSON」从**约定**变成**性质**。它兜的是**不是自家
  // 代码写的行**（依赖库 / 插件 / 将来的遗漏点）：自家那两处写入本来就是 JSON，逐字透传 ⇒
  // `cli-structured-output.md` §3 的「流 ≡ 日志」不受影响。`text` 档**不装**（人读输出照旧留在 stdout）。
  const stdoutGuard = structured ? installStdoutGuard({ stdout: process.stdout, stderr: process.stderr }) : undefined

  // 续跑（G5）：--resume 裸文件名补 .daluo/sessions 前缀；未给则开新会话
  // 带值选项缺值 → fail loud exit 42（spec/b1-cli.md flag 语义）：此前降级成 flag 后无人校验，
  // `daluo run "问" --resume` 会静默开新会话——丢了 resume 意图（对齐 chat「--resume 文件不存在 → fail loud」的精神）。
  // 必须放在 setupSession 之前：否则会话已装配，「静默开新会话」事实上已发生。
  const resumeMissing = missingValueError(parsed, 'resume')
  if (resumeMissing !== undefined) throw new CliUsageError(resumeMissing)
  // 人格入口（`--persona <file>`，spec/system-prompt.md 决策 9）：缺值 fail loud；
  // 文件读取与「设置里的默认人格」在 setupSession 里解析（那里同时管记忆归属签名，入口不各读一遍）。
  // 放在 setupSession 之前：缺值不许等到「会话已建好」才报。
  const personaMissing = missingValueError(parsed, 'persona')
  if (personaMissing !== undefined) throw new CliUsageError(personaMissing)
  const agentMissing = missingValueError(parsed, 'agent')
  if (agentMissing !== undefined || parsed.repeated.has('agent')) {
    throw new CliUsageError(agentMissing ?? '--agent 只能给一次')
  }
  // `--workflow` 缺值 fail loud（与 --persona 同档），且**在 setupSession 之前**先核对名字已注册：
  // 名字写错不该等到「会话已建好、日志已开」才报（`spec/workflow.md` 演进「流程注册表」）。
  const workflowMissing = missingValueError(parsed, 'workflow')
  if (workflowMissing !== undefined) throw new CliUsageError(workflowMissing)
  if (workflowName !== undefined) {
    const 注册表 = await readWorkflowDefinitions(projectWorkflowsFile(process.cwd(), { create: false }))
    if (!注册表.has(workflowName)) {
      throw new CliUsageError(
        `流程 '${workflowName}' 未注册（先让 agent 用 workflow 工具的 action:define 注册；action:list 可查看已有流程）`,
      )
    }
  }
  const personaFile = parsed.options.get('persona')
  const agentName = parsed.options.get('agent')
  const agent = agentName === undefined ? undefined : loadCliAgentProfile(agentName, { cwd: process.cwd(), env: process.env })
  const resumeRaw = parsed.options.get('resume')
  // 跨 worktree / 跨项目寻址（G3-20）：本地优先，别处找到就**直接续**或给 cd 指路（提示走 stderr）。
  const resolved = resumeRaw ? await resolveResumeAcrossWorktrees(resumeRaw, process.cwd()) : undefined
  if (resolved?.note !== undefined) process.stderr.write(`${resolved.note}\n`)
  const resumeLog = resolved?.file
  if (resumeLog && !existsSync(resumeLog)) {
    throw new Error(`daluo run: --resume 文件不存在：${resumeLog}`)
  }

  // 设置写错层级（顶层 vs `values`）先说一句：headless 宿主抓 stderr，别让「配了却被拒」无从排查
  // （`spec/settings.md` 演进「顶层错位」2026-10-23）。
  设置错位出声((line) => process.stderr.write(`${line}\n`))
  // 未识别的 `DALUO_*` 环境变量也先说一句（issue #45）：写错名字/旧版本旋钮此前一律静默，
  // 评测里「我明明设了」会变成查不出的悬案。headless 宿主抓 stderr ⇒ 这一行就够。
  未识别旋钮出声((line) => process.stderr.write(`${line}\n`))
  // 会话装配（G4 收口）：policy + guardian + escalation + 工具 + 确认通道一处装配，三入口共用
  const s = await setupSession({
    cwd: process.cwd(),
    sessionId: `s-${Date.now()}`,
    // 确认通道：有 tty 才可用（CI/管道 → undefined，保持 fail-safe deny 语义）
    confirm: createConfirmChannel({ isTTY: Boolean(process.stdin.isTTY) }),
    ...(personaFile !== undefined ? { personaFile } : {}),
    ...(agent !== undefined ? { agent } : {}),
    permissionMode: permissionModeOf(parsed.missingValues.has('permission-mode') ? '' : parsed.options.get('permission-mode')),
  })
  const { llm, decision, assembly, memory, sessionId } = s
  /**
   * **headless 也装 mods/CC 桥**（opt-in `DALUO_RUN_MODS=1`）：`run` 原本只有 TUI/桌面/chat 有 mod 面；
   * 无头跑插件工作流（如官方 code-modernization）时需要 session.start/turn 钩子与命令面。
   */
  const 模组 = process.env.DALUO_RUN_MODS === '1'
    ? applyMods(decision, { dir: join(userConfigDir(), 'plugins'), workspace: process.cwd(), ccFacts: { sessionId, cwd: process.cwd() } })
    : undefined
  // 续跑：用既有日志（runner restore 后自动沿用历史 sessionId）；新会话用装配时生成的路径
  const logFile = resumeLog ?? s.logFile
  const streaming = parsed.flags.has('stream') // G6：run 可选流式（默认只打最终 reply）
  /**
   * **命令输出边跑边推**（`G2-44`，spec/command-stream.md）：`--stream` 档把命令的增量写到
   * **stderr**（stdout 要留给 reply 与结构化数据）——跑一条几分钟的命令时，人读档不必盯着空白等。
   * 不订阅时（缺省档）一切照旧：命令照跑，只是不往外刷过程。
   */
  const 退订命令流 = streaming
    ? 命令流().订阅((帧) => { if (帧.kind === '命令输出') process.stderr.write(帧.文本) })
    : undefined

  const runner = new AgentRunner()
  // 中断（G1）：单发场景——Ctrl-C 中断当前回合（优雅收尾落日志），随后退出。
  // 单发没有「回提示符」概念，故中断与退出等价；用同一控制器保证语义与 chat 一致。
  const interrupt = new InterruptController({
    // 退出动作（Ctrl-C 两次 / 空闲时一次）同样先收掉进程内后台任务：`process.exit` 会跳过 `finally`，
    // 不收它们就只是把「吊住进程」换成「留成孤儿」（issue #48 的同一条纪律，见 spec/bash-background.md 决策 8）。
    exit: () => {
      收尾后台任务()
      process.exit(0)
    },
    onInterrupt: () => console.error('\n[已中断，正在收尾…]'),
  })
  const detach = interrupt.attach()
  const signal = interrupt.beginTurn()
  // 本轮耗时（spec §2）：**进程内**墙钟（不是 provider 侧延迟）——结构化档的 `duration_ms` 用它。
  const startedAt = Date.now()
  let 本轮ok = false
  try {
    if (模组 !== undefined) {
      try { await Promise.resolve(模组.manager.钩子('session.start', { session: logFile, cwd: process.cwd() })) } catch { /* 诊断面失败不拦 run */ }
      try { await Promise.resolve(模组.manager.钩子('turn.start', { session: logFile, cwd: process.cwd() })) } catch { /* 同上 */ }
      try { await Promise.resolve(模组.manager.钩子('prompt.submit', { session: logFile, cwd: process.cwd(), text: prompt ?? '' })) } catch { /* 同上 */ }
    }
    /**
     * **技能斜杠行**（`spec/builtin-skills.md` §2）：`daluo run -p '/code-review --fix'` 与 chat/TUI/Web
     * 同一套语义——改写成「使用 code-review 技能…」，否则模型只收到一个字面量 `/code-review`。
     */
    // 执行器判定带会话事实（sessionId 分桶 + plan 档）
    s.skillRunContext.sessionId = sessionId
    s.skillRunContext.mode = s.planMode === 'always' ? 'plan' : 'normal'
    let 本轮提示 = prompt ?? ''
    if (本轮提示.startsWith('/')) {
      const 候选 = await s.skills.list({ cwd: process.cwd() })
      本轮提示 = 改写技能行(本轮提示, 候选)
    }
    // enableSubagent：daluo run 是主会话，可派子代理（spec/a3-subagent.md）
    const result = await runner.run({
      // 直跑（`--workflow`）没有模型能读的 prompt：传空串（runner 据此跳过 `message/user`），
      // 入口已保证它与 prompt 互斥 —— 这里不做「空 prompt 也照发一次请求」的静默降级。
      prompt: 本轮提示,
      sessionId, logFile, llm, decision, tools: s.tools, // 内置 + 插件（spec/plugin-tools.md）
      ...(s.agentToolAllowlist !== undefined ? { toolAllowlist: s.agentToolAllowlist } : {}),
      ...(s.agentSkillAllowlist !== undefined ? { skillAllowlist: s.agentSkillAllowlist } : {}),
      ...(s.agentSubagentRoles !== undefined ? { subagentRoles: s.agentSubagentRoles } : {}),
      ...(s.agentPrompt !== undefined ? { extraSystem: s.agentPrompt } : {}),
      requireGoalCompletion: s.goalMode, // 目标模式（缺省关，DALUO_GOAL=1 开）
      skills: s.skills, // 技能注册表（spec/skill.md）
      // 技能运行时（spec/builtin-skills.md）：`allowed-tools` 的授权是 **run 级**——开跑前清空，
      // 上一次 run 里加载的技能不会给这一次留下放行规则。
      skillRuntime: (() => {
        s.skillGrants.clear()
        return { grants: s.skillGrants, // `run` 入口的工具面含子代理（除非调用方显式收窄工具白名单），这里按可用处理
        facts: 技能事实Of(process.cwd(), true),
        exec: s.skillExec, }
      })(),
      budget: s.budget, // 运行预算（spec/budget.md）：主会话缺省 maxTurns 200，DALUO_SESSION_MAX_TURNS 可覆盖
      ...(s.pricing !== undefined ? { pricing: s.pricing } : {}), // 成本预算要用的定价表（spec/pricing.md，G7-31）
      verifyBudget: s.verifyBudget,
      smallEditLines: s.smallEditLines, // 小改动豁免（2026-11-27）：单文件小改 + 跑过验证 ⇒ 不另起验证者 // 验证者预算（A2b-6）：缺省 60 轮/10 分，DALUO_VERIFY_MAX_* 可放宽
      // 计划模式档（spec/plan-mode.md 演进节）：`--plan` = 只出计划（无条件进 + exit 即收尾）；
      // `--no-plan` = 本次不进；否则用 env 缺省（DALUO_PLAN_MODE，缺省 auto）。
      // 直跑（`--workflow`）恒为 `off`：没有模型回合可收敛（计划模式管的是模型的探索相位）。
      planMode: workflowName !== undefined
        ? 'off'
        : parsed.flags.has('plan') ? 'always' : parsed.flags.has('no-plan') ? 'off' : s.planMode,
      ...(parsed.flags.has('plan') ? { planOnly: true } : {}),
      compact: s.compact, // 长会话压缩预算（spec/compaction.md 演进节）：此前 run 完全没有，跑大项目只能撞溢出恢复
      // 结果未知未确认时**默认拒绝推进**（`P0-2`）：把「可能已部分执行」的重试交给人
      ...(parsed.flags.has('resolve-unknown') ? { resolveUnknownOutcome: true } : {}),
      signal, // 主会话可中断（G1）
      // 权限 ask 确认通道（G4——此前 run 完全没有）。**`dontAsk` 下不递**：那一档承诺「不弹」，
      // 而插件可以在 `tools/pre-execute` 直接返回 ask（不经 policy）——不递通道 ⇒ 它按 fail-closed 拒，
      // 这才是结构保证（光改 policy 是「主要路径不弹」，不是「不会弹」）。
      ...(s.confirm && !s.permissionModeAutoDeny ? { askUser: s.confirm } : {}),
      // 流式（G6）：--stream 时增量实时打印；工具进度行两者都显示（G2）。
      // 结构化档下这条增量是「人读渲染」⇒ 改走 stderr，别污染 stdout 的结构化数据（spec §4）。
      ...(streaming
        ? {
            stream: true,
            onModelDelta: (d) => {
              if (d.kind === 'text') (structured ? process.stderr : process.stdout).write(d.text)
            },
          }
        : {}), // 思维链不刷 stdout（CLI 是行输出，混排会脏）
      // 结构化事件流（G9-02 / spec §3）：只流「本次进程新写入」的事件（restore 重放不触发），
      // 逐字 = 日志文件那一行 —— 用存储层同一个序列化器（`serializeEvent`，含每行 `$sha256`），
      // 别自己 `JSON.stringify`（第二套编码器迟早与日志漂开）。
      // `--debug`（G8-09）复用**同一条事件流**，但走 **stderr**：只出模型 / 计数 / 指纹（不出正文），
      // 与 `stream-json` 可叠加（那条仍只写 stdout）——两档互不污染。
      ...((outputFormat === 'stream-json' || debug) ? { onEvent: (e: SessionEvent) => {
        if (outputFormat === 'stream-json') process.stdout.write(serializeEvent(e))
        if (debug) { const line = debugLine(e); if (line !== undefined) process.stderr.write(`${DEBUG_PREFIX}${line}\n`) }
      } } : {}),
      onToolCall: (e) => console.error(`  ⚙ ${e.toolName}${e.summary ? ` ${e.summary}` : ''}`),
      onToolResult: (e) => { if (!e.ok) console.error(`  ⚠ ${e.toolName} 失败`) },
      // 崩溃残行容忍告知（G3）：不静默丢，用户知道尾部被跳过
      onTruncated: (info) => console.error(`  ⚠ 会话日志末行损坏（第 ${info.line} 行），已忽略该残行继续`),
      // 「比代码新」的条目被跳过也告知（G3-19）：不静默丢，用户知道链路里少了一段（spec/session-lifecycle.md 演进）
      onIgnored: (info) => console.error(`  ⚠ 会话日志含本版本不认识的事件（${info.type}，第 ${info.line} 行）——已跳过（它来自更新的版本）`),
      // 上一回合没跑完的调用（G3-16）：把它摆到用户面前，才能选重跑 / 改参数 / 忽略（此前只有模型看得见）
      onInterruptedTurn: (info) => console.error(interruptedCallsReport(info.calls)),
      // 时长预算预警（spec/budget-duration-observability.md）：到 80% 在回合边界报一次——到点不会中途打断工具，先让人知道
      onBudgetWarning: (warning) => console.error(时长预警行(warning)),
      enableSubagent: true,
      enableWorkflow: true, // 声明式 DAG 编排（spec/workflow.md），同 subagent 主会话开启
      // S13 断点续跑：读本会话最后一条 workflow/end，已完成 node 不重跑
      ...(parsed.flags.has('resume-workflow') ? { resumeWorkflow: true } : {}),
      // 直跑注册流程（spec/workflow.md 演进「流程注册表」）：不进 scheduler，node 内仍是真子会话。
      ...(workflowName === undefined ? {} : { runWorkflow: workflowName }),
      teamAssembly: createTeamAssembly(), // Agent Teams 对等协作（spec/agent-team.md）——主会话是隐式 Lead（第 7 刀：引擎在 @daluo/team）
      toolResultsDir: toolResultsDirOf(process.cwd()), // 工具结果溢出产物根（spec/result-budget.md）
      invariants: s.invariants, // 请求不变式检查（缺省关，DALUO_INVARIANTS=1 开）
      cacheBreakpoints: s.cacheBreakpoints, // 显式缓存断点（缺省关，DALUO_LLM_CACHE_BREAKPOINTS=1 开）
      // 项目规范（AGENTS.md / CLAUDE.md）：会话建立时已读好，进静态 system（spec/system-prompt.md 决策 6）
      ...(s.projectDocs ? { projectDocs: s.projectDocs } : {}),
      projectDocsDisabled: s.projectDocsDisabled, // 与根规范同开同关（子目录懒注入）
      ...(s.persona !== undefined ? { coreSystem: s.persona.text, personaId: s.persona.id } : {}), // 人格核心 + 记忆归属（--persona 或设置默认人格）
      // 自动相关记忆注入（动态 context，项目 scope）。开关见 `自动召回开着`：`--no-auto-recall` / `DALUO_AUTO_RECALL=0`
      ...(自动召回开着(process.env, { 命令行关: parsed.flags.has('no-auto-recall') }) ? { autoRecall: { store: memory.projects, limit: 5, ...(memory.authorization ? { authorization: memory.authorization } : {}) } } : {}),
      autoExtract: autoExtractBoundary({ store: memory.projects, ...(memory.authorization ? { authorization: memory.authorization } : {}) }), // 引擎边界段（@daluo/memory，第 5 刀）：内核保「何时」、引擎管「怎么做」
      env: { cwd: process.cwd() }, // date 由 runner 自动锚定会话起点
    })
    本轮ok = true

    // 技能授权是 run 级：跑完就撤（异常路径由进程退出兜底，下一次 run 开跑前还会再清一次）。
    s.skillGrants.clear()
    const durationMs = Date.now() - startedAt
    if (structured) {
      // 收尾时仍在跑的后台任务数（issue #48）：宿主据此知道这次停止有没有留下尾巴。
      // **>0 才外化**（同 budget_ms 的口径：没有就不出现，不写 0、不编造）——0 没有信息量。
      const 后台在跑 = backgroundRegistry().runningCount()
      // 结构化档（spec §1/§4）：stdout 恰好一行 `result`（`stream-json` 的事件行已在 onEvent 里
      // 实时写出）。人读信息——**包括 `日志:` 那一行**——一律改走 stderr，stdout 只留机器可解析的。
      process.stdout.write(
        ndjsonLine(
          buildResultPayload({
            sessionId: result.sessionId,
            logFile: result.logFile,
            reply: result.reply,
            durationMs,
            ...(result.stopReason !== undefined ? { stopReason: result.stopReason } : {}),
            ...(result.turns !== undefined ? { turns: result.turns } : {}),
            ...(result.usage !== undefined ? { usage: result.usage } : {}),
            // 水位 + 窗口（GitHub issue #2）：`usage` 是累加、这两个是此刻读数——宿主此前只能自己猜。
            // 窗口取**本次会话装配的那一份**（`compact.contextWindowTokens`），与压缩判定同源，
            // 不在这里另算一遍（否则「宿主算的剩余」和「运行时压不压」会是两个数）。
            ...(result.contextTokens !== undefined ? { contextTokens: result.contextTokens } : {}),
            contextWindow: s.compact.contextWindowTokens,
            // 时长上限（issue #47）：宿主据 `duration_ms - budget_ms` 算超出量，不必猜我们设了多少
            ...(result.budgetMs !== undefined ? { budgetMs: result.budgetMs } : {}),
            // 停止时回报事实（spec/budget-duration-observability.md）：实际墙钟与「回合边界判据超了多少」直接给出，宿主不必自己算
            ...(result.elapsedMs !== undefined ? { elapsedMs: result.elapsedMs } : {}),
            ...(result.budgetOverrunMs !== undefined ? { budgetOverrunMs: result.budgetOverrunMs } : {}),
            // 整段墙钟（含 queued 回合）：`durationMs` 是这次进程调用的、`elapsedMs` 只是最后一个预算周期
            ...(result.runElapsedMs !== undefined ? { runElapsedMs: result.runElapsedMs } : {}),
            // 收尾时在跑的后台任务数（issue #48）：宿主据此知道这次停止有没有留下尾巴
            ...(后台在跑 > 0 ? { backgroundTasksPending: 后台在跑 } : {}),
          }),
        ),
      )
      console.error(`日志: ${result.logFile}`)
    } else {
      // `text` 档（缺省）：**逐字保持现状**（既有脚本/测试依赖它——spec §1 有意不动）。
      console.log(`\n${result.reply}\n`)
      console.log(`日志: ${result.logFile}`)
    }
    // 收尾退出码（对齐 claudecode headless：**终态不是成功 ⇒ 非 0**）。此前只打 reply 就返回，
    // 于是「预算截断 / 目标未确认 / 循环熔断 / 计划未收敛」这些**没干完**的收尾一律 exit 0——
    // CI 分不出「干完了」与「被截断了」。口径取源与那张穷尽表见 errors.ts 的 STOP_REASON_EXIT_CODES。
    const code = exitCodeForStopReason(result.stopReason)
    if (code !== 0) {
      console.error(`daluo: 本次 run 未完成（${result.stopReason}）——退出码 ${code}；原因已附在上面回复里`)
      process.exitCode = code
    }
    // 直跑注册流程的**编排结果**退出码（spec/workflow.md 演进「流程注册表」）：node 失败是编排的
    // **结果**而非异常（工具照常返回汇总），脚本却要靠退出码分支 ⇒ 从**日志真相**机械判：
    // 读最后一条 `workflow/end` 的 results，有 failed 即非 0。不解析回复正文（正文是给人/模型看的）。
    if (workflowName !== undefined && code === 0) {
      const 失败节点 = 直跑失败节点((await EventLog.restore(result.logFile)).snapshot())
      if (失败节点.length > 0) {
        console.error(
          `daluo: 流程 '${workflowName}' 有 ${失败节点.length} 个 node 未完成（${失败节点.join('、')}）——退出码 ${EXIT.error}`,
        )
        process.exitCode = EXIT.error
      }
    }
    // 自动标题（`G3-41`）：**会话跑完之后**（用户已拿到回复），且只在「还没落过任何标题事件」时做一次。
    // 缺省关（多一次 LLM 调用）；失败只 debug、**绝不影响本次运行的退出码**。产物走 **stderr**（stdout 卫生）。
    if (s.autoTitle) {
      const autoLog = await EventLog.restore(result.logFile)
      const r = await maybeAutoTitle({
        log: autoLog,
        llm,
        enabled: true,
        debug: (line) => process.stderr.write(`${DEBUG_PREFIX}${line}\n`),
      })
      if (r.title !== undefined) {
        console.error(`标题：${r.title}（下一次 \`daluo ls\` 会看到；要改：daluo session rename <文件> <名字>）`)
      }
    }
  } finally {
    // 技能授权是 run 级：异常/中断路径同样要撤（成功路径已撤，这里幂等）
    s.skillGrants.clear()
    // **收尾终止进程内后台任务**（GitHub issue #48，`spec/bash-background.md` 决策 8）。
    // 后台任务是进程内运行态（进程死即灭、不跨进程续跑），没有理由让任意一条后台命令的 timeout
    // 决定本进程的寿命——否则平台看到的墙钟 ≫ `duration_ms`，外部硬超时的 SIGKILL 还会跳过收尾
    // （补丁导出 / 会话日志），把「停得下来」的收益作废。等价于逐个 `task_stop`（同一段 `stop()`）。
    if (模组 !== undefined) {
      try { await Promise.resolve(模组.manager.钩子('turn.complete', { session: logFile, cwd: process.cwd(), ok: 本轮ok })) } catch { /* 诊断面失败不拦收尾 */ }
      try { 模组.dispose() } catch { /* 已关 */ }
    }
    收尾后台任务()
    stdoutGuard?.uninstall() // 还原 stdout.write（并把它压着的半行 flush 到 stderr，不静默吞）
    退订命令流?.()
    interrupt.endTurn()
    detach()
    await assembly.close() // LSP + MCP 外部资源
    await decision.fiber.dispose()
    // 自动清扫（`G8-32`，`spec/session-gc.md`）：**只在非交互路径的收尾**跑 —— 用户已经拿到结果、
    // 进程要退了；24h 节流、只清够旧的**原子写残骸 + 派生索引**（**不扫孤儿**：那要读全部日志）。
    // `maybeAutoGc` 自身**绝不抛**（尽力而为的后台动作），故这里不需要 try。
    await maybeAutoGc(process.cwd())
  }
}

/**
 * 从 argv 里认出 `--output-format`（**顶层 catch 专用**）。
 *
 * 为什么要重扫一遍：`main()` 里那份 `parsed` 是局部变量，而错误可能抛在它建好之前
 * （甚至抛在参数解析本身里）。这里只做一件最小的事——找档位、不解其它参数、**永不抛**：
 * **非法值也算「要结构化」**：用户写了 `--output-format bogus`，本意显然是要机读输出——
 * 若在这里当作 `text`，最需要机器可判别的那一类错（脚本把档位名拼错）恰好拿不到错误行。
 * 未给 ⇒ `text`（缺省档，人读）⇒ 不吐结构化行。
 * 取值规则与 `main` 一致：`--output-format=X` 或 `--output-format X`，**后者胜**（命令行覆盖语义）。
 */
function structuredFromArgv(argv: readonly string[]): boolean {
  let raw: string | undefined
  // 「flag 没出现」与「flag 出现但没给值」是两回事——都把 raw 留成 undefined，于是
  // `parseOutputFormat(undefined)` 回落到缺省 text，缺值那条 usage 错就只印 stderr（实测漏）。
  let 见过 = false
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]!
    if (a === '--output-format') {
      见过 = true
      raw = argv[i + 1]
    } else if (a.startsWith('--output-format=')) {
      见过 = true
      raw = a.slice('--output-format='.length)
    }
  }
  if (!见过) return false
  // 缺值：他既然敲了这个 flag，要的就是机读；缺什么由 usage 那一行说出来
  if (raw === undefined) return true
  try {
    return isStructuredFormat(parseOutputFormat(raw))
  } catch {
    return true // 非法值：意图是机读，档位名本身写错了（由 usage 档的 error 行说出来）
  }
}

main().catch((error) => {
  // 错误分类（spec/b1-cli.md）：可操作 hint + 稳定退出码。
  // message 缺省用 error.message；config 类由分类器给出人话（zod 的原始 JSON 对用户无意义）。
  const classified = classifyCliError(error)
  const detail = classified.message ?? (error instanceof Error ? error.message : String(error))
  // 结构化档（GitHub issue #3）：**先**给一行机器可判别的错误，再走人话。
  // 为什么必须在这儿：分类器早就把 8 类算出来了，此前只在 stderr 印成一句话 ⇒ 宿主（把 daluo 当
  // 子进程）只能对 stderr 做正则，退出码上 auth/rate-limit/timeout/network 又全是 1（分不开）。
  // 这一行**代替** `result` 出现（run 没跑到底，没有 reply/subtype 可给）。
  if (structuredFromArgv(process.argv.slice(2))) {
    process.stdout.write(ndjsonLine(buildErrorPayload({ code: classified.kind, retryable: classified.retryable, detail })))
  }
  console.error(`daluo: ${detail}`)
  if (classified.hint) console.error(`提示：${classified.hint}`)
  process.exit(classified.exitCode)
})
