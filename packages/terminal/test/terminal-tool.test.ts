import { readFile, readdir } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { createPolicy } from '@daluo/core/internal'
import type { PolicyProfile } from '@daluo/core/internal'
import type { ToolPreExecution } from '@daluo/core/internal'
import { setSandboxChains, setSandboxProbe, sandboxLaunch, platformSandboxKind } from '@daluo/core/internal'
import { createTerminalTool, SHELL_TIER_WIDTH } from '../src/tool.ts'
import { loadPty } from '../src/pty.ts'

/**
 * 终端工具（模型侧，spec/policy.md 演进节）：**门的形状**是这一片的主角。
 *
 * 三家的实读结论（codex `ToolOrchestrator` / dsh `terminal-bash` 的 shared sandbox policy /
 * Tianshu 的 `git.ts` 漏围栏反例，见 TODO）落成四条判据：
 * 1. **与 bash 逐组合对账**：同 (profile × plan × 后端可用性) 下，终端与 bash 的 allow/ask/deny
 *    和注入的沙箱必须**一模一样**——「共用门」不能只是注释里的话。
 * 2. **围栏走的是同一条 spawn 缝隙**：`sandboxLaunch` 的 `inner` 包装（终端的 shell + rc 参数被包进去）。
 * 3. **会话钉档**：窄档下 send 必须被拒（否则「开一个宽档会话再降档」就是绕过）。
 * 4. **归属是构造性的**：模型碰不到别处开的会话（本工具持私有 registry）。
 */

const POSIX = process.platform === 'darwin' || process.platform === 'linux'
/** Windows 的 node-pty 走 ConPTY；没有附着的控制台（后台作业 / 无 TTY）时它的 console-list 助手会
 * `AttachConsole failed` 崩掉、把 worker 拖死（实测全量跑到中途就 `Channel closed`）。
 * 判据：win32 要求 stdout 是 TTY；POSIX 不看这条（行为不变）。 */
const 有控制台 = process.platform === 'win32' ? process.stdout.isTTY === true : true
/** 真 PTY 判据：原生模块装上了，且（win32）有控制台可附着。 */
const PTY可用 = loadPty() !== null && 有控制台
const SHELL = process.platform === 'win32' ? 'bash.exe' : '/bin/bash'
const CWD = POSIX ? '/tmp' : process.cwd()

/** 一条**非只读安全**命令（`SAFE_READONLY_PROGRAMS` 里没有 mkdir）——对账要用它，见下自检。 */
const UNSAFE_COMMAND = 'mkdir -p out'

function policyFor(profile: PolicyProfile, sandboxAvailable: boolean) {
  setSandboxChains(sandboxAvailable ? { [process.platform]: [platformSandboxKind() === 'bwrap' ? 'bwrap' : 'seatbelt'] } : {})
  setSandboxProbe(() => sandboxAvailable)
  return createPolicy({ cwd: CWD, profile, enableBashSandbox: true, forbiddenCommands: [] })
}

function exec(partial: Partial<ToolPreExecution> & { toolName: string }): ToolPreExecution {
  return { toolCallId: 'c1', input: {}, ...partial } as ToolPreExecution
}

function run(policy: ReturnType<typeof createPolicy>, e: ToolPreExecution) {
  const exec0 = e
  const outcome = policy(exec0) as { kind: string; input?: Record<string, unknown> }
  const sandbox = outcome.input?.sandbox as { workspace?: string; readOnly?: boolean } | undefined
  return { kind: outcome.kind, sandboxed: sandbox !== undefined, readOnly: sandbox?.readOnly === true }
}

describe('终端工具与 bash 共用同一扇门（spec/policy.md 演进节）', () => {
  it('★ 逐组合对账：同 profile × plan × 后端可用性下，终端与 bash 的判定必须一致', () => {
    const profiles: PolicyProfile[] = ['read-only', 'workspace', 'danger-full']
    const combos: { profile: PolicyProfile; plan: boolean; backend: boolean }[] = []
    for (const profile of profiles) {
      for (const plan of [false, true]) {
        for (const backend of [false, true]) combos.push({ profile, plan, backend })
      }
    }

    const seen = new Set<string>()
    for (const c of combos) {
      const policy = policyFor(c.profile, c.backend)
      const label = `${c.profile}/plan=${c.plan}/backend=${c.backend}`
      // bash 用一条**非只读安全**命令：只读档下它必然不自动放行，于是走的就是同一个档位判定
      // （用 `echo` 那种安全命令会让 read-only 档「按命令放行」，那是对账的假象，不是共用门）
      const bash = run(policy, exec({
        toolName: 'bash',
        input: { command: UNSAFE_COMMAND },
        meta: { shell: true, readOnly: false },
        ...(c.plan ? { mode: 'plan' as const } : {}),
      }))
      const terminal = run(policy, exec({
        toolName: 'terminal',
        input: { action: 'open' },
        meta: { interactiveShell: true, readOnly: false },
        ...(c.plan ? { mode: 'plan' as const } : {}),
      }))
      expect(terminal.kind, `[${label}] 决定必须与 bash 一致（bash=${bash.kind} 终端=${terminal.kind}）`).toBe(bash.kind)
      expect(terminal.sandboxed, `[${label}] 是否注入沙箱必须与 bash 一致`).toBe(bash.sandboxed)
      expect(terminal.readOnly, `[${label}] 只读档标记必须与 bash 一致`).toBe(bash.readOnly)
      seen.add(`${c.profile}/${c.plan}/${c.backend}=${bash.kind}${bash.sandboxed ? '+sb' : ''}`)
    }
    // **阳性对照**：12 个组合不许只有一种结果（否则「一致」是空集上的恒真）
    expect(seen.size, '对账结果得有多种形态，否则这条判据没在核对什么').toBeGreaterThan(3)
    // 钉住三种典型形态（改判时这三行会红，提醒去读 spec）
    const at = (profile: PolicyProfile, plan: boolean, backend: boolean) => {
      const policy = policyFor(profile, backend)
      const base = exec({ toolName: 'terminal', input: { action: 'open' }, meta: { interactiveShell: true, readOnly: false } })
      return run(policy, plan ? { ...base, mode: 'plan' } : base)
    }
    // 危险档 + 开关开着 ⇒ **放行且照样注入沙箱**：本仓的沙箱是 `enableBashSandbox` 开关决定的
    // （bash 的 `bashInput` 也如此，与档位无关）——所以「危险档 = 不注入」是错的期望，
    // 与 bash 的**实际行为**对齐才是这条判据要的（这里如实记下来）。
    expect(at('danger-full', false, true), '危险档：放行；开关开着时与 bash 一样照样带沙箱').toEqual({ kind: 'allow', sandboxed: true, readOnly: false })
    // 开关（`enableBashSandbox`）是**部署方的旋钮**，与档位无关：关掉它两边都不注入（对账照旧）
    setSandboxProbe(undefined)
    setSandboxChains(undefined)
    const noSwitch = createPolicy({ cwd: CWD, profile: 'danger-full', forbiddenCommands: [] })
    const noSwitchTerminal = run(noSwitch, exec({ toolName: 'terminal', input: { action: 'open' }, meta: { interactiveShell: true, readOnly: false } }))
    const noSwitchBash = run(noSwitch, exec({ toolName: 'bash', input: { command: UNSAFE_COMMAND }, meta: { shell: true, readOnly: false } }))
    expect(noSwitchTerminal, '关掉沙箱开关：终端的判定与 bash 一致（都放行、都不注入）').toEqual(noSwitchBash)
    expect(noSwitchTerminal).toEqual({ kind: 'allow', sandboxed: false, readOnly: false })
    expect(at('workspace', false, true), '工作区档 + 后端可用：放行、带沙箱').toEqual({ kind: 'allow', sandboxed: true, readOnly: false })
    // **ask 也带注入后的 input**（bash 的 `bashInput` 就是这么做的：批准后仍要有 cwd + 沙箱）——
    // 所以这三条 ask 的 sandboxed 是 true，不是 false。
    expect(at('workspace', false, false), '工作区档 + 无后端：问用户（不许静默裸跑）').toEqual({ kind: 'ask', sandboxed: true, readOnly: false })
    expect(at('read-only', false, true), '只读档：问用户（shell 能写，交互式会话没法逐条判）').toEqual({ kind: 'ask', sandboxed: true, readOnly: false })
    expect(at('danger-full', true, true), 'plan + 后端：放行但切**只读档**（与 bash 支同一条处置）').toEqual({ kind: 'allow', sandboxed: true, readOnly: true })
    expect(at('danger-full', true, false), 'plan + 无后端：问用户（带裸跑告警；批准后仍是只读沙箱那一份 input）').toEqual({ kind: 'ask', sandboxed: true, readOnly: false })
    setSandboxProbe(undefined)
    setSandboxChains(undefined)
  })

  it('★ 围栏走同一条缝隙：终端的 shell 与 rc 参数被包进 sandboxLaunch 的 inner', async () => {
    const kind = platformSandboxKind()
    if (kind === 'none') return // 本平台没有 OS 沙箱后端（win32）：这条在那边没有可判的对象
    const wrapped = await sandboxLaunch(CWD, { readOnly: false, inner: { command: '/bin/zsh', args: ['-i', '--rcfile', '/tmp/rc'] } })
    // 包装后的 argv 末尾必须**就是**那条 inner（终端要拿它当 PTY 的子进程）
    expect(wrapped.args.slice(-4), `[${kind}] inner 命令与参数必须原样接在沙箱 argv 后面`).toEqual(['/bin/zsh', '-i', '--rcfile', '/tmp/rc'])
    expect(wrapped.command, `[${kind}] 外面那层是沙箱可执行`).toContain(kind === 'seatbelt' ? 'sandbox-exec' : 'bwrap')
    // 不传 inner ⇒ 与从前一字不差（bash 那条路的行为不能被这次改动动到）
    const bare = await sandboxLaunch(CWD, { readOnly: false })
    expect(bare.args.at(-1), '不传 inner 时内层仍是 /bin/bash（bash 工具的老行为）').toBe('/bin/bash')
  })

  it('★ 包内结构门：会话只经 sandboxLaunch 一条缝（包里不许长出自己的 spawn 面）', async () => {
    // 全仓版的结构门在 core 的 sandbox-cloud.test.ts（它扫 core src + 全部能力包的 src——
    // 「不许长出第二条 spawn 路径」是仓级判据，不是本包私事）。本条只钉**包内**：session.ts
    // 是包里唯一的 sandboxLaunch 消费者；工具（tool.ts）只经 registry → session，不自己 spawn。
    const root = fileURLToPath(new URL('../src', import.meta.url))
    // 名单里的路径一律用 `/`（POSIX 与 Windows 同一口径；`sep` 在 POSIX 就是 `/`，行为不变）
    const 相对 = (full: string): string => full.slice(root.length + 1).split(sep).join('/')
    const hits: string[] = []
    const walk = async (dir: string): Promise<void> => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name)
        if (entry.isDirectory()) { await walk(full); continue }
        if (!entry.name.endsWith('.ts')) continue
        const text = await readFile(full, 'utf8')
        // 只看**调用点**：注释里的 `sandboxLaunch`（含 {@link}）不算；定义处（sandbox.ts 自己）也不算
        if (full.endsWith('sandbox.ts')) continue
        const calls = text.split('\n').filter((line) => /\bsandboxLaunch\s*\(/.test(line) && !/^\s*(\*|\/\/|\/\*)/.test(line) && !line.includes('{@link'))
        if (calls.length > 0) hits.push(相对(full))
      }
    }
    await walk(root)
    expect(hits.sort(), '包内沙箱缝隙的消费者名单').toEqual(['session.ts'])
    const tool = await readFile(join(root, 'tool.ts'), 'utf8')
    expect(tool, '不许直接 spawn/execFile').not.toMatch(/\.spawn\(|execFile|child_process/)
  })
})

describe.skipIf(!PTY可用)('终端工具（真 PTY）', () => {
  const tool = () => createTerminalTool({ cwd: CWD, shell: SHELL, shellArgs: ['--noprofile', '--norc', '-i'] })
  /** 调一次工具（把 policy 注入的字段显式喂进去，模拟真 dispatcher 的注入）。 */
  const call = (t: ReturnType<typeof createTerminalTool>, input: Record<string, unknown>, injected: Record<string, unknown> = {}) =>
    t.run({ ...input, cwd: CWD, ...injected }) as Promise<{ kind: string; message?: string; output?: unknown }>

  it('★ 真会话：open → send → read → list → close；窄档下 send 被拒（钉档）', async () => {
    const t = tool()
    const opened = await call(t, { action: 'open' }, { shellTier: 'danger-full' })
    expect(opened.kind).toBe('success')
    const id = /会话 (\S+) 已就绪/.exec(String(opened.output))?.[1]
    expect(id, 'open 要回会话 id（否则后面没法用）').toBeTruthy()

    const sent = await call(t, { action: 'send', session: id, text: 'echo tool-$((1+1))', submit: true }, { shellTier: 'danger-full' })
    expect(sent.kind).toBe('success')
    expect(String(sent.output), '命令的**输出**要在结果里（不是只有回显）').toContain('tool-2')

    // 从**更窄**的档调用同一个会话 ⇒ 拒（dsh：宽档开的会话不许在降档后继续用）
    const narrowed = await call(t, { action: 'send', session: id, text: 'echo nope' }, { shellTier: 'workspace' })
    expect(narrowed.kind, '窄档下必须拒（否则「开宽档会话 + 降档」就绕过了门）').toBe('error')
    expect(String(narrowed.message)).toContain('窄')

    // 变宽不算变更危险，照常放行（从 workspace 会话升到 danger-full）
    const t2 = tool()
    const opened2 = await call(t2, { action: 'open' }, { shellTier: 'workspace' })
    const id2 = /会话 (\S+) 已就绪/.exec(String(opened2.output))?.[1]!
    const widened = await call(t2, { action: 'send', session: id2, text: 'echo wide', submit: true }, { shellTier: 'danger-full' })
    expect(widened.kind, '变宽照常可用（只有变窄才拒）').toBe('success')

    const listed = await call(t2, { action: 'list' })
    expect(String(listed.output)).toContain(id2)
    expect(await call(t2, { action: 'close', session: id2 })).toMatchObject({ kind: 'success' })
    expect(String((await call(t2, { action: 'list' })).output), '关掉之后 list 里不该还有它').not.toContain(id2)
    await call(t, { action: 'close', session: id })
  }, 60_000)

  it('★ #139 并发 send：工具面第二条立即回 error（不是覆盖第一条/抛未分类异常）', async () => {
    const t = tool()
    const opened = await call(t, { action: 'open' }, { shellTier: 'danger-full' })
    const id = /会话 (\S+) 已就绪/.exec(String(opened.output))?.[1]!
    try {
      const 甲 = call(t, { action: 'send', session: id, text: 'sleep 0.15; echo A', submit: true }, { shellTier: 'danger-full' })
      await new Promise((resolve) => setTimeout(resolve, 30))
      const 乙 = await call(t, { action: 'send', session: id, text: 'echo B', submit: true }, { shellTier: 'danger-full' })
      expect(乙.kind).toBe('error')
      expect(String(乙.message)).toContain('上一条操作')
      const 甲结果 = await 甲
      expect(甲结果.kind).toBe('success')
      expect(String(甲结果.output)).toContain('A')
      expect(String(甲结果.output), '第二条命令不该执行').not.toContain('B')
    } finally {
      await call(t, { action: 'close', session: id })
    }
  }, 60_000)

  it('★ 围栏真的落到进程上：带 sandbox 开的会话报告 seatbelt/bwrap（本平台无后端时是 none，如实报）', async () => {
    // 用**真探针**（不再强制 probe=true）：flaky 归因（三次 30.03x s 贴线）的根因是
    // 「最小 profile 探针过、生产 profile 在本机挂」的假可用 + 强制探针把 none 分支焊死 ⇒
    // PTY 死等 30s 才红。真探针下：后端真可用 ⇒ 验围栏路径；不可用 ⇒ 走 none 分支（如实报，快）。
    const t = tool()
    const kind = platformSandboxKind()
    const opened = await call(t, { action: 'open' }, { shellTier: 'workspace', sandbox: { workspace: CWD } })
    if (kind === 'none') {
      expect(String(opened.output), '本平台没有 OS 后端 ⇒ 结果里必须如实写「没有围栏」，不许静默').toContain('没有 OS 围栏')
      return
    }
    expect(opened.kind).toBe('success')
    expect(String(opened.output), '有后端 ⇒ 报告实际围栏种类（enforcement 是事实，不是配置）').toContain(`OS 围栏：${kind}`)
    const id = /会话 (\S+) 已就绪/.exec(String(opened.output))?.[1]!
    // 会话仍要能用（围栏包住 shell 之后 PTY 照常就绪）
    const sent = await call(t, { action: 'send', session: id, text: 'echo fenced-ok', submit: true }, { shellTier: 'workspace', sandbox: { workspace: CWD } })
    expect(String(sent.output)).toContain('fenced-ok')
    await call(t, { action: 'close', session: id })
  }, 60_000)

  it('★ 归属是构造性的：别处（网页面板）开的会话，模型够不到', async () => {
    const { TerminalRegistry } = await import('../src/registry.ts')
    const panel = new TerminalRegistry()
    const panelSession = await panel.open({ cwd: CWD, shell: SHELL, shellArgs: ['--noprofile', '--norc', '-i'] })
    try {
      const t = tool()
      for (const action of ['send', 'read', 'signal', 'close'] as const) {
        const res = await call(t, { action, session: panelSession.id, ...(action === 'send' ? { text: 'echo x' } : {}) })
        expect(res.kind, `${action} 对别人的会话必须拒`).toBe('error')
        expect(String(res.message)).toContain('不是这个工具开的')
      }
      // 自检：那个会话**真的存在**（否则上面几条拒得毫无意义）
      expect(panel.get(panelSession.id), '阳性对照：面板那个会话是真的').toBeDefined()
    } finally {
      await panelSession.dispose()
    }
  }, 60_000)
})

describe('接线：工具的声明必须真的进到执行元数据（活体抓到的那条链）', () => {
  it('★ 声明 interactiveShell → toolMetaOf 必须带出来（漏了 = 门在真跑里静默失效）', async () => {
    const { toolMetaOf } = await import('@daluo/core/internal')
    const tool = createTerminalTool({ cwd: CWD })
    const meta = toolMetaOf(tool)
    // 这条判据的由来：2026-09-18 活体真跑，终端在危险档下**没有围栏**——`toolMetaOf` 是**显式字段清单**，
    // 漏了 `interactiveShell` ⇒ policy 的那个分支根本没进（判定落到「非路径工具放行」），
    // 而当时的对账判据是**手造 meta** 喂给 policy 的 ⇒ 全绿。**手造形状看不见接线**。
    expect(meta?.interactiveShell, '声明必须出现在 meta 里（否则 policy 看不见）').toBe(true)
    expect(meta?.readOnly, '顺带钉住：它不是只读工具').toBe(false)
    // 反向自检：把字段从 meta 里去掉的变异会红（见下方 mutate）
    const mutated = { ...tool, interactiveShell: undefined }
    expect(toolMetaOf(mutated as typeof tool)?.interactiveShell, '阳性对照：不声明时这里是 undefined').toBeUndefined()
  })
})

describe('档位宽窄序（钉档比较用）', () => {
  it('★ 只读 < 工作区 < 危险（改判时这条会红）', () => {
    expect(SHELL_TIER_WIDTH['read-only']!).toBeLessThan(SHELL_TIER_WIDTH.workspace!)
    expect(SHELL_TIER_WIDTH.workspace!).toBeLessThan(SHELL_TIER_WIDTH['danger-full']!)
  })
})
