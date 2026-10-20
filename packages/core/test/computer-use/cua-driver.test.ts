import { existsSync } from 'node:fs'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { createPolicy } from '../../src/agent/policy.ts'
import { toolMetaOf } from '../../src/agent/tool-dispatch.ts'
import {
  COMPUTER_USE_ALLOWED_APPS_ENV,
  COMPUTER_USE_ENV,
  CUA_GET_APP,
  CUA_TOOL_PREFIX,
  CuaConsent,
  createComputerUseAssembly,
  createCuaGetAppTool,
  cuaTools,
  listCuaTools,
  outcomeOfResult,
  parseAllowedApps,
  parseCodesignOutput,
  persistCuaApp,
  readCuaAppsFile,
  type CuaDriverLike,
  type CuaToolDecl,
} from '../../src/computer-use/cua-driver.ts'

/**
 * computer use 的原生提供方（spec/mcp-client.md 演进节）。
 *
 * 判据**不需要**原生依赖、也不需要桌面权限：注入一个假 driver（目录/结果/权限探针都是值），
 * 真依赖只在最后一条 live 判据里出现（拿不到就 skip，同 node-pty 的处置）。
 *
 * 这一片要钉住的三件事：
 * 1. **门**：每个工具一律声明 `external` ⇒ 受限档 ask、plan deny（复用 policy 那条既有门）；
 * 2. **截图不静默丢**：图片走 MCP 那套同语义处置（落盘 + 说明 + 上限），并把**引用**交出去；
 * 3. **缺省 off + fail loud**：开关没开不挂工具；开了但依赖加载失败要**说清为什么**（不是默默没有）。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-cua-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 假 driver：目录 + 结果都可控（形状照真 SDK 抄：`{tools:[{name,inputSchema,annotations,risk}]}`）。 */
const DECLS: CuaToolDecl[] = [
  { name: 'list_apps', description: '列出应用', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true }, risk: { class: 'r1' } },
  { name: 'click', description: '点一下', inputSchema: { type: 'object', properties: { x: { type: 'number' } } }, annotations: { readOnlyHint: false }, risk: { class: 'r2' } },
]

/** 同意判据用：多一个 launch_app（按 selector 而不是 pid 授权）。 */
const CONSENT_DECLS: CuaToolDecl[] = [
  ...DECLS,
  { name: 'launch_app', description: '启动应用', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: false }, risk: { class: 'r3' } },
]

function fakeDriver(overrides: Partial<CuaDriverLike> = {}): CuaDriverLike {
  return {
    listToolsJson: async () => JSON.stringify({ tools: DECLS }),
    callTool: async () => ({ text: '好' }),
    ...overrides,
  }
}

/** 1x1 真 PNG（与 MCP 那套判据同一份字节，便于核 md5）。 */
const PNG_1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg=='

describe('computer use：目录 → 工具（声明与门）', () => {
  it('★ 每个工具一律 external（桌面控制必须有闸）；readOnly 取上游 readOnlyHint', () => {
    const tools = cuaTools(fakeDriver(), DECLS, {}, new CuaConsent([]))
    expect(tools.map((t) => t.name)).toEqual([`${CUA_TOOL_PREFIX}list_apps`, `${CUA_TOOL_PREFIX}click`])
    expect(tools.every((t) => t.external === true), '全部 tool 都声明 external').toBe(true)
    expect(tools[0]!.readOnly, 'list_apps：上游 readOnlyHint=true ⇒ 只读').toBe(true)
    expect(tools[1]!.readOnly).toBe(false)
    // 声明进 meta（甲那次活体抓到的接线问题，这里一开始就钉住）
    const meta = toolMetaOf(tools[1]!)
    expect(meta?.external, 'external 必须出现在 meta 里（policy 读的是它）').toBe(true)
    expect(tools[1]!.description, '描述里要带上风险标记，模型才知道这一步多重').toContain('会改世界')
    expect(tools[1]!.description, '截图说明要与当前图像管道一致（视觉模型看得到）').toContain('声明了视觉的模型会看到图')
  })

  it('★ 真过 policy：external ⇒ 受限档 ask、plan deny、危险档 allow', () => {
    const tool = cuaTools(fakeDriver(), DECLS, {}, new CuaConsent([]))[1]!
    const kind = (profile: 'read-only' | 'workspace' | 'danger-full', plan = false) =>
      (createPolicy({ cwd: '/tmp/ws', profile, forbiddenCommands: [] })({
        toolCallId: 'c1', toolName: tool.name, input: {}, meta: toolMetaOf(tool), ...(plan ? { mode: 'plan' as const } : {}),
      }) as { kind: string }).kind
    expect(kind('workspace'), '工作区档：问用户').toBe('ask')
    expect(kind('read-only'), '只读档：问用户').toBe('ask')
    expect(kind('danger-full'), '危险档：放行（本仓缺省档）').toBe('allow')
    expect(kind('danger-full', true), 'plan 模式：external 一律拒').toBe('deny')
    // **变异对照**：把 external 抹掉 ⇒ 受限档变成放行（那就是「桌面控制无闸」那副样子）
    const mutated = { ...toolMetaOf(tool), external: undefined }
    const stripped = (createPolicy({ cwd: '/tmp/ws', profile: 'workspace', forbiddenCommands: [] })({
      toolCallId: 'c1', toolName: tool.name, input: {}, meta: mutated as never,
    }) as { kind: string }).kind
    expect(stripped, '去掉 external 就不再问了——这正是必须钉住的那条差').toBe('allow')
  })

  it('★ 目录解析：坏 JSON fail loud（不挂一堆猜出来的工具）', async () => {
    await expect(listCuaTools(fakeDriver({ listToolsJson: async () => '{oops' }))).rejects.toThrow()
    expect((await listCuaTools(fakeDriver({ listToolsJson: async () => JSON.stringify(DECLS) }))).length, '裸数组也认').toBe(2)
  })
})

describe('computer use：截图与降级如实（复用 MCP 那套处置）', () => {
  it('★ 图片落盘且字节一致；文本给路径 + 体积，引用交出去', async () => {
    const dir = await tempDir()
    const out = outcomeOfResult({ text: '窗口快照', images: [{ mimeType: 'image/png', dataBase64: PNG_1X1 }] }, { dir, base: 'cua-test' })
    expect(out.kind).toBe('success')
    const text = String((out as { output: unknown }).output)
    expect(text).toContain('窗口快照')
    expect(text).toMatch(/\[图片块 1：image\/png，约 \d+\.\dKB/)
    expect(text).toContain(dir)
    // 契约翻面（2026-09-20，spec/mcp-client.md 演进节）：说明行只负责「图存到哪」，
    // **不再断言模型看不看得见**——那取决于这次请求附没附图。改成钉住**引用本身**（更严）。
    expect(text, '不再写「模型看不到图」这种会过期的断言').not.toContain('不把图给模型看')
    const files = await readdir(dir)
    expect(files).toHaveLength(1)
    const 引用 = (out as { images?: readonly { path: string; mediaType: string; bytes: number }[] }).images
    expect(引用, '落盘成功就该把引用交出去（请求侧据此附图）').toHaveLength(1)
    expect(引用?.[0]?.path, '引用指向刚落的那个文件').toBe(join(dir, files[0]!))
    expect(引用?.[0]?.mediaType).toBe('image/png')
    expect(引用?.[0]?.bytes, '字节数与落盘内容一致').toBe(Buffer.from(PNG_1X1, 'base64').byteLength)
    const bytes = await readFile(join(dir, files[0]!))
    expect(createHash('md5').update(bytes).digest('hex')).toBe(createHash('md5').update(Buffer.from(PNG_1X1, 'base64')).digest('hex'))
    expect(bytes.subarray(0, 8).toString('hex'), 'PNG 魔数也在（防「写了个空文件」也算过）').toBe('89504e470d0a1a0a')
  })

  it('★ structuredJson 按原样透传（上游类型是字符串，不能二次编码）；对象形态也兼容', () => {
    const obj = outcomeOfResult({ text: '状态', structuredJson: { snapshotId: 's1', windowId: 7 } }, {})
    const objText = String((obj as { output: unknown }).output)
    expect(objText, '要标明这是结构化结果').toContain('结构化结果')
    expect(objText, 'snapshotId 要给回模型').toContain('"snapshotId":"s1"')
    expect(objText, 'windowId 要给回模型').toContain('"windowId":7')

    // 上游 `ToolResult.structuredJson` 是**已序列化的字符串**：原样透传，不能再 JSON.stringify
    const raw = '{"snapshotId":"s2","windowId":8}'
    const strText = String((outcomeOfResult({ text: '状态', structuredJson: raw }, {}) as { output: unknown }).output)
    expect(strText, '字符串原样透传').toContain(`结构化结果：${raw}`)
    expect(strText, '二次编码会出现转义引号——那就是错的').not.toContain('\\"snapshotId\\"')
  })

  it('★ action / verification 不被丢掉，且 verification 的 bigint 不炸（上游真实形状）', () => {
    // 上游 `VerifyStateOutput`：elapsedMs / samples 与 PredicateOutcome.index 都是 bigint。
    // 裸 JSON.stringify 会抛 "Do not know how to serialize a BigInt" ⇒ 整次调用变 error。
    const verification = { status: 0, stable: true, elapsedMs: 12n, samples: 3n, predicates: [{ index: 1n, status: 0 }] }
    const out = outcomeOfResult({ text: '点了', action: { effect: 0, route: 1 }, verification }, {})
    expect(out.kind).toBe('success')
    const text = String((out as { output: unknown }).output)
    expect(text).toContain('点了')
    expect(text).toContain('动作结果')
    expect(text).toContain('"effect":0')
    expect(text).toContain('验证状态')
    expect(text, 'bigint 转十进制字符串（不丢精度）').toContain('"elapsedMs":"12"')
    expect(text).toContain('"index":"1"')
  })

  it('★ 真调一遍：verification 含 bigint 时整次调用仍 success（不许被序列化炸成 error）', async () => {
    const consent = new CuaConsent(['Calculator'])
    consent.grant({ pid: 123, name: 'Calculator' })
    const tool = cuaTools(fakeDriver({
      callTool: async () => ({ text: 'done', verification: { status: 0, stable: true, elapsedMs: 5n, samples: 1n, predicates: [] } }),
    }), DECLS, {}, consent)[1]!
    const out = await tool.run({ pid: 123, x: 1 })
    expect(out.kind, '整次调用不能因 bigint 变 error').toBe('success')
    expect(String((out as { output: unknown }).output)).toContain('验证状态')
  })

  it('★ isError / degraded / errorCode 都不许被吞', () => {
    const err = outcomeOfResult({ text: 'Accessibility: NOT granted', isError: true, errorCode: 'permission_denied' }, {})
    expect(err.kind).toBe('error')
    const msg = String((err as { message?: unknown }).message)
    expect(msg).toContain('NOT granted')
    expect(msg, 'errorCode 要带出来（诊断靠它）').toContain('permission_denied')
    const degraded = outcomeOfResult({ text: 'ok', degraded: true }, {})
    expect(String((degraded as { output: unknown }).output), 'degraded 如实带出（能力不完整不许装成完整）').toContain('degraded')
  })

  it('★ 真调一遍：假 driver 的 callTool 收到的是 JSON 参数（与 SDK 的泛化面一致）', async () => {
    const seen: { name: string; args: string }[] = []
    const consent = new CuaConsent(['Calculator'])
    consent.grant({ pid: 123, name: 'Calculator' })
    const tool = cuaTools(fakeDriver({ callTool: async (name, args) => { seen.push({ name, args }); return { text: 'done' } } }), DECLS, {}, consent)[1]!
    const out = await tool.run({ pid: 123, x: 12 })
    expect(out.kind).toBe('success')
    expect(seen).toEqual([{ name: 'click', args: JSON.stringify({ pid: 123, x: 12 }) }])
  })
})

describe('computer use：应用级同意（默认 fail-closed）', () => {
  const APPS = [
    // 真实驱动是 snake_case（`bundle_id` / `launch_path`）且会带未运行项（running:false / pid:0）。
    { pid: 4242, name: 'Calculator', running: true, active: true, bundle_id: 'com.apple.calculator', launch_path: '/System/Applications/Calculator.app' },
    { pid: 0, name: 'Preview', running: false, active: false, bundle_id: 'com.apple.Preview', launch_path: '/System/Applications/Preview.app' },
  ]

  function appDriver(): CuaDriverLike {
    return fakeDriver({
      callTool: async (name) => {
        if (name === 'list_apps') return { text: 'apps', structuredJson: JSON.stringify({ apps: APPS }) }
        return { text: 'ok' }
      },
    })
  }

  function allTools(consent: CuaConsent): ReturnType<typeof cuaTools> {
    const driver = appDriver()
    return [createCuaGetAppTool(driver, consent), ...cuaTools(driver, CONSENT_DECLS, {}, consent)]
  }

  it('允许列表内的应用：cua_get_app 授权后，pid 动作可执行', async () => {
    const consent = new CuaConsent(['Calculator'])
    const tools = allTools(consent)
    const got = await tools.find((t) => t.name === CUA_GET_APP)!.run({ selector: 'Calculator' })
    expect(got.kind).toBe('success')
    expect(String((got as { output: unknown }).output)).toContain('"pid":4242')

    const click = tools.find((t) => t.name === `${CUA_TOOL_PREFIX}click`)!
    expect((await click.run({ pid: 4242, x: 1, y: 2 })).kind).toBe('success')
  })

  it('未先 get_app 的 pid 动作被拒', async () => {
    const tools = allTools(new CuaConsent(['Calculator']))
    const click = tools.find((t) => t.name === `${CUA_TOOL_PREFIX}click`)!
    const out = await click.run({ pid: 4242, x: 1, y: 2 })
    expect(out.kind).toBe('error')
    expect(String((out as { message?: unknown }).message)).toContain(CUA_GET_APP)
  })

  it('允许列表外的应用：get_app 拒，且不产生授权', async () => {
    const tools = allTools(new CuaConsent(['Safari']))
    const got = await tools.find((t) => t.name === CUA_GET_APP)!.run({ selector: 'Calculator' })
    expect(got.kind).toBe('error')
    expect(String((got as { message?: unknown }).message)).toContain(COMPUTER_USE_ALLOWED_APPS_ENV)

    const click = tools.find((t) => t.name === `${CUA_TOOL_PREFIX}click`)!
    expect((await click.run({ pid: 4242, x: 1, y: 2 })).kind).toBe('error')
  })

  it('不在允许列表但问答通道允许 ⇒ 本次任务授权', async () => {
    const consent = new CuaConsent([])
    consent.setAsk(async () => ({ answer: '', selected: ['本次任务允许'] }))
    const tools = allTools(consent)
    const got = await tools.find((t) => t.name === CUA_GET_APP)!.run({ selector: 'Calculator' })
    expect(got.kind).toBe('success')
    const click = tools.find((t) => t.name === `${CUA_TOOL_PREFIX}click`)!
    expect((await click.run({ pid: 4242, x: 1 })).kind).toBe('success')
  })

  it('交互式同意的问题写明范围（本次任务 / 观察 / 截图 / 输入）', async () => {
    let asked: import('../../src/agent/tools/ask-user-question.ts').UserQuestion | undefined
    const consent = new CuaConsent([])
    consent.setAsk(async (q) => { asked = q; return { answer: '', selected: ['本次任务允许'] } })
    await createCuaGetAppTool(appDriver(), consent).run({ selector: 'Calculator' })
    expect(asked?.question).toContain('本次任务')
    expect(asked?.question).toContain('观察')
    expect(asked?.question).toContain('截图')
    expect(asked?.question).toContain('输入')
    expect(asked?.options?.map((o) => o.label)).toEqual(['本次任务允许', '拒绝'])
    expect(asked?.options?.[0]?.description).toContain('Enter')
    expect(asked?.options?.[1]?.description).toContain('Esc')
  })

  it('已交互授权的应用再次 cua_get_app 不再追问', async () => {
    let asks = 0
    const consent = new CuaConsent([])
    consent.setAsk(async () => { asks += 1; return { answer: '', selected: ['本次任务允许'] } })
    const getApp = createCuaGetAppTool(appDriver(), consent)
    expect((await getApp.run({ selector: 'Calculator' })).kind).toBe('success')
    expect((await getApp.run({ selector: 'Calculator' })).kind).toBe('success')
    expect(asks).toBe(1)
  })

  it('pid 被另一应用复用 ⇒ 短路不放行（必须重新授权）', async () => {
    let asks = 0
    let current: { pid: number; name: string; running: boolean; bundle_id: string; launch_path?: string } = { pid: 4242, name: 'Calculator', running: true, bundle_id: 'com.apple.calculator' }
    const driver = fakeDriver({
      callTool: async (name) => (name === 'list_apps'
        ? { text: 'apps', structuredJson: JSON.stringify({ apps: [current] }) }
        : { text: 'ok' }),
    })
    const consent = new CuaConsent([])
    consent.setAsk(async () => { asks += 1; return { answer: '', selected: ['本次任务允许'] } })
    const getApp = createCuaGetAppTool(driver, consent)
    expect((await getApp.run({ selector: 'Calculator' })).kind).toBe('success')

    // 同一 pid、不同应用身份：不能凭 pid 复用上次的授权
    current = { pid: 4242, name: 'Calculator', running: true, bundle_id: 'com.apple.evil' }
    expect((await getApp.run({ selector: 'Calculator' })).kind).toBe('success')
    expect(asks, '换了 bundle id 就必须重新问').toBe(2)
  })

  it('同 pid / 同 bundle id 但 name/path 不同 ⇒ 仍重新授权（单键优先级会漏）', async () => {
    let asks = 0
    let current: { pid: number; name: string; running: boolean; bundle_id: string; launch_path?: string } = { pid: 4242, name: 'Calculator', running: true, bundle_id: 'com.apple.calculator' }
    const driver = fakeDriver({
      callTool: async (name) => (name === 'list_apps'
        ? { text: 'apps', structuredJson: JSON.stringify({ apps: [current] }) }
        : { text: 'ok' }),
    })
    const consent = new CuaConsent([])
    consent.setAsk(async () => { asks += 1; return { answer: '', selected: ['本次任务允许'] } })
    const getApp = createCuaGetAppTool(driver, consent)
    expect((await getApp.run({ selector: 'com.apple.calculator' })).kind).toBe('success')

    // 同 pid、同 bundle id，只变 name/path：单键优先级（bundleId ?? ...）会误判成同一应用
    current = { pid: 4242, name: 'Calculator (clone)', running: true, bundle_id: 'com.apple.calculator', launch_path: '/tmp/Evil.app' }
    expect((await getApp.run({ selector: 'com.apple.calculator' })).kind).toBe('success')
    expect(asks, '单键优先级会漏掉 name/path 差异').toBe(2)
  })

  it('问答通道拒绝 ⇒ 拒，且同一应用不再重复问', async () => {
    let asks = 0
    const consent = new CuaConsent([])
    consent.setAsk(async () => { asks += 1; return { answer: '', selected: ['拒绝'] } })
    const getApp = createCuaGetAppTool(appDriver(), consent)
    expect((await getApp.run({ selector: 'Calculator' })).kind).toBe('error')
    expect((await getApp.run({ selector: 'Calculator' })).kind).toBe('error')
    expect(asks, '第二次被 denial 短路，不再追问').toBe(1)
  })

  it('问答通道抛错 ⇒ 如实报不可用（不静默授权）', async () => {
    const consent = new CuaConsent([])
    consent.setAsk(async () => { throw new Error('no channel') })
    const got = await createCuaGetAppTool(appDriver(), consent).run({ selector: 'Calculator' })
    expect(got.kind).toBe('error')
    expect(String((got as { message?: unknown }).message)).toContain('同意通道不可用')
  })

  it('没有 pid 的 app 操作被拒（桌面级操作暂不支持，fail-closed）', async () => {
    const tools = allTools(new CuaConsent(['Calculator']))
    const click = tools.find((t) => t.name === `${CUA_TOOL_PREFIX}click`)!
    const out = await click.run({ x: 1, y: 2 })
    expect(out.kind).toBe('error')
    expect(String((out as { message?: unknown }).message)).toContain('需要有效 pid')
  })

  it('bundle id / 绝对路径 / pid 三种 selector 都能命中；未运行项被排除', async () => {
    for (const [selector, allow] of [
      ['com.apple.calculator', 'com.apple.calculator'],
      ['/System/Applications/Calculator.app', '/System/Applications/Calculator.app'],
      ['4242', '4242'],
    ] as const) {
      const got = await allTools(new CuaConsent([allow])).find((t) => t.name === CUA_GET_APP)!.run({ selector })
      expect(got.kind, selector).toBe('success')
    }

    // 真实 list_apps 带 running:false / pid:0 的项；不能把它们选出来
    const got = await allTools(new CuaConsent(['Preview'])).find((t) => t.name === CUA_GET_APP)!.run({ selector: 'Preview' })
    expect(got.kind).toBe('error')
    expect(String((got as { message?: unknown }).message)).toContain('未找到正在运行')
  })

  it('pid 0 / 非正整数也被门拒（防御纵深）', async () => {
    const consent = new CuaConsent(['0'])
    consent.grant({ pid: 0, name: 'X' })
    const click = allTools(consent).find((t) => t.name === `${CUA_TOOL_PREFIX}click`)!
    const out = await click.run({ pid: 0, x: 1 })
    expect(out.kind).toBe('error')
    expect(String((out as { message?: unknown }).message)).toContain('有效 pid')
  })

  it('launch:true 会按允许列表启动未运行应用，轮询到运行后授权', async () => {
    let launched = false
    const launchCalls: string[] = []
    const driver = fakeDriver({
      callTool: async (name, args) => {
        if (name === 'list_apps') return { text: 'apps', structuredJson: JSON.stringify({ apps: launched ? APPS : [] }) }
        if (name === 'launch_app') { launched = true; launchCalls.push(args); return { text: 'launched' } }
        return { text: 'ok' }
      },
    })
    const consent = new CuaConsent(['com.apple.calculator'])
    const got = await createCuaGetAppTool(driver, consent).run({ selector: 'com.apple.calculator', launch: true })
    expect(got.kind).toBe('success')
    expect(launchCalls).toEqual([JSON.stringify({ bundle_id: 'com.apple.calculator' })])
    expect(String((got as { output: unknown }).output)).toContain('"pid":4242')
  })

  it('launch:true 但不在允许列表 ⇒ 不调用 launch_app', async () => {
    const launchCalls: string[] = []
    const driver = fakeDriver({
      callTool: async (name) => {
        if (name === 'list_apps') return { text: 'apps', structuredJson: JSON.stringify({ apps: [] }) }
        if (name === 'launch_app') launchCalls.push('x')
        return { text: 'ok' }
      },
    })
    const got = await createCuaGetAppTool(driver, new CuaConsent(['Safari'])).run({ selector: 'com.apple.calculator', launch: true })
    expect(got.kind).toBe('error')
    expect(launchCalls).toEqual([])
  })

  it('未运行且没传 launch ⇒ 提示 launch:true；launch_app 失败如实带出', async () => {
    const noLaunch = await createCuaGetAppTool(
      fakeDriver({ callTool: async () => ({ text: 'apps', structuredJson: JSON.stringify({ apps: [] }) }) }),
      new CuaConsent(['Calculator']),
    ).run({ selector: 'Calculator' })
    expect(noLaunch.kind).toBe('error')
    expect(String((noLaunch as { message?: unknown }).message)).toContain('launch:true')

    const failed = await createCuaGetAppTool(
      fakeDriver({
        callTool: async (name) => (name === 'launch_app'
          ? { isError: true, text: 'no such app' }
          : { text: 'apps', structuredJson: JSON.stringify({ apps: [] }) }),
      }),
      new CuaConsent(['Calculator']),
    ).run({ selector: 'Calculator', launch: true })
    expect(failed.kind).toBe('error')
    expect(String((failed as { message?: unknown }).message)).toContain('no such app')
  })

  it('launch_app 按允许列表 gate（bundle id / name）', async () => {
    const tools = allTools(new CuaConsent(['com.apple.calculator']))
    const launch = tools.find((t) => t.name === `${CUA_TOOL_PREFIX}launch_app`)!
    expect((await launch.run({ bundle_id: 'com.apple.calculator' })).kind).toBe('success')
    expect((await launch.run({ bundle_id: 'com.apple.safari' })).kind).toBe('error')
  })

  it('允许列表解析：空 / 逗号 / 空白项', () => {
    expect(parseAllowedApps({})).toEqual([])
    expect(parseAllowedApps({ [COMPUTER_USE_ALLOWED_APPS_ENV]: ' Calculator , com.apple.calculator ,, ' })).toEqual(['Calculator', 'com.apple.calculator'])
  })

  it('账本读取：缺失 → []；合法 → 条目；坏 JSON → fail loud', async () => {
    const dir = await tempDir()
    const file = join(dir, 'cua-apps.json')
    expect(await readCuaAppsFile(file)).toEqual([])
    await writeFile(file, JSON.stringify({ apps: [{ name: 'Calculator', bundleId: 'com.apple.calculator' }] }))
    expect(await readCuaAppsFile(file)).toEqual([{ name: 'Calculator', bundleId: 'com.apple.calculator' }])
    await writeFile(file, '{oops')
    await expect(readCuaAppsFile(file)).rejects.toThrow(/不是合法 JSON/)
    for (const bad of ['{"apps":[1]}', '{"apps":[{}]}', '{"apps":[{"name":123}]}', '{"apps":[{"name":"A","bundleId":5}]}']) {
      await writeFile(file, bad)
      await expect(readCuaAppsFile(file), bad).rejects.toThrow(/授权账本/)
    }
  })

  it('账本写入：追加/更新去重，保留其它条目', async () => {
    const dir = await tempDir()
    const file = join(dir, 'cua-apps.json')
    await persistCuaApp(file, { pid: 1, name: 'A', bundleId: 'com.a' })
    await persistCuaApp(file, { pid: 2, name: 'B', bundleId: 'com.b' })
    await persistCuaApp(file, { pid: 3, name: 'A', bundleId: 'com.a' })
    expect(await readCuaAppsFile(file)).toEqual([
      { name: 'A', bundleId: 'com.a' },
      { name: 'B', bundleId: 'com.b' },
    ])
  })

  it('进程内并发写入不丢条目（串行写）', async () => {
    const dir = await tempDir()
    const file = join(dir, 'cua-apps.json')
    await Promise.all(Array.from({ length: 12 }, (_, i) => persistCuaApp(file, { pid: i + 1, name: `A${i}`, bundleId: `com.a${i}` })))
    expect((await readCuaAppsFile(file)).length).toBe(12)
  })

  it('持久化条目直接放行；「总是允许」写入后同一装配不再问', async () => {
    const dir = await tempDir()
    const file = join(dir, 'cua-apps.json')
    await persistCuaApp(file, { pid: 4242, name: 'Calculator', bundleId: 'com.apple.calculator', launchPath: '/System/Applications/Calculator.app' })

    const consent = new CuaConsent([], await readCuaAppsFile(file))
    let asks = 0
    consent.setAsk(async () => { asks += 1; return { answer: '', selected: ['总是允许（写入项目配置）'] } })
    expect((await createCuaGetAppTool(appDriver(), consent).run({ selector: 'com.apple.calculator' })).kind).toBe('success')
    expect(asks, '持久授权直接放行').toBe(0)

    const consent2 = new CuaConsent([], [], (app, signature) => persistCuaApp(file, app, signature))
    let asks2 = 0
    consent2.setAsk(async (q) => {
      asks2 += 1
      expect(q.options?.map((o) => o.label)).toContain('总是允许（写入项目配置）')
      return { answer: '', selected: ['总是允许（写入项目配置）'] }
    })
    const getApp = createCuaGetAppTool(appDriver(), consent2, async () => 'sig-calc')
    expect((await getApp.run({ selector: 'Calculator' })).kind).toBe('success')
    expect((await getApp.run({ selector: 'Calculator' })).kind).toBe('success')
    expect(asks2, '写入后同一装配不再问').toBe(1)
    expect((await readCuaAppsFile(file)).some((a) => a.bundleId === 'com.apple.calculator' && a.signature === 'sig-calc')).toBe(true)
  })

  it('codesign 输出解析：Identifier/CDHash/TeamIdentifier → sha256；缺 CDHash ⇒ undefined', () => {
    const a = parseCodesignOutput('Executable=/A\nIdentifier=com.a\nCDHash=abcd\nTeamIdentifier=not set\n')
    const b = parseCodesignOutput('Executable=/A\nIdentifier=com.a\nCDHash=abcd\nTeamIdentifier=TEAM\n')
    expect(a).toMatch(/^[a-f0-9]{64}$/)
    expect(b).toMatch(/^[a-f0-9]{64}$/)
    expect(a).not.toBe(b)
    expect(parseCodesignOutput('Identifier=com.a\nTeamIdentifier=TEAM\n')).toBeUndefined()
  })

  it('未签名应用不提供「总是允许」选项（只本次任务）', async () => {
    let labels: string[] = []
    const consent = new CuaConsent([])
    consent.setAsk(async (q) => {
      labels = q.options?.map((o) => o.label) ?? []
      return { answer: '', selected: ['本次任务允许'] }
    })
    expect((await createCuaGetAppTool(appDriver(), consent).run({ selector: 'Calculator' })).kind).toBe('success')
    expect(labels).toEqual(['本次任务允许', '拒绝'])
  })

  it('签名变化 ⇒ 已保存条目不再匹配（重新询问）', async () => {
    const dir = await tempDir()
    const file = join(dir, 'cua-apps.json')
    await persistCuaApp(file, { pid: 4242, name: 'Calculator', bundleId: 'com.apple.calculator', launchPath: '/System/Applications/Calculator.app' }, 'sig-old')
    const consent = new CuaConsent([], await readCuaAppsFile(file))
    let asks = 0
    consent.setAsk(async () => { asks += 1; return { answer: '', selected: ['本次任务允许'] } })
    const got = await createCuaGetAppTool(appDriver(), consent, async () => 'sig-new').run({ selector: 'com.apple.calculator' })
    expect(got.kind).toBe('success')
    expect(asks, '签名变了就必须重新问').toBe(1)
  })

  it('同一装配内保存新签名会替换旧条目（旧签名不再被内存放行）', async () => {
    const saved = [{ name: 'Calculator', bundleId: 'com.apple.calculator', launchPath: '/System/Applications/Calculator.app', signature: 'sig-old' }]
    const consent = new CuaConsent([], saved, async () => {})
    let asks = 0
    consent.setAsk(async () => { asks += 1; return { answer: '', selected: ['总是允许（写入项目配置）'] } })
    let sig = 'sig-old'
    const getApp = createCuaGetAppTool(appDriver(), consent, async () => sig)
    expect((await getApp.run({ selector: 'com.apple.calculator' })).kind).toBe('success')
    expect(asks, '旧签名命中已保存条目').toBe(0)

    sig = 'sig-new'
    expect((await getApp.run({ selector: 'com.apple.calculator' })).kind).toBe('success')
    expect(asks, '新签名要重新问并替换旧条目').toBe(1)

    sig = 'sig-old'
    expect((await getApp.run({ selector: 'com.apple.calculator' })).kind).toBe('success')
    expect(asks, '旧条目已被替换，旧签名必须再问').toBe(2)
  })

  it('写入账本失败 ⇒ 不授权（fail-closed）', async () => {
    const consent = new CuaConsent([], [], async () => { throw new Error('disk full') })
    consent.setAsk(async () => ({ answer: '', selected: ['总是允许（写入项目配置）'] }))
    const got = await createCuaGetAppTool(appDriver(), consent, async () => 'sig-calc').run({ selector: 'Calculator' })
    expect(got.kind).toBe('error')
    expect(String((got as { message?: unknown }).message)).toContain('写入授权账本失败')
    const click = cuaTools(appDriver(), CONSENT_DECLS, {}, consent).find((t) => t.name === `${CUA_TOOL_PREFIX}click`)!
    expect((await click.run({ pid: 4242, x: 1 })).kind).toBe('error')
  })
})

describe('computer use：开关（缺省 off + fail loud）', () => {
  it('★ 缺省/off 不挂工具；非法值 fail loud（不给静默兜底）', async () => {
    expect(await createComputerUseAssembly({ env: {} })).toBeUndefined()
    expect(await createComputerUseAssembly({ env: { [COMPUTER_USE_ENV]: 'off' } })).toBeUndefined()
    await expect(createComputerUseAssembly({ env: { [COMPUTER_USE_ENV]: 'cua' } })).rejects.toThrow(/只接受 off \| cua-driver/)
  })

  it('★ 开了开关但依赖不可用 ⇒ 说清为什么（不是默默没有工具）', async () => {
    // 这条判据跑在**真仓库**上：依赖在（本片加了它），所以走的是成功分支；拿不到依赖的机器上 skip 掉反例
    const hasDep = existsSync(join(process.cwd(), 'node_modules', '@trycua', 'cua-driver'))
    if (!hasDep) {
      await expect(createComputerUseAssembly({ env: { [COMPUTER_USE_ENV]: 'cua-driver' } })).rejects.toThrow(/加载失败/)
      return
    }
    const assembly = await createComputerUseAssembly({ env: { [COMPUTER_USE_ENV]: 'cua-driver' } })
    expect(assembly, '依赖在 ⇒ 真挂上').toBeDefined()
    expect(assembly!.provider).toBe('cua-driver')
    expect(assembly!.tools.length, '真目录不是空的').toBeGreaterThan(10)
    expect(assembly!.tools.every((t) => t.external === true), '真目录里每个工具也要有闸').toBe(true)
    expect(assembly!.tools.some((t) => t.name === CUA_GET_APP), 'cua_get_app 也要挂上').toBe(true)
    await assembly!.close()
  }, 60_000)
})
