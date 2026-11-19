/**
 * 会话检索索引（spec/session-search.md 演进节 + spec/derived-index.md 第一个实例）：
 * 把 `*.jsonl` 会话日志投影成可丢弃的 FTS5 派生索引，供 `searchSessions` 召回。
 *
 * 合规（spec/derived-index.md）：
 * - **C1 可丢弃**：删掉库文件后由 `sync` 全量重建，`retrieve` 产出的 Doc 集合与 `scanDocs` 完全一致。
 * - **C2 构建恒全量**：以**整个 JSONL 文件**为最小重建单位（指纹变 → 先清该文件全部 docs 再写全部），
 *   永不写入过滤子集——查询期过滤才安全（Tianshu 投影中毒事故的教训）。
 * - **C3 只落后不超前**：指纹与 docs 同事务更新；失败则索引停留在旧的指纹，下次重建。
 *   指纹落后的源读不到新内容 → 只可能漏召回，绝不可能命中不存在的内容。
 * - **C4 独立边界**：库落在 `.daluo/index/`（与 `.daluo/sessions/` 故障边界分离），
 *   application_id/user_version 由 `DerivedIndex` 把关。
 * - **C5 不被真相路径读取**：仅被 `searchSessions` 消费，不进 fold/snapshot/compaction/决策链。
 * - **C7 中文**：走 `indexGrams`（bigram + 单字），不照搬 dsh 的 unicode61 原生分词。
 *
 * fail-soft：任何失败（sqlite 不可用、读文件失败）→ `retrieve` 返回 null，调用方回落扫描。
 */
import { readdir, stat } from 'node:fs/promises'
import { join, basename } from 'node:path'
import { DerivedIndex } from '../search/derived-index.ts'
import type { SourceEntry } from '../search/derived-index.ts'
import { splitQueryTerms } from './search-terms.ts'
import { loadEvents } from './storage/jsonl.ts'
import { 是会话日志名 } from './compress.ts'
import { extractDocs } from './search.ts'
import type { Doc } from './search.ts'

/** 索引召回结果（与 scanDocs 同形，便于调用方等价断言）。 */
export interface RetrieveResult {
  docs: Doc[]
  filesScanned: number
  /**
   * 目录里**共有**多少会话文件（`G4-13`）。
   *
   * 索引路径**不设上限**（`collect` 收全部文件、`sync` 以整文件为单位重建）⇒ 这里恒等于 `filesScanned`；
   * 回落扫描路径才可能「只扫了最近的 N 个」。两个字段同形，调用方（`session_search` 的回显）
   * 不必区分走的是哪条路，只看 `filesScanned < totalFound` 就知道结果**可能不全**。
   */
  totalFound: number
  skipped: string[]
}

export class SessionIndex {
  private readonly index: DerivedIndex

  constructor(indexFile: string) {
    this.index = new DerivedIndex(indexFile)
  }

  /**
   * 索引召回：先 sync 变化文件，再按 query 召回并还原为 Doc。
   * 召回口径与 `scoreDocs` 对齐——查询串本身 + `splitQueryTerms` 各 term（**任一命中即候选**），
   * 保证候选集 ⊇ 打分集，不因索引而漏召回。
   * 索引不可用或任何失败 → null（调用方回落 `scanDocs`）。
   */
  async retrieve(query: string, dir: string, excludeFile?: string): Promise<RetrieveResult | null> {
    try {
      if (!(await this.index.ensure())) return null
      const { entries, skipped } = await this.collect(dir, excludeFile)
      await this.index.sync(entries)
      const terms = [query, ...splitQueryTerms(query)]
      const docs: Doc[] = this.index.query(terms).map((r) => ({
        file: r.source,
        ...(r.sessionId ? { sessionId: r.sessionId } : {}),
        seq: Number(r.docKey),
        ts: r.ts,
        role: r.role === 'assistant' ? 'assistant' : r.role === 'tool' ? 'tool' : 'user',
        text: r.text,
      }))
      return { docs, filesScanned: entries.length, totalFound: entries.length, skipped }
    } catch {
      return null // fail-soft：任何异常都回落扫描
    }
  }

  /**
   * 收集待同步源：指纹 = mtimeNs + size + ino（`loadEvents` 不返回 mtime，必须自己 stat）。
   *
   * 用**纳秒**而非毫秒：同毫秒内的改写（快速连续写、测试）用 mtimeMs 会算出相同指纹 →
   * 索引漏更新、旧内容残留。ino 兜住原子替换（rename 换 inode 但 mtime 可能相同）。
   * 指纹偏弱只会让索引**落后**（下次重建），不会超前——符合 C3。
   *
   * 读失败/损坏的文件**不写入索引**（跳过），与扫描路径的 skipped 语义一致。
   */
  private async collect(
    dir: string,
    excludeFile: string | undefined,
  ): Promise<{ entries: SourceEntry[]; skipped: string[] }> {
    let names: string[]
    try {
      names = (await readdir(dir)).filter((n) => 是会话日志名(n) && n !== excludeFile)
    } catch {
      return { entries: [], skipped: [] } // 目录不存在
    }
    const entries: SourceEntry[] = []
    const skipped: string[] = []
    for (const name of names) {
      const path = join(dir, name)
      try {
        const st = await stat(path, { bigint: true })
        const events = await loadEvents(path) // 损坏会 throw → 进 skipped
        entries.push({
          path: basename(name),
          fingerprint: `${st.mtimeNs}:${st.size}:${st.ino}`,
          docs: extractDocs(events, name).map((d) => ({
            source: name,
            docKey: String(d.seq),
            role: d.role,
            ts: d.ts,
            sessionId: d.sessionId ?? '',
            text: d.text,
          })),
        })
      } catch {
        skipped.push(name)
      }
    }
    return { entries, skipped }
  }

  /** 幂等关闭。 */
  close(): void {
    this.index.close()
  }
}
