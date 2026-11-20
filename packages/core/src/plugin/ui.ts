/**
 * 页面侧插件面：**插件交数据 + 宿主侧行为，内置渲染器画**（`spec/plugin-ui.md`）。
 *
 * 这里只有注册表与校验——**没有任何页面代码**。页面（`packages/server/src/ui.ts`）拿到的是
 * `{label, kind, options, value, note}` 这类可渲染数据，怎么画由页面决定，插件不参与渲染。
 * 这条不是折中：用户 2026-09-16 拍板「不送第三方浏览器代码进页面」（理由是这页握着 bash 与写权限，
 * 而 CSP 是 `script-src 'self'`），而「页面可扩展」这个诉求本来就只需要这一条路。
 *
 * **为什么注册表做成 cordis Service**（本仓第一次，除 smoke 测试）：它的生命周期**就是**装配的
 * 生命周期——插件用 `inject: ['pluginUi']` 表达「注册表不在时我不装」，卸载时注册项随 disposer 消失。
 * 这与 `ToolRegistry` 刻意**不**做 Service（`spec/tool-registry.md:12`：per-run 新建、与 fiber 错位）
 * 并不矛盾：**同一件事在两种生命周期下答案不同**。
 */
import { Context, Service } from '@daluo/cordis'

/** 服务名（插件 `inject: ['pluginUi']` 与页面端点都认它）。 */
export const PLUGIN_UI_SERVICE = 'pluginUi'

declare module '@daluo/cordis' {
  interface Context {
    /** 页面侧插件行注册表（由装配在用户插件之前提供，见 `assembly.ts`）。 */
    pluginUi: PluginUiRegistry
  }
}

/**
 * 行种类。`text` / `secret` 是 2026-11-20 扩的（用户拍板「需要扩」）：社区插件里大量配置是
 * 非枚举值（POPO 的 appKey/appSecret、模型 id、目录路径…），只有 toggle/select 时插件只能把
 * 输入藏进自己的配置文件，设置页看不见也改不了。
 */
export type PluginUiKind = 'toggle' | 'select' | 'text' | 'secret'

/** 一行可渲染的描述 + 现值（页面拿到的就是这个形状，不含任何函数）。 */
export interface PluginUiRowView {
  id: string
  label: string
  /**
   * 所属插件的**展示名**（设置面板按插件分区的标题；缺省用插件清单里的 title/id）。
   * 每行都可带，取该插件第一行的值（同一插件的行应一致；不一致不报错，只认第一行）。
   */
  pluginTitle?: string
  kind: PluginUiKind
  options?: readonly { value: string; label: string }[]
  value: unknown
  /** 只对 `secret`：宿主**不回显明文**（`value` 恒空串），只回答「有没有值」。 */
  configured?: boolean
  note?: string
}

/** 插件注册的一行：读写在**宿主侧**（页面只画）。 */
export interface PluginUiRow {
  id: string
  label: string
  /** 所属插件的展示名（可选；见 `PluginUiRowView.pluginTitle`）。 */
  pluginTitle?: string
  kind: PluginUiKind
  options?: readonly { value: string; label: string }[]
  get(): unknown
  set(value: boolean | string): void | Promise<void>
  note?: string
}

/** 值不合法（端点据此回 400；插件侧不会看到非法值）。 */
export class PluginUiValueError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PluginUiValueError'
  }
}

export const PLUGIN_UI_TEXT_MAX = 200

/**
 * 密钥行的长度上限。比文本宽得多（appSecret 是几百字符），但**仍要有界**：
 * 无上限的输入面会被当成任意大的请求体打进来（同 R4 的请求体上限口径）。
 */
export const PLUGIN_UI_SECRET_MAX = 4096

/** 行形状校验：形状问题**在注册时**就报，别等到页面拉到一半才发现（同 loader 的口径）。 */
export function rowProblem(row: PluginUiRow): string | undefined {
  if (typeof row?.id !== 'string' || row.id.trim() === '') return '插件行缺 `id`'
  if (typeof row.label !== 'string' || row.label.trim() === '') return `插件行 ${row.id} 缺 \`label\``
  if (row.kind !== 'toggle' && row.kind !== 'select' && row.kind !== 'text' && row.kind !== 'secret') {
    return `插件行 ${row.id} 的 kind 只能是 toggle / select / text / secret`
  }
  if (row.kind === 'text' || row.kind === 'secret') {
    if (row.options !== undefined) return `插件行 ${row.id}（${row.kind}）不接受 options（枚举值只属于 select）`
  }
  if (row.kind === 'select') {
    if (!Array.isArray(row.options) || row.options.length === 0) return `插件行 ${row.id}（select）必须给非空 options`
    for (const opt of row.options) {
      if (typeof opt?.value !== 'string' || typeof opt?.label !== 'string') return `插件行 ${row.id} 的 options 成员要是 {value,label}`
    }
  }
  if (typeof row.get !== 'function') return `插件行 ${row.id} 缺 \`get\``
  if (typeof row.set !== 'function') return `插件行 ${row.id} 缺 \`set\``
  return undefined
}

/**
 * 按 `kind` 校验页面送来的值。
 *
 * **为什么严格**（不给字符串 'true' 兜成 true）：插件作者拿到的应当是合法形状。宿主替插件猜值，
 * 等于把「什么算合法」复制到两个地方——两处判据早晚不一致（本仓的既有教训：可见性判定要与 dispatch 同源）。
 */
export function normalizeValue(row: PluginUiRow, value: unknown): boolean | string {
  if (row.kind === 'toggle') {
    if (typeof value !== 'boolean') throw new PluginUiValueError(`行 ${row.id} 是开关，只接受 true / false`)
    return value
  }
  if (typeof value !== 'string') throw new PluginUiValueError(`行 ${row.id} 是选择，只接受字符串`)
  if (row.kind === 'select') {
    if (value.length > PLUGIN_UI_TEXT_MAX) throw new PluginUiValueError(`行 ${row.id} 的值超过 ${PLUGIN_UI_TEXT_MAX} 字符`)
    const allowed = (row.options ?? []).map((o) => o.value)
    if (!allowed.includes(value)) throw new PluginUiValueError(`行 ${row.id} 只接受：${allowed.join(' / ')}`)
    return value
  }
  const 上限 = row.kind === 'secret' ? PLUGIN_UI_SECRET_MAX : PLUGIN_UI_TEXT_MAX
  if (value.length > 上限) throw new PluginUiValueError(`行 ${row.id} 的值超过 ${上限} 字符`)
  return value
}

/**
 * 行 → 页面视图。
 *
 * `secret` 行**不回显明文**：`get()` 只用来判「有没有值」（`configured`），明文不进视图、不进日志、
 * 不进错误信息——页面与任何插件行消费者都拿不到它。这也是「宿主渲染、插件只交数据」的延伸：
 * 密钥是数据里最不该到处跑的那一种。
 */
function viewOf(row: PluginUiRow): PluginUiRowView {
  const raw = row.get()
  const view: PluginUiRowView = {
    id: row.id,
    label: row.label,
    kind: row.kind,
    value: row.kind === 'secret' ? '' : raw,
  }
  if (row.pluginTitle !== undefined) view.pluginTitle = row.pluginTitle
  if (row.options !== undefined) view.options = row.options
  if (row.note !== undefined) view.note = row.note
  if (row.kind === 'secret') view.configured = typeof raw === 'string' && raw.length > 0
  return view
}

/** 插件行注册表（挂在 ctx 上；生命周期归提供它的 fiber）。 */
export class PluginUiRegistry extends Service<never> {
  private readonly rows = new Map<string, PluginUiRow>()

  constructor(ctx: Context) {
    super(ctx, PLUGIN_UI_SERVICE)
  }

  /**
   * 注册一行。返回 disposer（幂等）。
   *
   * 重复 `id` **报错**而不是后者覆盖前者：页面按 id 定位行，静默覆盖会让「我改的是哪一行」失真
   * （同 loader 决策 4 的口径：审计与报错要有主语）。
   */
  register(row: PluginUiRow): () => void {
    const problem = rowProblem(row)
    if (problem !== undefined) throw new Error(problem)
    if (this.rows.has(row.id)) throw new Error(`插件行 id 重复：${row.id}`)
    this.rows.set(row.id, row)
    let done = false
    return () => {
      if (done) return
      done = true
      if (this.rows.get(row.id) === row) this.rows.delete(row.id)
    }
  }

  /** 页面拿到的视图：**现问 `get()`**（插件是唯一真相，宿主不缓存值）。`get` 抛错不吞。 */
  list(): PluginUiRowView[] {
    return [...this.rows.values()].map(viewOf)
  }

  /**
   * 改一行的值：校验 → 交给插件 → 返回该行**新值**（以插件为准）。
   *
   * `secret` 行返回空串（不回显明文）：页面拿到成功回执后**重拉一次** `list()` 读 `configured`，
   * 于是「刚设置的那个密钥」从头到尾没有第二份副本。
   */
  async set(id: string, value: unknown): Promise<unknown> {
    const row = this.rows.get(id)
    if (row === undefined) throw new PluginUiNotFoundError(`没有这个插件行：${id}`)
    await row.set(normalizeValue(row, value))
    return viewOf(row).value
  }
}

/** 页面送来的 id 不存在（端点据此回 404）。 */
export class PluginUiNotFoundError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PluginUiNotFoundError'
  }
}

/**
 * 让注册表挂到 ctx 上（装配在**用户插件之前**装载它）。
 *
 * 做成一个插件而不是直接 `provide`：这样它自己有 fiber 与 disposer，
 * 卸载装配时注册表随之消失（不会留下一个悬空的服务）。
 */
export function pluginUiProvider(): { name: string; apply(ctx: Context): void } {
  return {
    name: 'plugin-ui',
    apply(ctx: Context) {
      // Service 子类在构造时自行 provide；这里只是拿它来保证「构造即注册」。
      new PluginUiRegistry(ctx)
    },
  }
}
