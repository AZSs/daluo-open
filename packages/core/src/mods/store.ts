/**
 * **mod 状态带的宿主侧**（`X-03`，spec/mods.md 决策 4 / 4′）：**加载时一次快照** + 一个「谁变了」的通知。
 *
 * 一期没有异步能力（沙箱里连 `Promise` 都删了），所以这张表**只会被加载期写一次**；
 * 通知机制留着是为了「以后有刷新入口时不必改这层」，但现在没有任何东西会触发第二次 `设`。
 *
 * 为什么不是「mod 推树、TUI 直接收」：TUI 是 React（Ink），它只在 state 变化时重画；
 * 而 mod 的调用发生在任意时刻（甚至不在 React 的提交阶段）。所以这里只持两样东西：
 * ①**当前要画的树**（`拉()` 每次都现算，不缓存渲染结果——与 wave 的 `revision` 同思路，
 * 一期没做 revision：树只有一棵、宿主只有一端）；②一个订阅器（变了就通知 TUI 重画）。
 *
 * **进程内运行态**（原则 1 豁免）：这里面没有一个字节是会话真相，进程死即灭。
 */
import { ModTreeError, 渲染树, type ModTreeNode } from './tree.ts'

export interface ModBandState {
  /** 每个 mod 当前报的**状态带**树（按 mod id 排序输出，顺序稳定 ⇒ 快照可比较）。 */
  树s: Map<string, ModTreeNode>
  /** 每个 mod 的**一行常驻状态**（`$.ui.status`）。 */
  状态s: Map<string, string>
  /** 每个 mod 的**短暂提示**（`$.ui.toast`），带过期时刻。 */
  提示s: Map<string, { text: string; expires: number }>
  /** `$.ui.open` 的请求：surface 据此切/聚焦面板（`seq` 单调，surface 只处理新的）。 */
  打开s: Map<string, { focus: boolean; rows?: number; seq: number; epoch: string }>
  /** `$.command.register` 的声明（每 mod 一份）。 */
  命令s: Map<string, Record<string, { description: string }>>
  /** CC `commands/*.md` 解析出的提示词命令（每包一份；执行时走 `$.prompt`）。 */
  提示命令s: Map<string, Record<string, 提示命令>>
  /** `$.prompt.fill/submit` 的一次性请求（surface 消费后即删，不重放）。 */
  prompt请求s: readonly ModPromptRequest[]
  /** 每个 mod 当前报的**面板**树（桌面端画在侧边/输入框上方；带宽/高度另算）。 */
  面板s: Map<string, ModTreeNode>
  /** 坏掉的 mod（id → 一句话原因）：**留在面上**，不静默跳过。 */
  坏的: Map<string, string>
}

/**
 * `$.prompt.*` 的请求（AC-33）：`fill` 只填输入框；`submit` 提交。
 * 同一帧先 fill 后 submit 会在 store 里合并成一条 `submit`（带 text）——surface 不必赌渲染时序。
 */
/** 一条 CC 命令（markdown）的存储形态；`prompt` 只在宿主执行时读，不进 `命令s()` 快照。 */
export interface 提示命令 {
  readonly description: string
  readonly argumentHint?: string
  /** CC frontmatter `arguments:` 的命名参数（正文 `$name`）。 */
  readonly arguments?: readonly string[]
  readonly prompt: string
}

export type ModPromptRequest =
  | { readonly id: string; readonly seq: number; readonly kind: 'fill'; readonly text: string }
  | { readonly id: string; readonly seq: number; readonly kind: 'submit'; readonly text?: string }

/**
 * 状态带的**总行数上限**（`X-03` 第一轮审查 P0）：状态带挤掉消息区是「装个 mod 就版式坏掉」的形态，
 * 而 mod 是用户装的东西——它不该能改变主界面可用高度。超了就**如实折叠**（最后一行说明还剩几条）。
 */
export const MOD_BAND_MAX_LINES = 2

export function createModBandStore() {
  let 状态: ModBandState = { 树s: new Map(), 面板s: new Map(), 状态s: new Map(), 提示s: new Map(), 打开s: new Map(), 命令s: new Map(), 提示命令s: new Map(), prompt请求s: [], 坏的: new Map() }
  /** prompt 请求的序号（单调；surface 按它消费，避免误删新请求）。 */
  let promptSeq = 0
  /** open 请求的序号：web 两处拉取器共用去重，保证每个请求只触发一次。 */
  let openSeq = 0
  /** store 代际：进程重启后 seq 会从 1 重来，surface 靠它重置「已见」而不是永久吞掉新请求。 */
  const openEpoch = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  /** 每个 store 一份：多 manager 同 id 不互相 clearTimeout（复核 P2）。 */
  const 提示定时器s = new Map<string, ReturnType<typeof setTimeout>>()
  const 订阅者 = new Set<() => void>()
  let 快照行: readonly string[] = []
  /** 树的版本号：每次状态变化 +1。surface 用它丢弃比已显示版本更旧的回复（拉取式协议）。 */
  let 版本 = 0
  const 重算 = (): void => {
    /**
     * **不 spread 整棵树的行**（对抗复核实测 P1）：`出.push(...树文本行(...))` 在 20 万行时
     * 直接 `RangeError`，整个 mod 面会被 manager 兜成空。
     * **每个 mod 最多占 1 行**、跳过空行：2 行封顶下，一个吵闹的 mod 不许把别的 mod 全挤掉。
     * `⚠` 排最前（坏 mod 必须可见）。
     */
    const 出: string[] = []
    let 总行 = 0
    const 收 = (文本: string, 每项最多 = 1): void => {
      let 起始 = 0
      let 已加 = 0
      for (let i = 0; i <= 文本.length; i += 1) {
        if (i !== 文本.length && 文本.charCodeAt(i) !== 10) continue
        const 段 = 文本.slice(起始, i)
        起始 = i + 1
        if (段.trim() === '') continue
        总行 += 1
        if (出.length < MOD_BAND_MAX_LINES && 已加 < 每项最多) {
          出.push(段)
          已加 += 1
        }
      }
    }
    for (const id of [...状态.坏的.keys()].sort()) 收(`⚠ mod ${id} 坏了：${状态.坏的.get(id) ?? '未知原因'}`)
    for (const id of [...状态.树s.keys()].sort()) {
      const 文本 = 渲染树(状态.树s.get(id)).map((段) => 段.text).join('\n')
      收(文本, 1)
    }
    const 新快照 = 总行 <= MOD_BAND_MAX_LINES
      ? 出
      : [
        ...出.slice(0, MOD_BAND_MAX_LINES),
        `…另有 ${String(总行 - 出.length)} 行 mod 状态带未显示（上限 ${String(MOD_BAND_MAX_LINES)} 行）`,
      ]
    // 内容没变就**保持同一个引用**（Ink 的 useSyncExternalStore 要求；面板更新不该让带重渲染）
    if (新快照.length === 快照行.length && 新快照.every((行, i) => 行 === 快照行[i])) return
    快照行 = 新快照
  }
  const 同树 = (a: ModTreeNode | undefined, b: ModTreeNode | undefined): boolean =>
    a === b || JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
  const 通知 = (): void => {
    版本 += 1
    重算()
    for (const f of 订阅者) f()
  }
  return {
    /** 某个 mod 报出新树（`undefined` = 它不再画）。 */
    设: (id: string, tree: ModTreeNode | undefined): void => {
      // 没变就不通知：revision 只在真实变化时 +1（对抗复核 P2）
      if (同树(状态.树s.get(id), tree) && !状态.坏的.has(id)) return
      const 新 = new Map(状态.树s)
      if (tree === undefined) 新.delete(id)
      else 新.set(id, tree)
      const 坏 = new Map(状态.坏的)
      坏.delete(id) // 能报出树就说明它好了
      状态 = { ...状态, 树s: 新, 坏的: 坏 }
      通知()
    },
    /** 某个 mod 加载/调用失败：**记在面上**（`⚠` 行），不只是打日志。 */
    记坏: (id: string, 原因: string): void => {
      // 同一句原因重复记不该涨 revision
      if (状态.坏的.get(id) === 原因) return
      const 坏 = new Map(状态.坏的)
      坏.set(id, 原因)
      状态 = { ...状态, 坏的: 坏 }
      通知()
    },
    /** TUI 每帧拉一次（返回**同一个数组引用**直到下一次变化——Ink 的快照要求）。 */
    快照: (): readonly string[] => 快照行,
    订阅: (f: () => void): (() => void) => {
      订阅者.add(f)
      return () => { 订阅者.delete(f) }
    },
    /** 当前版本（每次 `设` / `记坏` 都 +1；surface 用它丢弃旧帧）。 */
    版本: (): number => 版本,
    /** 某个 mod 报出面板树（`undefined` = 收起）。 */
    设面板: (id: string, tree: ModTreeNode | undefined): void => {
      if (tree === undefined) {
        // **先清 `打开s` 再判「树没变」**：没有面板时同一个 undefined 也早退，否则 open 请求永远清不掉
        const 要清 = 状态.面板s.has(id) || 状态.打开s.has(id)
        if (!要清) return
        const 新 = new Map(状态.面板s)
        新.delete(id)
        const 开 = new Map(状态.打开s)
        开.delete(id)
        状态 = { ...状态, 面板s: 新, 打开s: 开 }
        通知()
        return
      }
      if (同树(状态.面板s.get(id), tree)) return
      const 新 = new Map(状态.面板s)
      新.set(id, tree)
      状态 = { ...状态, 面板s: 新 }
      通知()
    },
    /** 某个 mod 报出常驻状态行（`undefined` = 清掉）。 */
    设状态: (id: string, 文本: string | undefined): void => {
      if (状态.状态s.get(id) === 文本) return
      const 新 = new Map(状态.状态s)
      if (文本 === undefined) 新.delete(id)
      else 新.set(id, 文本)
      状态 = { ...状态, 状态s: 新 }
      通知()
    },
    /** `$.ui.open` 请求（surface 切/聚焦面板）。 */
    设打开: (id: string, opts: { focus: boolean; rows?: number }): void => {
      openSeq += 1
      const 新 = new Map(状态.打开s)
      新.set(id, { ...opts, seq: openSeq, epoch: openEpoch })
      状态 = { ...状态, 打开s: 新 }
      通知()
    },
    /** 登记命令（整份替换；空对象 = 清掉）。 */
    设命令s: (id: string, cmds: Record<string, { description: string }>): void => {
      const 新 = new Map(状态.命令s)
      if (Object.keys(cmds).length === 0) 新.delete(id)
      else 新.set(id, cmds)
      状态 = { ...状态, 命令s: 新 }
      通知()
    },
    /** CC `commands/*.md` 的整份声明（空对象 = 清掉）。 */
    设提示命令s: (id: string, cmds: Record<string, 提示命令>): void => {
      const 新 = new Map(状态.提示命令s)
      if (Object.keys(cmds).length === 0) 新.delete(id)
      else 新.set(id, cmds)
      状态 = { ...状态, 提示命令s: 新 }
      通知()
    },
    /** 取一条提示词命令的模板（执行面用；不进快照）。 */
    提示命令: (id: string, name: string): 提示命令 | undefined => 状态.提示命令s.get(id)?.[name],
    /** 当前命令声明（mod 命令 + CC 提示词命令，按 id 排序；模板不进快照）。 */
    命令s: (): readonly { id: string; commands: Record<string, { description: string; argumentHint?: string; prompt?: boolean }> }[] => {
      const ids = new Set([...状态.命令s.keys(), ...状态.提示命令s.keys()])
      return [...ids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).map((id) => {
        const commands: Record<string, { description: string; argumentHint?: string; prompt?: boolean }> = { ...(状态.命令s.get(id) ?? {}) }
        for (const [名, c] of Object.entries(状态.提示命令s.get(id) ?? {})) {
          commands[名] = { description: c.description, ...(c.argumentHint === undefined ? {} : { argumentHint: c.argumentHint }), prompt: true }
        }
        return { id, commands }
      })
    },
    /**
     * `$.prompt.*` 请求（AC-33）。**同帧 fill → submit 合并**成一条带 text 的 submit：
     * 否则 surface 得赌「设完 editor 再提交」的渲染时序（TUI 与桌面各有一套，赌不起）。
     */
    设prompt: (id: string, req: { kind: 'fill'; text: string } | { kind: 'submit'; text?: string }): void => {
      const 当前 = 状态.prompt请求s
      const 尾 = 当前[当前.length - 1]
      promptSeq += 1
      const 合并 = req.kind === 'submit' && 尾 !== undefined && 尾.id === id && 尾.kind === 'fill'
      const 新项: ModPromptRequest = req.kind === 'fill'
        ? { id, seq: promptSeq, kind: 'fill', text: req.text }
        : 合并
          ? { id, seq: promptSeq, kind: 'submit', text: 尾.text }
          : { id, seq: promptSeq, kind: 'submit', ...(req.text === undefined ? {} : { text: req.text }) }
      // 没有消费面时也不能无界增长：保留最近 32 条（最旧的丢掉）
      const 下一 = 合并 ? [...当前.slice(0, -1), 新项] : [...当前, 新项]
      状态 = { ...状态, prompt请求s: 下一.slice(-32) }
      通知()
    },
    /** 未消费的 prompt 请求（顺序 = 产生顺序；surface 取走后必须调 `取走prompt请求`）。 */
    prompt请求s: (): readonly ModPromptRequest[] => 状态.prompt请求s,
    /** surface 消费请求：给 seq 删这一条；不给就全清。返回**被取走的**那些。 */
    取走prompt请求: (seq?: number): readonly ModPromptRequest[] => {
      const 当前 = 状态.prompt请求s
      if (当前.length === 0) return 当前
      const 取走 = seq === undefined ? 当前 : 当前.filter((r) => r.seq === seq)
      if (取走.length === 0) return 取走
      const 下一 = seq === undefined ? [] : 当前.filter((r) => r.seq !== seq)
      状态 = { ...状态, prompt请求s: 下一 }
      通知()
      return 取走
    },
    /** 当前 open 请求（按 id 排序）。 */
    打开s: (): readonly { id: string; focus: boolean; rows?: number; seq: number; epoch: string }[] =>
      [...状态.打开s.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([id, o]) => ({ id, ...o })),
    /** 一次性短提示（`$.ui.toast`）；TTL 默认 3s，夹在 200ms..10s。 */
    设提示: (id: string, 文本: string, ttlMs?: number): void => {
      const 规范 = 文本.replace(/\n/g, ' ').slice(0, 500)
      if (规范 === '') return
      const ttl = Math.min(10_000, Math.max(200, ttlMs !== undefined && Number.isFinite(ttlMs) ? ttlMs : 3000))
      const 旧 = 提示定时器s.get(id)
      if (旧 !== undefined) clearTimeout(旧)
      const 新 = new Map(状态.提示s)
      新.set(id, { text: 规范, expires: Date.now() + ttl })
      状态 = { ...状态, 提示s: 新 }
      通知()
      const t = setTimeout(() => {
        const 当前 = 状态.提示s.get(id)
        if (当前 === undefined || 当前.expires > Date.now()) return
        const 再 = new Map(状态.提示s)
        再.delete(id)
        状态 = { ...状态, 提示s: 再 }
        提示定时器s.delete(id)
        通知()
      }, ttl)
      t.unref?.()
      提示定时器s.set(id, t)
    },
    /** 未过期提示的详情（含 expiresAt；web 用它排自动重拉）。 */
    提示详情s: (): readonly { text: string; expiresAt: number }[] => {
      const now = Date.now()
      return [...状态.提示s.entries()]
        .filter(([, v]) => v.expires > now)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([, v]) => ({ text: v.text, expiresAt: v.expires }))
    },
    /** 当前未过期的提示（按 id 排序）。 */
    提示s: (): readonly string[] => {
      const now = Date.now()
      return [...状态.提示s.entries()]
        .filter(([, v]) => v.expires > now)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([, v]) => v.text)
    },
    /** `$.ui.invalidate()`：树没变，但版本 +1、通知 surface 重拉。 */
    失效: (): void => {
      版本 += 1
      for (const f of 订阅者) f()
    },
    /** 关闭：清掉所有 toast 定时器（dispose / 热重载前清空用；幂等）。 */
    关闭: (): void => {
      for (const t of 提示定时器s.values()) clearTimeout(t)
      提示定时器s.clear()
      状态 = { 树s: new Map(), 面板s: new Map(), 状态s: new Map(), 提示s: new Map(), 打开s: new Map(), 命令s: new Map(), 提示命令s: new Map(), prompt请求s: [], 坏的: new Map() }
      // 清空也是一次真实变化：surface 要重拉（热重载靠这条把旧树撤掉）
      通知()
    },
    /**
     * **热重载后清掉已不存在的 mod**（AC-42）：只保留给定 id 的条目。
     * 为什么不是先 `关闭()` 再加载：那样加载一异常就丢了旧面（与「失败保留旧实例」矛盾）。
     */
    保留: (ids: ReadonlySet<string>): void => {
      const 筛 = <T>(m: Map<string, T>): Map<string, T> => {
        const 新 = new Map<string, T>()
        for (const [k, v] of m) if (ids.has(k)) 新.set(k, v)
        return 新
      }
      状态 = {
        ...状态,
        树s: 筛(状态.树s),
        面板s: 筛(状态.面板s),
        状态s: 筛(状态.状态s),
        提示s: 筛(状态.提示s),
        打开s: 筛(状态.打开s),
        命令s: 筛(状态.命令s),
        提示命令s: 筛(状态.提示命令s),
        坏的: 筛(状态.坏的),
        prompt请求s: 状态.prompt请求s.filter((r) => ids.has(r.id)),
      }
      通知()
    },
    /** 隔离宿主镜像：整份替换 open 请求（保留子进程侧 seq/epoch，避免 surface 去重失效）。 */
    镜像打开s: (entries: readonly { id: string; focus: boolean; rows?: number; seq: number; epoch: string }[]): void => {
      const 新 = new Map<string, { focus: boolean; rows?: number; seq: number; epoch: string }>()
      for (const e of entries) 新.set(e.id, { focus: e.focus, ...(e.rows === undefined ? {} : { rows: e.rows }), seq: e.seq, epoch: e.epoch })
      状态 = { ...状态, 打开s: 新 }
      通知()
    },
    /** 隔离宿主镜像：整份替换 prompt 请求（保留子进程侧 seq，取走时按 seq 回传）。 */
    镜像prompt请求s: (entries: readonly ModPromptRequest[]): void => {
      状态 = { ...状态, prompt请求s: [...entries] }
      通知()
    },
    /** 隔离宿主镜像：toast（expires 是子进程的绝对时刻，父进程按自身时钟换算剩余 TTL）。 */
    镜像提示s: (entries: readonly { id: string; text: string; expires: number }[]): void => {
      const now = Date.now()
      const 新 = new Map<string, { text: string; expires: number }>()
      for (const e of entries) {
        const 剩 = Math.max(0, e.expires - now)
        if (剩 > 0) 新.set(e.id, { text: e.text, expires: e.expires })
      }
      状态 = { ...状态, 提示s: 新 }
      通知()
    },
    /** toast 详情（带 id；镜像帧用）。 */
    提示镜像s: (): readonly { id: string; text: string; expires: number }[] =>
      [...状态.提示s.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([id, v]) => ({ id, text: v.text, expires: v.expires })),

    /** 当前各 mod 的状态行（按 id 排序）。 */
    状态行s: (): readonly string[] => [...状态.状态s.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, t]) => t),
    /** 状态行详情（id → 文本）：隔离宿主把渲染态镜像回父进程时用。 */
    状态详情s: (): readonly { id: string; 文本: string }[] =>
      [...状态.状态s.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([id, 文本]) => ({ id, 文本 })),
    /** 当前各 mod 报的树（拷贝一份；surface 拉取式地读，不持有内部 Map）。 */
    树s: (): ReadonlyMap<string, ModTreeNode> => new Map(状态.树s),
    /** 当前各 mod 报的面板树。 */
    面板s: (): ReadonlyMap<string, ModTreeNode> => new Map(状态.面板s),
    /** 测试/诊断用：当前的 mod 清单（带 + 面板，去重）。 */
    mods: (): string[] => [...new Set([...状态.树s.keys(), ...状态.面板s.keys()])].sort(),
  }
}

export type ModBandStore = ReturnType<typeof createModBandStore>

export { ModTreeError }
