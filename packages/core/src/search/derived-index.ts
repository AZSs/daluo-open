/**
 * 通用派生索引（spec/derived-index.md C1–C6）：SQLite/FTS5 落盘的可丢弃检索索引。
 *
 * - C1 可丢弃：删掉库文件后由 `sync` 全量重建，结果与全量重放等价。
 * - C2 构建恒为全量：以**整个源**为最小重建单位，指纹变则先清该源全部行再插入其全部文档
 *   ——**永不写入过滤子集**（Tianshu 投影中毒事故的成因：子集写进投影 + 指纹未变 → 后续全量
 *   召回永久漏条目）。
 * - C3 只落后不超前：docs 写入与指纹更新在**同一事务**，失败整体回滚 → 索引只会落后于真相，
 *   绝不声称拥有未物化的数据。
 * - C4 独立边界：独立 `application_id` + 单调 `user_version`；**先拒绝后写**——非本 app 的库
 *   或非空无标识的库直接拒绝（防误改规范库），版本不符则 DROP 重建。
 * - C5 不被真相路径读取：只被检索消费，不进 fold/snapshot/compaction/决策链。
 * - C6 零 native 依赖：仅 Node 内置 `node:sqlite`。
 *
 * fail-soft：`ensure()` 失败即置 broken，`sync` 静默不抛、`query` 返回空——调用方据此回落扫描
 * （索引是可选能力，不可用不得炸会话，对齐 `lsp/env.ts` 的档位选择）。
 */
import { mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import { indexGrams, gramMatchExpr } from './gram.ts'

/** 本仓派生索引的 application_id（"DLS1"），用于识别自家库。 */
export const APPLICATION_ID = 0x444c5331

/** schema 版本；不符则 DROP 重建（单调递增）。 */
export const SCHEMA_VERSION = 1

/**
 * **会话元数据**（`G3-45`）：列表页只需要「标题 / 末条 ts / 事件数 / 归档位 / 血缘 / 末条摘要」，
 * 此前这些要靠**逐份日志全量 fold** 才拿得到 ⇒ 会话一多，「列个目录」的成本与历史总量成正比。
 *
 * 落成**派生索引的第二张表**（而不是另开文件/格式）：同一处归属检查、同一套 fail-soft 语义、同一个
 * 「可丢弃」裁定（`spec/derived-index.md`）。**它不是真相**：键是 `(size, mtime)`，对不上就重新 fold
 * 那一份 —— 永远以日志为准。
 */
export interface SessionMetaRow {
  /** 日志 basename（列表里就是它）。 */
  file: string
  size: number
  mtimeMs: number
  /** 其余字段**序列化后**存这儿（形状由调用方定：本模块只管存/取，不解释）。 */
  payload: string
}

/** 一条可检索文档行（除 grams 外均为 UNINDEXED 原样回读列）。 */
export interface DocRow {
  /** 源标识（会话检索里是 JSONL basename）。 */
  source: string
  /** 源内标识（会话检索里是事件 seq，字符串化以便通用）。 */
  docKey: string
  role: string
  ts: string
  /** 源内会话 id（会话检索回指用；无则空串）。 */
  sessionId: string
  /** 原文（回读用于打分与 snippet）。 */
  text: string
}

/** 一个待同步的源：指纹变才重建，内容为**该源的全部**文档。 */
export interface SourceEntry {
  path: string
  /** 变化检测指纹（会话检索用 mtimeMs+size）。 */
  fingerprint: string
  docs: readonly DocRow[]
}

interface SqliteStatement {
  run(...params: unknown[]): unknown
  all(...params: unknown[]): unknown[]
  get(...params: unknown[]): unknown
}
interface SqliteDb {
  exec(sql: string): void
  prepare(sql: string): SqliteStatement
  close(): void
}

/** 库归属违规（C4）：非本 app 或非空无标识 → 拒改，属**边界错误**不属「不可用」，必须 fail loud。 */
export class DerivedIndexBoundaryError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DerivedIndexBoundaryError'
  }
}

export class DerivedIndex {
  private readonly file: string
  /** 本族索引的库归属标记（C4「独立 application_id」：会话与文档不共用）。 */
  private readonly appId: number
  private db: SqliteDb | undefined
  private opening: Promise<boolean> | undefined
  private broken = false
  private failure: string | undefined

  constructor(file: string, opts: { appId?: number } = {}) {
    this.file = file
    this.appId = opts.appId ?? APPLICATION_ID
  }

  /** 能力性失败的原因（`ensure()` 返回 false 时；边界违规走抛，不在这里）。AC-8 要把它说给用户。 */
  最近错误(): string | undefined {
    return this.failure
  }

  /**
   * 懒开（对齐 lsp/manager 的 ensure 模式）：并发去重。返回是否可用。
   * **能力性失败**（`node:sqlite` 缺失、目录不可写）→ 置 broken，返回 false（fail-soft，调用方回落扫描）；
   * **边界性失败**（C4 库归属违规）→ 上抛（配置错误必须响，不得静默降级成「假装没索引」）。
   */
  async ensure(): Promise<boolean> {
    if (this.broken) return false
    if (this.db) return true
    if (this.opening) return this.opening
    this.opening = this.open().then(
      () => true,
      (e: unknown) => {
        if (e instanceof DerivedIndexBoundaryError) throw e
        this.broken = true
        this.failure = e instanceof Error ? e.message : String(e)
        return false
      },
    )
    try {
      return await this.opening
    } finally {
      this.opening = undefined
    }
  }

  private async open(): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true })
    const { DatabaseSync } = await import('node:sqlite')
    const db = new DatabaseSync(this.file) as unknown as SqliteDb
    try {
      this.initSchema(db)
    } catch (e) {
      db.close()
      throw e
    }
    this.db = db
  }

  /** 先拒绝后写（C4）：非自家库/非空无标识库 → 抛 BoundaryError；版本不符 DROP 重建。 */
  private initSchema(db: SqliteDb): void {
    const appId = (db.prepare('PRAGMA application_id').get() as { application_id: number }).application_id
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]
    if (appId !== 0 && appId !== this.appId) {
      throw new DerivedIndexBoundaryError(`derived index at "${this.file}" belongs to another application`)
    }
    if (appId === 0 && tables.length > 0) {
      throw new DerivedIndexBoundaryError(`derived index at "${this.file}" is not an empty or recognized derived index`)
    }
    const version = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version
    if (appId === this.appId && version !== SCHEMA_VERSION) {
      db.exec('DROP TABLE IF EXISTS docs')
      db.exec('DROP TABLE IF EXISTS sources')
    }
    db.exec('PRAGMA journal_mode = WAL')
    db.exec(`PRAGMA application_id = ${this.appId}`)
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`)
    db.exec(`CREATE TABLE IF NOT EXISTS sources(path TEXT PRIMARY KEY, fingerprint TEXT NOT NULL) STRICT`)
    db.exec(
      `CREATE VIRTUAL TABLE IF NOT EXISTS docs USING fts5(
         grams, source UNINDEXED, doc_key UNINDEXED, role UNINDEXED, ts UNINDEXED,
         session_id UNINDEXED, text UNINDEXED,
         tokenize = 'unicode61')`,
    )
    // 会话元数据（`G3-45`）：与 FTS 表同库不同表 —— 一张存**内容索引**，一张存**列表页要的元数据**。
    db.exec(
      'CREATE TABLE IF NOT EXISTS session_meta(file TEXT PRIMARY KEY, size INTEGER NOT NULL, mtime_ms REAL NOT NULL, payload TEXT NOT NULL) STRICT',
    )
  }

  /** 读全部会话元数据行（索引不可用 ⇒ 空数组，调用方回落到逐份 fold）。 */
  async readSessionMeta(): Promise<SessionMetaRow[]> {
    if (!(await this.ensure())) return []
    try {
      const rows = this.db!.prepare('SELECT file, size, mtime_ms, payload FROM session_meta').all() as {
        file: string
        size: number
        mtime_ms: number
        payload: string
      }[]
      return rows.map((r) => ({ file: r.file, size: r.size, mtimeMs: r.mtime_ms, payload: r.payload }))
    } catch {
      return [] // 读坏 ⇒ 当没有索引（回落），绝不静默给半个列表
    }
  }

  /** 写入/刷新若干行，并删除 `keep` 之外的陈旧行（`keep` = 本次实际扫到的文件名）。索引不可用 ⇒ 静默。 */
  async writeSessionMeta(rows: readonly SessionMetaRow[], keep: readonly string[]): Promise<void> {
    if (rows.length === 0 && keep.length === 0) return
    if (!(await this.ensure())) return
    const db = this.db!
    try {
      db.exec('BEGIN')
      for (const r of rows) {
        db.prepare(
          'INSERT INTO session_meta(file, size, mtime_ms, payload) VALUES (?, ?, ?, ?) ON CONFLICT(file) DO UPDATE SET size = excluded.size, mtime_ms = excluded.mtime_ms, payload = excluded.payload',
        ).run(r.file, r.size, r.mtimeMs, r.payload)
      }
      const 活着的 = new Set(keep)
      const 现存 = db.prepare('SELECT file FROM session_meta').all() as { file: string }[]
      for (const s of 现存) if (!活着的.has(s.file)) db.prepare('DELETE FROM session_meta WHERE file = ?').run(s.file)
      db.exec('COMMIT')
    } catch {
      try {
        db.exec('ROLLBACK')
      } catch {
        /* 回滚失败无补救：索引落后于真相无妨（可丢弃） */
      }
    }
  }

  /**
   * 同步（C2/C3）：指纹未变的源跳过；变的源整体替换；不在 `entries` 里的源清除。
   * 全程单事务，失败回滚。索引不可用（fail-soft）→ 静默返回；边界违规（C4）→ 上抛。
   */
  async sync(entries: readonly SourceEntry[], opts: { 保留未出现的源?: boolean } = {}): Promise<boolean> {
    if (!(await this.ensure())) return false
    const db = this.db!
    try {
      db.exec('BEGIN')
      const stale = db
        .prepare('SELECT path, fingerprint FROM sources')
        .all() as { path: string; fingerprint: string }[]
      const next = new Map(entries.map((e) => [e.path, e.fingerprint]))
      // 消失的源 → 清除其 docs 与记录。
      // 但「本次扫描不完整」（预算截断 / 目录读失败）时**不能**删：没扫到 ≠ 消失，
      // 否则一次截断就会把阈值外的已索引文件清掉（构建期过滤，与 C2 精神冲突）。
      if (opts.保留未出现的源 !== true) {
        for (const s of stale) {
          if (next.has(s.path)) continue
          db.prepare('DELETE FROM docs WHERE source = ?').run(s.path)
          db.prepare('DELETE FROM sources WHERE path = ?').run(s.path)
        }
      }
      // 变化的源 → 先清后插**全部**文档（C2：绝不写子集）
      for (const e of entries) {
        const prev = stale.find((s) => s.path === e.path)
        if (prev?.fingerprint === e.fingerprint) continue
        db.prepare('DELETE FROM docs WHERE source = ?').run(e.path)
        for (const d of e.docs) {
          db.prepare(
            'INSERT INTO docs(grams, source, doc_key, role, ts, session_id, text) VALUES (?, ?, ?, ?, ?, ?, ?)',
          ).run(indexGrams(d.text).join(' '), d.source, d.docKey, d.role, d.ts, d.sessionId, d.text)
        }
        db.prepare(
          'INSERT INTO sources(path, fingerprint) VALUES (?, ?) ON CONFLICT(path) DO UPDATE SET fingerprint = excluded.fingerprint',
        ).run(e.path, e.fingerprint)
      }
      db.exec('COMMIT')
      return true
    } catch (e) {
      try {
        db.exec('ROLLBACK')
      } catch {
        /* 回滚失败无补救，保持索引落后于真相（不抛，fail-soft） */
      }
      // 写失败必须让调用方知道：否则「索引是旧的」会被当成「文档里没有」（C3 的假信息入口）
      this.failure = e instanceof Error ? e.message : String(e)
      return false
    }
  }

  /**
   * 召回：对每个 term 各拼一个短语，取 **OR**——与调用方 `scoreDocs` 的「任一 term 命中」口径
   * 对齐（若只查整串短语则召回偏窄，会漏掉仅部分 term 命中的文档）。
   * 无可用索引或无有效 term → 空数组。
   */
  query(terms: readonly string[]): DocRow[] {
    const db = this.db
    if (!db) return []
    const exprs = terms.map((t) => gramMatchExpr(t)).filter((e): e is string => e !== undefined)
    if (exprs.length === 0) return []
    const orExpr = exprs.map((e) => e).join(' OR ')
    try {
      const rows = db
        .prepare('SELECT source, doc_key, role, ts, session_id, text FROM docs WHERE docs MATCH ?')
        .all(orExpr) as { source: string; doc_key: string; role: string; ts: string; session_id: string; text: string }[]
      return rows.map((r) => ({
        source: r.source,
        docKey: r.doc_key,
        role: r.role,
        ts: r.ts,
        sessionId: r.session_id,
        text: r.text,
      }))
    } catch {
      return []
    }
  }

  /** 幂等关闭。 */
  close(): void {
    this.db?.close()
    this.db = undefined
  }
}
