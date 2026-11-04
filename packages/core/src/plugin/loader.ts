/**
 * 宿主侧插件装载（`spec/plugin-system.md`）：把一份**条目表**变成活着的 fiber，并**如实汇报谁没装起来**。
 *
 * 为什么不直接用上游 `cordis-plugin-loader`：那对包共约 1300 行，绝大部分是「**带热重载与写回的
 * 配置文件编辑器**」（`EntryTree`/`EntryGroup` 的树操作、`applyEntryPatches` 的分层补丁、
 * HMR 的模块缓存手术、`$DSH_HOME` 与 bundle 的双锚点解析）——服务于 268 个包、多套 surface 组合、
 * 以及一个能在线开关行的 Web 页面。本仓 5 个包 + 一份配置，只需要四步：
 * `import` → `unwrapExports` → `ctx.plugin` → `await fiber.await()`（spec 决策 3）。
 *
 * 两条**不比上游少**的纪律（缺任一条就会静默失效）：
 * 1. `pluginFromExports` 解 default/CJS 形状——漏了它，`export default function` 的插件会以
 *    「导入成功、注册了个 undefined」的形式失败，而那看起来跟装好了没区别。
 * 2. 审计必须把 **PENDING** 也报出来——cordis 的 `Fiber.await()` 对停在 PENDING 的 fiber
 *    「等到没有 inertia 就返回」，**不抛也不报**（`packages/cordis/src/fiber.ts`），
 *    于是「注入的服务名拼错」的插件会让进程照常启动、什么都不做（spec 决策 5）。
 */
import { isAbsolute } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context, FiberState, type Fiber, type Plugin } from '@daluo/cordis'

/** 配置里的一行：装哪个插件、给它什么参数（`spec/plugin-system.md` 决策 1）。 */
export interface PluginEntry {
  /** 审计与报错的身份。**必填**且唯一（决策 4：没有它，「哪一行坏了」这句话就没有主语）。 */
  id: string
  /** 从模块装载：`.`/`..` 开头 → 相对配置目录；绝对路径 → 原样；否则包名。与 `plugin` 恰有其一。 */
  name?: string
  /** 已经在手：进程内工厂（内置条目与测试用）。与 `name` 恰有其一。 */
  plugin?: Plugin
  /** 交给 `ctx.plugin(plugin, config)`。 */
  config?: unknown
  /** 留位不装（阳性对照：同一行打开就装）；用户插件被页面停用时由装配置 true。 */
  disabled?: boolean
  /** 展示标题（页面「插件」页的卡片标题；缺省用 `id`）。 */
  title?: string
  /** 一句职责说明（卡片副标题；缺省空）。 */
  description?: string
  /**
   * 分类：`registry`（三条贡献面的接缝）/ `builtin`（内置决策）/ `user`（配置文件里的用户插件）。
   *
   * **分类决定能不能停**：只有 `user` 可停（用户 2026-11-04 定稿「内置插件不允许停止」）；
   * registry/builtin 的开关在页面上是锁死的。缺省按 `user` 处理（配置文件的条目天然是用户插件）。
   */
  kind?: 'registry' | 'builtin' | 'user'
}

/** 装载结果的一行（`active` 之外都要让人看见）。 */
export interface PluginAuditRow {
  id: string
  /** 人话的来源指针：`name` 原样，或 `(inline)`（进程内条目）。 */
  source: string
  state: 'active' | 'failed' | 'pending'
  /** `failed`：`<阶段> 失败：<原因>`；`pending`：缺哪些服务。 */
  detail?: string
}

export interface LoadPluginsOptions {
  /** 相对 `name` 的基准目录（file: URL）。**基准是配置文件所在目录，不是 cwd**（决策 1）。 */
  baseUrl: string
  /** 汇报通道（每条状态一行）。缺省写 stderr——**默认可见**，别让"装没装上"只能靠猜。 */
  report?: (line: string) => void
  /** 关汇报（等价于 `report: () => {}`；测试与静默场景用）。 */
  quiet?: boolean
  /**
   * 单条目加载超时 ms（`G9-07`）：缺省/`0` = **关闭**（照旧无限等）；到时标 `failed` 并写明是超时。
   * 产品入口从 `DALUO_PLUGIN_LOAD_TIMEOUT_MS` 取（缺省 10s、上限 300s、`0` 关）。
   */
  deadlineMs?: number
}

/** 装载失败：**一次把所有坏行说清**（逐条修一次启动太贵）。 */
export class PluginLoadError extends Error {
  readonly rows: readonly PluginAuditRow[]
  constructor(rows: readonly PluginAuditRow[]) {
    const lines = rows.filter((r) => r.state !== 'active').map((r) => `  - ${describeRow(r)}`)
    super(`插件装载失败（${lines.length} 条）：\n${lines.join('\n')}`)
    this.name = 'PluginLoadError'
    this.rows = rows
  }
}

/** 一行的单行描述（汇报与报错共用同一措辞，免得两处说法不一致）。 */
export function describeRow(row: PluginAuditRow): string {
  if (row.state === 'active') return `${row.id} (${row.source})：已装载`
  return `${row.id} (${row.source})：${row.detail ?? row.state}`
}

/**
 * 取模块的插件导出。
 *
 * 规则只有一条：**有 `default` 就用 `default`，否则用模块命名空间本身**。
 * 为什么不无条件取 `.default`：cordis 的插件可以是 `{ apply, name, inject }` 对象，
 * 而 `export function apply(){}` 这种命名导出模块**没有 default**，取 `.default` 会得到 `undefined`
 * ——正是本条注释开头警告的那种静默失败。CJS（`module.exports = fn`）经 Node 互操作后
 * 一定带 `default`，所以也走同一条分支。
 */
export function pluginFromExports(mod: unknown): unknown {
  if (mod === null || typeof mod !== 'object') return mod
  const record = mod as Record<string, unknown>
  if ('default' in record && record.default !== undefined) return record.default
  return mod
}

/** 条目自身是否合法（形状问题**在装载前**就报，别混进 import 失败里）。 */
export function entryProblem(entry: PluginEntry): string | undefined {
  if (typeof entry.id !== 'string' || entry.id.trim() === '') return 'entry 缺 `id`'
  const hasName = typeof entry.name === 'string' && entry.name.trim() !== ''
  const hasPlugin = entry.plugin !== undefined
  if (hasName && hasPlugin) return `entry ${entry.id}：\`name\` 与 \`plugin\` 只能给一个`
  if (!hasName && !hasPlugin) return `entry ${entry.id}：\`name\` 或 \`plugin\` 必须给一个`
  if (entry.title !== undefined && (typeof entry.title !== 'string' || entry.title.trim() === '')) {
    return `entry ${entry.id}：\`title\` 必须是非空字符串`
  }
  if (entry.description !== undefined && typeof entry.description !== 'string') {
    return `entry ${entry.id}：\`description\` 必须是字符串`
  }
  if (entry.kind !== undefined && entry.kind !== 'registry' && entry.kind !== 'builtin' && entry.kind !== 'user') {
    return `entry ${entry.id}：\`kind\` 只能是 registry / builtin / user`
  }
  return undefined
}

/**
 * 解析 `name` → 模块说明符（决策 1 的三条路；**不做 Node internals**，见 spec Out of Scope 5）。
 *
 * 绝对路径这条路是**真跑暴露出来的**：`fixtures/` 之外的插件常放在别的目录，
 * 而 `import('/abs/x.ts')` 在 Node 里不是"绝对路径"（需要 `file://`），会当成裸包名去找。
 */
export function resolveEntrySpecifier(name: string, baseUrl: string): string {
  if (name.startsWith('.')) return new URL(name, baseUrl).href
  if (isAbsolute(name)) return pathToFileURL(name).href
  return name
}

/**
 * 装载条目并落定，返回审计行。
 *
 * **逐条装载、失败不中断**，全部装完后若有不 `active` 的行则**一次性抛** `PluginLoadError`：
 * 一次启动就能看到所有坏行，而不是修一条、重启一次（上游 `assertEntriesActivated` 同款取舍）。
 */
/**
 * 加载超时（`G9-07`）：**回合启动不许被一个卡住的插件无限吊住**。
 *
 * 为什么需要它：`fiber.await()` 会一直等下去 —— 插件 `apply` 里若 `await` 了一个永不落定的东西
 * （网络、锁、自己写的 promise），会话启动就**永远**停在「正在装载」。上游给的是一个**竞态开关**
 * （默认 10s / 上限 300s / 0 关闭），这里照同一组语义：到时**如实标 `failed` 并说明是超时**，
 * 其余条目照常装载（逐条装载、失败不中断是既有纪律）。
 *
 * **如实记的边界**：超时之后那个 fiber **可能**仍会在后台落定（我们只是不再等它）；它的后续错误
 * 被吞掉（`void p.catch`），因为「已经报过一次超时」不该再冒一条无人命中的拒绝。
 */
async function 等候落定(p: Promise<unknown>, deadlineMs: number | undefined): Promise<void> {
  if (deadlineMs === undefined || deadlineMs <= 0) {
    await p
    return
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      p,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`超过 ${deadlineMs}ms 仍未落定`)), deadlineMs)
      }),
    ])
  } catch (error) {
    void p.catch(() => undefined) // 超时后它自己再抛，不再冒第二条
    throw error
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

export async function loadPlugins(
  ctx: Context,
  entries: readonly PluginEntry[],
  opts: LoadPluginsOptions,
): Promise<PluginAuditRow[]> {
  const rows: PluginAuditRow[] = []
  const seen = new Set<string>()

  for (const entry of entries) {
    const problem = entryProblem(entry)
    if (problem !== undefined) {
      rows.push({ id: entry?.id ?? '(无 id)', source: entry?.name ?? '(inline)', state: 'failed', detail: problem })
      continue
    }
    if (seen.has(entry.id)) {
      rows.push({ id: entry.id, source: sourceOf(entry), state: 'failed', detail: `entry id 重复：${entry.id}` })
      continue
    }
    seen.add(entry.id)
    if (entry.disabled === true) continue

    let plugin: unknown
    if (entry.plugin !== undefined) {
      plugin = entry.plugin
    } else {
      const specifier = resolveEntrySpecifier(entry.name!, opts.baseUrl)
      try {
        plugin = pluginFromExports(await import(specifier))
      } catch (error) {
        rows.push({ id: entry.id, source: entry.name!, state: 'failed', detail: `import 失败：${messageOf(error)}` })
        continue
      }
    }

    let fiber: Fiber
    try {
      // `ctx.plugin` 对「不是插件」是**同步**抛（registry 里 resolve 不出来的形状）；
      // Config 校验失败也在这里抛。
      fiber = ctx.plugin(plugin as Plugin, entry.config) as unknown as Fiber
    } catch (error) {
      rows.push({ id: entry.id, source: sourceOf(entry), state: 'failed', detail: `apply 失败：${messageOf(error)}` })
      continue
    }

    try {
      // apply 里抛 → 在这里重抛（fiber.await 会 rethrow `_error`）；卡住 → 由 `deadlineMs` 兜（`G9-07`）
      await 等候落定(fiber.await(), opts.deadlineMs)
    } catch (error) {
      const 超时 = opts.deadlineMs !== undefined && opts.deadlineMs > 0 && /仍未落定$/.test(messageOf(error))
      rows.push({
        id: entry.id, source: sourceOf(entry), state: 'failed',
        detail: 超时 ? `加载超时（${opts.deadlineMs}ms）：${messageOf(error)}` : `apply 失败：${messageOf(error)}`,
      })
      continue
    }

    if (fiber.state === FiberState.PENDING) {
      rows.push({ id: entry.id, source: sourceOf(entry), state: 'pending', detail: `pending（等 ${missingServices(fiber).join('、') || '未知服务'}）` })
      continue
    }
    rows.push({ id: entry.id, source: sourceOf(entry), state: 'active' })
  }

  const report = opts.quiet === true ? () => {} : (opts.report ?? writeStderr)
  for (const row of rows) report(row.state === 'active' ? `插件：${row.id} 已装载` : `插件：${describeRow(row)}`)
  const active = rows.filter((r) => r.state === 'active').length
  report(`插件：${active} 已装载 / ${rows.length - active} 未就绪`)

  const bad = rows.filter((r) => r.state !== 'active')
  if (bad.length > 0) throw new PluginLoadError(rows)
  return rows
}

/** fiber 还缺哪些服务：`inject` 里查得到名字、但 `reflect` 拿不到实现。 */
function missingServices(fiber: Fiber): string[] {
  return Object.keys(fiber.inject).filter((name) => fiber.ctx.reflect.get(name, false) === undefined)
}

function sourceOf(entry: PluginEntry): string {
  return entry.name ?? '(inline)'
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function writeStderr(line: string): void {
  process.stderr.write(`${line}\n`)
}
