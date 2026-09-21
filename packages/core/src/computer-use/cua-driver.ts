/**
 * computer use 的**原生提供方**（spec/mcp-client.md 演进节 + TODO.md 的 computer use 取源）：
 * 把上游 Cua Driver 的原生 SDK 挂成我们的工具面。
 *
 * **为什么是「接一个上游驱动」而不是自己实现桌面控制**（三家实读，2026-09-18）：
 * dsh 的 `dsh-computer-use` 只做「**一个能力位、一个提供方**」的接缝（`ctx.computerUse.register(name)`，
 * 重复注册即失败），工具与指引全归提供方；codex 没有等价能力位，它把 PTY/命令收在
 * `ToolOrchestrator` 那一处。我们照 dsh 的分工：**接缝在装配处（一个 env 开关），实现全在这个文件**。
 *
 * **形状**（对齐上游 Cua Driver 0.28.x 的原生 SDK）：
 * - `CuaDriver.create()` 是**同进程**运行时（不启 daemon、不落 socket）；
 * - `listToolsJson()` 给 JSON 目录（`{name, description, inputSchema, annotations{readOnlyHint,…},
 *   capabilities, risk{class,enforcement}}`）；`callTool(name, argsJson)` 是泛化调用面；
 * - 结果是 `{text, images:[{mimeType, dataBase64}], structuredJson, isError, errorCode, degraded,…}`。
 *
 * **门（这一片最要紧的部分）**：每个工具的声明都是 `external: true` + `readOnly` 取上游的
 * `annotations.readOnlyHint`。`external` 让 policy 那条既有门生效——受限档（read-only/workspace）
 * **ask**、plan 模式 **deny**；危险档照常放行。**桌面控制必须有闸**：它能点你的窗口、读你的屏幕，
 * 而这正是我们能给它的最接近「正确的门」的东西（真边界仍是 macOS 的 TCC 权限，那归驱动与用户）。
 *
 * **截图**：模型这一版**看不到图**（图像分片还没接，见 spec/mcp-client.md 演进节），所以图**落盘**，
 * 文本里给路径与体积，并**如实写明「不给模型看」**——与 MCP 那条非文本块处置**同一套语义与上限**
 * （直接复用 `mcp/blocks.ts` 的 `describeBlocks`，不另写一份）。
 *
 * **降级如实记**：环境不满足时（没装原生依赖、macOS 权限没给）`health_report` 会报 `degraded`，
 * 结果里原样带出来；`loadCuaDriver()` 拿不到依赖就返回 null（同 `loadPty` 的处置），
 * 装配层据此**不挂任何工具**（而不是挂一堆必然报错的空壳）。
 */
import type { Tool, ToolOutcome } from '../agent/tool.ts'
import { describeBlocks, type McpContentBlock } from '../mcp/blocks.ts'

/** 工具名前缀（namespace：与内建工具、MCP 工具都不会撞）。 */
export const CUA_TOOL_PREFIX = 'cua_driver__'

/** 装配开关的 env 键（**缺省 off**：桌面控制是偏好，不是正确性——对齐上游「两个提供方都不缺省开」）。 */
export const COMPUTER_USE_ENV = 'DALUO_COMPUTER_USE'

/** 支持的提供方名（目前只有上游这一个原生 SDK）。 */
export type ComputerUseProvider = 'cua-driver'

/** 目录声明（只取我们读得到的字段）。 */
export interface CuaToolDecl {
  name: string
  description?: string
  inputSchema?: Record<string, unknown>
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; openWorldHint?: boolean; idempotentHint?: boolean }
  capabilities?: string[]
  risk?: { class?: string; enforcement?: string; operation_sensitive?: boolean }
}

/** 一次调用的结果（上游 `callTool` 的产物，只声明我们要用的字段）。 */
export interface CuaToolResult {
  text?: string
  images?: { mimeType?: string; dataBase64?: string }[]
  structuredJson?: unknown
  isError?: boolean
  errorCode?: string
  degraded?: boolean
  verification?: unknown
}

/** SDK 面（我们用到的那几个方法；注入给判据换成假的）。 */
export interface CuaDriverLike {
  listToolsJson(): Promise<string>
  callTool(name: string, argumentsJson: string): Promise<CuaToolResult>
  currentPermissions?(): unknown
  shutdown?(): Promise<void>
  uniffiDestroy?(): void
}

export interface CuaDriverHandle {
  driver: CuaDriverLike
  /** 原生依赖的版本（来自 SDK 的 health 文本或 package.json；拿不到就不写）。 */
  version?: string
  /** macOS 权限探针（只读、**不请求**）：`{accessibility, screenRecording}`；非 darwin 或拿不到就是 undefined。 */
  permissionStatus?: { accessibility: boolean; screenRecording: boolean }
}

/**
 * 懒加载原生依赖（同 `loadPty` 的纪律）：拿不到就 null，**不抛**。
 *
 * **必须用动态 `import()`，不能用 `createRequire`**：这个包是 **ESM-only**（`exports` 里没有
 * `require` 条件）⇒ `require('@trycua/cua-driver')` 报 `ERR_PACKAGE_PATH_NOT_EXPORTED`（判据当场抓到）。
 * 命名空间形状也要按 ESM 走：真正的导出挂在 `default` 上（与 `@xterm/headless` 那次同款坑）。
 * 为什么懒：原生 addon 在这个进程里加载会带句柄（xterm 那次踩过），且多数进程根本不用这个能力。
 */
export async function loadCuaDriver(): Promise<CuaDriverHandle | null> {
  try {
    const mod = (await import('@trycua/cua-driver')) as unknown as {
      cua_driver_sdk?: CuaDriverNamespace
      default?: { cua_driver_sdk?: CuaDriverNamespace }
    }
    const sdk = mod.cua_driver_sdk ?? mod.default?.cua_driver_sdk
    const factory = sdk?.CuaDriver
    if (factory === undefined) return null
    const driver = factory.create(undefined)
    // 权限探针：**只读**（`currentMacOsPermissionStatus` 不会弹系统框；请求是另一个 API，我们不调）
    let permissionStatus: { accessibility: boolean; screenRecording: boolean } | undefined
    try {
      const probe = sdk?.currentMacOsPermissionStatus
      const raw = typeof probe === 'function' ? (probe() as { accessibility?: boolean; screenRecording?: boolean }) : undefined
      if (raw !== undefined && typeof raw.accessibility === 'boolean' && typeof raw.screenRecording === 'boolean') {
        permissionStatus = { accessibility: raw.accessibility, screenRecording: raw.screenRecording }
      }
    } catch {
      permissionStatus = undefined // 探针失败不影响目录发现（如实缺省）
    }
    return { driver, ...(permissionStatus === undefined ? {} : { permissionStatus }) }
  } catch {
    return null
  }
}

/** 原生 SDK 的命名空间（只声明我们用到的那几个）。 */
interface CuaDriverNamespace {
  CuaDriver?: { create(options: unknown): CuaDriverLike }
  currentMacOsPermissionStatus?: () => unknown
}

/** 读目录（解析失败 → 抛：目录坏掉时宁可让装配 fail loud，也不挂一堆猜出来的工具）。 */
export async function listCuaTools(driver: CuaDriverLike): Promise<CuaToolDecl[]> {
  const parsed = JSON.parse(await driver.listToolsJson()) as { tools?: CuaToolDecl[] } | CuaToolDecl[]
  const tools = Array.isArray(parsed) ? parsed : (parsed.tools ?? [])
  return tools.filter((t) => typeof t.name === 'string' && t.name !== '')
}

/** 工具描述里的人话标记（模型据此判断这一步有多重）。 */
function riskMarker(decl: CuaToolDecl): string {
  const marks: string[] = []
  marks.push(decl.annotations?.readOnlyHint === true ? '只读' : '会改世界')
  if (decl.annotations?.destructiveHint === true) marks.push('破坏性')
  if (decl.risk?.class !== undefined) marks.push(`风险档 ${decl.risk.class}`)
  return `[${marks.join('·')}]`
}

/** 结果 → 我们的 ToolOutcome：文本 + 图片落盘说明 + 降级/错误如实带出。 */
export function outcomeOfResult(res: CuaToolResult, artifacts: { dir?: string; base?: string }): ToolOutcome {
  const parts: string[] = []
  if (typeof res.text === 'string' && res.text !== '') parts.push(res.text)
  // 图片：与 MCP 非文本块**同一套处置**（落盘 + 说明 + 上限），不另写一份
  const images: McpContentBlock[] = (res.images ?? []).map((img) => ({
    type: 'image',
    data: img.dataBase64 ?? '',
    mimeType: img.mimeType ?? 'image/unknown',
  }))
  const described = describeBlocks(images, artifacts)
  parts.push(...described.lines)
  if (res.degraded === true) parts.push('（驱动自报 degraded：能力不完整，见 health_report）')
  if (res.errorCode !== undefined && res.errorCode !== '') parts.push(`（errorCode=${res.errorCode}）`)
  const output = parts.filter((s) => s !== '').join('\n') || '(无输出)'
  if (res.isError === true) return { kind: 'error', message: output }
  // 落盘成功的那几张把**引用**带出去：请求侧据此把图附给声明了视觉的模型（spec/mcp-client.md 演进节）。
  // isError 一律不带（错误分支只给文本：模型该先处理错误，而不是先看图）。
  return described.images.length > 0 ? { kind: 'success', output, images: described.images } : { kind: 'success', output }
}

/**
 * 把目录包成我们的工具（每个工具一个）。
 * **声明**：`readOnly` 取上游 `readOnlyHint`；**一律 `external: true`**（桌面/浏览器都在这台机器之外
 * 的世界里——policy 那条 external 门就是它的权限档）。
 */
export function cuaTools(driver: CuaDriverLike, decls: readonly CuaToolDecl[], artifacts: { dir?: string; base?: string }): Tool[] {
  return decls.map((decl) => ({
    name: `${CUA_TOOL_PREFIX}${decl.name}`,
    readOnly: decl.annotations?.readOnlyHint === true,
    external: true,
    description:
      `${decl.description ?? decl.name}\n${riskMarker(decl)}` +
      `（computer use：驱动本机桌面。截图会落盘但**本版本不给模型看**，要判断界面请看 get_accessibility_tree / get_window_state 的文本树）`,
    parameters: decl.inputSchema ?? { type: 'object', properties: {} },
    present: () => ({ title: `桌面：${decl.name}`, kind: 'computer-use' }),
    async run(input): Promise<ToolOutcome> {
      try {
        const res = await driver.callTool(decl.name, JSON.stringify(input ?? {}))
        return outcomeOfResult(res, { ...artifacts, base: `${artifacts.base ?? 'cua'}-${decl.name}-${Date.now()}` })
      } catch (error) {
        return { kind: 'error', message: `cua-driver 调用失败：${error instanceof Error ? error.message : String(error)}` }
      }
    },
  }))
}

export interface ComputerUseAssembly {
  tools: Tool[]
  /** 提供方名（一个装配只挂一个——对齐 dsh 的「一个能力位一个提供方」）。 */
  provider: ComputerUseProvider
  /** 权限探针结果（只读；macOS 上两个权限没给时，截图与输入会失败而**不是**静默降级）。 */
  permissionStatus?: { accessibility: boolean; screenRecording: boolean }
  close(): Promise<void>
}

/**
 * 装配（**唯一入口**）：env 开关 + 原生依赖可用性都满足才挂工具。
 *
 * 缺省 `off`（对齐上游「两个提供方都不缺省开」）：`DALUO_COMPUTER_USE=cua-driver` 才开；
 * 写了别的值 → **fail loud**（同 `DALUO_PLAN_MODE` 的处置：静默兜底会让「我明明设了」变成悬案）。
 */
export async function createComputerUseAssembly(input: {
  env: NodeJS.ProcessEnv | Record<string, string | undefined>
  artifactDir?: string
}): Promise<ComputerUseAssembly | undefined> {
  const raw = input.env[COMPUTER_USE_ENV]
  const setting = raw === undefined || raw.trim() === '' ? 'off' : raw.trim()
  if (setting === 'off') return undefined
  if (setting !== 'cua-driver') {
    throw new Error(`${COMPUTER_USE_ENV} 非法：'${raw}' —— 只接受 off | cua-driver`)
  }
  const handle = await loadCuaDriver()
  if (handle === null) {
    // 开了开关却拿不到原生依赖：**说清为什么**，而不是默默没有工具（否则是「配了没生效」的悬案）
    throw new Error(`${COMPUTER_USE_ENV}=cua-driver 但原生依赖 @trycua/cua-driver 加载失败（没装？平台二进制缺？）`)
  }
  const decls = await listCuaTools(handle.driver)
  const tools = cuaTools(handle.driver, decls, { ...(input.artifactDir === undefined ? {} : { dir: input.artifactDir }), base: 'cua' })
  return {
    tools,
    provider: 'cua-driver',
    ...(handle.permissionStatus === undefined ? {} : { permissionStatus: handle.permissionStatus }),
    close: async () => {
      try {
        await handle.driver.shutdown?.()
      } finally {
        handle.driver.uniffiDestroy?.()
      }
    },
  }
}
