/**
 * 反向历史搜索（spec/tui.md 刀12）：**纯查询 + 纯游标**，不碰 React、不碰会话。
 *
 * 形状取 bash / `codex` `history_search.rs` 的 reverse-i-search：输入区**当场预览**命中的那条，
 * `Ctrl+R`/`↑` 往更早走、`↓` 往更近走，Enter **采纳**（只填进输入区，不提交）、Esc 取消并还回草稿。
 * 另一支做法是弹个列表（`dsh-TUI` `HistorySearchDialog.tsx`、`wave-agent` `HistorySearch.tsx:29-54`）——
 * 那要先有模态层，本仓还没有（刀16 才建）。预览式与现有输入区零冲突，先落这支。
 *
 * 三条判据（都有上游实证）：
 * 1. **大小写不敏感的子串命中**（`dsh-TUI` `Chat.tsx:4191-4195`、`codex` `case_insensitive_match_ranges`）：
 *    用户记的是「我说过什么」，不是「我当初怎么打的大小写」。
 * 2. **相同文本只留最新一条**（`claudecode` `useHistorySearch.ts:48,116` 的 `seenPrompts`）：
 *    同一句话反复问过八遍，翻第八次没有意义，还把「更早」翻不到头。
 * 3. **查询为空 = 不预览**（`codex` 测试 `history_search_opens_without_previewing_latest_entry`）：
 *    刚按下 `Ctrl+R` 就把草稿换成历史最后一条，等于用户还没说要找什么，输入就被改了。
 */
import type { EditorState } from './editor.ts'

/** 搜索态：搜索词 + 开搜索前的**草稿状态** + 匹配游标。 */
export interface SearchState {
  /** 搜索词：只追加、只退格，不做词内光标（reverse-i-search 里没人是来改中间那个字的）。 */
  query: string
  /**
   * 开搜索前的草稿存**整个 `EditorState`**，不是文本——草稿里可能有折叠的粘贴块
   * （`[粘贴 #1 +42 行]`），只留文本再用 `editorFromText` 还原会丢掉 `pastes` 表，
   * 取消搜索后一提交就把占位符原样发给模型。编辑器状态是不变的（每个算子返回新对象），存引用安全。
   */
  draft: EditorState
  /** 在当前命中集里的位置（0 = 最新一条）。**只是「意向」**：命中集变短时以 `searchIndex` 夹过的为准。 */
  idx: number
}

/** 开一次搜索（`query` 空 ⇒ 命中集空 ⇒ 输入区仍是草稿，见文件头判据 3）。 */
export function openSearch(draft: EditorState): SearchState {
  return { query: '', draft, idx: 0 }
}

/** 命中集（**新 → 旧**）；空/纯空白查询 = 没有命中集。 */
export function matchHistory(history: readonly string[], query: string): string[] {
  const q = query.trim().toLowerCase()
  if (!q) return []
  const 见过 = new Set<string>()
  const out: string[] = []
  for (let i = history.length - 1; i >= 0; i--) {
    const e = history[i] ?? ''
    if (!e.toLowerCase().includes(q) || 见过.has(e)) continue
    见过.add(e)
    out.push(e)
  }
  return out
}

/** 夹过的游标（命中集变短时用它，别读状态里那个可能越界的 `idx`）。 */
export function searchIndex(s: SearchState, total: number): number {
  return total <= 0 ? 0 : Math.max(0, Math.min(s.idx, total - 1))
}

/**
 * 当前该显示在输入区的那条：命中则给它，无命中（或查询为空）给 `undefined` ⇒ 调用方显示草稿。
 * 无命中时**不**给「最接近的一条」——那会让用户以为搜到了别的东西。
 */
export function searchPreview(s: SearchState, history: readonly string[]): string | undefined {
  const 命中 = matchHistory(history, s.query)
  return 命中[searchIndex(s, 命中.length)]
}

/**
 * 敲进去一段文本（**不止一个字符也照收**：终端的一个 data chunk ≠ 一个键——中文一次来两三个字，
 * 见 `tui-interactive-e2e.test.ts` 顶部那条 ink 约束）。游标回第 0 条：换了搜索词就从最新重新找起
 * （`codex` 同处的 `restart=true`）。
 *
 * 换行/制表一律折成空格：搜索行是**单行**（壳按「占 1 行」算高度），查询里混进 `\n`
 * 会把那一行撑成两行、把整块布局顶歪；而且命中判据本来就 `trim()`，折成空格不改变语义。
 */
export function searchTyping(s: SearchState, text: string): SearchState {
  return { ...s, query: s.query + text.replace(/[\r\n\t]+/g, ' '), idx: 0 }
}

/** 退一格。空查询时也照退（退成空）——「空查询要不要退出搜索」是壳的取舍，纯状态机不管。 */
export function searchErase(s: SearchState): SearchState {
  return { ...s, query: s.query.slice(0, -1), idx: 0 }
}

/**
 * 换一条命中：`delta > 0` 往更早（`Ctrl+R` / `↑`）、`< 0` 往更近（`↓`）。
 * **到头夹住、不绕圈**：绕圈会让「已经很早了」看起来像「又从最新开始了」(`codex` 的 `AtBoundary` 同理)。
 */
export function searchCycle(s: SearchState, total: number, delta: number): SearchState {
  return { ...s, idx: Math.max(0, Math.min(s.idx + delta, Math.max(0, total - 1))) }
}

/**
 * 搜索提示行（刀12 起在 `app.ts`，刀73b 搬到这里）：画在补全列表那一行的位置
 * （输入区上方、离手最近；搜索态下列表本来就关着）。
 *
 * 搬的理由同 `status-facts.ts`：这一段是**纯拼字**，而 `app.ts` 贴着 800 行红线——
 * 加能力前先腾地方，不是把文件顶过红线再登记。
 *
 * 计数读**夹过的**游标（`searchIndex`）：状态里的 `idx` 只是意向，命中集可能刚变短。
 * 空查询与无命中**分开说**：空查询是「还没开始找」，无命中是「找了，没有」——同一句话糊过去，
 * 用户会以为自己的词被吞了。
 */
export function searchHint(s: SearchState, 命中数: number): string {
  const 计数 = 命中数 === 0
    ? (s.query.trim() === '' ? '输入关键字' : '无匹配')
    : `第 ${searchIndex(s, 命中数) + 1}/${命中数} 条`
  return `“${s.query}” · ${计数} · ↑ 更早 · ↓ 更近 · Enter 采纳 · Esc 取消`
}
