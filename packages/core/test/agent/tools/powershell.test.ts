import { describe, expect, it } from 'vitest'

import { createPowershellTool, encodePowerShellCommand, resolvePowershell, POWERSHELL_TIMEOUT_MS } from '../../../src/agent/tools/powershell.ts'
import { createPolicy } from '../../../src/agent/policy.ts'
import { POWERSHELL } from '../../../src/agent/tools/names.ts'

/**
 * **`powershell` 工具**（`T-03`）：Windows 上没有 Git Bash 时的命令面。
 *
 * 判据不必真装 PowerShell：`resolve` / `exec` / `platform` / `探` 都是注入的。
 * 钉四件事：①平台矩阵（只在 win32 自动挂，显式 env 是逃生口）；②argv 形状（`-NoProfile -NonInteractive`）；
 * ③五种失败如实（缺命令 / 找不到 PowerShell / 超时 / 非零退出 / 空输出）；④policy 三档的处置。
 */
describe('resolvePowershell：平台矩阵', () => {
  const 有 = (...名s: string[]) => (name: string): boolean => 名s.includes(name)

  it('★ win32：优先 pwsh.exe，其次 Windows 自带的 powershell.exe', () => {
    expect(resolvePowershell({ platform: 'win32', env: {}, 探: 有('pwsh.exe', 'powershell.exe') })).toBe('pwsh.exe')
    expect(resolvePowershell({ platform: 'win32', env: {}, 探: 有('powershell.exe') })).toBe('powershell.exe')
    expect(resolvePowershell({ platform: 'win32', env: {}, 探: 有() }), '都没有 ⇒ undefined（不注册）').toBeUndefined()
  })

  it('★ 非 win32：**自动探测不启用**（装没装 pwsh 不该改变工具面）', () => {
    expect(resolvePowershell({ platform: 'darwin', env: {}, 探: 有('pwsh') })).toBeUndefined()
    expect(resolvePowershell({ platform: 'linux', env: {}, 探: 有('pwsh', 'pwsh.exe') })).toBeUndefined()
  })

  it('★ `DALUO_POWERSHELL` 是显式逃生口：任何平台都认；指了但不存在 ⇒ undefined（不猜）', () => {
    const 路径 = '/opt/homebrew/bin/pwsh'
    expect(resolvePowershell({ platform: 'darwin', env: { DALUO_POWERSHELL: 路径 }, 探: 有(路径) })).toBe(路径)
    expect(resolvePowershell({ platform: 'win32', env: { DALUO_POWERSHELL: 路径 }, 探: 有() })).toBeUndefined()
    expect(resolvePowershell({ platform: 'win32', env: { DALUO_POWERSHELL: '   ' }, 探: 有('pwsh.exe') }), '空白当没设').toBe('pwsh.exe')
  })
})

describe('createPowershellTool：执行与失败', () => {
  const 造 = (exec: (f: string, a: string[], o: { timeoutMs: number; maxBuffer: number; env: NodeJS.ProcessEnv; cwd?: string; signal?: AbortSignal }) => Promise<{ stdout: string; stderr: string }>) =>
    createPowershellTool({ resolve: () => 'pwsh.exe', exec })

  it('★ argv：`-NoProfile -NonInteractive -Command <命令>`（不加载用户 profile）', async () => {
    const 见过: string[][] = []
    const t = 造(async (_f, a) => { 见过.push(a); return { stdout: 'ok', stderr: '' } })
    const r = await t.run({ command: 'Get-Date' })
    expect(r.kind).toBe('success')
    expect(见过[0]!.slice(0, 3)).toEqual(['-NoProfile', '-NonInteractive', '-EncodedCommand'])
    // **编码后的命令**：UTF-16LE + base64（`-Command "<原文>"` 会被 Windows 命令行剥一层引号）
    const 解 = Buffer.from(见过[0]![3]!, 'base64').toString('utf16le')
    expect(解).toContain('Get-Date')
  })

  it('★ 输出：stdout + stderr 都带上；全空 ⇒ 明确的「没有输出」', async () => {
    const t = 造(async () => ({ stdout: 'out\n', stderr: 'warn\n' }))
    const r = await t.run({ command: 'x' })
    expect(r.kind === 'success' ? String(r.output) : '').toContain('out')
    expect(r.kind === 'success' ? String(r.output) : '').toContain('[stderr]')
    const 空 = await 造(async () => ({ stdout: '', stderr: '' })).run({ command: 'x' })
    expect(空.kind === 'success' ? String(空.output) : '').toContain('没有输出')
  })

  it('★ 空命令 ⇒ 报错（不白跑一次子进程）', async () => {
    let 跑过 = 0
    const t = 造(async () => { 跑过 += 1; return { stdout: '', stderr: '' } })
    const r = await t.run({ command: '  ' })
    expect(r.kind).toBe('error')
    expect(跑过).toBe(0)
  })

  it('★ 找不到 PowerShell ⇒ 可行动的错误（指出 DALUO_POWERSHELL）', async () => {
    const t = createPowershellTool({ resolve: () => undefined })
    const r = await t.run({ command: 'x' })
    expect(r.kind).toBe('error')
    expect(r.kind === 'error' ? r.message : '').toContain('DALUO_POWERSHELL')
  })

  it('★ 超时 / 非零退出：如实带上部分输出与原因（不假装成功）', async () => {
    const 超时 = 造(async () => { throw Object.assign(new Error('ETIMEDOUT'), { killed: true, stdout: '半截' }) })
    const r = await 超时.run({ command: 'x' })
    expect(r.kind).toBe('error')
    expect(r.kind === 'error' ? r.message : '').toContain('被终止')
    expect(r.kind === 'error' ? r.message : '').toContain('半截')

    const 失败 = 造(async () => { throw Object.assign(new Error('Command failed'), { code: 1, stderr: 'Access denied' }) })
    const r2 = await 失败.run({ command: 'rm' })
    expect(r2.kind).toBe('error')
    expect(r2.kind === 'error' ? r2.message : '').toContain('Access denied')
  })

  it('★ 元数据：shell + 非只读 + 超时比命令本身宽 5s（好让超时先由我们判）', () => {
    const t = createPowershellTool({ resolve: () => 'pwsh.exe' })
    expect(t.name).toBe(POWERSHELL)
    expect(t.shell).toBe(true)
    expect(t.readOnly).toBe(false)
    expect(t.timeoutMs).toBe(POWERSHELL_TIMEOUT_MS + 5_000)
  })
})

describe('policy：PowerShell 三档', () => {
  const 跑 = (profile: 'read-only' | 'workspace' | 'danger-full') =>
    // **不传 forbiddenCommands**：那会用默认禁命令表（传 `[]` 等于把这堵墙关掉，判据自己把被测物拆了）
    createPolicy({ cwd: '/repo', profile, enableBashSandbox: false })({
      toolCallId: 'c1', toolName: POWERSHELL, input: { command: 'Get-ChildItem' },
      meta: { shell: true, readOnly: false } as never,
    })

  it('★ read-only 档：拒（任意代码执行面）', () => {
    const r = 跑('read-only')
    expect(r.kind).toBe('deny')
    expect(r.kind === 'deny' ? r.reason : '').toContain('任意代码执行')
  })

  it('★ workspace 档：要问（判不准就不自动放行），文案说明「无法按段判定」', () => {
    const r = 跑('workspace')
    expect(r.kind).toBe('ask')
    const 文 = r.kind === 'ask' ? r.question : ''
    expect(文).toContain('PowerShell')
    expect(文, '要说明为什么不能像 bash 那样按段批准').toContain('无法按段判定')
  })

  it('★ danger-full 档：放行（全权档本来不设限）', () => {
    expect(跑('danger-full').kind).toBe('allow')
  })
})

/** 第一轮审查的 P0/P1（都在**真实执行面**上，不是注入面）。 */
describe('第一轮审查 P0/P1', () => {
  it('★ P0-1 cwd：会话目录由 dispatch 注入（模型自带的 cwd 不许生效）', async () => {
    const t = createPowershellTool({ resolve: () => 'pwsh.exe' })
    expect(t.cwdScoped, '声明了它，dispatch 才会把 fold 里的会话目录盖上来').toBe(true)
    const 见过: { cwd?: string }[] = []
    const 带cwd = createPowershellTool({
      resolve: () => 'pwsh.exe',
      exec: async (_f, _a, o) => { 见过.push({ ...(o.cwd === undefined ? {} : { cwd: o.cwd }) }); return { stdout: '', stderr: '' } },
    })
    await 带cwd.run({ command: 'x', cwd: '/work/sub' })
    expect(见过[0]!.cwd).toBe('/work/sub')
  })

  it('★ P0-2 plan 模式：**拒绝**（PowerShell 没有 OS 沙箱可切只读档）', () => {
    const policy = createPolicy({ cwd: '/repo', forbiddenCommands: [], profile: 'danger-full', enableBashSandbox: false })
    const r = policy({
      toolCallId: 'c1', toolName: POWERSHELL, input: { command: 'Set-Content a.txt x' },
      meta: { shell: true, readOnly: false } as never, mode: 'plan',
    })
    expect(r.kind).toBe('deny')
    expect(r.kind === 'deny' ? r.reason : '').toContain('没有 OS 沙箱')
  })

  it('★ P1-4 环境脱敏：子进程拿到的是 scrubbed env（不是原始 process.env）', async () => {
    let 传进: NodeJS.ProcessEnv | undefined
    const t = createPowershellTool({
      resolve: () => 'pwsh.exe',
      // **快照**（不是引用）：`process.env` 是活对象，用例末尾会把它还原 ⇒ 引用式断言永远看不到泄露
      exec: async (_f, _a, o) => { 传进 = { ...o.env }; return { stdout: '', stderr: '' } },
    })
    const 原 = process.env.DALUO_LLM_API_KEY
    process.env.DALUO_LLM_API_KEY = 'sk-should-not-leak'
    try {
      await t.run({ command: 'x' })
    } finally {
      if (原 === undefined) delete process.env.DALUO_LLM_API_KEY
      else process.env.DALUO_LLM_API_KEY = 原
    }
    expect(传进, '要真传 env').toBeDefined()
    expect(传进!.DALUO_LLM_API_KEY, '密钥不许递进子进程').toBeUndefined()
  })

  it('★ P1-5 Guardian：与 bash 同风险级（声明 guardianReview）', () => {
    expect(createPowershellTool({ resolve: () => 'pwsh.exe' }).guardianReview).toBe(true)
  })

  it('★ P1-7 编码：`-EncodedCommand` 的载荷是可解的 UTF-16LE（绕开 Windows 命令行剥引号）', () => {
    const 命令 = 'Get-Content "a b.txt"'
    const 解 = Buffer.from(encodePowerShellCommand(命令), 'base64').toString('utf16le')
    expect(解).toContain(命令)
    expect(解, 'prelude 把控制台输出设成 UTF-8（中文 Windows 缺省 GBK）').toContain('OutputEncoding')
  })

  it('★ P1-3 超时收树：执行器走 `前台执行`（它有进程组/孤儿纪律）——这里钉「超时如实报被终止」', async () => {
    const t = createPowershellTool({
      resolve: () => 'pwsh.exe',
      exec: async () => { throw Object.assign(new Error('timed out'), { killed: true }) },
    })
    const r = await t.run({ command: 'x' })
    expect(r.kind).toBe('error')
    expect(r.kind === 'error' ? r.message : '').toContain('被终止')
  })
})


/** 第二轮审查 P1-2：**abort signal 必须真的传下去**（`Tool.run(input, signal)` 的第二参）。 */
describe('中断信号（第二轮审查）', () => {
  it('★ 调用方给 signal ⇒ 执行器收到它（否则「停」按了也停不下来）', async () => {
    let 传进: AbortSignal | undefined
    const t = createPowershellTool({
      resolve: () => 'pwsh.exe',
      exec: async (_f, _a, o) => { 传进 = o.signal; return { stdout: '', stderr: '' } },
    })
    const ac = new AbortController()
    await t.run({ command: 'x' }, ac.signal)
    expect(传进).toBe(ac.signal)
  })
})

/** 第二轮审查 P0：`danger-full` 也不许绕过**与语法无关**的两条内置硬墙。 */
describe('内置硬墙对 PowerShell 同样成立（第二轮审查 P0）', () => {
  const 跑 = (command: string, profile: 'danger-full' | 'workspace' = 'danger-full') =>
    // 内置子串表 2026-12-04 已删 ⇒ 这条判据用**用户自己配的**禁命令（墙是用户的，PS 也不许绕）
    createPolicy({ cwd: '/repo', profile, enableBashSandbox: false, forbiddenCommands: ['mkfs', 'shutdown', 'dd if='] })({
      toolCallId: 'c1', toolName: POWERSHELL, input: { command }, meta: { shell: true, readOnly: false } as never,
    })

  it('★ 用户配置的禁命令子串：全权档也拒（`rm -rf /` 这种与 shell 无关的死法）', () => {
    for (const 命令 of ['mkfs.ext4 /dev/sda', 'shutdown /s /t 0', 'dd if=/dev/zero of=/dev/sda']) {
      const r = 跑(命令)
      expect(r.kind, 命令).toBe('deny')
      expect(r.kind === 'deny' ? r.reason : '').toContain('被策略禁止')
    }
  })

  it('★ 凭据短名单：全权档也拒（`.ssh/id_rsa` / `.env` 读到了就是泄露）', () => {
    for (const 命令 of ['Get-Content .ssh/id_rsa', 'Copy-Item .env D:\\x', 'type C:\\Users\\a\\.aws\\credentials']) {
      const r = 跑(命令)
      expect(r.kind, 命令).toBe('deny')
      expect(r.kind === 'deny' ? r.reason : '').toContain('凭据')
    }
  })

  it('★ 阴性对照：普通命令在全权档仍放行（硬墙不是「一律拒」）', () => {
    expect(跑('Get-ChildItem').kind).toBe('allow')
  })
})

/**
 * 第二轮审查 P1-3：**Windows 上没有进程组**（`kill(-pid)` 直接抛）⇒ 超时收树必须走 `taskkill /T`。
 * 判据不真跑 taskkill（那会杀本进程树），只钉「win32 分支存在且用的是 /T」这个**结构事实**。
 */
describe('Windows 收树（第二轮审查 P1-3）', () => {
  it('★ `杀进程组` 在 win32 上改用 `taskkill /T`（POSIX 的负 pid 在 Windows 上直接抛）', async () => {
    const { readFile } = await import('node:fs/promises')
    const 源 = await readFile(new URL('../../../src/agent/process-group.ts', import.meta.url), 'utf8')
    expect(源, '要有 win32 分支').toContain("process.platform === 'win32'")
    expect(源, '要连子树一起收').toContain("'/T'")
    expect(源, 'SIGKILL 时加 /F').toContain("'/F'")
  })
})

/** 第二轮审查 P1-4：装配面（条件注册）必须被验，否则「永远挂 / 永远不挂」都全绿。 */
describe('装配：条件注册（第二轮审查 P1-4）', () => {
  const 装配 = async (platform: NodeJS.Platform, env: Record<string, string>) => {
    const { assembleTools } = await import('../../../src/agent/assembly.ts')
    const 面 = await assembleTools({ cwd: process.cwd(), env: { ...env }, platform, enableMcp: false, enableSessionIndex: false })
    return 面.tools.map((t) => t.name)
  }

  it('★ linux：没有 powershell（不自动启用）', async () => {
    expect(await 装配('linux', {})).not.toContain(POWERSHELL)
  })

  it('★ win32 且有 pwsh ⇒ 挂上；win32 但一个都没有 ⇒ 不挂', async () => {
    const 有 = await 装配('win32', { DALUO_POWERSHELL: process.execPath }) // 用真存在的可执行文件当替身
    expect(有).toContain(POWERSHELL)
    const 无 = await 装配('win32', { DALUO_POWERSHELL: '/definitely/not/here/pwsh' })
    expect(无).not.toContain(POWERSHELL)
  })
})
