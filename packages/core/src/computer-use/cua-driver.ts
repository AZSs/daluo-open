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
 * - 结果是 `{text, images:[{mimeType, dataBase64}], structuredJson, action, verification, isError, errorCode, degraded,…}`
 *   （`structuredJson` 在上游类型里是**字符串**，不是对象——透传时不能二次 JSON 编码）。
 *
 * **门（这一片最要紧的部分）**：每个工具的声明都是 `external: true` + `readOnly` 取上游的
 * `annotations.readOnlyHint`。`external` 让 policy 那条既有门生效——受限档（read-only/workspace）
 * **ask**、plan 模式 **deny**；危险档照常放行。**桌面控制必须有闸**：它能点你的窗口、读你的屏幕，
 * 而这正是我们能给它的最接近「正确的门」的东西（真边界仍是 macOS 的 TCC 权限，那归驱动与用户）。
 *
 * **应用级同意（2026-10-19）**：raw 工具面没有上游的 `appHandle` 对象，所以用 `cua_get_app` +
 * 允许列表 `DALUO_COMPUTER_USE_ALLOWED_APPS` 做等价物：先选应用、再授权 pid；没有 pid 的
 * app 操作一律拒（桌面级操作暂不支持）。缺省允许列表为空 ⇒ **任何应用都不授权（fail-closed）**。
 *
 * **截图**：图**落盘**并交出引用（与 MCP 非文本块**同一套** `describeBlocks` 语义与上限）；
 * 请求侧 `planToolImages` 按模型是否声明视觉决定附不附——所以文本只如实写「图存到哪」，
 * 不写「模型看不看得到」这种会随路由变化的断言（spec/mcp-client.md 演进节，2026-09-20 契约翻面）。
 *
 * **降级如实记**：环境不满足时（没装原生依赖、macOS 权限没给）`health_report` 会报 `degraded`，
 * 结果里原样带出来；`loadCuaDriver()` 拿不到依赖就返回 null（同 `loadPty` 的处置），
 * 装配层据此**不挂任何工具**（而不是挂一堆必然报错的空壳）。
 */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import type { Tool, ToolOutcome } from '../agent/tool.ts'
import type { AskQuestion } from '../agent/tools/ask-user-question.ts'
import { 原子写文件, 串行写 } from '../agent/tools/atomic-write.ts'
import { describeBlocks, type McpContentBlock } from '../mcp/blocks.ts'

/** 工具名前缀（namespace：与内建工具、MCP 工具都不会撞）。单一来源在 `agent/tools/names.ts`。 */
export { CUA_TOOL_PREFIX } from '../agent/tools/names.ts'
import { CUA_TOOL_PREFIX } from '../agent/tools/names.ts'

/** 装配开关的 env 键（**缺省 off**：桌面控制是偏好，不是正确性——对齐上游「两个提供方都不缺省开」）。 */
export const COMPUTER_USE_ENV = 'DALUO_COMPUTER_USE'

/** 允许操作的应用（逗号分隔：名称 / bundle id / 绝对路径 / pid）。**缺省空 ⇒ 不授权任何应用**。 */
export const COMPUTER_USE_ALLOWED_APPS_ENV = 'DALUO_COMPUTER_USE_ALLOWED_APPS'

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

/** 一个运行中的应用（`list_apps` 的 `AppInfo` 子集）。 */
export interface CuaAppInfo {
  pid: number
  name: string
  bundleId?: string
  launchPath?: string
  /** 本次选择时探到的签名 digest（不来自 `list_apps`，由 `cua_get_app` 附加）。 */
  signature?: string
}

/** 允许列表：逗号分隔的 selector；空白项丢掉。 */
export function parseAllowedApps(env: NodeJS.ProcessEnv | Record<string, string | undefined>): string[] {
  const raw = env[COMPUTER_USE_ALLOWED_APPS_ENV]
  if (raw === undefined) return []
  return raw.split(',').map((s) => s.trim()).filter((s) => s !== '')
}

/** `codesign -dv --verbose=4` 的输出解析：Identifier + CDHash（+ TeamIdentifier）→ sha256。 */
export function parseCodesignOutput(stderr: string): string | undefined {
  const field = (name: string): string | undefined => {
    const line = stderr.split('\n').find((l) => l.startsWith(`${name}=`))
    return line?.slice(name.length + 1).trim()
  }
  const identifier = field('Identifier')
  const cdhash = field('CDHash')
  if (identifier === undefined || identifier === '' || cdhash === undefined || cdhash === '') return undefined
  const teamRaw = field('TeamIdentifier')
  const team = teamRaw === undefined || teamRaw === 'not set' ? '' : teamRaw
  return createHash('sha256').update(`${identifier}\n${team}\n${cdhash}`).digest('hex')
}

const 执行文件 = promisify(execFile)

/**
 * macOS 应用的签名身份（只读探针）：`codesign -dv --verbose=4 <launchPath>`。
 * 未签名 / 非 macOS / 探针失败 ⇒ undefined（调用方据此**不提供**持久化授权，只允许本次任务）。
 * 不缓存：避免进程级可变状态；选择应用是低频动作。
 */
export async function probeMacAppSignature(app: CuaAppInfo): Promise<string | undefined> {
  if (process.platform !== 'darwin') return undefined
  const path = app.launchPath
  if (path === undefined || !path.startsWith('/')) return undefined
  try {
    const { stderr } = await 执行文件('/usr/bin/codesign', ['-dv', '--verbose=4', path], { timeout: 5000 })
    return parseCodesignOutput(stderr)
  } catch {
    return undefined
  }
}

/** 持久化授权账本里的条目（没有 pid：跨进程/重启后按身份匹配）。 */
export interface CuaSavedApp {
  name: string
  bundleId?: string
  launchPath?: string
  /** macOS 签名身份 digest（`codesign` 的 Identifier + TeamIdentifier + CDHash）；未签名没有。 */
  signature?: string
}

/** 项目级授权账本文件名（`<cwd>/.daluo/cua-apps.json`）。 */
export const CUA_APPS_FILE = 'cua-apps.json'

/** 读项目级授权账本：缺失 ⇒ 空；坏 JSON / 形状不对 ⇒ fail loud（配置坏了不静默失效）。 */
export async function readCuaAppsFile(file: string): Promise<CuaSavedApp[]> {
  let raw: string
  try {
    raw = await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error(`computer use 授权账本不是合法 JSON：${file}`)
  }
  const apps = (parsed as { apps?: unknown } | undefined)?.apps
  if (!Array.isArray(apps)) throw new Error(`computer use 授权账本缺少 apps 数组：${file}`)
  return apps.map((a, i) => {
    const r = a as Record<string, unknown>
    if (r === null || typeof r !== 'object' || Array.isArray(r)) throw new Error(`computer use 授权账本 apps[${i}] 须为对象：${file}`)
    const name = r.name
    const bundleId = r.bundleId
    const launchPath = r.launchPath
    const signature = r.signature
    if (typeof name !== 'string' || name === '') throw new Error(`computer use 授权账本 apps[${i}].name 须为非空字符串：${file}`)
    if (bundleId !== undefined && typeof bundleId !== 'string') throw new Error(`computer use 授权账本 apps[${i}].bundleId 须为字符串：${file}`)
    if (launchPath !== undefined && typeof launchPath !== 'string') throw new Error(`computer use 授权账本 apps[${i}].launchPath 须为字符串：${file}`)
    if (signature !== undefined && typeof signature !== 'string') throw new Error(`computer use 授权账本 apps[${i}].signature 须为字符串：${file}`)
    return {
      name,
      ...(bundleId === undefined ? {} : { bundleId }),
      ...(launchPath === undefined ? {} : { launchPath }),
      ...(signature === undefined ? {} : { signature }),
    }
  })
}

/** 追加/更新一条授权：**进程内串行 + 原子写**；同 name/bundle id/路径的旧条目不重复。跨进程并发不保证（见 spec）。 */
export async function persistCuaApp(file: string, app: CuaAppInfo, signature?: string): Promise<void> {
  const 条目: CuaSavedApp = {
    name: app.name,
    ...(app.bundleId === undefined ? {} : { bundleId: app.bundleId }),
    ...(app.launchPath === undefined ? {} : { launchPath: app.launchPath }),
    ...(signature === undefined ? {} : { signature }),
  }
  const key = (x: CuaSavedApp): string => [x.name, x.bundleId ?? '', x.launchPath ?? ''].join('\0').toLowerCase()
  await 串行写(file, async () => {
    const apps = await readCuaAppsFile(file)
    const idx = apps.findIndex((a) => key(a) === key(条目))
    const next = idx >= 0 ? apps.map((a, i) => (i === idx ? 条目 : a)) : [...apps, 条目]
    await 原子写文件(file, `${JSON.stringify({ apps: next }, null, 2)}\n`)
  })
}

/**
 * 应用同意的**已授权集合**（一个装配/会话一份）。
 *
 * 与上游 `ApplicationAccess` 的分工：上游有 `userQuestions` 通道做首次询问 + 持久化账本；
 * 本仓有**配置允许列表**（`DALUO_COMPUTER_USE_ALLOWED_APPS`）与**可选的问答通道**（chat/TUI）：
 * `cua_get_app` 先查允许列表，不在列表且通道在场时问「本次任务允许/拒绝」；拒绝按 app identity
 * 记入本次装配。**缺省允许列表为空且无通道 ⇒ 什么都不授权**（不是静默放行）。
 */
export class CuaConsent {
  private readonly granted = new Map<number, CuaAppInfo>()
  private readonly allowed: readonly string[]
  private readonly saved: CuaSavedApp[]
  private readonly persist?: (app: CuaAppInfo, signature?: string) => Promise<void>
  private readonly denied = new Set<string>()
  private askChannel?: AskQuestion
  // 不用构造器参数属性：本仓运行时是 Node strip-only（`erasableSyntaxOnly`），参数属性不可擦除。
  constructor(allowed: readonly string[], saved: readonly CuaSavedApp[] = [], persist?: (app: CuaAppInfo, signature?: string) => Promise<void>) {
    this.allowed = allowed
    this.saved = [...saved]
    this.persist = persist
  }

  /** 装配方在**有问答通道**时接上；没有就只剩配置允许列表。 */
  setAsk(ask: AskQuestion | undefined): void { this.askChannel = ask }
  getAsk(): AskQuestion | undefined { return this.askChannel }

  /** 配置是否允许这个应用（名称 / bundle id / 路径 / pid 任一**精确**命中，大小写不敏感）。 */
  allows(app: CuaAppInfo, signature?: string): boolean {
    const candidates = [app.name, app.bundleId, app.launchPath, String(app.pid)]
      .filter((v): v is string => typeof v === 'string' && v !== '')
      .map((v) => v.toLowerCase())
    return this.allowed.some((a) => candidates.includes(a.toLowerCase()))
      || this.saved.some((s) => this.matchesSaved(app, s, signature))
  }

  /** `launch_app` 只有 selector（bundle id / name），没有 pid。 */
  allowsSelector(selector: string): boolean {
    const s = selector.trim().toLowerCase()
    return s !== '' && this.allowed.some((a) => a.toLowerCase() === s)
  }

  private key(app: CuaAppInfo): string {
    return (app.bundleId ?? app.launchPath ?? app.name).toLowerCase()
  }

  /** 用户拒绝过的应用（按 bundle id / 路径 / 名称；同一次装配内不再追问）。 */
  isDenied(app: CuaAppInfo): boolean { return this.denied.has(this.key(app)) }
  deny(app: CuaAppInfo): void { this.denied.add(this.key(app)) }

  /** 按 pid 查已授权应用；调用方还要用 `sameApp` 核对身份，防 pid 被另一应用复用。 */
  grantedApp(pid: number): CuaAppInfo | undefined { return this.granted.get(pid) }
  /**
   * 身份核对**逐字段**比较（bundle id / 路径 / 名称）：字段的存在性与值都必须一致。
   * 不能只比优先级最高的那个——同 bundle id 但路径/名称不同的二进制仍可能是另一个应用。
   */
  sameApp(a: CuaAppInfo, b: CuaAppInfo): boolean {
    for (const field of ['bundleId', 'launchPath', 'name', 'signature'] as const) {
      if (a[field]?.toLowerCase() !== b[field]?.toLowerCase()) return false
    }
    return true
  }

  canPersist(): boolean { return this.persist !== undefined }

  /** 写入项目级账本（仅「总是允许」走这里）；失败向上抛，调用方**不授权**。 */
  async save(app: CuaAppInfo, signature?: string): Promise<void> {
    if (this.persist === undefined) throw new Error('没有可写的授权账本')
    await this.persist(app, signature)
    const 条目: CuaSavedApp = {
      name: app.name,
      ...(app.bundleId === undefined ? {} : { bundleId: app.bundleId }),
      ...(app.launchPath === undefined ? {} : { launchPath: app.launchPath }),
      ...(signature === undefined ? {} : { signature }),
    }
    const idx = this.saved.findIndex((s) => this.sameSavedIdentity(app, s))
    if (idx >= 0) this.saved[idx] = 条目
    else this.saved.push(条目)
  }

  /**
   * 持久化条目的匹配：**保存时记录了的字段**必须一致；没记录的不要求
   * （跨重启时 `list_apps` 可能少给 launchPath 等字段）。与 `sameApp` 的严格全字段不同：
   * 那个用于「同一次装配里 pid 复用」，这个用于「用户明确保存过的授权」。
   */
  private matchesSaved(app: CuaAppInfo, saved: CuaSavedApp, signature?: string): boolean {
    return this.sameSavedIdentity(app, saved)
      && (saved.signature === undefined || signature === saved.signature)
  }

  /** 只比身份字段（不含签名）：保存新签名时用它找到同一条目并**替换**，不留旧签名。 */
  private sameSavedIdentity(app: CuaAppInfo, saved: CuaSavedApp): boolean {
    for (const field of ['bundleId', 'launchPath', 'name'] as const) {
      const sv = saved[field]
      if (sv === undefined) continue
      const av = app[field]
      if (av === undefined || av.toLowerCase() !== sv.toLowerCase()) return false
    }
    return true
  }

  grant(app: CuaAppInfo): void { this.granted.set(app.pid, app) }
  isGranted(pid: number): boolean { return this.granted.has(pid) }
}

/** 一次调用的结果（上游 `callTool` 的产物，只声明我们要用的字段）。 */
export interface CuaToolResult {
  text?: string
  images?: { mimeType?: string; dataBase64?: string }[]
  structuredJson?: unknown
  /** 动作语义（effect/route/delivery/evidence/escalation）：成功只代表 dispatched，不代表 verified。 */
  action?: unknown
  isError?: boolean
  errorCode?: string
  degraded?: boolean
  /** 验证状态（上游 `VerifyStateOutput`）。 */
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

/**
 * 上游 `ToolResult.action` / `verification` 里含 **bigint**（`VerifyStateOutput.elapsedMs` / `samples`、
 * `PredicateOutcome.index` 都是 `bigint`）。`JSON.stringify` 对 bigint 直接抛 TypeError ⇒ 整次工具调用
 * 会被 catch 成 error，连 `text` / `action` 一起丢。统一用这个序列化：bigint 转十进制字符串
 * （超出 Number 安全范围也不丢精度），其余照常。`structuredJson` 在上游已是字符串，不走这里。
 */
function jsonSafe(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => (typeof v === 'bigint' ? v.toString() : v))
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
  // 结构化结果（raw getState 的 snapshotId、窗口操作的 windowId 等）此前整块丢掉 ⇒ 模型拿不到
  // 后续动作要用的寻址依据。上游类型里它是**字符串**（已序列化）——字符串原样透传，别二次编码；
  // 对象形态（假 driver/其它提供方）才 stringify。超限交给统一结果预算。
  if (res.structuredJson !== undefined) {
    const 结构化 = typeof res.structuredJson === 'string' ? res.structuredJson : jsonSafe(res.structuredJson)
    if (typeof 结构化 === 'string' && 结构化 !== '') parts.push(`结构化结果：${结构化}`)
  }
  // 动作语义：上游明确「成功 = dispatched，不是 verified completion」——丢掉它模型会把已派发当已完成。
  // 这两个对象可能含 bigint（见 `jsonSafe` 的注释），不能用裸 `JSON.stringify`。
  if (res.action !== undefined) parts.push(`动作结果：${jsonSafe(res.action)}`)
  if (res.verification !== undefined) parts.push(`验证状态：${jsonSafe(res.verification)}`)
  if (res.degraded === true) parts.push('（驱动自报 degraded：能力不完整，见 health_report）')
  if (res.errorCode !== undefined && res.errorCode !== '') parts.push(`（errorCode=${res.errorCode}）`)
  const output = parts.filter((s) => s !== '').join('\n') || '(无输出)'
  if (res.isError === true) return { kind: 'error', message: output }
  // 落盘成功的那几张把**引用**带出去：请求侧据此把图附给声明了视觉的模型（spec/mcp-client.md 演进节）。
  // isError 一律不带（错误分支只给文本：模型该先处理错误，而不是先看图）。
  return described.images.length > 0 ? { kind: 'success', output, images: described.images } : { kind: 'success', output }
}

/** 选择/授权应用的工具名（不是驱动目录里的方法，是本仓的接缝）。 */
export const CUA_GET_APP = 'cua_get_app'

/** 驱动目录里**需要应用同意**的工具（按名字）。发现类（list_* / *_permissions / health_report 等）不在此列。 */
const APP_SCOPED_TOOLS = new Set([
  'get_window_state', 'verify_state', 'kill_app', 'bring_to_front', 'set_window_frame', 'invoke_menu',
  'click', 'double_click', 'right_click', 'drag', 'type_text', 'press_key', 'hotkey', 'set_value', 'scroll', 'zoom', 'page',
])

function parseApps(res: CuaToolResult): CuaAppInfo[] {
  const raw = res.structuredJson
  const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw
  const apps = (parsed as { apps?: unknown } | undefined)?.apps
  if (!Array.isArray(apps)) return []
  return apps.flatMap((a) => {
    const r = a as Record<string, unknown>
    const pid = typeof r.pid === 'number' ? r.pid : undefined
    const name = typeof r.name === 'string' ? r.name : undefined
    // 真实驱动的 `list_apps` 是 **snake_case**（`bundle_id` / `launch_path`）且会带
    // `running:false / pid:0` 的未运行项；只收正在运行的应用，否则会授权一个 pid 0。
    const bundleId = typeof r.bundle_id === 'string' ? r.bundle_id : typeof r.bundleId === 'string' ? r.bundleId : undefined
    const launchPath = typeof r.launch_path === 'string' ? r.launch_path : typeof r.launchPath === 'string' ? r.launchPath : undefined
    if (pid === undefined || pid <= 0 || name === undefined || r.running !== true) return []
    return [{
      pid, name,
      ...(bundleId === undefined ? {} : { bundleId }),
      ...(launchPath === undefined ? {} : { launchPath }),
    }]
  })
}

function matchesApp(app: CuaAppInfo, selector: string): boolean {
  const s = selector.trim().toLowerCase()
  return [app.name, app.bundleId, app.launchPath, String(app.pid)]
    .some((v) => typeof v === 'string' && v.toLowerCase() === s)
}

function 应用门(name: string, input: Record<string, unknown>, consent: CuaConsent): ToolOutcome | undefined {
  if (name === 'launch_app') {
    const selector = typeof input.bundle_id === 'string' ? input.bundle_id : typeof input.name === 'string' ? input.name : ''
    return consent.allowsSelector(selector)
      ? undefined
      : { kind: 'error', message: `launch_app 被拒：${selector || '(缺 bundle_id/name)'} 未在 ${COMPUTER_USE_ALLOWED_APPS_ENV} 中授权` }
  }
  if (!APP_SCOPED_TOOLS.has(name)) return undefined
  const pid = input.pid
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) {
    return { kind: 'error', message: `${name} 需要有效 pid（正整数）：先用 ${CUA_GET_APP} 选择并授权应用（桌面级/无 pid 操作暂不支持，fail-closed）` }
  }
  if (!consent.isGranted(pid)) {
    return { kind: 'error', message: `${name} 被拒：pid ${pid} 未授权。先用 ${CUA_GET_APP} 选择并授权该应用。` }
  }
  return undefined
}

/**
 * `cua_get_app`：选择并授权一个**正在运行**的应用（本仓对上游 `getApp` 的等价物）。
 * 只做两件事：把 selector 解析成唯一 app，并把它记进本次装配的已授权集合。
 * 授权来源：配置允许列表 >（有问答通道时）首次询问；拒绝按 app identity 记入本次装配。
 */
export function createCuaGetAppTool(
  driver: CuaDriverLike,
  consent: CuaConsent,
  probeSignature: (app: CuaAppInfo) => Promise<string | undefined> = async () => undefined,
): Tool {
  return {
    name: CUA_GET_APP,
    readOnly: false,
    external: true,
    capability: 'computer-use' as const,
    description: `选择并授权一个应用（computer use）。操作某个应用前必须先调用它；允许列表来自 ${COMPUTER_USE_ALLOWED_APPS_ENV}（名称 / bundle id / 绝对路径 / pid，逗号分隔）。默认只选**正在运行**的应用；传 launch:true 可先按名称 / bundle id 启动一个未运行的应用（仍需允许列表）。`,
    parameters: {
      type: 'object',
      properties: {
        selector: { type: 'string', description: '应用名称 / bundle id / 绝对路径 / pid' },
        launch: { type: 'boolean', description: '找不到正在运行的应用时，是否先按 selector 启动（只支持名称 / bundle id；默认 false）' },
      },
      required: ['selector'],
    },
    present: () => ({ title: '桌面：选择应用', kind: 'computer-use' }),
    async run(input): Promise<ToolOutcome> {
      const selector = typeof input.selector === 'string' ? input.selector.trim() : ''
      const launch = input.launch === true
      if (selector === '') return { kind: 'error', message: `${CUA_GET_APP}: 缺 selector` }

      const list = async (): Promise<{ ok: true; apps: CuaAppInfo[] } | { ok: false; message: string }> => {
        try {
          const res = await driver.callTool('list_apps', '{}')
          if (res.isError === true) return { ok: false, message: `list_apps 失败：${res.text ?? res.errorCode ?? 'unknown'}` }
          return { ok: true, apps: parseApps(res) }
        } catch (error) {
          return { ok: false, message: `list_apps 失败：${error instanceof Error ? error.message : String(error)}` }
        }
      }

      try {
        const first = await list()
        if (!first.ok) return { kind: 'error', message: first.message }
        let matches = first.apps.filter((app) => matchesApp(app, selector))

        if (matches.length === 0) {
          if (!launch) return { kind: 'error', message: `未找到正在运行的应用：${selector}（先用 list_apps 看清单；要启动它请传 launch:true）` }
          if (/^\d+$/.test(selector)) return { kind: 'error', message: 'pid 只能用于已运行应用；启动请用名称 / bundle id' }
          if (selector.startsWith('/')) return { kind: 'error', message: `启动只支持名称 / bundle id（路径：${selector}）；请先手动启动或改用 bundle id` }
          if (!consent.allowsSelector(selector)) {
            return { kind: 'error', message: `启动被拒：${selector} 未在 ${COMPUTER_USE_ALLOWED_APPS_ENV} 中授权` }
          }
          const args = /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(selector) ? { bundle_id: selector } : { name: selector }
          const launched = await driver.callTool('launch_app', JSON.stringify(args))
          if (launched.isError === true) return { kind: 'error', message: `launch_app 失败：${launched.text ?? launched.errorCode ?? 'unknown'}` }
          // 启动是异步的：有界轮询（10 次，约 2s），不无限等。
          for (let i = 0; i < 10 && matches.length === 0; i += 1) {
            if (i > 0) await new Promise((resolve) => setTimeout(resolve, 200))
            const next = await list()
            if (!next.ok) return { kind: 'error', message: next.message }
            matches = next.apps.filter((app) => matchesApp(app, selector))
          }
          if (matches.length === 0) return { kind: 'error', message: `已发起启动，但 2s 内未发现运行中的应用：${selector}` }
        }

        if (matches.length > 1) return { kind: 'error', message: `选择不唯一：${selector} 命中 ${matches.map((a) => `${a.name}(${a.pid})`).join('、')}` }
        const app = matches[0]!
        const signature = await probeSignature(app)
        if (signature !== undefined) app.signature = signature
        const 可持久化 = signature !== undefined && signature !== ''
        const 已授权 = consent.grantedApp(app.pid)
        if (已授权 !== undefined && consent.sameApp(已授权, app)) return { kind: 'success', output: `已授权本次会话：${jsonSafe(app)}` }
        if (!consent.allows(app, signature)) {
          if (consent.isDenied(app)) return { kind: 'error', message: `用户已拒绝操作 ${app.name}；本次任务不再询问。` }
          const ask = consent.getAsk()
          if (ask === undefined) {
            return { kind: 'error', message: `应用未授权：${app.name}（${app.bundleId ?? app.launchPath ?? app.pid}）。把名称 / bundle id / 路径 / pid 加入 ${COMPUTER_USE_ALLOWED_APPS_ENV}（逗号分隔）后重启，或在有问答通道的入口里允许本次任务。` }
          }
          let 允许 = false
          try {
            const options = [
              { label: '本次任务允许', description: 'Enter 确认；仅本次任务，可随时撤销' },
              ...(consent.canPersist() && 可持久化 ? [{ label: '总是允许（写入项目配置）', description: '写入 .daluo/cua-apps.json；重启后仍有效' }] : []),
              { label: '拒绝', description: 'Esc；不观察、不输入' },
            ]
            const ans = await ask({
              question: `允许 Computer Use 在本次任务中观察、截图并输入「${app.name}」吗？`,
              options,
            })
            const 本次 = ans.selected?.includes('本次任务允许') === true
            const 总是 = ans.selected?.includes('总是允许（写入项目配置）') === true && 可持久化
            if (总是) {
              try {
                await consent.save(app, signature)
              } catch (error) {
                return { kind: 'error', message: `写入授权账本失败：${error instanceof Error ? error.message : String(error)}` }
              }
            }
            允许 = 本次 || 总是
          } catch (error) {
            return { kind: 'error', message: `应用同意通道不可用：${error instanceof Error ? error.message : String(error)}` }
          }
          if (!允许) {
            consent.deny(app)
            return { kind: 'error', message: `用户拒绝操作 ${app.name}；本次任务不再询问。` }
          }
        }
        consent.grant(app)
        return { kind: 'success', output: `已授权本次会话：${jsonSafe(app)}` }
      } catch (error) {
        return { kind: 'error', message: `${CUA_GET_APP} 失败：${error instanceof Error ? error.message : String(error)}` }
      }
    },
  }
}

/**
 * 把目录包成我们的工具（每个工具一个）。
 * **声明**：`readOnly` 取上游 `readOnlyHint`；**一律 `external: true`**（桌面/浏览器都在这台机器之外
 * 的世界里——policy 那条 external 门就是它的权限档）。
 */
export function cuaTools(driver: CuaDriverLike, decls: readonly CuaToolDecl[], artifacts: { dir?: string; base?: string }, consent: CuaConsent): Tool[] {
  return decls.map((decl) => ({
    name: `${CUA_TOOL_PREFIX}${decl.name}`,
    readOnly: decl.annotations?.readOnlyHint === true,
    external: true,
    // 装配 computer use 行为指引（`system-prompt.ts` 的 COMPUTER_USE_PROMPT）：
    // 工具描述只说单个动作，说不清「先发现 → 取新快照 → 后台投递 → 动作后核验」这条链。
    capability: 'computer-use' as const,
    description:
      `${decl.description ?? decl.name}\n${riskMarker(decl)}` +
      `（computer use：驱动本机桌面。截图会落盘；声明了视觉的模型会看到图，否则用可访问性树 / 窗口状态的文本判断界面）`,
    parameters: decl.inputSchema ?? { type: 'object', properties: {} },
    present: () => ({ title: `桌面：${decl.name}`, kind: 'computer-use' }),
    async run(input): Promise<ToolOutcome> {
      const 入参 = (input ?? {}) as Record<string, unknown>
      const denied = 应用门(decl.name, 入参, consent)
      if (denied !== undefined) return denied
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
  /** 应用同意状态：装配方在**有问答通道**时 `setAsk`，否则只剩配置允许列表。 */
  consent: CuaConsent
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
  /** 问答通道（CLI chat/TUI 有；server/无交互入口缺省没有 ⇒ 只剩允许列表）。 */
  ask?: AskQuestion
  /** 项目级授权账本（`<cwd>/.daluo/cua-apps.json`）；缺省不读不写。 */
  allowedAppsFile?: string
  /** 签名探针（测试注入；缺省 macOS `codesign`）。 */
  probeSignature?: (app: CuaAppInfo) => Promise<string | undefined>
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
    throw new Error(
      `${COMPUTER_USE_ENV}=cua-driver 但原生依赖 @trycua/cua-driver 加载失败（没装？平台二进制缺？）`
      + '——若安装时用了 --omit=optional（瘦安装）就会这样：重装时不带它即可（npm i -g @daluo/cli）。',
    )
  }
  const decls = await listCuaTools(handle.driver)
  const allowedAppsFile = input.allowedAppsFile
  const saved = allowedAppsFile === undefined ? [] : await readCuaAppsFile(allowedAppsFile)
  const consent = new CuaConsent(
    parseAllowedApps(input.env),
    saved,
    allowedAppsFile === undefined ? undefined : (app, signature) => persistCuaApp(allowedAppsFile, app, signature),
  )
  consent.setAsk(input.ask)
  const tools = [
    createCuaGetAppTool(handle.driver, consent, input.probeSignature ?? probeMacAppSignature),
    ...cuaTools(handle.driver, decls, { ...(input.artifactDir === undefined ? {} : { dir: input.artifactDir }), base: 'cua' }, consent),
  ]
  return {
    tools,
    provider: 'cua-driver',
    consent,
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
