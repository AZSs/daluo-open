/**
 * **mod 管理器**（`X-03`，spec/mods.md）：把「从目录加载 + 状态带」收成一个**面无关**的对象。
 *
 * 为什么要这一层（`X-03` 演进）：加载原本长在 `packages/cli`，只有 TUI 能拿到；而桌面端
 * （Electron 内的 server）要画同一份 mod 面时，只能把整套 vm 沙箱再抄一遍——那就是两份实现。
 * 现在 CLI 与 server 各持一个 `ModManager`，**加载、校验、限额只有 core 这一份**；
 * 渲染面只订阅 `快照` / `订阅`（TUI 的 Ink、桌面的 React 各自画自己的）。
 *
 * **进程内运行态**（原则 1 豁免）：这里没有一个字节是会话真相，进程死即灭。
 */

import { 加载mods, type 加载结果 } from './loader.ts'
import { 诊断单行 } from './diagnostics.ts'
import { createModBandStore, type ModPromptRequest } from './store.ts'
import { spawn } from 'node:child_process'
import { watch, type FSWatcher } from 'node:fs'
import type { CcFacts } from './cc/runtime.ts'
import { 展开命令模板 } from './command-md.ts'
import type { 名词事件 } from './sandbox.ts'
import { MODS_SERVICE } from './service.ts'
import { 交互键s, type ModTreeNode } from './tree.ts'
import type { 调用结果 } from './sandbox.ts'

export { MODS_SERVICE }
export type { ModPromptRequest } from './store.ts'

export interface ModManagerOptions {
  /** `$.fs` 的工作区根（缺省 = fs 不可用）。 */
  workspace?: string
  /**
   * mods 目录。**由载体算好传进来**：core 不知道 `configHome` 的规则（XDG / 测试注入），
   * 与 settings / 凭证那条「core 不猜用户目录」同一条纪律。
   */
  dir: string
  /** 诊断面（缺省写 `console.warn`；不进模型上下文）。 */
  日志?: (level: 'log' | 'warn' | 'error', 文本: string) => void
  /** `$.fs` 写权限档（AC-41）：缺省 `workspace`（可写工作区）；`deny` = 只读。 */
  fsWrite?: 'workspace' | 'deny'
  /** 热重载（AC-42）：watch 插件目录，防抖 200ms 后原子重建（缺省关）。 */
  watch?: boolean
  /** CC 桥需要的事实（session/usage）。 */
  ccFacts?: CcFacts
  /** CC 渲染用的真实视口（TUI 给终端尺寸；桌面缺省 120×30）。 */
  ccViewport?: () => { columns?: number; rows?: number }
  /** noun 事件出口（隔离宿主镜像用；进程内不传）。 */
  名词出口?: (事件: { 发件: string; 名: string; payload: unknown }) => void
  /**
   * `$.turn.abort` 的默认目标（AC-34）：TUI 传 `interrupt.abort`（单轮，任意回调都收得到）；
   * server 不传——它按「这次钩子属于哪个 run」在 `钩子(..., {收当前轮})` 里临时覆盖。
   */
  收当前轮?: (reason: string) => void
}

/** 命令参数的字符上限（TUI 直调没有 HTTP body 兜底，与 server 的 64KB 上限互补）。 */
export const MOD_ARGS_MAX = 8192

export interface ModManager {
  readonly dir: string
  /** 装上的 mod（文件名，按目录序）。 */
  readonly 装上: readonly string[]
  /** 坏掉的（文件名 → 原因）：**留在面上**，不静默跳过。 */
  readonly 坏掉: readonly { 文件: string; 原因: string }[]
  /** 状态带的当前行（引用在不变时稳定——Ink 的 `useSyncExternalStore` 要求）。 */
  快照(): readonly string[]
  /** 订阅「状态带变了」；返回退订。 */
  订阅(f: () => void): () => void
  /** 当前有树可画的 mod（测试/诊断用）。 */
  mods(): string[]
  /** 树的版本号（每次变化 +1；surface 用它丢弃旧帧）。 */
  版本(): number
  /** 当前各 mod 的树（拉取式渲染用；拷贝，不暴露内部 Map）。 */
  树s(): ReadonlyMap<string, ModTreeNode>
  /** 当前各 mod 的面板（桌面端用；与状态带分开）。 */
  面板s(): ReadonlyMap<string, ModTreeNode>
  /** 面板的快照数组（按 id 排序；**同一版本返回同一个引用**，给 useSyncExternalStore）。 */
  面板树s(): readonly { id: string; tree: ModTreeNode }[]
  /** 状态行的快照（按 id 排序；同一版本同一引用）。 */
  状态行s(): readonly string[]
  /** 状态行详情（隔离宿主镜像用）。 */
  状态行详情s(): readonly { id: string; 文本: string }[]
  /** 未过期短提示的快照（同一版本同一引用）。 */
  提示s(): readonly string[]
  /** 未过期提示的详情（text + expiresAt）。 */
  提示详情s(): readonly { text: string; expiresAt: number }[]
  /** toast 详情（带 id；隔离镜像用）。 */
  提示镜像s(): readonly { id: string; text: string; expires: number }[]
  /** `$.ui.open` 请求的快照（同一版本同一引用）。 */
  打开s(): readonly { id: string; focus: boolean; rows?: number; seq: number; epoch: string }[]
  /** `$.command.register` 声明（同一版本同一引用）。 */
  命令s(): readonly { id: string; commands: Record<string, { description: string; argumentHint?: string; prompt?: boolean }> }[]
  /** 命令面能接受的 id：装上的 mod + CC 提示词命令的包名（`/mods <id>` 用）。 */
  命令ids(): readonly string[]
  /** `$.prompt.*` 的未消费请求（同一版本同一引用）。 */
  prompt请求s(): readonly ModPromptRequest[]
  /** surface 消费：给 seq 删一条，不给就全清。 */
  取走prompt请求(seq?: number): readonly ModPromptRequest[]
  /** CC 运行时启动完成（没有 CC mod 时立即 resolve）。 */
  readonly cc就绪: Promise<void>
  /** 手动重载（热重载同一入口；失败保留旧实例）。 */
  重载(): void
  /** 关闭（dispose）：清 watcher / 定时器等进程内资源；幂等。 */
  关闭(): void
  /** 触发一次交互（`Button` 的 `press`）。回调在沙箱内执行，宿主只收结果。 */
  事件(id: string, kind: 'press' | 'submit' | 'select', key: string, value?: unknown): 调用结果
  /**
   * 执行一条 mod 命令（`$.command.register(name, { run })`，AC-32）。
   * `args` 原样交给 `run`（缺省空串）；命令里的 status/树/store 变更由沙箱应用。
   */
  运行命令(id: string, name: string, args?: string): 调用结果
  /**
   * 派发一次生命周期事件给所有 mod（`session.start` 等）；单个 mod 失败不影响别人。
   * `opts.收当前轮` 只在这一批钩子期间覆盖默认收轮目标（server：本 run 的 abort）。
   */
  钩子(名: string, payload?: unknown, opts?: { 收当前轮?: (reason: string) => void }): readonly { id: string; 结果s: readonly unknown[]; 错误?: string }[]
}

/** classic shell hooks 的事件映射（我们的事件名 → CC 的 hooks.json 键）。 */
const SHELL事件: Record<string, string> = {
  'session.start': 'SessionStart',
  'prompt.submit': 'UserPromptSubmit',
  'turn.complete': 'Stop',
  'tool.call': 'PreToolUse',
}

/** 跑一条 classic shell hook：stdin JSON、超时、CLAUDE_PLUGIN_ROOT；输出里的 deny 转成 host 结果。 */
async function 跑shell钩子s(
  结果: 加载结果,
  名: string,
  payload: unknown,
  workspace: string | undefined,
  日志: (level: 'log' | 'warn' | 'error', 文本: string) => void,
): Promise<{ id: string; 结果s: readonly unknown[] }[]> {
  const 事件 = SHELL事件[名]
  if (事件 === undefined) return []
  const p = (typeof payload === 'object' && payload !== null ? payload : {}) as Record<string, unknown>
  const cwd = workspace ?? process.cwd()
  const 基础 = { session_id: p.session ?? p.sessionId ?? '', cwd, hook_event_name: 事件, transcript_path: '' }
  let 输入 = 基础 as Record<string, unknown>
  if (名 === 'tool.call') 输入 = { ...基础, tool_name: CC_TOOL_ALIASES[String(p.toolName ?? '')] ?? String(p.toolName ?? ''), tool_input: p.input ?? {} }
  else if (名 === 'prompt.submit') 输入 = { ...基础, prompt: String(p.text ?? p.prompt ?? '') }
  const 文本 = JSON.stringify(输入)
  const 出: { id: string; 结果s: readonly unknown[] }[] = []
  const 条目s = 结果.shell钩子s.filter((h) => h.事件 === 事件)
  /**
   * **blocking** 的 hook 并行等待；`asyncRewake` 的 hook 只负责起跑（不阻塞事件、不产出 deny）。
   * CC 的 PreToolUse 拦截语义：**exit code 2 + stderr** 是 block，stdout JSON 只是可选的另一条。
   */
  const 执行一份 = async (h: (typeof 条目s)[number]): Promise<string | undefined> => {
    const 超时 = (h.超时秒 ?? 10) * 1000
    const 结果 = await new Promise<{ code: number | null; stdout: string; stderr: string; 超时: boolean }>((resolve) => {
      let stdout = ''
      let stderr = ''
      let 已解析 = false
      const 子 = spawn('sh', ['-c', h.命令], {
        cwd,
        env: {
          ...Object.fromEntries(['PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LC_ALL'].filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]!])),
          CLAUDE_PLUGIN_ROOT: h.包根,
          CLAUDE_PROJECT_DIR: cwd,
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      // 子进程快速退出时写 stdin 会 EPIPE；不接会变未捕获异常
      子.stdin.on('error', () => { /* 已退出 */ })
      子.stdin.end(文本)
      子.stdout.on('data', (b: Buffer) => { if (stdout.length < 262_144) stdout += b.toString('utf8').slice(0, 262_144 - stdout.length) })
      子.stderr.on('data', (b: Buffer) => { if (stderr.length < 8192) stderr += b.toString('utf8').slice(0, 8192 - stderr.length) })
      const 完成 = (code: number | null, 超时了 = false): void => {
        if (已解析) return
        已解析 = true
        clearTimeout(计时); clearTimeout(兜底)
        resolve({ code, stdout, stderr, 超时: 超时了 })
      }
      const 计时 = setTimeout(() => { try { 子.kill('SIGKILL') } catch { /* 已退 */ } }, 超时)
      // 孙进程持有 stdout 时 close 可能迟迟不来：超时后再兜底 resolve（不再等管道）
      const 兜底 = setTimeout(() => 完成(null, true), 超时 + 500)
      子.once('error', (e) => { 日志('warn', `shell hook 启动失败：${e.message}`); 完成(null) })
      子.once('close', (code) => 完成(code))
    })
    const 原文 = 结果.stdout.trim()
    let 拒绝: string | undefined
    if (结果.code === 2) 拒绝 = 结果.stderr.trim() !== '' ? 结果.stderr.trim().slice(0, 2000) : 'hook exited 2'
    if (原文 !== '') {
      try {
        const o = JSON.parse(原文) as Record<string, unknown>
        const 特定 = (o.hookSpecificOutput ?? {}) as Record<string, unknown>
        if (o.decision === 'block' || 特定.permissionDecision === 'deny') {
          拒绝 = String(o.reason ?? 特定.permissionDecisionReason ?? 拒绝 ?? 'shell hook blocked')
        } else if (特定.permissionDecision === 'ask') {
          // 无交互通道的 headless 钩子面：ask 不能静默变 allow（fail-closed）
          拒绝 = String(特定.permissionDecisionReason ?? 'shell hook asked for approval (no interactive channel)')
        }
      } catch { /* 非 JSON 输出按无决策处理 */ }
    }
    if (拒绝 !== undefined && 事件 === 'PreToolUse') {
      return 拒绝
    }
    if (拒绝 !== undefined) 日志('warn', `shell hook 对 ${事件} 返回了 block/deny，但该事件不消费拒绝（仅 PreToolUse）`)
    return undefined
  }
  const 一份 = async (h: (typeof 条目s)[number]): Promise<string | undefined> => {
    const 任务 = 执行一份(h)
    if (h.asyncRewake === true) { void 任务.catch(() => undefined); return undefined } // 只起跑，不阻塞
    return await 任务
  }
  const 结果s = await Promise.all(条目s.map((h) => 一份(h)))
  结果s.forEach((拒绝, i) => {
    if (拒绝 === undefined) return
    出.push({ id: `shell:${条目s[i]!.命令.slice(0, 32)}`, 结果s: [{ deny: 拒绝 }] })
  })
  return 出
}

/** CC 工具名映射（e.tool 用 CC 的名字；认不出就保留宿主名）。 */
const CC_TOOL_ALIASES: Record<string, string> = {
  bash: 'Bash', read: 'Read', edit: 'Edit', write: 'Write', glob: 'Glob', grep: 'Grep',
  web_fetch: 'WebFetch', web_search: 'WebSearch', subagent: 'Task', todo_write: 'TodoWrite',
  ask_user_question: 'AskUserQuestion', exit_plan_mode: 'ExitPlanMode', skill: 'Skill',
}

/** 宿主钩子载荷 → CC mod 的 `e`（社区写法把工具参数摊在 e 上，如 `e.command`）。 */
function cc事件体(名: string, payload?: unknown): Record<string, unknown> {
  const p = (typeof payload === 'object' && payload !== null ? payload : {}) as Record<string, unknown>
  if (名 === 'tool.call') {
    const 工具 = typeof p.toolName === 'string' ? (CC_TOOL_ALIASES[p.toolName] ?? p.toolName) : ''
    const input = (typeof p.input === 'object' && p.input !== null && !Array.isArray(p.input) ? p.input : {}) as Record<string, unknown>
    return { ...input, tool: 工具, tool_use_id: p.toolCallId, ...(p.sessionId === undefined ? {} : { session_id: p.sessionId }) }
  }
  if (名 === 'prompt.submit') return { ...p, text: String(p.text ?? p.prompt ?? ''), prompt: String(p.prompt ?? p.text ?? ''), origin: { kind: 'composer' } }
  if (名 === 'session.start') return { ...p, source: 'startup' }
  return p
}

/** 让 CC mod 重画 band（AbovePrompt）并发布到状态带；失败只进诊断。 */
async function cc重绘(结果: 加载结果, 日志: (level: 'log' | 'warn' | 'error', 文本: string) => void, 视口: { columns: number; rows: number }, 开状态: Map<string, string>, 只?: ReadonlySet<string>): Promise<void> {
  for (const [id, rt] of 结果.ccs) {
    if (只 !== undefined && !只.has(id)) continue
    try {
      const tree = await rt.渲染({ component: 'AbovePrompt', props: { bodyColumns: 视口.columns, hasSurvey: false, maxRows: 视口.rows } })
      结果.商店.设(id, tree)
      const 开 = rt.打开s()
      const 多 = 开.length > 1
      const 期望 = new Set<string>()
      for (const p of 开) {
        const key = 多 ? `${id}#${p.id}` : id
        期望.add(key)
        const 面板树 = await rt.渲染({ component: 'Pane', requestId: p.id, props: { title: p.title ?? '', bodyColumns: 视口.columns, bodyRows: 视口.rows, maxRows: 视口.rows, placement: 'right', scroll: { bodyColumns: 视口.columns, bodyRows: 视口.rows } } })
        结果.商店.设面板(key, 面板树)
        const 签名 = `${key}|${p.focus === true ? '1' : '0'}`
        // 只有真正第一次打开/焦点变化才发 open 请求：否则每次重绘都涨 seq，桌面会被反复拉回 mod 页签
        if (开状态.get(key) !== 签名) {
          结果.商店.设打开(key, { focus: p.focus === true })
          开状态.set(key, 签名)
        }
      }
      // 单/多切换或 pane 关闭后，清掉本轮不存在的旧 key
      for (const k of [...结果.商店.面板s().keys()]) {
        if ((k === id || k.startsWith(`${id}#`)) && !期望.has(k)) {
          结果.商店.设面板(k, undefined)
          开状态.delete(k)
        }
      }
    } catch (e) {
      日志('warn', `CC mod ${id} 渲染失败：${e instanceof Error ? e.message : String(e)}`)
    }
  }
}

/** 命令面能接受的 id：装上的 mod + CC 提示词命令（包名）。 */
function 命令ids(结果: 加载结果): string[] {
  return [...new Set([...结果.装上, ...结果.商店.命令s().map((c) => c.id)])].sort()
}

/** 跨 mod noun 的防护上限（AC-38）：链式深度与单次交互的总派发量。 */
const NOUN_DEPTH_MAX = 8
const NOUN_TOTAL_MAX = 64

/**
 * 把一帧的 `$.noun.event` 转给**其它** mod（发送方自己的监听已在沙箱内同步跑过）。
 * 深度/总量封顶防互踢死循环；单个 mod 的监听失败只进诊断面，不打断别人。
 */
function 广播名词事件s(
  结果: 加载结果,
  发送者: string,
  事件s: readonly 名词事件[],
  日志: (level: 'log' | 'warn' | 'error', 文本: string) => void,
  深度 = 0,
  /**
   * **全链共用**的派发计数：按「(事件, 接收 mod)」每投递一次 +1（而不是事件条数）——
   * 否则 M 个接收方会把上限放大 M 倍；钩子路径也必须整批共用一个计数（AC-38 验收 P1-1）。
   */
  计数: { n: number; 告警?: boolean } = { n: 0 },
  出口?: (事件: { 发件: string; 名: string; payload: unknown }) => void,
): void {
  if (事件s.length === 0) return
  if (深度 >= NOUN_DEPTH_MAX) {
    if (计数.告警 !== true) {
      计数.告警 = true
      日志('warn', `mod noun 广播深度超过上限（${String(NOUN_DEPTH_MAX)}），已截断`)
    }
    return
  }
  const 接收方s = [...结果.实例s.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  for (const 事件 of 事件s) {
    // 隔离宿主镜像：每个广播事件记一次（与接收方无关）
    出口?.({ 发件: 发送者, 名: 事件.名, payload: 事件.payload })
    for (const [id, 实例] of 接收方s) {
      if (id === 发送者) continue
      if (计数.n >= NOUN_TOTAL_MAX) {
        if (计数.告警 !== true) {
          计数.告警 = true
          日志('warn', `mod noun 广播总量超过上限（${String(NOUN_TOTAL_MAX)} 次投递），已截断`)
        }
        return
      }
      计数.n += 1
      let r
      try {
        r = 实例.名词事件(事件.名, 事件.payload)
      } catch (e) {
        日志('warn', `mod ${id} 处理 noun ${事件.名} 失败：${e instanceof Error ? e.message : String(e)}`)
        continue
      }
      if (r.错误 !== undefined) 日志('warn', `mod ${id} 处理 noun ${事件.名} 失败：${r.错误}`)
      if (r.名词事件s !== undefined && r.名词事件s.length > 0) {
        广播名词事件s(结果, id, r.名词事件s, 日志, 深度 + 1, 计数, 出口)
      }
    }
  }
}

/**
 * **按实例**剪枝（band∪pane 是本 mod 自己的两张树）。用全局并集会让 A 移除的 key
 * 被 B 的同名 key 保活——`POST /mods/event` 拿旧 key 仍能触发 A 的失效回调。
 */
function 按实例剪枝(结果: 加载结果): void {
  for (const [id, 实例] of 结果.实例s) {
    const 键 = new Set<string>()
    const 树 = 结果.商店.树s().get(id)
    if (树 !== undefined) for (const k of 交互键s(树)) 键.add(k)
    const 面板 = 结果.商店.面板s().get(id)
    if (面板 !== undefined) for (const k of 交互键s(面板)) 键.add(k)
    实例.剪枝([...键])
  }
}

const 缺省日志 = (level: 'log' | 'warn' | 'error', 文本: string): void => {
  if (level !== 'log') console.warn(文本)
}

/**
 * 加载一个目录下的 mod。**永不抛**：
 * 目录不存在是常态；目录权限 / 平台差异这类加载器之外的失败也按「没有 mod」继续——
 * 一个画界面的扩展不该让 TUI 起不来或 server 起不来（第一轮审查 P1-3 的同一条理由）。
 */
export function createModManager(input: ModManagerOptions): ModManager {
  const 原日志 = input.日志 ?? 缺省日志
  /**
   * **诊断面自己抛也不能拖垮加载**（对抗审查 P1-4）：「永不抛」的承诺里包含 `日志` 这一环——
   * 第一版 catch 里再调日志，日志一抛就从 `createModManager` 漏出去。
   */
  const 日志 = (level: 'log' | 'warn' | 'error', 文本: string): void => {
    try {
      原日志(level, 诊断单行(文本))
    } catch {
      // 诊断面坏了就静默：mod 面不该因此起不来
    }
  }
  /** 钩子期间的临时收轮目标（嵌套派发时恢复上一层）。 */
  let 覆盖收轮: ((reason: string) => void) | undefined
  const 收轮 = (reason: string): void => {
    try { (覆盖收轮 ?? input.收当前轮)?.(reason) } catch { /* 收轮失败不影响 mod */ }
  }
  let 结果: 加载结果
  /** 热重载监听与防抖计时（AC-42）。 */
  let 监听: FSWatcher | undefined
  let 重载计时: ReturnType<typeof setTimeout> | undefined
  let 已关 = false
  /** 用**同一个 store** 重建：已订阅的 surface 与快照缓存不能换对象。 */
  const 重载 = (): void => {
    if (已关) return
    const 旧 = 结果
    try {
      // **先加载、后清理**：加载异常时旧实例与旧面都还在（spec：失败保留旧实例）
      const 新 = 加载mods({
        dir: input.dir,
        ...(input.workspace === undefined ? {} : { workspace: input.workspace }),
        ...(input.fsWrite === undefined ? {} : { fsWrite: input.fsWrite }),
        日志,
        收当前轮: 收轮,
        广播名词: (发送者, 事件s) => { 广播名词事件s(结果, 发送者, 事件s, 日志, 0, undefined, input.名词出口); 按实例剪枝(结果) },
        ...(input.ccFacts === undefined ? {} : { ccFacts: input.ccFacts }),
        cc请求重绘: (id: string) => 调度重绘(id),
        商店: 旧.商店,
      })
      // 已不存在的 mod：树/状态/命令/坏的都清掉（否则无主条目一直留在面上）
      // 存活集只能来自**本轮加载产出**：复用 store 时 命令s() 里还有上一轮的旧 id
      const 存活 = new Set<string>(新.本次ids)
      旧.商店.保留(存活)
      旧.清定时器?.()
      结果 = 新
      日志('log', `mods 已重载：装 ${String(结果.装上.length)} 个、坏 ${String(结果.坏掉.length)} 个`)
    } catch (e) {
      日志('warn', `mods 热重载失败（保留旧实例）：${e instanceof Error ? e.message : String(e)}`)
    }
  }
  const cc开状态 = new Map<string, string>()
  const 视口 = (): { columns: number; rows: number } => {
    let v: { columns?: number; rows?: number } = {}
    try { v = input.ccViewport?.() ?? {} } catch { v = {} }
    const columns = Number.isFinite(v.columns) ? Math.max(20, Math.min(400, Math.trunc(v.columns!))) : 120
    const rows = Number.isFinite(v.rows) ? Math.max(5, Math.min(200, Math.trunc(v.rows!))) : 30
    return { columns, rows }
  }
  /**
   * blit/invalidate 触发的重绘：按 mod 合并、0ms 去抖、渲染期间再请求只排一次。
   * 渲染期反复 blit 是动画常见写法；不设上限会把 CPU 打满（验收 P1-3）。
   */
  let 重绘跑 = false
  const 重绘待 = new Set<string>()
  const 调度重绘 = (id?: string): void => {
    if (id !== undefined) 重绘待.add(id)
    else for (const k of 结果.ccs.keys()) 重绘待.add(k)
    if (重绘跑) return
    重绘跑 = true
    setTimeout(() => {
      void (async () => {
        try {
          let 轮 = 0
          while (重绘待.size > 0 && 轮 < 4) {
            轮 += 1
            const ids = new Set(重绘待)
            重绘待.clear()
            await cc重绘(结果, 日志, 视口(), cc开状态, ids)
          }
          if (重绘待.size > 0) {
            重绘待.clear()
            日志('warn', 'CC mod 在渲染期反复请求重绘，已截断本轮')
          }
        } finally {
          重绘跑 = false
        }
      })()
    }, 0)
  }
  const 停止监听 = (): void => {
    if (重载计时 !== undefined) { clearTimeout(重载计时); 重载计时 = undefined }
    try { 监听?.close() } catch { /* 已关 */ }
    监听 = undefined
  }
  try {
    结果 = 加载mods({ dir: input.dir, ...(input.workspace === undefined ? {} : { workspace: input.workspace }), ...(input.fsWrite === undefined ? {} : { fsWrite: input.fsWrite }), ...(input.ccFacts === undefined ? {} : { ccFacts: input.ccFacts }), 日志, 收当前轮: 收轮, 广播名词: (发送者, 事件s) => { 广播名词事件s(结果, 发送者, 事件s, 日志, 0, undefined, input.名词出口); 按实例剪枝(结果) }, cc请求重绘: (id) => 调度重绘(id) })
  } catch (e) {
    日志('warn', `mods 加载失败（按没有 mod 继续）：${e instanceof Error ? e.message : String(e)}`)
    // 兜底也要是一份可订阅的空状态：渲染面不需要知道刚才失败过（失败原因已经进了诊断面）
    结果 = { 商店: createModBandStore(), 实例s: new Map(), 装上: [], 坏掉: [], 本次ids: [], ccs: new Map(), shell钩子s: [], cc就绪: Promise.resolve(), cc待启数: () => 0, 清定时器: () => {} }
  }
  if (input.watch === true) {
    const 触发 = (文件名: string | Buffer | null): void => {
      const 名 = 文件名 === null ? '' : String(文件名)
      // store 落盘就在插件目录里：按**路径段**精确排除（子串会误伤 foo.daluo-store.tsx）
      if (名.split(/[\\/]/).includes('.daluo-store')) return
      if (重载计时 !== undefined) clearTimeout(重载计时)
      重载计时 = setTimeout(() => { 重载计时 = undefined; 重载() }, 200)
      重载计时.unref?.()
    }
    try {
      try {
        监听 = watch(input.dir, { recursive: true }, (_e, f) => 触发(f))
      } catch {
        // 平台不支持 recursive 时退回只监听根目录（新增文件仍能触发）
        监听 = watch(input.dir, (_e, f) => 触发(f))
      }
      监听.on('error', (e) => 日志('warn', `mods 目录监听失败：${e instanceof Error ? e.message : String(e)}`))
    } catch (e) {
      日志('warn', `mods 热重载不可用（按不监听继续）：${e instanceof Error ? e.message : String(e)}`)
    }
  }
  return {
    dir: input.dir,
    重载,
    get cc就绪() { return 结果.cc就绪 },
    // getter：热重载会换 结果，调用方捕获的 manager 必须看到新清单
    get 装上() { return 结果.装上 },
    get 坏掉() { return 结果.坏掉 },
    快照: 结果.商店.快照,
    订阅: 结果.商店.订阅,
    mods: 结果.商店.mods,
    版本: 结果.商店.版本,
    树s: 结果.商店.树s,
    面板s: 结果.商店.面板s,
    面板树s: (() => {
      let 缓存: { 版本: number; 值: readonly { id: string; tree: ModTreeNode }[] } | undefined
      return () => {
        const 版本 = 结果.商店.版本()
        if (缓存 !== undefined && 缓存.版本 === 版本) return 缓存.值
        const 值 = [...结果.商店.面板s().entries()]
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([id, tree]) => ({ id, tree }))
        缓存 = { 版本, 值 }
        return 值
      }
    })(),
    命令s: (() => {
      let 缓存: { 版本: number; 值: readonly { id: string; commands: Record<string, { description: string; argumentHint?: string }> }[] } | undefined
      return () => {
        const 版本 = 结果.商店.版本()
        if (缓存 !== undefined && 缓存.版本 === 版本) return 缓存.值
        const 值 = 结果.商店.命令s()
        缓存 = { 版本, 值 }
        return 值
      }
    })(),
    prompt请求s: (() => {
      let 缓存: { 版本: number; 值: readonly ModPromptRequest[] } | undefined
      return () => {
        const 版本 = 结果.商店.版本()
        if (缓存 !== undefined && 缓存.版本 === 版本) return 缓存.值
        const 值 = 结果.商店.prompt请求s()
        缓存 = { 版本, 值 }
        return 值
      }
    })(),
    取走prompt请求: (seq) => 结果.商店.取走prompt请求(seq),
    打开s: (() => {
      let 缓存: { 版本: number; 值: readonly { id: string; focus: boolean; rows?: number; seq: number; epoch: string }[] } | undefined
      return () => {
        const 版本 = 结果.商店.版本()
        if (缓存 !== undefined && 缓存.版本 === 版本) return 缓存.值
        const 值 = 结果.商店.打开s()
        缓存 = { 版本, 值 }
        return 值
      }
    })(),
    提示详情s: () => 结果.商店.提示详情s(),
    提示镜像s: () => 结果.商店.提示镜像s(),
    关闭: () => { 已关 = true; 停止监听(); 结果.清定时器?.(); 结果.商店.关闭() },
    提示s: (() => {
      let 缓存: { 版本: number; 值: readonly string[] } | undefined
      return () => {
        const 版本 = 结果.商店.版本()
        if (缓存 !== undefined && 缓存.版本 === 版本) return 缓存.值
        const 值 = 结果.商店.提示s()
        缓存 = { 版本, 值 }
        return 值
      }
    })(),
    状态行详情s: () => 结果.商店.状态详情s(),
    状态行s: (() => {
      let 缓存: { 版本: number; 值: readonly string[] } | undefined
      return () => {
        const 版本 = 结果.商店.版本()
        if (缓存 !== undefined && 缓存.版本 === 版本) return 缓存.值
        const 值 = 结果.商店.状态行s()
        缓存 = { 版本, 值 }
        return 值
      }
    })(),
    事件: (id, kind, key, value) => {
      const 井 = id.indexOf('#')
      // 先按完整 id 精确匹配（mod 文件名可以含 '#'）；匹配不到才按 mod#pane 拆
      const 直接 = 结果.ccs.get(id)
      const 基 = 直接 !== undefined || 井 === -1 ? id : id.slice(0, 井)
      const cc = 直接 ?? 结果.ccs.get(基)
      if (cc !== undefined) {
        const paneId = 直接 !== undefined ? (cc.打开s()[0]?.id ?? id) : id.slice(井 + 1)
        return cc.交互(paneId, kind, key, typeof value === 'string' ? value : undefined).then((r) => {
          void cc重绘(结果, 日志, 视口(), cc开状态)
          return (typeof r === 'object' && r !== null ? r : {}) as 调用结果
        }).catch((e: unknown) => ({ 错误: e instanceof Error ? e.message : String(e) })) as unknown as 调用结果
      }
      const 实例 = 结果.实例s.get(id)
      if (实例 === undefined) return { 错误: `没有这个 mod（或它没有回调）：${id}` }
      const r = 实例.调用(kind, key, value)
      if (r.名词事件s !== undefined) 广播名词事件s(结果, id, r.名词事件s, 日志, 0, undefined, input.名词出口)
      按实例剪枝(结果)
      void cc重绘(结果, 日志, 视口(), cc开状态)
      return r
    },
    运行命令: (id, name, args) => {
      if (args !== undefined && args.length > MOD_ARGS_MAX) {
        return { 错误: `命令参数超过 ${String(MOD_ARGS_MAX)} 字符` }
      }
      /**
       * **先查提示词命令**（AC-35）：`命令s()` 里提示命令覆盖同 id 的同名 mod 命令，
       * 执行面必须与列表一致——否则包名恰好等于 mod id 时会出现「列得出、跑不了」。
       */
      const 模板 = 结果.商店.提示命令(id, name)
      if (模板 !== undefined) {
        const 文本 = 展开命令模板(模板.prompt, args ?? '', 模板.arguments ?? [])
        if (文本.trim() === '') return { 错误: `命令 ${name} 展开后为空（缺少参数？）` }
        if (文本.length > 100000) return { 错误: '命令模板展开后超过 100000 字符' }
        结果.商店.设prompt(id, { kind: 'fill', text: 文本 })
        结果.商店.设prompt(id, { kind: 'submit' })
        return {}
      }
      const cc = 结果.ccs.get(id)
      if (cc !== undefined) {
        // CC 的 command.run：异步；返回 {文本} 或 {错误}；命令可能开/关 pane，跑完重绘
        return cc.运行命令(name, args).then((r) => {
          void cc重绘(结果, 日志, 视口(), cc开状态)
          return r
        }) as unknown as 调用结果
      }
      const 实例 = 结果.实例s.get(id)
      if (实例 !== undefined) {
        const r = 实例.运行命令(name, args)
        if (r.名词事件s !== undefined) 广播名词事件s(结果, id, r.名词事件s, 日志, 0, undefined, input.名词出口)
        // 命令可能改了树/面板：按各实例自己的树剪枝，旧控件不能继续触发
        按实例剪枝(结果)
        void cc重绘(结果, 日志, 视口(), cc开状态)
        return r
      }
      const ids = 命令ids(结果)
      // id 本身有命令面（比如只有 commands/*.md 的包）⇒ 是「命令名不存在」，不是「没有这个 mod」
      if (ids.includes(id)) return { 错误: `没有这条命令：${name}（用 /mods ${id} 看可用的）` }
      const 已装 = ids.length === 0 ? '（没有装上的 mod）' : `（已装：${ids.join('、')}）`
      return { 错误: `没有这个 mod：${id}${已装}` }
    },
    命令ids: () => 命令ids(结果),
    钩子: (名, payload, opts) => {
      const 出: { id: string; 结果s: readonly unknown[]; 错误?: string }[] = []
      /** 一次钩子派发里所有 mod 产生的 noun 共用同一个计数（不能每个 mod 重置 64）。 */
      const 名词计数 = { n: 0, 告警: false }
      /**
       * next(v) 链式载荷：按 id 顺序依次传给下一个 mod（AC-40）。
       * **`tool.call` 不参与链式改写**：否则上游 mod 改掉 payload 就能让下游的 deny 看不到危险 input
       * （AC-40 验收 P1-1）；每个 mod 都收到原始的 tool.call 载荷。
       */
      const 可链 = 名 !== 'tool.call'
      let 当前载荷 = payload
      const 前 = 覆盖收轮
      覆盖收轮 = opts?.收当前轮
      try {
      for (const id of [...结果.实例s.keys()].sort()) {
        const 实例 = 结果.实例s.get(id)
        if (实例 === undefined) continue
        // 宿主面（设状态带/日志）自己抛也不能冒出去：TUI 的首帧后派发没有上层 catch
        let r
        try {
          r = 实例.事件(名, 当前载荷)
        } catch (e) {
          const 原因 = e instanceof Error ? e.message : String(e)
          日志('warn', `mod ${id} 处理 ${名} 失败：${原因}`)
          出.push({ id, 结果s: [], 错误: 原因 })
          continue
        }
        if (r.错误 !== undefined) 日志('warn', `mod ${id} 处理 ${名} 失败：${r.错误}`)
        if (可链 && r.最终载荷 !== undefined) 当前载荷 = r.最终载荷
        if (r.名词事件s !== undefined) 广播名词事件s(结果, id, r.名词事件s, 日志, 0, 名词计数, input.名词出口)
        出.push(r.错误 === undefined ? { id, 结果s: r.结果s } : { id, 结果s: r.结果s, 错误: r.错误 })
      }
      // 钩子也可能改树：按每个实例自己的 band+pane 剪枝
      按实例剪枝(结果)
      if (结果.ccs.size === 0 && 结果.cc待启数() === 0 && 结果.shell钩子s.length === 0) return 出
      // CC 社区 mods 是异步的：等就绪、派发、重绘 band 后再返回（tool.call 的 deny 也在其中）
      return ((async () => {
        await 结果.cc就绪
        if (结果.shell钩子s.length > 0) {
          try {
            for (const r of await 跑shell钩子s(结果, 名, payload, input.workspace, 日志)) 出.push(r)
          } catch (e) {
            日志('warn', `shell hooks 处理 ${名} 失败：${e instanceof Error ? e.message : String(e)}`)
          }
        }
        for (const [ccId, rt] of 结果.ccs) {
          try {
            const r = await rt.派发(名, cc事件体(名, payload))
            if (r !== undefined) 出.push({ id: ccId, 结果s: [r] })
          } catch (e) {
            日志('warn', `CC mod ${ccId} 处理 ${名} 失败：${e instanceof Error ? e.message : String(e)}`)
          }
        }
        await cc重绘(结果, 日志, 视口(), cc开状态)
        return 出
      })()) as unknown as readonly { id: string; 结果s: readonly unknown[]; 错误?: string }[]
      } finally {
        覆盖收轮 = 前
      }
    },
  }
}
