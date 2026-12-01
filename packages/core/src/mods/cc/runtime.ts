/**
 * **CC mods 运行时桥**（吸收层，spec/mods-cc.md）：
 * 把社区 `register(on, options)` + `($, e, next)` 链跑起来，并把能诚实服务的 `$` 成员接到宿主。
 *
 * **不做的**：不复制 CC 的宿主；`$.process`/`$.http`/`$.env`/`$.tool`/noun 未服务时**点名报错**，
 * 不静默降级。`$.ui.open` 先回 `{ isPlaced: false }`（band-only），mod 自己降级到状态带。
 */
import { pathToFileURL } from 'node:url'

import type { ModTreeNode } from '../tree.ts'
import { 元素表 } from './elements.ts'

type Handler = ($: CcDollar, e: Record<string, unknown>, next: CcNext) => unknown
interface 注册 { 名: string; matcher?: Record<string, unknown>; handler: Handler }

export interface CcNext {
  (e?: Record<string, unknown>): Promise<unknown>
  readonly signal: AbortSignal
}

export interface CcDollar {
  plugin: { name: string; root: string }
  session: {
    id: string
    cwd: () => Promise<string>
    usage: () => Promise<{ context?: { tokens?: number; window?: number; percent?: number } }>
  }
  state: { get: (k: { plugin: string; key: string }) => Promise<{ value?: unknown }>; set: (k: { plugin: string; key: string }, v: unknown) => Promise<void> }
  ui: {
    resolve: (e: unknown) => Record<string, (p?: Record<string, unknown>) => ModTreeNode>
    open: (o: unknown) => Promise<{ isPlaced: boolean; reason?: string }>
    close: (o: unknown) => Promise<void>
    panes: () => Promise<readonly unknown[]>
    invalidate: () => void
    status: (t: string) => void
    toast: (t: string, ms?: number) => void
    log: (t: string) => void
    blit: (o: unknown) => Promise<{ deny?: string }>
  }
  command: { register: (spec: unknown) => Promise<void> }
  fs?: CcFacts['fs']
  prompt: { submit: (input: unknown) => Promise<void> }
  clock: { now: () => number; sleep: (ms: number) => Promise<void>; after: (ms: number, f: () => void) => { cancel: () => void }; every: (ms: number, f: () => void) => { cancel: () => void } }
  store: { get: (k: string) => Promise<unknown>; set: (k: string, v: unknown) => Promise<void>; delete: (k: string) => Promise<void>; keys: () => Promise<string[]> }
}

export interface CcFacts {
  sessionId: string
  cwd: string
  usage?: CcDollar['session']['usage']
  promptSubmit?: (input: unknown) => Promise<void>
  commandRegister?: (spec: unknown) => void
  onInvalidate?: () => void
  onStatus?: (text: string) => void
  onToast?: (text: string, ms?: number) => void
  onLog?: (text: string) => void
  /** 打开/关闭面板（pane id）；宿主据此登记到自己的面板面。 */
  onOpen?: (o: { id: string; title?: string; focus?: boolean }) => void
  onClose?: (id: string) => void
  /** blit 之后请求宿主重绘（loader/manager 提供）。 */
  onBlit?: () => void
  /** 会话级环境映射（不碰进程 env）。 */
  env?: { get: (k: string) => string | undefined; set: (k: string, v: string) => void }
  /** HTTP 抓取（loader 限 http(s)/超时/大小）。 */
  http?: { fetch: (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{ status: number; text: string }> }
  /** 转发 noun 事件到宿主的广播面。 */
  nounEvent?: (名: string, payload: unknown) => void
  /** 本地工具表（register/list；call 走 tool.call 链）。 */
  tool?: { register: (spec: unknown) => void; list: () => readonly unknown[] }
  /** 白名单子进程（loader 注入；argv-only）。 */
  process?: { run: (argv: readonly string[], opts?: { cwd?: string; timeoutMs?: number; env?: Record<string, string> }) => Promise<{ code: number | null; signal: string | null; stdout: string; stderr: string; timedOut: boolean }> }
  /** 受工作区门约束的文件面（loader 注入）；缺省时 `$ .fs` 调用点名缺服务。 */
  fs?: {
    read: (path: string) => Promise<string>
    write: (path: string, text: string) => Promise<void>
    list: (path: string) => Promise<readonly { name: string; kind: 'file' | 'dir' | 'other'; size: number; isLink?: boolean }[]>
    exists: (path: string) => Promise<boolean>
    stat: (path: string) => Promise<{ kind: 'file' | 'dir' | 'other'; size: number; mtimeMs: number }>
  }
  /** `$.store` 的宿主实现（缺省用进程内 Map，便于测试）。 */
  store?: { get: (k: string) => unknown; set: (k: string, v: unknown) => void; delete: (k: string) => void; keys: () => string[] }
}

export interface CcRuntime {
  readonly 缺口: readonly string[]
  readonly 注册s: readonly 注册[]
  派发: (名: string, e: Record<string, unknown>) => Promise<unknown>
  渲染: (e: Record<string, unknown>) => Promise<ModTreeNode | undefined>
  /** 当前打开的 pane（CC 的 `$.ui.open`）。 */
  打开s: () => readonly { id: string; title?: string; focus?: boolean }[]
  命令s: () => readonly { name: string; description: string }[]
  运行命令: (name: string, args?: string) => Promise<{ 文本?: string; 错误?: string }>
  /** surface 交互：按 pane requestId + key 调渲染期登记的回调。 */
  交互: (requestId: string, kind: 'press' | 'submit' | 'select', key: string, value?: string) => Promise<unknown>
  释放: () => void
}

const 钩子超时毫秒 = 5000

function 应用blit(node: ModTreeNode, 状态: Map<string, Map<string, { cells: string; columns: number; rows: number }>>, requestId: string): ModTreeNode {
  const 节点 = node as unknown as Record<string, unknown>
  let 新 = node
  if (节点.type === 'Raster' && typeof 节点.key === 'string') {
    const b = 状态.get(requestId)?.get(节点.key)
    if (b !== undefined) 新 = { ...(节点 as object), ...b } as ModTreeNode
  }
  const children = (新 as unknown as { children?: ModTreeNode[] }).children
  if (Array.isArray(children)) {
    新 = { ...(新 as object), children: children.map((c) => 应用blit(c, 状态, requestId)) } as ModTreeNode
  }
  return 新
}

export async function 启动CcMod(input: {
  modId: string
  modulePath?: string
  moduleSource?: string
  options?: Readonly<Record<string, unknown>>
  facts: CcFacts
  日志?: (level: 'log' | 'warn' | 'error', 文本: string) => void
}): Promise<CcRuntime> {
  const 注册s: 注册[] = []
  const 缺口 = new Set<string>()
  const 状态 = new Map<string, unknown>()
  const 定时器s = new Set<ReturnType<typeof setInterval> | ReturnType<typeof setTimeout>>()
  const 中止 = new AbortController()
  let 派发事件: (名: string, e: Record<string, unknown>) => Promise<unknown> = async () => undefined
  const 面板s = new Map<string, { id: string; title?: string; focus?: boolean }>()
  const blit状态 = new Map<string, Map<string, { cells: string; columns: number; rows: number }>>()
  const 命令表 = new Map<string, { description: string }>()
  /** requestId → kind → key → 回调（每次 Pane 渲染重建；stale key 不残留）。 */
  const 回调s = new Map<string, Map<string, Map<string, (v?: string) => unknown>>>()
  const 日志 = input.日志 ?? (() => {})

  const on = (名: string, a?: unknown, b?: unknown): void => {
    const handler = (typeof a === 'function' ? a : b) as Handler | undefined
    if (typeof handler !== 'function') throw new Error(`on(${名}) 缺 handler`)
    const matcher = typeof a === 'object' && a !== null ? (a as Record<string, unknown>) : undefined
    注册s.push({ 名, ...(matcher === undefined ? {} : { matcher }), handler })
  }

  const 键 = (k: { plugin?: unknown; key?: unknown }): string => `${String(k.plugin ?? input.modId)}:${String(k.key ?? '')}`
  const store内存 = new Map<string, unknown>()

  const $: CcDollar = {
    plugin: { name: input.modId, root: (input.modulePath ?? '').replace(/[/\\][^/\\]+$/, '') },
    session: {
      id: input.facts.sessionId,
      cwd: async () => input.facts.cwd,
      usage: input.facts.usage ?? (async () => ({ context: {} })),
    },
    state: {
      get: async (k) => ({ value: 状态.get(键(k)) }),
      set: async (k, v) => { 状态.set(键(k), v) },
    },
    ui: {
      resolve: (e) => {
        const rid = typeof (e as { requestId?: unknown })?.requestId === 'string' ? String((e as { requestId: string }).requestId) : ''
        清回调(rid)
        const 绑 = (kind: 'press' | 'submit' | 'select', 构造: (p?: Record<string, unknown>) => ModTreeNode, 字段: string) => (p: Record<string, unknown> = {}) => {
          const fn = p[字段]
          const key = typeof p.key === 'string' ? p.key : ''
          if (typeof fn === 'function' && key !== '') {
            const 层 = 回调s.get(rid) ?? (new Map())
            回调s.set(rid, 层)
            const 种 = 层.get(kind) ?? new Map()
            层.set(kind, 种)
            种.set(key, fn as (v?: string) => unknown)
          }
          return 构造(p)
        }
        return {
          ...元素表,
          Button: 绑('press', 元素表.Button, 'onPress'),
          Input: 绑('submit', 元素表.Input, 'onSubmit'),
          Select: 绑('select', 元素表.Select, 'onSelect'),
        }
      },
      open: async (o) => {
        const r = (typeof o === 'object' && o !== null ? o : {}) as Record<string, unknown>
        const pid = typeof r.id === 'string' ? r.id : ''
        if (pid === '') return { isPlaced: false, reason: 'ui.open 需要 id' }
        const 开 = { id: pid, ...(typeof r.title === 'string' ? { title: r.title } : {}), ...(r.focus === true ? { focus: true } : {}) }
        面板s.set(pid, 开)
        input.facts.onOpen?.(开)
        return { isPlaced: true }
      },
      close: async (o) => {
        const r = (typeof o === 'object' && o !== null ? o : {}) as Record<string, unknown>
        const pid = typeof r.id === 'string' ? r.id : ''
        if (pid !== '') { 清回调(pid); 面板s.delete(pid); blit状态.delete(pid); input.facts.onClose?.(pid) }
      },
      panes: async () => [...面板s.values()],
      invalidate: () => input.facts.onInvalidate?.(),
      status: (t) => input.facts.onStatus?.(t),
      toast: (t, ms) => input.facts.onToast?.(t, ms),
      log: (t) => input.facts.onLog?.(t),
      blit: async (o) => {
        const r = (typeof o === 'object' && o !== null ? o : {}) as Record<string, unknown>
        const requestId = typeof r.requestId === 'string' ? r.requestId : ''
        const key = typeof r.key === 'string' ? r.key : ''
        const cells = typeof r.cells === 'string' ? r.cells : ''
        const columns = typeof r.columns === 'number' ? r.columns : 0
        const rows = typeof r.rows === 'number' ? r.rows : 0
        if (requestId === '' || key === '') return { deny: 'ui.blit 需要 requestId 与 key' }
        if (!Number.isInteger(columns) || !Number.isInteger(rows) || columns < 1 || rows < 1 || columns > 200 || rows > 100) {
          return { deny: 'ui.blit 的 columns/rows 必须是 1..200 / 1..100 的整数' }
        }
        if (cells.length !== columns * rows) return { deny: 'ui.blit 的 cells 长度与 columns×rows 不符' }
        const 本 = blit状态.get(requestId) ?? new Map()
        本.set(key, { cells, columns, rows })
        blit状态.set(requestId, 本)
        input.facts.onBlit?.()
        return {}
      },
    },
    command: {
      register: async (spec) => {
        const s = (typeof spec === 'object' && spec !== null ? spec : {}) as Record<string, unknown>
        const 名 = typeof s.name === 'string' ? s.name : ''
        if (名 === '') throw new Error('command.register 需要 name')
        命令表.set(名, { description: typeof s.description === 'string' ? s.description : '' })
        input.facts.commandRegister?.(spec)
      },
    },
    prompt: { submit: async (v) => { if (input.facts.promptSubmit === undefined) throw new Error('no implementation for prompt.submit'); await input.facts.promptSubmit(v) } },
    clock: {
      now: () => Date.now(),
      sleep: (ms) => new Promise((r, j) => { const t = setTimeout(r, ms); 定时器s.add(t); 中止.signal.addEventListener('abort', () => { clearTimeout(t); j(new Error('aborted')) }, { once: true }) }),
      after: (ms, f) => { const t = setTimeout(f, ms); 定时器s.add(t); return { cancel: () => clearTimeout(t) } },
      every: (ms, f) => { const t = setInterval(f, ms); 定时器s.add(t); return { cancel: () => clearInterval(t) } },
    },
    store: {
      get: async (k) => input.facts.store === undefined ? store内存.get(k) : input.facts.store.get(k),
      set: async (k, v) => { if (input.facts.store === undefined) store内存.set(k, v); else input.facts.store.set(k, v) },
      delete: async (k) => { if (input.facts.store === undefined) store内存.delete(k); else input.facts.store.delete(k) },
      keys: async () => input.facts.store === undefined ? [...store内存.keys()] : input.facts.store.keys(),
    },
  }

  // `$.fs`：由宿主注入；没注入时调用即点名（不静默）
  Object.defineProperty($, 'fs', {
    get: () => {
      if (input.facts.fs === undefined) {
        return new Proxy({}, { get: (_t, method) => () => { const gap = `fs.${String(method)}`; 缺口.add(gap); throw new Error(`no implementation for ${gap}`) } })
      }
      return input.facts.fs
    },
  })


  Object.defineProperty($, 'http', {
    get: () => input.facts.http ?? new Proxy({}, { get: (_t, method) => () => { 缺口.add(`http.${String(method)}`); throw new Error(`no implementation for http.${String(method)}`) } }),
  })
  Object.defineProperty($, 'env', {
    get: () => input.facts.env ?? new Proxy({}, { get: (_t, method) => () => { 缺口.add(`env.${String(method)}`); throw new Error(`no implementation for env.${String(method)}`) } }),
  })
  const 工具表: unknown[] = []
  Object.defineProperty($, 'tool', {
    get: () => ({
      register: async (spec: unknown) => { 工具表.push(spec); input.facts.tool?.register(spec) },
      list: async () => input.facts.tool?.list() ?? 工具表,
      call: async (req: unknown) => {
        const r = (typeof req === 'object' && req !== null ? req : {}) as Record<string, unknown>
        const 工具 = String(r.tool ?? r.name ?? '')
        const { tool: _t, name: _n, input: 输入, ...其余 } = r
        const e = { tool: 工具, ...((typeof 输入 === 'object' && 输入 !== null ? 输入 : 其余) as Record<string, unknown>) }
        return await 派发事件('tool.call', e)
      },
    }),
  })
  Object.defineProperty($, 'noun', {
    get: () => ({
      event: async (名: string, payload: unknown) => { input.facts.nounEvent?.(名, payload) },
    }),
  })

  Object.defineProperty($, 'process', {
    get: () => input.facts.process ?? new Proxy({}, { get: (_t, method) => () => { 缺口.add(`process.${String(method)}`); throw new Error(`no implementation for process.${String(method)}`) } }),
  })

  缺口.add('ui.blit'); 缺口.add('ui.panes-mounted')
  const 模块 = input.moduleSource !== undefined
    ? await import(`data:text/javascript;base64,${Buffer.from(input.moduleSource, 'utf8').toString('base64')}`) as { register?: (on: unknown, options?: unknown) => unknown }
    : await import(pathToFileURL(input.modulePath ?? '').href) as { register?: (on: unknown, options?: unknown) => unknown }
  if (typeof 模块.register !== 'function') throw new Error(`mod ${input.modId} 没有导出 register`)
  await 模块.register(on, input.options ?? {})

  const 选中 = (名: string, e: Record<string, unknown>): 注册[] =>
    注册s.filter((r) => r.名 === 名 && (r.matcher === undefined || Object.entries(r.matcher).every(([k, v]) =>
      Array.isArray(v) ? v.includes(e[k]) : e[k] === v)))

  const 跑链 = async (hs: 注册[], i: number, e: Record<string, unknown>, 名 = ''): Promise<unknown> => {
    // CC 的 tool.call handler 会读 next() 的结果（工具结果对象）；链底给 `{}`，不给 undefined
    if (i >= hs.length) return 名 === 'tool.call' ? {} : undefined
    let 调过 = false
    let 下层: Promise<unknown> | undefined
    const next = ((e2?: Record<string, unknown>) => {
      if (调过) return 下层 ?? Promise.resolve(undefined)
      调过 = true
      下层 = 跑链(hs, i + 1, e2 ?? e, 名)
      return 下层
    }) as CcNext
    Object.defineProperty(next, 'signal', { value: 中止.signal })
    const 本层 = Promise.resolve(hs[i]!.handler($, e, next))
    const 结果 = await Promise.race([
      本层,
      new Promise((_, j) => {
        const t = setTimeout(() => j(new Error('hook 超时')), 钩子超时毫秒)
        定时器s.add(t)
        // then(清, 清)：两个分支都接住，避免制造未处理拒绝
        本层.then(() => { clearTimeout(t); 定时器s.delete(t) }, () => { clearTimeout(t); 定时器s.delete(t) })
      }),
    ]).catch((err: unknown) => { 日志('warn', `mod ${input.modId} 的 ${hs[i]!.名} 失败：${err instanceof Error ? err.message : String(err)}`); return 调过 ? 下层 : undefined })
    // 调过 next 时，本层返回 undefined 则用下层结果（与 CC 链一致）
    return 结果 === undefined && 调过 ? 下层 : 结果
  }

  派发事件 = async (名, e) => await 跑链(选中(名, e), 0, e, 名)

  const 清回调 = (rid: string): void => { if (rid !== '') 回调s.delete(rid) }

  return {
    get 缺口() { return [...缺口] },
    注册s,
    派发: async (名, e) => await 跑链(选中(名, e), 0, e, 名),
    打开s: () => [...面板s.values()],
    命令s: () => [...命令表.entries()].map(([name, v]) => ({ name, description: v.description })),
    交互: async (requestId, kind, key, value) => {
      const fn = 回调s.get(requestId)?.get(kind)?.get(key)
      if (fn === undefined) return undefined
      return await fn(value)
    },
    运行命令: async (name, args) => {
      const e = { command: name, args: args ?? '', presentation: { isFullscreen: false, columns: 120, rows: 30 } }
      const r = await 跑链(选中('command.run', e), 0, e, 'command.run')
      if (typeof r === 'object' && r !== null) {
        const o = r as Record<string, unknown>
        return { ...(typeof o.text === 'string' ? { 文本: o.text } : {}), ...(typeof o.deny === 'string' ? { 错误: o.deny } : {}) }
      }
      return {}
    },
    渲染: async (e) => {
      if (e.component === 'Pane' && typeof e.requestId === 'string') 清回调(e.requestId)
      const tree = await 跑链(选中('ui.render', e), 0, e, 'ui.render')
      if (tree === null || typeof tree !== 'object' || !('type' in tree)) return undefined
      const requestId = typeof e.requestId === 'string' ? e.requestId : ''
      return requestId === '' ? tree as ModTreeNode : 应用blit(tree as ModTreeNode, blit状态, requestId)
    },
    释放: () => { 中止.abort(); for (const t of 定时器s) { clearTimeout(t); clearInterval(t) } 定时器s.clear(); 回调s.clear(); 面板s.clear(); blit状态.clear() },
  }
}
