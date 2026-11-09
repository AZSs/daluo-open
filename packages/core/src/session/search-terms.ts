/**
 * 查询拆词元（latin 词 ≥2 + CJK run 整段 ≥2 或 ≥3 时补相邻双字 bigram）。
 *
 * **为什么住在内核 session/ 下**（2026-11-05 memory 引擎拆出 core 时定的家）：它被**两族**
 * 共用——session 检索（`session/search.ts` 的 `scoreDocs` 与 `search-index.ts` 的召回口径）
 * 和 memory 召回（`@daluo/memory` 的 `recallRanked` 打分）。引擎可以下沉，两族的**打分口径**
 * 不能各抄一份（漂移 = 同一查询在两处召回不同，用户以为坏了）——所以它留在内核，能力包
 * 从 `@daluo/core/internal` 拿。`search/gram.ts` 的 FTS5 n-gram 是另一套（索引侧），
 * 与本函数的区别见该文件头。
 */
export function splitQueryTerms(q: string): string[] {
  const out = new Set<string>()
  for (const w of q.split(/[^a-z0-9]+/)) {
    if (w.length >= 2) out.add(w)
  }
  const cjkRun = q.match(/[一-龥]+/g) ?? []
  for (const run of cjkRun) {
    if (run.length >= 2) out.add(run)
    if (run.length >= 3) {
      for (let i = 0; i + 1 < run.length; i++) out.add(run.slice(i, i + 2))
    }
  }
  return [...out]
}
