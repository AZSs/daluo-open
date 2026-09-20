import { existsSync } from 'node:fs'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { createPolicy } from '../../src/agent/policy.ts'
import { toolMetaOf } from '../../src/agent/tool-dispatch.ts'
import {
  COMPUTER_USE_ENV,
  CUA_TOOL_PREFIX,
  createComputerUseAssembly,
  cuaTools,
  listCuaTools,
  outcomeOfResult,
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
 * 2. **截图不静默丢**：图片走 MCP 那套同语义处置（落盘 + 说明 + 上限），且**如实说模型看不到**；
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
    const tools = cuaTools(fakeDriver(), DECLS, {})
    expect(tools.map((t) => t.name)).toEqual([`${CUA_TOOL_PREFIX}list_apps`, `${CUA_TOOL_PREFIX}click`])
    expect(tools.every((t) => t.external === true), '全部 tool 都声明 external').toBe(true)
    expect(tools[0]!.readOnly, 'list_apps：上游 readOnlyHint=true ⇒ 只读').toBe(true)
    expect(tools[1]!.readOnly).toBe(false)
    // 声明进 meta（甲那次活体抓到的接线问题，这里一开始就钉住）
    const meta = toolMetaOf(tools[1]!)
    expect(meta?.external, 'external 必须出现在 meta 里（policy 读的是它）').toBe(true)
    expect(tools[1]!.description, '描述里要带上风险标记，模型才知道这一步多重').toContain('会改世界')
    expect(tools[1]!.description, '并如实说模型看不到截图').toContain('不给模型看')
  })

  it('★ 真过 policy：external ⇒ 受限档 ask、plan deny、危险档 allow', () => {
    const tool = cuaTools(fakeDriver(), DECLS, {})[1]!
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
  it('★ 图片落盘且字节一致；文本里如实写「不给模型看」+ 路径 + 体积', async () => {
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
    const tool = cuaTools(fakeDriver({ callTool: async (name, args) => { seen.push({ name, args }); return { text: 'done' } } }), DECLS, {})[1]!
    const out = await tool.run({ x: 12 })
    expect(out.kind).toBe('success')
    expect(seen).toEqual([{ name: 'click', args: JSON.stringify({ x: 12 }) }])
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
    await assembly!.close()
  }, 60_000)
})
