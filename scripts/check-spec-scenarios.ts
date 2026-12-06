/**
 * **spec 验收场景闸**（`D-01`）：必需带上「用户故事 + 编号验收场景」的 spec，必须真的带上，
 * 且**每条验收场景都能追到一条测试**。
 *
 * 要解决什么：本仓的 spec 已经写得很细（决策、边界、判据），但「判据」是一段散文——它有 12 条还是 8 条、
 * 编号连续吗、**有几条真的被测试钉住了**，全靠人读。`check:spec-symbols` 只管「点名的符号存在」，
 * `check:completeness` 只管「注释里没有未完成的标记」，没有一道闸看「验收场景 ↔ 测试」这条链。
 *
 * 判据（三道，逐条可机检）：
 * 1. **用户故事**：`## 用户故事` 下至少有 1 条 `- 作为 …，我要 …，以便 …`；
 * 2. **编号连续**：`## 验收场景` 下的场景 id 必须是 `AC-1`、`AC-2`…**从 1 连续**、不重复；
 * 3. **可追踪**：每条 `AC-n` 必须在 `packages/*​/test/**` 里被**字面量**引用到（测试标题里写 `[AC-n]`）。
 *
 * 为什么是「列表驱动」而不是「所有 spec 都查」：267 份 spec 里有大量历史/调研/上游对照文档，
 * 一刀切只会逼人写形式化的空场景。所以受检面是**显式清单**（`必需场景的spec`）——新写的设计 spec
 * 自己加进来，老 spec 不追认。
 *
 * 为什么第 3 条要字面量：`AC-3` 出现在测试标题里，人和闸都能一眼对上；写进注释里就等于没有。
 *
 * 用法：`node scripts/check-spec-scenarios.ts [--root=<仓根>]`
 * 退出码：`0` 通过 / `1` 有违规 / `2` 闸自己失效（自检没红、或受检面低于下限）。
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'

/**
 * 必须带「用户故事 + 验收场景」的 spec，**以及它自己的测试文件**。
 *
 * 为什么要绑测试文件（第一轮独立审查 P1）：AC 的引用搜索如果扫全仓测试，另一份 spec 的测试也能
 * 满足它——「引用」就成了自污染的假绿。绑到「这份 spec 的测试」之后，引用才真的指向它自己的验收。
 */
export const 必需场景的spec: readonly { spec: string; 测试: readonly string[] }[] = [
  {
    spec: 'spec/project-docs.md',
    测试: [
      'packages/core/test/agent/project-docs.test.ts',
      'packages/core/test/agent/project-docs-levels.test.ts',
      'packages/core/test/agent/project-docs-conditional.test.ts',
      'packages/core/test/agent/nested-docs.test.ts',
      'packages/cli/test/project-docs-assembly.test.ts',
      'packages/cli/test/doctor.test.ts',
    ],
  },
  { spec: 'spec/budget-duration-observability.md', 测试: ['packages/core/test/budget-duration.test.ts', 'packages/core/test/budget-run-scope.test.ts', 'packages/server/test/budget-observability.test.ts', 'packages/cli/test/budget-notice.test.ts'] },
  { spec: 'spec/web-readiness.md', 测试: ['packages/server/test/readiness.test.ts'] },
  { spec: 'spec/web-transport-public-deploy.md', 测试: ['packages/server/test/public-deploy.test.ts', 'packages/cli/test/serve.test.ts', 'packages/server/test/workspace-switch.test.ts'] },
  { spec: 'spec/web-concurrency.md', 测试: ['packages/server/test/concurrency-gate.test.ts'] },
  {
    spec: 'spec/web-transport-api-plane.md',
    测试: ['packages/server/test/api-plane.test.ts', 'packages/cli/test/serve.test.ts', 'packages/cli/test/serve-public-e2e.test.ts'],
  },
  {
    spec: 'spec/mcp-ws.md',
    测试: [
      'packages/core/test/mcp/ws.test.ts',
      'packages/core/test/mcp/env.test.ts',
      'packages/core/test/plugin-agents-mcp.test.ts',
    ],
  },
  {
    spec: 'spec/mcp-sse.md',
    测试: [
      'packages/core/test/mcp/sse.test.ts',
      'packages/core/test/mcp/env.test.ts',
      'packages/core/test/plugin-agents-mcp.test.ts',
    ],
  },
  {
    spec: 'spec/cli-agent.md',
    测试: [
      'packages/cli/test/cli-agent-e2e.test.ts',
      'packages/cli/test/session-setup.test.ts',
      'packages/core/test/agent/profile.test.ts',
      'packages/server/test/chat-agent-profile.test.ts',
    ],
  },
  {
    spec: 'spec/plugins-agents-mcp.md',
    测试: [
      'packages/core/test/plugin-agents-mcp.test.ts',
      'packages/cli/test/plugin-mcp.test.ts',
      'packages/server/test/plugin-agents-mcp.test.ts',
      'packages/server/test/chat-agent-profile.test.ts',
    ],
  },
  { spec: 'spec/mods-cc.md', 测试: ['packages/core/test/mods-cc.test.ts', 'packages/core/test/mods-cc-manager.test.ts', 'packages/cli/test/tui-mods-command.test.ts', 'packages/cli/test/chat-mods-command.test.ts', 'packages/core/test/mods-command-md.test.ts', 'packages/core/test/skill-plugin.test.ts', 'packages/cli/test/plugin-skills.test.ts', 'packages/server/test/skill-plugin.test.ts'] },
  {
    spec: 'spec/mods-isolation.md',
    测试: [
      'packages/core/test/mods-isolated.test.ts',
      'packages/server/test/mods-isolated.test.ts',
      'packages/cli/test/chat-mods-command.test.ts',
      'packages/cli/test/tui-mods-command.test.ts',
    ],
  },
  { spec: 'spec/channel.md', 测试: ['packages/channel/test/channel.test.ts', 'packages/plugin-popo-channel/test/channel-adapter.test.ts'] },
  {
    spec: 'spec/remote-client.md',
    测试: [
      'packages/web/test/dropPaths.test.ts',
      'packages/web/test/desktopBridge.test.ts',
      'packages/web/test/remoteWindow.test.ts',
      'packages/desktop/test/window-slot.test.ts',
      'packages/desktop/test/remote-mode.test.ts',
      'packages/desktop/test/projects.test.ts',
      'packages/desktop/test/remote-host.test.ts',
    ],
  },
  { spec: 'spec/repl-tool.md', 测试: ['packages/core/test/agent/repl-tool.test.ts', 'packages/core/test/agent/repl-wiring.test.ts'] },
  { spec: 'spec/onboarding.md', 测试: ['packages/cli/test/onboarding-input.test.ts', 'packages/cli/test/onboarding.test.ts'] },
  /**
   * `spec/tui.md` 是巨型**历史**文档（几十个演进节），顶层没有 `## 用户故事`/`## 验收场景`。
   * 强行加两个顶层节会打乱它的叙事顺序，所以它用 `###` 级小节（`### 用户故事` / `### 验收场景` 在
   * `U-02` 那一节里）——闸因此接受 **`##` 或 `###`** 两种级别。
   */
  { spec: 'spec/tui.md', 测试: ['packages/cli/test/tui-selection.test.ts', 'packages/cli/test/tui-copy.test.ts', 'packages/cli/test/tui-inline.test.ts', 'packages/cli/test/tui-inline-e2e.test.ts'] },
  {
    spec: 'spec/tui-render-layer.md',
    测试: ['packages/cli/test/tui-render-layer.test.ts', 'packages/cli/test/tui-selection.test.ts'],
  },
  {
    spec: 'spec/adversarial-review.md',
    测试: ['packages/core/test/scripts/adversarial-log.test.ts'],
  },
  {
    spec: 'spec/tool-parity.md',
    测试: ['packages/core/test/scripts/bench-tools.test.ts'],
  },
  {
    spec: 'spec/popo-channel.md',
    测试: [
      'packages/plugin-popo-channel/test/instance-lock.test.ts',
      'packages/plugin-popo-channel/test/status.test.ts',
      'packages/plugin-popo-channel/test/plugin.test.ts',
    ],
  },
  {
    spec: 'spec/mods.md',
    // 判据分三层：内核（沙箱/树/加载/ModManager）、TUI 渲染面、桌面端 server 装配
    //（2026-11-30 加载器下沉 core 后拆开；只绑 CLI 会让 AC-1/2/3/5 变成「没有测试引用」）。
    测试: [
      'packages/core/test/mods.test.ts',
      'packages/core/test/mods-packages.test.ts',
      'packages/core/test/mods-multifile.test.ts',
      'packages/core/test/mods-hot-reload.test.ts',
      'packages/core/test/agent/mods-tool-call.test.ts',
      'packages/cli/test/mods.test.ts',
      'packages/cli/test/chat-mods-command.test.ts',
      'packages/cli/test/mod-pane.test.ts',
      'packages/server/test/mods.test.ts',
      'packages/server/test/mods-routes.test.ts',
      'packages/server/test/chat-mods.test.ts',
      'packages/web/test/modBand.test.ts',
      'packages/web/test/modCommands.test.ts',
      'packages/desktop/test/smoke-mods-wiring.test.ts',
    ],
  },
  {
    spec: 'spec/subtask.md',
    测试: ['packages/cli/test/subtask.test.ts'],
  },
  {
    spec: 'spec/llm-protocols.md',
    测试: [
      'packages/core/test/llm/protocol-anthropic.test.ts',
      'packages/cli/test/user-config.test.ts',
      'packages/core/test/llm/loopback-keyless.test.ts',
      'packages/cli/test/doctor.test.ts',
    ],
  },
  {
    spec: 'spec/tool-result-data.md',
    测试: [
      'packages/core/test/agent/tool-result-data.test.ts',
      'packages/cli/test/tui-tool-data.test.ts',
      'packages/core/test/session/thread.test.ts',
      'packages/core/test/agent/tool-data-summary.test.ts',
      'packages/web/test/toolDigest.test.ts',
    ],
  },
  {
    spec: 'spec/observability.md',
    测试: [
      'packages/core/test/telemetry/otlp.test.ts',
      'packages/core/test/llm/telemetry.test.ts',
      'packages/server/test/telemetry.test.ts',
      'packages/cli/test/tui-telemetry.test.ts',
    ],
  },
  {
    spec: 'spec/web-desktop-shell.md',
    测试: [
      'packages/desktop/test/carrier.test.ts',
      'packages/desktop/test/lifecycle.test.ts',
      'packages/desktop/test/host.test.ts',
      'packages/desktop/test/paths.test.ts',
      'packages/desktop/test/picker.test.ts',
      'packages/desktop/test/window-state.test.ts',
      'packages/desktop/test/menu.test.ts',
      'packages/desktop/test/close-guard.test.ts',
      'packages/desktop/test/attention.test.ts',
      'packages/desktop/test/close-policy.test.ts',
      'packages/desktop/test/projects.test.ts',
      'packages/desktop/test/file-ops.test.ts',
      'packages/web/test/dropPaths.test.ts',
      'packages/web/test/deliverables.test.ts',
      'packages/web/test/deliverablesRow.test.ts',
      'packages/core/test/session/read-positions.test.ts',
      'packages/server/test/read-position.test.ts',
      'packages/core/test/session/reminders.test.ts',
      'packages/server/test/reminders.test.ts',
      'packages/server/test/multi-host.test.ts',
      'packages/desktop/test/window-slot.test.ts',
      'packages/desktop/test/remote-host.test.ts',
      'packages/desktop/test/remotes.test.ts',
      'packages/desktop/test/partitions.test.ts',
      'packages/desktop/test/remote-selfcheck.test.ts',
      'packages/desktop/test/packaging.test.ts',
      'packages/desktop/test/win-pack.test.ts',
      'packages/desktop/test/tray.test.ts',
      'packages/web/test/toolSummary.test.ts',
      'packages/web/test/toolSummaryRow.test.ts',
      'packages/web/test/systemNudge.test.ts',
      'packages/web/test/topBarHandlers.test.ts',
      'packages/web/test/toolState.test.ts',
      'packages/web/test/emptySessionSend.test.ts',
      'packages/web/test/progressLine.test.ts',
      'packages/web/test/threadHistory.test.ts',
      'packages/web/test/themeTokens.test.ts',
      'packages/web/test/environmentCard.test.ts',
      'packages/web/test/toolFold.test.ts',
      'packages/web/test/toolStateRow.test.ts',
      'packages/server/test/sessions-create.test.ts',
      'packages/server/test/tool-activity.test.ts',
      'packages/server/test/run-aborted.test.ts',
      'packages/server/test/git-commit.test.ts',
      'packages/web/test/commitPanel.test.ts',
      'packages/core/test/session/run-aborted.test.ts',
      'packages/core/test/agent/run-phase.test.ts',
      'packages/web/test/dock.test.ts',
      'packages/web/test/commitProposal.test.ts',
      'packages/desktop/test/menu.test.ts',
      'packages/core/test/agent/background-notice.test.ts',
      'packages/web/test/reminderBanner.test.ts',
      'packages/web/test/reminderBannerRow.test.ts',
      'packages/core/test/scripts/desktop-wiring.test.ts',
      'packages/core/test/scripts/desktop-parity.test.ts',
      'packages/core/test/scripts/test-cleanup.test.ts',
      'packages/core/test/support/cleanup.test.ts',
      'packages/web/test/desktopBridge.test.ts',
      'packages/web/test/desktopBridge.test.ts',
    ],
  },
  {
    spec: 'spec/remote-execution.md',
    测试: ['packages/core/test/scripts/remote-execution-decision.test.ts'],
  },
  {
    spec: 'spec/tool-groups.md',
    测试: ['packages/core/test/agent/tool-groups.test.ts'],
  },
  {
    spec: 'spec/doc-retrieval.md',
    测试: ['packages/core/test/docs/doc-index.test.ts', 'packages/core/test/agent/tools/docs-search.test.ts'],
  },
  {
    spec: 'spec/im-channels.md',
    测试: [
      'packages/core/test/scripts/im-channels-decision.test.ts',
      'packages/plugin-feishu-channel/test/plugin.test.ts',
      'packages/plugin-feishu-channel/test/sender.test.ts',
      'packages/plugin-feishu-channel/test/bridge.test.ts',
    ],
  },
  {
    spec: 'spec/verify.md',
    // 端类型判定（纯函数）+ 两个内置技能的正文与调用面。
    测试: [
      'packages/core/test/skill/verify-surface.test.ts',
      'packages/core/test/skill/verify-skill.test.ts',
      'packages/core/test/agent/web-verify.test.ts',
      'packages/core/test/agent/desktop-verify.test.ts',
    ],
  },
  {
    spec: 'spec/code-review.md',
    // 四处判据：工具校验（core）／正文与钩子（core）／TUI 文本行（cli）／Web 卡片（web）。
    测试: [
      'packages/core/test/agent/report-findings.test.ts',
      'packages/core/test/skill/code-review-skill.test.ts',
      'packages/cli/test/tui-findings.test.ts',
      'packages/web/test/findingsCard.test.ts',
    ],
  },
  {
    spec: 'spec/skill-hooks.md',
    // 判据集中在「参数分支 / 平台事实 / 来源隔离 / 占位替换」四处；一个文件足够，绑多文件反而稀释引用。
    测试: ['packages/core/test/skill/skill-hooks.test.ts'],
  },
  {
    spec: 'spec/builtin-skills.md',
    // 本 spec 自己那五处判据（来源、调用面、授权、插值、端云一致），每处绑自己的测试文件——
    // 绑成一个大文件会让「某个 AC 没有任何断言」也能被兄弟用例的引用蒙过去。
    // 钩子 / 结构化输出属 `spec/skill-hooks.md` / `spec/code-review.md`，**不登记在这**（否则闸会去等
    // 别的 spec 的测试文件，出现「清单里写了它但文件不存在」的假红）。
    测试: [
      'packages/core/test/skill/builtin-skills.test.ts',
      'packages/core/test/skill/skill-allowed-tools.test.ts',
      'packages/core/test/skill/skill-interpolation.test.ts',
      'packages/core/test/skill/skill-slash.test.ts',
      'packages/cli/test/skill-slash.test.ts',
      'packages/cli/test/tui-skill-slash.test.ts',
      'packages/server/test/skill-routes.test.ts',
      'packages/server/test/chat-skill-slash.test.ts',
      'packages/cli/test/acp-skill-slash.test.ts',
      'packages/web/test/slashMenuMerge.test.ts',
      'packages/cli/test/builtin-skills.test.ts',
      'packages/server/test/builtin-skills.test.ts',
    ],
  },
]

/** 受检面下限：清单不能塌陷成空（空集上的真命题）。 */
export const MIN_SPECS = 1

/** 用户故事的最少条数。 */
export const MIN_STORIES = 1

/**
 * **验收场景必须写成「假设/当/则」**（`D-02`，2026-11-27，参考 wave-agent 的 spec 体例）。
 *
 * **为什么**：一行式 AC 会把**前提省掉**。本仓实测的严重缺陷绝大多数生活在特定前提下 ——
 * 「文件是 GBK」「文件是 CRLF」「那一行恰好等于上限」「孙进程忽略 SIGTERM」「钩子放在 `core.hooksPath`」。
 * 写成 GWT 时，那个前提**必须写出来**，于是「想不到这个形态」在写 spec 的那一刻就暴露。
 *
 * 例：`- AC-1：假设目标文件是 GBK，当我用 write 原样写回，则磁盘字节不变或明确拒绝`。
 */
export const 前提词 = /假设|当/u
/** 「则」是结论的锚点：没有它就不是「可观测结果」，只是叙述。 */
export const 结论词 = /则/u

/** 验收场景的最少条数（少于两条就不叫「场景」了）。 */
export const MIN_ACCEPTANCE = 2

interface 违规 {
  file: string
  line: number
  why: string
}

/** 标题级别：`##` 或 `###` 都认（历史文档里的验收场景常嵌在某个演进节下面）。 */
const 用户故事标题 = /^#{2,3}\s*用户故事\s*$/mu
const 验收场景标题 = /^#{2,3}\s*验收场景\s*$/mu
/** 故事行：容忍 markdown 粗体（`作为**谁**，我要**什么**，以便**为什么**`）——格式不该绑死写作习惯。 */
const 故事行 = /^-\s*作为\s*\**\s*.+?[,，]\s*\**\s*我要\s*\**\s*.+?[,，]\s*\**\s*以便\s*\**\s*\S/u
/** 场景行：允许 `-`/`*`/`+` 与 `1.` 有序列表、允许 id 外面裹粗体（`- **AC-3**：…`）。 */
const 场景行 = /^(?:[-*+]|\d+\.)\s*\**\s*(AC-\d+)\s*\**\s*[:：]\s*(\S.*)$/u
/** 任何看起来像 AC 编号的 token（用来抓「写了 AC-3 但格式不达标」——那种行**不许静默跳过**）。 */
const 像AC = /\bAC-\d+\b/u

/** 扫一份 spec：故事与场景都在**各自那一节的正文里**（标题到下一个 `## ` 之间）。 */
export function 扫一份spec(文本: string): {
  故事: string[]
  场景: { id: string; 行: number; 文本: string }[]
  缺故事节: boolean
  缺场景节: boolean
  /** 「看起来是 AC 但格式不达标」的行（**不许静默跳过**：否则 AC-3 既不必连续、也不必被引用）。 */
  格式不符: { 行: number; 内容: string }[]
} {
  const 行s = 文本.split('\n')
  const 故事: string[] = []
  const 场景: { id: string; 行: number; 文本: string }[] = []
  const 格式不符: { 行: number; 内容: string }[] = []
  let 节: '无' | '故事' | '场景' = '无'
  /** **代码围栏里的一切不算**（示例代码里的 `- AC-1：` 不该被当成真场景）。 */
  let 围栏 = false
  for (let i = 0; i < 行s.length; i += 1) {
    const 行 = 行s[i]!
    if (/^\s*```/u.test(行)) { 围栏 = !围栏; continue }
    if (围栏) continue
    if (/^#{2,3}\s/u.test(行)) {
      if (/^#{2,3}\s*用户故事\s*$/u.test(行)) 节 = '故事'
      else if (/^#{2,3}\s*验收场景\s*$/u.test(行)) 节 = '场景'
      else 节 = '无'
      continue
    }
    if (节 === '故事' && 故事行.test(行)) 故事.push(行)
    if (节 === '场景') {
      const m = 场景行.exec(行)
      if (m !== null) 场景.push({ id: m[1]!, 行: i + 1, 文本: 行 })
      else if (像AC.test(行) && 行.trim() !== '') 格式不符.push({ 行: i + 1, 内容: 行 })
    }
  }
  return { 故事, 场景, 格式不符, 缺故事节: !用户故事标题.test(文本), 缺场景节: !验收场景标题.test(文本) }
}

/**
 * 只留**测试标题行**（`it(` / `test(` / `describe(` 开头的语句行）。
 *
 * 为什么不能对全文做子串搜索（第一轮独立审查 P1）：`// 见 [AC-3]` 这样的注释会让「没有任何断言」的
 * AC 也过关——而模板里写的是「写在注释里等于没有」。限定到标题行，口径才与模板一致。
 */
export function 标题行s(测试文本: string): string[] {
  return 测试文本.split('\n').filter((行) => {
    // 先剥行注释：`// it('[AC-20] ...')` 不是测试标题（否则注释掉的用例仍算「被引用」）
    const 代码 = 行.replace(/\/\/.*$/u, '').trim()
    return /^(?:it|test|describe)(?:\.\w+)?\s*\(/u.test(代码)
  })
}

/** 仓里所有测试文件的内容（一次读齐；只扫 `packages/<pkg>/test/`）。 */
export function 收集测试文本(根: string): string {
  const 包s = join(根, 'packages')
  const 片段: string[] = []
  if (!existsSync(包s)) return ''
  for (const 包 of readdirSync(包s)) {
    const 测试根 = join(包s, 包, 'test')
    if (!existsSync(测试根) || !statSync(测试根).isDirectory()) continue
    走(测试根)
  }
  function 走(目录: string): void {
    for (const 项 of readdirSync(目录, { withFileTypes: true })) {
      const p = join(目录, 项.name)
      if (项.isDirectory()) 走(p)
      else if (/\.(?:test\.)?tsx?$/u.test(项.name)) 片段.push(readFileSync(p, 'utf8'))
    }
  }
  return 片段.join('\n')
}

/** 主判定（纯函数：判据直接喂它）。 */
export function 检查spec(input: {
  file: string
  文本: string
  测试文本: string
}): 违规[] {
  const 违规s: 违规[] = []
  const { 故事, 场景, 格式不符, 缺故事节, 缺场景节 } = 扫一份spec(input.文本)
  for (const 坏 of 格式不符) {
    违规s.push({ file: input.file, line: 坏.行, why: `场景行格式不达标（要形如「- AC-3：…」）：${坏.内容.trim()}` })
  }
  // **GWT 判定**（`D-02`）：每条场景都要说清前提（假设/当）与可观测结论（则）
  for (const sc of 场景) {
    const 缺前提 = !前提词.test(sc.文本)
    const 缺结论 = !结论词.test(sc.文本)
    if (缺前提 || 缺结论) {
      const 缺 = [缺前提 ? '「假设」或「当」' : '', 缺结论 ? '「则」' : ''].filter(Boolean).join('和')
      违规s.push({
        file: input.file,
        line: sc.行,
        why: `${sc.id} 缺${缺} —— 验收场景要写成「假设<前提>，当<动作>，则<可观测结果>」，`
          + '**前提不许省**（本仓的严重缺陷几乎都在特定前提下）',
      })
    }
  }
  if (缺故事节) 违规s.push({ file: input.file, line: 1, why: '缺 `## 用户故事` 一节（要有一句「作为 …，我要 …，以便 …」）' })
  else if (故事.length < MIN_STORIES) 违规s.push({ file: input.file, line: 1, why: `用户故事至少要 ${String(MIN_STORIES)} 条（形如「- 作为 X，我要 Y，以便 Z」）` })
  if (缺场景节) 违规s.push({ file: input.file, line: 1, why: '缺 `## 验收场景` 一节' })
  if (!缺场景节 && 场景.length < MIN_ACCEPTANCE) {
    违规s.push({ file: input.file, line: 1, why: `验收场景至少要 ${String(MIN_ACCEPTANCE)} 条（形如「- AC-1：…」）` })
  }
  // 编号从 1 连续、不重复
  const 见过 = new Set<string>()
  let 期望 = 1
  for (const s of 场景) {
    if (见过.has(s.id)) 违规s.push({ file: input.file, line: s.行, why: `场景 id 重复：${s.id}` })
    见过.add(s.id)
    if (s.id !== `AC-${String(期望)}`) {
      违规s.push({ file: input.file, line: s.行, why: `场景编号要从 AC-1 连续排：这里应是 AC-${String(期望)}，实际 ${s.id}` })
    }
    期望 += 1
  }
  // 可追踪：每条 AC 都要在**测试标题**里被字面量引用（`it(` / `test(` / `describe(` 那一行）
  const 标题行 = 标题行s(input.测试文本).join('\n')
  for (const s of 场景) {
    const 词 = new RegExp(`\\[${s.id}\\]`, 'u')
    if (!词.test(标题行)) {
      违规s.push({ file: input.file, line: s.行, why: `${s.id} 没有任何测试引用（在测试标题里写 \`[${s.id}]\`）` })
    }
  }
  return 违规s
}

/**
 * 闸自检：这几种坏样本必须被判出来（否则闸自己坏了）。
 *
 * `判定` 可注入是**为了让「自检」本身可测**：传一个「永远返回无违规」的判定进去，自检必须返回 false
 * （否则就是「自检恒真」——第一版正是如此，判据改成恒真也全绿）。
 */
/**
 * 清单逐项检查（纯函数，判据直接喂它）。
 *
 * **为什么逐项判**（第一轮独立审查 P1）：只看「扫到几份 ≥ 下限」的话，清单里有 8 份、只找到 1 份
 * 也照样绿——新 spec 路径写错一次，闸就对它彻底失明。缺任何一项都算**闸失效**（退出码 2），
 * 因为那是「清单与磁盘不一致」，不是「spec 写得不好」。
 */
export function 检查清单(input: {
  必需: readonly { spec: string; 测试: readonly string[] }[]
  读: (相对: string) => string | undefined
}): { 违规: 违规[]; 缺项: string[] } {
  const 违规: 违规[] = []
  const 缺项: string[] = []
  for (const 项 of input.必需) {
    const 文本 = input.读(项.spec)
    if (文本 === undefined) { 缺项.push(项.spec); continue }
    // **只喂它自己的测试**（引用不许跨 spec 借用）
    const 测试文本s = 项.测试.map((f) => input.读(f))
    const 缺测试 = 项.测试.filter((_f, i) => 测试文本s[i] === undefined)
    if (缺测试.length > 0) { 缺项.push(...缺测试); continue }
    违规.push(...检查spec({ file: 项.spec, 文本, 测试文本: 测试文本s.join('\n') }))
  }
  return { 违规, 缺项 }
}

export function 自检(判定: typeof 检查spec = 检查spec): boolean {
  /** 合规的 GWT 场景（`D-02` 之后好样本必须是这个形态）。 */
  const 好AC = '- AC-1：假设 X，当 Y，则 Z\n- AC-2：假设 P，当 Q，则 R\n'
  const 无故事 = 判定({ file: 'x.md', 文本: `## 验收场景\n\n${好AC}`, 测试文本: '[AC-1] [AC-2]' })
  const 断号 = 判定({ file: 'x.md', 文本: `## 用户故事\n\n- 作为 A，我要 B，以便 C\n\n## 验收场景\n\n- AC-1：假设 X，当 Y，则 Z\n- AC-3：假设 P，当 Q，则 R\n`, 测试文本: '[AC-1] [AC-3]' })
  const 无追踪 = 判定({ file: 'x.md', 文本: `## 用户故事\n\n- 作为 A，我要 B，以便 C\n\n## 验收场景\n\n${好AC}`, 测试文本: '' })
  /** 新判据的坏样本：一行式（省掉前提、也没有「则」）必须被抓到（`D-02`）。 */
  const 无GWT = 判定({
    file: 'x.md',
    文本: '## 用户故事\n\n- 作为 A，我要 B，以便 C\n\n## 验收场景\n\n- AC-1：必做面判定\n- AC-2：覆盖判定\n',
    测试文本: '[AC-1] [AC-2]',
  })
  const 好样本 = 判定({ file: 'x.md', 文本: `## 用户故事\n\n- 作为 A，我要 B，以便 C\n\n## 验收场景\n\n${好AC}`, 测试文本: 'describe("[AC-1]") it("[AC-2]")' })
  return 无故事.length > 0
    && 断号.some((v) => v.why.includes('连续'))
    && 无追踪.some((v) => v.why.includes('没有任何测试引用'))
    && 无GWT.some((v) => v.why.includes('假设'))
    && 好样本.length === 0
}

function 主(): void {
  const 根参数 = process.argv.find((a) => a.startsWith('--root='))
  // 缺省 **cwd**（与其他闸一致：注册表在夹具目录里跑它，靠 `cwd` 指到夹具，不必额外传参）
  const 根 = 根参数 === undefined ? process.cwd() : 根参数.slice('--root='.length)

  if (!自检()) {
    process.stderr.write('✗ spec 场景闸失效：自检没抓到坏样本（闸自己坏了）\n')
    process.exit(2)
  }
  if (必需场景的spec.length < MIN_SPECS) {
    process.stderr.write(`✗ spec 场景闸失效：受检清单只有 ${String(必需场景的spec.length)} 份（下限 ${String(MIN_SPECS)}）\n`)
    process.exit(2)
  }

  const { 违规: 违规s, 缺项 } = 检查清单({
    必需: 必需场景的spec,
    读: (相对) => (existsSync(join(根, 相对)) ? readFileSync(join(根, 相对), 'utf8') : undefined),
  })
  void 收集测试文本
  const 扫到 = 必需场景的spec.length - 缺项.length
  if (缺项.length > 0 || 扫到 < MIN_SPECS) {
    process.stderr.write(
      `✗ spec 场景闸失效：清单与磁盘不一致（扫到 ${String(扫到)}/${String(必需场景的spec.length)}，下限 ${String(MIN_SPECS)}）\n`
        + 缺项.map((f) => `  ${f} 不存在（清单里写了它）\n`).join(''),
    )
    process.exit(2)
  }
  if (违规s.length > 0) {
    process.stderr.write(`✗ spec 验收场景不合规（${String(违规s.length)} 处）：\n\n`)
    for (const v of 违规s) {
      const 位置 = v.file === '' ? '(清单)' : `${v.file}:${String(v.line)}`
      process.stderr.write(`  ${位置}  ${v.why}\n`)
    }
    process.exit(1)
  }
  process.stdout.write(`✓ spec 验收场景闸通过：${String(扫到)} 份 spec（用户故事 + 连续 AC + 每条都有测试引用）\n`)
  void relative
}

/**
 * 只在**被直接执行**时跑闸（判据要 `import` 本模块拿纯函数）。
 * 用 `pathToFileURL` 比绝对 URL 比较——按 `file://${argv[1]}` 或 `new URL(argv[1],'file:')` 拼在 Windows 上恒假
 * （argv[1] 是 `D:\...`，拼出来是 `file://D:\...` / `d:/...`，而 `import.meta.url` 是 `file:///D:/...`），
 * 那会让 `npm run check:xxx` 在 Windows 上**静默什么都不做**、退出码照样 0——
 * 2026-12-06 `check:gates` 一次抓到 8 个闸都是这个形状（它们全被判「塞了违规样本却拿到 0」）。
 */
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) 主()
