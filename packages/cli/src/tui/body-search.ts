/**
 * **消息区搜索**（spec/tui.md 刀82）：`Ctrl+F` 在**已经画出来的那些行**里找一句话。
 *
 * 为什么需要：alt screen 没有 scrollback（刀7），找东西只能靠 `PgUp` 一页一页翻；刀80 的
 * `↕ 12–33/128` 告诉了你「在哪一屏、共多少」，但它答不了「你要找的那句在第几行」。会话长到
 * 几百行时（一场真跑动辄几十条工具卡 + 长回答），「刚才那个报错是怎么写的」只能一路盲翻。
 * 已有的两条「找」都不管这里：`Ctrl+R` 找的是**输入历史**、`/resume` 找的是**会话**。
 *
 * 三处取舍：
 * 1. **搜的是渲染行、不是原文**（`bodyLines` 的产物）。屏上有什么就能搜什么——折行的续行、
 *    工具卡摘要、markdown 渲染后的样子；搜原文会出现「模型说这句话，屏上却搜不到」（代码框
 *    折行、表格按列重排都会改掉原文的字面）。代价如实记：搜不到「被折叠起来没画出来的行」
 *    （思维链默认折叠、工具卡正文收起），要搜它得先 `Ctrl+O` 展开。
 * 2. **从最新往旧找**（`hits` 新 → 旧）：刚看过的那句在近处，翻的第一下就该落在它身上。
 * 3. **关键词只追加、只退格**（不做词内光标）：与 `Ctrl+R` 同一条理由——reverse-i-search 里
 *    没人是来改中间那个字的，为它再养一套光标只会多一处不一致（输入区与提问块各有一套已够）。
 *
 * 不碰输入区：搜索词画在**输入区上方那一行**（与 `Ctrl+R` 的搜索行同一个位置、同一个通道），
 * 草稿一个字不动 ⇒ 取消（`Esc`）不需要「还原草稿」这一步，也就没有丢草稿的可能。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { Key } from 'ink'

import { bodyLines, expandFolds, type TuiModel } from './screen.ts'
import { DARK, type Theme } from './theme.ts'
import { clipToWidth, displayWidth, 去Sgr } from './text-width.ts'

/** 一条命中：行号（`bodyLines` 的 **0 基**下标）+ 那一行的可见文本（去色、去两侧空白）。 */
export interface BodyHit {
  行: number
  文本: string
}

export interface BodySearchState {
  /** 搜索词。空 ⇒ 没有命中集（刚打开还没说话，跳是没意义的）。 */
  query: string
  /** 打开搜索**之前**的滚动位置：`Esc` 取消要回到这里，`Enter` 留下则不再回来。 */
  origin: { scrollTop: number; follow: boolean }
  /** 当前命中下标（0 = **最新**那条命中）。命中集变短时以夹过的为准。 */
  idx: number
}

export function openBodySearch(origin: BodySearchState['origin']): BodySearchState {
  return { query: '', origin, idx: 0 }
}

/**
 * 命中集（**新 → 旧**）。空/纯空白查询 = 空集（同 `matchHistory` 的判据 3：还没说要找什么，
 * 就别先把视口拽走）。
 *
 * 大小写不敏感：用户记的是「那句话说过」，不是「它当初大小写是哪种」。
 */
export function matchBody(
  model: TuiModel, 宽: number | undefined, query: string, 主题: Theme = DARK,
): BodyHit[] {
  const q = query.trim().toLowerCase()
  if (q === '') return []
  const 行们 = bodyLines(model, 主题, 宽)
  const out: BodyHit[] = []
  for (let i = 行们.length - 1; i >= 0; i--) {
    const 净 = 去Sgr(行们[i] ?? '').trim()
    if (净.toLowerCase().includes(q)) out.push({ 行: i, 文本: 净 })
  }
  return out
}

/** 当前这一条（命中集变短时夹一次——`onChange` 之后 `idx` 可能落在界外）。 */
export function currentHit(hits: readonly BodyHit[], s: BodySearchState): BodyHit | undefined {
  if (hits.length === 0) return undefined
  return hits[Math.min(Math.max(0, s.idx), hits.length - 1)]
}

/**
 * 把命中那一行挪到窗口**中间**：上下文各一半，比贴在顶/底更容易读出「这句在说什么」。
 * 夹在 `[0, 总行数 - 可见行数]`：命中最新的几条时窗口本来就在底，夹住才不会露出空白。
 */
export function centerOn(行: number, height: number, 总行数: number): { scrollTop: number; follow: boolean } {
  const maxTop = Math.max(0, 总行数 - height)
  const top = Math.min(Math.max(0, 行 - Math.floor(height / 2)), maxTop)
  // `follow` 恒 false：搜索是「看别处」，哪怕夹出来正好落在底部也不该重新吸底
  // （吸底之后新内容一到，视口就从你找到的那句上滑走了）。
  return { scrollTop: top, follow: false }
}

/**
 * 提示行（输入区上方那一行）：`/ 关键词▏ · 命中 3/12 · ↑↓ 翻 · Enter 留下 · Esc 取消`。
 *
 * **按宽收档**（刀44/刀45 的纪律）：窄屏上留着全档就会折出第二行、把整帧撑高一行（那一行的
 * 预算已经算进 `height` 了，多折一行等于又吃掉一格消息区）。三档：
 * 宽裕 → 全档；中档 → 去掉「↑↓ 翻」（`↑↓` 在搜索态里是仅有的操作，但宽不够时先保「怎么退出去」
 * 和「找到几条」）；极窄 → 只剩「几条 + 怎么退」。
 */
export function bodySearchHint(s: BodySearchState, 命中数: number, 宽?: number): string {
  const 词 = `/ ${s.query}▏`
  const 序号 = Math.min(Math.max(0, s.idx), Math.max(0, 命中数 - 1)) + 1
  const 位置 = s.query.trim() === ''
    ? '输入关键词'
    : 命中数 === 0 ? '没有命中' : `命中 ${序号}/${命中数}`
  const 档们 = [
    `${词} · ${位置} · ↑↓ 翻 · Enter 留下 · Esc 取消`,
    `${词} · ${位置} · Esc 取消`,
    `${词} · ${s.query.trim() === '' ? '输入关键词' : `${序号}/${命中数}`} · Esc`,
  ]
  if (宽 === undefined) return 档们[0]!
  const 合适 = 档们.find((段) => displayWidth(段) <= 宽)
  // 连最短档都放不下（极窄终端）⇒ 硬裁：这一行**必须是单行**，折了就会把消息区顶掉一行。
  return 合适 ?? clipToWidth(档们[档们.length - 1]!, Math.max(1, 宽))
}

/** 一键的结果：新状态 +（可能要做的）视口动作。`关闭` 一旦给出，调用方按它收尾。 */
export interface BodySearchKeyResult {
  state: BodySearchState
  /** 要滚到的行（`centerOn` 之后的位置）；`undefined` = 这一键不动视口。 */
  滚动?: { scrollTop: number; follow: boolean }
  关闭?: 'confirm' | 'cancel'
}

/**
 * 搜索态的键位。**所有键都被吞掉**（搜索是模态：这一层占着输入区上方那一行，漏下去的键会在
 * 你看不见的地方改草稿——同 `overlay-keys.ts` 里四类浮层的那条理由）。
 */
export function bodySearchKey(
  s: BodySearchState,
  hits: readonly BodyHit[],
  input: string,
  key: Key,
  o: { height: number; 总行数: number },
): BodySearchKeyResult {
  if (key.escape || (key.ctrl && input === 'c')) return { state: s, 关闭: 'cancel' }
  if (key.return) return { state: s, 关闭: 'confirm' }
  // `↑` = 更早的一条（屏幕上往上找）、`↓` = 更近的一条：与 `Ctrl+R` 的翻历史同一个方向感。
  if (key.upArrow || key.downArrow) {
    if (hits.length === 0) return { state: s }
    const 基 = Math.min(Math.max(0, s.idx), hits.length - 1)
    const idx = key.upArrow ? (基 + 1 >= hits.length ? 0 : 基 + 1) : (基 <= 0 ? hits.length - 1 : 基 - 1)
    const 中 = hits[idx]!
    return { state: { ...s, idx }, 滚动: centerOn(中.行, o.height, o.总行数) }
  }
  if (key.backspace || key.delete) {
    const query = [...s.query].slice(0, -1).join('')
    // 退成空 ⇒ 回到打开前的位置（等价于「还没开始找」，视口不该停在上一次的命中上）
    return query === ''
      ? { state: { ...s, query, idx: 0 }, 滚动: s.origin }
      : { state: { ...s, query, idx: 0 } }
  }
  if (key.ctrl || key.meta || input === '') return { state: s }
  if (input < ' ') return { state: s }
  // 整段收（一个 chunk 可能两三个中文字）。
  return { state: { ...s, query: s.query + input, idx: 0 } }
}

/** 提示行 + 键位分派：`app.ts` 只接线，不装状态机（它顶着 800 行预算）。 */
export interface BodySearchApi {
  /** 输入区上方那一行（`null` = 没在搜）——直接交给 `menuView` 的 `搜索行`。 */
  提示行: string | null
  /** 当前搜索词（`undefined` = 没在搜或还没输入）——交给 `bodyView` 的 `关键词` 去上反色。 */
  关键词: string | undefined
  /**
   * 搜索期间**该拿去渲染**的模型（刀87）：全展开的那份副本；没在搜就是 `undefined`。
   *
   * 为什么必须由本 hook 交出去、而不是壳自己 `expandFolds` 一遍：命中行号是在**展开后**的
   * 坐标系里算的（`matchBody` / `centerOn` / `bodyLines` 三者同一份），壳要是拿未展开的模型去
   * 画，`scrollTop` 会落在另一个坐标系里 ⇒ 「跳过去了」但屏上不是那一行。
   */
  模型: TuiModel | undefined
  打开: () => void
  /** 这一键归不归搜索（`true` = 已吞掉）。**必须排在浮层分派之前**。 */
  分派: (input: string, key: Key) => boolean
}

export function useBodySearch(o: {
  model: TuiModel
  主题: Theme
  内容宽: number
  /**
   * 消息区**可见行数**（`bodyHeight` 的产物）。给的是 getter 而不是数：这个数本身要减掉
   * 「提示行占的那一行」，而提示行有没有又取决于本 hook ⇒ 直接要数会绕成一个循环依赖。
   * getter 只在按键/查询变化时求值（那时 `height` 早已算出），绕开循环。
   */
  高: () => number
  /** 视口动作（当前内容的总行数由本 hook 自己算，与 `bodyLines` 同一份）。 */
  落滚动: (next: { scrollTop: number; follow: boolean }) => void
}): BodySearchApi {
  const [s, setS] = useState<BodySearchState | null>(null)
  /**
   * 搜索期间用的模型（刀87）：**全展开**的那份副本。折叠着的卡正文（`Ctrl+O` 才展开）里的字
   * 在这一份里才算得进 `bodyLines`，于是「刚才那条命令的报错」也搜得到。
   * 没在搜时是 `undefined`——壳那边就照原样画，折叠状态一个字节都不动。
   */
  const 搜模型 = useMemo(() => (s === null ? undefined : expandFolds(o.model)), [o.model, s === null])
  const 用 = 搜模型 ?? o.model
  // `bodyLines` 自己有两级缓存（刀70），所以这一份与渲染用的是同一个数组、不额外折行。
  const 行数 = useMemo(() => bodyLines(用, o.主题, o.内容宽).length, [用, o.主题, o.内容宽])
  const hits = useMemo(
    () => (s === null ? [] : matchBody(用, o.内容宽, s.query, o.主题)),
    [用, o.内容宽, o.主题, s?.query],
  )

  const 打开 = useCallback(() => {
    setS(openBodySearch({ scrollTop: o.model.scrollTop, follow: o.model.follow }))
  }, [o.model.scrollTop, o.model.follow])

  const 分派 = useCallback((input: string, key: Key): boolean => {
    if (s === null) return false
    const r = bodySearchKey(s, hits, input, key, { height: o.高(), 总行数: 行数 })
    if (r.state !== s) setS(r.state)
    if (r.滚动 !== undefined) o.落滚动(r.滚动)
    if (r.关闭 === 'cancel') {
      setS(null)
      o.落滚动(s.origin) // 取消 = 回到你按 `Ctrl+F` 那一刻的位置
    }
    if (r.关闭 === 'confirm') setS(null)
    return true
  }, [s, hits, o])

  /**
   * 关键词一变就**跳到最新那条命中**：不跳的话「打了字屏上却没动」看起来像坏了（用户还以为
   * 没有命中）；跳过去之后提示行那句「命中 3/12」才有对应的东西可看。
   *
   * 只跟 `query`（`↑↓` 改的是 `idx`，那一路由 `bodySearchKey` 自己给滚动位置），
   * 免得每按一次上/下都先被这个 effect 拽回第一条。
   */
  const 查询 = s?.query
  useEffect(() => {
    if (s === null || 查询 === undefined || 查询.trim() === '') return
    const 中 = hits[0]
    if (中 !== undefined) o.落滚动(centerOn(中.行, o.高(), 行数))
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只跟查询：`hits` 每帧都是新数组
  }, [查询])

  const 提示行 = s === null
    ? null
    : bodySearchHint(s, hits.length, o.内容宽)
  return {
    提示行,
    关键词: (s?.query ?? '').trim() === '' ? undefined : s!.query,
    模型: 搜模型,
    打开,
    分派,
  }
}
