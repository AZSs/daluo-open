/**
 * n-gram 分词（spec/derived-index.md C7 的解法）：把文本切成相邻二元组，使 FTS5 **短语查询**
 * 等价于子串匹配。
 *
 * 为什么不直接用 `unicode61`：它把一段连续中文视作单个 token，查「搜索」无法命中
 * 「会话搜索功能」（dsh 已知限制，`archived/feature/2026-07-27-web-session-search.zh.md:22`）；
 * 且它按 token 边界匹配，`test` 也命不中 `vitest`。切成二元组后，短语查询要求这些 gram
 * **相邻且有序**出现，恰好等于「子串出现」——中文与 latin 同时成立。
 *
 * 索引侧与查询侧**必须分开**：
 * - 索引侧还要收 CJK 单字（单字查询是真实场景，且单字只以「二元组的一部分」出现时无法命中）。
 *   单字全部排在二元组**之前**，以保住二元组的相邻性（短语匹配的前提）。
 * - 查询侧不用单字（否则短语里混入单字会打断二元组相邻性），仅在 run 长度为 1 时退回单字。
 *
 * 与 memory.splitQueryTerms 的区别：后者为 JS `includes` 打分设计，会额外加入整段 CJK run；
 * 索引需要**纯相邻二元组**才能得到短语子串语义，故不复用。
 */

const RUN_RE = /[a-z0-9]+|[一-龥]+/g

/** 二元组切分（供查询侧用）：每 run 切相邻二元组；长度 1 的 run 保留自身（否则丢失召回）。 */
export function grams(text: string): string[] {
  const out: string[] = []
  for (const run of text.toLowerCase().match(RUN_RE) ?? []) {
    if (run.length === 1) {
      out.push(run)
      continue
    }
    for (let i = 0; i + 1 < run.length; i++) out.push(run.slice(i, i + 2))
  }
  return out
}

/**
 * 索引侧切分：**所有** run 的单字（语义单位）+ 全部二元组。单字在前、二元组在后——
 * 二元组彼此相邻才能被短语查询命中。
 *
 * 为什么 latin 单字也要收：调用方打分按「任一 term 子串命中」，查询 `a` 应能命中 `abc`；
 * 而 `abc` 的二元组只有 `ab`/`bc`，不含 `a`——若不索引 latin 单字则会漏召回。
 */
export function indexGrams(text: string): string[] {
  const out: string[] = []
  const runs = text.toLowerCase().match(RUN_RE) ?? []
  for (const run of runs) for (const ch of run) out.push(ch)
  for (const run of runs) {
    if (run.length === 1) continue // 单字已在上一步收入
    for (let i = 0; i + 1 < run.length; i++) out.push(run.slice(i, i + 2))
  }
  return out
}

/**
 * 拼 FTS5 短语查询：gram 按序、空格分隔、整体加引号。
 * `grams` 只产出小写字母数字与 CJK，故 FTS5 运算符（`OR`/`NEAR`/`*`）必然落在引号内成为
 * **数据**而非语法——无需额外转义（对齐 dsh 的「运算符当数据处理」结论）。
 * 无可检索 gram → `undefined`（调用方据此跳过 FTS 查询，避免空 MATCH 语法错误）。
 */
export function gramMatchExpr(text: string): string | undefined {
  const g = grams(text)
  if (g.length === 0) return undefined
  return `"${g.join(' ')}"`
}
