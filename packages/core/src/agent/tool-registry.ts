/**
 * 工具注册表（spec/tool-registry.md）：工具名 → 定义的进程内运行态（原则①豁免，不落日志）。
 * scope = prototype 链（主/子代理两层），nearest-wins 由链自然得出；restrict 过滤本层可见性。
 * 模型面投影 schemas() 只白名单 name/description/parameters（对齐 dsh schemaOf——元数据/run 一律不喂 LLM）。
 * 生命周期 per-run 新建（非 cordis Service——见 spec/tool-registry.md 裁决：注册表是状态非 DI 分发器）。
 */
import { resolveToolName } from './tool-aliases.ts'
import type { LlmToolDef } from '../llm/client.ts'
import type { Tool } from './tool.ts'

export interface RegisteredTool {
  tool: Tool
  /** 外部资源回收（lsp/mcp close）——register 时附带；disposeAll 时调用。 */
  dispose?: () => void
}

export class ToolRegistry {
  /**
   * 工具组声明（`V-07`，spec/tool-groups.md）：`undefined` = 未配置（request/dispatch 都不过滤）。
   * 由 runner 在注册完成后经 `装配工具组` 设置；**激活态不在这里**（来自 `log.state` 的 fold）。
   */
  toolGroups?: import('./tool-groups.ts').ToolGroupsConfig
  private readonly tools = new Map<string, RegisteredTool>()
  private restriction: ((tool: Tool) => boolean) | undefined
  private readonly parent: ToolRegistry | undefined

  constructor(parent?: ToolRegistry) {
    this.parent = parent
  }

  /** 注册（本层），返回精确 disposer。同名覆盖本层已有。 */
  register(tool: Tool, dispose?: () => void): () => void {
    this.tools.set(tool.name, { tool, dispose })
    return () => {
      if (this.tools.get(tool.name)?.tool === tool) this.tools.delete(tool.name)
    }
  }

  registerMany(tools: readonly Tool[], dispose?: () => void): () => void {
    const disposers = tools.map((t) => this.register(t, dispose))
    return () => disposers.forEach((d) => d())
  }

  /**
   * 按名解析（nearest-wins：最近一层注册优先；restriction 跨整条祖先链相交——
   * 任一层 restriction 不放行则该名不可见，故子层 restrict(subagent) 能过滤继承自父层的 subagent）。
   */
  get(name: string): Tool | undefined {
    let resolved: Tool | undefined
    for (let l: ToolRegistry | undefined = this; l; l = l.parent) {
      const local = l.tools.get(name)
      if (local) {
        resolved = local.tool
        break
      }
    }
    if (!resolved) return undefined
    for (let l: ToolRegistry | undefined = this; l; l = l.parent) {
      if (l.restriction && !l.restriction(resolved)) return undefined
    }
    return resolved
  }

  has(name: string): boolean {
    return this.get(name) !== undefined
  }

  /**
   * **把模型写的名字归一到本表里的规范名**（`T-05`）：找不到返回 `undefined`。
   *
   * 顺序（每一步都先过可见性——restriction 不放行的名字不该因为「能归一」就变得可用）：
   * 1. 精确名；
   * 2. 本仓旧名（`read_file`→`read`，见 `规范工具名`）；
   * 3. 跨 harness 别名（`TodoWrite`→`todo_write`；表键小写，见 `tool-aliases.ts`）；
   * 4. 大小写不敏感，且**恰好一个**可见工具命中（`Read`→`read`）。
   *    两个或更多（同层同时注册了 `read` 与 `Read`）⇒ 放弃，**不猜**。
   *
   * 为什么不做通用模糊匹配：编辑距离会把名字猜成另一把真实工具，静默执行错工具，比报错危险。
   */
  resolveName(raw: string): string | undefined {
    // 候选名要**逐个过一遍 `get()`**：`list()` 对「子层注册、父层 restriction 不放行」的工具会给出
    // 可见的错觉（父层 restriction 只作用于父层自己的工具），而派发用的是 `get()`。两边必须同一口径，
    // 否则会出现「归一到 foo、dispatch 却拒绝」。
    const 可见 = this.list().filter((t) => this.get(t.name) !== undefined).map((t) => t.name)
    return resolveToolName(raw, 可见)
  }

  /** 可见工具（本层 + 父层未遮蔽，再经本层 restriction 过滤；父层 restriction 已在 parent.list() 内应用）。 */
  list(): Tool[] {
    const out: Tool[] = []
    const shadowed = new Set<string>()
    for (const [name, rt] of this.tools) {
      shadowed.add(name)
      out.push(rt.tool)
    }
    if (this.parent) {
      for (const t of this.parent.list()) {
        if (!shadowed.has(t.name)) out.push(t)
      }
    }
    return this.restriction ? out.filter(this.restriction) : out
  }

  /** 模型面投影：仅 name/description/parameters（元数据/run/maxResultSizeChars 一律不过墙）。 */
  schemas(): LlmToolDef[] {
    return this.list().map((t) => ({
      type: 'function',
      function: { name: t.name, description: t.description, parameters: t.parameters },
    }))
  }

  /** 本层可见性过滤（子代理 exclude subagent 用）。 */
  restrict(filter: (tool: Tool) => boolean): void {
    const prev = this.restriction
    this.restriction = prev ? (t) => prev(t) && filter(t) : filter
  }

  /** 建子层（parent=this）。 */
  child(): ToolRegistry {
    return new ToolRegistry(this)
  }

  unregister(name: string): boolean {
    return this.tools.delete(name)
  }

  /** 关全部外部资源（本层 disposer；幂等——dispose 由工具自身保证幂等）。 */
  disposeAll(): void {
    for (const rt of this.tools.values()) rt.dispose?.()
  }
}
